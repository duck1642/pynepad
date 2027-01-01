"""Ripgrep executable discovery, process runner, and output stream parsing."""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
import tempfile
import threading
from collections.abc import Sequence
from pathlib import Path
from queue import Empty, Full, Queue
from typing import BinaryIO

from .formatting import _command_units, _path_key, _split_lines
from .models import (
    _MAX_FAST_STDERR_BYTES,
    _RG_ARGUMENTS,
    _RG_OS_ERROR_RE,
    _VISIBILITY_CHANGED,
    CaseMode,
    _RgRecord,
    _SearchState,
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
