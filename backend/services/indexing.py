"""Index saved Markdown links for one workspace."""

import hashlib
import importlib
import logging
import os
import queue
import re
import sqlite3
import stat
import threading
import time
from bisect import bisect_right
from contextlib import closing
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import Callable, Literal, TypedDict

from backend.modules.frontmatter import (
    MetadataValueType,
    extract_frontmatter_metadata,
    extract_frontmatter_string_scalars,
    extract_markdown_tags,
    parse_metadata_query,
    split_frontmatter,
)
from backend.modules.notes import resolve_note_link

LOGGER = logging.getLogger(__name__)
PROGRESS_INTERVAL = 0.1
INDEX_SCHEMA_VERSION = 6
LINK_EXTRACTOR_VERSION = 2
_LEADING_WS_RE = re.compile(r"^[ \t]+")
_YAML_PROPERTY_PREFIX_RE = re.compile(
    r"\A(?:(?:&[^\s,\[\]{}]+|!<[^>]*>|![^\s,\[\]{}]*)[ \t\r\n]+)+"
)
_INLINE_MD_LINK_RE = re.compile(r"\[([^\]]*)\]\([^)]*\)")
_REF_MD_LINK_RE = re.compile(r"\[([^\]]*)\]\[[^\]]*\]")
_LEADING_BLOCK_PREFIX_RE = re.compile(r"^(?:(?:>+\s*)|(?:#{1,6}\s+)|(?:[-*+]\s+))+")
_WS_RUN_RE = re.compile(r"[ \t]+")
_EXCERPT_BEFORE_CHARS = 44
_EXCERPT_AFTER_CHARS = 54


def _escape_like(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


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


@dataclass(frozen=True, slots=True)
class _Task:
    kind: Literal["reconcile", "path"]
    path: str | None = None
    rebuild: bool = False


class WorkspaceIndex:
    """Keep a rebuildable SQLite index of saved Markdown links."""

    def __init__(
        self,
        root: Path,
        database_path: Path,
        is_hidden: Callable[[str, bool], bool],
        on_status: Callable[[IndexStatus], None] | None = None,
    ) -> None:
        self.root = root.resolve(strict=True)
        if not self.root.is_dir():
            raise NotADirectoryError(str(self.root))
        self.database_path = database_path
        self._is_hidden_callback = is_hidden
        self._on_status = on_status
        self._condition = threading.Condition()
        self._queue: queue.Queue[_Task | None] = queue.Queue()
        self._queued_paths: set[str] = set()
        self._queued_reconciles: set[bool] = set()
        self._thread: threading.Thread | None = None
        self._started = False
        self._closed = False
        self._pending = 0
        self._last_error: str | None = None
        self._status: IndexStatus = {
            "state": "scanning",
            "processed": 0,
            "total": None,
            "error": None,
        }

    def _connect(self) -> sqlite3.Connection:
        connection = sqlite3.connect(self.database_path, timeout=5.0)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA busy_timeout = 5000")
        return connection

    def _initialize_database(self) -> None:
        _load_link_extractor()
        self.database_path.parent.mkdir(parents=True, exist_ok=True)
        with closing(self._connect()) as connection:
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
                self._create_schema(connection)
                if schema_version != INDEX_SCHEMA_VERSION:
                    connection.execute(f"PRAGMA user_version = {INDEX_SCHEMA_VERSION}")
                connection.commit()
            except Exception:
                connection.rollback()
                raise

    @staticmethod
    def _create_schema(connection: sqlite3.Connection) -> None:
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

    def start(self) -> None:
        """Start background reconciliation of the persisted index and workspace."""
        with self._condition:
            if self._closed:
                raise RuntimeError("The workspace index is closed")
            if self._started:
                return
            self._started = True
            self._pending = 1
            self._status = {
                "state": "scanning",
                "processed": 0,
                "total": None,
                "error": None,
            }
            thread = threading.Thread(
                target=self._work,
                name="workspace-link-index",
                daemon=True,
            )
            self._thread = thread
            self._queued_reconciles.add(False)
            self._queue.put(_Task("reconcile"))
        self._publish_status()
        thread.start()

    def close(self) -> None:
        """Stop the background worker and discard queued work for this workspace."""
        with self._condition:
            if self._closed:
                return
            self._closed = True
            self._condition.notify_all()
            thread = self._thread
        self._queue.put(None)
        if thread is not None and thread.ident is not None:
            thread.join(timeout=3)

    def status(self) -> IndexStatus:
        """Return a copy of the current scan status."""
        with self._condition:
            return {
                "state": self._status["state"],
                "processed": self._status["processed"],
                "total": self._status["total"],
                "error": self._status["error"],
            }

    def wait_until_ready(self, timeout: float = 30.0) -> bool:
        """Wait for background work to finish; return whether the index is ready."""
        with self._condition:
            self._condition.wait_for(
                lambda: self._status["state"] != "scanning" and self._pending == 0,
                timeout=timeout,
            )
            return self._status["state"] == "ready" and self._pending == 0

    def reconcile(self, *, rebuild: bool = False) -> None:
        """Schedule a full scan after ignore rules or workspace contents change."""
        if not isinstance(rebuild, bool):
            raise TypeError("rebuild must be a boolean")
        self._enqueue(_Task("reconcile", rebuild=rebuild))

    def rebuild(self) -> None:
        """Schedule a full index rebuild from Markdown files on disk."""
        self.reconcile(rebuild=True)

    def recheck_path(self, relative_path: str) -> None:
        """Reindex one changed note or reconcile a changed directory subtree."""
        relative = self._validated_relative_path(
            relative_path, allow_root=True, require_markdown=False
        )
        self._enqueue(_Task("path", path=relative))

    def outgoing(self, source: str) -> list[LinkResult]:
        """Return visible Markdown note links from one saved note."""
        source_path = self._validated_relative_path(source)
        if not self._ready() or self._hidden(source_path, is_directory=False):
            return []
        if not self._note_exists(source_path):
            return []
        source_key = self._path_key(source_path)
        with closing(self._connect()) as connection:
            rows = connection.execute(
                """
                SELECT source, target, fragment, destination, line,
                       column_number, byte_start, byte_end,
                       excerpt, highlight_start, highlight_end
                FROM links
                WHERE source_key = ?
                ORDER BY line, column_number, byte_start
                """,
                (source_key,),
            ).fetchall()
        if not self._ready():
            return []
        results = [
            self._result_from_row(row, resolved=self._note_exists(row["target"]))
            for row in rows
            if not self._hidden(row["target"], is_directory=False)
        ]
        return results if self._ready() else []

    def backlinks(self, target: str) -> list[LinkResult]:
        """Return visible incoming links for an existing note."""
        target_path = self._validated_relative_path(target)
        if (
            not self._ready()
            or self._hidden(target_path, is_directory=False)
            or not self._note_exists(target_path)
        ):
            return []
        target_key = self._path_key(target_path)
        with closing(self._connect()) as connection:
            rows = connection.execute(
                """
                SELECT source, target, fragment, destination, line,
                       column_number, byte_start, byte_end,
                       excerpt, highlight_start, highlight_end
                FROM links
                WHERE target_key = ?
                ORDER BY source COLLATE NOCASE, line, column_number, byte_start
                """,
                (target_key,),
            ).fetchall()
        if (
            not self._ready()
            or self._hidden(target_path, is_directory=False)
            or not self._note_exists(target_path)
        ):
            return []
        visible_sources = {
            row["source"]
            for row in rows
            if not self._hidden(row["source"], is_directory=False)
        }
        existing_sources = self._existing_note_sources(visible_sources)
        results = [
            self._result_from_row(row, resolved=True)
            for row in rows
            if row["source"] in existing_sources
        ]
        return results if self._ready() else []

    def unresolved(self, source: str | None = None) -> list[LinkResult]:
        """Return visible links whose Markdown note targets are currently missing."""
        if not self._ready():
            return []
        if source is None:
            sql = """
                SELECT source, target, fragment, destination, line,
                       column_number, byte_start, byte_end,
                       excerpt, highlight_start, highlight_end
                FROM links ORDER BY source COLLATE NOCASE, line, column_number,
                    byte_start
            """
            parameters: tuple[str, ...] = ()
        else:
            source_path = self._validated_relative_path(source)
            if self._hidden(source_path, is_directory=False):
                return []
            sql = """
                SELECT source, target, fragment, destination, line,
                       column_number, byte_start, byte_end,
                       excerpt, highlight_start, highlight_end
                FROM links WHERE source_key = ?
                ORDER BY line, column_number, byte_start
            """
            parameters = (self._path_key(source_path),)
        with closing(self._connect()) as connection:
            rows = connection.execute(sql, parameters).fetchall()
        if not self._ready():
            return []
        unresolved_rows: list[LinkResult] = []
        visible_paths: dict[str, bool] = {}
        existing_paths: dict[str, bool] = {}

        def is_visible(path: str) -> bool:
            if path not in visible_paths:
                visible_paths[path] = not self._hidden(path, is_directory=False)
            return visible_paths[path]

        def exists(path: str) -> bool:
            if path not in existing_paths:
                existing_paths[path] = self._note_exists(path)
            return existing_paths[path]

        for row in rows:
            target_path = row["target"]
            source_path = row["source"]
            if is_visible(source_path) and is_visible(target_path):
                if exists(source_path) and not exists(target_path):
                    unresolved_rows.append(self._result_from_row(row, resolved=False))
        return unresolved_rows if self._ready() else []

    def query_metadata(
        self, query: str, *, limit: int = 200
    ) -> MetadataQueryResult:
        """Query indexed note properties and tags using AND-combined filters."""
        if not isinstance(query, str):
            raise TypeError("query must be a string")
        if not isinstance(limit, int) or isinstance(limit, bool) or limit < 0:
            raise ValueError("limit must be a non-negative integer")
        if not self._ready():
            return self._empty_metadata_query(ready=False)

        parsed = parse_metadata_query(query)
        if parsed.error is not None:
            ready = self._ready()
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
                pattern = f"%{_escape_like(condition.value.casefold())}%"
                clauses.append(
                    "EXISTS (SELECT 1 FROM note_properties p "
                    "WHERE p.source_key = n.path_key "
                    "AND p.prop_key_lower = ? "
                    "AND p.value_lower LIKE ? ESCAPE '\\')"
                )
                parameters.extend((key_lower, pattern))

        for tag in parsed.tags:
            tag_lower = tag.casefold()
            prefix_pattern = f"{_escape_like(tag_lower)}/%"
            clauses.append(
                "EXISTS (SELECT 1 FROM note_tags t "
                "WHERE t.source_key = n.path_key "
                "AND (t.tag_lower = ? OR t.tag_lower LIKE ? ESCAPE '\\'))"
            )
            parameters.extend((tag_lower, prefix_pattern))

        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        with closing(self._connect()) as connection:
            connection.execute("BEGIN")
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

            if not self._ready():
                return self._empty_metadata_query(ready=False)

            visible_paths: dict[str, bool] = {}
            existing_paths: dict[str, bool] = {}

            def is_visible_existing(path: str) -> bool:
                if path not in visible_paths:
                    visible_paths[path] = not self._hidden(path, is_directory=False)
                if not visible_paths[path]:
                    return False
                if path not in existing_paths:
                    existing_paths[path] = self._note_exists(path)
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
                        tags_by_source.setdefault(row["source_key"], []).append(
                            row["tag"]
                        )
            connection.rollback()

        if not self._ready():
            return self._empty_metadata_query(ready=False)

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

    def metadata_facets(self) -> MetadataFacetsResult:
        """Return distinct visible property key and tag counts across indexed notes."""
        if not self._ready():
            return {
                "ready": False,
                "property_keys": [],
                "tags": [],
                "malformed_notes": [],
            }

        with closing(self._connect()) as connection:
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

        if not self._ready():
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
                visible_paths[path] = not self._hidden(path, is_directory=False)
            if not visible_paths[path]:
                return False
            if path not in existing_paths:
                existing_paths[path] = self._note_exists(path)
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

        if not self._ready():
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

    def _enqueue(self, task: _Task) -> None:
        with self._condition:
            if self._closed:
                raise RuntimeError("The workspace index is closed")
            if not self._started:
                raise RuntimeError("The workspace index has not been started")
            if task.kind == "path" and task.path is not None:
                path_key = self._path_key(task.path)
                if path_key in self._queued_paths:
                    return
                self._queued_paths.add(path_key)
            elif task.kind == "reconcile":
                if task.rebuild in self._queued_reconciles:
                    return
                self._queued_reconciles.add(task.rebuild)
            self._pending += 1
            if task.kind == "reconcile":
                self._status = {
                    "state": "scanning",
                    "processed": 0,
                    "total": None,
                    "error": self._last_error,
                }
            self._queue.put(task)
        if task.kind == "reconcile":
            self._publish_status()

    def _work(self) -> None:
        while True:
            task = self._queue.get()
            if task is None:
                return
            with self._condition:
                if self._closed:
                    return
                if task.kind == "path" and task.path is not None:
                    self._queued_paths.discard(self._path_key(task.path))
                elif task.kind == "reconcile":
                    self._queued_reconciles.discard(task.rebuild)
            error: str | None = None
            try:
                if task.kind == "reconcile":
                    self._reconcile_all(task.rebuild)
                elif task.path is not None:
                    self._reconcile_path(task.path)
            except Exception as exception:
                error = str(exception) or exception.__class__.__name__
            self._finish_task(task, error)

    def _finish_task(self, task: _Task, error: str | None) -> None:
        with self._condition:
            self._pending = max(0, self._pending - 1)
            if error is not None:
                self._last_error = error
            elif task.kind == "reconcile":
                self._last_error = None
            if self._pending:
                state: Literal["scanning", "ready", "error"] = (
                    "error"
                    if self._last_error
                    else (
                        "scanning" if self._status["state"] == "scanning" else "ready"
                    )
                )
            else:
                state = "error" if self._last_error else "ready"
            self._status = {
                "state": state,
                "processed": self._status["processed"],
                "total": self._status["total"],
                "error": self._last_error,
            }
            self._condition.notify_all()
        self._publish_status()

    def _set_progress(self, processed: int, total: int) -> None:
        with self._condition:
            self._status = {
                "state": "scanning",
                "processed": processed,
                "total": total,
                "error": self._last_error,
            }
            self._condition.notify_all()
        self._publish_status()

    def _publish_status(self) -> None:
        callback = self._on_status
        if callback is None:
            return
        try:
            callback(self.status())
        except Exception:
            # Notifications are wake-ups. The current status remains queryable.
            pass

    def _ready(self) -> bool:
        with self._condition:
            return not self._closed and self._status["state"] == "ready"

    def _reconcile_all(self, rebuild: bool) -> None:
        self._initialize_database()
        paths = self._collect_notes(self.root)
        self._set_progress(0, len(paths))
        next_progress = time.monotonic() + PROGRESS_INTERVAL
        connection = self._connect()
        try:
            connection.execute("BEGIN IMMEDIATE")
            if rebuild:
                self._clear_all_tables(connection)
            seen: set[str] = set()
            for index, (relative, path) in enumerate(paths, start=1):
                if self._is_closed():
                    connection.rollback()
                    return
                self._index_note(connection, relative, path)
                seen.add(self._path_key(relative))
                now = time.monotonic()
                if index == len(paths) or now >= next_progress:
                    self._set_progress(index, len(paths))
                    next_progress = now + PROGRESS_INTERVAL
            existing = connection.execute("SELECT path_key FROM notes").fetchall()
            for row in existing:
                if row["path_key"] not in seen:
                    self._delete_note(connection, row["path_key"])
            connection.commit()
        except Exception:
            connection.rollback()
            raise
        finally:
            connection.close()

    def _reconcile_path(self, relative: str) -> None:
        _load_link_extractor()
        try:
            path = self._absolute_path(relative)
            is_directory = path.is_dir()
            exists = path.exists()
            paths = (
                self._collect_notes(path)
                if exists and not self._hidden(relative, is_directory=is_directory)
                else []
            )
        except (OSError, ValueError) as error:
            LOGGER.warning("Skipping index path %s: %s", relative, error)
            is_directory = exists = False
            paths = []
        connection = self._connect()
        try:
            connection.execute("BEGIN IMMEDIATE")
            if relative == ".":
                self._clear_all_tables(connection)
            elif is_directory or not exists:
                self._delete_subtree(connection, relative)
            elif not paths:
                self._delete_note(connection, self._path_key(relative))
            for indexed_path, note_path in paths:
                if self._is_closed():
                    connection.rollback()
                    return
                self._index_note(connection, indexed_path, note_path)
            connection.commit()
        except Exception:
            connection.rollback()
            raise
        finally:
            connection.close()

    def _collect_notes(self, start: Path) -> list[tuple[str, Path]]:
        if start.is_file():
            relative = start.relative_to(self.root).as_posix()
            if (
                self._is_markdown(relative)
                and not start.is_symlink()
                and not start.is_junction()
                and not self._hidden(relative, is_directory=False)
            ):
                return [(relative, start)]
            return []
        if not start.is_dir():
            return []

        def on_scan_error(error: OSError) -> None:
            if not isinstance(error, (FileNotFoundError, NotADirectoryError)):
                if error.filename is not None and Path(error.filename) == self.root:
                    raise error
                LOGGER.warning("Skipping unreadable index directory: %s", error)

        paths: list[tuple[str, Path]] = []
        for folder, directories, filenames in os.walk(
            start, onerror=on_scan_error, followlinks=False
        ):
            directory = Path(folder)
            try:
                inside_root = (
                    not directory.is_symlink()
                    and not directory.is_junction()
                    and directory.resolve().is_relative_to(self.root)
                )
            except OSError as error:
                on_scan_error(error)
                inside_root = False
            if not inside_root:
                directories.clear()
                continue
            kept_directories: list[str] = []
            for name in directories:
                if name.casefold() in (".git", ".acornwiki"):
                    continue
                child = directory / name
                relative_child = child.relative_to(self.root).as_posix()
                try:
                    child_inside_root = (
                        not child.is_symlink()
                        and not child.is_junction()
                        and child.resolve().is_relative_to(self.root)
                    )
                except OSError as error:
                    on_scan_error(error)
                    child_inside_root = False
                if not child_inside_root:
                    continue
                if self._hidden(relative_child, is_directory=True):
                    continue
                kept_directories.append(name)
            directories[:] = kept_directories
            for name in filenames:
                if not self._is_markdown(name):
                    continue
                path = directory / name
                relative = path.relative_to(self.root).as_posix()
                if self._hidden(relative, is_directory=False):
                    continue
                try:
                    info = path.stat(follow_symlinks=False)
                except OSError as error:
                    on_scan_error(error)
                    continue
                if stat.S_ISREG(info.st_mode):
                    paths.append((relative, path))
        paths.sort(key=lambda item: (self._path_key(item[0]), item[0]))
        return paths

    def _index_note(
        self, connection: sqlite3.Connection, relative: str, path: Path
    ) -> None:
        path_key = self._path_key(relative)
        try:
            path = self._absolute_path(relative)
            info = path.stat()
            if not stat.S_ISREG(info.st_mode):
                self._delete_note(connection, path_key)
                return
            raw = path.read_bytes()
        except (OSError, ValueError) as error:
            if not isinstance(error, (FileNotFoundError, NotADirectoryError)):
                LOGGER.warning("Skipping index note %s: %s", relative, error)
            self._delete_note(connection, path_key)
            return
        version = hashlib.sha256(raw).hexdigest()
        existing = connection.execute(
            "SELECT path, version FROM notes WHERE path_key = ?", (path_key,)
        ).fetchone()
        if (
            existing is not None
            and existing["version"] == version
            and existing["path"] == relative
        ):
            connection.execute(
                """
                UPDATE notes SET size_bytes = ?, modified_ns = ?
                WHERE path_key = ?
                """,
                (len(raw), info.st_mtime_ns, path_key),
            )
            return

        self._delete_note(connection, path_key)
        try:
            content = raw.decode("utf-8-sig")
        except UnicodeDecodeError:
            connection.execute(
                """
                INSERT INTO notes (
                    path_key, path, version, size_bytes, modified_ns, frontmatter_error
                ) VALUES (?, ?, ?, ?, ?, ?)
                """,
                (path_key, relative, version, len(raw), info.st_mtime_ns, None),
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
                path_key,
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
                        path_key,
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
                [
                    (path_key, relative, tag, tag.casefold())
                    for tag in merged_tags
                ],
            )

        links = self._extract_links(content)
        if not links:
            return
        content_bytes = content.encode("utf-8")
        line_starts = self._line_starts(content_bytes)
        for destination, start, end in links:
            try:
                target_path, fragment = resolve_note_link(
                    self.root, relative, destination
                )
            except (OSError, ValueError):
                continue
            if not self._is_markdown(target_path):
                continue
            line, column = self._line_column(content_bytes, line_starts, start)
            excerpt, highlight_start, highlight_end = self._build_link_excerpt(
                content_bytes, line_starts, start, end, destination
            )
            connection.execute(
                """
                INSERT INTO links (
                    source_key, source, target_key, target, fragment, destination,
                    line, column_number, byte_start, byte_end,
                    excerpt, highlight_start, highlight_end
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    path_key,
                    relative,
                    self._path_key(target_path),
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
                ),
            )

    @staticmethod
    def _extract_links(markdown: str) -> list[tuple[str, int, int]]:
        """Return normalized link destinations and source byte ranges."""
        extract_links = _load_link_extractor()
        split = split_frontmatter(markdown)
        if split is None:
            return extract_links(markdown)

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
                scalar_links = extract_links(scalar_text)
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
            for destination, start, end in extract_links(
                markdown[split.body_start_char :]
            )
        ]
        return frontmatter_links + body_links


    @staticmethod
    def _line_starts(source: bytes) -> list[int]:
        line_starts = [0]
        line_starts.extend(
            index + 1 for index, byte in enumerate(source) if byte == ord("\n")
        )
        return line_starts

    @staticmethod
    def _line_column(
        source: bytes, line_starts: list[int], byte_offset: int
    ) -> tuple[int, int]:
        line_index = bisect_right(line_starts, byte_offset) - 1
        line_start = line_starts[line_index]
        prefix = source[line_start:byte_offset].decode("utf-8", errors="replace")
        utf16_units = len(prefix.encode("utf-16-le")) // 2
        return line_index + 1, utf16_units + 1

    @staticmethod
    def _clear_all_tables(connection: sqlite3.Connection) -> None:
        connection.execute("DELETE FROM links")
        connection.execute("DELETE FROM note_properties")
        connection.execute("DELETE FROM note_tags")
        connection.execute("DELETE FROM notes")

    def _delete_note(self, connection: sqlite3.Connection, path_key: str) -> None:
        connection.execute("DELETE FROM links WHERE source_key = ?", (path_key,))
        connection.execute(
            "DELETE FROM note_properties WHERE source_key = ?", (path_key,)
        )
        connection.execute("DELETE FROM note_tags WHERE source_key = ?", (path_key,))
        connection.execute("DELETE FROM notes WHERE path_key = ?", (path_key,))

    def _delete_subtree(self, connection: sqlite3.Connection, relative: str) -> None:
        path_key = self._path_key(relative)
        rows = connection.execute(
            """
            SELECT path_key FROM notes
            WHERE path_key = ? OR substr(path_key, 1, length(?) + 1) = ? || '/'
            """,
            (path_key, path_key, path_key),
        ).fetchall()
        for row in rows:
            self._delete_note(connection, row["path_key"])

    def _note_exists(self, relative: str) -> bool:
        try:
            return self._absolute_path(relative).is_file()
        except (OSError, RuntimeError, ValueError):
            return False

    def _existing_note_sources(self, relatives: set[str]) -> set[str]:
        """Check indexed source files with one safe parent validation per folder."""
        by_parent: dict[str, dict[str, set[str]]] = {}
        for relative in relatives:
            parent, _, name = relative.rpartition("/")
            if not name:
                continue
            safe_parent = parent or "."
            names = by_parent.setdefault(safe_parent, {})
            names.setdefault(os.path.normcase(name), set()).add(relative)

        existing: set[str] = set()
        reparse_flag = getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400)

        def add_directly(names: dict[str, set[str]]) -> None:
            for relatives_for_name in names.values():
                for relative in relatives_for_name:
                    if self._note_exists(relative):
                        existing.add(relative)

        for parent, expected_names in by_parent.items():
            if len(expected_names) < 8:
                add_directly(expected_names)
                continue

            parent_existing: set[str] = set()
            remaining_names = set(expected_names)
            try:
                directory = self._absolute_path(parent)
                scan_limit = max(128, min(2_048, len(remaining_names) * 8))
                scanned = 0
                with os.scandir(directory) as entries:
                    for entry in entries:
                        scanned += 1
                        relatives = expected_names.get(os.path.normcase(entry.name))
                        if relatives:
                            try:
                                info = entry.stat(follow_symlinks=False)
                            except OSError:
                                pass
                            else:
                                remaining_names.discard(os.path.normcase(entry.name))
                                attributes = getattr(info, "st_file_attributes", 0)
                                if stat.S_ISREG(info.st_mode) and not attributes & reparse_flag:
                                    parent_existing.update(relatives)
                        if not remaining_names or scanned >= scan_limit:
                            break
                if (
                    directory.is_symlink()
                    or directory.is_junction()
                    or not directory.resolve(strict=True).is_relative_to(self.root)
                ):
                    add_directly(expected_names)
                    continue
                existing.update(parent_existing)
                for name in remaining_names:
                    for relative in expected_names[name]:
                        if self._note_exists(relative):
                            existing.add(relative)
            except (OSError, RuntimeError, ValueError):
                add_directly(expected_names)
        return existing

    def _hidden(self, relative: str, *, is_directory: bool) -> bool:
        return self._is_hidden_callback(relative, is_directory)

    def _absolute_path(self, relative: str) -> Path:
        if relative == ".":
            return self.root
        current = self.root
        for part in relative.split("/"):
            current /= part
            if current.is_symlink() or current.is_junction():
                raise ValueError("Cannot index through a link or junction")
            if not current.resolve().is_relative_to(self.root):
                raise ValueError("Indexed paths must stay inside the workspace")
        return current

    @staticmethod
    def _path_key(relative: str) -> str:
        return os.path.normcase(relative).replace("\\", "/")

    @staticmethod
    def _is_markdown(path: str) -> bool:
        return path.lower().endswith(".md")

    def _validated_relative_path(
        self,
        relative: str,
        *,
        allow_root: bool = False,
        require_markdown: bool = True,
    ) -> str:
        if not isinstance(relative, str) or not relative or "\\" in relative:
            raise ValueError("Expected a workspace-relative POSIX path")
        if relative == "." and allow_root:
            return relative
        path = PurePosixPath(relative)
        if (
            path.is_absolute()
            or not path.parts
            or any(part in ("", ".", "..") for part in path.parts)
            or path.as_posix() != relative
            or ":" in relative
        ):
            raise ValueError("Expected a canonical workspace-relative path")
        if require_markdown and not self._is_markdown(relative):
            raise ValueError("Expected a Markdown note path")
        return relative

    def _is_closed(self) -> bool:
        with self._condition:
            return self._closed

    @staticmethod
    def _empty_metadata_query(*, ready: bool) -> MetadataQueryResult:
        return {
            "ready": ready,
            "results": [],
            "total": 0,
            "truncated": False,
            "error": None,
            "malformed_notes": [],
        }

    @staticmethod
    def _build_link_excerpt(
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

        def flatten_links(text: str) -> str:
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
                        if k < n and text[k] == ")" and not label_candidate.startswith('"') and not label_candidate.startswith("'"):
                            out.append(label_candidate)
                            i = k + 1
                            continue
                out.append(ch)
                i += 1
            return _REF_MD_LINK_RE.sub(lambda m: m.group(1), "".join(out))

        flattened_link_raw = flatten_links(link_raw)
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

        before = _WS_RUN_RE.sub(" ", flatten_links(before_raw))
        after = _WS_RUN_RE.sub(" ", flatten_links(after_raw))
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

    @staticmethod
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
