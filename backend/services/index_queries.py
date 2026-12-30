"""Read-only SQLite query functions for the workspace index."""

import sqlite3
from collections.abc import Callable

from backend.modules.metadata_query import parse_metadata_query
from backend.services.index_schema import (
    LinkResult,
    MetadataFacetsResult,
    MetadataMalformedNote,
    MetadataNoteMatch,
    MetadataPropertyItem,
    MetadataPropertyKeyFacet,
    MetadataQueryResult,
    MetadataTagFacet,
    empty_metadata_query,
    escape_like,
)


def _result_from_row(row: sqlite3.Row, *, resolved: bool) -> LinkResult:
    target = row["target"]
    return {
        "source": row["source"],
        "target": target,
        "fragment": row["fragment"],
        "destination": row["destination"],
        "line": int(row["line"]),
        "column": int(row["column_number"]),
        "byte_start": int(row["byte_start"]),
        "byte_end": int(row["byte_end"]),
        "resolved": resolved,
        "excerpt": str(row["excerpt"]),
        "highlight_start": int(row["highlight_start"]),
        "highlight_end": int(row["highlight_end"]),
    }


def query_outgoing(
    connection: sqlite3.Connection,
    source_path: str,
    *,
    path_key: Callable[[str], str],
    is_ready: Callable[[], bool],
    is_hidden: Callable[[str, bool], bool],
    note_exists: Callable[[str], bool],
) -> list[LinkResult]:
    """Return visible Markdown note links from one saved note."""
    rows = connection.execute(
        """
        SELECT source, target, fragment, destination, line,
               column_number, byte_start, byte_end,
               excerpt, highlight_start, highlight_end
        FROM links
        WHERE source_key = ?
        ORDER BY line, column_number, byte_start
        """,
        (path_key(source_path),),
    ).fetchall()
    if not is_ready():
        return []
    results = [
        _result_from_row(row, resolved=note_exists(row["target"]))
        for row in rows
        if not is_hidden(row["target"], False)
    ]
    return results if is_ready() else []


def query_backlinks(
    connection: sqlite3.Connection,
    target_path: str,
    *,
    path_key: Callable[[str], str],
    is_ready: Callable[[], bool],
    is_hidden: Callable[[str, bool], bool],
    note_exists: Callable[[str], bool],
    existing_note_sources: Callable[[set[str]], set[str]],
) -> list[LinkResult]:
    """Return visible incoming links for an existing note."""
    rows = connection.execute(
        """
        SELECT source, target, fragment, destination, line,
               column_number, byte_start, byte_end,
               excerpt, highlight_start, highlight_end
        FROM links
        WHERE target_key = ?
        ORDER BY source COLLATE NOCASE, line, column_number, byte_start
        """,
        (path_key(target_path),),
    ).fetchall()
    if not is_ready() or is_hidden(target_path, False) or not note_exists(target_path):
        return []
    visible_sources = {
        row["source"] for row in rows if not is_hidden(row["source"], False)
    }
    existing_sources = existing_note_sources(visible_sources)
    results = [
        _result_from_row(row, resolved=True)
        for row in rows
        if row["source"] in existing_sources
    ]
    return results if is_ready() else []


def query_unresolved(
    connection: sqlite3.Connection,
    source_path: str | None = None,
    *,
    path_key: Callable[[str], str],
    is_ready: Callable[[], bool],
    is_hidden: Callable[[str, bool], bool],
    note_exists: Callable[[str], bool],
    existing_note_sources: Callable[[set[str]], set[str]] | None = None,
) -> list[LinkResult]:
    """Return visible links whose Markdown note targets are currently missing."""
    if source_path is None:
        sql = """
            SELECT source, target, fragment, destination, line,
                   column_number, byte_start, byte_end,
                   excerpt, highlight_start, highlight_end
            FROM links ORDER BY source COLLATE NOCASE, line, column_number,
                byte_start
        """
        parameters: tuple[str, ...] = ()
    else:
        sql = """
            SELECT source, target, fragment, destination, line,
                   column_number, byte_start, byte_end,
                   excerpt, highlight_start, highlight_end
            FROM links WHERE source_key = ?
            ORDER BY line, column_number, byte_start
        """
        parameters = (path_key(source_path),)
    rows = connection.execute(sql, parameters).fetchall()
    if not is_ready():
        return []

    unresolved_rows: list[LinkResult] = []
    visible_paths: dict[str, bool] = {}

    def is_visible(path: str) -> bool:
        if path not in visible_paths:
            visible_paths[path] = not is_hidden(path, False)
        return visible_paths[path]

    if existing_note_sources is not None:
        visible_rows: list[sqlite3.Row] = []
        candidates: set[str] = set()
        for row in rows:
            row_source = row["source"]
            row_target = row["target"]
            if is_visible(row_source) and is_visible(row_target):
                candidates.add(row_source)
                candidates.add(row_target)
                visible_rows.append(row)
        existing_set = existing_note_sources(candidates)
        for row in visible_rows:
            if row["source"] in existing_set and row["target"] not in existing_set:
                unresolved_rows.append(_result_from_row(row, resolved=False))
        return unresolved_rows if is_ready() else []

    existing_paths: dict[str, bool] = {}

    def exists(path: str) -> bool:
        if path not in existing_paths:
            existing_paths[path] = note_exists(path)
        return existing_paths[path]

    for row in rows:
        row_target = row["target"]
        row_source = row["source"]
        if is_visible(row_source) and is_visible(row_target):
            if exists(row_source) and not exists(row_target):
                unresolved_rows.append(_result_from_row(row, resolved=False))
    return unresolved_rows if is_ready() else []


def query_metadata(
    connection: sqlite3.Connection,
    query: str,
    *,
    limit: int = 200,
    is_ready: Callable[[], bool],
    is_hidden: Callable[[str, bool], bool],
    note_exists: Callable[[str], bool],
) -> MetadataQueryResult:
    """Query indexed note properties and tags using AND-combined filters."""
    if not isinstance(query, str):
        raise TypeError("query must be a string")
    if not isinstance(limit, int) or isinstance(limit, bool) or limit < 0:
        raise ValueError("limit must be a non-negative integer")

    parsed = parse_metadata_query(query)
    if parsed.error is not None:
        ready = is_ready()
        return {
            "ready": ready,
            "results": [],
            "total": 0,
            "truncated": False,
            "error": parsed.error if ready else None,
            "malformed_notes": [],
        }

    clauses: list[str] = []
    parameters: list[str] = []
    for condition in parsed.conditions:
        key_lower = condition.key.casefold()
        if condition.operator == "exists":
            clauses.append(
                "EXISTS (SELECT 1 FROM note_properties p "
                "WHERE p.source_key = n.path_key AND p.prop_key_lower = ?)"
            )
            parameters.append(key_lower)
        elif condition.operator == "eq":
            clauses.append(
                "EXISTS (SELECT 1 FROM note_properties p "
                "WHERE p.source_key = n.path_key "
                "AND p.prop_key_lower = ? AND p.value_lower = ?)"
            )
            parameters.extend((key_lower, condition.value.casefold()))
        elif condition.operator == "contains":
            pattern = f"%{escape_like(condition.value.casefold())}%"
            clauses.append(
                "EXISTS (SELECT 1 FROM note_properties p "
                "WHERE p.source_key = n.path_key "
                "AND p.prop_key_lower = ? "
                "AND p.value_lower LIKE ? ESCAPE '\\')"
            )
            parameters.extend((key_lower, pattern))

    for tag in parsed.tags:
        tag_lower = tag.casefold()
        prefix_pattern = f"{escape_like(tag_lower)}/%"
        clauses.append(
            "EXISTS (SELECT 1 FROM note_tags t "
            "WHERE t.source_key = n.path_key "
            "AND (t.tag_lower = ? OR t.tag_lower LIKE ? ESCAPE '\\'))"
        )
        parameters.extend((tag_lower, prefix_pattern))

    where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    started_tx = not connection.in_transaction
    if started_tx:
        connection.execute("BEGIN")
    try:
        candidate_rows = connection.execute(
            f"""
            SELECT n.path_key, n.path
            FROM notes n
            {where_sql}
            ORDER BY n.path COLLATE NOCASE, n.path
            """,
            parameters,
        ).fetchall()
        malformed_rows = connection.execute(
            """
            SELECT path, frontmatter_error
            FROM notes
            WHERE frontmatter_error IS NOT NULL
            ORDER BY path COLLATE NOCASE, path
            """
        ).fetchall()

        if not is_ready():
            return empty_metadata_query(ready=False)

        visible_paths: dict[str, bool] = {}
        existing_paths: dict[str, bool] = {}

        def is_visible_existing(path: str) -> bool:
            if path not in visible_paths:
                visible_paths[path] = not is_hidden(path, False)
            if not visible_paths[path]:
                return False
            if path not in existing_paths:
                existing_paths[path] = note_exists(path)
            return existing_paths[path]

        visible_matches = [
            (row["path_key"], row["path"])
            for row in candidate_rows
            if is_visible_existing(row["path"])
        ]
        malformed_notes: list[MetadataMalformedNote] = [
            {"path": row["path"], "error": row["frontmatter_error"]}
            for row in malformed_rows
            if is_visible_existing(row["path"])
        ]

        total = len(visible_matches)
        truncated = total > limit
        page = visible_matches[:limit]
        properties_by_source: dict[str, list[MetadataPropertyItem]] = {}
        tags_by_source: dict[str, list[str]] = {}

        if page:
            page_keys = [source_key for source_key, _ in page]
            for start in range(0, len(page_keys), 500):
                chunk = page_keys[start : start + 500]
                placeholders = ",".join("?" for _ in chunk)
                prop_rows = connection.execute(
                    f"""
                    SELECT source_key, prop_key, value_text, value_type
                    FROM note_properties
                    WHERE source_key IN ({placeholders})
                    ORDER BY rowid
                    """,
                    chunk,
                ).fetchall()
                for row in prop_rows:
                    properties_by_source.setdefault(row["source_key"], []).append(
                        {
                            "key": row["prop_key"],
                            "value": row["value_text"],
                            "type": row["value_type"],
                        }
                    )
                tag_rows = connection.execute(
                    f"""
                    SELECT source_key, tag
                    FROM note_tags
                    WHERE source_key IN ({placeholders})
                    ORDER BY tag COLLATE NOCASE, tag
                    """,
                    chunk,
                ).fetchall()
                for row in tag_rows:
                    tags_by_source.setdefault(row["source_key"], []).append(row["tag"])
    finally:
        if started_tx and connection.in_transaction:
            connection.rollback()

    if not is_ready():
        return empty_metadata_query(ready=False)

    results: list[MetadataNoteMatch] = [
        {
            "path": path,
            "properties": properties_by_source.get(source_key, []),
            "tags": tags_by_source.get(source_key, []),
        }
        for source_key, path in page
    ]
    return {
        "ready": True,
        "results": results,
        "total": total,
        "truncated": truncated,
        "error": None,
        "malformed_notes": malformed_notes,
    }


def query_metadata_facets(
    connection: sqlite3.Connection,
    *,
    is_ready: Callable[[], bool],
    is_hidden: Callable[[str, bool], bool],
    note_exists: Callable[[str], bool],
) -> MetadataFacetsResult:
    """Return distinct visible property key and tag counts across indexed notes."""
    prop_rows = connection.execute(
        """
        SELECT source_key, source, prop_key, prop_key_lower
        FROM note_properties
        ORDER BY prop_key COLLATE NOCASE, prop_key
        """
    ).fetchall()
    tag_rows = connection.execute(
        """
        SELECT source_key, source, tag, tag_lower
        FROM note_tags
        ORDER BY tag COLLATE NOCASE, tag
        """
    ).fetchall()
    malformed_rows = connection.execute(
        """
        SELECT path, frontmatter_error
        FROM notes
        WHERE frontmatter_error IS NOT NULL
        ORDER BY path COLLATE NOCASE, path
        """
    ).fetchall()

    if not is_ready():
        return {
            "ready": False,
            "property_keys": [],
            "tags": [],
            "malformed_notes": [],
        }

    visible_paths: dict[str, bool] = {}
    existing_paths: dict[str, bool] = {}

    def is_visible_existing(path: str) -> bool:
        if path not in visible_paths:
            visible_paths[path] = not is_hidden(path, False)
        if not visible_paths[path]:
            return False
        if path not in existing_paths:
            existing_paths[path] = note_exists(path)
        return existing_paths[path]

    key_sources: dict[str, set[str]] = {}
    key_labels: dict[str, str] = {}
    for row in prop_rows:
        if not is_visible_existing(row["source"]):
            continue
        key_lower = row["prop_key_lower"]
        key_labels.setdefault(key_lower, row["prop_key"])
        key_sources.setdefault(key_lower, set()).add(row["source_key"])

    tag_sources: dict[str, set[str]] = {}
    tag_labels: dict[str, str] = {}
    for row in tag_rows:
        if not is_visible_existing(row["source"]):
            continue
        tag_lower = row["tag_lower"]
        tag_labels.setdefault(tag_lower, row["tag"])
        tag_sources.setdefault(tag_lower, set()).add(row["source_key"])

    malformed_notes: list[MetadataMalformedNote] = [
        {"path": row["path"], "error": row["frontmatter_error"]}
        for row in malformed_rows
        if is_visible_existing(row["path"])
    ]

    if not is_ready():
        return {
            "ready": False,
            "property_keys": [],
            "tags": [],
            "malformed_notes": [],
        }

    property_keys: list[MetadataPropertyKeyFacet] = [
        {"key": key_labels[key_lower], "count": len(sources)}
        for key_lower, sources in sorted(
            key_sources.items(),
            key=lambda item: (
                -len(item[1]),
                key_labels[item[0]].casefold(),
                key_labels[item[0]],
            ),
        )
    ]
    tags: list[MetadataTagFacet] = [
        {"tag": tag_labels[tag_lower], "count": len(sources)}
        for tag_lower, sources in sorted(
            tag_sources.items(),
            key=lambda item: (
                -len(item[1]),
                tag_labels[item[0]].casefold(),
                tag_labels[item[0]],
            ),
        )
    ]
    return {
        "ready": True,
        "property_keys": property_keys,
        "tags": tags,
        "malformed_notes": malformed_notes,
    }
