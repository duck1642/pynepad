"""Tests for binary graph snapshot encoding, layout caching, and HTTP endpoints."""

import json
import math
import os
import sqlite3
import struct
import tempfile
import unittest
from array import array
from contextlib import closing
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from backend.app.bridge import Bridge
from backend.services.graph import (
    GRAPH_FORMAT_VERSION,
    GRAPH_HEADER_SIZE,
    GRAPH_MAGIC,
    LAYOUT_FORMAT_VERSION,
    LAYOUT_MAGIC,
    MAX_LAYOUT_BYTES,
    build_graph_binary,
    layout_cache_path,
    read_layout_binary,
    validate_layout_binary,
    write_layout_binary,
)
from backend.services.index_schema import create_schema
from backend.services.media import MediaServer


def _path_key(relative: str) -> str:
    return os.path.normcase(relative).replace("\\", "/")


def _decode_graph_binary(payload: bytes) -> dict[str, object]:
    magic, version, node_count, edge_count, meta_len = struct.unpack_from(
        "<4sIIII", payload, 0
    )
    assert magic == GRAPH_MAGIC
    assert version == GRAPH_FORMAT_VERSION
    offset = GRAPH_HEADER_SIZE
    edges_end = offset + edge_count * 8
    edges_arr = array("I")
    edges_arr.frombytes(payload[offset:edges_end])
    offset = edges_end

    degrees_end = offset + node_count * 4
    degrees_arr = array("I")
    degrees_arr.frombytes(payload[offset:degrees_end])
    offset = degrees_end

    existing_bytes = payload[offset : offset + node_count]
    offset += node_count

    pad = (-offset) % 4
    assert payload[offset : offset + pad] == b"\x00" * pad
    offset += pad
    assert offset % 4 == 0
    assert offset + meta_len == len(payload)

    meta = json.loads(payload[offset:].decode("utf-8"))
    if version == 2:
        assert isinstance(meta, dict)
        paths = meta["paths"]
        tags = meta["tags"]
        node_tags = meta["node_tags"]
    else:
        paths = meta
        tags = []
        node_tags = [[] for _ in paths]
    edge_pairs = [
        (edges_arr[i], edges_arr[i + 1]) for i in range(0, len(edges_arr), 2)
    ]
    return {
        "node_count": node_count,
        "edge_count": edge_count,
        "edges": edge_pairs,
        "degrees": list(degrees_arr),
        "existing": list(existing_bytes),
        "paths": paths,
        "tags": tags,
        "node_tags": node_tags,
    }


def _encode_layout_binary(
    positions: list[tuple[float, float]], paths: list[str]
) -> bytes:
    meta = json.dumps(paths, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    header = struct.pack(
        "<4sIII", LAYOUT_MAGIC, LAYOUT_FORMAT_VERSION, len(paths), len(meta)
    )
    coords = array("f")
    for x, y in positions:
        coords.append(x)
        coords.append(y)
    return header + coords.tobytes() + meta


class GraphBinaryTests(unittest.TestCase):
    def test_build_graph_filters_hidden_dedupes_skips_self_loops_and_pads(self) -> None:
        connection = sqlite3.connect(":memory:")
        connection.row_factory = sqlite3.Row
        self.addCleanup(connection.close)
        create_schema(connection)

        notes = [
            ("alpha.md", "Alpha.md"),
            ("beta.md", "beta.md"),
            ("orphan.md", "Orphan.md"),
            ("secret.md", "secret.md"),
        ]
        for key, path in notes:
            connection.execute(
                "INSERT INTO notes (path_key, path, version, size_bytes, modified_ns) VALUES (?, ?, 'v1', 1, 1)",
                (key, path),
            )

        links = [
            # Valid directed edge, duplicated twice.
            ("alpha.md", "Alpha.md", "beta.md", "beta.md", 10),
            ("alpha.md", "Alpha.md", "beta.md", "beta.md", 20),
            # Reverse edge is a distinct directed pair.
            ("beta.md", "beta.md", "alpha.md", "Alpha.md", 5),
            # Self-loop must be skipped.
            ("alpha.md", "Alpha.md", "alpha.md", "Alpha.md", 30),
            # Unresolved phantom target (visible).
            ("beta.md", "beta.md", "missing.md", "Missing.md", 15),
            # Hidden source must be skipped.
            ("secret.md", "secret.md", "beta.md", "beta.md", 1),
            # Hidden target must be skipped (checked only once across duplicates).
            ("alpha.md", "Alpha.md", "hidden_target.md", "hidden_target.md", 40),
            ("beta.md", "beta.md", "hidden_target.md", "hidden_target.md", 25),
            # Missing source must be skipped.
            ("ghost.md", "ghost.md", "alpha.md", "Alpha.md", 1),
        ]
        for src_k, src, dst_k, dst, byte_start in links:
            connection.execute(
                """
                INSERT INTO links (
                    source_key, source, target_key, target, fragment, destination,
                    line, column_number, byte_start, byte_end
                ) VALUES (?, ?, ?, ?, '', ?, 1, 1, ?, ?)
                """,
                (src_k, src, dst_k, dst, dst, byte_start, byte_start + 4),
            )

        hidden_calls: list[str] = []

        def is_hidden(path: str, _is_dir: bool) -> bool:
            hidden_calls.append(path)
            return path in ("secret.md", "hidden_target.md")

        payload, node_count, edge_count = build_graph_binary(
            connection, is_hidden=is_hidden, path_key=_path_key
        )
        # hidden_target.md appears twice in links but is_hidden should be cached.
        self.assertEqual(hidden_calls.count("hidden_target.md"), 1)
        self.assertEqual(node_count, 4)
        self.assertEqual(edge_count, 3)

        decoded = _decode_graph_binary(payload)
        self.assertEqual(
            decoded["paths"], ["Alpha.md", "beta.md", "Missing.md", "Orphan.md"]
        )
        # Existing flags: Alpha=1, beta=1, Missing=0, Orphan=1
        self.assertEqual(decoded["existing"], [1, 1, 0, 1])
        # Edges: (Alpha->beta), (beta->Alpha), (beta->Missing)
        self.assertEqual(decoded["edges"], [(0, 1), (1, 0), (1, 2)])
        # Undirected degree counts each emitted directed edge on both endpoints.
        self.assertEqual(decoded["degrees"], [2, 3, 1, 0])

    def test_empty_graph_encodes_valid_header_and_metadata(self) -> None:
        with closing(sqlite3.connect(":memory:")) as connection:
            connection.row_factory = sqlite3.Row
            create_schema(connection)
            payload, node_count, edge_count = build_graph_binary(
                connection, is_hidden=lambda _p, _d: False, path_key=_path_key
            )
        self.assertEqual((node_count, edge_count), (0, 0))
        decoded = _decode_graph_binary(payload)
        self.assertEqual(decoded["paths"], [])
        self.assertEqual(decoded["edges"], [])
        self.assertEqual(decoded["degrees"], [])
        self.assertEqual(decoded["existing"], [])
        self.assertEqual(decoded["tags"], [])
        self.assertEqual(decoded["node_tags"], [])

    def test_build_graph_binary_encodes_note_tags_in_v2(self) -> None:
        with closing(sqlite3.connect(":memory:")) as connection:
            connection.row_factory = sqlite3.Row
            create_schema(connection)
            connection.executemany(
                "INSERT INTO notes (path_key, path, version, size_bytes, modified_ns) VALUES (?, ?, 'v1', 1, 1)",
                [
                    (_path_key("Alpha.md"), "Alpha.md"),
                    (_path_key("Beta.md"), "Beta.md"),
                    (_path_key("Secret.md"), "Secret.md"),
                ],
            )
            connection.executemany(
                "INSERT INTO note_tags (source_key, source, tag, tag_lower) VALUES (?, ?, ?, ?)",
                [
                    (_path_key("Alpha.md"), "Alpha.md", "Work", "work"),
                    (_path_key("Alpha.md"), "Alpha.md", "arch", "arch"),
                    (_path_key("Beta.md"), "Beta.md", "work/urgent", "work/urgent"),
                    (_path_key("Secret.md"), "Secret.md", "hidden", "hidden"),
                ],
            )
            payload, node_count, _edge_count = build_graph_binary(
                connection,
                is_hidden=lambda p, _d: p == "Secret.md",
                path_key=_path_key,
            )
        self.assertEqual(node_count, 2)
        decoded = _decode_graph_binary(payload)
        self.assertEqual(decoded["paths"], ["Alpha.md", "Beta.md"])
        self.assertEqual(decoded["tags"], ["arch", "work", "work/urgent"])
        self.assertEqual(decoded["node_tags"], [[0, 1], [2]])

    def test_layout_validation_and_atomic_persistence(self) -> None:
        valid = _encode_layout_binary([(1.5, -2.5), (0.0, 3.0)], ["a.md", "b.md"])
        validate_layout_binary(valid)

        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "workspace"
            root.mkdir()
            cache_path = layout_cache_path(Path(tmp) / "graph-layouts", root)
            self.assertIsNone(read_layout_binary(cache_path))

            write_layout_binary(cache_path, valid)
            self.assertEqual(read_layout_binary(cache_path), valid)

            # Corrupt file returns None rather than raising.
            cache_path.write_bytes(b"corrupt")
            self.assertIsNone(read_layout_binary(cache_path))

            # Oversized file returns None.
            cache_path.write_bytes(b"x" * (MAX_LAYOUT_BYTES + 1))
            self.assertIsNone(read_layout_binary(cache_path))

        # Validation rejects bad header, wrong length, NaN/Inf, and bad metadata.
        bad_payloads = [
            b"",
            b"short",
            b"XXXX" + valid[4:],
            struct.pack("<4sIII", LAYOUT_MAGIC, 99, 0, 2) + b"[]",
            valid + b"extra",
            _encode_layout_binary([(math.nan, 0.0)], ["a.md"]),
            _encode_layout_binary([(math.inf, 0.0)], ["a.md"]),
            _encode_layout_binary([(0.0, 0.0)], ["a.md"])[:-2] + b"xx",
            struct.pack("<4sIII", LAYOUT_MAGIC, LAYOUT_FORMAT_VERSION, 1, 2)
            + struct.pack("<ff", 1.0, 2.0)
            + b"[]",
            struct.pack("<4sIII", LAYOUT_MAGIC, LAYOUT_FORMAT_VERSION, 1, 3)
            + struct.pack("<ff", 1.0, 2.0)
            + b"[1]",
        ]
        for payload in bad_payloads:
            with self.subTest(size=len(payload)), self.assertRaises(ValueError):
                validate_layout_binary(payload)


class GraphHttpEndpointTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        base = Path(self.temporary.name)
        self.workspace = base / "workspace"
        self.workspace.mkdir()
        (self.workspace / "alpha.md").write_text("# Alpha\n[Beta](beta.md)\n", encoding="utf-8")
        (self.workspace / "beta.md").write_text("# Beta\n[Missing](missing.md)\n", encoding="utf-8")
        (self.workspace / "orphan.md").write_text("# Orphan\n", encoding="utf-8")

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
        assert self.bridge._index is not None
        self.assertTrue(self.bridge._index.wait_until_ready(timeout=10.0))

        self.server = MediaServer(
            self.bridge._resolve_media,
            read_file=self.bridge._read_http_file,
            read_graph=self.bridge._read_http_graph,
            read_graph_layout=self.bridge._read_http_graph_layout,
            write_graph_layout=self.bridge._write_http_graph_layout,
        )
        self.addCleanup(self.server.close)
        self.bridge._graph_url = self.server.graph_url
        self.bridge._graph_layout_url = self.server.graph_layout_url

    def test_graph_snapshot_endpoint_and_headers(self) -> None:
        self.assertEqual(self.bridge.get_graph_url(), self.server.graph_url)
        self.assertEqual(self.bridge.get_graph_layout_url(), self.server.graph_layout_url)

        query = urlencode({"workspace_id": self.workspace_id})
        req = Request(
            f"{self.server.graph_url}?{query}",
            headers={"Origin": "http://127.0.0.1:5173"},
        )
        with urlopen(req) as response:
            self.assertEqual(response.status, 200)
            self.assertEqual(response.headers["Content-Type"], "application/octet-stream")
            self.assertEqual(response.headers["X-Pyne-Ready"], "1")
            self.assertEqual(response.headers["X-Pyne-Node-Count"], "4")
            self.assertEqual(response.headers["X-Pyne-Edge-Count"], "2")
            self.assertEqual(response.headers["X-Content-Type-Options"], "nosniff")
            self.assertEqual(response.headers["Cache-Control"], "no-store")
            self.assertEqual(
                response.headers["Access-Control-Allow-Origin"],
                "http://127.0.0.1:5173",
            )
            self.assertIn("X-Pyne-Ready", response.headers["Access-Control-Expose-Headers"])
            decoded = _decode_graph_binary(response.read())
            self.assertEqual(
                decoded["paths"], ["alpha.md", "beta.md", "missing.md", "orphan.md"]
            )
            self.assertEqual(decoded["existing"], [1, 1, 0, 1])

        # External origin does not receive ACAO header.
        ext_req = Request(
            f"{self.server.graph_url}?{query}",
            headers={"Origin": "https://evil.example"},
        )
        with urlopen(ext_req) as response:
            self.assertEqual(response.status, 200)
            self.assertIsNone(response.headers.get("Access-Control-Allow-Origin"))

        # Unknown workspace returns 404 with X-Pyne-Ready: 0.
        bad_query = urlencode({"workspace_id": "unknown-ws"})
        with self.assertRaises(HTTPError) as error:
            urlopen(f"{self.server.graph_url}?{bad_query}")
        self.assertEqual(error.exception.code, 404)
        self.assertEqual(error.exception.headers["X-Pyne-Ready"], "0")
        self.assertTrue(error.exception.headers["X-Pyne-Error"])

        # Missing workspace_id returns 400.
        with self.assertRaises(HTTPError) as error:
            urlopen(self.server.graph_url)
        self.assertEqual(error.exception.code, 400)

    def test_graph_endpoint_returns_202_when_index_not_ready(self) -> None:
        with patch.object(
            self.bridge._index, "status", return_value={"state": "scanning", "processed": 0, "total": None, "error": None}
        ):
            query = urlencode({"workspace_id": self.workspace_id})
            with urlopen(f"{self.server.graph_url}?{query}") as response:
                self.assertEqual(response.status, 202)
                self.assertEqual(response.headers["X-Pyne-Ready"], "0")
                self.assertEqual(response.read(), b"")

    def test_graph_layout_get_post_options_and_validation(self) -> None:
        query = urlencode({"workspace_id": self.workspace_id})
        url = f"{self.server.graph_layout_url}?{query}"

        # OPTIONS preflight allows loopback origin.
        opt_req = Request(
            url,
            method="OPTIONS",
            headers={"Origin": "http://localhost:5173"},
        )
        with urlopen(opt_req) as response:
            self.assertEqual(response.status, 204)
            self.assertEqual(
                response.headers["Access-Control-Allow-Origin"],
                "http://localhost:5173",
            )
            self.assertIn("POST", response.headers["Access-Control-Allow-Methods"])

        # Missing layout returns 204.
        with urlopen(url) as response:
            self.assertEqual(response.status, 204)

        # POST valid layout persists and GET returns it.
        payload = _encode_layout_binary(
            [(10.0, 20.0), (-5.0, 15.0)], ["alpha.md", "beta.md"]
        )
        post_req = Request(
            url,
            data=payload,
            method="POST",
            headers={
                "Content-Type": "application/octet-stream",
                "Origin": "http://127.0.0.1:5173",
            },
        )
        with urlopen(post_req) as response:
            self.assertEqual(response.status, 204)
            self.assertEqual(
                response.headers["Access-Control-Allow-Origin"],
                "http://127.0.0.1:5173",
            )

        with urlopen(url) as response:
            self.assertEqual(response.status, 200)
            self.assertEqual(response.headers["Content-Type"], "application/octet-stream")
            self.assertEqual(response.read(), payload)

        # Invalid payload returns 400.
        bad_req = Request(
            url,
            data=b"not-a-layout",
            method="POST",
            headers={"Content-Type": "application/octet-stream"},
        )
        with self.assertRaises(HTTPError) as error:
            urlopen(bad_req)
        self.assertEqual(error.exception.code, 400)

        # Unknown workspace returns 404 on POST and GET.
        bad_url = f"{self.server.graph_layout_url}?{urlencode({'workspace_id': 'bad'})}"
        with self.assertRaises(HTTPError) as error:
            urlopen(Request(bad_url, data=payload, method="POST"))
        self.assertEqual(error.exception.code, 404)
        with self.assertRaises(HTTPError) as error:
            urlopen(bad_url)
        self.assertEqual(error.exception.code, 404)

        # Oversized Content-Length returns 413 without reading body.
        big_req = Request(
            url,
            data=b"",
            method="POST",
            headers={"Content-Length": str(MAX_LAYOUT_BYTES + 1)},
        )
        with self.assertRaises(HTTPError) as error:
            urlopen(big_req)
        self.assertEqual(error.exception.code, 413)


if __name__ == "__main__":
    unittest.main()
