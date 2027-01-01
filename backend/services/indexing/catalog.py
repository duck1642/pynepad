"""Compact thread-safe visible workspace entry catalog."""

import array
import os
import stat
import threading
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

from backend.services.workspace_ignore import (
    WorkspaceIgnore,
    _is_real_directory,
    _is_regular_non_junction,
)

_MAX_CATALOG_OVERLAY = 5_000
_MAX_CATALOG_BUILD_EVENTS = 256
_MAX_CATALOG_SUBTREE_WALK = 2_000
_MAX_UINT32 = 0xFFFFFFFF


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
