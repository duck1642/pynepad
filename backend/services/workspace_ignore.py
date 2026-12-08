"""Apply Acornwiki's layered, workspace-local ignore rules."""

from __future__ import annotations

import os
import re
import sys
import threading
from pathlib import Path

from pathspec.gitignore import GitIgnoreSpec
from pathspec.patterns.gitignore import GitIgnorePatternError

IGNORE_FILENAME = ".acornwikiignore"
_ALWAYS_HIDDEN = frozenset({".git", ".acornwiki"})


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
    """Resolve `.acornwikiignore` rules relative to a workspace root.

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
            else:
                self._cache.pop(base, None)
            self._revision += 1
            return self._revision

    @staticmethod
    def is_ignore_file(path: Path) -> bool:
        """Return whether a filesystem path names an Acornwiki ignore file."""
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

    def is_excluded(self, relative: str, *, is_directory: bool = False) -> bool:
        """Return whether discovery should omit a path and its hidden subtree."""
        return self.is_hidden(relative, is_directory=is_directory)

    def _rules_for_directory(self, directory: tuple[str, ...]) -> GitIgnoreSpec | None:
        ignore_path = self.root.joinpath(*directory, IGNORE_FILENAME)
        parent = self.root.joinpath(*directory)
        for _ in range(3):
            with self._lock:
                if directory in self._cache:
                    return self._cache[directory]
                starting_revision = self._revision

            try:
                if parent.is_symlink() or not parent.resolve().is_relative_to(
                    self.root
                ):
                    return None
                if ignore_path.is_symlink():
                    signature = None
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
            except FileNotFoundError:
                signature = None
                spec = None
            except (NotADirectoryError, PermissionError, OSError):
                return None

            with self._lock:
                if self._revision != starting_revision:
                    continue
                self._cache[directory] = spec
                return spec
        # Repeated concurrent edits are retried by the next query.
        return None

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

    def should_prune(self, relative: str) -> bool:
        """Return whether a directory must be omitted and not traversed."""
        return self.is_hidden(relative, is_directory=True)
