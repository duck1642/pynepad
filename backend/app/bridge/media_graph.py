"""Media endpoints, attachments, raw file reads, and graph data/layout endpoints."""

import os
import posixpath
import sqlite3
from contextlib import closing
from pathlib import Path

from backend.app.bridge._base import ImageAttachmentResult, _BridgeBase
from backend.app.workspace import load_workspace_settings
from backend.modules.notes import (
    note_path,
    read_note,
    read_text_file,
    resolve_note_link,
)
from backend.services.attachments import (
    save_image_attachment,
    save_workspace_attachment,
)
from backend.services.graph import (
    build_graph_binary,
    layout_cache_path,
    read_layout_binary,
    write_layout_binary,
)


class MediaGraphMixin(_BridgeBase):
    """Bridge methods for media, attachments, raw HTTP file reads, and graphs."""

    def media_url(self, workspace_id: str) -> str:
        """Return the local image endpoint for the active workspace."""
        with self._lock:
            self._require_tree(workspace_id)
            return self._media_url

    def save_image_attachment(
        self,
        workspace_id: str,
        note: str,
        filename: str,
        mime_type: str,
        encoded_data: str,
    ) -> ImageAttachmentResult:
        """Save a raster image to the workspace attachment folder without overwrite."""
        with self._lock:
            tree = self._require_tree(workspace_id)
            root = tree.root.resolve(strict=True)
            note_path(root, note)
            settings = load_workspace_settings(root)
            folder = settings["attachment_folder"]
            if not isinstance(folder, str):
                raise ValueError("Workspace attachment folder setting is invalid")
            saved = save_image_attachment(
                root, folder, filename, mime_type, encoded_data
            )
            note_relative = Path(note).as_posix()
            relative_href = posixpath.relpath(
                saved["path"], posixpath.dirname(note_relative) or "."
            )
            self._update_catalog_path(saved["path"])
            self._tree_changed()
            return {
                "path": saved["path"],
                "relative_href": relative_href,
                "name": saved["name"],
            }

    def save_attachment(
        self,
        workspace_id: str,
        note: str,
        filename: str,
        mime_type: str,
        encoded_data: str,
    ) -> ImageAttachmentResult:
        """Save an allowlisted workspace attachment without replacing an existing file."""
        with self._lock:
            tree = self._require_tree(workspace_id)
            root = tree.root.resolve(strict=True)
            note_path(root, note)
            settings = load_workspace_settings(root)
            folder = settings["attachment_folder"]
            if not isinstance(folder, str):
                raise ValueError("Workspace attachment folder setting is invalid")
            saved = save_workspace_attachment(
                root, folder, filename, mime_type, encoded_data
            )
            note_relative = Path(note).as_posix()
            relative_href = posixpath.relpath(
                saved["path"], posixpath.dirname(note_relative) or "."
            )
            self._update_catalog_path(saved["path"])
            self._tree_changed()
            return {
                "path": saved["path"],
                "relative_href": relative_href,
                "name": saved["name"],
            }

    def file_read_url(self, workspace_id: str) -> str:
        """Return the local raw UTF-8 file read endpoint for the active workspace."""
        with self._lock:
            self._require_tree(workspace_id)
            return self._file_read_url

    def get_graph_url(self) -> str:
        """Return the local binary graph snapshot endpoint."""
        return self._graph_url

    def get_graph_layout_url(self) -> str:
        """Return the local cached graph layout endpoint."""
        return self._graph_layout_url

    def _read_http_graph(self, workspace_id: str) -> tuple[int, bytes, dict[str, str]]:
        with self._lock:
            try:
                tree = self._require_tree(workspace_id)
            except (TypeError, ValueError):
                return (
                    404,
                    b"",
                    {"X-Pyne-Ready": "0", "X-Pyne-Error": "Workspace unavailable"},
                )
            index = self._index
            if index is None or index.status()["state"] != "ready":
                return (202, b"", {"X-Pyne-Ready": "0"})
            database_path = index.database_path
            ignore = tree.ignore

        def is_hidden(path: str, is_directory: bool) -> bool:
            return ignore.is_excluded(path, is_directory=is_directory)

        def path_key(relative: str) -> str:
            return os.path.normcase(relative).replace("\\", "/")

        try:
            with closing(sqlite3.connect(database_path, timeout=5.0)) as connection:
                connection.row_factory = sqlite3.Row
                connection.execute("PRAGMA busy_timeout = 5000")
                payload, node_count, edge_count = build_graph_binary(
                    connection,
                    is_hidden=is_hidden,
                    path_key=path_key,
                )
        except sqlite3.OperationalError:
            return (202, b"", {"X-Pyne-Ready": "0"})
        with self._lock:
            if self._index is not index or index.status()["state"] != "ready":
                return (202, b"", {"X-Pyne-Ready": "0"})
        return (
            200,
            payload,
            {
                "X-Pyne-Ready": "1",
                "X-Pyne-Node-Count": str(node_count),
                "X-Pyne-Edge-Count": str(edge_count),
            },
        )

    def _graph_layout_path(self, workspace_id: str) -> Path:
        with self._lock:
            try:
                root = self._require_tree(workspace_id).root
            except (TypeError, ValueError) as error:
                raise LookupError("Workspace unavailable") from error
            layout_dir = self._recovery_directory / "graph-layouts"
        return layout_cache_path(layout_dir, root)

    def _read_http_graph_layout(self, workspace_id: str) -> bytes | None:
        return read_layout_binary(self._graph_layout_path(workspace_id))

    def _write_http_graph_layout(self, workspace_id: str, payload: bytes) -> None:
        write_layout_binary(self._graph_layout_path(workspace_id), payload)

    def _read_http_file(
        self, workspace_id: str, path: str, kind: str
    ) -> dict[str, object]:
        with self._lock:
            root = self._require_tree(workspace_id).root
        if kind == "note":
            snapshot = read_note(root, path)
            return {**snapshot, "ok": True}
        if kind == "text":
            return dict(read_text_file(root, path))
        raise ValueError(f"Unsupported file kind: {kind}")

    def _resolve_media(self, workspace_id: str, note: str, href: str) -> Path:
        with self._lock:
            root = self._require_tree(workspace_id).root
            path, fragment = resolve_note_link(root, note, href)
            if fragment:
                raise ValueError("Image fragments are not supported")
            return root / path
