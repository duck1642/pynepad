"""Apply pynepad's layered, workspace-local ignore rules."""

from __future__ import annotations

import errno
import os
import re
import stat
import sys
import threading
from collections.abc import Callable, Iterable, Iterator
from contextlib import AbstractContextManager
from pathlib import Path
from typing import BinaryIO

from pathspec.gitignore import GitIgnoreSpec
from pathspec.patterns.gitignore import GitIgnorePatternError

IGNORE_FILENAME = ".pynepadignore"
_IGNORE_FILENAME_CASEFOLD = IGNORE_FILENAME.casefold()
_ALWAYS_HIDDEN = frozenset({".git", ".pynepad"})
_SIMPLE_NAME_RE = re.compile(r"^[A-Za-z0-9._-]+$")


class _FastBasenameMatcher:
    """Exact O(1) matcher for simple, positive-only basename/extension ignore files."""

    __slots__ = ("dir_exact", "all_exact", "dir_suffixes", "all_suffixes")

    def __init__(
        self,
        dir_exact: frozenset[str],
        all_exact: frozenset[str],
        dir_suffixes: tuple[str, ...],
        all_suffixes: tuple[str, ...],
    ) -> None:
        self.dir_exact = dir_exact
        self.all_exact = all_exact
        self.dir_suffixes = dir_suffixes
        self.all_suffixes = all_suffixes

    def matches(self, name: str, is_directory: bool) -> bool:
        if name in self.all_exact:
            return True
        if self.all_suffixes and name.endswith(self.all_suffixes):
            return True
        if is_directory:
            if name in self.dir_exact:
                return True
            if self.dir_suffixes and name.endswith(self.dir_suffixes):
                return True
        return False


def _compile_fast_matcher(content: str) -> _FastBasenameMatcher | None:
    """Build a basename fast matcher only when every active line is a simple positive rule."""
    dir_exact: set[str] = set()
    all_exact: set[str] = set()
    dir_suffixes: list[str] = []
    all_suffixes: list[str] = []
    for raw in content.splitlines():
        if not raw or raw.startswith("#"):
            continue
        is_dir_only = raw.endswith("/")
        body = raw[:-1] if is_dir_only else raw
        if body.startswith("*.") and _SIMPLE_NAME_RE.match(body[2:]):
            suffix = body[1:]
            if is_dir_only:
                dir_suffixes.append(suffix)
            else:
                all_suffixes.append(suffix)
        elif _SIMPLE_NAME_RE.match(body):
            if is_dir_only:
                dir_exact.add(body)
            else:
                all_exact.add(body)
        else:
            return None
    if not (dir_exact or all_exact or dir_suffixes or all_suffixes):
        return None
    return _FastBasenameMatcher(
        frozenset(dir_exact),
        frozenset(all_exact),
        tuple(dir_suffixes),
        tuple(all_suffixes),
    )


def _is_mount_point(info: os.stat_result) -> bool:
    return sys.platform == "win32" and (
        getattr(info, "st_reparse_tag", 0) == stat.IO_REPARSE_TAG_MOUNT_POINT
    )


def _is_real_directory(info: os.stat_result) -> bool:
    """Return True for directories that are not symlinks or Windows mount points."""
    return stat.S_ISDIR(info.st_mode) and not _is_mount_point(info)


def _is_regular_non_junction(info: os.stat_result) -> bool:
    """Return True for regular files, rejecting symlinks and Windows mount points."""
    return stat.S_ISREG(info.st_mode) and not _is_mount_point(info)


def open_shared_binary(
    path: Path, *, pre_stat: os.stat_result | None = None
) -> BinaryIO:
    """Open a regular non-link file for binary reading without blocking writers/deleters."""
    target = Path(path)
    info = pre_stat if pre_stat is not None else target.lstat()
    if stat.S_ISLNK(info.st_mode) or not _is_regular_non_junction(info):
        raise OSError(errno.EINVAL, "Expected a regular non-link file", str(target))

    if sys.platform != "win32":
        flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
        descriptor = os.open(target, flags)
        try:
            opened = os.fstat(descriptor)
            if (
                not stat.S_ISREG(opened.st_mode)
                or (opened.st_dev, opened.st_ino) != (info.st_dev, info.st_ino)
            ):
                raise OSError(errno.EINVAL, "File changed while opening", str(target))
            return os.fdopen(descriptor, "rb")
        except BaseException:
            os.close(descriptor)
            raise

    import msvcrt

    import pywintypes
    import win32con
    import win32file

    open_reparse_flag = getattr(win32con, "FILE_FLAG_OPEN_REPARSE_POINT", 0x00200000)
    try:
        handle = win32file.CreateFile(
            str(target),
            win32con.GENERIC_READ,
            win32con.FILE_SHARE_READ
            | win32con.FILE_SHARE_WRITE
            | win32con.FILE_SHARE_DELETE,
            None,
            win32con.OPEN_EXISTING,
            win32con.FILE_ATTRIBUTE_NORMAL | open_reparse_flag,
            None,
        )
    except pywintypes.error as error:
        if error.winerror in (2, 3):
            raise FileNotFoundError(
                errno.ENOENT, error.strerror, str(target), error.winerror
            ) from error
        if error.winerror in (5, 32):
            raise PermissionError(
                errno.EACCES, error.strerror, str(target), error.winerror
            ) from error
        raise OSError(None, error.strerror, str(target), error.winerror) from error

    try:
        fd = msvcrt.open_osfhandle(int(handle), os.O_RDONLY | os.O_BINARY)
    except OSError:
        handle.Close()
        raise
    handle.Detach()
    stream = os.fdopen(fd, "rb")
    try:
        opened = os.fstat(stream.fileno())
        reparse = getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x0400)
        if (
            not stat.S_ISREG(opened.st_mode)
            or (getattr(opened, "st_file_attributes", 0) & reparse)
            or (opened.st_dev, opened.st_ino) != (info.st_dev, info.st_ino)
        ):
            raise OSError(errno.EINVAL, "File changed or is a link", str(target))
        return stream
    except BaseException:
        stream.close()
        raise


def _read_rules(path: Path) -> str:
    if sys.platform != "win32":
        return path.read_text(encoding="utf-8-sig", errors="replace")

    import msvcrt

    import pywintypes
    import win32con
    import win32file

    # Let Windows writers replace or remove a rule file while we read it.
    try:
        handle = win32file.CreateFile(
            str(path),
            win32con.GENERIC_READ,
            win32con.FILE_SHARE_READ
            | win32con.FILE_SHARE_WRITE
            | win32con.FILE_SHARE_DELETE,
            None,
            win32con.OPEN_EXISTING,
            win32con.FILE_ATTRIBUTE_NORMAL,
            None,
        )
    except pywintypes.error as error:
        raise OSError(None, error.strerror, path, error.winerror) from error
    try:
        fd = msvcrt.open_osfhandle(int(handle), os.O_RDONLY | os.O_BINARY)
    except OSError:
        handle.Close()
        raise
    handle.Detach()
    with os.fdopen(fd, encoding="utf-8-sig", errors="replace") as stream:
        return stream.read()


def _compile_rules(content: str) -> GitIgnoreSpec:
    """Compile valid patterns while preserving usable rules around malformed lines."""
    lines = content.splitlines()
    try:
        return GitIgnoreSpec.from_lines(lines)
    except (GitIgnorePatternError, re.PatternError):
        valid_lines: list[str] = []
        for line in lines:
            try:
                GitIgnoreSpec.from_lines((line,))
            except (GitIgnorePatternError, re.PatternError):
                continue
            valid_lines.append(line)
        return GitIgnoreSpec.from_lines(valid_lines)


class WorkspaceIgnore:
    """Resolve `.pynepadignore` rules relative to a workspace root.

    Patterns use Git's ignore matcher. Each directory's rules are relative to
    that directory; deeper ignore files take precedence over ancestor files.
    Watchers should call :meth:`invalidate` when an ignore file or directory
    layout changes. Hidden directories prune their subtree before nested rules
    are loaded.
    """

    def __init__(
        self, root: Path, *, internal_directories: tuple[Path, ...] = ()
    ) -> None:
        self.root = Path(root).resolve(strict=True)
        if not self.root.is_dir():
            raise NotADirectoryError(str(root))
        self._internal_prefixes: list[tuple[str, ...]] = []
        for path in internal_directories:
            directory = path.resolve()
            if self.root.is_relative_to(directory):
                self._internal_prefixes.append(())
            elif directory.is_relative_to(self.root):
                parts = directory.relative_to(self.root).parts
                self._internal_prefixes.append(
                    tuple(os.path.normcase(part) for part in parts)
                )
        self._lock = threading.RLock()
        self._cache: dict[tuple[str, ...], GitIgnoreSpec | None] = {}
        self._fast_cache: dict[tuple[str, ...], _FastBasenameMatcher | None] = {}
        self._ignore_dirs: set[tuple[str, ...]] = set()
        self._root_rules_text: str | None = None
        self._nested_ignore_cache: tuple[int, list[tuple[str, str]]] | None = None
        self._revision = 0

    @property
    def revision(self) -> int:
        """Return the rule generation used to reject stale service results."""
        with self._lock:
            return self._revision

    def invalidate(self, directory: str | None = None) -> int:
        """Invalidate one ignore file, or all files, and return the new revision."""
        base = () if directory is None else self._relative_parts(directory)
        with self._lock:
            if directory is None:
                self._cache.clear()
                self._fast_cache.clear()
                self._ignore_dirs.clear()
                self._root_rules_text = None
            else:
                self._cache.pop(base, None)
                self._fast_cache.pop(base, None)
                self._ignore_dirs.discard(base)
                if os.name == "nt":
                    base_norm = tuple(os.path.normcase(part) for part in base)
                    for key in [
                        existing
                        for existing in self._ignore_dirs
                        if tuple(os.path.normcase(part) for part in existing)
                        == base_norm
                    ]:
                        self._ignore_dirs.discard(key)
                    for key in [
                        existing
                        for existing in self._cache
                        if tuple(os.path.normcase(part) for part in existing)
                        == base_norm
                    ]:
                        self._cache.pop(key, None)
                        self._fast_cache.pop(key, None)
                if not base:
                    self._root_rules_text = None
            self._nested_ignore_cache = None
            self._revision += 1
            return self._revision

    def invalidate_subtree(
        self, directory: str, *, bump_on_cached: bool = False
    ) -> bool:
        """Drop cached rule state for one directory subtree.

        Return True if the revision was incremented (because a known ignore file
        lay inside the subtree, or ``bump_on_cached`` was set and cached entries
        were evicted).
        """
        target = self._relative_parts(directory)
        if not target:
            self.invalidate()
            return True
        target_norm = tuple(os.path.normcase(part) for part in target)
        prefix_len = len(target_norm)
        removed_ignore = False
        removed_cached = False
        with self._lock:
            for key in [
                existing
                for existing in self._ignore_dirs
                if len(existing) >= prefix_len
                and tuple(os.path.normcase(part) for part in existing[:prefix_len])
                == target_norm
            ]:
                self._ignore_dirs.discard(key)
                removed_ignore = True
            for key in [
                existing
                for existing in self._cache
                if len(existing) >= prefix_len
                and tuple(os.path.normcase(part) for part in existing[:prefix_len])
                == target_norm
            ]:
                self._cache.pop(key, None)
                self._fast_cache.pop(key, None)
                removed_cached = True
            self._nested_ignore_cache = None
            should_bump = removed_ignore or (bump_on_cached and removed_cached)
            if should_bump:
                self._revision += 1
            return should_bump

    def cached_nested_ignores(
        self, expected_revision: int
    ) -> list[tuple[str, str]] | None:
        """Return cached nested ignore file entries if still valid for expected_revision."""
        with self._lock:
            if (
                self._revision != expected_revision
                or self._nested_ignore_cache is None
                or self._nested_ignore_cache[0] != expected_revision
            ):
                return None
            return list(self._nested_ignore_cache[1])

    def set_cached_nested_ignores(
        self, expected_revision: int, entries: list[tuple[str, str]]
    ) -> None:
        """Cache discovered nested ignore file entries when the revision is unchanged."""
        with self._lock:
            if self._revision != expected_revision:
                return
            self._nested_ignore_cache = (expected_revision, list(entries))

    def has_nested_ignore_files(self) -> bool:
        """Return whether any known ignore file exists below the workspace root."""
        with self._lock:
            return any(directory for directory in self._ignore_dirs)

    def nested_ignore_dirs(self) -> tuple[str, ...]:
        """Return sorted POSIX relative paths of known nested ignore directories."""
        with self._lock:
            return tuple(
                sorted(
                    "/".join(directory)
                    for directory in self._ignore_dirs
                    if directory
                )
            )

    def root_rules_text(self) -> str | None:
        """Return validated raw text of the root ignore file, loading if needed."""
        self._rules_for_directory(())
        with self._lock:
            return self._root_rules_text

    @staticmethod
    def is_ignore_file(path: Path) -> bool:
        """Return whether a filesystem path names an pynepad ignore file."""
        return path.name.casefold() == IGNORE_FILENAME.casefold()

    @staticmethod
    def _relative_parts(relative: str) -> tuple[str, ...]:
        if not isinstance(relative, str):
            raise TypeError("Workspace path must be a string")
        normalized = relative.replace("\\", "/")
        if normalized.startswith("/") or re.match(r"^[A-Za-z]:", normalized):
            raise ValueError("Workspace path must be relative")
        parts = tuple(part for part in normalized.split("/") if part not in ("", "."))
        if any(part == ".." or "\0" in part for part in parts):
            raise ValueError("Workspace path must stay inside the workspace")
        return parts

    def is_internal_path(self, relative: str) -> bool:
        """Return whether a path contains a reserved internal directory."""
        return self._is_internal(self._relative_parts(relative))

    def _is_internal(self, parts: tuple[str, ...]) -> bool:
        if any(part.casefold() in _ALWAYS_HIDDEN for part in parts):
            return True
        if not self._internal_prefixes:
            return False
        normalized = tuple(os.path.normcase(part) for part in parts)
        return any(
            normalized[: len(prefix)] == prefix for prefix in self._internal_prefixes
        )

    def _is_internal_norm(self, normalized: tuple[str, ...]) -> bool:
        return any(
            normalized[: len(prefix)] == prefix for prefix in self._internal_prefixes
        )

    def is_excluded(self, relative: str, *, is_directory: bool = False) -> bool:
        """Return whether discovery should omit a path and its hidden subtree."""
        return self.is_hidden(relative, is_directory=is_directory)

    def _rules_for_directory(
        self,
        directory: tuple[str, ...],
        *,
        ignore_present: bool | None = None,
        ignore_filename: str = IGNORE_FILENAME,
    ) -> GitIgnoreSpec | None:
        spec, _fast = self._rule_entry_for_directory(
            directory,
            ignore_present=ignore_present,
            ignore_filename=ignore_filename,
        )
        return spec

    def _rule_entry_for_directory(
        self,
        directory: tuple[str, ...],
        *,
        ignore_present: bool | None = None,
        ignore_filename: str = IGNORE_FILENAME,
    ) -> tuple[GitIgnoreSpec | None, _FastBasenameMatcher | None]:
        # Check cache before constructing any Path objects.
        with self._lock:
            if directory in self._cache:
                return self._cache[directory], self._fast_cache.get(directory)
            starting_revision = self._revision

        if ignore_present is False:
            with self._lock:
                if self._revision == starting_revision:
                    self._cache[directory] = None
                    self._fast_cache[directory] = None
                    self._ignore_dirs.discard(directory)
                    if not directory:
                        self._root_rules_text = None
                else:
                    return self._cache.get(directory), self._fast_cache.get(directory)
            return None, None

        parent = self.root.joinpath(*directory)
        ignore_path = parent / ignore_filename
        for _ in range(3):
            with self._lock:
                if directory in self._cache:
                    return self._cache[directory], self._fast_cache.get(directory)
                starting_revision = self._revision

            content: str | None = None
            has_file = False
            fast_matcher: _FastBasenameMatcher | None = None
            try:
                if ignore_present is None:
                    if parent.is_symlink() or not parent.resolve().is_relative_to(
                        self.root
                    ):
                        return None, None
                if ignore_path.is_symlink():
                    spec = None
                else:
                    stat_result = ignore_path.stat()
                    signature = (
                        stat_result.st_mtime_ns,
                        stat_result.st_size,
                        stat_result.st_ctime_ns,
                        stat_result.st_ino,
                    )
                    content = _read_rules(ignore_path)
                    after = ignore_path.stat()
                    after_signature = (
                        after.st_mtime_ns,
                        after.st_size,
                        after.st_ctime_ns,
                        after.st_ino,
                    )
                    if signature != after_signature:
                        continue
                    spec = _compile_rules(content)
                    fast_matcher = _compile_fast_matcher(content)
                    has_file = True
            except FileNotFoundError:
                spec = None
            except (NotADirectoryError, PermissionError, OSError):
                return None, None

            with self._lock:
                if self._revision != starting_revision:
                    continue
                self._cache[directory] = spec
                self._fast_cache[directory] = fast_matcher
                if has_file:
                    self._ignore_dirs.add(directory)
                    if not directory:
                        self._root_rules_text = content
                else:
                    self._ignore_dirs.discard(directory)
                    if not directory:
                        self._root_rules_text = None
                return spec, fast_matcher
        # Repeated concurrent edits are retried by the next query.
        return None, None

    @staticmethod
    def _matches(
        spec: GitIgnoreSpec | None,
        relative: tuple[str, ...],
        is_directory: bool,
    ) -> bool | None:
        if spec is None:
            return None
        candidate = "/".join(relative)
        if is_directory:
            candidate += "/"
        result = spec.check_file(candidate)
        if result.include is None:
            return None
        return result.include

    @staticmethod
    def _match_layers(
        layers: tuple[tuple[int, GitIgnoreSpec, _FastBasenameMatcher | None], ...],
        relative: str,
        name: str,
        is_directory: bool,
    ) -> bool:
        if not layers:
            return False
        candidate = f"{relative}/" if is_directory else relative
        hidden = False
        for base_offset, spec, fast in layers:
            if fast is not None:
                if fast.matches(name, is_directory):
                    hidden = True
                continue
            target = candidate if base_offset == 0 else candidate[base_offset:]
            result = spec.check_file(target)
            if result.include is not None:
                hidden = result.include
        return hidden

    def walk_visible(
        self,
        start: str | Path | None = None,
        *,
        on_error: Callable[[OSError], None] | None = None,
        cancelled: Callable[[], bool] | None = None,
        expected_revision: int | None = None,
        scandir: Callable[
            [str], AbstractContextManager[Iterable[os.DirEntry[str]]]
        ]
        | None = None,
    ) -> Iterator[tuple[str, str, list[os.DirEntry[str]], list[os.DirEntry[str]]]]:
        """Yield ``(dir_rel, dir_path, visible_dirs, visible_files)`` depth-first.

        Maintains the active ignore-rule stack as it descends, reads
        ``.pynepadignore`` only when present in a directory listing, skips
        reserved internal directories, and never follows symlinks or Windows
        mount-point junctions. Callers may reorder or prune ``visible_dirs``
        in place before iteration continues.
        """
        if start is None:
            start_parts: tuple[str, ...] = ()
            start_path = str(self.root)
        elif isinstance(start, Path):
            if start.is_absolute():
                start_parts = start.relative_to(self.root).parts
                start_path = str(start)
            else:
                start_parts = self._relative_parts(start.as_posix())
                start_path = str(self.root.joinpath(*start_parts))
        else:
            candidate_path = Path(start)
            if candidate_path.is_absolute():
                start_parts = candidate_path.relative_to(self.root).parts
                start_path = str(candidate_path)
            else:
                start_parts = self._relative_parts(start)
                start_path = str(self.root.joinpath(*start_parts))

        has_internal_prefixes = bool(self._internal_prefixes)
        if has_internal_prefixes and () in self._internal_prefixes:
            return
        if start_parts and self._is_internal(start_parts):
            return

        # Preload and validate ancestor rule layers when starting below root.
        initial_layers: tuple[tuple[int, GitIgnoreSpec, _FastBasenameMatcher | None], ...] = ()
        if start_parts:
            root_spec, root_fast = self._rule_entry_for_directory(())
            if root_spec is not None:
                initial_layers = ((0, root_spec, root_fast),)
            for idx in range(len(start_parts)):
                part = start_parts[idx]
                prefix = "/".join(start_parts[: idx + 1])
                if self._match_layers(initial_layers, prefix, part, True):
                    return
                if idx < len(start_parts) - 1:
                    spec, fast = self._rule_entry_for_directory(start_parts[: idx + 1])
                    if spec is not None:
                        initial_layers = (*initial_layers, (len(prefix) + 1, spec, fast))

        scan = os.scandir if scandir is None else scandir
        match_layers = self._match_layers
        always_hidden = _ALWAYS_HIDDEN
        ignore_casefold = _IGNORE_FILENAME_CASEFOLD
        normcase = os.path.normcase
        is_nt = os.name == "nt"

        start_rel = "/".join(start_parts) if start_parts else ""
        start_norm = (
            tuple(normcase(part) for part in start_parts)
            if has_internal_prefixes
            else ()
        )
        pending: list[
            tuple[
                str,
                str,
                tuple[str, ...],
                tuple[str, ...],
                tuple[tuple[int, GitIgnoreSpec, _FastBasenameMatcher | None], ...],
            ]
        ] = [(start_path, start_rel, start_parts, start_norm, initial_layers)]

        while pending:
            if cancelled is not None and cancelled():
                return
            if expected_revision is not None and self.revision != expected_revision:
                return
            dir_path, dir_rel, dir_parts, dir_norm, parent_layers = pending.pop()
            try:
                with scan(dir_path) as entries:
                    raw_entries = list(entries)
            except OSError as error:
                if on_error is not None:
                    on_error(error)
                continue

            ignore_entry: os.DirEntry[str] | None = None
            for entry in raw_entries:
                name = entry.name
                if name.startswith(".") and name.casefold() == ignore_casefold:
                    ignore_entry = entry
                    break

            ignore_present = False
            ignore_filename = IGNORE_FILENAME
            if ignore_entry is not None:
                try:
                    if not ignore_entry.is_dir(follow_symlinks=False):
                        ignore_present = True
                        ignore_filename = (
                            ignore_entry.name if is_nt else IGNORE_FILENAME
                        )
                except OSError:
                    ignore_present = False

            spec, fast = self._rule_entry_for_directory(
                dir_parts,
                ignore_present=ignore_present,
                ignore_filename=ignore_filename,
            )
            dir_prefix = f"{dir_rel}/" if dir_rel else ""
            if spec is not None:
                active_layers = (*parent_layers, (len(dir_prefix), spec, fast))
            else:
                active_layers = parent_layers

            visible_dirs: list[os.DirEntry[str]] = []
            visible_files: list[os.DirEntry[str]] = []
            # Inline single fast-layer check for the common root-only ignore file case.
            single_fast = (
                active_layers[0][2] if len(active_layers) == 1 else None
            )
            for entry in raw_entries:
                name = entry.name
                name_lower = name.casefold()
                if name_lower in always_hidden:
                    continue
                if has_internal_prefixes and self._is_internal_norm(
                    (*dir_norm, normcase(name))
                ):
                    continue
                try:
                    is_dir = entry.is_dir(follow_symlinks=False)
                except OSError as error:
                    if on_error is not None:
                        on_error(error)
                    continue
                if is_dir:
                    try:
                        info = entry.stat(follow_symlinks=False)
                    except OSError as error:
                        if on_error is not None:
                            on_error(error)
                        continue
                    if not _is_real_directory(info):
                        continue
                    if single_fast is not None:
                        if single_fast.matches(name, True):
                            continue
                    elif active_layers and match_layers(
                        active_layers, f"{dir_prefix}{name}", name, True
                    ):
                        continue
                    visible_dirs.append(entry)
                else:
                    if single_fast is not None:
                        if single_fast.matches(name, False):
                            continue
                    elif active_layers and match_layers(
                        active_layers, f"{dir_prefix}{name}", name, False
                    ):
                        continue
                    visible_files.append(entry)

            yield dir_rel, dir_path, visible_dirs, visible_files

            if visible_dirs:
                for entry in reversed(visible_dirs):
                    name = entry.name
                    child_rel = f"{dir_prefix}{name}"
                    child_parts = (*dir_parts, name)
                    child_norm = (
                        (*dir_norm, normcase(name)) if has_internal_prefixes else ()
                    )
                    pending.append(
                        (entry.path, child_rel, child_parts, child_norm, active_layers)
                    )

    def is_hidden(self, relative: str, *, is_directory: bool = False) -> bool:
        """Return whether a workspace-relative path is hidden by discovery rules."""
        parts = self._relative_parts(relative)
        if not parts:
            return False
        if self._is_internal(parts):
            return True

        layers: list[tuple[tuple[str, ...], GitIgnoreSpec | None]] = [
            ((), self._rules_for_directory(())),
        ]
        for index in range(len(parts)):
            candidate = parts[: index + 1]
            candidate_is_directory = index < len(parts) - 1 or is_directory
            hidden = False
            for base, spec in layers:
                decision = self._matches(
                    spec,
                    candidate[len(base) :],
                    candidate_is_directory,
                )
                if decision is not None:
                    hidden = decision
            if hidden:
                return True
            if candidate_is_directory:
                layers.append((candidate, self._rules_for_directory(candidate)))
        return False
