"""SQLite schema, result types, and shared helpers for the workspace index."""

import re
import sqlite3
from bisect import bisect_right
from typing import Literal, TypedDict

from backend.modules.frontmatter import MetadataValueType

INDEX_SCHEMA_VERSION = 6

_REF_MD_LINK_RE = re.compile(r"\[([^\]]*)\]\[[^\]]*\]")
_LEADING_BLOCK_PREFIX_RE = re.compile(r"^(?:(?:>+\s*)|(?:#{1,6}\s+)|(?:[-*+]\s+))+")
_WS_RUN_RE = re.compile(r"[ \t]+")
_EXCERPT_BEFORE_CHARS = 44
_EXCERPT_AFTER_CHARS = 54


class IndexStatus(TypedDict):
    state: Literal["scanning", "ready", "error"]
    processed: int
    total: int | None
    error: str | None


class LinkResult(TypedDict):
    """Offsets are BOM-free UTF-8 bytes [start, end); line and columns are one-based."""

    source: str
    target: str
    fragment: str
    destination: str
    line: int
    column: int
    byte_start: int
    byte_end: int
    resolved: bool
    excerpt: str
    highlight_start: int
    highlight_end: int


class MetadataPropertyItem(TypedDict):
    key: str
    value: str
    type: MetadataValueType


class MetadataNoteMatch(TypedDict):
    path: str
    properties: list[MetadataPropertyItem]
    tags: list[str]


class MetadataMalformedNote(TypedDict):
    path: str
    error: str


class MetadataPropertyKeyFacet(TypedDict):
    key: str
    count: int


class MetadataTagFacet(TypedDict):
    tag: str
    count: int


class MetadataQueryResult(TypedDict):
    ready: bool
    results: list[MetadataNoteMatch]
    total: int
    truncated: bool
    error: str | None
    malformed_notes: list[MetadataMalformedNote]


class MetadataFacetsResult(TypedDict):
    ready: bool
    property_keys: list[MetadataPropertyKeyFacet]
    tags: list[MetadataTagFacet]
    malformed_notes: list[MetadataMalformedNote]


def escape_like(value: str) -> str:
    """Escape SQLite LIKE wildcards using backslash as the escape character."""
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def empty_metadata_query(*, ready: bool) -> MetadataQueryResult:
    """Return an empty metadata query response."""
    return {
        "ready": ready,
        "results": [],
        "total": 0,
        "truncated": False,
        "error": None,
        "malformed_notes": [],
    }


def create_schema(connection: sqlite3.Connection) -> None:
    """Create workspace index tables and indexes if they do not exist."""
    connection.execute(
        """
        CREATE TABLE IF NOT EXISTS notes (
            path_key TEXT PRIMARY KEY,
            path TEXT NOT NULL,
            version TEXT NOT NULL,
            size_bytes INTEGER NOT NULL,
            modified_ns INTEGER NOT NULL,
            frontmatter_error TEXT
        )
        """
    )
    connection.execute(
        """
        CREATE TABLE IF NOT EXISTS links (
            source_key TEXT NOT NULL,
            source TEXT NOT NULL,
            target_key TEXT NOT NULL,
            target TEXT NOT NULL,
            fragment TEXT NOT NULL,
            destination TEXT NOT NULL,
            line INTEGER NOT NULL,
            column_number INTEGER NOT NULL,
            byte_start INTEGER NOT NULL,
            byte_end INTEGER NOT NULL,
            excerpt TEXT NOT NULL DEFAULT '',
            highlight_start INTEGER NOT NULL DEFAULT 0,
            highlight_end INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (source_key, byte_start)
        )
        """
    )
    connection.execute(
        """
        CREATE INDEX IF NOT EXISTS links_by_target
            ON links (target_key, source_key, line, column_number)
        """
    )
    connection.execute(
        """
        CREATE INDEX IF NOT EXISTS links_by_source
            ON links (source_key, line, column_number)
        """
    )
    connection.execute(
        """
        CREATE TABLE IF NOT EXISTS note_properties (
            source_key TEXT NOT NULL,
            source TEXT NOT NULL,
            prop_key TEXT NOT NULL,
            prop_key_lower TEXT NOT NULL,
            value_text TEXT NOT NULL,
            value_lower TEXT NOT NULL,
            value_type TEXT NOT NULL
        )
        """
    )
    connection.execute(
        """
        CREATE INDEX IF NOT EXISTS note_properties_by_key_value
            ON note_properties (prop_key_lower, value_lower, source_key)
        """
    )
    connection.execute(
        """
        CREATE INDEX IF NOT EXISTS note_properties_by_source
            ON note_properties (source_key)
        """
    )
    connection.execute(
        """
        CREATE TABLE IF NOT EXISTS note_tags (
            source_key TEXT NOT NULL,
            source TEXT NOT NULL,
            tag TEXT NOT NULL,
            tag_lower TEXT NOT NULL,
            PRIMARY KEY (source_key, tag_lower)
        )
        """
    )
    connection.execute(
        """
        CREATE INDEX IF NOT EXISTS note_tags_by_tag
            ON note_tags (tag_lower, source_key)
        """
    )


def _flatten_links(text: str) -> str:
    """Flatten inline Markdown links while respecting balanced parens, escapes, images, and YAML brackets."""
    out: list[str] = []
    i = 0
    n = len(text)
    while i < n:
        ch = text[i]
        if ch == "[" and (i == 0 or text[i - 1] != "!") and (i == 0 or text[i - 1] != "\\"):
            j = i + 1
            depth = 1
            while j < n and depth > 0:
                if text[j] == "\\" and j + 1 < n:
                    j += 2
                    continue
                if text[j] == "[":
                    depth += 1
                elif text[j] == "]":
                    depth -= 1
                    if depth == 0:
                        break
                j += 1
            if j < n and text[j] == "]" and j + 1 < n and text[j + 1] == "(":
                label_candidate = text[i + 1 : j]
                k = j + 2
                pdepth = 1
                while k < n and pdepth > 0:
                    if text[k] == "\\" and k + 1 < n:
                        k += 2
                        continue
                    if text[k] == "(":
                        pdepth += 1
                    elif text[k] == ")":
                        pdepth -= 1
                        if pdepth == 0:
                            break
                    k += 1
                if (
                    k < n
                    and text[k] == ")"
                    and not label_candidate.startswith('"')
                    and not label_candidate.startswith("'")
                ):
                    out.append(label_candidate)
                    i = k + 1
                    continue
        out.append(ch)
        i += 1
    return _REF_MD_LINK_RE.sub(lambda m: m.group(1), "".join(out))


def build_link_excerpt(
    content_bytes: bytes,
    line_starts: list[int],
    byte_start: int,
    byte_end: int,
    destination: str,
) -> tuple[str, int, int]:
    """Build a bounded UI-ready context excerpt and UTF-16 highlight offsets."""
    if not line_starts:
        return "", 0, 0
    line_index = max(0, bisect_right(line_starts, byte_start) - 1)
    line_start = line_starts[line_index]
    if line_index + 1 < len(line_starts):
        line_end = line_starts[line_index + 1]
    else:
        line_end = len(content_bytes)
    while line_end > line_start and content_bytes[line_end - 1 : line_end] in (b"\n", b"\r"):
        line_end -= 1

    safe_start = max(line_start, min(byte_start, line_end))
    safe_end = max(safe_start, min(byte_end, line_end))

    before_raw = content_bytes[line_start:safe_start].decode("utf-8", errors="replace")
    link_raw = content_bytes[safe_start:safe_end].decode("utf-8", errors="replace")
    after_raw = content_bytes[safe_end:line_end].decode("utf-8", errors="replace")

    flattened_link_raw = _flatten_links(link_raw)
    ref_match = _REF_MD_LINK_RE.fullmatch(link_raw)
    if flattened_link_raw != link_raw and ref_match is None:
        label = flattened_link_raw.strip() or destination
    elif ref_match is not None:
        label = ref_match.group(1).strip() or destination
    else:
        lead_ws = link_raw[: len(link_raw) - len(link_raw.lstrip())]
        trail_ws = link_raw[len(link_raw.rstrip()) :]
        stripped = link_raw.strip()
        if len(stripped) >= 2 and stripped[0] == stripped[-1] and stripped[0] in ('"', "'"):
            stripped = stripped[1:-1]
        before_raw = before_raw + lead_ws
        after_raw = trail_ws + after_raw
        label = stripped or destination

    before = _WS_RUN_RE.sub(" ", _flatten_links(before_raw))
    after = _WS_RUN_RE.sub(" ", _flatten_links(after_raw))
    before = _LEADING_BLOCK_PREFIX_RE.sub("", before.lstrip())
    after = after.rstrip()

    if len(before) > _EXCERPT_BEFORE_CHARS:
        before = "…" + before[-_EXCERPT_BEFORE_CHARS:].lstrip()
    if len(after) > _EXCERPT_AFTER_CHARS:
        after = after[:_EXCERPT_AFTER_CHARS].rstrip() + "…"

    excerpt = f"{before}{label}{after}"
    highlight_start = len(before.encode("utf-16-le")) // 2
    highlight_end = highlight_start + len(label.encode("utf-16-le")) // 2
    return excerpt, highlight_start, highlight_end
