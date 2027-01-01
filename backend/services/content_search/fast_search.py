"""Directory-level fast ripgrep search using merged ignore files."""

from __future__ import annotations

import subprocess
import sys
import tempfile
import threading
from collections.abc import Sequence
from pathlib import Path
from queue import Empty, Queue

from backend.modules.notes import TEXT_FILE_MAX_BYTES
from backend.services.file_kinds import EXTERNAL_EXTENSIONS, is_editor_text_file

from .formatting import (
    _command_units,
    _matches_filters,
    _normalize_rg_path,
    _path_key,
)
from .ignore_rules import (
    _build_internal_globs,
    _merge_nested_ignore_rules,
    _sanitize_root_ignore_rules,
)
from .models import (
    _EXTERNAL_TYPE_ARGS,
    _MD_EXT_TYPE_ARG,
    _MD_TYPE_ARG,
    _RG_DIR_ARGUMENTS,
    _SAFE_EXT_RE,
    _VISIBILITY_CHANGED,
    MAX_WINDOWS_COMMAND_CHARS,
    CaseMode,
    _ci_glob,
    _CombinedEvent,
    _RgRecord,
    _SearchState,
)
from .ripgrep import (
    _classify_rg_stderr,
    _parse_rg_record,
    _read_rg_records,
    _terminate,
)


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
    from backend.services import content_search as _pkg

    collect_nested = _pkg._collect_visible_nested_ignores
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
            nested_entries, rev_error, scan_cancelled, scan_io_error = collect_nested(
                executable,
                state,
                ignore_file_arg,
                internal_globs,
                cancelled,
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
                outcome = collect_nested(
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
