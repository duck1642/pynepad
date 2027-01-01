"""Query filters, safe file reading, and match excerpt formatting helpers."""

from __future__ import annotations

import ntpath
import os
import stat
import subprocess
import sys
from collections.abc import Sequence
from pathlib import Path

from backend.modules.notes import (
    TEXT_FILE_MAX_BYTES,
    UTF16_UTF32_BOMS,
    workspace_file_path,
)

EXCERPT_CONTEXT_CHARS = 96


def _normalize_extensions(extensions: Sequence[str] | None) -> frozenset[str] | None:
    if extensions is None:
        return None
    if isinstance(extensions, (str, bytes)):
        raise TypeError("extensions must be a sequence of extension strings")
    if not extensions:
        return None
    normalized: set[str] = set()
    for extension in extensions:
        if not isinstance(extension, str):
            raise TypeError("Each extension must be a string")
        value = extension.strip().lower()
        if not value.startswith("."):
            value = f".{value}"
        if value == "." or "/" in value or "\\" in value or "\x00" in value:
            raise ValueError(f"Invalid extension filter: {extension}")
        normalized.add(value)
    return frozenset(normalized)


def _matches_filters(
    relative: str,
    path_needle: str | None,
    extensions: frozenset[str] | None,
) -> bool:
    normalized = relative.replace("\\", "/")
    if path_needle is not None and path_needle not in normalized.casefold():
        return False
    if extensions is not None and Path(normalized).suffix.lower() not in extensions:
        return False
    return True


def _validate_snapshot_path(root: Path, relative: str) -> str:
    try:
        workspace_file_path(root, relative)
    except (OSError, ValueError, TypeError) as error:
        raise ValueError(f"Invalid workspace snapshot path: {relative}") from error
    original_path = root / Path(relative)
    if original_path.is_symlink() or original_path.is_junction():
        raise ValueError(f"Cannot search a linked workspace file: {relative}")
    normalized = Path(relative).as_posix()
    if normalized in ("", "."):
        raise ValueError("Snapshot path must name a workspace file")
    return normalized


def _path_key(relative: str) -> str:
    return os.path.normcase(relative.replace("\\", "/")).casefold()


def _normalize_rg_path(raw_path: str) -> str:
    normalized = raw_path.replace("\\", "/")
    while normalized.startswith("./"):
        normalized = normalized[2:]
    return normalized


def _is_mount_point(info: os.stat_result) -> bool:
    return sys.platform == "win32" and (
        info.st_reparse_tag == stat.IO_REPARSE_TAG_MOUNT_POINT
    )


def _is_regular_non_junction(info: os.stat_result) -> bool:
    """Return True for regular files, keeping non-junction cloud files."""
    return stat.S_ISREG(info.st_mode) and not _is_mount_point(info)


def _is_real_directory(info: os.stat_result) -> bool:
    """Return True for directories that are not Windows mount-point junctions."""
    return stat.S_ISDIR(info.st_mode) and not _is_mount_point(info)


def _read_searchable_content(root: Path, relative: str) -> str | None:
    """Read a result file under an already-resolved root using no-follow stats."""
    if not isinstance(relative, str) or not relative:
        return None
    if "\x00" in relative or ":" in relative:
        return None
    rel_path = Path(relative)
    if rel_path.anchor or not rel_path.parts or ".." in rel_path.parts:
        return None
    if any(ntpath.isreserved(part) for part in rel_path.parts):
        return None
    try:
        path = root
        parts = rel_path.parts
        for part in parts[:-1]:
            path = path / part
            if not _is_real_directory(path.stat(follow_symlinks=False)):
                return None
        path = path / parts[-1]
        info = path.stat(follow_symlinks=False)
        if not _is_regular_non_junction(info):
            return None
        is_markdown = parts[-1].lower().endswith(".md")
        if not is_markdown and info.st_size > TEXT_FILE_MAX_BYTES:
            return None
        with path.open("rb") as file:
            opened = os.fstat(file.fileno())
            if not stat.S_ISREG(opened.st_mode):
                return None
            if not is_markdown and opened.st_size > TEXT_FILE_MAX_BYTES:
                return None
            data = file.read() if is_markdown else file.read(TEXT_FILE_MAX_BYTES + 1)
    except (FileNotFoundError, IsADirectoryError, OSError, ValueError):
        return None

    if not is_markdown and len(data) > TEXT_FILE_MAX_BYTES:
        return None
    if data.startswith(UTF16_UTF32_BOMS):
        return None
    if not is_markdown and b"\x00" in data:
        return None
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        return None


def _split_lines(content: str) -> list[str]:
    lines = content.split("\n")
    return [line[:-1] if line.endswith("\r") else line for line in lines]


def _unicode_position(line: str, byte_column: int) -> tuple[int, int]:
    """Return the codepoint index and one-based UTF-16 column for an rg match."""
    byte_index = max(0, byte_column - 1)
    prefix = line.encode("utf-8")[:byte_index].decode("utf-8", errors="ignore")
    return len(prefix), len(prefix.encode("utf-16-le")) // 2 + 1


def _excerpt(line: str, match_index: int) -> str:
    if len(line) <= EXCERPT_CONTEXT_CHARS * 2:
        return line
    start = max(0, match_index - EXCERPT_CONTEXT_CHARS)
    end = min(len(line), match_index + EXCERPT_CONTEXT_CHARS)
    excerpt = line[start:end]
    if start:
        excerpt = "…" + excerpt
    if end < len(line):
        excerpt += "…"
    return excerpt


def _argument_length(relative: str) -> int:
    if relative and not any(ch in relative for ch in (" ", "\t", '"', "\\")):
        units = len(relative) if relative.isascii() else _command_units(relative)
        return units + 1
    return _command_units(subprocess.list2cmdline([relative])) + 1


def _command_units(value: str) -> int:
    """Count Windows command-line UTF-16 units, including supplementary chars."""
    return len(value.encode("utf-16-le", errors="surrogatepass")) // 2
