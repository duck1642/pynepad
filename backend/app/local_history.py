"""Store bounded, exact pre-save file snapshots outside workspace folders."""

from __future__ import annotations

import ctypes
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
_SNAPSHOT_NAME = re.compile(
    r"^(\d{20})-(?:(save|replace|link-rewrite|restore|[srlt])-)?"
    r"([0-9a-f]{64})-([0-9a-f]{8})\.(?:snapshot|snp)$"
)
_BUCKET_NAME = re.compile(r"^(?:[0-9a-f]{32}|[0-9a-f]{64})$")
_CHUNK_SIZE = 1024 * 1024
HistoryReason = Literal["save", "replace", "link-rewrite", "restore"]


def _short_hash(value: str) -> str:
    """Return a 128-bit (32-hex) SHA-256 prefix to keep Windows paths under MAX_PATH."""
    return hashlib.sha256(os.fsencode(value)).hexdigest()[:32]


def _replace_with_windows_retry(source: str | Path, destination: str | Path) -> None:
    """Retry transient Windows sharing violations (WinError 5/32) during atomic replace."""
    for attempt in range(len(_WINDOWS_RETRY_DELAYS) + 1):
        try:
            os.replace(source, destination)
            return
        except PermissionError as error:
            if (
                os.name != "nt"
                or getattr(error, "winerror", None) not in (5, 32)
                or attempt == len(_WINDOWS_RETRY_DELAYS)
            ):
                raise
            time.sleep(_WINDOWS_RETRY_DELAYS[attempt])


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
            raise OSError("Local history storage must stay outside the workspace")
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
                raise OSError("Local history storage cannot follow a link or junction")
        resolved_bucket = bucket.resolve(strict=False)
        if not resolved_bucket.is_relative_to(directory):
            raise OSError("Local history entry resolves outside its data directory")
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
    def _entries(directory: Path) -> list[tuple[Path, int, str, str]]:
        entries: list[tuple[Path, int, str, str]] = []
        try:
            candidates = directory.iterdir()
        except FileNotFoundError:
            return entries
        for candidate in candidates:
            match = _SNAPSHOT_NAME.fullmatch(candidate.name)
            if match is None:
                continue
            try:
                mode = candidate.lstat().st_mode
            except OSError:
                continue
            if stat.S_ISREG(mode):
                raw_reason = match.group(2) or "save"
                reason = _CODE_TO_REASON.get(raw_reason, raw_reason)
                entries.append(
                    (
                        candidate,
                        int(match.group(1)),
                        match.group(3),
                        reason,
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
        directory = self._entry_directory(workspace_root, relative_path)
        directory.mkdir(parents=True, exist_ok=True)
        temporary: str | None = None
        try:
            digest = hashlib.sha256()
            with open_shared_binary(source_path) as source:
                if not stat.S_ISREG(os.fstat(source.fileno()).st_mode):
                    raise ValueError("Local history can only snapshot regular files")
                with tempfile.NamedTemporaryFile(
                    dir=directory,
                    prefix=".pending-",
                    suffix=".tmp",
                    delete=False,
                ) as staged:
                    temporary = staged.name
                    for chunk in iter(lambda: source.read(_CHUNK_SIZE), b""):
                        digest.update(chunk)
                        staged.write(chunk)
                    staged.flush()
                    os.fsync(staged.fileno())

            version = digest.hexdigest()
            if version != expected_version:
                raise HistoryVersionConflict(
                    "File changed while local history was captured"
                )

            entries = self._entries(directory)
            if entries and entries[-1][2] == version:
                try:
                    is_duplicate = self._file_hash(entries[-1][0]) == version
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

            latest_created_ns = entries[-1][1] if entries else 0
            created_ns = max(time.time_ns(), latest_created_ns + 1)
            reason_code = _REASON_CODES[reason]
            snapshot = directory / (
                f"{created_ns:020d}-{reason_code}-{version}-"
                f"{secrets.token_hex(4)}.snp"
            )
            _replace_with_windows_retry(temporary, snapshot)
            temporary = None
            if not defer_prune:
                self._prune(self._entries(directory))
        except OSError as error:
            raise OSError(
                f"Could not save local history for {relative_path}: {error}"
            ) from error
        finally:
            if temporary is not None:
                try:
                    Path(temporary).unlink(missing_ok=True)
                except OSError:
                    pass

    def _prune(
        self,
        entries: list[tuple[Path, int, str, str]],
    ) -> None:
        retained = {path.name for path, *_rest in entries[-self.keep:]}
        for path, _created_ns, _version, _reason in entries:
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
                        if _SNAPSHOT_NAME.fullmatch(snapshot_entry.name) is None:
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
        for path, created_ns, version, reason in self._entries(directory):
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
            or _SNAPSHOT_NAME.fullmatch(snapshot_id) is None
        ):
            raise ValueError("Invalid local history version id")
        entry = next(
            (item for item in self._entries(directory) if item[0].name == snapshot_id),
            None,
        )
        if entry is None:
            raise FileNotFoundError("Local history version no longer exists")
        path, created_ns, version, reason = entry
        with open_shared_binary(path) as stream:
            data = stream.read()
        if hashlib.sha256(data).hexdigest() != version:
            raise OSError(f"Local history snapshot is damaged: {path.name}")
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
