"""Shared types, base state, and internal helpers for Bridge mixins."""

import os
import threading
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Protocol, TypedDict

from backend.app.local_history import HistoryEntry, LocalHistoryStore
from backend.app.save_diagnostics import SaveDiagnosticLog
from backend.app.webview_zoom import ZoomController
from backend.app.workspace import load_workspace_settings
from backend.services.filesystem import FileTree
from backend.services.index_schema import IndexStatus
from backend.services.indexing import WorkspaceIndex


class SharedState(Protocol):
    def __setitem__(self, key: str, value: int, /) -> None: ...


class Window(Protocol):
    state: SharedState

    def destroy(self) -> None: ...

    def create_file_dialog(self, dialog_type: int) -> Sequence[str] | None: ...


class NoteTargets(TypedDict):
    path: str
    targets: list[str]


class LocalHistoryList(TypedDict):
    path: str
    current_version: str
    entries: list[HistoryEntry]


class LocalHistorySnapshot(TypedDict):
    id: str
    created_ns: int
    version: str
    reason: str
    content: str
    has_bom: bool


class ImageAttachmentResult(TypedDict):
    path: str
    relative_href: str
    name: str


def _settings_path() -> Path:
    """Resolve SETTINGS_PATH dynamically from backend.app.bridge for test patching."""
    from backend.app import bridge as bridge_module

    return bridge_module.SETTINGS_PATH


class _BridgeBase:
    """Shared instance state and low-level helpers used across Bridge mixins."""

    def __init__(
        self,
        index_directory: Path | None = None,
        recovery_directory: Path | None = None,
        save_diagnostics: SaveDiagnosticLog | None = None,
    ) -> None:
        self._tree: FileTree | None = None
        self._index: WorkspaceIndex | None = None
        self._index_directory = index_directory
        self._recovery_directory = recovery_directory or _settings_path().parent
        self._history = LocalHistoryStore(self._recovery_directory / "history")
        self._save_diagnostics = save_diagnostics
        self._lock = threading.RLock()
        self._window: Window | None = None
        self._signal_event = threading.Event()
        self._signal_lock = threading.Lock()
        self._tree_pending = False
        self._note_pending = False
        self._index_pending = False
        self._zoom_pending = False
        self._zoom = ZoomController(
            get_window=lambda: self._window,
            on_zoom_changed=self._zoom_changed,
            load_zoom=self._load_zoom_setting,
            save_zoom=self._save_zoom_setting,
        )
        self._window_background: str | None = None
        self._open_notes: set[str] = set()
        self._open_notes_registered = False
        self._active_note: str | None = None
        self._stopped = False
        self._allow_close = False
        self._close_requested = False
        self._revision = 0
        self._media_url = ""
        self._file_read_url = ""
        self._graph_url = ""
        self._graph_layout_url = ""
        self._search_generation = 0
        self._content_search_cancel = threading.Event()
        self._content_search_generation = 0
        self._active_content_search_generation = 0
        self._notifier = threading.Thread(target=self._notify_loop, daemon=True)
        self._notifier.start()

    def _load_zoom_setting(self) -> object:
        raise NotImplementedError

    def _save_zoom_setting(self, percent: int) -> None:
        raise NotImplementedError

    def _notify_loop(self) -> None:
        raise NotImplementedError

    def _zoom_changed(self) -> None:
        with self._signal_lock:
            self._zoom_pending = True
            self._signal_event.set()

    def _tree_changed(self) -> None:
        with self._signal_lock:
            self._tree_pending = True
            self._signal_event.set()

    def _index_changed(self, _status: IndexStatus) -> None:
        with self._signal_lock:
            self._index_pending = True
            self._signal_event.set()

    def _note_changed(self, path: Path) -> None:
        # Compare normalized names without opening every changed file.
        changed_note = os.path.normcase(os.path.abspath(path))
        watched = (
            changed_note in self._open_notes
            if self._open_notes_registered
            else changed_note == self._active_note
        )
        if not watched:
            return
        with self._signal_lock:
            self._note_pending = True
            self._signal_event.set()

    @staticmethod
    def _workspace_path_key(path: str) -> str:
        """Compare workspace paths using the host operating system's rules."""
        return os.path.normcase(os.path.abspath(path))

    def _is_active_workspace(self, path: str) -> bool:
        return (
            self._tree is not None
            and self._workspace_path_key(str(self._tree.root))
            == self._workspace_path_key(path)
        )

    def _require_tree(self, workspace_id: str) -> FileTree:
        if not isinstance(workspace_id, str):
            raise TypeError("workspace_id must be a string")
        # Reject calls belonging to a workspace that has since been replaced.
        tree = self._tree
        if tree is None or tree.workspace_id != workspace_id:
            raise ValueError("Workspace is no longer active")
        return tree

    def _require_index(self, workspace_id: str) -> WorkspaceIndex:
        self._require_tree(workspace_id)
        if self._index is None:
            raise RuntimeError("No backlink index is active")
        return self._index

    def _recheck_index(self, path: str, *, is_directory: bool = False) -> None:
        index, tree = self._index, self._tree
        if index is None or tree is None:
            return
        relative = Path(path).as_posix()
        if tree.ignore.is_internal_path(relative):
            return
        if tree.ignore.is_ignore_file(Path(relative)):
            index.invalidate_catalog()
            index.reconcile()
        elif is_directory or relative.lower().endswith(".md"):
            index.recheck_path(relative)

    def _update_catalog_path(self, path: str, *, is_directory: bool = False) -> None:
        index, tree = self._index, self._tree
        if index is None or tree is None:
            return
        relative = Path(path).as_posix()
        if tree.ignore.is_internal_path(relative):
            return
        if tree.ignore.is_ignore_file(Path(relative)):
            index.invalidate_catalog()
            index.reconcile()
            return
        index.update_catalog_path(relative, is_directory=is_directory)

    def _remove_catalog_path(self, path: str, *, is_directory: bool = False) -> None:
        index, tree = self._index, self._tree
        if index is None or tree is None:
            return
        relative = Path(path).as_posix()
        if tree.ignore.is_internal_path(relative):
            return
        if tree.ignore.is_ignore_file(Path(relative)):
            index.invalidate_catalog()
            index.reconcile()
            return
        index.remove_catalog_path(relative, is_directory=is_directory)

    @staticmethod
    def _link_plan_exclusion(tree: FileTree) -> Callable[[str, bool], bool]:
        scope = load_workspace_settings(tree.root)["link_update_scope"]

        def is_excluded(path: str, is_directory: bool) -> bool:
            if scope == "include_hidden":
                return tree.ignore.is_internal_path(path)
            return tree.ignore.is_excluded(path, is_directory=is_directory)

        return is_excluded

    def _workspace_file(
        self, workspace_id: str, path: str, *, allow_directory: bool = False
    ) -> Path:
        """Validate a workspace-relative path before a shell operation."""
        if not isinstance(path, str) or not path or Path(path).anchor:
            raise ValueError("Expected a workspace-relative path")
        root = self._require_tree(workspace_id).root.resolve()
        target = (root / path).resolve()
        if not target.is_relative_to(root):
            raise ValueError("File must stay inside the workspace")
        if allow_directory:
            if not target.exists():
                raise FileNotFoundError("Target does not exist")
        elif not target.is_file():
            raise FileNotFoundError("Linked file does not exist")
        return target

    def _close_workspace(self, workspace_id: str | None = None) -> bool:
        """Close the active workspace (or only if it matches workspace_id)."""
        if workspace_id is not None and (
            self._tree is None or self._tree.workspace_id != workspace_id
        ):
            return False
        tree, self._tree = self._tree, None
        index, self._index = self._index, None
        self._content_search_cancel.set()
        self._open_notes = set()
        self._open_notes_registered = False
        self._active_note = None
        if tree is not None:
            tree.close()
        if index is not None:
            index.close()
        return tree is not None or index is not None
