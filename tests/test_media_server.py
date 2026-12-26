"""Workspace media HTTP, byte-range and path-boundary tests."""

import tempfile
import unittest
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from unittest.mock import patch

from backend.app.bridge import Bridge
from backend.modules.notes import TEXT_FILE_MAX_BYTES, read_note, read_text_file
from backend.services.media import MediaServer


class ExistingMediaFileEndpointTests(unittest.TestCase):
    """Keep coverage for the existing raw-text endpoint while media is expanded."""

    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        (self.root / "note.md").write_bytes("# Merhaba\r\nSatır 2\r\n".encode("utf-8"))
        (self.root / "bom.md").write_bytes("\ufeff# A\n".encode("utf-8"))
        (self.root / "bom.txt").write_bytes("\ufeffSatır 1\nSatır 2\n".encode("utf-8"))
        (self.root / "bin.txt").write_bytes(b"abc\x00def")
        (self.root / "big.txt").write_bytes(b"x" * (TEXT_FILE_MAX_BYTES + 1))

        def read_file(workspace_id: str, rel_path: str, kind: str) -> dict[str, object]:
            if workspace_id != "ws":
                raise ValueError("Unknown workspace")
            if kind == "note":
                return {**read_note(self.root, rel_path), "ok": True}
            if kind == "text":
                return dict(read_text_file(self.root, rel_path))
            raise ValueError("Unsupported kind")

        self.server = MediaServer(
            resolve=lambda _ws, _note, src: self.root / src,
            read_file=read_file,
        )
        self.addCleanup(self.server.close)

    def test_reads_markdown_note_as_raw_utf8(self) -> None:
        query = urlencode({"workspace": "ws", "path": "note.md", "kind": "note"})
        with urlopen(f"{self.server.file_url}?{query}") as response:
            self.assertEqual(response.status, 200)
            self.assertEqual(response.headers["X-Acorn-Ok"], "1")
            self.assertEqual(response.headers["X-Acorn-Bom"], "0")
            self.assertTrue(response.headers["X-Acorn-Version"])
            self.assertIsNone(response.headers.get("Access-Control-Allow-Origin"))
            self.assertEqual(response.headers["Cache-Control"], "no-store")
            self.assertEqual(response.read().decode("utf-8"), "# Merhaba\r\nSatır 2\r\n")

    def test_cors_allows_loopback_and_rejects_external_origin(self) -> None:
        query = urlencode({"workspace": "ws", "path": "note.md", "kind": "note"})
        for origin in (
            "https://evil.example", "null", "http://[::1", "http://evil.com@127.0.0.1",
            "http://127.0.0.1/path",
        ):
            with self.subTest(origin=origin):
                request = Request(f"{self.server.file_url}?{query}", headers={"Origin": origin})
                with urlopen(request) as response:
                    self.assertEqual(response.status, 200)
                    self.assertIsNone(response.headers.get("Access-Control-Allow-Origin"))
                    self.assertEqual(response.headers.get("Vary"), "Origin")
        local = Request(f"{self.server.file_url}?{query}", headers={"Origin": "http://127.0.0.1:5173"})
        with urlopen(local) as response:
            self.assertEqual(response.headers.get("Access-Control-Allow-Origin"), "http://127.0.0.1:5173")
            self.assertEqual(response.headers.get("Vary"), "Origin")

    def test_note_bom_size_header_includes_bom_bytes(self) -> None:
        query = urlencode({"workspace": "ws", "path": "bom.md", "kind": "note"})
        with urlopen(f"{self.server.file_url}?{query}") as response:
            self.assertEqual(response.headers["X-Acorn-Bom"], "1")
            self.assertEqual(response.headers["X-Acorn-Size-Bytes"], "7")
            self.assertEqual(response.read(), b"# A\n")

    def test_reads_text_file_with_bom_header(self) -> None:
        query = urlencode({"workspace": "ws", "path": "bom.txt", "kind": "text"})
        with urlopen(f"{self.server.file_url}?{query}") as response:
            self.assertEqual(response.headers["X-Acorn-Ok"], "1")
            self.assertEqual(response.headers["X-Acorn-Bom"], "1")
            self.assertEqual(response.read().decode("utf-8"), "Satır 1\nSatır 2\n")

    def test_reports_binary_and_too_large_text_files(self) -> None:
        for rel_path, reason in (("bin.txt", "binary"), ("big.txt", "too_large")):
            with self.subTest(path=rel_path):
                query = urlencode({"workspace": "ws", "path": rel_path, "kind": "text"})
                with urlopen(f"{self.server.file_url}?{query}") as response:
                    self.assertEqual(response.headers["X-Acorn-Ok"], "0")
                    self.assertEqual(response.headers["X-Acorn-Reason"], reason)
                    self.assertEqual(response.read(), b"")

    def test_rejects_wrong_token_and_path_traversal(self) -> None:
        invalid = self.server.file_url.replace("/file", "") + "_wrong/file?workspace=ws&path=note.md&kind=note"
        with self.assertRaises(HTTPError) as error:
            urlopen(invalid)
        self.assertEqual(error.exception.code, 404)
        traversal = urlencode({"workspace": "ws", "path": "../secret.txt", "kind": "text"})
        with self.assertRaises(HTTPError) as error:
            urlopen(f"{self.server.file_url}?{traversal}")
        self.assertEqual(error.exception.code, 404)


class MediaServerTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        base = Path(self.temporary.name)
        self.workspace = base / "workspace"
        self.workspace.mkdir()
        (self.workspace / "note.md").write_text("# Media", encoding="utf-8")
        app_data = base / "app-data"
        app_data.mkdir()
        with patch("backend.app.bridge.SETTINGS_PATH", app_data / "settings.json"):
            self.bridge = Bridge(
                index_directory=app_data / "indexes",
                recovery_directory=app_data,
            )
        self.addCleanup(self.bridge._close)
        self.workspace_id = self.bridge.open_workspace(str(self.workspace))["workspace_id"]
        self.addCleanup(lambda: self.bridge.close_workspace(self.workspace_id))
        self.server = MediaServer(self.bridge._resolve_media)
        self.addCleanup(self.server.close)

    def request(self, href: str, *, method: str = "GET", byte_range: str | None = None):
        address = self.server.url + "?" + urlencode(
            {"workspace": self.workspace_id, "note": "note.md", "src": href}
        )
        headers = {} if byte_range is None else {"Range": byte_range}
        return urlopen(Request(address, headers=headers, method=method))

    def test_image_full_response_remains_unchanged(self) -> None:
        data = b"image payload"
        (self.workspace / "still.png").write_bytes(data)
        with self.request("still.png") as response:
            self.assertEqual(response.status, 200)
            self.assertEqual(response.headers.get_content_type(), "image/png")
            self.assertEqual(response.read(), data)

    def test_audio_video_range_open_ended_suffix_and_head(self) -> None:
        data = b"0123456789abcdef"
        (self.workspace / "recording.wav").write_bytes(data)
        (self.workspace / "clip.mp4").write_bytes(data)

        with self.request("recording.wav", byte_range="bytes=2-5") as response:
            self.assertEqual(response.status, 206)
            self.assertEqual(response.headers.get_content_type(), "audio/wav")
            self.assertEqual(response.headers["Accept-Ranges"], "bytes")
            self.assertEqual(response.headers["Content-Range"], "bytes 2-5/16")
            self.assertEqual(response.headers["Content-Length"], "4")
            self.assertEqual(response.read(), b"2345")

        with self.request("clip.mp4", byte_range="bytes=7-") as response:
            self.assertEqual(response.status, 206)
            self.assertEqual(response.headers.get_content_type(), "video/mp4")
            self.assertEqual(response.headers["Content-Range"], "bytes 7-15/16")
            self.assertEqual(response.read(), data[7:])

        with self.request("clip.mp4", byte_range="bytes=-4") as response:
            self.assertEqual(response.status, 206)
            self.assertEqual(response.headers["Content-Range"], "bytes 12-15/16")
            self.assertEqual(response.read(), b"cdef")

        with self.request("clip.mp4", method="HEAD", byte_range="bytes=0-3") as response:
            self.assertEqual(response.status, 206)
            self.assertEqual(response.headers["Content-Range"], "bytes 0-3/16")
            self.assertEqual(response.headers["Content-Length"], "4")
            self.assertEqual(response.read(), b"")

    def test_invalid_ranges_and_unsupported_or_escaping_paths_are_rejected(self) -> None:
        (self.workspace / "clip.mp4").write_bytes(b"0123456789")
        for byte_range in ("bytes=10-", "bytes=5-2", "bytes=0-1,4-5", "bytes=-0"):
            with self.subTest(byte_range=byte_range), self.assertRaises(HTTPError) as error:
                self.request("clip.mp4", byte_range=byte_range)
            self.assertEqual(error.exception.code, 416)
            self.assertEqual(error.exception.headers["Content-Range"], "bytes */10")

        for href in ("missing.mp4", "../../outside.mp4", "note.md"):
            with self.subTest(href=href), self.assertRaises(HTTPError) as error:
                self.request(href)
            self.assertEqual(error.exception.code, 404)


if __name__ == "__main__":
    unittest.main()
