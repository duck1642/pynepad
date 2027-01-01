"""WorkspaceIndex background worker and query facade."""

import logging
import queue
import sqlite3
import threading
import time
from collections.abc import Callable
from contextlib import closing
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from backend.services.index_queries import (
    query_backlinks,
    query_metadata,
    query_metadata_facets,
    query_outgoing,
    query_unresolved,
)
from backend.services.index_schema import (
    IndexStatus,
    LinkResult,
    MetadataFacetsResult,
    MetadataQueryResult,
    empty_metadata_query,
)
from backend.services.indexing.catalog import _WorkspaceCatalog
from backend.services.indexing.extraction import (
    _load_link_extractor,
    extract_links,
    line_column,
    line_starts,
    resolve_link_for_reconcile,
)
from backend.services.indexing.scanner import (
    absolute_path,
    collect_notes,
    existing_note_sources,
    is_markdown,
    path_key,
    validated_parent_dir,
    validated_relative_path,
)
from backend.services.indexing.writer import (
    clear_all_tables,
    connect,
    delete_note,
    delete_subtree,
    index_note,
    initialize_database,
)
from backend.services.workspace_ignore import WorkspaceIgnore

LOGGER = logging.getLogger("backend.services.indexing")
PROGRESS_INTERVAL = 0.1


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
        return connect(self.database_path)

    def _initialize_database(self) -> None:
        initialize_database(self.database_path)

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
                existing_note_sources=self._existing_note_sources,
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
                key = self._path_key(task.path)
                if key in self._queued_paths:
                    return
                self._queued_paths.add(key)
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
            for key in existing_notes:
                if key not in seen:
                    self._delete_note(connection, key)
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
        return collect_notes(
            self.root,
            start,
            ignore=self._ignore,
            catalog=self._catalog,
            is_hidden=self._is_hidden_callback,
            is_closed=self._is_closed,
            collected_dirs=collected_dirs,
            update_catalog=update_catalog,
        )

    def _validated_parent_dir(
        self, parent_rel: str, validated_dirs: dict[str, Path]
    ) -> Path:
        return validated_parent_dir(self.root, parent_rel, validated_dirs)

    def _resolve_link_for_reconcile(
        self,
        relative: str,
        href: str,
        known_notes: dict[str, str],
        known_dirs: set[str],
    ) -> tuple[str, str]:
        return resolve_link_for_reconcile(
            self.root, relative, href, known_notes, known_dirs
        )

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
        index_note(
            self.root,
            connection,
            relative,
            path,
            existing_notes=existing_notes,
            validated_dirs=validated_dirs,
            known_notes=known_notes,
            known_dirs=known_dirs,
        )

    @staticmethod
    def _extract_links(markdown: str) -> list[tuple[str, int, int]]:
        """Return normalized link destinations and source byte ranges."""
        return extract_links(markdown)

    @staticmethod
    def _line_starts(source: bytes) -> list[int]:
        return line_starts(source)

    @staticmethod
    def _line_column(
        source: bytes, starts: list[int], byte_offset: int
    ) -> tuple[int, int]:
        return line_column(source, starts, byte_offset)

    @staticmethod
    def _clear_all_tables(connection: sqlite3.Connection) -> None:
        clear_all_tables(connection)

    def _delete_note(self, connection: sqlite3.Connection, key: str) -> None:
        delete_note(connection, key)

    def _delete_subtree(self, connection: sqlite3.Connection, relative: str) -> None:
        delete_subtree(connection, relative)

    def _note_exists(self, relative: str) -> bool:
        try:
            return self._absolute_path(relative).is_file()
        except (OSError, RuntimeError, ValueError):
            return False

    def _existing_note_sources(self, relatives: set[str]) -> set[str]:
        """Check indexed source files with one safe parent validation per folder."""
        return existing_note_sources(
            self.root,
            relatives,
            resolve_path=self._absolute_path,
            check_exists=self._note_exists,
        )

    def _hidden(self, relative: str, *, is_directory: bool) -> bool:
        return self._is_hidden_callback(relative, is_directory)

    def _absolute_path(self, relative: str) -> Path:
        return absolute_path(self.root, relative)

    @staticmethod
    def _path_key(relative: str) -> str:
        return path_key(relative)

    @staticmethod
    def _is_markdown(path: str) -> bool:
        return is_markdown(path)

    def _validated_relative_path(
        self,
        relative: str,
        *,
        allow_root: bool = False,
        require_markdown: bool = True,
    ) -> str:
        return validated_relative_path(
            relative,
            allow_root=allow_root,
            require_markdown=require_markdown,
        )

    def _is_closed(self) -> bool:
        with self._condition:
            return self._closed
