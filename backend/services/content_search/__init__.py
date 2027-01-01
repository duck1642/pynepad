"""Run bounded literal searches over editor-openable workspace text files."""

from __future__ import annotations

import os
import threading
from collections.abc import Callable, Sequence
from pathlib import Path

from backend.modules.notes import TEXT_FILE_MAX_BYTES, workspace_file_path
from backend.services.file_kinds import is_editor_text_file
from backend.services.workspace_ignore import WorkspaceIgnore

from .fast_search import (
    _build_fast_passes,
    _passes_fit_command_limit,
    _run_fast_passes,
    _run_rg_directory,
    _try_fast_disk_search,
)
from .formatting import (
    _argument_length,
    _command_units,
    _excerpt,
    _is_mount_point,
    _is_real_directory,
    _is_regular_non_junction,
    _matches_filters,
    _normalize_extensions,
    _normalize_rg_path,
    _path_key,
    _read_searchable_content,
    _split_lines,
    _unicode_position,
    _validate_snapshot_path,
)
from .ignore_rules import (
    _anchor_nested_ignore_lines,
    _build_internal_globs,
    _collect_visible_nested_ignores,
    _is_safe_anchor_dir,
    _merge_nested_ignore_rules,
    _read_nested_ignore_file,
    _read_null_paths,
    _sanitize_root_ignore_rules,
)
from .models import (
    _ANCHOR_UNSAFE_CHARS,
    _EXTERNAL_TYPE_ARGS,
    _GLOB_META,
    _IGNORE_FILENAME_GLOB,
    _MAX_FAST_STDERR_BYTES,
    _MD_EXT_TYPE_ARG,
    _MD_TYPE_ARG,
    _RG_ARGUMENTS,
    _RG_DIR_ARGUMENTS,
    _RG_NESTED_THREADS,
    _RG_OS_ERROR_RE,
    _RG_THREADS,
    _SAFE_EXT_RE,
    _VISIBILITY_CHANGED,
    EXCERPT_CONTEXT_CHARS,
    MAX_MERGED_NESTED_IGNORES,
    MAX_QUERY_CHARS,
    MAX_RESULTS,
    MAX_WINDOWS_COMMAND_CHARS,
    RG_MAX_COLUMNS,
    CaseMode,
    SearchHit,
    SearchResponse,
    SearchSnapshot,
    _ci_glob,
    _CombinedEvent,
    _default_rg_threads,
    _RgRecord,
    _SearchState,
)
from .ripgrep import (
    _classify_rg_stderr,
    _find_ripgrep,
    _make_command,
    _parse_rg_record,
    _read_rg_records,
    _rg_command_length,
    _run_rg,
    _terminate,
    _write_rg_input,
)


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


__all__ = [
    "CaseMode",
    "EXCERPT_CONTEXT_CHARS",
    "MAX_MERGED_NESTED_IGNORES",
    "MAX_QUERY_CHARS",
    "MAX_RESULTS",
    "MAX_WINDOWS_COMMAND_CHARS",
    "RG_MAX_COLUMNS",
    "SearchHit",
    "SearchResponse",
    "SearchSnapshot",
    "search_content",
    "_ANCHOR_UNSAFE_CHARS",
    "_EXTERNAL_TYPE_ARGS",
    "_GLOB_META",
    "_IGNORE_FILENAME_GLOB",
    "_MAX_FAST_STDERR_BYTES",
    "_MD_EXT_TYPE_ARG",
    "_MD_TYPE_ARG",
    "_RG_ARGUMENTS",
    "_RG_DIR_ARGUMENTS",
    "_RG_NESTED_THREADS",
    "_RG_OS_ERROR_RE",
    "_RG_THREADS",
    "_SAFE_EXT_RE",
    "_VISIBILITY_CHANGED",
    "_CombinedEvent",
    "_RgRecord",
    "_SearchState",
    "_anchor_nested_ignore_lines",
    "_argument_length",
    "_build_fast_passes",
    "_build_internal_globs",
    "_ci_glob",
    "_classify_rg_stderr",
    "_collect_visible_nested_ignores",
    "_command_units",
    "_default_rg_threads",
    "_excerpt",
    "_find_ripgrep",
    "_is_mount_point",
    "_is_real_directory",
    "_is_regular_non_junction",
    "_is_safe_anchor_dir",
    "_make_command",
    "_matches_filters",
    "_merge_nested_ignore_rules",
    "_normalize_extensions",
    "_normalize_rg_path",
    "_parse_rg_record",
    "_passes_fit_command_limit",
    "_path_key",
    "_read_nested_ignore_file",
    "_read_null_paths",
    "_read_rg_records",
    "_read_searchable_content",
    "_rg_command_length",
    "_run_fast_passes",
    "_run_rg",
    "_run_rg_directory",
    "_sanitize_root_ignore_rules",
    "_search_disk_walked",
    "_split_lines",
    "_terminate",
    "_try_fast_disk_search",
    "_unicode_position",
    "_validate_snapshot_path",
    "_write_rg_input",
]
