"""Narrow loopback adapter for the real Bridge used by embed browser tests."""

from __future__ import annotations

import argparse
import json
import threading
import time
from dataclasses import asdict, is_dataclass
from enum import Enum
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from backend.app import bridge as bridge_module
from backend.app.bridge import Bridge
from backend.services.media import MediaServer


MAX_RPC_BODY_BYTES = 64 * 1024


def json_safe(value: Any) -> Any:
    if is_dataclass(value):
        return json_safe(asdict(value))
    if isinstance(value, Enum):
        return value.value
    if isinstance(value, Path):
        return str(value)
    if isinstance(value, dict):
        return {str(key): json_safe(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [json_safe(item) for item in value]
    return value


def serve(workspace: Path, data_directory: Path, allowed_origin: str) -> None:
    bridge_module.SETTINGS_PATH = data_directory / "settings.json"
    bridge = Bridge(
        index_directory=data_directory / "indexes",
        recovery_directory=data_directory,
    )
    bridge.add_workspace(str(workspace))
    media = MediaServer(bridge._resolve_media, read_file=bridge._read_http_file)
    bridge._media_url = media.url
    bridge._file_read_url = media.file_url

    def open_workspace_ready(workspace_root: str) -> object:
        snapshot = bridge.open_workspace(workspace_root)
        workspace_id = snapshot["workspace_id"]
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            snapshot = bridge.get_tree(workspace_id)
            root = next(
                (directory for directory in snapshot["directories"] if directory["path"] == ""),
                None,
            )
            if root is not None and root["items"] is not None and not root["loading"]:
                return snapshot
            time.sleep(0.01)
        raise TimeoutError("Workspace root scan did not finish for the headless test")

    allowed_methods = {
        "get_settings": bridge.get_settings,
        "get_workspace_settings": bridge.get_workspace_settings,
        "open_workspace": open_workspace_ready,
        "get_tree": bridge.get_tree,
        "get_session": bridge.get_session,
        "get_index_status": bridge.get_index_status,
        "read_note": bridge.read_note,
        "read_text_file": bridge.read_text_file,
        "resolve_note_link": bridge.resolve_note_link,
        "media_url": bridge.media_url,
        "file_read_url": bridge.file_read_url,
    }

    class Handler(BaseHTTPRequestHandler):
        def _send_json(self, status: int, value: object, *, cors: bool) -> None:
            body = json.dumps(json_safe(value), ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            if cors:
                self.send_header("Access-Control-Allow-Origin", allowed_origin)
                self.send_header("Vary", "Origin")
            self.end_headers()
            self.wfile.write(body)

        def do_POST(self) -> None:
            if urlsplit(self.path).path != "/rpc":
                self.send_error(404)
                return
            if self.headers.get("Origin") != allowed_origin:
                self.send_error(403)
                return
            try:
                length = int(self.headers.get("Content-Length", "-1"))
            except ValueError:
                self.send_error(400)
                return
            if not 0 <= length <= MAX_RPC_BODY_BYTES:
                self.send_error(413)
                return
            try:
                request = json.loads(self.rfile.read(length))
                if (
                    not isinstance(request, dict)
                    or set(request) != {"method", "args"}
                    or not isinstance(request["method"], str)
                    or not isinstance(request["args"], list)
                    or request["method"] not in allowed_methods
                ):
                    raise ValueError("RPC method is not allowlisted")
                result = allowed_methods[request["method"]](*request["args"])
            except Exception as error:
                self._send_json(
                    400,
                    {"error": str(error), "type": type(error).__name__},
                    cors=True,
                )
                return
            self._send_json(200, {"result": result}, cors=True)

        def do_GET(self) -> None:
            if urlsplit(self.path).path != "/__shutdown":
                self.send_error(404)
                return
            self._send_json(200, {"stopping": True}, cors=False)
            threading.Thread(target=self.server.shutdown, daemon=True).start()

        def log_message(self, format: str, *args: object) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    try:
        print(
            json.dumps(
                {
                    "rpc_url": f"http://127.0.0.1:{server.server_port}/rpc",
                    "shutdown_url": f"http://127.0.0.1:{server.server_port}/__shutdown",
                }
            ),
            flush=True,
        )
        server.serve_forever()
    finally:
        server.server_close()
        media.close()
        bridge._close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--workspace", type=Path, required=True)
    parser.add_argument("--data-directory", type=Path, required=True)
    parser.add_argument("--allowed-origin", required=True)
    arguments = parser.parse_args()
    serve(arguments.workspace, arguments.data_directory, arguments.allowed_origin)
