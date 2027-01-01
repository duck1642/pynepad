"""SQLite connection, schema lifecycle, and per-note indexing writes."""

import hashlib
import logging
import os
import sqlite3
import stat
from contextlib import closing
from pathlib import Path
from typing import BinaryIO

from backend.modules.frontmatter import extract_frontmatter_metadata, split_frontmatter
from backend.modules.markdown_tags import extract_markdown_tags
from backend.modules.notes import resolve_note_link
from backend.services.index_schema import (
    INDEX_SCHEMA_VERSION,
    build_link_excerpt,
    create_schema,
)
from backend.services.indexing.extraction import (
    _load_link_extractor,
    extract_links,
    line_column,
    line_starts,
    resolve_link_for_reconcile,
)
from backend.services.indexing.scanner import (
    absolute_path,
    is_markdown,
    path_key,
    validated_parent_dir,
)
from backend.services.workspace_ignore import _is_regular_non_junction

LOGGER = logging.getLogger("backend.services.indexing")


def _open_shared_binary(
    path: Path, *, pre_stat: os.stat_result | None = None
) -> BinaryIO:
    # Resolve through the package namespace so tests patching
    # backend.services.indexing.open_shared_binary intercept reads.
    import backend.services.indexing as indexing_pkg

    return indexing_pkg.open_shared_binary(path, pre_stat=pre_stat)


def connect(database_path: Path) -> sqlite3.Connection:
    """Open a configured SQLite connection to the workspace index database."""
    connection = sqlite3.connect(database_path, timeout=5.0)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA busy_timeout = 5000")
    return connection


def initialize_database(database_path: Path) -> None:
    """Ensure the link extractor is available and database schema is current."""
    _load_link_extractor()
    database_path.parent.mkdir(parents=True, exist_ok=True)
    with closing(connect(database_path)) as connection:
        connection.execute("PRAGMA journal_mode = WAL")
        connection.execute("BEGIN IMMEDIATE")
        try:
            version_row = connection.execute("PRAGMA user_version").fetchone()
            schema_version = int(version_row[0]) if version_row is not None else 0
            if schema_version != INDEX_SCHEMA_VERSION:
                connection.execute("DROP TABLE IF EXISTS links")
                connection.execute("DROP TABLE IF EXISTS note_properties")
                connection.execute("DROP TABLE IF EXISTS note_tags")
                connection.execute("DROP TABLE IF EXISTS notes")
            create_schema(connection)
            if schema_version != INDEX_SCHEMA_VERSION:
                connection.execute(f"PRAGMA user_version = {INDEX_SCHEMA_VERSION}")
            connection.commit()
        except Exception:
            connection.rollback()
            raise


def clear_all_tables(connection: sqlite3.Connection) -> None:
    """Remove all indexed rows from the workspace database."""
    connection.execute("DELETE FROM links")
    connection.execute("DELETE FROM note_properties")
    connection.execute("DELETE FROM note_tags")
    connection.execute("DELETE FROM notes")


def delete_note(connection: sqlite3.Connection, key: str) -> None:
    """Delete one note and its associated links, properties, and tags."""
    connection.execute("DELETE FROM links WHERE source_key = ?", (key,))
    connection.execute("DELETE FROM note_properties WHERE source_key = ?", (key,))
    connection.execute("DELETE FROM note_tags WHERE source_key = ?", (key,))
    connection.execute("DELETE FROM notes WHERE path_key = ?", (key,))


def delete_subtree(connection: sqlite3.Connection, relative: str) -> None:
    """Delete all indexed notes at or beneath relative."""
    key = path_key(relative)
    rows = connection.execute(
        """
        SELECT path_key FROM notes
        WHERE path_key = ? OR substr(path_key, 1, length(?) + 1) = ? || '/'
        """,
        (key, key, key),
    ).fetchall()
    for row in rows:
        delete_note(connection, row["path_key"])


def index_note(
    root: Path,
    connection: sqlite3.Connection,
    relative: str,
    path: Path,
    *,
    existing_notes: dict[str, tuple[str, str, int, int]] | None = None,
    validated_dirs: dict[str, Path] | None = None,
    known_notes: dict[str, str] | None = None,
    known_dirs: set[str] | None = None,
) -> None:
    """Parse and persist metadata, tags, and links for one Markdown note."""
    key = path_key(relative)
    try:
        if validated_dirs is not None:
            parent_rel, _, name = relative.rpartition("/")
            parent_dir = validated_parent_dir(root, parent_rel, validated_dirs)
            path = parent_dir / name
            info = path.stat(follow_symlinks=False)
            if not _is_regular_non_junction(info):
                delete_note(connection, key)
                return
        else:
            path = absolute_path(root, relative)
            info = path.stat()
            if not stat.S_ISREG(info.st_mode):
                delete_note(connection, key)
                return
        with _open_shared_binary(path, pre_stat=info) as stream:
            raw = stream.read()
    except (OSError, ValueError) as error:
        if not isinstance(error, (FileNotFoundError, NotADirectoryError)):
            LOGGER.warning("Skipping index note %s: %s", relative, error)
        delete_note(connection, key)
        return
    version = hashlib.sha256(raw).hexdigest()
    if existing_notes is not None:
        existing_tuple = existing_notes.get(key)
    else:
        row = connection.execute(
            "SELECT path, version, size_bytes, modified_ns FROM notes WHERE path_key = ?",
            (key,),
        ).fetchone()
        existing_tuple = (
            (row["path"], row["version"], row["size_bytes"], row["modified_ns"])
            if row is not None
            else None
        )
    if (
        existing_tuple is not None
        and existing_tuple[1] == version
        and existing_tuple[0] == relative
    ):
        if existing_tuple[2] != len(raw) or existing_tuple[3] != info.st_mtime_ns:
            connection.execute(
                """
                UPDATE notes SET size_bytes = ?, modified_ns = ?
                WHERE path_key = ?
                """,
                (len(raw), info.st_mtime_ns, key),
            )
        return

    delete_note(connection, key)
    try:
        content = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        connection.execute(
            """
            INSERT INTO notes (
                path_key, path, version, size_bytes, modified_ns, frontmatter_error
            ) VALUES (?, ?, ?, ?, ?, ?)
            """,
            (key, relative, version, len(raw), info.st_mtime_ns, None),
        )
        return

    split = split_frontmatter(content)
    if split is not None:
        frontmatter = extract_frontmatter_metadata(split.inner_yaml)
        frontmatter_error = frontmatter.error
        properties = frontmatter.properties
        frontmatter_tags = frontmatter.tags
        body = content[split.body_start_char :]
    else:
        frontmatter_error = None
        properties = ()
        frontmatter_tags = ()
        body = content

    merged_tags: list[str] = []
    seen_tags: set[str] = set()
    for tag in (*frontmatter_tags, *extract_markdown_tags(body)):
        tag_lower = tag.casefold()
        if tag_lower in seen_tags:
            continue
        seen_tags.add(tag_lower)
        merged_tags.append(tag)

    connection.execute(
        """
        INSERT INTO notes (
            path_key, path, version, size_bytes, modified_ns, frontmatter_error
        ) VALUES (?, ?, ?, ?, ?, ?)
        """,
        (
            key,
            relative,
            version,
            len(raw),
            info.st_mtime_ns,
            frontmatter_error,
        ),
    )
    if properties:
        connection.executemany(
            """
            INSERT INTO note_properties (
                source_key, source, prop_key, prop_key_lower,
                value_text, value_lower, value_type
            ) VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            [
                (
                    key,
                    relative,
                    prop.key,
                    prop.key.casefold(),
                    prop.value_text,
                    prop.value_text.casefold(),
                    prop.value_type,
                )
                for prop in properties
            ],
        )
    if merged_tags:
        connection.executemany(
            """
            INSERT INTO note_tags (source_key, source, tag, tag_lower)
            VALUES (?, ?, ?, ?)
            """,
            [(key, relative, tag, tag.casefold()) for tag in merged_tags],
        )

    links = extract_links(content)
    if not links:
        return
    content_bytes = content.encode("utf-8")
    starts = line_starts(content_bytes)
    use_fast_resolve = known_notes is not None and known_dirs is not None
    link_rows: list[tuple[object, ...]] = []
    for destination, start, end in links:
        try:
            if use_fast_resolve:
                target_path, fragment = resolve_link_for_reconcile(
                    root, relative, destination, known_notes, known_dirs
                )
            else:
                target_path, fragment = resolve_note_link(root, relative, destination)
        except (OSError, ValueError):
            continue
        if not is_markdown(target_path):
            continue
        line, column = line_column(content_bytes, starts, start)
        excerpt, highlight_start, highlight_end = build_link_excerpt(
            content_bytes, starts, start, end, destination
        )
        link_rows.append(
            (
                key,
                relative,
                path_key(target_path),
                target_path,
                fragment,
                destination,
                line,
                column,
                start,
                end,
                excerpt,
                highlight_start,
                highlight_end,
            )
        )
    if link_rows:
        connection.executemany(
            """
            INSERT INTO links (
                source_key, source, target_key, target, fragment, destination,
                line, column_number, byte_start, byte_end,
                excerpt, highlight_start, highlight_end
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            link_rows,
        )
