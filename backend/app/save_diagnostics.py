"""Opt-in, local-only diagnostics for workspace save attempts."""

from __future__ import annotations

import json
import os
import platform
import re
import sys
import threading
from datetime import UTC, datetime
from pathlib import Path
from typing import Literal

SaveSource = Literal["manual", "autosave", "unknown"]
SavePhase = Literal[
    "workspace",
    "validation",
    "write_staging",
    "local_history",
    "version_check",
    "atomic_replace",
    "history_prune",
    "post_save_refresh",
    "complete",
]

_MAX_LOG_BYTES = 64 * 1024
_MAX_TRACE_FRAMES = 16
_INTERNAL_MODULES = {
    "backend.app.bridge",
    "backend.modules.notes",
    "backend.app.local_history",
    "backend.app.workspace",
    "backend.services.workspace_ignore",
}


def diagnostic_log_path() -> Path:
    """Return the fixed per-user log destination without exposing it in records."""
    local_app_data = os.environ.get("LOCALAPPDATA")
    base = Path(local_app_data) if local_app_data else Path.home() / "AppData" / "Local"
    return base / "Pynepad" / "save-diagnostics.jsonl"


def safe_save_source(value: object) -> SaveSource:
    """Accept only the two source labels emitted by FileSession."""
    if type(value) is not str:
        return "unknown"
    if value == "manual":
        return "manual"
    if value == "autosave":
        return "autosave"
    return "unknown"


class SaveDiagnosticLog:
    """Append a small allow-listed record for each opt-in save attempt."""

    def __init__(
        self,
        path: Path,
        *,
        app_version: str,
        revision: str,
        build_label: str = "development",
        source_fingerprint: str = "unknown",
    ) -> None:
        self._path = path
        self._app_version = app_version[:32]
        self._revision = revision[:32]
        self._build_label = build_label[:48]
        self._source_fingerprint = source_fingerprint[:64]
        self._environment = {
            "python": platform.python_version(),
            "os": platform.system()[:32],
            "os_release": platform.release()[:48],
            "architecture": platform.machine()[:32],
            "runtime": "frozen" if getattr(sys, "frozen", False) else "source",
        }
        self._lock = threading.Lock()

    def record(
        self,
        source: SaveSource,
        phase: SavePhase,
        error: BaseException | None = None,
    ) -> None:
        """Write one sanitized record; a diagnostics error never escapes to save."""
        try:
            record: dict[str, object] = {
                "time_utc": datetime.now(UTC).isoformat(timespec="seconds"),
                "app_version": self._app_version,
                "revision": self._revision,
                "build_label": self._build_label,
                "source_fingerprint": self._source_fingerprint,
                **self._environment,
                "source": source,
                "phase": phase,
                "result": "failed" if error is not None else "saved",
            }
            if error is not None:
                record["error_type"] = self._safe_error_name(type(error).__name__)
                error_number = getattr(error, "errno", None)
                windows_error = getattr(error, "winerror", None)
                if type(error_number) is int:
                    record["errno"] = error_number
                if type(windows_error) is int:
                    record["winerror"] = windows_error
                frames = self._safe_frames(error)
                if frames:
                    record["internal_frames"] = frames
                causes = self._safe_causes(error)
                if causes:
                    record["causes"] = causes
            payload = (json.dumps(record, separators=(",", ":")) + "\n").encode(
                "utf-8"
            )
            if len(payload) > 8192:
                return
            with self._lock:
                self._path.parent.mkdir(parents=True, exist_ok=True)
                current_size = self._path.stat().st_size if self._path.exists() else 0
                mode = "w" if current_size + len(payload) > _MAX_LOG_BYTES else "a"
                with self._path.open(mode, encoding="utf-8", newline="\n") as stream:
                    stream.write(payload.decode("utf-8"))
        except Exception:
            # Diagnostics are explicitly best effort and must never affect saving.
            return

    @staticmethod
    def _safe_error_name(value: str) -> str:
        if re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]{0,63}", value):
            return value
        return "Exception"

    @staticmethod
    def _safe_frames(error: BaseException) -> list[dict[str, object]]:
        frames: list[dict[str, object]] = []
        try:
            current = error.__traceback__
            while current is not None:
                frame = current.tb_frame
                if frame.f_globals.get("__name__") in _INTERNAL_MODULES:
                    filename = (
                        frame.f_code.co_filename.replace("\\", "/").rsplit("/", 1)[-1]
                    )
                    frames.append(
                        {
                            "file": filename,
                            "function": frame.f_code.co_name[:64],
                            "line": current.tb_lineno,
                        }
                    )
                current = current.tb_next
        except Exception:
            return []
        return frames[-_MAX_TRACE_FRAMES:]

    @classmethod
    def _safe_causes(cls, error: BaseException) -> list[dict[str, object]]:
        causes: list[dict[str, object]] = []
        current = error.__cause__ or error.__context__
        while current is not None and len(causes) < 3:
            entry: dict[str, object] = {
                "error_type": cls._safe_error_name(type(current).__name__)
            }
            error_number = getattr(current, "errno", None)
            windows_error = getattr(current, "winerror", None)
            if type(error_number) is int:
                entry["errno"] = error_number
            if type(windows_error) is int:
                entry["winerror"] = windows_error
            causes.append(entry)
            current = current.__cause__ or current.__context__
        return causes
