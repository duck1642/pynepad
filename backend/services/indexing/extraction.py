"""Link extraction, line/column mapping, and reconcile-time link resolution."""

import importlib
import ntpath
import posixpath
import re
from bisect import bisect_right
from collections.abc import Callable
from pathlib import Path
from urllib.parse import unquote, urlsplit

from backend.modules.frontmatter import (
    extract_frontmatter_string_scalars,
    split_frontmatter,
)
from backend.modules.notes import resolve_note_link
from backend.services.index_schema import INDEX_SCHEMA_VERSION
from backend.services.indexing.scanner import path_key

LINK_EXTRACTOR_VERSION = 2
_LEADING_WS_RE = re.compile(r"^[ \t]+")
_YAML_PROPERTY_PREFIX_RE = re.compile(
    r"\A(?:(?:&[^\s,\[\]{}]+|!<[^>]*>|![^\s,\[\]{}]*)[ \t\r\n]+)+"
)


def _load_link_extractor() -> Callable[[str], list[tuple[str, int, int]]]:
    """Load only a link extractor new enough to build the current index schema."""
    try:
        _markdown_links = importlib.import_module("backend.services._markdown_links")
    except ImportError as error:
        raise RuntimeError(
            "The Markdown link extension is not built. Rebuild it with "
            "`maturin develop --release --locked` before indexing this workspace."
        ) from error

    version = getattr(_markdown_links, "EXTRACTOR_VERSION", 0)
    extract_links = getattr(_markdown_links, "extract_links", None)
    if (
        not isinstance(version, int)
        or version < LINK_EXTRACTOR_VERSION
        or not callable(extract_links)
    ):
        raise RuntimeError(
            "The Markdown link extension is outdated and cannot safely update "
            f"index schema v{INDEX_SCHEMA_VERSION}. Rebuild it with "
            "`maturin develop --release --locked` before indexing this workspace."
        )
    return extract_links


def extract_links(markdown: str) -> list[tuple[str, int, int]]:
    """Return normalized link destinations and source byte ranges."""
    extractor = _load_link_extractor()
    split = split_frontmatter(markdown)
    if split is None:
        return extractor(markdown)

    body_byte_offset = len(markdown[: split.body_start_char].encode("utf-8"))
    frontmatter_links: list[tuple[str, int, int]] = []
    scalars = extract_frontmatter_string_scalars(split.inner_yaml)
    if scalars is not None:
        last_fm_start = -1
        for scalar in scalars:
            leading_match = _LEADING_WS_RE.match(scalar.value)
            leading_ws = leading_match.group(0) if leading_match else ""
            strip_leading = len(leading_ws) >= 4 or "\t" in leading_ws
            strip_offset = len(leading_ws) if strip_leading else 0
            scalar_text = (
                scalar.value[strip_offset:] if strip_leading else scalar.value
            )
            scalar_links = extractor(scalar_text)
            if not scalar_links:
                continue

            node_start_char = split.inner_start_char + scalar.start_char
            node_end_char = split.inner_start_char + scalar.end_char
            node_byte_start = len(markdown[:node_start_char].encode("utf-8"))
            node_byte_end = len(markdown[:node_end_char].encode("utf-8"))
            quote_offset = 1 if scalar.style in ('"', "'") else 0
            raw_node_text = markdown[node_start_char:node_end_char]
            prefix_match = _YAML_PROPERTY_PREFIX_RE.match(raw_node_text)
            if prefix_match is not None and prefix_match.end() < len(raw_node_text):
                prefix_text = prefix_match.group(0)
                token_byte_start = node_byte_start + len(
                    prefix_text.encode("utf-8")
                )
                raw_node_bytes = raw_node_text[prefix_match.end() :].encode("utf-8")
            else:
                token_byte_start = node_byte_start
                raw_node_bytes = raw_node_text.encode("utf-8")
            exact_raw = (
                scalar.style in ("", '"', "'")
                and len(raw_node_bytes) >= 2 * quote_offset
                and raw_node_bytes[
                    quote_offset : len(raw_node_bytes) - quote_offset
                ]
                == scalar.value.encode("utf-8")
            )

            for destination, link_start, link_end in scalar_links:
                raw_start = (
                    token_byte_start + quote_offset + strip_offset + link_start
                )
                byte_start = min(
                    raw_start,
                    max(token_byte_start, node_byte_end - 1),
                )
                if byte_start <= last_fm_start:
                    byte_start = last_fm_start + 1
                if byte_start >= body_byte_offset:
                    continue
                last_fm_start = byte_start

                span_end = byte_start + (link_end - link_start)
                candidate_end = (
                    span_end if exact_raw else max(node_byte_end, span_end)
                )
                byte_end = max(
                    byte_start + 1,
                    min(body_byte_offset, candidate_end),
                )
                frontmatter_links.append((destination, byte_start, byte_end))

    body_links = [
        (destination, start + body_byte_offset, end + body_byte_offset)
        for destination, start, end in extractor(
            markdown[split.body_start_char :]
        )
    ]
    return frontmatter_links + body_links


def line_starts(source: bytes) -> list[int]:
    """Return the starting byte offset of each line in source."""
    starts = [0]
    pos = source.find(b"\n")
    while pos != -1:
        pos += 1
        starts.append(pos)
        pos = source.find(b"\n", pos)
    return starts


def line_column(
    source: bytes, starts: list[int], byte_offset: int
) -> tuple[int, int]:
    """Return 1-based (line, utf16_column) for byte_offset."""
    line_index = bisect_right(starts, byte_offset) - 1
    line_start = starts[line_index]
    prefix = source[line_start:byte_offset].decode("utf-8", errors="replace")
    utf16_units = len(prefix.encode("utf-16-le")) // 2
    return line_index + 1, utf16_units + 1


def resolve_link_for_reconcile(
    root: Path,
    relative: str,
    href: str,
    known_notes: dict[str, str],
    known_dirs: set[str],
) -> tuple[str, str]:
    """Fast-resolve relative Markdown links against pre-scanned workspace maps."""
    if isinstance(href, str) and href:
        parts = urlsplit(href)
        if not (parts.scheme or parts.netloc or parts.query):
            decoded = unquote(parts.path)
            if not (
                "\\" in decoded
                or "\x00" in decoded
                or ":" in decoded
                or decoded.startswith("/")
            ):
                if not decoded:
                    return relative, unquote(parts.fragment)
                source_parent = posixpath.dirname(relative)
                current_parts = source_parent.split("/") if source_parent else []
                safe = True
                raw_parts = decoded.split("/")
                last_index = len(raw_parts) - 1
                for idx, part in enumerate(raw_parts):
                    if part in ("", "."):
                        continue
                    if part == "..":
                        if not current_parts:
                            safe = False
                            break
                        current_parts.pop()
                        continue
                    if ntpath.isreserved(part):
                        safe = False
                        break
                    current_parts.append(part)
                    if idx < last_index:
                        dir_key = path_key("/".join(current_parts))
                        if dir_key not in known_dirs:
                            safe = False
                            break
                if safe and current_parts:
                    matched = known_notes.get(path_key("/".join(current_parts)))
                    if matched is not None:
                        return matched, unquote(parts.fragment)
    return resolve_note_link(root, relative, href)
