"""Shared constants, types, and search state for workspace content search."""

from __future__ import annotations

import os
import re
import threading
from pathlib import Path
from typing import Literal, TypedDict

from backend.services.file_kinds import EXTERNAL_EXTENSIONS
from backend.services.workspace_ignore import IGNORE_FILENAME, WorkspaceIgnore

from .formatting import (
    EXCERPT_CONTEXT_CHARS as EXCERPT_CONTEXT_CHARS,
)
from .formatting import (
    _excerpt,
    _path_key,
    _read_searchable_content,
    _split_lines,
    _unicode_position,
)

CaseMode = Literal["ignore_case", "match_case"]
MAX_RESULTS = 500
MAX_QUERY_CHARS = 4096
MAX_WINDOWS_COMMAND_CHARS = 30_000
MAX_MERGED_NESTED_IGNORES = 64
RG_MAX_COLUMNS = 4096
_VISIBILITY_CHANGED = "Workspace visibility rules changed during search; search again."


def _default_rg_threads() -> int:
    """Cap ripgrep threads so large searches stay responsive without saturating CPU."""
    return max(1, min(4, (os.cpu_count() or 4) // 2))


_RG_THREADS = _default_rg_threads()
_RG_NESTED_THREADS = max(1, _RG_THREADS // 2)
_RG_ARGUMENTS = (
    "--no-config",
    "--no-ignore",
    "--vimgrep",
    "--no-heading",
    "--null",
    "--color=never",
    "--text",
    f"--max-columns={RG_MAX_COLUMNS}",
    "--max-columns-preview",
    f"--threads={_RG_THREADS}",
)
_RG_DIR_ARGUMENTS = (
    "--no-config",
    "--no-ignore",
    "--hidden",
    "--no-follow",
    "--vimgrep",
    "--no-heading",
    "--null",
    "--color=never",
    f"--max-columns={RG_MAX_COLUMNS}",
    "--max-columns-preview",
    f"--threads={_RG_THREADS}",
)
_RG_OS_ERROR_RE = re.compile(r"^rg: .*\(os error \d+\)$")
_SAFE_EXT_RE = re.compile(r"^\.[A-Za-z0-9._+-]+$")
_GLOB_META = frozenset("*?[]{}")
_ANCHOR_UNSAFE_CHARS = _GLOB_META | frozenset("\\\x00\r\n")
_MAX_FAST_STDERR_BYTES = 1024 * 1024


def _ci_glob(text: str) -> str:
    """Build a case-insensitive rg glob literal from an ASCII filename/ext."""
    return "".join(f"[{ch.lower()}{ch.upper()}]" if ch.isalpha() else ch for ch in text)


_MD_TYPE_ARG = f"*{_ci_glob('.md')}"
_MD_EXT_TYPE_ARG = f"?*{_ci_glob('.md')}"
_IGNORE_FILENAME_GLOB = _ci_glob(IGNORE_FILENAME)
_EXTERNAL_TYPE_ARGS: tuple[str, ...] = tuple(
    arg
    for ext in sorted(EXTERNAL_EXTENSIONS)
    for arg in ("--type-add", f"e:?*{_ci_glob(ext)}")
)


class SearchSnapshot(TypedDict):
    path: str
    content: str


class SearchHit(TypedDict):
    path: str
    line: int
    column: int
    excerpt: str


class SearchResponse(TypedDict):
    results: list[SearchHit]
    truncated: bool
    cancelled: bool
    error: str | None


type _RgRecord = tuple[bytes, bytes] | None


class _CombinedEvent:
    """Expose ``is_set()`` across a caller cancel event and an internal abort flag."""

    def __init__(self, primary: threading.Event, secondary: threading.Event) -> None:
        self._primary = primary
        self._secondary = secondary

    def is_set(self) -> bool:
        return self._primary.is_set() or self._secondary.is_set()


class _SearchState:
    """Keep query state shared by snapshot and disk ripgrep processes."""

    def __init__(
        self,
        root: Path,
        ignore: WorkspaceIgnore,
        ignore_revision: int,
        limit: int,
    ) -> None:
        self.root = root
        self.ignore = ignore
        self.ignore_revision = ignore_revision
        self.limit = limit
        self.results: list[SearchHit] = []
        self.seen: set[tuple[str, int]] = set()
        self.cached_path: str | None = None
        self.cached_lines: list[str] | None = None

    def add_match(
        self,
        relative: str,
        line_number: int,
        byte_column: int,
        *,
        snapshot_lines: list[str] | None = None,
    ) -> bool:
        """Append one rg match line; return true once the result cap is exceeded."""
        key = _path_key(relative)
        result_key = (key, line_number)
        if result_key in self.seen:
            return False
        if self.ignore.is_excluded(relative):
            return False

        if snapshot_lines is not None:
            lines = snapshot_lines
        elif self.cached_path == key and self.cached_lines is not None:
            lines = self.cached_lines
        else:
            content = _read_searchable_content(self.root, relative)
            if content is None:
                self.cached_path = key
                self.cached_lines = []
                return False
            lines = _split_lines(content)
            self.cached_path = key
            self.cached_lines = lines

        if line_number < 1 or line_number > len(lines):
            return False
        line_text = lines[line_number - 1]
        character_index, column = _unicode_position(line_text, byte_column)
        if len(self.results) >= self.limit:
            return True
        excerpt = _excerpt(line_text, character_index)
        self.results.append(
            {
                "path": relative,
                "line": line_number,
                "column": column,
                "excerpt": excerpt,
            }
        )
        self.seen.add(result_key)
        return False
