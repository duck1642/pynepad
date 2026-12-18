import tempfile
import unittest
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from backend.modules.notes import TEXT_FILE_MAX_BYTES, read_note, read_text_file
from backend.services.media import MediaServer


class MediaServerFileEndpointTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.root = Path(self._tmp.name)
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

    def tearDown(self) -> None:
        self.server.close()
        self._tmp.cleanup()

    def test_reads_markdown_note_as_raw_utf8(self) -> None:
        query = urlencode({"workspace": "ws", "path": "note.md", "kind": "note"})
        with urlopen(f"{self.server.file_url}?{query}") as resp:
            self.assertEqual(resp.status, 200)
            self.assertEqual(resp.headers["X-Acorn-Ok"], "1")
            self.assertEqual(resp.headers["X-Acorn-Bom"], "0")
            self.assertTrue(resp.headers["X-Acorn-Version"])
            self.assertIsNone(resp.headers.get("Access-Control-Allow-Origin"))
            self.assertEqual(resp.headers["Cache-Control"], "no-store")
            self.assertEqual(resp.read().decode("utf-8"), "# Merhaba\r\nSatır 2\r\n")

    def test_cors_allows_loopback_and_rejects_external_origin(self) -> None:
        query = urlencode({"workspace": "ws", "path": "note.md", "kind": "note"})
        for bad_origin in (
            "https://evil.example",
            "null",
            "http://[::1",
            "http://evil.com@127.0.0.1",
            "http://127.0.0.1/path",
        ):
            with self.subTest(origin=bad_origin):
                bad_req = Request(
                    f"{self.server.file_url}?{query}",
                    headers={"Origin": bad_origin},
                )
                with urlopen(bad_req) as resp:
                    self.assertEqual(resp.status, 200)
                    self.assertIsNone(resp.headers.get("Access-Control-Allow-Origin"))
                    self.assertEqual(resp.headers.get("Vary"), "Origin")

        local_req = Request(
            f"{self.server.file_url}?{query}",
            headers={"Origin": "http://127.0.0.1:5173"},
        )
        with urlopen(local_req) as resp:
            self.assertEqual(resp.status, 200)
            self.assertEqual(resp.headers.get("Access-Control-Allow-Origin"), "http://127.0.0.1:5173")
            self.assertEqual(resp.headers.get("Vary"), "Origin")

    def test_note_bom_size_header_includes_bom_bytes(self) -> None:
        query = urlencode({"workspace": "ws", "path": "bom.md", "kind": "note"})
        with urlopen(f"{self.server.file_url}?{query}") as resp:
            self.assertEqual(resp.status, 200)
            self.assertEqual(resp.headers["X-Acorn-Bom"], "1")
            self.assertEqual(resp.headers["X-Acorn-Size-Bytes"], "7")
            self.assertEqual(resp.read(), b"# A\n")

    def test_reads_text_file_with_bom_header(self) -> None:
        query = urlencode({"workspace": "ws", "path": "bom.txt", "kind": "text"})
        with urlopen(f"{self.server.file_url}?{query}") as resp:
            self.assertEqual(resp.status, 200)
            self.assertEqual(resp.headers["X-Acorn-Ok"], "1")
            self.assertEqual(resp.headers["X-Acorn-Bom"], "1")
            self.assertEqual(resp.read().decode("utf-8"), "Satır 1\nSatır 2\n")

    def test_reports_binary_and_too_large_text_files(self) -> None:
        for rel_path, expected_reason in (("bin.txt", "binary"), ("big.txt", "too_large")):
            query = urlencode({"workspace": "ws", "path": rel_path, "kind": "text"})
            with urlopen(f"{self.server.file_url}?{query}") as resp:
                self.assertEqual(resp.status, 200)
                self.assertEqual(resp.headers["X-Acorn-Ok"], "0")
                self.assertEqual(resp.headers["X-Acorn-Reason"], expected_reason)
                self.assertEqual(resp.read(), b"")

    def test_rejects_wrong_token_and_path_traversal(self) -> None:
        bad_token_url = self.server.file_url.replace("/file", "") + "_wrong/file?workspace=ws&path=note.md&kind=note"
        with self.assertRaises(HTTPError) as ctx:
            urlopen(bad_token_url)
        self.assertEqual(ctx.exception.code, 404)

        traversal = urlencode({"workspace": "ws", "path": "../secret.txt", "kind": "text"})
        with self.assertRaises(HTTPError) as ctx:
            urlopen(f"{self.server.file_url}?{traversal}")
        self.assertEqual(ctx.exception.code, 404)


if __name__ == "__main__":
    unittest.main()
