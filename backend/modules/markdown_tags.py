"""Inline Markdown #tag scanner."""

import re

from backend.modules.frontmatter import append_unique_tag

_TAG_BODY_RE = re.compile(r"[\w/-]+")
_FENCE_OPEN_RE = re.compile(r"^( {0,3})(`{3,}|~{3,})(.*)$")
_BACKTICK_RUN_RE = re.compile(r"`+")
_REF_LINK_DEF_RE = re.compile(r"^ {0,3}\[[^\]]+\]:\s*\S+")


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
                append_unique_tag(tags, seen, body_match.group(0))
                index = body_match.end()
                continue
        index += 1
    return False, None


def extract_markdown_tags(body: str) -> list[str]:
    """Extract deduplicated inline #tags from a Markdown body."""
    if "#" not in body:
        return []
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
        if "#" not in block and "<!--" not in block:
            return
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
