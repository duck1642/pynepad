"""Build binary workspace graph snapshots and manage cached graph layouts."""

import hashlib
import json
import math
import os
import sqlite3
import stat
import struct
import sys
import tempfile
from array import array
from collections.abc import Callable
from pathlib import Path

GRAPH_MAGIC = b"PYNG"
GRAPH_FORMAT_VERSION = 2
GRAPH_HEADER_SIZE = 20

LAYOUT_MAGIC = b"PYNL"
LAYOUT_FORMAT_VERSION = 1
LAYOUT_HEADER_SIZE = 16
MAX_LAYOUT_BYTES = 16 * 1024 * 1024


def build_graph_binary(
    connection: sqlite3.Connection,
    *,
    is_hidden: Callable[[str, bool], bool],
    path_key: Callable[[str], str],
) -> tuple[bytes, int, int]:
    """Encode the visible workspace link graph as a little-endian PYNG v2 binary.

    Header layout (`<4sIIII`, 20 bytes): magic, version (2), node_count, edge_count,
    and meta_len. Body layout: uint32 edge pairs `[src, dst]`, uint32 undirected
    degrees (each emitted directed edge increments both endpoints), uint8
    existing flags (1 for visible existing notes, 0 for unresolved targets),
    0 to 3 zero padding bytes to align metadata to a 4-byte boundary, and a
    UTF-8 JSON object `{"paths": [...], "tags": [...], "node_tags": [[...], ...]}`
    ordered by dense node id.
    """
    hidden_cache: dict[str, bool] = {}

    def cached_hidden(path: str) -> bool:
        hidden = hidden_cache.get(path)
        if hidden is None:
            hidden = bool(is_hidden(path, False))
            hidden_cache[path] = hidden
        return hidden

    existing_keys: dict[str, str] = {}
    for row in connection.execute("SELECT path_key, path FROM notes"):
        note_path = str(row["path"])
        if cached_hidden(note_path):
            continue
        existing_keys[str(row["path_key"])] = note_path

    phantom_keys: dict[str, str] = {}
    seen_edges: set[tuple[str, str]] = set()
    for row in connection.execute(
        "SELECT source_key, source, target_key, target FROM links"
    ):
        source_key = str(row["source_key"])
        if source_key not in existing_keys:
            continue
        target = str(row["target"])
        if cached_hidden(target):
            continue
        target_key = str(row["target_key"])
        if source_key == target_key:
            continue
        edge = (source_key, target_key)
        if edge in seen_edges:
            continue
        seen_edges.add(edge)
        if target_key not in existing_keys and target_key not in phantom_keys:
            phantom_keys[target_key] = target

    # Sort deterministically by case-folded path, then exact path and canonical key.
    nodes: list[tuple[str, str, int]] = [
        (key, path, 1) for key, path in existing_keys.items()
    ]
    nodes.extend((key, path, 0) for key, path in phantom_keys.items())
    nodes.sort(key=lambda item: (item[1].casefold(), item[1], item[0]))

    node_count = len(nodes)
    key_to_id = {key: idx for idx, (key, _, _) in enumerate(nodes)}
    paths = [path for _, path, _ in nodes]
    existing_flags = bytes(flag for _, _, flag in nodes)

    indexed_edges = sorted(
        (key_to_id[src_key], key_to_id[dst_key]) for src_key, dst_key in seen_edges
    )
    edge_count = len(indexed_edges)

    edges = array("I")
    degrees = array("I", [0]) * node_count
    for src_id, dst_id in indexed_edges:
        edges.append(src_id)
        edges.append(dst_id)
        degrees[src_id] += 1
        degrees[dst_id] += 1

    if sys.byteorder == "big":
        edges.byteswap()
        degrees.byteswap()

    tag_to_id: dict[str, int] = {}
    tag_list: list[str] = []
    tags_by_key: dict[str, list[int]] = {}
    for row in connection.execute("SELECT source_key, tag_lower FROM note_tags"):
        source_key = str(row["source_key"])
        if source_key not in existing_keys:
            continue
        tag_lower = str(row["tag_lower"]).strip().lower()
        if not tag_lower:
            continue
        tag_id = tag_to_id.get(tag_lower)
        if tag_id is None:
            tag_id = len(tag_list)
            tag_to_id[tag_lower] = tag_id
            tag_list.append(tag_lower)
        tags_by_key.setdefault(source_key, []).append(tag_id)

    # Sort tags deterministically and remap ids.
    sorted_tags = sorted(tag_list)
    remap_tag = {old_id: new_id for new_id, old_id in enumerate(
        sorted(range(len(tag_list)), key=lambda i: tag_list[i])
    )}
    node_tags: list[list[int]] = [
        sorted({remap_tag[tid] for tid in tags_by_key[key]}) if key in tags_by_key else []
        for key, _, _ in nodes
    ]

    meta_payload = {
        "paths": paths,
        "tags": sorted_tags,
        "node_tags": node_tags,
    }
    meta_bytes = json.dumps(
        meta_payload, ensure_ascii=False, separators=(",", ":")
    ).encode("utf-8")
    header = struct.pack(
        "<4sIIII",
        GRAPH_MAGIC,
        GRAPH_FORMAT_VERSION,
        node_count,
        edge_count,
        len(meta_bytes),
    )
    raw_len = GRAPH_HEADER_SIZE + edge_count * 8 + node_count * 4 + node_count
    padding = b"\x00" * ((-raw_len) % 4)
    payload = (
        header
        + edges.tobytes()
        + degrees.tobytes()
        + existing_flags
        + padding
        + meta_bytes
    )
    # Silence unused parameter warning while keeping path_key in the public contract.
    _ = path_key
    return payload, node_count, edge_count


def validate_layout_binary(payload: bytes) -> None:
    """Validate a little-endian PYNL cached graph layout payload."""
    if len(payload) < LAYOUT_HEADER_SIZE or len(payload) > MAX_LAYOUT_BYTES:
        raise ValueError("Graph layout payload size is out of bounds")
    magic, version, count, meta_len = struct.unpack_from("<4sIII", payload, 0)
    if magic != LAYOUT_MAGIC or version != LAYOUT_FORMAT_VERSION:
        raise ValueError("Invalid graph layout header")
    expected = LAYOUT_HEADER_SIZE + count * 8 + meta_len
    if expected != len(payload):
        raise ValueError("Graph layout payload length does not match header")

    positions_end = LAYOUT_HEADER_SIZE + count * 8
    positions = array("f")
    positions.frombytes(payload[LAYOUT_HEADER_SIZE:positions_end])
    if sys.byteorder == "big":
        positions.byteswap()
    if not all(math.isfinite(value) for value in positions):
        raise ValueError("Graph layout positions must be finite numbers")

    try:
        meta: object = json.loads(payload[positions_end:].decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise ValueError("Graph layout metadata must be valid UTF-8 JSON") from error
    if (
        not isinstance(meta, list)
        or len(meta) != count
        or not all(isinstance(item, str) for item in meta)
    ):
        raise ValueError("Graph layout metadata must be a list of count strings")


def layout_cache_path(layout_dir: Path, workspace_root: Path) -> Path:
    """Return the cache file path for one workspace root."""
    normalized = os.path.normcase(os.path.abspath(workspace_root)).encode("utf-8")
    digest = hashlib.sha256(normalized).hexdigest()[:32]
    return layout_dir / f"{digest}.bin"


def write_layout_binary(path: Path, payload: bytes) -> None:
    """Validate and atomically persist a cached graph layout binary."""
    validate_layout_binary(payload)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary: str | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="wb", dir=path.parent, delete=False
        ) as file:
            temporary = file.name
            file.write(payload)
            file.flush()
            os.fsync(file.fileno())
        os.replace(temporary, path)
        temporary = None
    finally:
        if temporary is not None:
            os.unlink(temporary)


def read_layout_binary(path: Path) -> bytes | None:
    """Read and validate a cached graph layout binary, returning None if absent or invalid."""
    try:
        info = path.lstat()
    except OSError:
        return None
    if stat.S_ISLNK(info.st_mode) or not stat.S_ISREG(info.st_mode):
        return None
    if info.st_size > MAX_LAYOUT_BYTES:
        return None
    try:
        with path.open("rb") as file:
            payload = file.read(MAX_LAYOUT_BYTES + 1)
    except OSError:
        return None
    if len(payload) > MAX_LAYOUT_BYTES:
        return None
    try:
        validate_layout_binary(payload)
    except ValueError:
        return None
    return payload
