"""Preview and apply bounded workspace-wide find-and-replace over text files."""

from __future__ import annotations

import hashlib
import ntpath
import os
import re
import stat
from collections.abc import Iterator, Sequence
from pathlib import Path
from typing import TypedDict

from backend.app.local_history import LocalHistoryStore
from backend.modules.notes import (
    TEXT_FILE_MAX_BYTES,
    UTF8_BOM,
    UTF16_UTF32_BOMS,
    NoteConflictError,
    save_note,
    save_text_file,
    workspace_file_path,
)
from backend.services.content_search import (
    MAX_QUERY_CHARS,
    CaseMode,
    _excerpt,
    _matches_filters,
    _normalize_extensions,
    _path_key,
)
from backend.services.file_kinds import is_editor_text_file
from backend.services.workspace_ignore import WorkspaceIgnore

MAX_REPLACE_FILES = 500
MAX_PREVIEW_LINES_PER_FILE = 10


class ReplaceLinePreview(TypedDict):
    line: int
    before: str
    after: str


class ReplaceFilePreview(TypedDict):
    path: str
    version: str
    match_count: int
    previews: list[ReplaceLinePreview]


class ReplacePreviewResponse(TypedDict):
    files: list[ReplaceFilePreview]
    total_matches: int
    truncated: bool
    skipped_dirty: list[str]
    error: str | None


class ReplaceTarget(TypedDict):
    path: str
    version: str


class ReplaceFailure(TypedDict):
    path: str
    error: str


class ReplaceApplyResponse(TypedDict):
    updated: list[str]
    failures: list[ReplaceFailure]
    total_replacements: int


def _validate_query(query: str, case_mode: CaseMode, regex: bool) -> None:
    if not isinstance(query, str) or not query:
        raise ValueError("A non-empty search term is required")
    try:
        query.encode("utf-8")
    except UnicodeEncodeError as error:
        raise ValueError("Search terms must contain valid Unicode text") from error
    if len(query) > MAX_QUERY_CHARS:
        raise ValueError(f"Search terms are limited to {MAX_QUERY_CHARS} characters")
    if "\n" in query or "\r" in query or "\x00" in query:
        raise ValueError("Search terms must fit on one line")
    if case_mode not in ("ignore_case", "match_case"):
        raise ValueError("Unsupported case mode")
    if not isinstance(regex, bool):
        raise TypeError("regex must be a boolean")


def _compile_pattern(query: str, case_mode: CaseMode, regex: bool) -> re.Pattern[str]:
    _validate_query(query, case_mode, regex)
    flags = re.IGNORECASE if case_mode == "ignore_case" else 0
    pattern_text = query if regex else re.escape(query)
    return re.compile(pattern_text, flags)


def _apply_to_text(
    pattern: re.Pattern[str],
    text: str,
    replacement: str,
    regex: bool,
) -> tuple[str, int]:
    if not regex:
        return pattern.subn(lambda _match: replacement, text)
    return pattern.subn(replacement, text)


def _replace_file_path(root: Path, relative: str) -> Path:
    """Resolve an eligible path only after checking its original components."""
    if not isinstance(relative, str) or not relative:
        raise ValueError("File path must be a non-empty string")
    if "\x00" in relative or ":" in relative:
        raise ValueError("Invalid workspace file path")
    path = Path(relative)
    if path.anchor or not path.parts or ".." in path.parts:
        raise ValueError("File must be a workspace-relative path")
    if any(ntpath.isreserved(part) for part in path.parts):
        raise ValueError("Reserved file name is not allowed")
    current = root
    for part in path.parts:
        current = current / part
        if current.is_symlink() or current.is_junction():
            raise ValueError("Cannot replace inside a linked workspace file")
    return workspace_file_path(root, relative)


def _read_versioned_text(root: Path, relative: str) -> tuple[str, str, bool] | None:
    """Read an eligible regular text file and return (content, sha256_hex, has_bom)."""
    try:
        path = _replace_file_path(root, relative)
        info = path.stat(follow_symlinks=False)
        if not stat.S_ISREG(info.st_mode):
            return None
        is_markdown = relative.lower().endswith(".md")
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
    has_bom = data.startswith(UTF8_BOM)
    body = data[len(UTF8_BOM):] if has_bom else data
    try:
        text = body.decode("utf-8")
    except UnicodeDecodeError:
        return None
    return text, hashlib.sha256(data).hexdigest(), has_bom


_LINE_BREAK_RE = re.compile(r"\r\n|\n|\r")


def _iter_lines_with_endings(text: str) -> Iterator[tuple[str, str]]:
    """Yield (line_body, line_ending) pairs without feeding line breaks to regex."""
    start = 0
    for match in _LINE_BREAK_RE.finditer(text):
        yield text[start:match.start()], match.group(0)
        start = match.end()
    if start < len(text):
        yield text[start:], ""


def _replace_lines(
    pattern: re.Pattern[str],
    text: str,
    replacement: str,
    regex: bool,
    *,
    collect_previews: bool,
) -> tuple[str, int, list[ReplaceLinePreview]]:
    """Apply replacement line by line, preserving original line endings and EOF."""
    output_parts: list[str] = []
    previews: list[ReplaceLinePreview] = []
    total_count = 0
    for line_number, (line, ending) in enumerate(
        _iter_lines_with_endings(text), start=1
    ):
        new_line, count = _apply_to_text(pattern, line, replacement, regex)
        if count:
            total_count += count
            if (
                collect_previews
                and len(previews) < MAX_PREVIEW_LINES_PER_FILE
                and new_line != line
            ):
                match = pattern.search(line)
                match_index = match.start() if match is not None else 0
                previews.append(
                    {
                        "line": line_number,
                        "before": _excerpt(line, match_index),
                        "after": _excerpt(new_line, match_index),
                    }
                )
        output_parts.append(new_line)
        output_parts.append(ending)
    return "".join(output_parts), total_count, previews


def preview_replace(
    root: Path,
    query: str,
    replacement: str,
    *,
    case_mode: CaseMode = "ignore_case",
    path_filter: str | None = None,
    extensions: Sequence[str] | None = None,
    regex: bool = False,
    dirty_paths: Sequence[str] = (),
    ignore: WorkspaceIgnore | None = None,
    limit: int = MAX_REPLACE_FILES,
) -> ReplacePreviewResponse:
    """Scan workspace text files and preview find-and-replace changes without writing."""
    if not isinstance(replacement, str):
        raise TypeError("replacement must be a string")
    if path_filter is not None and not isinstance(path_filter, str):
        raise TypeError("path_filter must be a string or None")
    if isinstance(dirty_paths, (str, bytes)) or not isinstance(dirty_paths, Sequence):
        raise TypeError("dirty_paths must be a sequence of workspace paths")
    if any(not isinstance(path, str) for path in dirty_paths):
        raise TypeError("Each dirty path must be a string")
    if type(limit) is not int or not 1 <= limit <= MAX_REPLACE_FILES:
        raise ValueError(f"File limit must be between 1 and {MAX_REPLACE_FILES}")

    response: ReplacePreviewResponse = {
        "files": [],
        "total_matches": 0,
        "truncated": False,
        "skipped_dirty": [],
        "error": None,
    }
    try:
        pattern = _compile_pattern(query, case_mode, regex)
    except re.error as error:
        response["error"] = f"Invalid regular expression: {error}"
        return response

    root = Path(root).resolve(strict=True)
    if not root.is_dir():
        raise NotADirectoryError(str(root))
    workspace_ignore = ignore or WorkspaceIgnore(root)
    if os.path.normcase(str(workspace_ignore.root)) != os.path.normcase(str(root)):
        raise ValueError("Workspace ignore rules belong to a different workspace")

    path_needle = path_filter.replace("\\", "/").casefold() if path_filter else None
    extension_filter = _normalize_extensions(extensions)
    dirty_keys = {_path_key(path) for path in dirty_paths}

    for directory, folders, files in os.walk(root, followlinks=False):
        parent = Path(directory)
        retained_folders: list[str] = []
        for name in sorted(folders):
            folder = parent / name
            relative = folder.relative_to(root).as_posix()
            try:
                is_link = folder.is_symlink() or folder.is_junction()
                excluded = workspace_ignore.is_excluded(relative, is_directory=True)
            except OSError:
                continue
            if not is_link and not excluded:
                retained_folders.append(name)
        folders[:] = retained_folders

        for name in sorted(files):
            path = parent / name
            relative = path.relative_to(root).as_posix()
            if not is_editor_text_file(name):
                continue
            if not _matches_filters(relative, path_needle, extension_filter):
                continue
            try:
                if path.is_symlink() or path.is_junction():
                    continue
                if workspace_ignore.is_excluded(relative):
                    continue
            except OSError:
                continue
            if _path_key(relative) in dirty_keys:
                response["skipped_dirty"].append(relative)
                continue

            loaded = _read_versioned_text(root, relative)
            if loaded is None:
                continue
            text, version, _has_bom = loaded
            try:
                _new_text, count, previews = _replace_lines(
                    pattern, text, replacement, regex, collect_previews=True
                )
            except re.error as error:
                response["error"] = f"Invalid replacement pattern: {error}"
                response["files"] = []
                response["total_matches"] = 0
                response["truncated"] = False
                return response
            if count == 0:
                continue
            if len(response["files"]) >= limit:
                response["truncated"] = True
                return response
            response["files"].append(
                {
                    "path": relative,
                    "version": version,
                    "match_count": count,
                    "previews": previews,
                }
            )
            response["total_matches"] += count

    return response


def apply_replace(
    root: Path,
    query: str,
    replacement: str,
    targets: Sequence[ReplaceTarget],
    *,
    case_mode: CaseMode = "ignore_case",
    regex: bool = False,
    ignore: WorkspaceIgnore | None = None,
    history: LocalHistoryStore | None = None,
) -> ReplaceApplyResponse:
    """Apply find-and-replace only to targets whose disk version still matches preview."""
    if not isinstance(replacement, str):
        raise TypeError("replacement must be a string")
    if isinstance(targets, (str, bytes)) or not isinstance(targets, Sequence):
        raise TypeError("targets must be a sequence of {path, version} mappings")

    try:
        pattern = _compile_pattern(query, case_mode, regex)
    except re.error as error:
        raise ValueError(f"Invalid regular expression: {error}") from error

    root = Path(root).resolve(strict=True)
    if not root.is_dir():
        raise NotADirectoryError(str(root))
    workspace_ignore = ignore or WorkspaceIgnore(root)
    if os.path.normcase(str(workspace_ignore.root)) != os.path.normcase(str(root)):
        raise ValueError("Workspace ignore rules belong to a different workspace")

    result: ReplaceApplyResponse = {
        "updated": [],
        "failures": [],
        "total_replacements": 0,
    }
    seen: set[str] = set()
    for target in targets:
        if not isinstance(target, dict):
            raise TypeError("Each target must contain path and version strings")
        raw_path = target.get("path")
        expected_version = target.get("version")
        if not isinstance(raw_path, str) or not isinstance(expected_version, str):
            raise ValueError("Each target must contain path and version strings")
        normalized = Path(raw_path).as_posix()
        key = _path_key(normalized)
        if key in seen:
            continue
        seen.add(key)

        try:
            _replace_file_path(root, normalized)
            if workspace_ignore.is_excluded(normalized):
                raise ValueError("File is excluded by workspace ignore rules")
            if not is_editor_text_file(normalized):
                raise ValueError("File is not an editable text file")
        except (OSError, ValueError) as error:
            result["failures"].append({"path": normalized, "error": str(error)})
            continue

        loaded = _read_versioned_text(root, normalized)
        if loaded is None:
            result["failures"].append(
                {"path": normalized, "error": "Could not read this file as editable text. Check that it exists and is accessible."}
            )
            continue
        text, current_version, has_bom = loaded
        if current_version != expected_version:
            result["failures"].append(
                {"path": normalized, "error": "File changed on disk since preview"}
            )
            continue

        try:
            new_text, count, _previews = _replace_lines(
                pattern, text, replacement, regex, collect_previews=False
            )
            if count == 0:
                continue
            if normalized.lower().endswith(".md"):
                save_note(
                    root,
                    normalized,
                    new_text,
                    expected_version,
                    has_bom,
                    history=history,
                    history_reason="replace",
                )
            else:
                save_text_file(
                    root,
                    normalized,
                    new_text,
                    expected_version,
                    has_bom,
                    history=history,
                    history_reason="replace",
                )
        except (OSError, NoteConflictError, ValueError, re.error) as error:
            result["failures"].append({"path": normalized, "error": str(error)})
            continue

        result["updated"].append(normalized)
        result["total_replacements"] += count

    return result
