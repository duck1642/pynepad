"""Run bounded literal searches over editor-openable workspace text files."""

from __future__ import annotations

import ntpath
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import threading
from collections.abc import Callable, Sequence
from pathlib import Path
from queue import Empty, Full, Queue
from typing import BinaryIO, Literal, TypedDict

from pathspec.gitignore import GitIgnoreSpec
from pathspec.patterns.gitignore import GitIgnorePatternError

from backend.modules.notes import (
    TEXT_FILE_MAX_BYTES,
    UTF16_UTF32_BOMS,
    workspace_file_path,
)
from backend.services.file_kinds import EXTERNAL_EXTENSIONS, is_editor_text_file
from backend.services.workspace_ignore import (
    IGNORE_FILENAME,
    WorkspaceIgnore,
    _read_rules,
)

CaseMode = Literal["ignore_case", "match_case"]
MAX_RESULTS = 500
MAX_QUERY_CHARS = 4096
MAX_WINDOWS_COMMAND_CHARS = 30_000
MAX_MERGED_NESTED_IGNORES = 64
RG_MAX_COLUMNS = 4096
EXCERPT_CONTEXT_CHARS = 96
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


def search_content(
    root: Path,
    query: str,
    *,
    case_mode: CaseMode = "ignore_case",
    path_filter: str | None = None,
    extensions: Sequence[str] | None = None,
    limit: int = MAX_RESULTS,
    cancelled: threading.Event | None = None,
    snapshots: Sequence[SearchSnapshot] = (),
    ignore: WorkspaceIgnore | None = None,
    on_validated: Callable[[], None] | None = None,
    regex: bool = False,
) -> SearchResponse:
    """Search literal text in the workspace and optional unsaved editor snapshots.

    Disk candidates are walked once, using pynepad's ignore service, and sent
    to ripgrep in command-line-sized batches. Snapshot content uses the same
    ripgrep process and matching flags through standard input. The result cap
    bounds the number of returned lines; cancellation is checked during the
    walk and while ripgrep is running.
    """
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
    if type(limit) is not int or not 1 <= limit <= MAX_RESULTS:
        raise ValueError(f"Result limit must be between 1 and {MAX_RESULTS}")
    if path_filter is not None and not isinstance(path_filter, str):
        raise TypeError("path_filter must be a string or None")
    if not isinstance(snapshots, Sequence) or isinstance(snapshots, (str, bytes)):
        raise TypeError("snapshots must be a sequence of editor snapshots")

    root = Path(root).resolve(strict=True)
    if not root.is_dir():
        raise NotADirectoryError(str(root))
    workspace_ignore = ignore or WorkspaceIgnore(root)
    if os.path.normcase(str(workspace_ignore.root)) != os.path.normcase(str(root)):
        raise ValueError("Workspace ignore rules belong to a different workspace")
    ignore_revision = workspace_ignore.revision
    cancel_event = cancelled or threading.Event()
    path_needle = path_filter.replace("\\", "/").casefold() if path_filter else None
    extension_filter = _normalize_extensions(extensions)

    response: SearchResponse = {
        "results": [],
        "truncated": False,
        "cancelled": False,
        "error": None,
    }
    if cancel_event.is_set():
        response["cancelled"] = True
        return response

    state = _SearchState(root, workspace_ignore, ignore_revision, limit)
    superseded: set[str] = set()
    seen_snapshot_paths: set[str] = set()
    snapshot_values: dict[str, tuple[str, str]] = {}
    for snapshot in snapshots:
        if not isinstance(snapshot, dict):
            raise TypeError("Each snapshot must contain a path and content string")
        path = snapshot.get("path")
        content = snapshot.get("content")
        if not isinstance(path, str) or not isinstance(content, str):
            raise ValueError("Each snapshot must contain a path and content string")
        relative = _validate_snapshot_path(root, path)
        key = _path_key(relative)
        if key in seen_snapshot_paths:
            raise ValueError("A workspace path can appear only once in snapshots")
        seen_snapshot_paths.add(key)
        if not _matches_filters(relative, path_needle, extension_filter):
            continue
        if workspace_ignore.is_excluded(relative):
            continue
        if not is_editor_text_file(relative):
            continue
        # Validate that the bridge payload can be sent to ripgrep as UTF-8.
        try:
            content.encode("utf-8")
        except UnicodeEncodeError as error:
            raise ValueError(
                "Snapshot content must contain valid Unicode text"
            ) from error
        superseded.add(key)
        snapshot_values[key] = (relative, content)

    if on_validated is not None:
        on_validated()
    if cancel_event.is_set():
        response["cancelled"] = True
        return response
    try:
        rg = _find_ripgrep()
    except FileNotFoundError as error:
        response["error"] = str(error)
        return response

    for key in sorted(snapshot_values):
        if cancel_event.is_set():
            response["cancelled"] = True
            response["results"] = state.results
            return response
        relative, content = snapshot_values[key]
        truncated, was_cancelled, error = _run_rg(
            rg,
            query,
            case_mode,
            state,
            paths=None,
            input_content=content,
            input_file=None,
            snapshot_path=relative,
            cancelled=cancel_event,
            regex=regex,
        )
        if truncated:
            response["truncated"] = True
            break
        if error is not None:
            response["error"] = error
            break
        if was_cancelled:
            response["cancelled"] = True
            break

    walk_error: list[str] = []

    def on_walk_error(error: OSError | ValueError) -> None:
        if not walk_error:
            walk_error.append(str(error))

    if (
        not response["truncated"]
        and not response["cancelled"]
        and response["error"] is None
    ):
        internal_prefixes = getattr(workspace_ignore, "_internal_prefixes", ())
        if () in internal_prefixes:
            fast_outcome: tuple[bool, bool, str | None, str | None] | None = (
                False,
                False,
                None,
                None,
            )
        else:
            fast_outcome = _try_fast_disk_search(
                rg,
                query,
                case_mode,
                state,
                superseded=superseded,
                path_needle=path_needle,
                extension_filter=extension_filter,
                cancelled=cancel_event,
                regex=regex,
            )
        if fast_outcome is not None:
            truncated, was_cancelled, error, io_error = fast_outcome
            response["truncated"] = truncated
            response["cancelled"] = was_cancelled
            response["error"] = error
            if io_error is not None and not walk_error:
                walk_error.append(io_error)
        else:
            _search_disk_walked(
                rg,
                query,
                case_mode,
                state,
                superseded=superseded,
                path_needle=path_needle,
                extension_filter=extension_filter,
                cancelled=cancel_event,
                regex=regex,
                response=response,
                on_walk_error=on_walk_error,
            )

    response["results"] = state.results
    if response["error"] is None and walk_error:
        response["error"] = walk_error[0]
    if workspace_ignore.revision != ignore_revision:
        response["results"] = []
        response["truncated"] = False
        response["error"] = _VISIBILITY_CHANGED
    return response


def _search_disk_walked(
    rg: str,
    query: str,
    case_mode: CaseMode,
    state: _SearchState,
    *,
    superseded: set[str],
    path_needle: str | None,
    extension_filter: frozenset[str] | None,
    cancelled: threading.Event,
    regex: bool,
    response: SearchResponse,
    on_walk_error: Callable[[OSError | ValueError], None],
) -> None:
    """Fallback path: walk visible files via WorkspaceIgnore and batch to rg."""
    root = state.root
    workspace_ignore = state.ignore
    ignore_revision = state.ignore_revision
    batch: list[str] = []
    batch_length = _rg_command_length(rg, query, case_mode, path_count=0, regex=regex)
    for dir_rel, _dir_path, _visible_dirs, visible_files in (
        workspace_ignore.walk_visible(
            root,
            on_error=on_walk_error,
            cancelled=cancelled.is_set,
            expected_revision=ignore_revision,
            scandir=os.scandir,
        )
    ):
        if cancelled.is_set():
            response["cancelled"] = True
            break
        if workspace_ignore.revision != ignore_revision:
            response["error"] = _VISIBILITY_CHANGED
            break
        prefix = f"{dir_rel}/" if dir_rel else ""
        for entry in visible_files:
            if cancelled.is_set():
                response["cancelled"] = True
                break
            if workspace_ignore.revision != ignore_revision:
                response["error"] = _VISIBILITY_CHANGED
                break
            name = entry.name
            relative = f"{prefix}{name}"
            key = _path_key(relative)
            if key in superseded:
                continue
            if not is_editor_text_file(name):
                continue
            if not _matches_filters(relative, path_needle, extension_filter):
                continue
            try:
                info = entry.stat(follow_symlinks=False)
            except OSError as error:
                on_walk_error(error)
                continue
            # A single no-follow stat supplies type, junction tag and size.
            # Keep cloud-backed regular files with unrelated reparse tags.
            if not _is_regular_non_junction(info):
                continue
            if (
                not name.lower().endswith(".md")
                and info.st_size > TEXT_FILE_MAX_BYTES
            ):
                continue

            argument_length = _argument_length(relative)
            if batch and batch_length + argument_length > MAX_WINDOWS_COMMAND_CHARS:
                truncated, was_cancelled, error = _run_rg(
                    rg,
                    query,
                    case_mode,
                    state,
                    paths=batch,
                    input_content=None,
                    input_file=None,
                    snapshot_path=None,
                    cancelled=cancelled,
                    regex=regex,
                )
                batch = []
                batch_length = _rg_command_length(
                    rg, query, case_mode, path_count=0, regex=regex
                )
                if truncated:
                    response["truncated"] = True
                    break
                if error is not None:
                    response["error"] = error
                    break
                if was_cancelled:
                    response["cancelled"] = True
                    break
            if batch_length + argument_length > MAX_WINDOWS_COMMAND_CHARS:
                try:
                    long_path = workspace_file_path(root, relative)
                    with long_path.open("rb") as source:
                        truncated, was_cancelled, error = _run_rg(
                            rg,
                            query,
                            case_mode,
                            state,
                            paths=None,
                            input_content=None,
                            input_file=source,
                            snapshot_path=relative,
                            cancelled=cancelled,
                            regex=regex,
                        )
                except (OSError, ValueError) as error:
                    on_walk_error(error)
                    continue
                if truncated:
                    response["truncated"] = True
                    break
                if error is not None:
                    response["error"] = error
                    break
                if was_cancelled:
                    response["cancelled"] = True
                    break
                continue
            batch.append(relative)
            batch_length += argument_length

        if (
            response["cancelled"]
            or response["truncated"]
            or response["error"] is not None
        ):
            break

    if (
        not response["cancelled"]
        and not response["truncated"]
        and response["error"] is None
    ):
        if cancelled.is_set():
            response["cancelled"] = True
        elif workspace_ignore.revision != ignore_revision:
            response["error"] = _VISIBILITY_CHANGED

    if (
        batch
        and not response["cancelled"]
        and not response["truncated"]
        and response["error"] is None
    ):
        truncated, was_cancelled, error = _run_rg(
            rg,
            query,
            case_mode,
            state,
            paths=batch,
            input_content=None,
            input_file=None,
            snapshot_path=None,
            cancelled=cancelled,
            regex=regex,
        )
        response["truncated"] = truncated
        response["cancelled"] = was_cancelled
        response["error"] = error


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


def _build_fast_passes(
    extension_filter: frozenset[str] | None,
) -> list[list[str]] | None:
    """Build per-pass rg type/size args (.md first, then non-.md), or None to fall back."""
    if extension_filter is None:
        md_pass = ["--type-add", f"m:{_MD_TYPE_ARG}", "-t", "m", "--text"]
        non_md_pass = [
            *_EXTERNAL_TYPE_ARGS,
            "--type-add",
            f"m:{_MD_TYPE_ARG}",
            "-T",
            "e",
            "-T",
            "m",
            f"--max-filesize={TEXT_FILE_MAX_BYTES}",
        ]
        return [md_pass, non_md_pass]

    for ext in extension_filter:
        if not _SAFE_EXT_RE.match(ext):
            return None
    passes: list[list[str]] = []
    if ".md" in extension_filter:
        # ?*.md matches Path.suffix == ".md" (excludes bare dotfile named ".md").
        passes.append(["--type-add", f"m:{_MD_EXT_TYPE_ARG}", "-t", "m", "--text"])
    non_md_exts = sorted(
        ext
        for ext in extension_filter
        if ext != ".md" and ext not in EXTERNAL_EXTENSIONS
    )
    if non_md_exts:
        args: list[str] = []
        for ext in non_md_exts:
            args.extend(("--type-add", f"i:?*{_ci_glob(ext)}"))
        args.extend(("-t", "i", f"--max-filesize={TEXT_FILE_MAX_BYTES}"))
        passes.append(args)
    for pass_args in passes:
        if (
            _command_units(subprocess.list2cmdline(pass_args))
            > MAX_WINDOWS_COMMAND_CHARS // 2
        ):
            return None
    return passes


def _normalize_rg_path(raw_path: str) -> str:
    normalized = raw_path.replace("\\", "/")
    while normalized.startswith("./"):
        normalized = normalized[2:]
    return normalized


def _classify_rg_stderr(
    stderr_file: BinaryIO,
    return_code: int | None,
) -> tuple[str | None, str | None]:
    """Return ``(fatal_error, first_io_error)`` from a completed rg process."""
    stderr_file.seek(0)
    raw = stderr_file.read(_MAX_FAST_STDERR_BYTES)
    if return_code in (0, 1):
        return None, None
    text = raw.decode("utf-8", errors="replace")
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    if lines and all(_RG_OS_ERROR_RE.match(line) for line in lines):
        return None, lines[0][:4096]
    message = (
        "\n".join(lines)[:4096] if lines else f"Ripgrep exited with status {return_code}"
    )
    return message, None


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
            if len(nested) >= MAX_MERGED_NESTED_IGNORES:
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


def _run_rg_directory(
    executable: str,
    query: str,
    case_mode: CaseMode,
    state: _SearchState,
    *,
    ignore_file_arg: list[str],
    internal_globs: list[str],
    pass_args: list[str],
    superseded: set[str],
    path_needle: str | None,
    extension_filter: frozenset[str] | None,
    cancelled: threading.Event | _CombinedEvent,
    regex: bool,
) -> tuple[bool, bool, str | None, str | None]:
    """Run one directory-level rg pass and stream validated hits to state."""
    command = [
        executable,
        *_RG_DIR_ARGUMENTS,
        *ignore_file_arg,
        *internal_globs,
        *pass_args,
    ]
    if not regex:
        command.append("--fixed-strings")
    if case_mode == "ignore_case":
        command.append("--ignore-case")
    command.extend(("--regexp", query, "--", "."))

    records: Queue[_RgRecord] = Queue(maxsize=32)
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
    except OSError as error:
        stderr_file.close()
        return False, False, f"Could not start ripgrep: {error}", None
    if process.stdout is None:
        stderr_file.close()
        process.kill()
        process.wait()
        return False, False, "Ripgrep did not provide search output", None

    reader = threading.Thread(
        target=_read_rg_records,
        args=(process.stdout, records, stop_reader),
        name="workspace-content-search-dir-output",
        daemon=True,
    )
    reader.start()

    truncated = False
    was_cancelled = False
    error_message: str | None = None
    io_error: str | None = None
    try:
        while True:
            if cancelled.is_set():
                was_cancelled = True
                break
            if state.ignore.revision != state.ignore_revision:
                was_cancelled = True
                error_message = _VISIBILITY_CHANGED
                break
            try:
                record = records.get(timeout=0.05)
            except Empty:
                if process.poll() is not None and not reader.is_alive():
                    break
                continue
            if record is None:
                break
            output_path, match_record = record
            parsed = _parse_rg_record(match_record)
            if parsed is None:
                continue
            line_number, byte_column = parsed
            try:
                relative = _normalize_rg_path(output_path.decode("utf-8"))
            except UnicodeDecodeError:
                continue
            if not relative:
                continue
            if _path_key(relative) in superseded:
                continue
            if not is_editor_text_file(relative):
                continue
            if not _matches_filters(relative, path_needle, extension_filter):
                continue
            if state.add_match(relative, line_number, byte_column):
                truncated = True
                break
    finally:
        if was_cancelled or truncated:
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
        fatal_error, non_fatal_io = (
            (None, None)
            if was_cancelled or truncated
            else _classify_rg_stderr(stderr_file, return_code)
        )
        stderr_file.close()

    if error_message is None and fatal_error is not None:
        error_message = fatal_error
    io_error = non_fatal_io
    return truncated, was_cancelled, error_message, io_error


class _CombinedEvent:
    """Expose ``is_set()`` across a caller cancel event and an internal abort flag."""

    def __init__(self, primary: threading.Event, secondary: threading.Event) -> None:
        self._primary = primary
        self._secondary = secondary

    def is_set(self) -> bool:
        return self._primary.is_set() or self._secondary.is_set()


def _passes_fit_command_limit(
    executable: str,
    query: str,
    case_mode: CaseMode,
    ignore_file_arg: list[str],
    internal_globs: list[str],
    passes: Sequence[list[str]],
    *,
    regex: bool,
) -> bool:
    for pass_args in passes:
        probe = [
            executable,
            *_RG_DIR_ARGUMENTS,
            *ignore_file_arg,
            *internal_globs,
            *pass_args,
        ]
        if not regex:
            probe.append("--fixed-strings")
        if case_mode == "ignore_case":
            probe.append("--ignore-case")
        probe.extend(("--regexp", query, "--", "."))
        if (
            _command_units(subprocess.list2cmdline(probe))
            >= MAX_WINDOWS_COMMAND_CHARS
        ):
            return False
    return True


def _run_fast_passes(
    executable: str,
    query: str,
    case_mode: CaseMode,
    state: _SearchState,
    *,
    ignore_file_arg: list[str],
    internal_globs: list[str],
    passes: Sequence[list[str]],
    superseded: set[str],
    path_needle: str | None,
    extension_filter: frozenset[str] | None,
    cancelled: threading.Event,
    regex: bool,
    first_io_error: str | None,
) -> tuple[bool, bool, str | None, str | None]:
    for pass_args in passes:
        truncated, was_cancelled, fatal_error, io_error = _run_rg_directory(
            executable,
            query,
            case_mode,
            state,
            ignore_file_arg=ignore_file_arg,
            internal_globs=internal_globs,
            pass_args=pass_args,
            superseded=superseded,
            path_needle=path_needle,
            extension_filter=extension_filter,
            cancelled=cancelled,
            regex=regex,
        )
        if first_io_error is None and io_error is not None:
            first_io_error = io_error
        if truncated or was_cancelled or fatal_error is not None:
            return truncated, was_cancelled, fatal_error, first_io_error
    return False, False, None, first_io_error


def _try_fast_disk_search(
    executable: str,
    query: str,
    case_mode: CaseMode,
    state: _SearchState,
    *,
    superseded: set[str],
    path_needle: str | None,
    extension_filter: frozenset[str] | None,
    cancelled: threading.Event,
    regex: bool,
) -> tuple[bool, bool, str | None, str | None] | None:
    """Attempt directory-level ``rg --ignore-file`` search.

    Overlaps bounded nested ``.pynepadignore`` discovery with the first ``rg``
    pass using an isolated child state when no nested ignore files are cached.
    If visible positive-only nested ignore files are found, speculative hits
    are discarded and all passes run cleanly against a single merged ignore
    file; negations, ambiguous syntax, or cap overflows fall back to
    ``walk_visible``.
    """
    sanitized = _sanitize_root_ignore_rules(state.ignore)
    if sanitized is None:
        return None
    has_rules, rules_text = sanitized
    internal_globs = _build_internal_globs(state.ignore)
    if internal_globs is None:
        return None
    passes = _build_fast_passes(extension_filter)
    if passes is None:
        return None
    if not passes:
        return False, False, None, None

    with tempfile.TemporaryDirectory(prefix="pynepad-rg-") as temp_dir:
        ignore_file_arg: list[str] = []
        if has_rules:
            ignore_path = Path(temp_dir) / "ignore"
            ignore_path.write_text(rules_text, encoding="utf-8", newline="\n")
            ignore_file_arg = [f"--ignore-file={ignore_path}"]

        if not _passes_fit_command_limit(
            executable,
            query,
            case_mode,
            ignore_file_arg,
            internal_globs,
            passes,
            regex=regex,
        ):
            return None

        cached_nested = state.ignore.cached_nested_ignores(state.ignore_revision)
        nested_from_cache = cached_nested is not None
        if cached_nested is not None:
            nested_entries = cached_nested
            first_io_error = None
        elif state.ignore.has_nested_ignore_files():
            nested_entries, rev_error, scan_cancelled, scan_io_error = (
                _collect_visible_nested_ignores(
                    executable,
                    state,
                    ignore_file_arg,
                    internal_globs,
                    cancelled,
                )
            )
            if scan_cancelled:
                return False, True, rev_error, None
            if nested_entries is None:
                return None
            if not nested_entries:
                state.ignore.set_cached_nested_ignores(state.ignore_revision, [])
            first_io_error = scan_io_error
        else:
            nested_abort = threading.Event()
            nested_result: list[
                tuple[list[tuple[str, str]] | None, str | None, bool, str | None]
            ] = []

            def run_nested_scan() -> None:
                outcome = _collect_visible_nested_ignores(
                    executable,
                    state,
                    ignore_file_arg,
                    internal_globs,
                    cancelled,
                )
                nested_result.append(outcome)
                if outcome[0] != [] or outcome[2]:
                    nested_abort.set()

            nested_thread = threading.Thread(
                target=run_nested_scan,
                name="workspace-content-search-nested-check",
                daemon=True,
            )
            nested_thread.start()

            remaining_limit = state.limit - len(state.results)
            speculative = _SearchState(
                state.root, state.ignore, state.ignore_revision, remaining_limit
            )
            first_cancel = _CombinedEvent(cancelled, nested_abort)
            try:
                truncated, was_cancelled, fatal_error, pass_io_error = _run_rg_directory(
                    executable,
                    query,
                    case_mode,
                    speculative,
                    ignore_file_arg=ignore_file_arg,
                    internal_globs=internal_globs,
                    pass_args=passes[0],
                    superseded=superseded,
                    path_needle=path_needle,
                    extension_filter=extension_filter,
                    cancelled=first_cancel,
                    regex=regex,
                )
            finally:
                nested_thread.join()

            nested_entries, rev_error, scan_cancelled, scan_io_error = nested_result[0]
            if scan_cancelled or (cancelled.is_set() and was_cancelled):
                return False, True, rev_error or fatal_error, None
            if nested_entries is None:
                return None

            if not nested_entries:
                state.ignore.set_cached_nested_ignores(state.ignore_revision, [])
                state.results.extend(speculative.results)
                state.seen.update(speculative.seen)
                state.cached_path = speculative.cached_path
                state.cached_lines = speculative.cached_lines

                first_io_error = scan_io_error or pass_io_error
                if truncated or was_cancelled or fatal_error is not None:
                    return truncated, was_cancelled, fatal_error, first_io_error

                return _run_fast_passes(
                    executable,
                    query,
                    case_mode,
                    state,
                    ignore_file_arg=ignore_file_arg,
                    internal_globs=internal_globs,
                    passes=passes[1:],
                    superseded=superseded,
                    path_needle=path_needle,
                    extension_filter=extension_filter,
                    cancelled=cancelled,
                    regex=regex,
                    first_io_error=first_io_error,
                )

            first_io_error = scan_io_error

        if nested_entries:
            merged_text, rev_error = _merge_nested_ignore_rules(
                state,
                rules_text if has_rules else "",
                nested_entries,
            )
            if rev_error is not None:
                return False, True, rev_error, None
            if merged_text is None:
                return None
            if not nested_from_cache:
                state.ignore.set_cached_nested_ignores(
                    state.ignore_revision, nested_entries
                )
            if merged_text:
                merged_path = Path(temp_dir) / "ignore-merged"
                merged_path.write_text(merged_text, encoding="utf-8", newline="\n")
                ignore_file_arg = [f"--ignore-file={merged_path}"]
            else:
                ignore_file_arg = []
            if not _passes_fit_command_limit(
                executable,
                query,
                case_mode,
                ignore_file_arg,
                internal_globs,
                passes,
                regex=regex,
            ):
                return None

        return _run_fast_passes(
            executable,
            query,
            case_mode,
            state,
            ignore_file_arg=ignore_file_arg,
            internal_globs=internal_globs,
            passes=passes,
            superseded=superseded,
            path_needle=path_needle,
            extension_filter=extension_filter,
            cancelled=cancelled,
            regex=regex,
            first_io_error=first_io_error,
        )


def _find_ripgrep() -> str:
    """Prefer the packaged executable, then a developer-installed ripgrep."""
    if sys.platform == "win32":
        bundle_dir_value = getattr(sys, "_MEIPASS", None)
        app_dir = Path(sys.executable).resolve().parent
        search_dirs = (
            [Path(bundle_dir_value)] if isinstance(bundle_dir_value, str) else []
        )
        search_dirs.append(app_dir)
        for directory in search_dirs:
            candidate = directory / "rg.exe"
            if candidate.is_file():
                return str(candidate)
    executable = shutil.which("rg")
    if executable is not None:
        return executable
    if sys.platform == "win32":
        raise FileNotFoundError(
            "ripgrep is required for workspace content search. Install rg for "
            "development or include rg.exe with the Windows application."
        )
    raise FileNotFoundError("ripgrep is required for workspace content search")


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


def _rg_command_length(
    executable: str,
    query: str,
    case_mode: CaseMode,
    *,
    path_count: int,
    regex: bool = False,
) -> int:
    base = [executable, *_RG_ARGUMENTS]
    if not regex:
        base.append("--fixed-strings")
    if case_mode == "ignore_case":
        base.append("--ignore-case")
    base.extend(("--regexp", query, "--"))
    return _command_units(subprocess.list2cmdline(base)) + path_count


def _command_units(value: str) -> int:
    """Count Windows command-line UTF-16 units, including supplementary chars."""
    return len(value.encode("utf-16-le", errors="surrogatepass")) // 2


def _make_command(
    executable: str,
    query: str,
    case_mode: CaseMode,
    paths: Sequence[str] | None,
    *,
    regex: bool = False,
) -> list[str]:
    command = [executable, *_RG_ARGUMENTS]
    if not regex:
        command.append("--fixed-strings")
    if case_mode == "ignore_case":
        command.append("--ignore-case")
    command.extend(("--regexp", query, "--"))
    if paths is not None:
        command.extend(paths)
    else:
        command.append("-")
    return command


def _run_rg(
    executable: str,
    query: str,
    case_mode: CaseMode,
    state: _SearchState,
    *,
    paths: Sequence[str] | None,
    input_content: str | None,
    input_file: BinaryIO | None,
    snapshot_path: str | None,
    cancelled: threading.Event,
    regex: bool = False,
) -> tuple[bool, bool, str | None]:
    """Run one rg invocation and stream bounded match records to the caller."""
    command = _make_command(executable, query, case_mode, paths, regex=regex)
    snapshot_lines = _split_lines(input_content) if input_content is not None else None
    records: Queue[_RgRecord] = Queue(maxsize=32)
    stop_reader = threading.Event()
    stdin: int | BinaryIO
    if input_content is not None:
        stdin = subprocess.PIPE
    elif input_file is not None:
        stdin = input_file
    else:
        stdin = subprocess.DEVNULL
    stderr_file = tempfile.TemporaryFile()
    try:
        process = subprocess.Popen(
            command,
            cwd=state.root,
            stdin=stdin,
            stdout=subprocess.PIPE,
            stderr=stderr_file,
            bufsize=0,
            creationflags=subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0,
        )
    except OSError as error:
        stderr_file.close()
        return False, False, f"Could not start ripgrep: {error}"
    if process.stdout is None:
        stderr_file.close()
        process.kill()
        process.wait()
        return False, False, "Ripgrep did not provide search output"

    reader = threading.Thread(
        target=_read_rg_records,
        args=(process.stdout, records, stop_reader),
        name="workspace-content-search-output",
        daemon=True,
    )
    reader.start()
    writer: threading.Thread | None = None
    if input_content is not None and process.stdin is not None:
        writer = threading.Thread(
            target=_write_rg_input,
            args=(process.stdin, input_content),
            name="workspace-content-search-input",
            daemon=True,
        )
        writer.start()

    truncated = False
    was_cancelled = False
    error_message: str | None = None
    path_map = {_path_key(relative): relative for relative in paths or ()}
    try:
        while True:
            if cancelled.is_set():
                was_cancelled = True
                break
            if state.ignore.revision != state.ignore_revision:
                was_cancelled = True
                error_message = _VISIBILITY_CHANGED
                break
            try:
                record = records.get(timeout=0.05)
            except Empty:
                if process.poll() is not None and not reader.is_alive():
                    break
                continue
            if record is None:
                break
            output_path, match_record = record
            parsed = _parse_rg_record(match_record)
            if parsed is None:
                continue
            line_number, byte_column = parsed
            if snapshot_path is not None:
                relative = snapshot_path
                content = input_content
            else:
                try:
                    raw_path = output_path.decode("utf-8")
                except UnicodeDecodeError:
                    continue
                relative = path_map.get(_path_key(raw_path))
                content = None
            if relative is None:
                continue
            if content is None:
                # Disk content is validated and cached by SearchState on demand.
                hit_overflow = state.add_match(
                    relative,
                    line_number,
                    byte_column,
                )
            else:
                hit_overflow = state.add_match(
                    relative,
                    line_number,
                    byte_column,
                    snapshot_lines=snapshot_lines,
                )
            if hit_overflow:
                truncated = True
                break
    finally:
        if was_cancelled or truncated:
            _terminate(process)
        elif process.poll() is None:
            # The reader reached EOF, so the producer has completed its output.
            try:
                process.wait(timeout=2)
            except subprocess.TimeoutExpired:
                _terminate(process)
        stop_reader.set()
        if process.poll() is None:
            _terminate(process)
        reader.join(timeout=1)
        if writer is not None:
            writer.join(timeout=1)
        if process.stdout is not None:
            process.stdout.close()
        stderr_file.seek(0)
        stderr_text = stderr_file.read(4096).decode("utf-8", errors="replace").strip()
        return_code = process.poll()
        stderr_file.close()

    if not was_cancelled and not truncated and return_code not in (0, 1):
        error_message = stderr_text or f"Ripgrep exited with status {return_code}"
    return truncated, was_cancelled, error_message


def _parse_rg_record(record: bytes) -> tuple[int, int] | None:
    line_number_data, separator, rest = record.partition(b":")
    if not separator:
        return None
    column_data, separator, _preview = rest.partition(b":")
    if not separator:
        return None
    try:
        line_number = int(line_number_data)
        byte_column = int(column_data)
    except ValueError:
        return None
    if line_number < 1 or byte_column < 1:
        return None
    return line_number, byte_column


def _read_rg_records(
    stream: BinaryIO,
    records: Queue[_RgRecord],
    stopped: threading.Event,
) -> None:
    """Split `--null --vimgrep` output without assuming paths lack newlines."""
    path = bytearray()
    record = bytearray()
    reading_path = True

    def enqueue(item: _RgRecord) -> bool:
        while not stopped.is_set():
            try:
                records.put(item, timeout=0.05)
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
            separator = b"\x00" if reading_path else b"\n"
            index = chunk.find(separator, cursor)
            if index < 0:
                target = path if reading_path else record
                target.extend(chunk[cursor:])
                break
            target = path if reading_path else record
            target.extend(chunk[cursor:index])
            cursor = index + 1
            if reading_path:
                reading_path = False
            else:
                if not enqueue((bytes(path), bytes(record))):
                    return
                path.clear()
                record.clear()
                reading_path = True
    if not stopped.is_set():
        if reading_path and path:
            enqueue((bytes(path), b""))
        elif not reading_path:
            enqueue((bytes(path), bytes(record)))
        enqueue(None)


def _write_rg_input(stream: BinaryIO, content: str) -> None:
    """Send snapshot text in bounded chunks so cancellation can close the pipe."""
    try:
        for offset in range(0, len(content), 64 * 1024):
            data = content[offset : offset + 64 * 1024].encode("utf-8")
            written_total = 0
            while written_total < len(data):
                written = os.write(stream.fileno(), data[written_total:])
                if written <= 0:
                    raise BrokenPipeError("ripgrep stopped reading editor content")
                written_total += written
    except (BrokenPipeError, OSError, ValueError):
        pass
    finally:
        try:
            stream.close()
        except OSError:
            pass


def _terminate(process: subprocess.Popen[bytes]) -> None:
    if process.poll() is not None:
        return
    process.terminate()
    try:
        process.wait(timeout=0.25)
    except subprocess.TimeoutExpired:
        process.kill()
        process.wait()
