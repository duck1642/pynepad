"""Ignore-rule sanitization, anchoring, merging, and nested ignore discovery."""

from __future__ import annotations

import ntpath
import re
import subprocess
import sys
import tempfile
import threading
from collections.abc import Sequence
from pathlib import Path
from queue import Empty, Full, Queue
from typing import BinaryIO

from pathspec.gitignore import GitIgnoreSpec
from pathspec.patterns.gitignore import GitIgnorePatternError

from backend.services.workspace_ignore import (
    IGNORE_FILENAME,
    WorkspaceIgnore,
    _read_rules,
)

from .formatting import (
    _command_units,
    _is_real_directory,
    _is_regular_non_junction,
    _normalize_rg_path,
    _path_key,
)
from .models import (
    _ANCHOR_UNSAFE_CHARS,
    _GLOB_META,
    _IGNORE_FILENAME_GLOB,
    _RG_NESTED_THREADS,
    _VISIBILITY_CHANGED,
    MAX_WINDOWS_COMMAND_CHARS,
    _SearchState,
)
from .ripgrep import _classify_rg_stderr, _terminate


def _sanitize_root_ignore_rules(
    workspace_ignore: WorkspaceIgnore,
) -> tuple[bool, str] | None:
    """Return ``(has_rules, sanitized_text)`` or None when fallback is required."""
    raw_text = workspace_ignore.root_rules_text()
    if raw_text is None:
        return False, ""
    if raw_text.startswith("\ufeff"):
        raw_text = raw_text[1:]
    valid_lines: list[str] = []
    for line in raw_text.splitlines():
        if not line or line.startswith("#"):
            continue
        # rg's globset expands {a,b}, whereas Git/pathspec treats braces literally.
        if "{" in line or "}" in line:
            return None
        try:
            GitIgnoreSpec.from_lines((line,))
        except (GitIgnorePatternError, re.PatternError):
            continue
        valid_lines.append(line)
    if not valid_lines:
        return False, ""
    # walk_visible still loads nested .pynepadignore even if root rules ignore that name.
    if GitIgnoreSpec.from_lines(valid_lines).check_file("a/.pynepadignore").include is True:
        return None
    if any(
        not line.startswith("!") and line.endswith(("/*", "/**", "/.*"))
        for line in valid_lines
    ):
        return None
    return True, "\n".join(valid_lines) + "\n"


def _build_internal_globs(workspace_ignore: WorkspaceIgnore) -> list[str] | None:
    """Build negative rg globs for .git, .pynepad, and internal directories."""
    globs = [
        "--iglob",
        "!.git/**",
        "--iglob",
        "!.pynepad/**",
        "--iglob",
        "!**/.git/**",
        "--iglob",
        "!**/.pynepad/**",
    ]
    prefixes = getattr(workspace_ignore, "_internal_prefixes", ())
    flag = "--iglob" if sys.platform == "win32" else "--glob"
    for prefix in prefixes:
        if not prefix:
            continue
        joined = "/".join(prefix)
        if "\x00" in joined or any(ch in _GLOB_META for ch in joined):
            return None
        globs.extend((flag, f"!{joined}/**"))
    if _command_units(subprocess.list2cmdline(globs)) > MAX_WINDOWS_COMMAND_CHARS // 4:
        return None
    return globs


def _read_null_paths(
    stream: BinaryIO,
    paths: Queue[bytes | None],
    stopped: threading.Event,
) -> None:
    """Split NUL-delimited ``rg --files --null`` output."""
    current = bytearray()

    def enqueue(item: bytes | None) -> bool:
        while not stopped.is_set():
            try:
                paths.put(item, timeout=0.05)
                return True
            except Full:
                continue
        return False

    while not stopped.is_set():
        chunk = stream.read(8192)
        if not chunk:
            break
        cursor = 0
        while cursor < len(chunk) and not stopped.is_set():
            index = chunk.find(b"\x00", cursor)
            if index < 0:
                current.extend(chunk[cursor:])
                break
            current.extend(chunk[cursor:index])
            cursor = index + 1
            if current and not enqueue(bytes(current)):
                return
            current.clear()
    if not stopped.is_set():
        if current:
            enqueue(bytes(current))
        enqueue(None)


def _is_safe_anchor_dir(rel_dir: str) -> bool:
    """Return True when ``rel_dir`` can be embedded literally in a glob pattern."""
    if not rel_dir or rel_dir != rel_dir.strip():
        return False
    return not any(ch in _ANCHOR_UNSAFE_CHARS for ch in rel_dir)


def _read_nested_ignore_file(
    root: Path,
    rel_dir: str,
    filename: str,
) -> str | None:
    """Read a regular, non-symlink, non-junction nested ignore file."""
    parts = rel_dir.split("/")
    if any(not part or part in (".", "..") or ntpath.isreserved(part) for part in parts):
        return None
    if (
        not filename
        or "/" in filename
        or "\\" in filename
        or ntpath.isreserved(filename)
    ):
        return None
    try:
        current = root
        for part in parts:
            current = current / part
            if not _is_real_directory(current.stat(follow_symlinks=False)):
                return None
        ignore_path = current / filename
        before = ignore_path.stat(follow_symlinks=False)
        if not _is_regular_non_junction(before):
            return None
        content = _read_rules(ignore_path)
        after = ignore_path.stat(follow_symlinks=False)
        if (
            before.st_mtime_ns,
            before.st_size,
            before.st_ctime_ns,
            before.st_ino,
        ) != (
            after.st_mtime_ns,
            after.st_size,
            after.st_ctime_ns,
            after.st_ino,
        ):
            return None
        return content
    except (OSError, ValueError):
        return None


def _anchor_nested_ignore_lines(rel_dir: str, raw_text: str) -> list[str] | None:
    """Anchor positive-only rules from a nested ignore file under ``rel_dir``.

    Returns ``None`` when any rule requires fallback to ``walk_visible``.
    """
    if not _is_safe_anchor_dir(rel_dir):
        return None
    if raw_text.startswith("\ufeff"):
        raw_text = raw_text[1:]
    anchored_lines: list[str] = []
    for line in raw_text.splitlines():
        if not line or line.startswith("#") or not line.strip():
            continue
        if (
            line.startswith("!")
            or "{" in line
            or "}" in line
            or "\\!" in line
            or "\\#" in line
            or "\x00" in line
            or line.endswith(("\\ ", "\\"))
        ):
            return None
        try:
            line_spec = GitIgnoreSpec.from_lines((line,))
        except (GitIgnorePatternError, re.PatternError):
            continue
        if (
            line_spec.check_file(".pynepadignore").include is True
            or line_spec.check_file("a/.pynepadignore").include is True
        ):
            return None
        if line.endswith(("/*", "/**", "/.*")):
            return None
        is_dir_only = line.endswith("/")
        body = line[:-1] if is_dir_only else line
        if not body:
            continue
        if "/" not in body:
            anchored = f"/{rel_dir}/**/{body}"
        else:
            anchored = f"/{rel_dir}/{body.lstrip('/')}"
        if is_dir_only:
            anchored += "/"
        try:
            GitIgnoreSpec.from_lines((anchored,))
        except (GitIgnorePatternError, re.PatternError):
            return None
        anchored_lines.append(anchored)
    return anchored_lines


def _merge_nested_ignore_rules(
    state: _SearchState,
    root_rules_text: str,
    nested_entries: Sequence[tuple[str, str]],
) -> tuple[str | None, str | None]:
    """Merge positive-only nested ignore rules in ``root -> shallow -> deep`` order.

    Returns ``(merged_text, rev_error)``. ``merged_text is None`` with
    ``rev_error is None`` indicates fallback to ``walk_visible``.
    """
    merged_lines: list[str] = []
    if root_rules_text:
        merged_lines.append(root_rules_text.rstrip("\n"))

    for rel_dir, filename in nested_entries:
        if state.ignore.revision != state.ignore_revision:
            return None, _VISIBILITY_CHANGED
        if not _is_safe_anchor_dir(rel_dir):
            return None, None
        try:
            if state.ignore.is_hidden(rel_dir, is_directory=True):
                continue
        except (OSError, ValueError):
            return None, None
        if state.ignore.revision != state.ignore_revision:
            return None, _VISIBILITY_CHANGED
        raw_text = _read_nested_ignore_file(state.root, rel_dir, filename)
        if raw_text is None:
            return None, None
        anchored = _anchor_nested_ignore_lines(rel_dir, raw_text)
        if anchored is None:
            return None, None
        merged_lines.extend(anchored)

    if state.ignore.revision != state.ignore_revision:
        return None, _VISIBILITY_CHANGED
    if not merged_lines:
        return "", None
    return "\n".join(merged_lines) + "\n", None


def _collect_visible_nested_ignores(
    executable: str,
    state: _SearchState,
    ignore_file_arg: list[str],
    internal_globs: list[str],
    cancelled: threading.Event,
) -> tuple[list[tuple[str, str]] | None, str | None, bool, str | None]:
    """Collect visible nested .pynepadignore files up to ``MAX_MERGED_NESTED_IGNORES``.

    Returns ``(nested_entries, fatal_error, was_cancelled, first_io_error)``.
    ``nested_entries is None`` indicates fallback, cancellation, or revision change.
    """
    from backend.services import content_search as _pkg

    max_nested = _pkg.MAX_MERGED_NESTED_IGNORES
    command = [
        executable,
        "--no-config",
        "--no-ignore",
        "--hidden",
        "--no-follow",
        *ignore_file_arg,
        *internal_globs,
        "--type-add",
        f"g:{_IGNORE_FILENAME_GLOB}",
        "-t",
        "g",
        "--files",
        "--null",
        "--color=never",
        f"--threads={_RG_NESTED_THREADS}",
        "--",
        ".",
    ]
    if _command_units(subprocess.list2cmdline(command)) >= MAX_WINDOWS_COMMAND_CHARS:
        return None, None, False, None

    paths: Queue[bytes | None] = Queue(maxsize=32)
    stop_reader = threading.Event()
    stderr_file = tempfile.TemporaryFile()
    try:
        process = subprocess.Popen(
            command,
            cwd=state.root,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=stderr_file,
            bufsize=0,
            creationflags=subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0,
        )
    except OSError:
        stderr_file.close()
        return None, None, False, None
    if process.stdout is None:
        stderr_file.close()
        process.kill()
        process.wait()
        return None, None, False, None

    reader = threading.Thread(
        target=_read_null_paths,
        args=(process.stdout, paths, stop_reader),
        name="workspace-content-search-ignore-scan",
        daemon=True,
    )
    reader.start()

    nested: list[tuple[str, str]] = []
    seen_dirs: set[str] = set()
    overflow = False
    decode_error = False
    was_cancelled = False
    rev_error: str | None = None
    ignore_casefold = IGNORE_FILENAME.casefold()
    try:
        while True:
            if cancelled.is_set():
                was_cancelled = True
                break
            if state.ignore.revision != state.ignore_revision:
                was_cancelled = True
                rev_error = _VISIBILITY_CHANGED
                break
            try:
                raw = paths.get(timeout=0.05)
            except Empty:
                if process.poll() is not None and not reader.is_alive():
                    break
                continue
            if raw is None:
                break
            try:
                normalized = _normalize_rg_path(raw.decode("utf-8"))
            except UnicodeDecodeError:
                decode_error = True
                break
            if not normalized or normalized.casefold() == ignore_casefold:
                continue
            rel_dir, separator, filename = normalized.rpartition("/")
            if not separator or not rel_dir or filename.casefold() != ignore_casefold:
                continue
            dir_key = _path_key(rel_dir)
            if dir_key in seen_dirs:
                continue
            if len(nested) >= max_nested:
                overflow = True
                break
            seen_dirs.add(dir_key)
            nested.append((rel_dir, filename))
    finally:
        if was_cancelled or overflow or decode_error:
            _terminate(process)
        elif process.poll() is None:
            try:
                process.wait(timeout=2)
            except subprocess.TimeoutExpired:
                _terminate(process)
        stop_reader.set()
        if process.poll() is None:
            _terminate(process)
        reader.join(timeout=1)
        if process.stdout is not None:
            process.stdout.close()
        return_code = process.poll()
        fatal_error, io_error = (
            (None, None)
            if was_cancelled or overflow or decode_error
            else _classify_rg_stderr(stderr_file, return_code)
        )
        stderr_file.close()

    if was_cancelled:
        return None, rev_error, True, None
    if overflow or decode_error or fatal_error is not None:
        return None, None, False, None
    nested.sort(key=lambda item: (item[0].count("/"), item[0].casefold(), item[0]))
    return nested, None, False, io_error
