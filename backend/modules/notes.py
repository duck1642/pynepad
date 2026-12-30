"""Coordinate workspace Markdown note and UTF-8 text file I/O."""

import errno
import hashlib
import ntpath
import os
import secrets
import stat
import tempfile
import time
from collections.abc import Callable
from pathlib import Path
from typing import Literal, NotRequired, TypedDict
from urllib.parse import unquote, urlsplit

from backend.app.local_history import (
    HistoryReason,
    HistoryVersionConflict,
    LocalHistoryStore,
)
from backend.services.workspace_ignore import open_shared_binary
from backend.app.save_diagnostics import SavePhase

UTF8_BOM = b"\xef\xbb\xbf"
UTF16_UTF32_BOMS = (
    b"\xff\xfe\x00\x00",
    b"\x00\x00\xfe\xff",
    b"\xff\xfe",
    b"\xfe\xff",
)
TEXT_FILE_MAX_BYTES = 2 * 1024 * 1024


class NoteSnapshot(TypedDict):
    path: str
    content: str
    version: str
    has_bom: NotRequired[bool]


class TextFileSnapshot(TypedDict):
    path: str
    content: str
    version: str
    has_bom: bool


class TextFileReadSuccess(TextFileSnapshot):
    ok: Literal[True]
    size_bytes: int


class TextFileReadFailure(TypedDict):
    ok: Literal[False]
    path: str
    reason: Literal["too_large", "binary", "unsupported_encoding"]
    size_bytes: int
    max_bytes: int


type TextFileReadResult = TextFileReadSuccess | TextFileReadFailure


class WorkspaceFileCopy(TypedDict):
    path: str
    version: str
    size_bytes: int


class NoteBatch(TypedDict):
    notes: list[NoteSnapshot]
    next_index: int


class NoteVersion(TypedDict):
    path: str
    version: str


def list_markdown_notes(
    root: Path, *, is_excluded: Callable[[str, bool], bool] | None = None
) -> list[str]:
    """List workspace Markdown files without following links or hiding scan errors."""
    def raise_scan_error(error: OSError) -> None:
        raise error

    paths: list[str] = []
    for folder, directories, files in os.walk(root, onerror=raise_scan_error):
        parent = Path(folder)
        if is_excluded is not None:
            directories[:] = [
                name for name in directories
                if not is_excluded((parent / name).relative_to(root).as_posix(), True)
            ]
            files = [
                name for name in files
                if not is_excluded((parent / name).relative_to(root).as_posix(), False)
            ]
        # Linked directories and files need a deliberate policy before planning moves.
        for name in directories + files:
            path = parent / name
            if path.is_symlink() or path.is_junction():
                raise ValueError(f"Cannot plan across a link or junction: {path}")
        for name in files:
            if name.lower().endswith(".md"):
                paths.append((parent / name).relative_to(root).as_posix())
    return sorted(paths)


def read_note_batch(
    root: Path, paths: list[str], start: int, max_bytes: int, max_notes: int
) -> NoteBatch:
    """Read a bounded batch; a single oversized note is returned on its own."""
    if not isinstance(paths, list) or not all(isinstance(path, str) for path in paths):
        raise TypeError("Note paths must be a list of strings")
    if any(type(value) is not int for value in (start, max_bytes, max_notes)):
        raise TypeError("Batch limits must be integers")
    if (
        not 0 <= start <= len(paths)
        or not 1 <= max_bytes <= 2_000_000
        or not 1 <= max_notes <= 100
    ):
        raise ValueError("Invalid note batch limits")
    notes: list[NoteSnapshot] = []
    total = 0
    index = start
    while index < len(paths) and len(notes) < max_notes:
        note = read_note(root, paths[index])
        size = len(note["content"].encode("utf-8"))
        if notes and total + size > max_bytes:
            break
        notes.append(note)
        total += size
        index += 1
    return {"notes": notes, "next_index": index}


class NoteConflictError(Exception):
    """Signal that the file no longer matches the version being edited."""


class NoteReadOnlyError(PermissionError):
    """Signal that a regular target file is marked read-only and cannot be overwritten."""


def validate_note_rewrites(
    root: Path, rewrites: list[NoteSnapshot], versions: dict[str, str] | None = None
) -> None:
    """Check planned note versions before starting a multi-file operation."""
    if not isinstance(rewrites, list):
        raise TypeError("Note rewrites must be a list")
    seen: set[str] = set()
    for rewrite in rewrites:
        if not isinstance(rewrite, dict) or not all(
            isinstance(rewrite.get(key), str) for key in ("path", "content", "version")
        ):
            raise ValueError("Invalid note rewrite")
        if "has_bom" in rewrite and not isinstance(rewrite["has_bom"], bool):
            raise ValueError("Invalid note rewrite")
        # Reject content that cannot be written before starting the move.
        rewrite["content"].encode("utf-8")
        path = note_path(root, rewrite["path"])
        key = os.path.normcase(str(path))
        if key in seen:
            raise ValueError("A note cannot appear twice in the plan")
        seen.add(key)
        if versions is not None:
            if versions.get(rewrite["path"]) != rewrite["version"]:
                raise ValueError("Rewrites must belong to the scanned note versions")
            continue
        try:
            current = path.read_bytes()
        except FileNotFoundError as error:
            raise NoteConflictError(
                f"Note was deleted or moved: {rewrite['path']}"
            ) from error
        if hashlib.sha256(current).hexdigest() != rewrite["version"]:
            raise NoteConflictError(f"Note changed on disk: {rewrite['path']}")


def validate_note_scan(
    root: Path,
    snapshots: list[NoteVersion],
    *,
    is_excluded: Callable[[str, bool], bool] | None = None,
) -> dict[str, str]:
    """Reject a plan if any scanned note changed or the set of notes differs."""
    if not isinstance(snapshots, list):
        raise TypeError("Note versions must be a list")
    seen: set[str] = set()
    for snapshot in snapshots:
        if not isinstance(snapshot, dict) or not all(
            isinstance(snapshot.get(key), str) for key in ("path", "version")
        ):
            raise ValueError("Invalid note version")
        relative = snapshot["path"]
        if is_excluded is not None and is_excluded(relative, False):
            raise NoteConflictError("The workspace note list changed")
        path = note_path(root, relative)
        key = os.path.normcase(str(path))
        if key in seen:
            raise ValueError("A note cannot appear twice in the scan")
        seen.add(key)
        try:
            current = path.read_bytes()
        except FileNotFoundError as error:
            raise NoteConflictError(
                f"Note was deleted or moved: {snapshot['path']}"
            ) from error
        if hashlib.sha256(current).hexdigest() != snapshot["version"]:
            raise NoteConflictError(f"Note changed on disk: {snapshot['path']}")
    current_paths = {
        os.path.normcase(str(note_path(root, path)))
        for path in list_markdown_notes(root, is_excluded=is_excluded)
    }
    if seen != current_paths:
        raise NoteConflictError("The workspace note list changed")
    return {snapshot["path"]: snapshot["version"] for snapshot in snapshots}


def markdown_name(name: str) -> str:
    """Add the Markdown extension when the supplied name does not have it."""
    if (
        not isinstance(name, str)
        or not name.strip()
        or name.endswith((" ", "."))
    ):
        raise ValueError("A note name is required")
    return name if name.lower().endswith(".md") else f"{name}.md"


def resolve_note_link(root: Path, note: str, href: str) -> tuple[str, str]:
    """Resolve a relative link inside the workspace against its note."""
    if not isinstance(href, str) or not href:
        raise ValueError("Link must be a non-empty string")
    parts = urlsplit(href)
    if parts.scheme or parts.netloc or parts.query:
        raise ValueError("Expected a relative local link")
    decoded = unquote(parts.path)
    if "\\" in decoded or "\x00" in decoded or Path(decoded).anchor:
        raise ValueError("Invalid local link")
    source = note_path(root, note)
    target = (source.parent / decoded).resolve() if decoded else source
    try:
        relative = target.relative_to(root.resolve())
    except ValueError as error:
        raise ValueError("Link must stay inside the workspace") from error
    return relative.as_posix(), unquote(parts.fragment)


def _is_link_or_junction_path(path: Path) -> bool:
    try:
        mode = path.lstat().st_mode
    except FileNotFoundError:
        return False
    is_junction = getattr(path, "is_junction", lambda: False)()
    return stat.S_ISLNK(mode) or bool(is_junction)


def _safe_cleanup_temp(
    temporary: str | None,
    temp_identity: tuple[int, int] | None,
    *,
    make_writable: bool = False,
) -> None:
    if temporary is None:
        return
    temp_path = Path(temporary)
    try:
        info = os.lstat(temporary)
    except OSError:
        return
    is_junction = getattr(temp_path, "is_junction", lambda: False)()
    if stat.S_ISLNK(info.st_mode) or bool(is_junction):
        return
    if temp_identity is not None and (info.st_dev, info.st_ino) != temp_identity:
        return
    if make_writable:
        try:
            os.chmod(temporary, stat.S_IWRITE | stat.S_IREAD)
        except OSError:
            pass
    try:
        os.unlink(temporary)
    except OSError:
        pass


def workspace_file_path(root: Path, relative: str) -> Path:
    """Resolve a workspace-relative file path inside the active workspace."""
    if not isinstance(relative, str) or not relative:
        raise ValueError("File path must be a non-empty string")
    if "\x00" in relative or ":" in relative:
        raise ValueError("Invalid workspace file path")
    path = Path(relative)
    if path.anchor or not path.parts or ".." in path.parts:
        raise ValueError("File must be a workspace-relative path")
    if any(ntpath.isreserved(part) for part in path.parts):
        raise ValueError("Reserved file name is not allowed")
    resolved_root = root.resolve()
    cursor = resolved_root
    for part in path.parts:
        cursor = cursor / part
        if _is_link_or_junction_path(cursor):
            raise ValueError("File path cannot follow a link or junction")
    resolved = (resolved_root / path).resolve()
    if resolved == resolved_root:
        raise ValueError("File path cannot refer to the workspace root")
    try:
        resolved.relative_to(resolved_root)
    except ValueError as error:
        raise ValueError("File must stay inside the workspace") from error
    return resolved


def create_workspace_file_copy(
    root: Path,
    target_relative: str,
    data: bytes,
    *,
    source_relative: str,
) -> WorkspaceFileCopy:
    """Create an exact-byte copy without replacing any existing workspace entry."""
    if not isinstance(target_relative, str) or not target_relative:
        raise ValueError("Copy target must be a non-empty workspace-relative path")
    if not isinstance(data, bytes):
        raise TypeError("Copy data must be bytes")
    if "\\" in target_relative or Path(target_relative).as_posix() != target_relative:
        raise ValueError("Copy target must be a canonical workspace-relative path")
    source = workspace_file_path(root, source_relative)
    target = workspace_file_path(root, target_relative)
    if source == target:
        raise ValueError("Choose a different path for the restored copy")
    if source.suffix.casefold() != target.suffix.casefold():
        raise ValueError(f"The copy must keep the {source.suffix or 'file'} extension")
    if not target.parent.is_dir():
        raise FileNotFoundError(f"Copy destination folder does not exist: {target.parent}")
    if target.exists():
        raise FileExistsError(f"A file or folder already exists at {target_relative}")

    temporary: str | None = None
    temp_identity: tuple[int, int] | None = None
    try:
        for _attempt in range(10):
            candidate = target.parent / f".pynepad-history-copy-{secrets.token_hex(8)}.tmp"
            flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_BINARY", 0)
            try:
                descriptor = os.open(candidate, flags, 0o666)
                temporary = str(candidate)
                break
            except FileExistsError:
                continue
        else:
            raise FileExistsError("Could not allocate a temporary copy file")

        with os.fdopen(descriptor, "wb") as staged:
            staged_stat = os.fstat(staged.fileno())
            temp_identity = (staged_stat.st_dev, staged_stat.st_ino)
            staged.write(data)
            staged.flush()
            os.fsync(staged.fileno())

        try:
            # A hard link is an atomic create-if-absent operation on the same
            # filesystem. Unlike os.replace, it never replaces an existing path.
            os.link(temporary, target)
        except FileExistsError as error:
            raise FileExistsError(
                f"A file or folder already exists at {target_relative}"
            ) from error
        except OSError as link_error:
            if os.name == "nt":
                # Windows MoveFile/rename fails when the destination exists,
                # giving us an atomic no-replace fallback where hard links are
                # denied by a filesystem or application-container policy.
                try:
                    os.rename(temporary, target)
                except FileExistsError as error:
                    raise FileExistsError(
                        f"A file or folder already exists at {target_relative}"
                    ) from error
                except OSError as error:
                    raise OSError(
                        f"Could not safely create a no-overwrite copy at {target_relative}: {error.strerror or error}"
                    ) from error
                else:
                    temporary = None
            elif link_error.errno in (
                errno.EXDEV,
                errno.EPERM,
                errno.EOPNOTSUPP,
                errno.ENOTSUP,
            ):
                raise OSError(
                    f"This file system cannot safely create a no-overwrite copy at {target_relative}"
                ) from link_error
            else:
                raise

        if temporary is not None:
            try:
                os.unlink(temporary)
            except OSError:
                # The destination is already committed; cleanup is retried below.
                pass
            else:
                temporary = None
        return {
            "path": target_relative,
            "version": hashlib.sha256(data).hexdigest(),
            "size_bytes": len(data),
        }
    finally:
        _safe_cleanup_temp(temporary, temp_identity, make_writable=False)


def note_path(root: Path, relative: str) -> Path:
    """Resolve a Markdown file inside the active workspace."""
    resolved = workspace_file_path(root, relative)
    if not Path(relative).name.lower().endswith(".md"):
        raise ValueError("Note must be a workspace-relative Markdown file")
    return resolved


def _decode_utf8_with_bom(data: bytes) -> tuple[str, bool]:
    has_bom = data.startswith(UTF8_BOM)
    body = data[len(UTF8_BOM):] if has_bom else data
    return body.decode("utf-8"), has_bom


def _encode_utf8_with_bom(content: str, has_bom: bool) -> bytes:
    return (UTF8_BOM if has_bom else b"") + content.encode("utf-8")


def _file_version_and_mode(path: Path, label: str = "File") -> tuple[str, int]:
    """Hash an existing regular file in bounded memory and return its digest and mode."""
    try:
        info = path.stat()
    except FileNotFoundError as error:
        raise NoteConflictError(f"{label} was deleted or moved") from error
    if stat.S_ISDIR(info.st_mode):
        raise IsADirectoryError(f"Expected a file, got a directory: {path.name}")
    if not stat.S_ISREG(info.st_mode):
        raise ValueError(f"Expected a regular file: {path.name}")
    try:
        with open_shared_binary(path) as existing:
            fd_info = os.fstat(existing.fileno())
            if not stat.S_ISREG(fd_info.st_mode):
                raise ValueError(f"Expected a regular file: {path.name}")
            digest = hashlib.file_digest(existing, "sha256").hexdigest()
            return digest, stat.S_IMODE(fd_info.st_mode)
    except FileNotFoundError as error:
        raise NoteConflictError(f"{label} was deleted or moved") from error


def _save_workspace_bytes(
    path: Path,
    data: bytes,
    expected_version: str,
    label: str = "File",
    *,
    history: LocalHistoryStore | None = None,
    workspace_root: Path | None = None,
    relative_path: str | None = None,
    history_reason: HistoryReason = "save",
    skip_history: bool = False,
    phase_callback: Callable[[SavePhase], None] | None = None,
) -> str:
    """Replace an unchanged workspace file atomically using a nearby temporary file."""
    temporary: str | None = None
    temp_identity: tuple[int, int] | None = None
    try:
        # On Windows, replacing a file with FILE_ATTRIBUTE_READONLY fails with
        # WinError 5. Detect that early after checking for external conflicts so
        # we avoid pointless temp files, history snapshots, and retry delays.
        if os.name == "nt":
            try:
                target_info = path.stat()
            except FileNotFoundError as error:
                raise NoteConflictError(f"{label} was deleted or moved") from error
            if stat.S_ISREG(target_info.st_mode) and not (target_info.st_mode & stat.S_IWRITE):
                current_version, _ = _file_version_and_mode(path, label)
                if current_version != expected_version:
                    raise NoteConflictError(f"{label} changed on disk")
                raise NoteReadOnlyError(f"{label} is read-only and could not be saved")

        # A failed temporary write cannot truncate the existing file.
        if phase_callback is not None:
            phase_callback("write_staging")
        try:
            with tempfile.NamedTemporaryFile(
                dir=path.parent, prefix=".pynepad-", delete=False
            ) as file:
                temporary = file.name
                temp_stat = os.fstat(file.fileno())
                temp_identity = (temp_stat.st_dev, temp_stat.st_ino)
                file.write(data)
                file.flush()
                os.fsync(file.fileno())
        except FileNotFoundError as error:
            raise NoteConflictError(f"{label} was deleted or moved") from error

        if history is not None and not skip_history:
            if phase_callback is not None:
                phase_callback("local_history")
            if workspace_root is None or relative_path is None:
                raise ValueError("Local history needs a workspace and relative path")
            if hashlib.sha256(data).hexdigest() != expected_version:
                try:
                    history.record_current_file(
                        workspace_root,
                        relative_path,
                        path,
                        expected_version,
                        reason=history_reason,
                        defer_prune=True,
                    )
                except HistoryVersionConflict as error:
                    raise NoteConflictError(f"{label} changed on disk") from error

        # Keep this final check after the history write. External changes are still
        # caught here, while a small race remains between this check and os.replace.
        if phase_callback is not None:
            phase_callback("version_check")
        current_version, mode = _file_version_and_mode(path, label)
        if current_version != expected_version:
            raise NoteConflictError(f"{label} changed on disk")
        os.chmod(temporary, mode)
        # Another process can still write between the version check and replacement.
        # On Windows, a short-lived index read can also deny replacement because
        # ordinary Python read handles do not always share delete access.
        if phase_callback is not None:
            phase_callback("atomic_replace")
        retry_delays = (0.01, 0.02, 0.04, 0.08, 0.15)
        for attempt in range(len(retry_delays) + 1):
            try:
                os.replace(temporary, path)
                break
            except PermissionError as error:
                if os.name == "nt" and getattr(error, "winerror", None) == 5:
                    try:
                        target_info = path.stat()
                    except OSError:
                        target_info = None
                    if (
                        target_info is not None
                        and stat.S_ISREG(target_info.st_mode)
                        and not (target_info.st_mode & stat.S_IWRITE)
                    ):
                        raise NoteReadOnlyError(
                            f"{label} is read-only and could not be saved"
                        ) from error
                if (
                    os.name != "nt"
                    or getattr(error, "winerror", None) not in (5, 32)
                    or attempt == len(retry_delays)
                ):
                    raise
                time.sleep(retry_delays[attempt])
                try:
                    current_version, _current_mode = _file_version_and_mode(path, label)
                except PermissionError as check_error:
                    if (
                        os.name != "nt"
                        or getattr(check_error, "winerror", None) not in (5, 32)
                        or attempt == len(retry_delays)
                    ):
                        raise
                    continue
                if current_version != expected_version:
                    raise NoteConflictError(f"{label} changed on disk") from error
        temporary = None
        if (
            history is not None
            and not skip_history
            and workspace_root is not None
            and relative_path is not None
        ):
            # Preserve all prior versions until the workspace write commits.
            # Once committed, enforce retention best-effort.
            if phase_callback is not None:
                phase_callback("history_prune")
            try:
                history.prune_path(workspace_root, relative_path)
            except OSError:
                pass
    finally:
        # Make read-only temporary files writable before unlinking on Windows,
        # but only if the path still refers to the file we created.
        _safe_cleanup_temp(temporary, temp_identity, make_writable=True)
    return hashlib.sha256(data).hexdigest()


def read_note(root: Path, relative: str) -> NoteSnapshot:
    """Read UTF-8 bytes and identify the exact disk version by its hash."""
    with open_shared_binary(note_path(root, relative)) as stream:
        data = stream.read()
    content, has_bom = _decode_utf8_with_bom(data)
    return {
        "path": relative,
        "content": content,
        "version": hashlib.sha256(data).hexdigest(),
        "has_bom": has_bom,
    }


def save_note(
    root: Path,
    relative: str,
    content: str,
    expected_version: str,
    has_bom: bool = False,
    *,
    history: LocalHistoryStore | None = None,
    history_reason: HistoryReason = "save",
    skip_history: bool = False,
    phase_callback: Callable[[SavePhase], None] | None = None,
) -> NoteSnapshot:
    """Replace an unchanged note with UTF-8 content (with BOM when has_bom is True)."""
    if phase_callback is not None:
        phase_callback("validation")
    if (
        not isinstance(content, str)
        or not isinstance(expected_version, str)
        or not isinstance(has_bom, bool)
        or type(skip_history) is not bool
    ):
        raise TypeError("Content, expected version, BOM flag, and skip_history must have valid types")
    path = note_path(root, relative)
    data = _encode_utf8_with_bom(content, has_bom)
    version = _save_workspace_bytes(
        path,
        data,
        expected_version,
        label="Note",
        history=history,
        workspace_root=root,
        relative_path=relative,
        history_reason=history_reason,
        skip_history=skip_history,
        phase_callback=phase_callback,
    )
    return {
        "path": relative,
        "content": content,
        "version": version,
        "has_bom": has_bom,
    }


def read_text_file(
    root: Path, relative: str, max_bytes: int = TEXT_FILE_MAX_BYTES
) -> TextFileReadResult:
    """Read a bounded UTF-8 text file or report why it cannot be edited."""
    if type(max_bytes) is not int:
        raise TypeError("max_bytes must be an integer")
    if max_bytes <= 0:
        raise ValueError("max_bytes must be a positive integer")
    path = workspace_file_path(root, relative)
    pre_info = path.stat()
    if stat.S_ISDIR(pre_info.st_mode):
        raise IsADirectoryError(f"Expected a file, got a directory: {relative}")
    if not stat.S_ISREG(pre_info.st_mode):
        raise ValueError(f"Expected a regular file: {relative}")
    if pre_info.st_size > max_bytes:
        return {
            "ok": False,
            "path": relative,
            "reason": "too_large",
            "size_bytes": pre_info.st_size,
            "max_bytes": max_bytes,
        }
    with path.open("rb") as file:
        info = os.fstat(file.fileno())
        if not stat.S_ISREG(info.st_mode):
            raise ValueError(f"Expected a regular file: {relative}")
        if info.st_size > max_bytes:
            return {
                "ok": False,
                "path": relative,
                "reason": "too_large",
                "size_bytes": info.st_size,
                "max_bytes": max_bytes,
            }
        data = file.read(max_bytes + 1)
    if len(data) > max_bytes:
        return {
            "ok": False,
            "path": relative,
            "reason": "too_large",
            "size_bytes": len(data),
            "max_bytes": max_bytes,
        }
    if data.startswith(UTF16_UTF32_BOMS):
        return {
            "ok": False,
            "path": relative,
            "reason": "unsupported_encoding",
            "size_bytes": len(data),
            "max_bytes": max_bytes,
        }
    if b"\x00" in data:
        return {
            "ok": False,
            "path": relative,
            "reason": "binary",
            "size_bytes": len(data),
            "max_bytes": max_bytes,
        }
    try:
        content, has_bom = _decode_utf8_with_bom(data)
    except UnicodeDecodeError:
        return {
            "ok": False,
            "path": relative,
            "reason": "unsupported_encoding",
            "size_bytes": len(data),
            "max_bytes": max_bytes,
        }
    return {
        "ok": True,
        "path": relative,
        "content": content,
        "version": hashlib.sha256(data).hexdigest(),
        "has_bom": has_bom,
        "size_bytes": len(data),
    }


def save_text_file(
    root: Path,
    relative: str,
    content: str,
    expected_version: str,
    has_bom: bool = False,
    *,
    history: LocalHistoryStore | None = None,
    history_reason: HistoryReason = "save",
    skip_history: bool = False,
    phase_callback: Callable[[SavePhase], None] | None = None,
) -> TextFileSnapshot:
    """Replace an unchanged workspace text file atomically (writing BOM if has_bom)."""
    if phase_callback is not None:
        phase_callback("validation")
    if (
        not isinstance(content, str)
        or not isinstance(expected_version, str)
        or not isinstance(has_bom, bool)
        or type(skip_history) is not bool
    ):
        raise TypeError("Content, expected version, BOM flag, and skip_history must have valid types")
    path = workspace_file_path(root, relative)
    data = _encode_utf8_with_bom(content, has_bom)
    if len(data) > TEXT_FILE_MAX_BYTES:
        raise ValueError(f"Text file exceeds the {TEXT_FILE_MAX_BYTES}-byte limit")
    if b"\x00" in data:
        raise ValueError("Text files cannot contain NUL bytes")
    version = _save_workspace_bytes(
        path,
        data,
        expected_version,
        history=history,
        workspace_root=root,
        relative_path=relative,
        history_reason=history_reason,
        skip_history=skip_history,
        phase_callback=phase_callback,
    )
    return {
        "path": relative,
        "content": content,
        "version": version,
        "has_bom": has_bom,
    }


def restore_note_bytes(
    root: Path,
    relative: str,
    data: bytes,
    expected_version: str,
    *,
    history: LocalHistoryStore,
) -> NoteSnapshot:
    """Restore exact saved note bytes while preserving the current disk version."""
    if not isinstance(data, bytes) or not isinstance(expected_version, str):
        raise TypeError("History bytes and expected version must have valid types")
    content, has_bom = _decode_utf8_with_bom(data)
    path = note_path(root, relative)
    version = _save_workspace_bytes(
        path,
        data,
        expected_version,
        label="Note",
        history=history,
        workspace_root=root,
        relative_path=relative,
        history_reason="restore",
    )
    return {
        "path": relative,
        "content": content,
        "version": version,
        "has_bom": has_bom,
    }


def restore_text_file_bytes(
    root: Path,
    relative: str,
    data: bytes,
    expected_version: str,
    *,
    history: LocalHistoryStore,
) -> TextFileSnapshot:
    """Restore exact saved UTF-8 text bytes after checking the current version."""
    if not isinstance(data, bytes) or not isinstance(expected_version, str):
        raise TypeError("History bytes and expected version must have valid types")
    if len(data) > TEXT_FILE_MAX_BYTES:
        raise ValueError(f"Text file exceeds the {TEXT_FILE_MAX_BYTES}-byte limit")
    if data.startswith(UTF16_UTF32_BOMS) or b"\x00" in data:
        raise ValueError("History version is not editable UTF-8 text")
    content, has_bom = _decode_utf8_with_bom(data)
    path = workspace_file_path(root, relative)
    version = _save_workspace_bytes(
        path,
        data,
        expected_version,
        history=history,
        workspace_root=root,
        relative_path=relative,
        history_reason="restore",
    )
    return {
        "path": relative,
        "content": content,
        "version": version,
        "has_bom": has_bom,
    }
