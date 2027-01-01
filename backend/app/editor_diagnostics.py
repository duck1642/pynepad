"""Opt-in, local-only editor diagnostic JSONL recorder and loopback server.

Writes strictly under ``tmp/editor-diagnostics/<session-id>.jsonl`` inside the
repository root and enforces a strict privacy allow-list so document text,
keystrokes, filenames, paths, and clipboard data are never persisted.
"""

from __future__ import annotations

import json
import platform
import re
import secrets
import sys
import threading
from datetime import UTC, datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

_MAX_FILE_BYTES = 5 * 1024 * 1024
_MAX_RECORD_BYTES = 16 * 1024
_MAX_BATCH_RECORDS = 500
_MAX_STRING_LEN = 128

_SESSION_ID_RE = re.compile(r"^[a-zA-Z0-9_-]{1,64}$")

_ALLOWED_RECORD_KEYS = frozenset(
    {
        "type",
        "session_id",
        "time_utc",
        "seq",
        "t_ms",
        "tx_id",
        "editor_id",
        "event",
        "phase",
        "frame_index",
        "input_type",
        "inserted_count",
        "deleted_count",
        "is_composing",
        "has_focus",
        "mode",
        "surface",
        "node_type",
        "prev_node_type",
        "next_node_type",
        "anchor",
        "head",
        "line",
        "col",
        "line_count",
        "selection_empty",
        "selection_ranges",
        "active_line_classes",
        "syntax_visibility",
        "deco_changed",
        "doc_changed",
        "selection_set",
        "focus_changed",
        "font_family",
        "font_size",
        "font_weight",
        "line_height",
        "padding",
        "scroll_top",
        "scroll_left",
        "cursor_rect",
        "ref_rect",
        "deltas",
        "reliable",
        "ambiguity_reasons",
        "anomaly",
        "anomaly_kind",
        "superseded",
        "dpr",
        "zoom",
        "viewport_w",
        "viewport_h",
        "prefers_reduced_motion",
        "webview_ua",
        "fonts",
        "app_version",
        "revision",
        "build_label",
        "runtime",
        "os",
        "os_release",
        "architecture",
        "python",
        "ring_count",
        "ring_before_count",
        "ring_after_count",
        "summary",
        "synthetic",
    }
)

_ALLOWED_RECT_KEYS = frozenset({"left", "top", "right", "bottom", "width", "height"})
_ALLOWED_DELTA_KEYS = frozenset({"dx", "dtop", "dbottom", "dheight"})
_ALLOWED_SUMMARY_KEYS = frozenset(
    {
        "total_events",
        "total_samples",
        "reliable_samples",
        "ambiguous_samples",
        "transient_anomalies",
        "persisting_anomalies",
        "last_tx_id",
    }
)

_FORBIDDEN_KEYS = frozenset(
    {
        "key",
        "code",
        "data",
        "text",
        "html",
        "filename",
        "file",
        "path",
        "note_path",
        "workspace",
        "workspace_id",
        "clipboard",
        "content",
        "selected_text",
        "value",
    }
)


def default_diagnostics_dir() -> Path:
    """Return the fixed repo-local diagnostics directory."""
    repo_root = Path(__file__).resolve().parents[2]
    return repo_root / "tmp" / "editor-diagnostics"


def generate_session_id() -> str:
    """Generate a unique, path-safe diagnostic session identifier."""
    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
    return f"diag-{stamp}-{secrets.token_hex(4)}"


def _sanitize_scalar(value: Any) -> Any:
    if value is None or isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        if isinstance(value, float) and (value != value or value in (float("inf"), float("-inf"))):
            return None
        return round(value, 3) if isinstance(value, float) else value
    if isinstance(value, str):
        return value[:_MAX_STRING_LEN]
    return None


def _sanitize_dict(mapping: dict[str, Any], allowed_keys: frozenset[str]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for k, v in mapping.items():
        if k in allowed_keys and k not in _FORBIDDEN_KEYS:
            out[k] = _sanitize_scalar(v)
    return out


def sanitize_record(raw: object, session_id: str) -> dict[str, Any] | None:
    """Filter a single diagnostic record strictly through the privacy allow-list."""
    if not isinstance(raw, dict):
        return None
    out: dict[str, Any] = {"session_id": session_id}
    for key, value in raw.items():
        if not isinstance(key, str) or key not in _ALLOWED_RECORD_KEYS or key in _FORBIDDEN_KEYS:
            continue
        if key == "cursor_rect" or key == "ref_rect":
            if isinstance(value, dict):
                out[key] = _sanitize_dict(value, _ALLOWED_RECT_KEYS)
        elif key == "deltas":
            if isinstance(value, dict):
                out[key] = _sanitize_dict(value, _ALLOWED_DELTA_KEYS)
        elif key == "summary":
            if isinstance(value, dict):
                out[key] = _sanitize_dict(value, _ALLOWED_SUMMARY_KEYS)
        elif key in ("active_line_classes", "ambiguity_reasons", "fonts"):
            if isinstance(value, list):
                out[key] = [
                    item[:64]
                    for item in value[:32]
                    if isinstance(item, str)
                ]
        elif key == "webview_ua":
            if isinstance(value, str):
                out[key] = value[:256]
        else:
            out[key] = _sanitize_scalar(value)
    return out


class EditorDiagnosticRecorder:
    """Thread-safe JSONL writer confined to tmp/editor-diagnostics/."""

    def __init__(
        self,
        output_dir: Path | None = None,
        *,
        session_id: str | None = None,
        app_version: str = "dev",
        revision: str = "unknown",
        build_label: str = "test-diagnostics",
    ) -> None:
        self._dir = (output_dir or default_diagnostics_dir()).resolve()
        candidate_id = session_id or generate_session_id()
        if not _SESSION_ID_RE.fullmatch(candidate_id):
            candidate_id = generate_session_id()
        self.session_id = candidate_id
        self.output_path = (self._dir / f"{self.session_id}.jsonl").resolve()
        if self.output_path.parent != self._dir:
            raise ValueError("Invalid diagnostics output path")
        self._app_version = app_version[:32]
        self._revision = revision[:32]
        self._build_label = build_label[:48]
        self._lock = threading.Lock()
        self._bytes_written = 0
        self._closed = False

    def write_session_header(self, extra: dict[str, Any] | None = None) -> None:
        """Write the initial session metadata line."""
        header: dict[str, Any] = {
            "type": "session_start",
            "time_utc": datetime.now(UTC).isoformat(timespec="milliseconds"),
            "app_version": self._app_version,
            "revision": self._revision,
            "build_label": self._build_label,
            "runtime": "frozen" if getattr(sys, "frozen", False) else "source",
            "os": platform.system()[:32],
            "os_release": platform.release()[:48],
            "architecture": platform.machine()[:32],
            "python": platform.python_version(),
        }
        if isinstance(extra, dict):
            for key, value in extra.items():
                if key not in _FORBIDDEN_KEYS and key in _ALLOWED_RECORD_KEYS:
                    header[key] = value
        self.write_batch([header])

    def write_batch(self, records: list[object]) -> int:
        """Sanitize and append a batch of diagnostic records as JSONL.

        Returns the number of records written. Errors never propagate.
        """
        if not records or self._closed:
            return 0
        try:
            lines: list[bytes] = []
            for raw in records[:_MAX_BATCH_RECORDS]:
                sanitized = sanitize_record(raw, self.session_id)
                if sanitized is None:
                    continue
                encoded = (json.dumps(sanitized, separators=(",", ":")) + "\n").encode("utf-8")
                if len(encoded) > _MAX_RECORD_BYTES:
                    continue
                lines.append(encoded)
            if not lines:
                return 0
            with self._lock:
                if self._closed or self._bytes_written >= _MAX_FILE_BYTES:
                    return 0
                self._dir.mkdir(parents=True, exist_ok=True)
                written = 0
                with self.output_path.open("ab") as stream:
                    for line in lines:
                        if self._bytes_written + len(line) > _MAX_FILE_BYTES:
                            break
                        stream.write(line)
                        self._bytes_written += len(line)
                        written += 1
                return written
        except Exception:
            return 0

    def close(self) -> None:
        with self._lock:
            self._closed = True


class EditorDiagnosticServer:
    """Loopback-only HTTP receiver started solely by start_test.py --editor-diagnostics."""

    def __init__(self, recorder: EditorDiagnosticRecorder) -> None:
        self.recorder = recorder
        self.token = secrets.token_urlsafe(16)
        self._server: ThreadingHTTPServer | None = None
        self._thread: threading.Thread | None = None
        self.port = 0

    @property
    def events_url(self) -> str:
        return f"http://127.0.0.1:{self.port}/events?token={self.token}"

    def start(self) -> None:
        recorder = self.recorder
        expected_token = self.token

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
                return

            def _set_cors(self) -> None:
                origin = self.headers.get("Origin", "")
                if origin.startswith("http://127.0.0.1:") or origin.startswith("http://localhost:"):
                    self.send_header("Access-Control-Allow-Origin", origin)
                    self.send_header("Access-Control-Allow-Methods", "POST, OPTIONS")
                    self.send_header("Access-Control-Allow-Headers", "Content-Type")

            def do_OPTIONS(self) -> None:  # noqa: N802
                self.send_response(204)
                self._set_cors()
                self.end_headers()

            def do_POST(self) -> None:  # noqa: N802
                parsed = urlparse(self.path)
                if parsed.path != "/events":
                    self.send_response(404)
                    self._set_cors()
                    self.end_headers()
                    return
                query = parse_qs(parsed.query)
                if query.get("token", [""])[0] != expected_token:
                    self.send_response(403)
                    self._set_cors()
                    self.end_headers()
                    return
                try:
                    length = int(self.headers.get("Content-Length", "0"))
                except ValueError:
                    length = 0
                if length <= 0 or length > 2 * 1024 * 1024:
                    self.send_response(400)
                    self._set_cors()
                    self.end_headers()
                    return
                body = self.rfile.read(length)
                try:
                    payload = json.loads(body.decode("utf-8"))
                    records = payload.get("records") if isinstance(payload, dict) else payload
                    if isinstance(records, list):
                        recorder.write_batch(records)
                except Exception:
                    self.send_response(400)
                    self._set_cors()
                    self.end_headers()
                    return
                self.send_response(204)
                self._set_cors()
                self.end_headers()

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.port = self._server.server_address[1]
        self._thread = threading.Thread(
            target=self._server.serve_forever,
            name="editor-diagnostics-server",
            daemon=True,
        )
        self._thread.start()

    def close(self) -> None:
        server = self._server
        self._server = None
        if server is not None:
            try:
                server.shutdown()
                server.server_close()
            except Exception:
                pass
        if self._thread is not None:
            self._thread.join(timeout=2)
            self._thread = None
        self.recorder.close()
