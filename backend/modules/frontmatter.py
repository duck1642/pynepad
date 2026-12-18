"""YAML frontmatter splitting and string scalar extraction."""

import math
import re
from dataclasses import dataclass
from typing import Any

import yaml
from yaml.constructor import SafeConstructor

_DELIMITER_RE = re.compile(r"\A---[ \t]*\Z")
_STRING_TAG = "tag:yaml.org,2002:str"
_MAX_KEY_NODES = 4096
_MAX_YAML_DEPTH = 64
_YAML_LOADER = getattr(yaml, "CSafeLoader", yaml.SafeLoader)
_SCALAR_CONSTRUCTOR = SafeConstructor()


@dataclass(frozen=True, slots=True)
class FrontmatterSplit:
    inner_yaml: str
    inner_start_char: int
    body_start_char: int


@dataclass(frozen=True, slots=True)
class FrontmatterScalar:
    value: str
    start_char: int
    end_char: int
    style: str


def _next_line_break(text: str, start: int) -> tuple[int, int]:
    lf = text.find("\n", start)
    if lf == -1:
        return len(text), len(text)
    line_end = lf - 1 if lf > start and text[lf - 1] == "\r" else lf
    return line_end, lf + 1


def split_frontmatter(text: str) -> FrontmatterSplit | None:
    """Split optional YAML frontmatter from Markdown body with frontend parity."""
    block_from = 1 if text.startswith("\ufeff") else 0
    first_line_end, first_next_start = _next_line_break(text, block_from)
    if first_next_start == first_line_end and first_line_end == len(text):
        return None
    open_line = text[block_from:first_line_end]
    if _DELIMITER_RE.match(open_line) is None:
        return None

    cursor = first_next_start
    close_from = -1
    body_start = 0

    while cursor <= len(text):
        line_end, next_start = _next_line_break(text, cursor)
        line = text[cursor:line_end]
        if _DELIMITER_RE.match(line) is not None:
            close_from = cursor
            body_start = next_start
            break
        if next_start == cursor:
            break
        cursor = next_start

    if close_from == -1:
        return None

    inner_yaml = text[first_next_start:close_from]
    if inner_yaml.endswith("\r\n"):
        inner_yaml = inner_yaml[:-2]
    elif inner_yaml.endswith("\n"):
        inner_yaml = inner_yaml[:-1]

    return FrontmatterSplit(
        inner_yaml=inner_yaml,
        inner_start_char=first_next_start,
        body_start_char=body_start,
    )


def _canonical_scalar_key(node: yaml.ScalarNode) -> tuple[Any, ...] | None:
    tag = node.tag
    try:
        if tag == "tag:yaml.org,2002:int":
            return ("int", _SCALAR_CONSTRUCTOR.construct_yaml_int(node))
        if tag == "tag:yaml.org,2002:float":
            value = _SCALAR_CONSTRUCTOR.construct_yaml_float(node)
            return ("float", "nan" if math.isnan(value) else value)
        if tag == "tag:yaml.org,2002:bool":
            return ("bool", _SCALAR_CONSTRUCTOR.construct_yaml_bool(node))
        if tag == "tag:yaml.org,2002:null":
            _SCALAR_CONSTRUCTOR.construct_yaml_null(node)
            return ("null", None)
    except (ValueError, KeyError, IndexError, OverflowError, yaml.YAMLError):
        return None
    return ("scalar", tag, node.value)


def _canonical_key(
    node: yaml.Node,
    active: set[int],
    remaining: list[int],
    depth: int,
    key_node_ids: set[int],
) -> tuple[Any, ...] | None:
    if depth > _MAX_YAML_DEPTH:
        return None
    remaining[0] -= 1
    if remaining[0] < 0:
        return None
    node_id = id(node)
    key_node_ids.add(node_id)
    if isinstance(node, yaml.ScalarNode):
        return _canonical_scalar_key(node)
    if node_id in active:
        return None
    active.add(node_id)
    try:
        if isinstance(node, yaml.SequenceNode):
            items: list[tuple[Any, ...]] = []
            for item in node.value:
                canonical_item = _canonical_key(
                    item, active, remaining, depth + 1, key_node_ids
                )
                if canonical_item is None:
                    return None
                items.append(canonical_item)
            return ("seq", node.tag, tuple(items))
        if isinstance(node, yaml.MappingNode):
            seen_keys: set[tuple[Any, ...]] = set()
            pairs: list[tuple[tuple[Any, ...], tuple[Any, ...]]] = []
            for key_node, value_node in node.value:
                canonical_k = _canonical_key(
                    key_node, active, remaining, depth + 1, key_node_ids
                )
                if canonical_k is None or canonical_k in seen_keys:
                    return None
                seen_keys.add(canonical_k)
                canonical_v = _canonical_key(
                    value_node, active, remaining, depth + 1, key_node_ids
                )
                if canonical_v is None:
                    return None
                pairs.append((canonical_k, canonical_v))
            return ("map", node.tag, frozenset(pairs))
        return None
    finally:
        active.remove(node_id)


def _walk_value(
    node: yaml.Node,
    seen_ids: set[int],
    key_node_ids: set[int],
    scalars: list[FrontmatterScalar],
    depth: int,
) -> bool:
    if depth > _MAX_YAML_DEPTH:
        return False
    node_id = id(node)
    if node_id in seen_ids or node_id in key_node_ids:
        return True
    seen_ids.add(node_id)

    if isinstance(node, yaml.ScalarNode):
        if node.tag == _STRING_TAG:
            scalars.append(
                FrontmatterScalar(
                    value=node.value,
                    start_char=node.start_mark.index,
                    end_char=node.end_mark.index,
                    style=node.style or "",
                )
            )
        return True

    if isinstance(node, yaml.SequenceNode):
        return all(
            _walk_value(item, seen_ids, key_node_ids, scalars, depth + 1)
            for item in node.value
        )

    if isinstance(node, yaml.MappingNode):
        seen_keys: set[tuple[Any, ...]] = set()
        for key_node, value_node in node.value:
            if isinstance(key_node, yaml.ScalarNode):
                key_node_ids.add(id(key_node))
                canonical_key = _canonical_scalar_key(key_node)
            else:
                canonical_key = _canonical_key(
                    key_node, set(), [_MAX_KEY_NODES], depth + 1, key_node_ids
                )
            if canonical_key is None or canonical_key in seen_keys:
                return False
            seen_keys.add(canonical_key)
            if not _walk_value(
                value_node, seen_ids, key_node_ids, scalars, depth + 1
            ):
                return False
        return True

    return False


def extract_frontmatter_string_scalars(
    inner_yaml: str,
) -> list[FrontmatterScalar] | None:
    """Parse YAML mapping and return string scalar values with char offsets.

    Returns None when YAML is invalid, non-mapping, empty, too deep, or has duplicate
    keys. Mapping keys (including key anchors reused as values) are ignored, and
    anchored nodes are visited once at definition.
    """
    loader = yaml.SafeLoader if inner_yaml.startswith("\ufeff") else _YAML_LOADER
    try:
        root = yaml.compose(inner_yaml, Loader=loader)
    except (yaml.YAMLError, RecursionError):
        return None
    if not isinstance(root, yaml.MappingNode):
        return None

    scalars: list[FrontmatterScalar] = []
    try:
        valid = _walk_value(root, set(), set(), scalars, 0)
    except RecursionError:
        return None
    if not valid:
        return None
    return scalars
