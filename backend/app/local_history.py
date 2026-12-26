"""Store bounded, exact pre-save file snapshots outside workspace folders."""

from __future__ import annotations

import hashlib
import os
import re
import secrets
import stat
import tempfile
import time
from pathlib import Path
from typing import TypedDict

_SNAPSHOT_NAME = re.compile(r"^(\d{20})-([0-9a-f]{64})-([0-9a-f]{8})\.snapshot$")
_CHUNK_SIZE = 1024 * 1024


class HistoryVersionConflict(Exception):
    """The bytes read for a snapshot did not match the version being saved."""


class HistorySnapshot(TypedDict):
    created_ns: int
    version: str
    data: bytes


def _workspace_identity(workspace_root: Path) -> str:
    return os.path.normcase(os.path.abspath(str(workspace_root)))


def _path_identity(relative_path: str) -> str:
    return os.path.normcase(relative_path.replace("\\", "/"))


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
    def _entries(directory: Path) -> list[tuple[Path, int, str]]:
        entries: list[tuple[Path, int, str]] = []
        try:
            candidates = directory.iterdir()
        except FileNotFoundError:
            return entries
        for candidate in candidates:
            match = _SNAPSHOT_NAME.fullmatch(candidate.name)
            if match is not None and not candidate.is_symlink() and candidate.is_file():
                entries.append((candidate, int(match.group(1)), match.group(2)))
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
    ) -> None:
        """Persist current source bytes only if they match the expected version."""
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
                    if self._file_hash(entries[-1][0]) == version:
                        os.unlink(temporary)
                        temporary = None
                        self._prune(entries)
                        return
                except OSError:
                    # A damaged or unreadable latest snapshot must not suppress a
                    # fresh copy of the verified workspace bytes.
                    pass

            created_ns = time.time_ns()
            snapshot = directory / (
                f"{created_ns:020d}-{version}-{secrets.token_hex(4)}.snapshot"
            )
            os.replace(temporary, snapshot)
            temporary = None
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

    def _prune(self, entries: list[tuple[Path, int, str]]) -> None:
        for path, _created_ns, _version in entries[:-self.keep]:
            path.unlink()

    def list_snapshots(
        self, workspace_root: Path, relative_path: str
    ) -> list[HistorySnapshot]:
        """Read and verify prior snapshots for one workspace-relative path."""
        directory = self._entry_directory(workspace_root, relative_path)
        snapshots: list[HistorySnapshot] = []
        for path, created_ns, version in self._entries(directory):
            data = path.read_bytes()
            if hashlib.sha256(data).hexdigest() != version:
                raise OSError(f"Local history snapshot is damaged: {path.name}")
            snapshots.append(
                {"created_ns": created_ns, "version": version, "data": data}
            )
        return snapshots
