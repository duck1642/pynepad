"""Store bounded, exact pre-save file snapshots outside workspace folders."""

from __future__ import annotations

import ctypes
import errno
import hashlib
import ntpath
import os
import posixpath
import re
import secrets
import stat
import sys
import tempfile
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Literal, TypedDict, cast

from backend.services.workspace_ignore import open_shared_binary

_REASON_CODES: dict[str, str] = {
    "save": "s",
    "replace": "r",
    "link-rewrite": "l",
    "restore": "t",
}
_CODE_TO_REASON: dict[str, HistoryReason] = {
    "s": "save",
    "r": "replace",
    "l": "link-rewrite",
    "t": "restore",
}
_WINDOWS_RETRY_DELAYS = (0.01, 0.02, 0.04, 0.08, 0.15, 0.25)
_MAX_PUBLISH_ATTEMPTS = 5
_HEADER_MAGIC = b"PYNH1\n"
_HEADER_MAX_BYTES = 256
_HEADER_PATTERN = re.compile(
    rb"^PYNH1\ncreated_ns:(\d+)\nsha256:([0-9a-f]{64})\n\n"
)
_V2_SNAPSHOT_NAME = re.compile(
    r"^(\d{8})-(\d{6})-([srlt])-([0-9a-f]{8})\.snp$"
)
_LEGACY_SNAPSHOT_NAME = re.compile(
    r"^(\d{20})-(?:(save|replace|link-rewrite|restore|[srlt])-)?"
    r"([0-9a-f]{64})-([0-9a-f]{8})\.(?:snapshot|snp)$"
)
_BUCKET_NAME = re.compile(r"^(?:[0-9a-f]{32}|[0-9a-f]{64})$")
_CHUNK_SIZE = 1024 * 1024
HistoryReason = Literal["save", "replace", "link-rewrite", "restore"]
HistoryErrorCategory = Literal[
    "path_too_long",
    "disk_full",
    "permission_denied",
    "file_locked",
    "collision_exhausted",
    "outside_workspace",
    "symlink_rejected",
    "damaged_snapshot",
    "unknown",
]


def _classify_os_error(error: OSError) -> tuple[HistoryErrorCategory, str]:
    winerror = getattr(error, "winerror", None)
    errnum = getattr(error, "errno", None)
    if winerror in (206, 123) or errnum == errno.ENAMETOOLONG:
        code = f"winerror={winerror}" if winerror is not None else f"errno={errnum}"
        return "path_too_long", code
    if winerror in (112, 39) or errnum == errno.ENOSPC:
        code = f"winerror={winerror}" if winerror is not None else f"errno={errnum}"
        return "disk_full", code
    if winerror in (32, 33) or errnum in (
        errno.EBUSY,
        getattr(errno, "ETXTBSY", errno.EBUSY),
    ):
        code = f"winerror={winerror}" if winerror is not None else f"errno={errnum}"
        return "file_locked", code
    if winerror == 5 or errnum in (errno.EACCES, errno.EPERM):
        code = f"winerror={winerror}" if winerror is not None else f"errno={errnum}"
        return "permission_denied", code
    if winerror is not None:
        return "unknown", f"winerror={winerror}"
    if errnum is not None:
        return "unknown", f"errno={errnum}"
    return "unknown", type(error).__name__


class LocalHistoryStorageError(OSError):
    """Structured error raised when Local History storage cannot complete an operation."""

    def __init__(
        self,
        message: str,
        *,
        category: HistoryErrorCategory,
        operation: str,
        error_code: str,
        path: str,
        errno_value: int | None = None,
        winerror_value: int | None = None,
    ) -> None:
        super().__init__(errno_value, message, path, winerror_value)
        self.message = message
        self.category = category
        self.operation = operation
        self.error_code = error_code
        self.path = path

    def __str__(self) -> str:
        return self.message

    def to_payload(self) -> dict[str, str]:
        return {
            "category": self.category,
            "operation": self.operation,
            "error_code": self.error_code,
            "path": self.path,
            "message": self.message,
        }


def _raise_storage_error(
    relative_path: str,
    operation: str,
    error: OSError,
    *,
    target_path: Path | None = None,
    fallback_category: HistoryErrorCategory | None = None,
) -> LocalHistoryStorageError:
    category, code = _classify_os_error(error)
    if category == "unknown" and fallback_category is not None:
        category = fallback_category
    display_path = str(target_path) if target_path is not None else str(error.filename or relative_path)
    summary_by_category: dict[HistoryErrorCategory, str] = {
        "path_too_long": "the history path is too long",
        "disk_full": "the disk is full",
        "permission_denied": "access to history storage was denied",
        "file_locked": "a history file is locked by another process",
        "collision_exhausted": "could not generate a unique snapshot filename",
        "outside_workspace": "history storage must stay outside the workspace",
        "symlink_rejected": "history storage cannot follow a link or junction",
        "damaged_snapshot": "a history snapshot is damaged",
        "unknown": str(error) or "unexpected storage error",
    }
    detail = summary_by_category[category]
    message = f"Could not save local history for {relative_path}: {detail} ({error})"
    return LocalHistoryStorageError(
        message,
        category=category,
        operation=operation,
        error_code=code,
        path=display_path,
        errno_value=getattr(error, "errno", None),
        winerror_value=getattr(error, "winerror", None),
    )


def _format_v2_header(created_ns: int, version: str) -> bytes:
    return f"PYNH1\ncreated_ns:{created_ns}\nsha256:{version}\n\n".encode("ascii")


def _parse_v2_header(prefix: bytes) -> tuple[int, str, int] | None:
    """Return (created_ns, sha256_hex, payload_offset) or None if invalid."""
    if not prefix.startswith(_HEADER_MAGIC):
        return None
    match = _HEADER_PATTERN.match(prefix)
    if match is None:
        return None
    return int(match.group(1)), match.group(2).decode("ascii"), match.end()


def _fallback_created_ns_from_v2_name(date_part: str, time_part: str) -> int:
    try:
        dt = datetime.strptime(f"{date_part}{time_part}", "%Y%m%d%H%M%S").replace(
            tzinfo=UTC
        )
        return int(dt.timestamp()) * 1_000_000_000
    except ValueError:
        return 0


def _is_snapshot_filename(name: str) -> bool:
    return (
        _V2_SNAPSHOT_NAME.fullmatch(name) is not None
        or _LEGACY_SNAPSHOT_NAME.fullmatch(name) is not None
    )


def _short_hash(value: str) -> str:
    """Return a 128-bit (32-hex) SHA-256 prefix to keep Windows paths under MAX_PATH."""
    return hashlib.sha256(os.fsencode(value)).hexdigest()[:32]


def _publish_file_without_replacement(source: str | Path, destination: str | Path) -> None:
    """Publish a staged snapshot atomically without overwriting an existing file."""
    if os.name == "nt":
        for attempt in range(len(_WINDOWS_RETRY_DELAYS) + 1):
            try:
                # os.rename on Windows uses MoveFile semantics and refuses to overwrite.
                os.rename(source, destination)
                return
            except FileExistsError:
                raise
            except PermissionError as error:
                if (
                    getattr(error, "winerror", None) not in (5, 32)
                    or attempt == len(_WINDOWS_RETRY_DELAYS)
                ):
                    raise
                # Windows can report WinError 5/32 transiently even if the target exists.
                if Path(destination).exists() or Path(destination).is_symlink():
                    raise FileExistsError(
                        errno.EEXIST, "Snapshot destination already exists", str(destination)
                    ) from error
                time.sleep(_WINDOWS_RETRY_DELAYS[attempt])
    else:
        os.link(source, destination)
        try:
            os.unlink(source)
        except OSError:
            pass


class HistoryVersionConflict(Exception):
    """The bytes read for a snapshot did not match the version being saved."""


class HistorySnapshot(TypedDict):
    id: str
    created_ns: int
    version: str
    reason: HistoryReason
    data: bytes


class HistoryEntry(TypedDict):
    id: str
    created_ns: int
    version: str
    reason: HistoryReason
    size_bytes: int


class HistoryUsage(TypedDict):
    snapshot_count: int
    size_bytes: int


class HistoryPathMove(TypedDict):
    source_path: str
    destination_path: str
    source_bucket: Path
    destination_bucket: Path


class HistoryMoveFailure(TypedDict):
    source_path: str
    destination_path: str
    error: str


def _workspace_identity(workspace_root: Path) -> str:
    return os.path.normcase(os.path.abspath(str(workspace_root)))


def _path_identity(relative_path: str, *, windows: bool | None = None) -> str:
    is_windows = os.name == "nt" if windows is None else windows
    if is_windows:
        return ntpath.normcase(posixpath.normpath(relative_path.replace("\\", "/")))
    return posixpath.normpath(relative_path)


class LocalHistoryStore:
    """Keep a small rolling list of exact prior byte versions per workspace path."""

    def __init__(self, data_directory: Path, *, keep: int = 20) -> None:
        if type(keep) is not int or not 1 <= keep <= 100:
            raise ValueError("Local history retention must be between 1 and 100")
        self.data_directory = Path(data_directory)
        self.keep = keep

    def _entry_directory(self, workspace_root: Path, relative_path: str) -> Path:
        root = Path(workspace_root).resolve(strict=True)
        directory = self.data_directory.resolve(strict=False)
        if directory == root or directory.is_relative_to(root):
            raise LocalHistoryStorageError(
                "Local history storage must stay outside the workspace",
                category="outside_workspace",
                operation="resolve_directory",
                error_code="OUTSIDE_WORKSPACE",
                path=str(directory),
            )
        workspace_key = _short_hash(_workspace_identity(root))
        path_key = _short_hash(_path_identity(relative_path))
        bucket = directory / workspace_key / path_key
        for part in (directory, bucket.parent, bucket):
            try:
                mode = part.lstat().st_mode
            except FileNotFoundError:
                continue
            is_junction = getattr(part, "is_junction", lambda: False)()
            if stat.S_ISLNK(mode) or is_junction:
                raise LocalHistoryStorageError(
                    "Local history storage cannot follow a link or junction",
                    category="symlink_rejected",
                    operation="resolve_directory",
                    error_code="SYMLINK_REJECTED",
                    path=str(part),
                )
        resolved_bucket = bucket.resolve(strict=False)
        if not resolved_bucket.is_relative_to(directory):
            raise LocalHistoryStorageError(
                "Local history entry resolves outside its data directory",
                category="outside_workspace",
                operation="resolve_directory",
                error_code="OUTSIDE_WORKSPACE",
                path=str(resolved_bucket),
            )
        return resolved_bucket

    def plan_path_moves(
        self,
        workspace_root: Path,
        paths: list[tuple[str, str]],
    ) -> list[HistoryPathMove]:
        """Preflight bucket moves without changing any stored history."""
        root = Path(workspace_root).resolve(strict=True)
        data_directory = self.data_directory.resolve(strict=False)
        if data_directory == root or data_directory.is_relative_to(root):
            raise OSError("Local history storage must stay outside the workspace")
        workspace_key = _short_hash(_workspace_identity(root))
        workspace_directory = data_directory / workspace_key

        def bucket(relative_path: str) -> Path:
            if (
                not isinstance(relative_path, str)
                or not relative_path
                or relative_path.startswith(("/", "\\"))
                or "\\" in relative_path
                or any(part in ("", ".", "..") for part in relative_path.split("/"))
                or ntpath.splitdrive(relative_path)[0]
            ):
                raise ValueError("Local history move paths must be workspace-relative")
            path_key = _short_hash(_path_identity(relative_path))
            candidate = workspace_directory / path_key
            for item in (workspace_directory, candidate):
                try:
                    mode = item.lstat().st_mode
                except FileNotFoundError:
                    continue
                is_junction = getattr(item, "is_junction", lambda: False)()
                if stat.S_ISLNK(mode) or is_junction:
                    raise OSError("Local history move encountered a link or junction")
            resolved = candidate.resolve(strict=False)
            if not resolved.is_relative_to(data_directory):
                raise OSError("Local history move resolves outside its data directory")
            return candidate

        plan: list[HistoryPathMove] = []
        seen_sources: dict[Path, Path] = {}
        seen_destinations: dict[Path, Path] = {}
        for source_path, destination_path in paths:
            source_bucket = bucket(source_path)
            destination_bucket = bucket(destination_path)
            if source_bucket == destination_bucket:
                continue
            try:
                source_mode = source_bucket.lstat().st_mode
            except FileNotFoundError:
                if destination_bucket.exists() or destination_bucket.is_symlink():
                    raise FileExistsError(
                        f"Stale Local History already exists for {destination_path}"
                    )
                continue
            if not stat.S_ISDIR(source_mode):
                raise OSError("Local history path is not a regular bucket directory")

            previous_destination = seen_sources.get(source_bucket)
            if previous_destination is not None and previous_destination != destination_bucket:
                raise ValueError("Two moved files share one Local History identity")
            previous_source = seen_destinations.get(destination_bucket)
            if previous_source is not None and previous_source != source_bucket:
                raise FileExistsError("Two moved files target one Local History identity")
            seen_sources[source_bucket] = destination_bucket
            seen_destinations[destination_bucket] = source_bucket
            plan.append(
                {
                    "source_path": source_path,
                    "destination_path": destination_path,
                    "source_bucket": source_bucket,
                    "destination_bucket": destination_bucket,
                }
            )

        source_buckets = set(seen_sources)
        for move in plan:
            destination_bucket = move["destination_bucket"]
            if destination_bucket in source_buckets:
                raise FileExistsError(
                    "A Local History destination is another moved file's source"
                )
            if destination_bucket.exists() or destination_bucket.is_symlink():
                raise FileExistsError(
                    f"Local History already exists for {move['destination_path']}"
                )
        return plan

    @staticmethod
    def _rename_directory_without_replacement(source: Path, destination: Path) -> None:
        """Atomically rename a bucket only when the destination does not exist."""
        if os.name == "nt":
            # os.rename is no-replace on Windows, unlike os.replace.
            os.rename(source, destination)
            return

        source_bytes = os.fsencode(source)
        destination_bytes = os.fsencode(destination)
        libc = ctypes.CDLL(None, use_errno=True)
        if sys.platform == "darwin":
            rename_exclusive = getattr(libc, "renamex_np", None)
            if rename_exclusive is None:
                raise OSError("Exclusive directory rename is unavailable on macOS")
            rename_exclusive.argtypes = [
                ctypes.c_char_p,
                ctypes.c_char_p,
                ctypes.c_uint,
            ]
            rename_exclusive.restype = ctypes.c_int
            result = rename_exclusive(source_bytes, destination_bytes, 0x00000004)
        elif sys.platform.startswith("linux"):
            rename_exclusive = getattr(libc, "renameat2", None)
            if rename_exclusive is None:
                raise OSError("Exclusive directory rename is unavailable on Linux")
            rename_exclusive.argtypes = [
                ctypes.c_int,
                ctypes.c_char_p,
                ctypes.c_int,
                ctypes.c_char_p,
                ctypes.c_uint,
            ]
            rename_exclusive.restype = ctypes.c_int
            result = rename_exclusive(-100, source_bytes, -100, destination_bytes, 1)
        else:
            raise OSError("Safe Local History moves are unavailable on this platform")
        if result != 0:
            error_number = ctypes.get_errno()
            raise OSError(error_number, os.strerror(error_number), str(destination))

    def apply_path_moves(
        self, plan: list[HistoryPathMove]
    ) -> list[HistoryMoveFailure]:
        """Move preflighted buckets and report any buckets left at their old key."""
        if os.name != "nt" and not (
            sys.platform == "darwin" or sys.platform.startswith("linux")
        ):
            return [
                {
                    "source_path": move["source_path"],
                    "destination_path": move["destination_path"],
                    "error": "Safe no-replace history moves are unavailable on this platform",
                }
                for move in plan
            ]
        failures: list[HistoryMoveFailure] = []
        for move in plan:
            source = move["source_bucket"]
            destination = move["destination_bucket"]
            try:
                source_is_junction = getattr(source, "is_junction", lambda: False)()
                destination_is_junction = getattr(
                    destination, "is_junction", lambda: False
                )()
                if not source.is_dir() or source.is_symlink() or source_is_junction:
                    raise FileNotFoundError("Local History source bucket disappeared")
                if (
                    destination.exists()
                    or destination.is_symlink()
                    or destination_is_junction
                ):
                    raise FileExistsError(
                        "Local History destination appeared after preflight"
                    )
                self._rename_directory_without_replacement(source, destination)
            except OSError as error:
                failures.append(
                    {
                        "source_path": move["source_path"],
                        "destination_path": move["destination_path"],
                        "error": str(error),
                    }
                )
        return failures

    @staticmethod
    def _read_v2_header(path: Path) -> tuple[int, str, int] | None:
        with open_shared_binary(path) as stream:
            prefix = stream.read(_HEADER_MAX_BYTES)
        return _parse_v2_header(prefix)

    @classmethod
    def _entries(cls, directory: Path) -> list[tuple[Path, int, str, str, bool]]:
        """Return (path, created_ns, version, reason, is_v2) sorted oldest first."""
        entries: list[tuple[Path, int, str, str, bool]] = []
        try:
            candidates = directory.iterdir()
        except FileNotFoundError:
            return entries
        for candidate in candidates:
            v2_match = _V2_SNAPSHOT_NAME.fullmatch(candidate.name)
            legacy_match = None if v2_match is not None else _LEGACY_SNAPSHOT_NAME.fullmatch(candidate.name)
            if v2_match is None and legacy_match is None:
                continue
            try:
                mode = candidate.lstat().st_mode
            except OSError:
                continue
            if not stat.S_ISREG(mode):
                continue
            if v2_match is not None:
                reason = _CODE_TO_REASON[v2_match.group(3)]
                try:
                    parsed = cls._read_v2_header(candidate)
                except OSError:
                    parsed = None
                if parsed is not None:
                    created_ns, version, _offset = parsed
                else:
                    created_ns = _fallback_created_ns_from_v2_name(
                        v2_match.group(1), v2_match.group(2)
                    )
                    version = ""
                entries.append((candidate, created_ns, version, reason, True))
            else:
                assert legacy_match is not None
                raw_reason = legacy_match.group(2) or "save"
                reason = _CODE_TO_REASON.get(raw_reason, raw_reason)
                entries.append(
                    (
                        candidate,
                        int(legacy_match.group(1)),
                        legacy_match.group(3),
                        reason,
                        False,
                    )
                )
        entries.sort(key=lambda entry: (entry[1], entry[0].name))
        return entries

    @staticmethod
    def _file_hash(path: Path) -> str:
        digest = hashlib.sha256()
        with open_shared_binary(path) as file:
            for chunk in iter(lambda: file.read(_CHUNK_SIZE), b""):
                digest.update(chunk)
        return digest.hexdigest()

    @staticmethod
    def _v2_payload_hash(path: Path) -> str | None:
        with open_shared_binary(path) as file:
            prefix = file.read(_HEADER_MAX_BYTES)
            parsed = _parse_v2_header(prefix)
            if parsed is None:
                return None
            _created_ns, expected_version, offset = parsed
            digest = hashlib.sha256()
            digest.update(prefix[offset:])
            for chunk in iter(lambda: file.read(_CHUNK_SIZE), b""):
                digest.update(chunk)
            actual = digest.hexdigest()
            return actual if actual == expected_version else None

    @staticmethod
    def _format_v2_snapshot_name(created_ns: int, reason_code: str) -> str:
        dt = datetime.fromtimestamp(created_ns / 1_000_000_000, tz=UTC)
        stamp = dt.strftime("%Y%m%d-%H%M%S")
        return f"{stamp}-{reason_code}-{secrets.token_hex(4)}.snp"

    def record_current_file(
        self,
        workspace_root: Path,
        relative_path: str,
        source_path: Path,
        expected_version: str,
        reason: HistoryReason = "save",
        *,
        defer_prune: bool = False,
    ) -> None:
        """Persist current source bytes only if they match the expected version."""
        if reason not in ("save", "replace", "link-rewrite", "restore"):
            raise ValueError("Unsupported local history reason")
        operation = "resolve_directory"
        directory: Path | None = None
        temporary: str | None = None
        try:
            directory = self._entry_directory(workspace_root, relative_path)
            operation = "create_directory"
            directory.mkdir(parents=True, exist_ok=True)

            operation = "read_source"
            with open_shared_binary(source_path) as source:
                if not stat.S_ISREG(os.fstat(source.fileno()).st_mode):
                    raise ValueError("Local history can only snapshot regular files")
                raw_digest = hashlib.sha256()
                entries = self._entries(directory)
                latest_created_ns = entries[-1][1] if entries else 0
                created_ns = max(time.time_ns(), latest_created_ns + 1)

                operation = "stage_snapshot"
                with tempfile.NamedTemporaryFile(
                    dir=directory,
                    prefix=".pending-",
                    suffix=".tmp",
                    delete=False,
                ) as staged:
                    temporary = staged.name
                    placeholder_header = _format_v2_header(created_ns, "0" * 64)
                    staged.write(placeholder_header)
                    for chunk in iter(lambda: source.read(_CHUNK_SIZE), b""):
                        raw_digest.update(chunk)
                        staged.write(chunk)
                    version = raw_digest.hexdigest()
                    if version != expected_version:
                        raise HistoryVersionConflict(
                            "File changed while local history was captured"
                        )
                    final_header = _format_v2_header(created_ns, version)
                    staged.seek(0)
                    staged.write(final_header)
                    staged.flush()
                    os.fsync(staged.fileno())

            if entries and entries[-1][2] == version:
                try:
                    latest_path, _latest_ns, _latest_ver, _latest_reason, latest_is_v2 = entries[-1]
                    if latest_is_v2:
                        is_duplicate = self._v2_payload_hash(latest_path) == version
                    else:
                        is_duplicate = self._file_hash(latest_path) == version
                except OSError:
                    # A damaged or unreadable latest snapshot must not suppress a
                    # fresh copy of the verified workspace bytes.
                    is_duplicate = False
                if is_duplicate:
                    os.unlink(temporary)
                    temporary = None
                    if not defer_prune:
                        self._prune(entries)
                    return

            reason_code = _REASON_CODES[reason]
            operation = "publish_snapshot"
            last_collision: FileExistsError | None = None
            for _attempt in range(_MAX_PUBLISH_ATTEMPTS):
                snapshot = directory / self._format_v2_snapshot_name(
                    created_ns, reason_code
                )
                try:
                    _publish_file_without_replacement(temporary, snapshot)
                    temporary = None
                    break
                except FileExistsError as collision:
                    last_collision = collision
                    continue
            else:
                raise LocalHistoryStorageError(
                    f"Could not save local history for {relative_path}: could not generate a unique snapshot filename after {_MAX_PUBLISH_ATTEMPTS} attempts",
                    category="collision_exhausted",
                    operation="publish_snapshot",
                    error_code="COLLISION_EXHAUSTED",
                    path=str(directory),
                    errno_value=errno.EEXIST,
                    winerror_value=getattr(last_collision, "winerror", None),
                ) from last_collision

            if not defer_prune:
                self._prune(self._entries(directory))
        except (LocalHistoryStorageError, HistoryVersionConflict, ValueError):
            raise
        except OSError as error:
            raise _raise_storage_error(
                relative_path,
                operation,
                error,
                target_path=directory if directory is not None else self.data_directory,
            ) from error
        finally:
            if temporary is not None:
                try:
                    Path(temporary).unlink(missing_ok=True)
                except OSError:
                    pass

    def _prune(
        self,
        entries: list[tuple[Path, int, str, str, bool]],
    ) -> None:
        retained = {path.name for path, *_rest in entries[-self.keep:]}
        for path, _created_ns, _version, _reason, _is_v2 in entries:
            if path.name not in retained:
                path.unlink()

    def prune_path(self, workspace_root: Path, relative_path: str) -> None:
        """Apply the retention limit after a deferred restore has committed."""
        directory = self._entry_directory(workspace_root, relative_path)
        self._prune(self._entries(directory))

    def workspace_usage(self, workspace_root: Path) -> HistoryUsage:
        """Count this workspace's snapshot files without reading their contents."""
        root = Path(workspace_root).resolve(strict=True)
        data_directory = Path(os.path.abspath(self.data_directory))
        if data_directory == root or data_directory.is_relative_to(root):
            raise OSError("Local History storage must stay outside the workspace")

        # Inspect path components with lstat before opening the storage root. This
        # rejects configured symlinks/junctions instead of silently scanning their
        # targets. A missing component simply means there is no history yet.
        cursor = Path(data_directory.anchor)
        for part in data_directory.parts[1:]:
            cursor /= part
            try:
                info = cursor.lstat()
            except FileNotFoundError:
                return {"snapshot_count": 0, "size_bytes": 0}
            if stat.S_ISLNK(info.st_mode) or getattr(
                cursor, "is_junction", lambda: False
            )():
                raise OSError("Local History usage cannot follow a link or junction")
        if not data_directory.is_dir():
            raise OSError("Local History storage is not a directory")

        workspace_key = _short_hash(_workspace_identity(root))
        workspace_directory = data_directory / workspace_key
        try:
            workspace_info = workspace_directory.lstat()
        except FileNotFoundError:
            return {"snapshot_count": 0, "size_bytes": 0}
        if stat.S_ISLNK(workspace_info.st_mode) or getattr(
            workspace_directory, "is_junction", lambda: False
        )():
            raise OSError("Local History usage cannot follow a link or junction")
        if not stat.S_ISDIR(workspace_info.st_mode):
            raise OSError("Local History workspace storage is not a directory")

        snapshot_count = 0
        size_bytes = 0
        with os.scandir(workspace_directory) as buckets:
            for bucket_entry in buckets:
                if _BUCKET_NAME.fullmatch(bucket_entry.name) is None:
                    continue
                bucket_path = workspace_directory / bucket_entry.name
                if bucket_entry.is_symlink() or getattr(
                    bucket_path, "is_junction", lambda: False
                )():
                    raise OSError("Local History usage cannot follow a link or junction")
                bucket_info = bucket_entry.stat(follow_symlinks=False)
                if not stat.S_ISDIR(bucket_info.st_mode):
                    raise OSError("Local History snapshot bucket is not a directory")

                with os.scandir(bucket_path) as snapshots:
                    for snapshot_entry in snapshots:
                        if not _is_snapshot_filename(snapshot_entry.name):
                            continue
                        if snapshot_entry.is_symlink():
                            raise OSError("Local History usage cannot follow a link or junction")
                        snapshot_info = snapshot_entry.stat(follow_symlinks=False)
                        if stat.S_ISREG(snapshot_info.st_mode):
                            snapshot_count += 1
                            size_bytes += snapshot_info.st_size
                        elif getattr(
                            bucket_path / snapshot_entry.name,
                            "is_junction",
                            lambda: False,
                        )():
                            raise OSError("Local History usage cannot follow a link or junction")
        return {"snapshot_count": snapshot_count, "size_bytes": size_bytes}

    def _previous_directory(self, previous_root: Path, relative_path: str) -> Path:
        """Look up an old path by name only, never following a replacement root."""
        workspace_key = _short_hash(_workspace_identity(previous_root))
        path_key = _short_hash(_path_identity(relative_path))
        directory = self.data_directory / workspace_key / path_key
        data_resolved = self.data_directory.resolve(strict=False)
        for part in (self.data_directory, directory.parent, directory):
            if part.is_symlink() or part.is_junction():
                raise OSError("Previous history cannot follow a link or junction")
        if not directory.resolve(strict=False).is_relative_to(data_resolved):
            raise OSError("Previous history resolves outside its data directory")
        return directory

    def list_previous_entries(
        self, previous_root: Path, relative_path: str
    ) -> list[HistoryEntry]:
        return self._list_entries(self._previous_directory(previous_root, relative_path))

    def read_previous_snapshot(
        self, previous_root: Path, relative_path: str, snapshot_id: str
    ) -> HistorySnapshot:
        directory = self._previous_directory(previous_root, relative_path)
        return self._read_snapshot(directory, snapshot_id)

    def list_entries(
        self, workspace_root: Path, relative_path: str
    ) -> list[HistoryEntry]:
        """Return lightweight metadata for retained prior versions."""
        return self._list_entries(self._entry_directory(workspace_root, relative_path))

    def _list_entries(self, directory: Path) -> list[HistoryEntry]:
        entries: list[HistoryEntry] = []
        for path, created_ns, version, reason, _is_v2 in self._entries(directory):
            entries.append(
                {
                    "id": path.name,
                    "created_ns": created_ns,
                    "version": version,
                    "reason": cast(HistoryReason, reason),
                    "size_bytes": path.stat().st_size,
                }
            )
        return entries

    def read_snapshot(
        self, workspace_root: Path, relative_path: str, snapshot_id: str
    ) -> HistorySnapshot:
        """Read one snapshot by opaque id and verify its content hash."""
        directory = self._entry_directory(workspace_root, relative_path)
        return self._read_snapshot(directory, snapshot_id)

    def _read_snapshot(self, directory: Path, snapshot_id: str) -> HistorySnapshot:
        if (
            not isinstance(snapshot_id, str)
            or not _is_snapshot_filename(snapshot_id)
        ):
            raise ValueError("Invalid local history version id")
        entry = next(
            (item for item in self._entries(directory) if item[0].name == snapshot_id),
            None,
        )
        if entry is None:
            raise FileNotFoundError("Local history version no longer exists")
        path, created_ns, version, reason, is_v2 = entry
        with open_shared_binary(path) as stream:
            raw = stream.read()
        if is_v2:
            parsed = _parse_v2_header(raw[:_HEADER_MAX_BYTES])
            if parsed is None:
                raise LocalHistoryStorageError(
                    f"Local history snapshot is damaged (invalid header): {path.name}",
                    category="damaged_snapshot",
                    operation="read_snapshot",
                    error_code="INVALID_HEADER",
                    path=str(path),
                )
            created_ns, version, offset = parsed
            data = raw[offset:]
        else:
            data = raw
        if hashlib.sha256(data).hexdigest() != version:
            raise LocalHistoryStorageError(
                f"Local history snapshot is damaged: {path.name}",
                category="damaged_snapshot",
                operation="read_snapshot",
                error_code="CHECKSUM_MISMATCH",
                path=str(path),
            )
        return {
            "id": path.name,
            "created_ns": created_ns,
            "version": version,
            "reason": cast(HistoryReason, reason),
            "data": data,
        }

    def list_snapshots(
        self, workspace_root: Path, relative_path: str
    ) -> list[HistorySnapshot]:
        """Read and verify prior snapshots for one workspace-relative path."""
        return [
            self.read_snapshot(workspace_root, relative_path, entry["id"])
            for entry in self.list_entries(workspace_root, relative_path)
        ]
