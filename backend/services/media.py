"""Serve workspace images to the WebView through a local HTTP address."""

import os
import secrets
import stat
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Callable
from urllib.parse import parse_qs, urlsplit

IMAGE_TYPES = {
    ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
    ".gif": "image/gif", ".webp": "image/webp", ".avif": "image/avif",
    ".svg": "image/svg+xml",
}

AUDIO_TYPES = {
    ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".aac": "audio/aac",
    ".wav": "audio/wav", ".ogg": "audio/ogg", ".oga": "audio/ogg",
    ".opus": "audio/ogg", ".flac": "audio/flac", ".weba": "audio/webm",
    ".aif": "audio/aiff", ".aiff": "audio/aiff",
}

VIDEO_TYPES = {
    ".mp4": "video/mp4", ".m4v": "video/mp4", ".webm": "video/webm",
    ".ogv": "video/ogg", ".mov": "video/quicktime", ".avi": "video/x-msvideo",
    ".mkv": "video/x-matroska",
}

MEDIA_TYPES = {**IMAGE_TYPES, **AUDIO_TYPES, **VIDEO_TYPES}


EXPOSED_FILE_HEADERS = (
    "X-Acorn-Ok, X-Acorn-Version, X-Acorn-Bom, "
    "X-Acorn-Reason, X-Acorn-Size-Bytes, X-Acorn-Max-Bytes"
)


def _allowed_cors_origin(origin: str | None) -> str | None:
    if not origin:
        return None
    try:
        parts = urlsplit(origin)
        _ = parts.port
    except ValueError:
        return None
    if (
        parts.scheme == "http"
        and parts.hostname in ("127.0.0.1", "localhost", "::1")
        and not parts.username
        and not parts.password
        and parts.path == ""
        and parts.query == ""
        and parts.fragment == ""
    ):
        return origin
    return None


def _parse_byte_range(value: str | None, size: int) -> tuple[int, int] | None:
    """Parse one RFC 7233 byte range, returning inclusive endpoints."""
    if not value:
        return None
    unit, separator, spec = value.partition("=")
    if not separator or unit.strip().lower() != "bytes":
        return None
    if "," in spec:
        raise ValueError("Multiple byte ranges are not supported")
    first, dash, last = spec.strip().partition("-")
    if not dash or size <= 0:
        raise ValueError("Invalid byte range")
    if first:
        if not first.isascii() or not first.isdecimal():
            raise ValueError("Invalid byte range")
        start = int(first)
        if start >= size:
            raise ValueError("Byte range starts after end of file")
        if last:
            if not last.isascii() or not last.isdecimal():
                raise ValueError("Invalid byte range")
            end = int(last)
            if end < start:
                raise ValueError("Byte range end precedes start")
        else:
            end = size - 1
        return start, min(end, size - 1)
    if not last or not last.isascii() or not last.isdecimal():
        raise ValueError("Invalid suffix byte range")
    suffix_length = int(last)
    if suffix_length <= 0:
        raise ValueError("Invalid suffix byte range")
    return max(0, size - suffix_length), size - 1


class MediaServer:
    """Serve workspace media and optional raw UTF-8 files over local HTTP."""

    def __init__(
        self,
        resolve: Callable[[str, str, str], Path],
        read_file: Callable[[str, str, str], dict[str, object]] | None = None,
    ) -> None:
        token = secrets.token_urlsafe(32)
        image_path = f"/{token}/image"
        file_path = f"/{token}/file"

        class Handler(BaseHTTPRequestHandler):
            def _send_file_headers(self, content_length: int) -> None:
                self.send_header("Content-Type", "text/plain; charset=utf-8")
                self.send_header("Content-Length", str(content_length))
                self.send_header("X-Content-Type-Options", "nosniff")
                self.send_header("Cache-Control", "no-store")
                self.send_header("Vary", "Origin")
                allowed_origin = _allowed_cors_origin(self.headers.get("Origin"))
                if allowed_origin is not None:
                    self.send_header("Access-Control-Allow-Origin", allowed_origin)
                    self.send_header("Access-Control-Expose-Headers", EXPOSED_FILE_HEADERS)

            def _handle_file(self, query: str) -> None:
                if read_file is None:
                    self.send_error(404)
                    return
                params = parse_qs(query, keep_blank_values=True)
                try:
                    workspace, rel_path, kind = (
                        params[key][0] for key in ("workspace", "path", "kind")
                    )
                except (KeyError, IndexError):
                    self.send_error(400)
                    return
                try:
                    result = read_file(workspace, rel_path, kind)
                except (ValueError, FileNotFoundError, IsADirectoryError, OSError):
                    self.send_error(404)
                    return
                try:
                    if result.get("ok") is False:
                        self.send_response(200)
                        self._send_file_headers(0)
                        self.send_header("X-Acorn-Ok", "0")
                        self.send_header("X-Acorn-Reason", str(result.get("reason", "")))
                        self.send_header("X-Acorn-Size-Bytes", str(result.get("size_bytes", 0)))
                        self.send_header("X-Acorn-Max-Bytes", str(result.get("max_bytes", 0)))
                        self.end_headers()
                        return
                    body = str(result["content"]).encode("utf-8")
                    has_bom = bool(result.get("has_bom"))
                    raw_size = result.get("size_bytes")
                    disk_size = (
                        raw_size
                        if isinstance(raw_size, int) and not isinstance(raw_size, bool)
                        else len(body) + (3 if has_bom else 0)
                    )
                    self.send_response(200)
                    self._send_file_headers(len(body))
                    self.send_header("X-Acorn-Ok", "1")
                    self.send_header("X-Acorn-Version", str(result["version"]))
                    self.send_header("X-Acorn-Bom", "1" if has_bom else "0")
                    self.send_header("X-Acorn-Size-Bytes", str(disk_size))
                    self.end_headers()
                    self.wfile.write(body)
                except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                    pass

            def _handle_media(self, query: str, *, head_only: bool = False) -> None:
                params = parse_qs(query)
                try:
                    workspace, note, src = (
                        params[key][0] for key in ("workspace", "note", "src")
                    )
                    path = resolve(workspace, note, src)
                    content_type = MEDIA_TYPES[path.suffix.lower()]
                    media = path.open("rb")
                except (KeyError, IndexError, ValueError, OSError):
                    self.send_error(404)
                    return

                with media:
                    try:
                        info = os.fstat(media.fileno())
                        if not stat.S_ISREG(info.st_mode):
                            self.send_error(404)
                            return
                        size = info.st_size
                        try:
                            byte_range = _parse_byte_range(self.headers.get("Range"), size)
                        except ValueError:
                            self.send_response(416)
                            self.send_header("Accept-Ranges", "bytes")
                            self.send_header("Content-Range", f"bytes */{size}")
                            self.send_header("Content-Length", "0")
                            self.send_header("X-Content-Type-Options", "nosniff")
                            self.end_headers()
                            return

                        if byte_range is None:
                            status = 200
                            start = 0
                            end = size - 1
                        else:
                            status = 206
                            start, end = byte_range
                        content_length = max(0, end - start + 1)
                        self.send_response(status)
                        self.send_header("Content-Type", content_type)
                        self.send_header("Content-Length", str(content_length))
                        self.send_header("Accept-Ranges", "bytes")
                        if byte_range is not None:
                            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
                        self.send_header("X-Content-Type-Options", "nosniff")
                        self.send_header(
                            "Content-Security-Policy", "default-src 'none'; sandbox"
                        )
                        self.send_header("Cache-Control", "no-store")
                        self.end_headers()
                        if head_only or content_length == 0:
                            return

                        media.seek(start)
                        remaining = content_length
                        while remaining:
                            chunk = media.read(min(64 * 1024, remaining))
                            if not chunk:
                                break
                            self.wfile.write(chunk)
                            remaining -= len(chunk)
                    except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                        # A cancelled media request cannot receive another response.
                        pass

            def do_GET(self) -> None:
                parts = urlsplit(self.path)
                if parts.path == file_path:
                    self._handle_file(parts.query)
                    return
                if parts.path != image_path:
                    self.send_error(404)
                    return
                self._handle_media(parts.query)

            def do_HEAD(self) -> None:
                parts = urlsplit(self.path)
                if parts.path != image_path:
                    self.send_error(404)
                    return
                self._handle_media(parts.query, head_only=True)

            def log_message(self, format: str, *args: object) -> None:
                pass

        self._server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)
        self._thread.start()
        base = f"http://127.0.0.1:{self._server.server_port}/{token}"
        self.url = f"{base}/image"
        self.file_url = f"{base}/file"

    def close(self) -> None:
        """Stop the server and release its local port."""
        self._server.shutdown()
        self._server.server_close()
        self._thread.join()
