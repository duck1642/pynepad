"""Index saved Markdown links for one workspace."""

import array
import hashlib
import importlib
import logging
import ntpath
import os
import posixpath
import queue
import re
import sqlite3
import stat
import threading
import time
from bisect import bisect_right
from collections.abc import Callable
from contextlib import closing
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import Literal
from urllib.parse import unquote, urlsplit

from backend.modules.frontmatter import (
    extract_frontmatter_metadata,
    extract_frontmatter_string_scalars,
    split_frontmatter,
)
from backend.modules.markdown_tags import extract_markdown_tags
from backend.modules.notes import resolve_note_link
from backend.services.index_queries import (
    query_backlinks,
    query_metadata,
    query_metadata_facets,
    query_outgoing,
    query_unresolved,
)
from backend.services.index_schema import (
    INDEX_SCHEMA_VERSION,
    IndexStatus,
    LinkResult,
    MetadataFacetsResult,
    MetadataQueryResult,
    build_link_excerpt,
    create_schema,
    empty_metadata_query,
)
from backend.services.workspace_ignore import (
    WorkspaceIgnore,
    _is_real_directory,
    _is_regular_non_junction,
)

LOGGER = logging.getLogger(__name__)
PROGRESS_INTERVAL = 0.1
LINK_EXTRACTOR_VERSION = 2
_MAX_CATALOG_OVERLAY = 5_000
_MAX_CATALOG_BUILD_EVENTS = 256
_MAX_CATALOG_SUBTREE_WALK = 2_000
_MAX_UINT32 = 0xFFFFFFFF
_LEADING_WS_RE = re.compile(r"^[ \t]+")
_YAML_PROPERTY_PREFIX_RE = re.compile(
    r"\A(?:(?:&[^\s,\[\]{}]+|!<[^>]*>|![^\s,\[\]{}]*)[ \t\r\n]+)+"
)


@dataclass(frozen=True, slots=True)
class _CatalogSnapshot:
    ignore_revision: int
    error: str | None
    dir_prefixes: tuple[str, ...]
    dir_indices: array.array
    is_dirs: bytearray
    name_offsets: array.array
    raw_bytes: bytes
    cf_bytes: bytes


class _CatalogBuilder:
    """Accumulate visible workspace entries in exact walk_visible order."""

    def __init__(self, ignore_revision: int) -> None:
        self.ignore_revision = ignore_revision
        self.first_error: str | None = None
        self._dir_prefixes: list[str] = []
        self._dir_indices: array.array = array.array("I")
        self._is_dirs = bytearray()
        self._name_offsets: array.array = array.array("I", (0,))
        self._raw_buf = bytearray()
        self._cf_buf = bytearray()
        self._overflowed = False

    def record_error(self, error: OSError) -> None:
        if self.first_error is None:
            self.first_error = str(error)

    def add_directory(
        self,
        dir_rel: str,
        visible_dirs: list[os.DirEntry[str]],
        visible_files: list[os.DirEntry[str]],
    ) -> None:
        if self._overflowed:
            return
        d_idx = len(self._dir_prefixes)
        self._dir_prefixes.append(f"{dir_rel}/" if dir_rel else "")
        n_dirs = len(visible_dirs)
        n_files = len(visible_files)
        total = n_dirs + n_files
        if total == 0:
            return
        self._dir_indices.extend([d_idx] * total)
        if n_dirs:
            self._is_dirs.extend(b"\x01" * n_dirs)
        if n_files:
            self._is_dirs.extend(b"\x00" * n_files)
        raw_extend = self._raw_buf.extend
        raw_append = self._raw_buf.append
        cf_extend = self._cf_buf.extend
        cf_append = self._cf_buf.append
        offsets_append = self._name_offsets.append
        raw_buf = self._raw_buf
        for entries in (visible_dirs, visible_files):
            for entry in entries:
                name = entry.name
                raw_extend(name.encode("utf-8", errors="surrogateescape"))
                raw_append(0)
                cf_extend(name.casefold().encode("utf-8", errors="surrogateescape"))
                cf_append(0)
                offsets_append(len(raw_buf))
                if len(raw_buf) > _MAX_UINT32 or len(self._cf_buf) > _MAX_UINT32:
                    self._overflowed = True
                    return

    def build(self) -> _CatalogSnapshot | None:
        if self._overflowed:
            return None
        return _CatalogSnapshot(
            ignore_revision=self.ignore_revision,
            error=self.first_error,
            dir_prefixes=tuple(self._dir_prefixes),
            dir_indices=self._dir_indices,
            is_dirs=self._is_dirs,
            name_offsets=self._name_offsets,
            raw_bytes=bytes(self._raw_buf),
            cf_bytes=bytes(self._cf_buf),
        )


def _norm_catalog_key(relative: str) -> str:
    return os.path.normcase(relative).replace("\\", "/")


def _has_removed_ancestor(key: str, removed_dirs: set[str]) -> bool:
    idx = key.find("/")
    while idx != -1:
        if key[:idx] in removed_dirs:
            return True
        idx = key.find("/", idx + 1)
    return key in removed_dirs


class _WorkspaceCatalog:
    """Thread-safe compact visible entry catalog with incremental updates."""

    def __init__(self, root: Path, ignore: WorkspaceIgnore | None) -> None:
        self._root = root
        self._ignore = ignore
        self._lock = threading.Lock()
        self._snapshot: _CatalogSnapshot | None = None
        self._building = False
        self._build_epoch = 0
        self._build_events: list[tuple[str, bool, bool]] = []
        self._build_overflow = False
        self._removed: set[str] = set()
        self._removed_dirs: set[str] = set()
        # key -> (relative_path, name, name_casefold, is_directory)
        self._added: dict[str, tuple[str, str, str, bool]] = {}

    def begin_build(self) -> int:
        with self._lock:
            self._building = True
            self._build_epoch += 1
            self._build_events = []
            self._build_overflow = False
            return self._build_epoch

    def abort_build(self, epoch: int) -> None:
        with self._lock:
            if self._build_epoch == epoch:
                self._building = False
                self._build_events = []
                self._build_overflow = False

    def finish_build(self, epoch: int, snapshot: _CatalogSnapshot | None) -> bool:
        ignore = self._ignore
        if ignore is None or snapshot is None or ignore.revision != snapshot.ignore_revision:
            self.abort_build(epoch)
            return False
        with self._lock:
            if self._build_epoch != epoch:
                return False
            self._building = False
            events = self._build_events
            overflow = self._build_overflow
            self._build_events = []
            self._build_overflow = False
            if overflow:
                self._snapshot = None
                self._clear_overlay_locked()
                return False
            self._snapshot = snapshot
            self._clear_overlay_locked()
        for relative, is_directory, is_remove in events:
            if ignore.revision != snapshot.ignore_revision:
                self.invalidate()
                return False
            if is_remove:
                self.remove_path(relative, is_directory=is_directory)
            else:
                self.update_path(relative, is_directory=is_directory)
        return True

    def _clear_overlay_locked(self) -> None:
        self._removed.clear()
        self._removed_dirs.clear()
        self._added.clear()

    def invalidate(self) -> None:
        with self._lock:
            self._snapshot = None
            self._clear_overlay_locked()
            if self._building:
                self._build_overflow = True
                self._build_events = []

    def _record_build_event_locked(
        self, relative: str, is_directory: bool, is_remove: bool
    ) -> None:
        if not self._building or self._build_overflow:
            return
        if len(self._build_events) >= _MAX_CATALOG_BUILD_EVENTS:
            self._build_overflow = True
            self._build_events = []
            return
        self._build_events.append((relative, is_directory, is_remove))

    def _remove_locked(self, key: str, *, is_directory: bool) -> None:
        if self._snapshot is None:
            return
        self._added.pop(key, None)
        if is_directory:
            prefix = key + "/"
            for existing in [k for k in self._added if k.startswith(prefix)]:
                del self._added[existing]
            self._removed_dirs.add(key)
        else:
            self._removed.add(key)
        if (
            len(self._removed) + len(self._removed_dirs) + len(self._added)
            > _MAX_CATALOG_OVERLAY
        ):
            self._snapshot = None
            self._clear_overlay_locked()

    def remove_path(self, relative: str, *, is_directory: bool = False) -> None:
        if self._ignore is None or relative in ("", "."):
            return
        key = _norm_catalog_key(relative)
        with self._lock:
            self._record_build_event_locked(relative, is_directory, True)
            self._remove_locked(key, is_directory=is_directory)

    def _safe_lstat(self, relative: str) -> tuple[bool, bool] | None:
        """Return (is_real_entry, is_directory) for a safe path, or None if absent/linked."""
        current = self._root
        parts = relative.split("/")
        for part in parts:
            current = current / part
            try:
                info = current.lstat()
            except OSError:
                return None
            if stat.S_ISLNK(info.st_mode):
                return None
            if _is_real_directory(info):
                continue
            if current == self._root.joinpath(*parts) and _is_regular_non_junction(info):
                return (True, False)
            return None
        return (True, True)

    def update_path(self, relative: str, *, is_directory: bool = False) -> None:
        ignore = self._ignore
        if ignore is None or relative in ("", "."):
            return
        key = _norm_catalog_key(relative)
        with self._lock:
            self._record_build_event_locked(relative, is_directory, False)
            snapshot = self._snapshot
            if snapshot is None:
                return
            expected_revision = snapshot.ignore_revision
        if ignore.revision != expected_revision:
            return

        if ignore.is_internal_path(relative):
            with self._lock:
                if self._snapshot is snapshot:
                    self._remove_locked(key, is_directory=is_directory)
            return

        lstat_info = self._safe_lstat(relative)
        if lstat_info is None:
            with self._lock:
                if self._snapshot is snapshot:
                    self._remove_locked(key, is_directory=is_directory)
            return
        _, actual_is_dir = lstat_info

        if ignore.is_excluded(relative, is_directory=actual_is_dir):
            with self._lock:
                if self._snapshot is snapshot:
                    self._remove_locked(key, is_directory=actual_is_dir)
            return

        # Collect any missing visible ancestor directories so newly created
        # subtrees stay consistent even if parent events arrive late.
        ancestors: list[tuple[str, str, str, str, bool]] = []
        parts = relative.split("/")
        for depth in range(1, len(parts)):
            anc_rel = "/".join(parts[:depth])
            anc_name = parts[depth - 1]
            ancestors.append(
                (_norm_catalog_key(anc_rel), anc_rel, anc_name, anc_name.casefold(), True)
            )

        entries_to_add: list[tuple[str, str, str, str, bool]] = []
        name = parts[-1]
        entries_to_add.append((key, relative, name, name.casefold(), actual_is_dir))

        walk_overflow = False
        if actual_is_dir:
            target = self._root.joinpath(*parts)
            collected = 0
            for dir_rel, _dir_path, visible_dirs, visible_files in ignore.walk_visible(
                target, expected_revision=expected_revision
            ):
                dir_prefix = f"{dir_rel}/" if dir_rel else ""
                for child_entries, child_is_dir in (
                    (visible_dirs, True),
                    (visible_files, False),
                ):
                    for entry in child_entries:
                        collected += 1
                        if collected > _MAX_CATALOG_SUBTREE_WALK:
                            walk_overflow = True
                            break
                        child_name = entry.name
                        child_rel = f"{dir_prefix}{child_name}"
                        entries_to_add.append(
                            (
                                _norm_catalog_key(child_rel),
                                child_rel,
                                child_name,
                                child_name.casefold(),
                                child_is_dir,
                            )
                        )
                    if walk_overflow:
                        break
                if walk_overflow:
                    break

        if ignore.revision != expected_revision:
            return
        with self._lock:
            if self._snapshot is not snapshot:
                return
            if walk_overflow:
                self._snapshot = None
                self._clear_overlay_locked()
                return
            for anc_key, anc_rel, anc_name, anc_cf, anc_is_dir in ancestors:
                if anc_key not in self._added:
                    self._added[anc_key] = (anc_rel, anc_name, anc_cf, anc_is_dir)
                self._removed.discard(anc_key)
            for ent_key, ent_rel, ent_name, ent_cf, ent_is_dir in entries_to_add:
                self._added[ent_key] = (ent_rel, ent_name, ent_cf, ent_is_dir)
                self._removed.discard(ent_key)
            if (
                len(self._removed) + len(self._removed_dirs) + len(self._added)
                > _MAX_CATALOG_OVERLAY
            ):
                self._snapshot = None
                self._clear_overlay_locked()

    def search(
        self,
        query: str,
        expected_revision: int,
        is_current: Callable[[], bool],
        limit: int = 500,
    ) -> dict[str, object] | None:
        """Query the catalog if fresh for expected_revision; return None to fall back."""
        with self._lock:
            snapshot = self._snapshot
            if snapshot is None or snapshot.ignore_revision != expected_revision:
                return None
            removed = set(self._removed) if self._removed else None
            removed_dirs = set(self._removed_dirs) if self._removed_dirs else None
            added = dict(self._added) if self._added else None

        if not is_current():
            return {"items": [], "truncated": False, "error": None}

        needle_str = query.casefold()
        needle = needle_str.encode("utf-8", errors="surrogateescape")
        results: list[dict[str, object]] = []
        if b"\x00" in needle:
            return {"items": [], "truncated": False, "error": snapshot.error}

        cf_bytes = snapshot.cf_bytes
        raw_bytes = snapshot.raw_bytes
        name_offsets = snapshot.name_offsets
        dir_indices = snapshot.dir_indices
        dir_prefixes = snapshot.dir_prefixes
        is_dirs = snapshot.is_dirs
        has_overlay = bool(removed or removed_dirs or added)

        pos = cf_bytes.find(needle, 0)
        prev_pos = 0
        idx = 0
        while pos != -1:
            if not is_current():
                return {"items": [], "truncated": False, "error": None}
            idx += cf_bytes.count(b"\x00", prev_pos, pos)
            prev_pos = pos
            start = name_offsets[idx]
            end = name_offsets[idx + 1] - 1
            name = raw_bytes[start:end].decode("utf-8", errors="surrogateescape")
            path = f"{dir_prefixes[dir_indices[idx]]}{name}"
            if has_overlay:
                key = _norm_catalog_key(path)
                skip = (
                    (removed is not None and key in removed)
                    or (added is not None and key in added)
                    or (
                        removed_dirs is not None
                        and _has_removed_ancestor(key, removed_dirs)
                    )
                )
            else:
                skip = False
            if not skip:
                results.append(
                    {"path": path, "is_directory": bool(is_dirs[idx])}
                )
                if len(results) == limit:
                    return {
                        "items": results,
                        "truncated": True,
                        "error": snapshot.error,
                    }
            nul = cf_bytes.find(b"\x00", pos)
            if nul == -1:
                break
            pos = cf_bytes.find(needle, nul + 1)

        if added is not None:
            for rel_path, _name, name_cf, is_dir in added.values():
                if not is_current():
                    return {"items": [], "truncated": False, "error": None}
                if needle_str not in name_cf:
                    continue
                results.append({"path": rel_path, "is_directory": is_dir})
                if len(results) == limit:
                    return {
                        "items": results,
                        "truncated": True,
                        "error": snapshot.error,
                    }

        if not is_current():
            return {"items": [], "truncated": False, "error": None}
        return {"items": results, "truncated": False, "error": snapshot.error}


@dataclass(frozen=True, slots=True)
class _Task:
    kind: Literal["reconcile", "path"]
    path: str | None = None
    rebuild: bool = False


class WorkspaceIndex:
    """Keep a rebuildable SQLite index of saved Markdown links."""

    def __init__(
        self,
        root: Path,
        database_path: Path,
        is_hidden: Callable[[str, bool], bool],
        on_status: Callable[[IndexStatus], None] | None = None,
        *,
        ignore: WorkspaceIgnore | None = None,
    ) -> None:
        self.root = root.resolve(strict=True)
        if not self.root.is_dir():
            raise NotADirectoryError(str(self.root))
        self.database_path = database_path
        self._is_hidden_callback = is_hidden
        self._ignore = ignore
        self._catalog = _WorkspaceCatalog(self.root, ignore)
        self._on_status = on_status
        self._condition = threading.Condition()
        self._queue: queue.Queue[_Task | None] = queue.Queue()
        self._queued_paths: set[str] = set()
        self._queued_reconciles: set[bool] = set()
        self._thread: threading.Thread | None = None
        self._started = False
        self._closed = False
        self._pending = 0
        self._last_error: str | None = None
        self._status: IndexStatus = {
            "state": "scanning",
            "processed": 0,
            "total": None,
            "error": None,
        }

    def _connect(self) -> sqlite3.Connection:
        connection = sqlite3.connect(self.database_path, timeout=5.0)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA busy_timeout = 5000")
        return connection

    def _initialize_database(self) -> None:
        _load_link_extractor()
        self.database_path.parent.mkdir(parents=True, exist_ok=True)
        with closing(self._connect()) as connection:
            connection.execute("PRAGMA journal_mode = WAL")
            connection.execute("BEGIN IMMEDIATE")
            try:
                version_row = connection.execute("PRAGMA user_version").fetchone()
                schema_version = int(version_row[0]) if version_row is not None else 0
                if schema_version != INDEX_SCHEMA_VERSION:
                    connection.execute("DROP TABLE IF EXISTS links")
                    connection.execute("DROP TABLE IF EXISTS note_properties")
                    connection.execute("DROP TABLE IF EXISTS note_tags")
                    connection.execute("DROP TABLE IF EXISTS notes")
                create_schema(connection)
                if schema_version != INDEX_SCHEMA_VERSION:
                    connection.execute(f"PRAGMA user_version = {INDEX_SCHEMA_VERSION}")
                connection.commit()
            except Exception:
                connection.rollback()
                raise

    def start(self) -> None:
        """Start background reconciliation of the persisted index and workspace."""
        with self._condition:
            if self._closed:
                raise RuntimeError("The workspace index is closed")
            if self._started:
                return
            self._started = True
            self._pending = 1
            self._status = {
                "state": "scanning",
                "processed": 0,
                "total": None,
                "error": None,
            }
            thread = threading.Thread(
                target=self._work,
                name="workspace-link-index",
                daemon=True,
            )
            self._thread = thread
            self._queued_reconciles.add(False)
            self._queue.put(_Task("reconcile"))
        self._publish_status()
        thread.start()

    def close(self) -> None:
        """Stop the background worker and discard queued work for this workspace."""
        with self._condition:
            if self._closed:
                return
            self._closed = True
            self._condition.notify_all()
            thread = self._thread
        self._queue.put(None)
        if thread is not None and thread.ident is not None:
            thread.join(timeout=3)

    def status(self) -> IndexStatus:
        """Return a copy of the current scan status."""
        with self._condition:
            return {
                "state": self._status["state"],
                "processed": self._status["processed"],
                "total": self._status["total"],
                "error": self._status["error"],
            }

    def wait_until_ready(self, timeout: float = 30.0) -> bool:
        """Wait for background work to finish; return whether the index is ready."""
        with self._condition:
            self._condition.wait_for(
                lambda: self._status["state"] != "scanning" and self._pending == 0,
                timeout=timeout,
            )
            return self._status["state"] == "ready" and self._pending == 0

    def reconcile(self, *, rebuild: bool = False) -> None:
        """Schedule a full scan after ignore rules or workspace contents change."""
        if not isinstance(rebuild, bool):
            raise TypeError("rebuild must be a boolean")
        self._enqueue(_Task("reconcile", rebuild=rebuild))

    def rebuild(self) -> None:
        """Schedule a full index rebuild from Markdown files on disk."""
        self.reconcile(rebuild=True)

    def recheck_path(self, relative_path: str) -> None:
        """Reindex one changed note or reconcile a changed directory subtree."""
        relative = self._validated_relative_path(
            relative_path, allow_root=True, require_markdown=False
        )
        self._enqueue(_Task("path", path=relative))

    def search_catalog(
        self,
        query: str,
        expected_revision: int,
        is_current: Callable[[], bool],
        limit: int = 500,
    ) -> dict[str, object] | None:
        """Query the shared visible workspace catalog if fresh; else return None."""
        if self._ignore is None:
            return None
        result = self._catalog.search(query, expected_revision, is_current, limit)
        if result is None:
            with self._condition:
                should_reconcile = (
                    not self._closed
                    and self._started
                    and self._status["state"] != "scanning"
                )
            if should_reconcile:
                try:
                    self.reconcile()
                except RuntimeError:
                    pass
        return result

    def update_catalog_path(
        self, relative_path: str, *, is_directory: bool = False
    ) -> None:
        """Incrementally update one visible catalog entry after a filesystem change."""
        if self._ignore is None:
            return
        relative = self._validated_relative_path(
            relative_path, allow_root=True, require_markdown=False
        )
        if relative == ".":
            self._catalog.invalidate()
            return
        self._catalog.update_path(relative, is_directory=is_directory)

    def remove_catalog_path(
        self, relative_path: str, *, is_directory: bool = False
    ) -> None:
        """Incrementally remove one visible catalog entry or directory subtree."""
        if self._ignore is None:
            return
        relative = self._validated_relative_path(
            relative_path, allow_root=True, require_markdown=False
        )
        if relative == ".":
            self._catalog.invalidate()
            return
        self._catalog.remove_path(relative, is_directory=is_directory)

    def invalidate_catalog(self) -> None:
        """Drop the cached visible catalog so searches fall back until reconciled."""
        self._catalog.invalidate()

    def outgoing(self, source: str) -> list[LinkResult]:
        """Return visible Markdown note links from one saved note."""
        source_path = self._validated_relative_path(source)
        if (
            not self._ready()
            or self._hidden(source_path, is_directory=False)
            or not self._note_exists(source_path)
        ):
            return []
        with closing(self._connect()) as connection:
            return query_outgoing(
                connection,
                source_path,
                path_key=self._path_key,
                is_ready=self._ready,
                is_hidden=self._is_hidden_callback,
                note_exists=self._note_exists,
            )

    def backlinks(self, target: str) -> list[LinkResult]:
        """Return visible incoming links for an existing note."""
        target_path = self._validated_relative_path(target)
        if (
            not self._ready()
            or self._hidden(target_path, is_directory=False)
            or not self._note_exists(target_path)
        ):
            return []
        with closing(self._connect()) as connection:
            return query_backlinks(
                connection,
                target_path,
                path_key=self._path_key,
                is_ready=self._ready,
                is_hidden=self._is_hidden_callback,
                note_exists=self._note_exists,
                existing_note_sources=self._existing_note_sources,
            )

    def unresolved(self, source: str | None = None) -> list[LinkResult]:
        """Return visible links whose Markdown note targets are currently missing."""
        if not self._ready():
            return []
        source_path: str | None = None
        if source is not None:
            source_path = self._validated_relative_path(source)
            if self._hidden(source_path, is_directory=False):
                return []
        with closing(self._connect()) as connection:
            return query_unresolved(
                connection,
                source_path,
                path_key=self._path_key,
                is_ready=self._ready,
                is_hidden=self._is_hidden_callback,
                note_exists=self._note_exists,
            )

    def query_metadata(
        self, query: str, *, limit: int = 200
    ) -> MetadataQueryResult:
        """Query indexed note properties and tags using AND-combined filters."""
        if not isinstance(query, str):
            raise TypeError("query must be a string")
        if not isinstance(limit, int) or isinstance(limit, bool) or limit < 0:
            raise ValueError("limit must be a non-negative integer")
        if not self._ready():
            return empty_metadata_query(ready=False)
        with closing(self._connect()) as connection:
            return query_metadata(
                connection,
                query,
                limit=limit,
                is_ready=self._ready,
                is_hidden=self._is_hidden_callback,
                note_exists=self._note_exists,
            )

    def metadata_facets(self) -> MetadataFacetsResult:
        """Return distinct visible property key and tag counts across indexed notes."""
        if not self._ready():
            return {
                "ready": False,
                "property_keys": [],
                "tags": [],
                "malformed_notes": [],
            }
        with closing(self._connect()) as connection:
            return query_metadata_facets(
                connection,
                is_ready=self._ready,
                is_hidden=self._is_hidden_callback,
                note_exists=self._note_exists,
            )

    def _enqueue(self, task: _Task) -> None:
        with self._condition:
            if self._closed:
                raise RuntimeError("The workspace index is closed")
            if not self._started:
                raise RuntimeError("The workspace index has not been started")
            if task.kind == "path" and task.path is not None:
                path_key = self._path_key(task.path)
                if path_key in self._queued_paths:
                    return
                self._queued_paths.add(path_key)
            elif task.kind == "reconcile":
                if task.rebuild in self._queued_reconciles:
                    return
                self._queued_reconciles.add(task.rebuild)
            self._pending += 1
            if task.kind == "reconcile":
                self._status = {
                    "state": "scanning",
                    "processed": 0,
                    "total": None,
                    "error": self._last_error,
                }
            self._queue.put(task)
        if task.kind == "reconcile":
            self._publish_status()

    def _work(self) -> None:
        while True:
            task = self._queue.get()
            if task is None:
                return
            with self._condition:
                if self._closed:
                    return
                if task.kind == "path" and task.path is not None:
                    self._queued_paths.discard(self._path_key(task.path))
                elif task.kind == "reconcile":
                    self._queued_reconciles.discard(task.rebuild)
            error: str | None = None
            try:
                if task.kind == "reconcile":
                    self._reconcile_all(task.rebuild)
                elif task.path is not None:
                    self._reconcile_path(task.path)
            except Exception as exception:
                error = str(exception) or exception.__class__.__name__
            self._finish_task(task, error)

    def _finish_task(self, task: _Task, error: str | None) -> None:
        with self._condition:
            self._pending = max(0, self._pending - 1)
            if error is not None:
                self._last_error = error
            elif task.kind == "reconcile":
                self._last_error = None
            if self._pending:
                state: Literal["scanning", "ready", "error"] = (
                    "error"
                    if self._last_error
                    else (
                        "scanning" if self._status["state"] == "scanning" else "ready"
                    )
                )
            else:
                state = "error" if self._last_error else "ready"
            self._status = {
                "state": state,
                "processed": self._status["processed"],
                "total": self._status["total"],
                "error": self._last_error,
            }
            self._condition.notify_all()
        self._publish_status()

    def _set_progress(self, processed: int, total: int) -> None:
        with self._condition:
            self._status = {
                "state": "scanning",
                "processed": processed,
                "total": total,
                "error": self._last_error,
            }
            self._condition.notify_all()
        self._publish_status()

    def _publish_status(self) -> None:
        callback = self._on_status
        if callback is None:
            return
        try:
            callback(self.status())
        except Exception:
            # Notifications are wake-ups. The current status remains queryable.
            pass

    def _ready(self) -> bool:
        with self._condition:
            return not self._closed and self._status["state"] == "ready"

    def _reconcile_all(self, rebuild: bool) -> None:
        self._initialize_database()
        known_dirs: set[str] = {""}
        paths = self._collect_notes(
            self.root, collected_dirs=known_dirs, update_catalog=True
        )
        known_notes = {self._path_key(relative): relative for relative, _ in paths}
        validated_dirs: dict[str, Path] = {"": self.root}
        self._set_progress(0, len(paths))
        next_progress = time.monotonic() + PROGRESS_INTERVAL
        connection = self._connect()
        try:
            connection.execute("BEGIN IMMEDIATE")
            if rebuild:
                self._clear_all_tables(connection)
                existing_notes: dict[str, tuple[str, str, int, int]] = {}
            else:
                existing_notes = {
                    row["path_key"]: (
                        row["path"],
                        row["version"],
                        row["size_bytes"],
                        row["modified_ns"],
                    )
                    for row in connection.execute(
                        "SELECT path_key, path, version, size_bytes, modified_ns FROM notes"
                    )
                }
            seen: set[str] = set()
            for index, (relative, path) in enumerate(paths, start=1):
                if self._is_closed():
                    connection.rollback()
                    return
                self._index_note(
                    connection,
                    relative,
                    path,
                    existing_notes=existing_notes,
                    validated_dirs=validated_dirs,
                    known_notes=known_notes,
                    known_dirs=known_dirs,
                )
                seen.add(self._path_key(relative))
                now = time.monotonic()
                if index == len(paths) or now >= next_progress:
                    self._set_progress(index, len(paths))
                    next_progress = now + PROGRESS_INTERVAL
            for path_key in existing_notes:
                if path_key not in seen:
                    self._delete_note(connection, path_key)
            connection.commit()
        except Exception:
            connection.rollback()
            raise
        finally:
            connection.close()

    def _reconcile_path(self, relative: str) -> None:
        _load_link_extractor()
        try:
            path = self._absolute_path(relative)
            is_directory = path.is_dir()
            exists = path.exists()
            paths = (
                self._collect_notes(path)
                if exists and not self._hidden(relative, is_directory=is_directory)
                else []
            )
        except (OSError, ValueError) as error:
            LOGGER.warning("Skipping index path %s: %s", relative, error)
            is_directory = exists = False
            paths = []
        connection = self._connect()
        try:
            connection.execute("BEGIN IMMEDIATE")
            if relative == ".":
                self._clear_all_tables(connection)
            elif is_directory or not exists:
                self._delete_subtree(connection, relative)
            elif not paths:
                self._delete_note(connection, self._path_key(relative))
            for indexed_path, note_path in paths:
                if self._is_closed():
                    connection.rollback()
                    return
                self._index_note(connection, indexed_path, note_path)
            connection.commit()
        except Exception:
            connection.rollback()
            raise
        finally:
            connection.close()

    def _collect_notes(
        self,
        start: Path,
        *,
        collected_dirs: set[str] | None = None,
        update_catalog: bool = False,
    ) -> list[tuple[str, Path]]:
        if start.is_file():
            relative = start.relative_to(self.root).as_posix()
            if (
                self._is_markdown(relative)
                and not start.is_symlink()
                and not start.is_junction()
                and not self._hidden(relative, is_directory=False)
            ):
                return [(relative, start)]
            return []
        if not start.is_dir():
            return []

        catalog_builder: _CatalogBuilder | None = None
        catalog_epoch = 0

        def on_scan_error(error: OSError) -> None:
            if not isinstance(error, (FileNotFoundError, NotADirectoryError)):
                if error.filename is not None and Path(error.filename) == self.root:
                    raise error
                LOGGER.warning("Skipping unreadable index directory: %s", error)
                if catalog_builder is not None:
                    catalog_builder.record_error(error)

        paths: list[tuple[str, Path]] = []
        if self._ignore is not None:
            scan_revision: int | None = None
            if update_catalog and start == self.root:
                scan_revision = self._ignore.revision
                catalog_epoch = self._catalog.begin_build()
                catalog_builder = _CatalogBuilder(scan_revision)
            try:
                for dir_rel, _dir_path, visible_dirs, visible_files in self._ignore.walk_visible(
                    start,
                    on_error=on_scan_error,
                    cancelled=self._is_closed,
                    expected_revision=scan_revision,
                ):
                    if catalog_builder is not None:
                        catalog_builder.add_directory(dir_rel, visible_dirs, visible_files)
                    if collected_dirs is not None and dir_rel:
                        collected_dirs.add(self._path_key(dir_rel))
                    dir_prefix = f"{dir_rel}/" if dir_rel else ""
                    for entry in visible_files:
                        name = entry.name
                        if not self._is_markdown(name):
                            continue
                        try:
                            info = entry.stat(follow_symlinks=False)
                        except OSError as error:
                            on_scan_error(error)
                            continue
                        if _is_regular_non_junction(info):
                            paths.append((f"{dir_prefix}{name}", Path(entry.path)))
            except Exception:
                if catalog_builder is not None:
                    self._catalog.abort_build(catalog_epoch)
                raise
            if catalog_builder is not None:
                if (
                    self._is_closed()
                    or self._ignore.revision != scan_revision
                ):
                    self._catalog.abort_build(catalog_epoch)
                else:
                    self._catalog.finish_build(catalog_epoch, catalog_builder.build())
            paths.sort(key=lambda item: (self._path_key(item[0]), item[0]))
            return paths

        # Fallback path when no WorkspaceIgnore instance was supplied.
        try:
            start_inside = (
                not start.is_symlink()
                and not start.is_junction()
                and start.resolve().is_relative_to(self.root)
            )
        except OSError as error:
            on_scan_error(error)
            return []
        if not start_inside:
            return []

        start_rel = "" if start == self.root else start.relative_to(self.root).as_posix()
        pending: list[tuple[str, str]] = [(str(start), start_rel)]
        while pending:
            folder, dir_rel = pending.pop()
            if collected_dirs is not None and dir_rel:
                collected_dirs.add(self._path_key(dir_rel))
            try:
                with os.scandir(folder) as entries:
                    raw_entries = list(entries)
            except OSError as error:
                on_scan_error(error)
                continue
            dir_prefix = f"{dir_rel}/" if dir_rel else ""
            subfolders: list[tuple[str, str]] = []
            for entry in raw_entries:
                name = entry.name
                try:
                    is_dir = entry.is_dir(follow_symlinks=False)
                except OSError as error:
                    on_scan_error(error)
                    continue
                relative = f"{dir_prefix}{name}"
                if is_dir:
                    if name.casefold() in (".git", ".pynepad"):
                        continue
                    try:
                        info = entry.stat(follow_symlinks=False)
                    except OSError as error:
                        on_scan_error(error)
                        continue
                    if not _is_real_directory(info):
                        continue
                    if self._hidden(relative, is_directory=True):
                        continue
                    if collected_dirs is not None:
                        collected_dirs.add(self._path_key(relative))
                    subfolders.append((entry.path, relative))
                    continue
                if not self._is_markdown(name):
                    continue
                if self._hidden(relative, is_directory=False):
                    continue
                try:
                    info = entry.stat(follow_symlinks=False)
                except OSError as error:
                    on_scan_error(error)
                    continue
                if _is_regular_non_junction(info):
                    paths.append((relative, Path(entry.path)))
            pending.extend(reversed(subfolders))
        paths.sort(key=lambda item: (self._path_key(item[0]), item[0]))
        return paths

    def _validated_parent_dir(
        self, parent_rel: str, validated_dirs: dict[str, Path]
    ) -> Path:
        cached = validated_dirs.get(parent_rel)
        if cached is not None:
            return cached
        current = self.root
        prefix = ""
        for part in parent_rel.split("/"):
            prefix = f"{prefix}/{part}" if prefix else part
            next_cached = validated_dirs.get(prefix)
            if next_cached is not None:
                current = next_cached
                continue
            current = current / part
            if current.is_symlink() or current.is_junction():
                raise ValueError("Cannot index through a link or junction")
            if not current.resolve().is_relative_to(self.root):
                raise ValueError("Indexed paths must stay inside the workspace")
            validated_dirs[prefix] = current
        return current

    def _resolve_link_for_reconcile(
        self,
        relative: str,
        href: str,
        known_notes: dict[str, str],
        known_dirs: set[str],
    ) -> tuple[str, str]:
        if isinstance(href, str) and href:
            parts = urlsplit(href)
            if not (parts.scheme or parts.netloc or parts.query):
                decoded = unquote(parts.path)
                if not (
                    "\\" in decoded
                    or "\x00" in decoded
                    or ":" in decoded
                    or decoded.startswith("/")
                ):
                    if not decoded:
                        return relative, unquote(parts.fragment)
                    source_parent = posixpath.dirname(relative)
                    current_parts = source_parent.split("/") if source_parent else []
                    safe = True
                    raw_parts = decoded.split("/")
                    last_index = len(raw_parts) - 1
                    for idx, part in enumerate(raw_parts):
                        if part in ("", "."):
                            continue
                        if part == "..":
                            if not current_parts:
                                safe = False
                                break
                            current_parts.pop()
                            continue
                        if ntpath.isreserved(part):
                            safe = False
                            break
                        current_parts.append(part)
                        if idx < last_index:
                            dir_key = self._path_key("/".join(current_parts))
                            if dir_key not in known_dirs:
                                safe = False
                                break
                    if safe and current_parts:
                        matched = known_notes.get(
                            self._path_key("/".join(current_parts))
                        )
                        if matched is not None:
                            return matched, unquote(parts.fragment)
        return resolve_note_link(self.root, relative, href)

    def _index_note(
        self,
        connection: sqlite3.Connection,
        relative: str,
        path: Path,
        *,
        existing_notes: dict[str, tuple[str, str, int, int]] | None = None,
        validated_dirs: dict[str, Path] | None = None,
        known_notes: dict[str, str] | None = None,
        known_dirs: set[str] | None = None,
    ) -> None:
        path_key = self._path_key(relative)
        try:
            if validated_dirs is not None:
                parent_rel, _, name = relative.rpartition("/")
                parent_dir = self._validated_parent_dir(parent_rel, validated_dirs)
                path = parent_dir / name
                info = path.stat(follow_symlinks=False)
                if not _is_regular_non_junction(info):
                    self._delete_note(connection, path_key)
                    return
            else:
                path = self._absolute_path(relative)
                info = path.stat()
                if not stat.S_ISREG(info.st_mode):
                    self._delete_note(connection, path_key)
                    return
            if existing_notes is not None:
                existing_tuple = existing_notes.get(path_key)
                if (
                    existing_tuple is not None
                    and existing_tuple[0] == relative
                    and existing_tuple[2] == info.st_size
                    and existing_tuple[3] == info.st_mtime_ns
                ):
                    return
            raw = path.read_bytes()
        except (OSError, ValueError) as error:
            if not isinstance(error, (FileNotFoundError, NotADirectoryError)):
                LOGGER.warning("Skipping index note %s: %s", relative, error)
            self._delete_note(connection, path_key)
            return
        version = hashlib.sha256(raw).hexdigest()
        if existing_notes is not None:
            existing_tuple = existing_notes.get(path_key)
        else:
            row = connection.execute(
                "SELECT path, version, size_bytes, modified_ns FROM notes WHERE path_key = ?",
                (path_key,),
            ).fetchone()
            existing_tuple = (
                (row["path"], row["version"], row["size_bytes"], row["modified_ns"])
                if row is not None
                else None
            )
        if (
            existing_tuple is not None
            and existing_tuple[1] == version
            and existing_tuple[0] == relative
        ):
            if existing_tuple[2] != len(raw) or existing_tuple[3] != info.st_mtime_ns:
                connection.execute(
                    """
                    UPDATE notes SET size_bytes = ?, modified_ns = ?
                    WHERE path_key = ?
                    """,
                    (len(raw), info.st_mtime_ns, path_key),
                )
            return

        self._delete_note(connection, path_key)
        try:
            content = raw.decode("utf-8-sig")
        except UnicodeDecodeError:
            connection.execute(
                """
                INSERT INTO notes (
                    path_key, path, version, size_bytes, modified_ns, frontmatter_error
                ) VALUES (?, ?, ?, ?, ?, ?)
                """,
                (path_key, relative, version, len(raw), info.st_mtime_ns, None),
            )
            return

        split = split_frontmatter(content)
        if split is not None:
            frontmatter = extract_frontmatter_metadata(split.inner_yaml)
            frontmatter_error = frontmatter.error
            properties = frontmatter.properties
            frontmatter_tags = frontmatter.tags
            body = content[split.body_start_char :]
        else:
            frontmatter_error = None
            properties = ()
            frontmatter_tags = ()
            body = content

        merged_tags: list[str] = []
        seen_tags: set[str] = set()
        for tag in (*frontmatter_tags, *extract_markdown_tags(body)):
            tag_lower = tag.casefold()
            if tag_lower in seen_tags:
                continue
            seen_tags.add(tag_lower)
            merged_tags.append(tag)

        connection.execute(
            """
            INSERT INTO notes (
                path_key, path, version, size_bytes, modified_ns, frontmatter_error
            ) VALUES (?, ?, ?, ?, ?, ?)
            """,
            (
                path_key,
                relative,
                version,
                len(raw),
                info.st_mtime_ns,
                frontmatter_error,
            ),
        )
        if properties:
            connection.executemany(
                """
                INSERT INTO note_properties (
                    source_key, source, prop_key, prop_key_lower,
                    value_text, value_lower, value_type
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                [
                    (
                        path_key,
                        relative,
                        prop.key,
                        prop.key.casefold(),
                        prop.value_text,
                        prop.value_text.casefold(),
                        prop.value_type,
                    )
                    for prop in properties
                ],
            )
        if merged_tags:
            connection.executemany(
                """
                INSERT INTO note_tags (source_key, source, tag, tag_lower)
                VALUES (?, ?, ?, ?)
                """,
                [
                    (path_key, relative, tag, tag.casefold())
                    for tag in merged_tags
                ],
            )

        links = self._extract_links(content)
        if not links:
            return
        content_bytes = content.encode("utf-8")
        line_starts = self._line_starts(content_bytes)
        use_fast_resolve = known_notes is not None and known_dirs is not None
        link_rows: list[tuple[object, ...]] = []
        for destination, start, end in links:
            try:
                if use_fast_resolve:
                    target_path, fragment = self._resolve_link_for_reconcile(
                        relative, destination, known_notes, known_dirs
                    )
                else:
                    target_path, fragment = resolve_note_link(
                        self.root, relative, destination
                    )
            except (OSError, ValueError):
                continue
            if not self._is_markdown(target_path):
                continue
            line, column = self._line_column(content_bytes, line_starts, start)
            excerpt, highlight_start, highlight_end = build_link_excerpt(
                content_bytes, line_starts, start, end, destination
            )
            link_rows.append(
                (
                    path_key,
                    relative,
                    self._path_key(target_path),
                    target_path,
                    fragment,
                    destination,
                    line,
                    column,
                    start,
                    end,
                    excerpt,
                    highlight_start,
                    highlight_end,
                )
            )
        if link_rows:
            connection.executemany(
                """
                INSERT INTO links (
                    source_key, source, target_key, target, fragment, destination,
                    line, column_number, byte_start, byte_end,
                    excerpt, highlight_start, highlight_end
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                link_rows,
            )

    @staticmethod
    def _extract_links(markdown: str) -> list[tuple[str, int, int]]:
        """Return normalized link destinations and source byte ranges."""
        extract_links = _load_link_extractor()
        split = split_frontmatter(markdown)
        if split is None:
            return extract_links(markdown)

        body_byte_offset = len(markdown[: split.body_start_char].encode("utf-8"))
        frontmatter_links: list[tuple[str, int, int]] = []
        scalars = extract_frontmatter_string_scalars(split.inner_yaml)
        if scalars is not None:
            last_fm_start = -1
            for scalar in scalars:
                leading_match = _LEADING_WS_RE.match(scalar.value)
                leading_ws = leading_match.group(0) if leading_match else ""
                strip_leading = len(leading_ws) >= 4 or "\t" in leading_ws
                strip_offset = len(leading_ws) if strip_leading else 0
                scalar_text = (
                    scalar.value[strip_offset:] if strip_leading else scalar.value
                )
                scalar_links = extract_links(scalar_text)
                if not scalar_links:
                    continue

                node_start_char = split.inner_start_char + scalar.start_char
                node_end_char = split.inner_start_char + scalar.end_char
                node_byte_start = len(markdown[:node_start_char].encode("utf-8"))
                node_byte_end = len(markdown[:node_end_char].encode("utf-8"))
                quote_offset = 1 if scalar.style in ('"', "'") else 0
                raw_node_text = markdown[node_start_char:node_end_char]
                prefix_match = _YAML_PROPERTY_PREFIX_RE.match(raw_node_text)
                if prefix_match is not None and prefix_match.end() < len(raw_node_text):
                    prefix_text = prefix_match.group(0)
                    token_byte_start = node_byte_start + len(
                        prefix_text.encode("utf-8")
                    )
                    raw_node_bytes = raw_node_text[prefix_match.end() :].encode("utf-8")
                else:
                    token_byte_start = node_byte_start
                    raw_node_bytes = raw_node_text.encode("utf-8")
                exact_raw = (
                    scalar.style in ("", '"', "'")
                    and len(raw_node_bytes) >= 2 * quote_offset
                    and raw_node_bytes[
                        quote_offset : len(raw_node_bytes) - quote_offset
                    ]
                    == scalar.value.encode("utf-8")
                )

                for destination, link_start, link_end in scalar_links:
                    raw_start = (
                        token_byte_start + quote_offset + strip_offset + link_start
                    )
                    byte_start = min(
                        raw_start,
                        max(token_byte_start, node_byte_end - 1),
                    )
                    if byte_start <= last_fm_start:
                        byte_start = last_fm_start + 1
                    if byte_start >= body_byte_offset:
                        continue
                    last_fm_start = byte_start

                    span_end = byte_start + (link_end - link_start)
                    candidate_end = (
                        span_end if exact_raw else max(node_byte_end, span_end)
                    )
                    byte_end = max(
                        byte_start + 1,
                        min(body_byte_offset, candidate_end),
                    )
                    frontmatter_links.append((destination, byte_start, byte_end))

        body_links = [
            (destination, start + body_byte_offset, end + body_byte_offset)
            for destination, start, end in extract_links(
                markdown[split.body_start_char :]
            )
        ]
        return frontmatter_links + body_links

    @staticmethod
    def _line_starts(source: bytes) -> list[int]:
        line_starts = [0]
        pos = source.find(b"\n")
        while pos != -1:
            pos += 1
            line_starts.append(pos)
            pos = source.find(b"\n", pos)
        return line_starts

    @staticmethod
    def _line_column(
        source: bytes, line_starts: list[int], byte_offset: int
    ) -> tuple[int, int]:
        line_index = bisect_right(line_starts, byte_offset) - 1
        line_start = line_starts[line_index]
        prefix = source[line_start:byte_offset].decode("utf-8", errors="replace")
        utf16_units = len(prefix.encode("utf-16-le")) // 2
        return line_index + 1, utf16_units + 1

    @staticmethod
    def _clear_all_tables(connection: sqlite3.Connection) -> None:
        connection.execute("DELETE FROM links")
        connection.execute("DELETE FROM note_properties")
        connection.execute("DELETE FROM note_tags")
        connection.execute("DELETE FROM notes")

    def _delete_note(self, connection: sqlite3.Connection, path_key: str) -> None:
        connection.execute("DELETE FROM links WHERE source_key = ?", (path_key,))
        connection.execute(
            "DELETE FROM note_properties WHERE source_key = ?", (path_key,)
        )
        connection.execute("DELETE FROM note_tags WHERE source_key = ?", (path_key,))
        connection.execute("DELETE FROM notes WHERE path_key = ?", (path_key,))

    def _delete_subtree(self, connection: sqlite3.Connection, relative: str) -> None:
        path_key = self._path_key(relative)
        rows = connection.execute(
            """
            SELECT path_key FROM notes
            WHERE path_key = ? OR substr(path_key, 1, length(?) + 1) = ? || '/'
            """,
            (path_key, path_key, path_key),
        ).fetchall()
        for row in rows:
            self._delete_note(connection, row["path_key"])

    def _note_exists(self, relative: str) -> bool:
        try:
            return self._absolute_path(relative).is_file()
        except (OSError, RuntimeError, ValueError):
            return False

    def _existing_note_sources(self, relatives: set[str]) -> set[str]:
        """Check indexed source files with one safe parent validation per folder."""
        by_parent: dict[str, dict[str, set[str]]] = {}
        for relative in relatives:
            parent, _, name = relative.rpartition("/")
            if not name:
                continue
            safe_parent = parent or "."
            names = by_parent.setdefault(safe_parent, {})
            names.setdefault(os.path.normcase(name), set()).add(relative)

        existing: set[str] = set()
        reparse_flag = getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400)

        def add_directly(names: dict[str, set[str]]) -> None:
            for relatives_for_name in names.values():
                for relative in relatives_for_name:
                    if self._note_exists(relative):
                        existing.add(relative)

        for parent, expected_names in by_parent.items():
            if len(expected_names) < 8:
                add_directly(expected_names)
                continue

            parent_existing: set[str] = set()
            remaining_names = set(expected_names)
            try:
                directory = self._absolute_path(parent)
                scan_limit = max(128, min(2_048, len(remaining_names) * 8))
                scanned = 0
                with os.scandir(directory) as entries:
                    for entry in entries:
                        scanned += 1
                        relatives = expected_names.get(os.path.normcase(entry.name))
                        if relatives:
                            try:
                                info = entry.stat(follow_symlinks=False)
                            except OSError:
                                pass
                            else:
                                remaining_names.discard(os.path.normcase(entry.name))
                                attributes = getattr(info, "st_file_attributes", 0)
                                if stat.S_ISREG(info.st_mode) and not attributes & reparse_flag:
                                    parent_existing.update(relatives)
                        if not remaining_names or scanned >= scan_limit:
                            break
                if (
                    directory.is_symlink()
                    or directory.is_junction()
                    or not directory.resolve(strict=True).is_relative_to(self.root)
                ):
                    add_directly(expected_names)
                    continue
                existing.update(parent_existing)
                for name in remaining_names:
                    for relative in expected_names[name]:
                        if self._note_exists(relative):
                            existing.add(relative)
            except (OSError, RuntimeError, ValueError):
                add_directly(expected_names)
        return existing

    def _hidden(self, relative: str, *, is_directory: bool) -> bool:
        return self._is_hidden_callback(relative, is_directory)

    def _absolute_path(self, relative: str) -> Path:
        if relative == ".":
            return self.root
        current = self.root
        for part in relative.split("/"):
            current /= part
            if current.is_symlink() or current.is_junction():
                raise ValueError("Cannot index through a link or junction")
            if not current.resolve().is_relative_to(self.root):
                raise ValueError("Indexed paths must stay inside the workspace")
        return current

    @staticmethod
    def _path_key(relative: str) -> str:
        return os.path.normcase(relative).replace("\\", "/")

    @staticmethod
    def _is_markdown(path: str) -> bool:
        return path.lower().endswith(".md")

    def _validated_relative_path(
        self,
        relative: str,
        *,
        allow_root: bool = False,
        require_markdown: bool = True,
    ) -> str:
        if not isinstance(relative, str) or not relative or "\\" in relative:
            raise ValueError("Expected a workspace-relative POSIX path")
        if relative == "." and allow_root:
            return relative
        path = PurePosixPath(relative)
        if (
            path.is_absolute()
            or not path.parts
            or any(part in ("", ".", "..") for part in path.parts)
            or path.as_posix() != relative
            or ":" in relative
        ):
            raise ValueError("Expected a canonical workspace-relative path")
        if require_markdown and not self._is_markdown(relative):
            raise ValueError("Expected a Markdown note path")
        return relative

    def _is_closed(self) -> bool:
        with self._condition:
            return self._closed


def _load_link_extractor() -> Callable[[str], list[tuple[str, int, int]]]:
    """Load only a link extractor new enough to build the current index schema."""
    try:
        _markdown_links = importlib.import_module("backend.services._markdown_links")
    except ImportError as error:
        raise RuntimeError(
            "The Markdown link extension is not built. Rebuild it with "
            "`maturin develop --release --locked` before indexing this workspace."
        ) from error

    version = getattr(_markdown_links, "EXTRACTOR_VERSION", 0)
    extract_links = getattr(_markdown_links, "extract_links", None)
    if (
        not isinstance(version, int)
        or version < LINK_EXTRACTOR_VERSION
        or not callable(extract_links)
    ):
        raise RuntimeError(
            "The Markdown link extension is outdated and cannot safely update "
            f"index schema v{INDEX_SCHEMA_VERSION}. Rebuild it with "
            "`maturin develop --release --locked` before indexing this workspace."
        )
    return extract_links
