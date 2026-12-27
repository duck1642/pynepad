"""Run bounded literal searches over editor-openable workspace text files."""

from __future__ import annotations

import ntpath
import os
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

from backend.modules.notes import (
    TEXT_FILE_MAX_BYTES,
    UTF16_UTF32_BOMS,
    workspace_file_path,
)
from backend.services.file_kinds import is_editor_text_file
from backend.services.workspace_ignore import WorkspaceIgnore

CaseMode = Literal["ignore_case", "match_case"]
MAX_RESULTS = 500
MAX_QUERY_CHARS = 4096
MAX_WINDOWS_COMMAND_CHARS = 30_000
RG_MAX_COLUMNS = 4096
EXCERPT_CONTEXT_CHARS = 96
_VISIBILITY_CHANGED = "Workspace visibility rules changed during search; search again."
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
        batch: list[str] = []
        batch_length = _rg_command_length(rg, query, case_mode, path_count=0, regex=regex)
        pending: list[tuple[str, str]] = [(str(root), "")]
        while pending:
            if cancel_event.is_set():
                response["cancelled"] = True
                break
            if workspace_ignore.revision != ignore_revision:
                response["error"] = _VISIBILITY_CHANGED
                break
            directory, prefix = pending.pop()
            try:
                with os.scandir(directory) as entries:
                    items = list(entries)
            except OSError as error:
                on_walk_error(error)
                continue

            subfolders: list[tuple[str, str]] = []
            for entry in items:
                if cancel_event.is_set():
                    response["cancelled"] = True
                    break
                if workspace_ignore.revision != ignore_revision:
                    response["error"] = _VISIBILITY_CHANGED
                    break
                name = entry.name
                relative = f"{prefix}{name}"
                try:
                    is_dir = entry.is_dir(follow_symlinks=False)
                except OSError as error:
                    on_walk_error(error)
                    continue
                if is_dir:
                    try:
                        info = entry.stat(follow_symlinks=False)
                        if not _is_real_directory(info):
                            continue
                        excluded = workspace_ignore.is_excluded(
                            relative, is_directory=True
                        )
                    except OSError as error:
                        on_walk_error(error)
                        continue
                    if not excluded:
                        subfolders.append((entry.path, f"{relative}/"))
                    continue

                key = _path_key(relative)
                if key in superseded:
                    continue
                if not is_editor_text_file(name):
                    continue
                if not _matches_filters(relative, path_needle, extension_filter):
                    continue
                try:
                    if workspace_ignore.is_excluded(relative):
                        continue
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
                        cancelled=cancel_event,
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
                                cancelled=cancel_event,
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
            pending.extend(reversed(subfolders))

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
                cancelled=cancel_event,
                regex=regex,
            )
            response["truncated"] = truncated
            response["cancelled"] = was_cancelled
            response["error"] = error

    response["results"] = state.results
    if response["error"] is None and walk_error:
        response["error"] = walk_error[0]
    if workspace_ignore.revision != ignore_revision:
        response["results"] = []
        response["truncated"] = False
        response["error"] = _VISIBILITY_CHANGED
    return response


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
