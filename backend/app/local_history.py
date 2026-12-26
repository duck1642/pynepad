"""Store bounded, exact pre-save file snapshots outside workspace folders."""

from __future__ import annotations

import hashlib
import ntpath
import os
import re
import secrets
import stat
import tempfile
import time
from pathlib import Path
from typing import Literal, TypedDict, cast

_SNAPSHOT_NAME = re.compile(
    r"^(\d{20})-(?:(save|replace|link-rewrite|restore)-)?"
    r"([0-9a-f]{64})-([0-9a-f]{8})\.snapshot$"
)
_CHUNK_SIZE = 1024 * 1024
HistoryReason = Literal["save", "replace", "link-rewrite", "restore"]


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


def _workspace_identity(workspace_root: Path) -> str:
    return os.path.normcase(os.path.abspath(str(workspace_root)))


def _path_identity(relative_path: str, *, windows: bool | None = None) -> str:
    is_windows = os.name == "nt" if windows is None else windows
    return ntpath.normcase(relative_path) if is_windows else relative_path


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
        workspace_key = hashlib.sha256(
            os.fsencode(_workspace_identity(root))
        ).hexdigest()
        path_key = hashlib.sha256(
            os.fsencode(_path_identity(relative_path))
        ).hexdigest()
        bucket = directory / workspace_key / path_key
        resolved_bucket = bucket.resolve(strict=False)
        if not resolved_bucket.is_relative_to(directory):
            raise OSError("Local history entry resolves outside its data directory")
        return resolved_bucket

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
                entries.append(
                    (
                        candidate,
                        int(match.group(1)),
                        match.group(3),
                        match.group(2) or "save",
                    )
                )
        entries.sort(key=lambda entry: (entry[1], entry[0].name))
        return entries

    @staticmethod
    def _file_hash(path: Path) -> str:
        digest = hashlib.sha256()
        with path.open("rb") as file:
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
            with source_path.open("rb") as source:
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
            snapshot = directory / (
                f"{created_ns:020d}-{reason}-{version}-"
                f"{secrets.token_hex(4)}.snapshot"
            )
            os.replace(temporary, snapshot)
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

    def list_entries(
        self, workspace_root: Path, relative_path: str
    ) -> list[HistoryEntry]:
        """Return lightweight metadata for retained prior versions."""
        directory = self._entry_directory(workspace_root, relative_path)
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
        if (
            not isinstance(snapshot_id, str)
            or _SNAPSHOT_NAME.fullmatch(snapshot_id) is None
        ):
            raise ValueError("Invalid local history version id")
        directory = self._entry_directory(workspace_root, relative_path)
        entry = next(
            (item for item in self._entries(directory) if item[0].name == snapshot_id),
            None,
        )
        if entry is None:
            raise FileNotFoundError("Local history version no longer exists")
        path, created_ns, version, reason = entry
        data = path.read_bytes()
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
