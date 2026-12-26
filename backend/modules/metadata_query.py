"""Metadata query tokenizer and parser."""

from dataclasses import dataclass
from typing import Literal

from backend.modules.frontmatter import normalize_tag

MetadataOperator = Literal["eq", "contains", "exists"]

_MAX_QUERY_TERMS = 64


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
            normalized = normalize_tag(raw_token)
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
