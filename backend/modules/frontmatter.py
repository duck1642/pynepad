"""YAML frontmatter splitting, scalar extraction, and property metadata."""

import math
import re
from dataclasses import dataclass
from typing import Any, Literal

import yaml
from yaml.constructor import SafeConstructor

MetadataValueType = Literal["string", "number", "boolean", "date", "null"]

_DELIMITER_RE = re.compile(r"\A---[ \t]*\Z")
_STRING_TAG = "tag:yaml.org,2002:str"
_INT_TAG = "tag:yaml.org,2002:int"
_FLOAT_TAG = "tag:yaml.org,2002:float"
_BOOL_TAG = "tag:yaml.org,2002:bool"
_NULL_TAG = "tag:yaml.org,2002:null"
_TIMESTAMP_TAG = "tag:yaml.org,2002:timestamp"
_MAX_KEY_NODES = 4096
_MAX_YAML_DEPTH = 64
_MAX_ERROR_LENGTH = 200
_YAML_LOADER = getattr(yaml, "CSafeLoader", yaml.SafeLoader)
_SCALAR_CONSTRUCTOR = SafeConstructor()
_FULL_TAG_RE = re.compile(r"\A[\w/-]+\Z")
_HAS_LETTER_RE = re.compile(r"[^\W\d_]")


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


@dataclass(frozen=True, slots=True)
class FrontmatterProperty:
    key: str
    value_text: str
    value_type: MetadataValueType


@dataclass(frozen=True, slots=True)
class FrontmatterMetadata:
    properties: tuple[FrontmatterProperty, ...]
    tags: tuple[str, ...]
    error: str | None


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


def _record_error(error_out: list[str] | None, message: str) -> None:
    if error_out is not None and not error_out:
        error_out.append(message)


def _format_error(error: Exception) -> str:
    message = " ".join(str(error).split())
    if not message:
        message = error.__class__.__name__
    if len(message) > _MAX_ERROR_LENGTH:
        return message[: _MAX_ERROR_LENGTH - 3].rstrip() + "..."
    return message


def _walk_value(
    node: yaml.Node,
    seen_ids: set[int],
    key_node_ids: set[int],
    scalars: list[FrontmatterScalar] | None,
    depth: int,
    error_out: list[str] | None = None,
) -> bool:
    if depth > _MAX_YAML_DEPTH:
        _record_error(error_out, "Frontmatter YAML exceeds maximum nesting depth.")
        return False
    node_id = id(node)
    if node_id in seen_ids or node_id in key_node_ids:
        return True
    seen_ids.add(node_id)

    if isinstance(node, yaml.ScalarNode):
        if scalars is not None and node.tag == _STRING_TAG:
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
            _walk_value(item, seen_ids, key_node_ids, scalars, depth + 1, error_out)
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
            if canonical_key is None:
                _record_error(
                    error_out,
                    "Frontmatter contains an invalid or overly complex mapping key.",
                )
                return False
            if canonical_key in seen_keys:
                _record_error(
                    error_out,
                    "Frontmatter contains duplicate mapping keys.",
                )
                return False
            seen_keys.add(canonical_key)
            if not _walk_value(
                value_node, seen_ids, key_node_ids, scalars, depth + 1, error_out
            ):
                return False
        return True

    _record_error(error_out, "Frontmatter contains an unsupported YAML node.")
    return False


def _compose_frontmatter_root(
    inner_yaml: str,
) -> tuple[yaml.MappingNode | None, str | None]:
    loader = yaml.SafeLoader if inner_yaml.startswith("\ufeff") else _YAML_LOADER
    try:
        root = yaml.compose(inner_yaml, Loader=loader)
    except (yaml.YAMLError, RecursionError) as error:
        return None, _format_error(error)
    if root is None:
        return None, "Frontmatter is empty."
    if not isinstance(root, yaml.MappingNode):
        return None, "Frontmatter must be a YAML mapping."
    return root, None


def extract_frontmatter_string_scalars(
    inner_yaml: str,
) -> list[FrontmatterScalar] | None:
    """Parse YAML mapping and return string scalar values with char offsets.

    Returns None when YAML is invalid, non-mapping, empty, too deep, or has duplicate
    keys. Mapping keys (including key anchors reused as values) are ignored, and
    anchored nodes are visited once at definition.
    """
    root, error = _compose_frontmatter_root(inner_yaml)
    if error is not None or root is None:
        return None

    scalars: list[FrontmatterScalar] = []
    try:
        valid = _walk_value(root, set(), set(), scalars, 0)
    except RecursionError:
        return None
    if not valid:
        return None
    return scalars


def normalize_tag(raw: str) -> str | None:
    """Normalize and validate a frontmatter or inline Markdown tag name."""
    candidate = raw.strip()
    if candidate.startswith("#"):
        candidate = candidate[1:]
    if (
        not candidate
        or candidate.startswith("/")
        or candidate.endswith("/")
        or "//" in candidate
    ):
        return None
    if (
        _FULL_TAG_RE.match(candidate) is None
        or _HAS_LETTER_RE.search(candidate) is None
    ):
        return None
    return candidate


def append_unique_tag(tags: list[str], seen: set[str], raw_tag: str) -> None:
    """Append a normalized tag if its case-folded form has not been seen yet."""
    normalized = normalize_tag(raw_tag)
    if normalized is None:
        return
    key = normalized.casefold()
    if key in seen:
        return
    seen.add(key)
    tags.append(normalized)


def _extract_property_scalar(
    node: yaml.ScalarNode,
) -> tuple[str, MetadataValueType] | None:
    tag = node.tag
    try:
        if tag == _STRING_TAG:
            return node.value, "string"
        if tag == _INT_TAG:
            return str(_SCALAR_CONSTRUCTOR.construct_yaml_int(node)), "number"
        if tag == _FLOAT_TAG:
            return str(_SCALAR_CONSTRUCTOR.construct_yaml_float(node)), "number"
        if tag == _BOOL_TAG:
            value = _SCALAR_CONSTRUCTOR.construct_yaml_bool(node)
            return ("true" if value else "false"), "boolean"
        if tag == _NULL_TAG:
            _SCALAR_CONSTRUCTOR.construct_yaml_null(node)
            return "null", "null"
        if tag == _TIMESTAMP_TAG:
            timestamp = _SCALAR_CONSTRUCTOR.construct_yaml_timestamp(node)
            return timestamp.isoformat(), "date"
    except (ValueError, KeyError, IndexError, OverflowError, yaml.YAMLError):
        return None
    return None


def extract_frontmatter_metadata(inner_yaml: str) -> FrontmatterMetadata:
    """Extract top-level YAML scalar/list properties and tags with diagnostics."""
    root, error = _compose_frontmatter_root(inner_yaml)
    if error is not None or root is None:
        return FrontmatterMetadata((), (), error=error or "Invalid frontmatter YAML.")

    errors: list[str] = []
    try:
        valid = _walk_value(root, set(), set(), None, 0, error_out=errors)
    except RecursionError as exc:
        return FrontmatterMetadata((), (), error=_format_error(exc))
    if not valid:
        return FrontmatterMetadata(
            (), (), error=errors[0] if errors else "Invalid frontmatter YAML."
        )

    properties: list[FrontmatterProperty] = []
    tags: list[str] = []
    seen_tags: set[str] = set()
    for key_node, value_node in root.value:
        if not isinstance(key_node, yaml.ScalarNode) or key_node.tag != _STRING_TAG:
            continue
        key = key_node.value.strip()
        if not key:
            continue
        is_tag_key = key.casefold() in ("tag", "tags")

        if isinstance(value_node, yaml.ScalarNode):
            scalar = _extract_property_scalar(value_node)
            if scalar is None:
                continue
            value_text, value_type = scalar
            properties.append(FrontmatterProperty(key, value_text, value_type))
            if is_tag_key and value_type == "string":
                append_unique_tag(tags, seen_tags, value_text)
        elif isinstance(value_node, yaml.SequenceNode):
            for item in value_node.value:
                if not isinstance(item, yaml.ScalarNode):
                    continue
                scalar = _extract_property_scalar(item)
                if scalar is None:
                    continue
                value_text, value_type = scalar
                properties.append(FrontmatterProperty(key, value_text, value_type))
                if is_tag_key and value_type == "string":
                    append_unique_tag(tags, seen_tags, value_text)

    return FrontmatterMetadata(tuple(properties), tuple(tags), error=None)
