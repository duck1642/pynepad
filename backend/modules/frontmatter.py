"""YAML frontmatter splitting, scalar extraction, tags, and metadata queries."""

import math
import re
from dataclasses import dataclass
from typing import Any, Literal

import yaml
from yaml.constructor import SafeConstructor

MetadataValueType = Literal["string", "number", "boolean", "date", "null"]
MetadataOperator = Literal["eq", "contains", "exists"]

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
_MAX_QUERY_TERMS = 64
_YAML_LOADER = getattr(yaml, "CSafeLoader", yaml.SafeLoader)
_SCALAR_CONSTRUCTOR = SafeConstructor()
_TAG_BODY_RE = re.compile(r"[\w/-]+")
_FULL_TAG_RE = re.compile(r"\A[\w/-]+\Z")
_HAS_LETTER_RE = re.compile(r"[^\W\d_]")
_FENCE_OPEN_RE = re.compile(r"^( {0,3})(`{3,}|~{3,})(.*)$")
_BACKTICK_RUN_RE = re.compile(r"`+")
_REF_LINK_DEF_RE = re.compile(r"^ {0,3}\[[^\]]+\]:\s*\S+")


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


@dataclass(frozen=True, slots=True)
class MetadataCondition:
    key: str
    operator: MetadataOperator
    value: str


@dataclass(frozen=True, slots=True)
class ParsedMetadataQuery:
    conditions: tuple[MetadataCondition, ...]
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


def _normalize_tag(raw: str) -> str | None:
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


def _append_unique_tag(tags: list[str], seen: set[str], raw_tag: str) -> None:
    normalized = _normalize_tag(raw_tag)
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
                _append_unique_tag(tags, seen_tags, value_text)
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
                    _append_unique_tag(tags, seen_tags, value_text)

    return FrontmatterMetadata(tuple(properties), tuple(tags), error=None)


def _line_indent(line: str) -> int:
    indent = 0
    for ch in line:
        if ch == " ":
            indent += 1
        elif ch == "\t":
            indent += 4 - (indent % 4)
        else:
            break
    return indent


def _is_closing_fence(line: str, fence_char: str, fence_length: int) -> bool:
    stripped_indent = line.lstrip(" ")
    if len(line) - len(stripped_indent) > 3:
        return False
    count = 0
    while count < len(stripped_indent) and stripped_indent[count] == fence_char:
        count += 1
    if count < fence_length:
        return False
    return stripped_indent[count:].strip(" \t") == ""


def _is_ascii_alpha(ch: str) -> bool:
    return ("a" <= ch <= "z") or ("A" <= ch <= "Z")


def _skip_html_tag_or_autolink(
    text: str, start: int, failed_outside_quotes: set[int]
) -> int | None:
    length = len(text)
    pos = start + 1
    if pos >= length:
        return None

    ch = text[pos]
    # URI autolink: [A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*>
    if _is_ascii_alpha(ch):
        cursor = pos + 1
        limit = min(length, pos + 32)
        while cursor < limit:
            c = text[cursor]
            if _is_ascii_alpha(c) or ("0" <= c <= "9") or c in "+.-":
                cursor += 1
            else:
                break
        if cursor >= pos + 2 and cursor < length and text[cursor] == ":":
            cursor += 1
            while (
                cursor < length
                and text[cursor] not in ("<", ">")
                and not text[cursor].isspace()
            ):
                cursor += 1
            if cursor < length and text[cursor] == ">":
                return cursor + 1

    # Email autolink: [^\s@<>]+@[^\s@<>]+>
    cursor = pos
    while (
        cursor < length
        and text[cursor] not in ("<", ">", "@")
        and not text[cursor].isspace()
    ):
        cursor += 1
    if cursor > pos and cursor < length and text[cursor] == "@":
        domain_start = cursor + 1
        cursor = domain_start
        while (
            cursor < length
            and text[cursor] not in ("<", ">", "@")
            and not text[cursor].isspace()
        ):
            cursor += 1
        if cursor > domain_start and cursor < length and text[cursor] == ">":
            return cursor + 1

    # HTML tag: /?[A-Za-z][A-Za-z0-9-]*(?:\s+(?:"[^"]*"|'[^']*'|[^>"'])*)?\s*/?>
    cursor = pos
    if text[cursor] == "/":
        cursor += 1
    if cursor >= length or not _is_ascii_alpha(text[cursor]):
        return None
    cursor += 1
    while cursor < length and (
        _is_ascii_alpha(text[cursor])
        or ("0" <= text[cursor] <= "9")
        or text[cursor] == "-"
    ):
        cursor += 1
    if cursor >= length:
        return None
    if text[cursor] == ">":
        return cursor + 1
    if text[cursor] == "/":
        return (
            cursor + 2 if cursor + 1 < length and text[cursor + 1] == ">" else None
        )
    if not text[cursor].isspace():
        return None
    while cursor < length and text[cursor].isspace():
        cursor += 1

    visited: list[int] = []
    while cursor < length:
        if cursor in failed_outside_quotes:
            failed_outside_quotes.update(visited)
            return None
        current = text[cursor]
        if current == ">":
            return cursor + 1
        visited.append(cursor)
        if current in ('"', "'"):
            quote_end = text.find(current, cursor + 1)
            if quote_end == -1:
                failed_outside_quotes.update(visited)
                return None
            cursor = quote_end + 1
            continue
        cursor += 1
    failed_outside_quotes.update(visited)
    return None


def _build_suffix_rparens(text: str, start: int) -> list[int]:
    length = len(text)
    counts = [0] * (length - start + 1)
    running = 0
    for i in range(length - 1, start - 1, -1):
        if text[i] == ")":
            running += 1
        counts[i - start] = running
    return counts


def _skip_link_destination(
    text: str,
    paren_start: int,
    *,
    suffix_rparens: list[int],
    rparen_base: int,
    failed_open_parens: set[int],
    failed_angles: set[int],
) -> int | None:
    if paren_start in failed_open_parens:
        return None
    length = len(text)
    index = paren_start + 1
    while index < length and text[index] in (" ", "\t", "\n", "\r"):
        index += 1
    if index >= length:
        return None

    saw_space = False
    visited_angles: list[int] = []
    open_parens: list[int | None] = []

    if text[index] == "<":
        index += 1
        while index < length:
            if index in failed_angles:
                failed_angles.update(visited_angles)
                return None
            visited_angles.append(index)
            ch = text[index]
            if ch == "\\":
                index += 2
                continue
            if ch == "\n":
                failed_angles.update(visited_angles)
                return None
            if ch == ">":
                index += 1
                break
            index += 1
        else:
            failed_angles.update(visited_angles)
            return None
        ws_start = index
        while index < length and text[index] in (" ", "\t", "\n", "\r"):
            index += 1
        saw_space = index > ws_start
        if index < length and text[index] == ")":
            return index + 1
        if index >= length or text[index] not in ('"', "'", "("):
            failed_angles.update(visited_angles)
            return None
        open_parens.append(None)
    else:
        open_parens.append(paren_start)

    depth = 1
    title_quote: str | None = None
    seen_quote = False
    after_open = False
    while index < length:
        ch = text[index]
        if title_quote is not None:
            if ch == "\\":
                index += 2
                continue
            if ch == title_quote:
                title_quote = None
            index += 1
            continue
        if ch in ('"', "'") and not seen_quote:
            excess = depth - suffix_rparens[index - rparen_base]
            if excess > 0 and open_parens:
                failed_open_parens.update(
                    p for p in open_parens[:excess] if p is not None
                )
            seen_quote = True
        if ch == "\\":
            after_open = False
            index += 2
            saw_space = False
            continue
        if ch == "(":
            open_parens.append(index)
            after_open = True
            depth += 1
            saw_space = False
            if seen_quote and depth > suffix_rparens[index - rparen_base]:
                if visited_angles:
                    failed_angles.update(visited_angles)
                return None
        elif ch == ")":
            after_open = False
            if open_parens:
                open_parens.pop()
            depth -= 1
            if depth == 0:
                return index + 1
            saw_space = False
        elif ch in ('"', "'") and depth == 1 and saw_space:
            after_open = False
            title_quote = ch
            saw_space = False
        else:
            is_ws = ch in (" ", "\t", "\n", "\r")
            if after_open and not is_ws:
                if ch == "<" and open_parens:
                    open_parens[-1] = None
                after_open = False
            saw_space = is_ws
        index += 1

    if not seen_quote and open_parens:
        failed_open_parens.update(p for p in open_parens if p is not None)
    if visited_angles:
        failed_angles.update(visited_angles)
    return None


def _build_backtick_runs(text: str, start: int) -> dict[int, list[int]]:
    runs: dict[int, list[int]] = {}
    for match in _BACKTICK_RUN_RE.finditer(text, start):
        runs.setdefault(match.end() - match.start(), []).append(match.end())
    return runs


def _find_closing_backticks(
    backtick_runs: dict[int, list[int]],
    backtick_cursors: dict[int, int],
    start: int,
    tick_count: int,
) -> int:
    ends = backtick_runs.get(tick_count)
    if not ends:
        return -1
    cursor = backtick_cursors.get(tick_count, 0)
    while cursor < len(ends) and ends[cursor] <= start:
        cursor += 1
    backtick_cursors[tick_count] = cursor
    if cursor < len(ends):
        return ends[cursor]
    return -1


def _is_valid_tag_start(text: str, hash_index: int) -> bool:
    if hash_index == 0 or text[hash_index - 1].isspace():
        return True
    slash_count = 0
    cursor = hash_index - 1
    while cursor >= 0 and text[cursor] == "\\":
        slash_count += 1
        cursor -= 1
    if slash_count == 0 or slash_count % 2 == 1:
        return False
    return cursor < 0 or text[cursor].isspace()


def _scan_inline_tags(
    text: str, tags: list[str], seen: set[str]
) -> tuple[bool, int | None]:
    length = len(text)
    index = 0
    last_gt: int | None = None
    failed_outside_quotes: set[int] = set()
    last_rparen: int | None = None
    suffix_rparens: list[int] | None = None
    rparen_base = 0
    failed_open_parens: set[int] = set()
    failed_angles: set[int] = set()
    backtick_runs: dict[int, list[int]] | None = None
    backtick_cursors: dict[int, int] = {}

    while index < length:
        ch = text[index]
        if ch == "\\":
            index += 2
            continue
        if ch == "`":
            end = index
            while end < length and text[end] == "`":
                end += 1
            tick_count = end - index
            if backtick_runs is None:
                backtick_runs = _build_backtick_runs(text, end)
            close_end = _find_closing_backticks(
                backtick_runs, backtick_cursors, end, tick_count
            )
            index = close_end if close_end != -1 else end
            continue
        if ch == "<":
            if text.startswith("<!--", index):
                comment_end = text.find("-->", index + 4)
                if comment_end == -1:
                    return True, None
                index = comment_end + 3
                continue
            if last_gt is None:
                last_gt = text.rfind(">")
            if index >= last_gt:
                index += 1
                continue
            tag_end = _skip_html_tag_or_autolink(text, index, failed_outside_quotes)
            if tag_end is not None:
                index = tag_end
                continue
            index += 1
            continue
        if ch == "]" and index + 1 < length and text[index + 1] == "(":
            if last_rparen is None:
                last_rparen = text.rfind(")")
            if index + 1 >= last_rparen:
                index += 2
                continue
            if suffix_rparens is None:
                rparen_base = index + 1
                suffix_rparens = _build_suffix_rparens(text, rparen_base)
            dest_end = _skip_link_destination(
                text,
                index + 1,
                suffix_rparens=suffix_rparens,
                rparen_base=rparen_base,
                failed_open_parens=failed_open_parens,
                failed_angles=failed_angles,
            )
            index = dest_end if dest_end is not None else index + 2
            continue
        if ch == "#" and _is_valid_tag_start(text, index):
            body_match = _TAG_BODY_RE.match(text, index + 1)
            if body_match is not None:
                _append_unique_tag(tags, seen, body_match.group(0))
                index = body_match.end()
                continue
        index += 1
    return False, None


def extract_markdown_tags(body: str) -> list[str]:
    """Extract deduplicated inline #tags from a Markdown body."""
    normalized = body.replace("\r\n", "\n").replace("\r", "\n")
    lines = normalized.split("\n")
    tags: list[str] = []
    seen: set[str] = set()
    paragraph_lines: list[str] = []
    fence_char: str | None = None
    fence_length = 0
    in_indented_code = False
    in_html_comment = False
    prev_blank = True

    def flush_paragraph() -> None:
        nonlocal in_html_comment
        if not paragraph_lines:
            return
        block = "\n".join(paragraph_lines)
        paragraph_lines.clear()
        comment_open, _ = _scan_inline_tags(block, tags, seen)
        if comment_open:
            in_html_comment = True

    def consume_html_comment_line(line: str) -> None:
        nonlocal in_html_comment, prev_blank
        comment_end = line.find("-->")
        if comment_end == -1:
            return
        in_html_comment = False
        remainder = line[comment_end + 3 :]
        if remainder:
            # Preserve non-whitespace predecessor so `-->#tag` is ignored.
            paragraph_lines.append(">" + remainder)
        prev_blank = remainder.strip(" \t") == ""

    for line in lines:
        if in_html_comment:
            consume_html_comment_line(line)
            continue

        if fence_char is not None:
            if _is_closing_fence(line, fence_char, fence_length):
                fence_char = None
                fence_length = 0
                prev_blank = True
            continue

        is_blank = line.strip(" \t") == ""
        if is_blank:
            flush_paragraph()
            prev_blank = True
            continue

        fence_match = _FENCE_OPEN_RE.match(line)
        if fence_match is not None:
            marker = fence_match.group(2)
            info = fence_match.group(3)
            if marker[0] != "`" or "`" not in info:
                flush_paragraph()
                if in_html_comment:
                    consume_html_comment_line(line)
                    continue
                fence_char = marker[0]
                fence_length = len(marker)
                in_indented_code = False
                prev_blank = False
                continue

        indent = _line_indent(line)
        if (prev_blank or in_indented_code) and indent >= 4:
            flush_paragraph()
            in_indented_code = True
            prev_blank = False
            continue

        if _REF_LINK_DEF_RE.match(line) is not None:
            continue

        in_indented_code = False
        prev_blank = False
        paragraph_lines.append(line)

    flush_paragraph()
    return tags


def _tokenize_metadata_query(
    query: str,
) -> tuple[list[tuple[str, list[tuple[str, bool]]]], str | None]:
    tokens: list[tuple[str, list[tuple[str, bool]]]] = []
    length = len(query)
    index = 0
    while index < length:
        while index < length and query[index].isspace():
            index += 1
        if index >= length:
            break
        raw_start = index
        parts: list[tuple[str, bool]] = []
        buffer: list[str] = []
        quote: str | None = None
        while index < length:
            ch = query[index]
            if quote is not None:
                if ch == "\\" and index + 1 < length and query[index + 1] in (
                    quote,
                    "\\",
                ):
                    buffer.append(query[index + 1])
                    index += 2
                    continue
                if ch == quote:
                    parts.append(("".join(buffer), True))
                    buffer.clear()
                    quote = None
                    index += 1
                    continue
                buffer.append(ch)
                index += 1
                continue
            if ch.isspace():
                break
            if ch in ('"', "'"):
                if buffer:
                    parts.append(("".join(buffer), False))
                    buffer.clear()
                quote = ch
                index += 1
                continue
            buffer.append(ch)
            index += 1
        if quote is not None:
            return [], "Unclosed quote in metadata query."
        if buffer:
            parts.append(("".join(buffer), False))
        tokens.append((query[raw_start:index], parts))
    return tokens, None


def _split_first_operator(
    parts: list[tuple[str, bool]],
) -> tuple[str, str, list[tuple[str, bool]]] | None:
    left_chunks: list[str] = []
    for part_index, (text, is_quoted) in enumerate(parts):
        if is_quoted:
            left_chunks.append(text)
            continue
        for char_index, ch in enumerate(text):
            if ch in ("=", "~", ":"):
                left_chunks.append(text[:char_index])
                right_parts: list[tuple[str, bool]] = []
                if char_index + 1 < len(text):
                    right_parts.append((text[char_index + 1 :], False))
                right_parts.extend(parts[part_index + 1 :])
                return "".join(left_chunks), ch, right_parts
        left_chunks.append(text)
    return None


def parse_metadata_query(query: str) -> ParsedMetadataQuery:
    """Parse whitespace-separated metadata conditions and #tag filters."""
    if not isinstance(query, str):
        raise TypeError("query must be a string")
    if not query.strip():
        return ParsedMetadataQuery((), (), None)

    tokens, tokenize_error = _tokenize_metadata_query(query)
    if tokenize_error is not None:
        return ParsedMetadataQuery((), (), error=tokenize_error)

    conditions: list[MetadataCondition] = []
    tags: list[str] = []
    seen_tags: set[str] = set()

    for raw_token, parts in tokens:
        if parts and not parts[0][1] and parts[0][0].startswith("#"):
            if any(is_quoted for _, is_quoted in parts):
                return ParsedMetadataQuery(
                    (), (), error=f"Invalid tag filter: {raw_token!r}"
                )
            normalized = _normalize_tag(raw_token)
            if normalized is None:
                return ParsedMetadataQuery(
                    (), (), error=f"Invalid tag filter: {raw_token!r}"
                )
            key = normalized.casefold()
            if key not in seen_tags:
                seen_tags.add(key)
                tags.append(normalized)
                if len(conditions) + len(tags) > _MAX_QUERY_TERMS:
                    return ParsedMetadataQuery(
                        (),
                        (),
                        error=(
                            f"Metadata query exceeds maximum of "
                            f"{_MAX_QUERY_TERMS} filter terms."
                        ),
                    )
            continue

        split = _split_first_operator(parts)
        if split is None:
            return ParsedMetadataQuery(
                (),
                (),
                error=f"Unrecognized metadata query term: {raw_token!r}",
            )
        raw_key, operator, right_parts = split
        key = raw_key.strip()
        right_value = "".join(text for text, _ in right_parts)

        if operator == ":":
            if key.casefold() == "has":
                target_key = right_value.strip()
                if not target_key:
                    return ParsedMetadataQuery(
                        (),
                        (),
                        error=f"Missing property key in {raw_token!r}",
                    )
                conditions.append(MetadataCondition(target_key, "exists", ""))
                if len(conditions) + len(tags) > _MAX_QUERY_TERMS:
                    return ParsedMetadataQuery(
                        (),
                        (),
                        error=(
                            f"Metadata query exceeds maximum of "
                            f"{_MAX_QUERY_TERMS} filter terms."
                        ),
                    )
                continue
            is_unquoted_star = (
                len(right_parts) == 1
                and not right_parts[0][1]
                and right_parts[0][0] == "*"
            )
            if is_unquoted_star:
                if not key:
                    return ParsedMetadataQuery(
                        (),
                        (),
                        error=f"Missing property key in {raw_token!r}",
                    )
                conditions.append(MetadataCondition(key, "exists", ""))
                if len(conditions) + len(tags) > _MAX_QUERY_TERMS:
                    return ParsedMetadataQuery(
                        (),
                        (),
                        error=(
                            f"Metadata query exceeds maximum of "
                            f"{_MAX_QUERY_TERMS} filter terms."
                        ),
                    )
                continue
            return ParsedMetadataQuery(
                (),
                (),
                error=f"Unsupported metadata operator in {raw_token!r}",
            )

        if not key:
            return ParsedMetadataQuery(
                (), (), error=f"Missing property key in {raw_token!r}"
            )
        if not right_value.strip():
            return ParsedMetadataQuery(
                (), (), error=f"Missing value in {raw_token!r}"
            )
        condition_op: Literal["eq", "contains"] = (
            "eq" if operator == "=" else "contains"
        )
        conditions.append(MetadataCondition(key, condition_op, right_value))
        if len(conditions) + len(tags) > _MAX_QUERY_TERMS:
            return ParsedMetadataQuery(
                (),
                (),
                error=(
                    f"Metadata query exceeds maximum of "
                    f"{_MAX_QUERY_TERMS} filter terms."
                ),
            )

    return ParsedMetadataQuery(tuple(conditions), tuple(tags), error=None)
