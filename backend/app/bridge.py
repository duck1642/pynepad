"""Translate PyWebView API calls into backend operations."""

import hashlib
import json
import os
import posixpath
import sqlite3
import stat
import subprocess
import sys
import threading
import webbrowser
from collections.abc import Callable, Sequence
from contextlib import closing
from pathlib import Path
from typing import Literal, Protocol, TypedDict
from urllib.parse import urlsplit

from backend.app import recovery
from backend.app.local_history import (
    HistoryEntry,
    HistoryUsage,
    LocalHistoryStorageError,
    LocalHistoryStore,
)
from backend.app.save_diagnostics import (
    SaveDiagnosticLog,
    SavePhase,
    safe_save_source,
)
from backend.app.settings import (
    DEFAULT_PALETTE_PREFIXES,
    GRAPH_FPS_MAX,
    GRAPH_FPS_MIN,
    SETTINGS_PATH,
    SHORTCUT_ACTION_IDS,
    TAB_SIZE_MAX,
    TAB_SIZE_MIN,
    default_editor_settings,
    load_settings,
    save_settings,
    validate_highlight_colors,
    validate_palette_prefixes,
)
from backend.app.webview_zoom import (
    ZoomController,
    is_valid_hex_color,
    set_window_background,
)
from backend.app.workspace import (
    DEFAULT_ATTACHMENT_FOLDER,
    load_workspace_settings,
    save_workspace_settings,
    update_workspace_appearance,
    validate_template_date_format,
)
from backend.modules.link_paths import resolve_moved_targets
from backend.modules.notes import (
    TEXT_FILE_MAX_BYTES,
    UTF8_BOM,
    UTF16_UTF32_BOMS,
    NoteBatch,
    NoteSnapshot,
    NoteVersion,
    TextFileReadResult,
    TextFileSnapshot,
    WorkspaceFileCopy,
    create_workspace_file_copy,
    list_markdown_notes,
    markdown_name,
    note_path,
    read_note,
    read_note_batch,
    read_text_file,
    resolve_note_link,
    restore_note_bytes,
    restore_text_file_bytes,
    save_note,
    save_text_file,
    validate_note_rewrites,
    validate_note_scan,
    workspace_file_path,
)
from backend.services.attachments import (
    TEXT_ATTACHMENT_EXTENSIONS,
    save_image_attachment,
    save_workspace_attachment,
    validate_attachment_folder,
)
from backend.services.content_replace import (
    ReplaceApplyResponse,
    ReplacePreviewResponse,
    ReplaceTarget,
    apply_replace,
    preview_replace,
)
from backend.services.content_search import (
    SearchResponse,
    SearchSnapshot,
    search_content,
)
from backend.services.file_kinds import file_open_kind
from backend.services.filesystem import FileTree, TreeSnapshot
from backend.services.graph import (
    build_graph_binary,
    layout_cache_path,
    read_layout_binary,
    write_layout_binary,
)
from backend.services.index_schema import (
    IndexStatus,
    LinkResult,
    MetadataFacetsResult,
    MetadataQueryResult,
)
from backend.services.indexing import WorkspaceIndex
from backend.services.templates import (
    list_workspace_templates,
    read_workspace_template,
    validate_template_folder,
)
from backend.services.workspace_ops import (
    DeleteResult,
    MoveResult,
    commit_workspace_move,
    delete_workspace_entry,
    search_workspace_names,
)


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


class Bridge:
    """Expose backend operations to the frontend through PyWebView."""

    def __init__(
        self,
        index_directory: Path | None = None,
        recovery_directory: Path | None = None,
        save_diagnostics: SaveDiagnosticLog | None = None,
    ) -> None:
        self._tree: FileTree | None = None
        self._index: WorkspaceIndex | None = None
        self._index_directory = index_directory
        self._recovery_directory = recovery_directory or SETTINGS_PATH.parent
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
        return load_settings(SETTINGS_PATH).get("zoom")

    def _save_zoom_setting(self, percent: int) -> None:
        with self._lock:
            settings = load_settings(SETTINGS_PATH)
            settings["zoom"] = percent
            save_settings(SETTINGS_PATH, settings)

    def _zoom_changed(self) -> None:
        with self._signal_lock:
            self._zoom_pending = True
            self._signal_event.set()

    def _on_window_loaded(self) -> None:
        """Apply persisted WebView2 zoom and subscribe to native zoom changes."""
        self._zoom.on_window_loaded()
        if self._window_background is not None:
            set_window_background(self._window, self._window_background)

    def set_window_background(self, color: str) -> bool:
        """Validate and apply a #RRGGBB background color to the native window."""
        if not is_valid_hex_color(color):
            return False
        self._window_background = color
        return set_window_background(self._window, color)

    def get_zoom(self) -> int:
        """Return the current application zoom percentage."""
        return self._zoom.get_zoom()

    def set_zoom(self, percent: int) -> int:
        """Clamp, persist, and apply application zoom percentage."""
        return self._zoom.set_zoom(percent)

    def zoom_in(self) -> int:
        """Increase zoom to the next step."""
        return self._zoom.zoom_in()

    def zoom_out(self) -> int:
        """Decrease zoom to the previous step."""
        return self._zoom.zoom_out()

    def reset_zoom(self) -> int:
        """Reset application zoom to 100%."""
        return self._zoom.reset_zoom()

    def set_interface_font(self, font: dict[str, object]) -> None:
        """Persist the interface font independently of the active workspace."""
        with self._lock:
            settings = load_settings(SETTINGS_PATH)
            settings["interface_font"] = font
            save_settings(SETTINGS_PATH, settings)

    def set_tab_size(self, tab_size: int) -> int:
        """Validate and persist editor tab indentation width in spaces."""
        if type(tab_size) is not int:
            raise TypeError("tab_size must be an integer")
        if not TAB_SIZE_MIN <= tab_size <= TAB_SIZE_MAX:
            raise ValueError(f"tab_size must be between {TAB_SIZE_MIN} and {TAB_SIZE_MAX}")
        with self._lock:
            settings = load_settings(SETTINGS_PATH)
            settings["tab_size"] = tab_size
            save_settings(SETTINGS_PATH, settings)
            return tab_size

    def set_graph_fps(self, fps: int) -> int:
        """Validate and persist the target frame rate for Graph View."""
        if type(fps) is not int:
            raise TypeError("graph_fps must be an integer")
        if not GRAPH_FPS_MIN <= fps <= GRAPH_FPS_MAX:
            raise ValueError(f"graph_fps must be between {GRAPH_FPS_MIN} and {GRAPH_FPS_MAX}")
        with self._lock:
            settings = load_settings(SETTINGS_PATH)
            settings["graph_fps"] = fps
            save_settings(SETTINGS_PATH, settings)
            return fps

    def set_selection_toolbar(self, mode: str, delay: int) -> dict[str, object]:
        """Persist the selection toolbar trigger and a predefined delay."""
        if mode not in ("off", "auto", "context") or type(delay) is not int or delay not in (0, 250, 500, 900):
            raise ValueError("Invalid selection toolbar mode or delay")
        with self._lock:
            settings = load_settings(SETTINGS_PATH)
            settings["selection_toolbar"] = {"mode": mode, "delay": delay}
            save_settings(SETTINGS_PATH, settings)
            return {"mode": mode, "delay": delay}

    def set_highlight_colors(
        self, colors: list[dict[str, object]]
    ) -> list[dict[str, object]]:
        """Persist validated custom highlight colors without duplicates."""
        normalized = validate_highlight_colors(colors)
        with self._lock:
            settings = load_settings(SETTINGS_PATH)
            settings["highlight_colors"] = normalized
            save_settings(SETTINGS_PATH, settings)
            return normalized

    def _attach_window(self, window: Window) -> None:
        self._window = window

    def _notify_loop(self) -> None:
        # Event coalesces pending signals. The revision is only a wake-up: the frontend fetches the authoritative snapshot through the bridge.
        while True:
            self._signal_event.wait()
            with self._signal_lock:
                self._signal_event.clear()
                tree_pending, self._tree_pending = self._tree_pending, False
                note_pending, self._note_pending = self._note_pending, False
                index_pending, self._index_pending = self._index_pending, False
                zoom_pending, self._zoom_pending = self._zoom_pending, False
                close_requested, self._close_requested = self._close_requested, False
            if self._stopped:
                return
            window = self._window
            if window is not None:
                self._revision += 1
                try:
                    if tree_pending:
                        window.state["file_tree_revision"] = self._revision
                    if note_pending:
                        window.state["note_revision"] = self._revision
                    if index_pending:
                        window.state["index_revision"] = self._revision
                    if zoom_pending:
                        window.state["zoom_revision"] = self._revision
                    if close_requested:
                        window.state["close_request"] = self._revision
                except Exception:
                    # The frontend resynchronizes after reload and focus changes.
                    pass

    def ping(self) -> str:
        return "Backend is working."

    def _request_close(self) -> bool:
        """Cancel native closing until the frontend resolves unsaved edits."""
        if self._allow_close:
            return True
        with self._signal_lock:
            self._close_requested = True
            self._signal_event.set()
        return False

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

    def finish_close(self) -> None:
        """Close the window after the editor has approved the request."""
        self._allow_close = True
        if self._window is not None:
            self._window.destroy()

    def get_settings(self) -> dict[str, object]:
        with self._lock:
            return load_settings(SETTINGS_PATH)

    def choose_workspace_directory(self) -> str | None:
        """Ask the user to select a folder; cancellation leaves settings unchanged."""
        import webview

        window = self._window
        if window is None:
            raise RuntimeError("Application window is not ready")
        selected = window.create_file_dialog(webview.FileDialog.FOLDER)
        return str(selected[0]) if selected else None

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

    def add_workspace(self, workspace_root: str) -> list[str]:
        """Register an existing directory without changing its contents."""
        if not isinstance(workspace_root, str) or not workspace_root.strip():
            raise ValueError("A workspace directory is required")
        with self._lock:
            root = Path(workspace_root).expanduser().resolve(strict=True)
            if not root.is_dir():
                raise NotADirectoryError(str(root))
            settings = load_settings(SETTINGS_PATH)
            paths = settings["workspaces"]
            if not isinstance(paths, list) or any(not isinstance(p, str) for p in paths):
                raise ValueError("Invalid workspace list")
            if any(self._workspace_path_key(p) == self._workspace_path_key(str(root)) for p in paths):
                raise ValueError("Workspace is already registered")
            result = [*paths, str(root)]
            settings["workspaces"] = result
            save_settings(SETTINGS_PATH, settings)
            return result

    def remove_workspace(self, workspace_root: str) -> list[str]:
        """Remove a workspace from the list without deleting its files."""
        if not isinstance(workspace_root, str) or not workspace_root.strip():
            raise ValueError("A workspace path is required")
        with self._lock:
            settings = load_settings(SETTINGS_PATH)
            paths = settings["workspaces"]
            if not isinstance(paths, list) or any(not isinstance(p, str) for p in paths):
                raise ValueError("Invalid workspace list")
            key = self._workspace_path_key(workspace_root)
            result = [p for p in paths if self._workspace_path_key(p) != key]
            if len(result) == len(paths):
                raise ValueError("Workspace is not registered")
            settings["workspaces"] = result
            save_settings(SETTINGS_PATH, settings)
            return result

    def relocate_workspace(self, old_path: str, new_path: str) -> list[str]:
        """Replace a registered path with an existing directory, preserving list order."""
        if not isinstance(old_path, str) or not old_path.strip():
            raise ValueError("A registered workspace path is required")
        if not isinstance(new_path, str) or not new_path.strip():
            raise ValueError("A replacement directory is required")
        with self._lock:
            def _resolved_key(value: str) -> str:
                try:
                    resolved = str(Path(value).expanduser().resolve(strict=False))
                except OSError:
                    resolved = value
                return self._workspace_path_key(resolved)

            old_raw_key = self._workspace_path_key(old_path)
            old_resolved_key = _resolved_key(old_path)
            if self._is_active_workspace(old_path) or (
                self._tree is not None
                and _resolved_key(str(self._tree.root)) == old_resolved_key
            ):
                raise ValueError("Close or switch workspaces before changing this path")
            root = Path(new_path).expanduser().resolve(strict=True)
            if not root.is_dir():
                raise NotADirectoryError(str(root))
            settings = load_settings(SETTINGS_PATH)
            paths = settings["workspaces"]
            if not isinstance(paths, list) or any(not isinstance(p, str) for p in paths):
                raise ValueError("Invalid workspace list")

            def _matches_old(entry: str) -> bool:
                return (
                    self._workspace_path_key(entry) == old_raw_key
                    or _resolved_key(entry) == old_resolved_key
                )

            new_key = _resolved_key(str(root))
            if not any(_matches_old(p) for p in paths):
                raise ValueError("Workspace is not registered")
            if any(_resolved_key(p) == new_key and not _matches_old(p) for p in paths):
                raise ValueError("Workspace is already registered")
            result = [str(root) if _matches_old(p) else p for p in paths]
            settings["workspaces"] = result
            save_settings(SETTINGS_PATH, settings)
            return result

    def list_previous_drafts(self, previous_path: str) -> list[recovery.DraftRevision]:
        """Review a previous location without opening or associating a workspace."""
        root = recovery.previous_location(previous_path)
        for candidate in (self._recovery_directory, self._recovery_directory / "drafts"):
            if candidate.is_symlink() or candidate.is_junction():
                raise OSError("Previous drafts cannot follow a link or junction")
        return recovery.list_drafts(self._recovery_directory, root)

    def list_previous_history(
        self, previous_path: str, path: str
    ) -> list[HistoryEntry]:
        return self._history.list_previous_entries(
            recovery.previous_location(previous_path), recovery.previous_file(path)
        )

    def read_previous_history(
        self, previous_path: str, path: str, snapshot_id: str
    ) -> str:
        """Return verified text only. No restore or write can target a previous root."""
        snapshot = self._history.read_previous_snapshot(
            recovery.previous_location(previous_path),
            recovery.previous_file(path),
            snapshot_id,
        )
        return snapshot["data"].decode("utf-8-sig")

    def set_debug(self, enabled: bool) -> None:
        """Save the debug preference for the next application launch."""
        if not isinstance(enabled, bool):
            raise TypeError("debug must be a boolean")
        with self._lock:
            settings = load_settings(SETTINGS_PATH)
            settings["debug"] = enabled
            save_settings(SETTINGS_PATH, settings)

    def set_shortcuts(self, shortcuts: dict[str, str]) -> dict[str, str]:
        """Save application keyboard shortcut overrides."""
        if not isinstance(shortcuts, dict):
            raise TypeError("shortcuts must be a dictionary of action ids to bindings")
        cleaned: dict[str, str] = {}
        for action_id, binding in shortcuts.items():
            if not isinstance(action_id, str) or action_id not in SHORTCUT_ACTION_IDS:
                raise ValueError(f"Unknown shortcut action: {action_id}")
            if not isinstance(binding, str):
                raise TypeError(f"Shortcut binding for {action_id} must be a string")
            cleaned[action_id] = binding.strip()
        with self._lock:
            settings = load_settings(SETTINGS_PATH)
            settings["shortcuts"] = cleaned
            save_settings(SETTINGS_PATH, settings)
            return cleaned

    def set_palette_prefixes(self, prefixes: dict[str, str]) -> dict[str, str]:
        """Save command palette prefix overrides atomically."""
        if not isinstance(prefixes, dict):
            raise TypeError("palette_prefixes must be a dictionary of mode ids to symbols")
        validate_palette_prefixes(prefixes)
        overrides = {
            mode: char
            for mode, char in prefixes.items()
            if char != DEFAULT_PALETTE_PREFIXES[mode]
        }
        with self._lock:
            settings = load_settings(SETTINGS_PATH)
            settings["palette_prefixes"] = overrides
            save_settings(SETTINGS_PATH, settings)
            return overrides

    def set_editor_preference(self, name: str, value: bool) -> None:
        """Update one editor preference without replacing workspace choices."""
        if name not in default_editor_settings():
            raise ValueError("Unknown editor preference")
        if not isinstance(value, bool):
            raise TypeError("Editor preference must be a boolean")
        with self._lock:
            settings = load_settings(SETTINGS_PATH)
            editor = settings["editor"]
            if not isinstance(editor, dict):
                raise ValueError("Invalid editor preferences")
            editor[name] = value
            save_settings(SETTINGS_PATH, settings)

    def get_workspace_settings(self, workspace_root: str) -> dict[str, object]:
        if not isinstance(workspace_root, str) or not workspace_root.strip():
            raise ValueError("workspace_root must be a non-empty path string")
        return load_workspace_settings(Path(workspace_root))

    def set_workspace_appearance(self, workspace_id: str, appearance: object) -> None:
        """Update appearance settings for the currently active workspace."""
        with self._lock:
            tree = self._require_tree(workspace_id)
            update_workspace_appearance(tree.root, appearance)

    def set_new_items_folder(self, workspace_id: str, folder: str) -> None:
        """Save an existing workspace-relative default folder for new items."""
        if not isinstance(folder, str) or not folder.strip():
            raise ValueError("A workspace-relative folder is required")
        with self._lock:
            tree = self._require_tree(workspace_id)
            settings = load_workspace_settings(tree.root)
            settings["new_notes_folder"] = folder.strip()
            target = (tree.root / folder.strip()).resolve(strict=True)
            if not target.is_relative_to(tree.root) or not target.is_dir():
                raise ValueError("Folder must be inside the workspace")
            save_workspace_settings(tree.root, settings)

    def set_attachment_folder(self, workspace_id: str, folder: str | None) -> str:
        """Save an optional workspace-relative destination for pasted images."""
        if folder is not None and not isinstance(folder, str):
            raise TypeError("Attachment folder must be a workspace-relative path or null")
        requested = folder.strip() if isinstance(folder, str) else ""
        configured = requested or DEFAULT_ATTACHMENT_FOLDER
        with self._lock:
            tree = self._require_tree(workspace_id)
            normalized = validate_attachment_folder(tree.root, configured)
            settings = load_workspace_settings(tree.root)
            settings["attachment_folder"] = normalized
            save_workspace_settings(tree.root, settings)
            return normalized

    def set_template_settings(
        self,
        workspace_id: str,
        folder: str | None,
        date_format: str,
        time_format: str,
    ) -> dict[str, str | None]:
        """Save the workspace's Markdown template folder and date/time formats."""
        validate_template_date_format(date_format)
        validate_template_date_format(time_format)
        with self._lock:
            tree = self._require_tree(workspace_id)
            settings = load_workspace_settings(tree.root)
            normalized_folder = validate_template_folder(tree.root, folder)
            settings["templates_folder"] = normalized_folder
            settings["template_date_format"] = date_format
            settings["template_time_format"] = time_format
            save_workspace_settings(tree.root, settings)
            return {
                "templates_folder": normalized_folder,
                "template_date_format": str(settings["template_date_format"]),
                "template_time_format": str(settings["template_time_format"]),
            }

    def list_templates(self, workspace_id: str) -> list[str]:
        """List Markdown files under the configured workspace template folder."""
        with self._lock:
            tree = self._require_tree(workspace_id)
            settings = load_workspace_settings(tree.root)
            return list_workspace_templates(tree.root, settings["templates_folder"])

    def read_template(self, workspace_id: str, path: str) -> NoteSnapshot:
        """Read one Markdown template while checking its configured-folder boundary."""
        with self._lock:
            tree = self._require_tree(workspace_id)
            settings = load_workspace_settings(tree.root)
            return read_workspace_template(
                tree.root, settings["templates_folder"], path
            )

    def set_default_note_mode(self, workspace_id: str, mode: str) -> None:
        """Save the initial Markdown editor mode for the active workspace."""
        with self._lock:
            tree = self._require_tree(workspace_id)
            settings = load_workspace_settings(tree.root)
            settings["default_note_mode"] = mode
            save_workspace_settings(tree.root, settings)

    def set_deletion_mode(self, workspace_id: str, mode: str) -> None:
        """Save the deletion mode for the active workspace."""
        if mode not in ("recycle_bin", "permanent"):
            raise ValueError("Unsupported deletion mode")
        with self._lock:
            tree = self._require_tree(workspace_id)
            settings = load_workspace_settings(tree.root)
            settings["deletion_mode"] = mode
            save_workspace_settings(tree.root, settings)

    def set_automatic_link_update(self, workspace_id: str, enabled: bool) -> None:
        """Enable or disable automatic Markdown link updates on rename or move."""
        if not isinstance(enabled, bool):
            raise TypeError("automatic_link_update must be a boolean")
        with self._lock:
            tree = self._require_tree(workspace_id)
            settings = load_workspace_settings(tree.root)
            settings["automatic_link_update"] = enabled
            save_workspace_settings(tree.root, settings)

    def set_link_update_scope(self, workspace_id: str, scope: str) -> None:
        """Choose whether automatic link rewrites scan hidden notes."""
        with self._lock:
            tree = self._require_tree(workspace_id)
            settings = load_workspace_settings(tree.root)
            settings["link_update_scope"] = scope
            save_workspace_settings(tree.root, settings)

    def delete_entry(
        self, workspace_id: str, path: str, expected_mode: str
    ) -> DeleteResult:
        """Delete a workspace file or folder using the confirmed deletion mode."""
        with self._lock:
            tree = self._require_tree(workspace_id)

            def recheck_deleted(target: str, is_dir: bool) -> None:
                self._remove_catalog_path(target, is_directory=is_dir)
                self._recheck_index(target, is_directory=is_dir)

            result, self._active_note, self._open_notes = delete_workspace_entry(
                tree,
                path,
                expected_mode,
                active_note=self._active_note,
                open_notes=self._open_notes,
                open_notes_registered=self._open_notes_registered,
                recheck_index=recheck_deleted,
            )
            return result

    def search_workspace(self, workspace_id: str, query: str) -> dict[str, object]:
        """Search names without blocking other bridge calls; stop older searches."""
        if not isinstance(query, str) or not query.strip():
            raise ValueError("A search term is required")
        with self._lock:
            tree = self._require_tree(workspace_id)
            index = self._index
            self._search_generation += 1
            generation = self._search_generation
            ignore_revision = tree.ignore.revision

        def is_current() -> bool:
            return (
                generation == self._search_generation
                and tree is self._tree
                and tree.ignore.revision == ignore_revision
            )

        return search_workspace_names(
            tree,
            query,
            is_current=is_current,
            catalog_search=index.search_catalog if index is not None else None,
        )

    def search_workspace_content(
        self,
        workspace_id: str,
        query: str,
        case_mode: Literal["ignore_case", "match_case"] = "ignore_case",
        path_filter: str | None = None,
        extensions: list[str] | None = None,
        limit: int = 500,
        snapshots: list[SearchSnapshot] | None = None,
        regex: bool = False,
    ) -> SearchResponse:
        """Search disk text and optional in-memory editor snapshots."""
        with self._lock:
            tree = self._require_tree(workspace_id)
            self._content_search_generation += 1
            generation = self._content_search_generation
        cancelled = threading.Event()

        def activate_search() -> None:
            with self._lock:
                if (
                    tree is not self._tree
                    or generation <= self._active_content_search_generation
                ):
                    cancelled.set()
                else:
                    self._content_search_cancel.set()
                    self._content_search_cancel = cancelled
                    self._active_content_search_generation = generation

        return search_content(
            tree.root,
            query,
            case_mode=case_mode,
            path_filter=path_filter,
            extensions=extensions,
            limit=limit,
            cancelled=cancelled,
            snapshots=() if snapshots is None else snapshots,
            ignore=tree.ignore,
            on_validated=activate_search,
            regex=regex,
        )

    def cancel_workspace_content_search(self, workspace_id: str) -> None:
        with self._lock:
            self._require_tree(workspace_id)
            self._content_search_cancel.set()
            self._active_content_search_generation = self._content_search_generation

    def preview_workspace_replace(
        self,
        workspace_id: str,
        query: str,
        replacement: str,
        case_mode: Literal["ignore_case", "match_case"] = "ignore_case",
        path_filter: str | None = None,
        extensions: list[str] | None = None,
        regex: bool = False,
        dirty_paths: list[str] | None = None,
    ) -> ReplacePreviewResponse:
        """Preview workspace-wide find-and-replace without modifying files."""
        with self._lock:
            tree = self._require_tree(workspace_id)
        return preview_replace(
            tree.root,
            query,
            replacement,
            case_mode=case_mode,
            path_filter=path_filter,
            extensions=extensions,
            regex=regex,
            dirty_paths=() if dirty_paths is None else dirty_paths,
            ignore=tree.ignore,
        )

    def apply_workspace_replace(
        self,
        workspace_id: str,
        query: str,
        replacement: str,
        targets: list[ReplaceTarget],
        case_mode: Literal["ignore_case", "match_case"] = "ignore_case",
        regex: bool = False,
    ) -> ReplaceApplyResponse:
        """Apply find-and-replace only to files matching their preview version."""
        with self._lock:
            tree = self._require_tree(workspace_id)
            result = apply_replace(
                tree.root,
                query,
                replacement,
                targets,
                case_mode=case_mode,
                regex=regex,
                ignore=tree.ignore,
                history=self._history,
            )
            for path in result["updated"]:
                self._recheck_index(path)
                target_path = tree.root / path
                normalized = os.path.normcase(os.path.abspath(target_path))
                if normalized in self._open_notes or normalized == self._active_note:
                    self._note_changed(target_path)
            return result

    def open_workspace(self, workspace_root: str) -> TreeSnapshot:
        if not isinstance(workspace_root, str) or not workspace_root.strip():
            raise ValueError("workspace_root must be a non-empty path string")
        with self._lock:
            self._close_workspace()
            index: WorkspaceIndex | None = None

            def on_change(
                source: Path, destination: Path | None, is_directory: bool
            ) -> None:
                if index is None:
                    return
                is_move = destination is not None
                for path, is_move_source in ((source, is_move), (destination, False)):
                    if path is None or not path.is_relative_to(tree.root):
                        continue
                    relative = path.relative_to(tree.root).as_posix()
                    if tree.ignore.is_internal_path(relative):
                        continue
                    if relative == "." or tree.ignore.is_ignore_file(path):
                        index.invalidate_catalog()
                        index.reconcile()
                    else:
                        if is_move_source:
                            index.remove_catalog_path(
                                relative, is_directory=is_directory
                            )
                        else:
                            index.update_catalog_path(
                                relative, is_directory=is_directory
                            )
                        if is_directory or path.suffix.lower() == ".md":
                            index.recheck_path(relative)

            tree = FileTree(
                Path(workspace_root), self._tree_changed, self._note_changed,
                notify_change=on_change,
                internal_directories=(
                    self._recovery_directory / "sessions",
                    self._recovery_directory / "drafts",
                    self._recovery_directory / "history",
                ),
            )
            workspace_index: WorkspaceIndex | None = None
            try:
                directory = self._index_directory or SETTINGS_PATH.parent / "indexes"
                key = hashlib.sha256(os.fsencode(os.path.normcase(tree.root))).hexdigest()
                workspace_index = WorkspaceIndex(
                    tree.root,
                    directory / f"{key}.sqlite3",
                    lambda path, is_directory: tree.ignore.is_excluded(
                        path, is_directory=is_directory
                    ),
                    self._index_changed,
                    ignore=tree.ignore,
                )
                workspace_index.start()
                index = workspace_index
                tree.set_visible("", True)
                snapshot = tree.snapshot()
            except Exception:
                try:
                    tree.close()
                finally:
                    if workspace_index is not None:
                        workspace_index.close()
                raise
            warnings: list[str] = []
            resolved_recovery = self._recovery_directory.resolve(strict=False)
            if resolved_recovery == tree.root or resolved_recovery.is_relative_to(tree.root):
                warnings.append(
                    "Pynepad app data is inside this workspace. Local history saving is blocked until the workspace is moved outside it."
                )
            if warnings:
                snapshot["warnings"] = warnings
            self._tree = tree
            self._index = index
            return snapshot

    def _require_tree(self, workspace_id: str) -> FileTree:
        if not isinstance(workspace_id, str):
            raise TypeError("workspace_id must be a string")
        # Reject calls belonging to a workspace that has since been replaced.
        tree = self._tree
        if tree is None or tree.workspace_id != workspace_id:
            raise ValueError("Workspace is no longer active")
        return tree

    def get_tree(self, workspace_id: str) -> TreeSnapshot:
        with self._lock:
            return self._require_tree(workspace_id).snapshot()

    def get_session(self, workspace_id: str) -> recovery.WorkspaceSession | None:
        with self._lock:
            root = self._require_tree(workspace_id).root
            return recovery.load_session(self._recovery_directory, root)

    def save_session(self, workspace_id: str, session: object) -> None:
        with self._lock:
            root = self._require_tree(workspace_id).root
            recovery.save_session(self._recovery_directory, root, session)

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

    def get_index_status(self, workspace_id: str) -> IndexStatus:
        with self._lock:
            return self._require_index(workspace_id).status()

    def rebuild_backlink_index(self, workspace_id: str) -> None:
        with self._lock:
            self._require_index(workspace_id).reconcile(rebuild=True)

    def get_backlinks(self, workspace_id: str, path: str) -> list[LinkResult]:
        with self._lock:
            index = self._require_index(workspace_id)
        return index.backlinks(path)

    def get_outgoing_links(self, workspace_id: str, path: str) -> list[LinkResult]:
        with self._lock:
            index = self._require_index(workspace_id)
        return index.outgoing(path)

    def get_unresolved_links(
        self, workspace_id: str, path: str | None = None
    ) -> list[LinkResult]:
        with self._lock:
            index = self._require_index(workspace_id)
        return index.unresolved(path)

    def query_note_metadata(
        self, workspace_id: str, query: str
    ) -> MetadataQueryResult:
        with self._lock:
            index = self._require_index(workspace_id)
        return index.query_metadata(query)

    def list_metadata_facets(self, workspace_id: str) -> MetadataFacetsResult:
        with self._lock:
            index = self._require_index(workspace_id)
        return index.metadata_facets()

    def read_note(self, workspace_id: str, path: str) -> NoteSnapshot:
        with self._lock:
            return read_note(self._require_tree(workspace_id).root, path)

    def read_text_file(self, workspace_id: str, path: str) -> TextFileReadResult:
        with self._lock:
            return read_text_file(self._require_tree(workspace_id).root, path)

    def list_local_history(
        self, workspace_id: str, path: str
    ) -> LocalHistoryList:
        """List saved text versions and pin the disk version used for safe restore."""
        with self._lock:
            root = self._require_tree(workspace_id).root
            kind = file_open_kind(Path(path).name)
            if kind == "external":
                raise ValueError("Local history is only available for editable text files")
            if kind == "markdown":
                current = read_note(root, path)
            else:
                current_result = read_text_file(root, path)
                if not current_result["ok"]:
                    raise ValueError("Current file cannot be read as editable UTF-8 text")
                current = current_result
            return {
                "path": path,
                "current_version": current["version"],
                "entries": self._history.list_entries(root, path),
            }

    def get_local_history_usage(self, workspace_id: str) -> HistoryUsage:
        """Count retained snapshots for the active workspace on demand."""
        with self._lock:
            root = self._require_tree(workspace_id).root
        return self._history.workspace_usage(root)

    def get_local_history_snapshot(
        self, workspace_id: str, path: str, snapshot_id: str
    ) -> LocalHistorySnapshot:
        """Read one retained version for preview or comparison."""
        with self._lock:
            root = self._require_tree(workspace_id).root
            kind = file_open_kind(Path(path).name)
            if kind == "external":
                raise ValueError("Local history is only available for editable text files")
            if kind == "markdown":
                note_path(root, path)
            else:
                workspace_file_path(root, path)
            snapshot = self._history.read_snapshot(root, path, snapshot_id)
            body = (
                snapshot["data"][len(UTF8_BOM):]
                if snapshot["data"].startswith(UTF8_BOM)
                else snapshot["data"]
            )
            return {
                "id": snapshot["id"],
                "created_ns": snapshot["created_ns"],
                "version": snapshot["version"],
                "reason": snapshot["reason"],
                "content": body.decode("utf-8"),
                "has_bom": snapshot["data"].startswith(UTF8_BOM),
            }

    def restore_local_history_snapshot(
        self,
        workspace_id: str,
        path: str,
        snapshot_id: str,
        expected_version: str,
    ) -> NoteSnapshot | TextFileSnapshot:
        """Restore one snapshot only while the workspace file still matches the preview."""
        with self._lock:
            root = self._require_tree(workspace_id).root
            kind = file_open_kind(Path(path).name)
            if kind == "external":
                raise ValueError("Local history is only available for editable text files")
            if kind == "markdown":
                note_path(root, path)
            else:
                workspace_file_path(root, path)
            history_snapshot = self._history.read_snapshot(root, path, snapshot_id)
            if kind == "markdown":
                restored = restore_note_bytes(
                    root,
                    path,
                    history_snapshot["data"],
                    expected_version,
                    history=self._history,
                )
            else:
                restored = restore_text_file_bytes(
                    root,
                    path,
                    history_snapshot["data"],
                    expected_version,
                    history=self._history,
                )
            self._recheck_index(path)
            return restored

    def copy_local_history_snapshot(
        self,
        workspace_id: str,
        path: str,
        snapshot_id: str,
        target_path: str,
    ) -> WorkspaceFileCopy:
        """Create an exact-byte workspace copy of a saved history version."""
        with self._lock:
            tree = self._require_tree(workspace_id)
            kind = file_open_kind(Path(path).name)
            if kind == "external":
                raise ValueError("Local history is only available for editable text files")
            if kind == "markdown":
                note_path(tree.root, path)
            else:
                workspace_file_path(tree.root, path)
            snapshot = self._history.read_snapshot(tree.root, path, snapshot_id)
            result = create_workspace_file_copy(
                tree.root,
                target_path,
                snapshot["data"],
                source_relative=path,
            )
            parent = Path(target_path).parent.as_posix()
            tree.refresh(None if parent in ("", ".") else parent)
            self._update_catalog_path(result["path"])
            self._recheck_index(result["path"])
            return result

    def get_draft(
        self, workspace_id: str, path: str, revision: str | None = None
    ) -> recovery.DraftRevision | None:
        with self._lock:
            root = self._require_tree(workspace_id).root
            return recovery.load_draft(self._recovery_directory, root, path, revision)

    def get_drafts(self, workspace_id: str, path: str) -> list[recovery.DraftRevision]:
        with self._lock:
            root = self._require_tree(workspace_id).root
            return recovery.list_drafts(self._recovery_directory, root, path)

    def list_draft_paths(self, workspace_id: str) -> list[str]:
        with self._lock:
            root = self._require_tree(workspace_id).root
            drafts = recovery.list_drafts(self._recovery_directory, root)
        return sorted({draft["path"] for draft in drafts})

    def save_draft(self, workspace_id: str, path: str, text: str, version: str) -> str:
        with self._lock:
            root = self._require_tree(workspace_id).root
            return recovery.save_draft(self._recovery_directory, root, path, text, version)

    def discard_draft(self, workspace_id: str, path: str, revision: str) -> None:
        with self._lock:
            root = self._require_tree(workspace_id).root
            recovery.discard_draft(self._recovery_directory, root, path, revision)

    @staticmethod
    def _link_plan_exclusion(tree: FileTree) -> Callable[[str, bool], bool]:
        scope = load_workspace_settings(tree.root)["link_update_scope"]

        def is_excluded(path: str, is_directory: bool) -> bool:
            if scope == "include_hidden":
                return tree.ignore.is_internal_path(path)
            return tree.ignore.is_excluded(path, is_directory=is_directory)

        return is_excluded

    def list_plan_notes(self, workspace_id: str) -> list[str]:
        """List Markdown files to inspect while planning a move."""
        with self._lock:
            tree = self._require_tree(workspace_id)
            return list_markdown_notes(
                tree.root, is_excluded=self._link_plan_exclusion(tree)
            )

    def read_plan_notes(
        self, workspace_id: str, paths: list[str], start: int, max_bytes: int, max_notes: int
    ) -> NoteBatch:
        """Read the next bounded group of note snapshots for move planning."""
        with self._lock:
            root = self._require_tree(workspace_id).root
            return read_note_batch(root, paths, start, max_bytes, max_notes)

    def create_note(self, workspace_id: str, directory: str, name: str) -> str:
        """Create an empty Markdown note in the active workspace."""
        with self._lock:
            path = self._require_tree(workspace_id).create_entry(
                directory, markdown_name(name), False
            )
            self._update_catalog_path(path)
            self._recheck_index(path)
            return path

    def create_directory(self, workspace_id: str, directory: str, name: str) -> str:
        """Create one folder in the active workspace."""
        with self._lock:
            path = self._require_tree(workspace_id).create_entry(directory, name, True)
            self._update_catalog_path(path, is_directory=True)
            return path

    def create_text_file(self, workspace_id: str, relative_path: str) -> str:
        """Create one missing recognized Markdown/text/code file without overwriting."""
        with self._lock:
            tree = self._require_tree(workspace_id)
            target = workspace_file_path(tree.root, relative_path)
            canonical = target.relative_to(tree.root.resolve(strict=True)).as_posix()
            if target.suffix.lower() not in TEXT_ATTACHMENT_EXTENSIONS:
                raise ValueError(
                    "Automatic creation is only available for Markdown and recognized text or code files"
                )
            parent = Path(canonical).parent.as_posix()
            parent_key = "" if parent in ("", ".") else parent
            created = tree.create_entry(parent_key, target.name, False)
            self._update_catalog_path(created)
            self._recheck_index(created)
            return created

    def plan_link_targets(
        self,
        workspace_id: str,
        note: str,
        source: str,
        destination: str,
        targets: list[str],
    ) -> list[str | None]:
        """Calculate replacement link targets without modifying the workspace."""
        with self._lock:
            root = self._require_tree(workspace_id).root
            return resolve_moved_targets(root, note, source, destination, targets)

    def plan_link_targets_batch(
        self, workspace_id: str, source: str, destination: str, notes: list[NoteTargets]
    ) -> list[list[str | None]]:
        """Calculate target changes for a bounded group of Markdown notes."""
        if not isinstance(notes, list) or len(notes) > 100:
            raise ValueError("Expected at most 100 notes")
        if any(
            not isinstance(note, dict)
            or not isinstance(note.get("path"), str)
            or not isinstance(note.get("targets"), list)
            or not all(isinstance(target, str) for target in note["targets"])
            for note in notes
        ):
            raise ValueError("Invalid note targets")
        with self._lock:
            root = self._require_tree(workspace_id).root
            return [
                resolve_moved_targets(root, note["path"], source, destination, note["targets"])
                for note in notes
            ]

    def validate_link_plan(
        self,
        workspace_id: str,
        snapshots: list[NoteVersion],
        rewrites: list[NoteSnapshot],
    ) -> None:
        """Check a plan against the workspace without moving or writing files."""
        with self._lock:
            tree = self._require_tree(workspace_id)
            versions = validate_note_scan(
                tree.root, snapshots, is_excluded=self._link_plan_exclusion(tree)
            )
            validate_note_rewrites(tree.root, rewrites, versions)

    def commit_move(
        self,
        workspace_id: str,
        source: str,
        destination: str,
        snapshots: list[NoteVersion] | None,
        rewrites: list[NoteSnapshot],
    ) -> MoveResult:
        """Move one entry, then save the planned rewrites at their new paths."""
        with self._lock:
            tree = self._require_tree(workspace_id)

            def apply_moved_state(
                next_active: str | None, next_open: set[str]
            ) -> None:
                self._active_note = next_active
                self._open_notes = next_open

            def recheck_moved(target: str, is_dir: bool) -> None:
                if target == source and target != destination:
                    self._remove_catalog_path(target, is_directory=is_dir)
                else:
                    self._update_catalog_path(target, is_directory=is_dir)
                self._recheck_index(target, is_directory=is_dir)

            return commit_workspace_move(
                tree,
                self._history,
                source,
                destination,
                snapshots,
                rewrites,
                active_note=self._active_note,
                open_notes=self._open_notes,
                open_notes_registered=self._open_notes_registered,
                validate_link_plan=lambda s, r: self.validate_link_plan(
                    workspace_id, s, r
                ),
                on_paths_moved=apply_moved_state,
                recheck_index=recheck_moved,
                note_changed=self._note_changed,
            )

    def resolve_note_link(
        self, workspace_id: str, note: str, href: str
    ) -> dict[str, str | bool]:
        """Resolve a Markdown note link without opening it or discarding edits."""
        with self._lock:
            root = self._require_tree(workspace_id).root
            path, fragment = resolve_note_link(root, note, href)
            target = root / path
            is_file = False
            is_dir = False
            try:
                mode = target.stat().st_mode
                is_file = stat.S_ISREG(mode)
                is_dir = stat.S_ISDIR(mode)
            except (FileNotFoundError, NotADirectoryError):
                pass
            parent_exists = False
            if not is_file and not is_dir:
                try:
                    checked = workspace_file_path(root, path)
                    parent_exists = checked.parent.is_dir()
                except (ValueError, OSError):
                    parent_exists = False
            can_create = (
                not is_file
                and not is_dir
                and parent_exists
                and target.suffix.lower() in TEXT_ATTACHMENT_EXTENSIONS
            )
            return {
                "path": path,
                "fragment": fragment,
                "is_file": is_file,
                "parent_exists": parent_exists,
                "can_create": can_create,
            }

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

    def open_workspace_file(self, workspace_id: str, path: str) -> bool:
        """Open an allowed file or report that its extension is blocked."""
        with self._lock:
            target = self._workspace_file(workspace_id, path)
            blocked = load_settings(SETTINGS_PATH)["blocked_extensions"]
            if not isinstance(blocked, list):
                raise ValueError("Invalid blocked extensions")
            blocked_items: list[object] = blocked
            if target.suffix.lower() in (ext.lower() for ext in blocked_items if isinstance(ext, str)):
                return False
            if sys.platform == "win32":
                os.startfile(target)
            elif sys.platform == "darwin":
                subprocess.Popen(["open", str(target)])
            else:
                subprocess.Popen(["xdg-open", str(target)])
            return True

    def reveal_workspace_file(self, workspace_id: str, path: str) -> None:
        """Show a workspace file or folder in the file manager without opening it."""
        with self._lock:
            target = self._workspace_file(workspace_id, path, allow_directory=True)
            if sys.platform == "win32":
                subprocess.Popen(["explorer.exe", "/select,", str(target)])
            elif sys.platform == "darwin":
                subprocess.Popen(["open", "-R", str(target)])
            else:
                subprocess.Popen(["xdg-open", str(target.parent)])

    def set_blocked_extensions(self, extensions: list[str]) -> None:
        """Save the user-editable list of file extensions blocked from opening."""
        if not isinstance(extensions, list) or any(not isinstance(x, str) for x in extensions):
            raise ValueError("Expected a list of extensions")
        with self._lock:
            settings = load_settings(SETTINGS_PATH)
            settings["blocked_extensions"] = list(dict.fromkeys(x.strip().lower() for x in extensions))
            save_settings(SETTINGS_PATH, settings)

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

    def _read_http_file(self, workspace_id: str, path: str, kind: str) -> dict[str, object]:
        with self._lock:
            root = self._require_tree(workspace_id).root
        if kind == "note":
            snapshot = read_note(root, path)
            return {**snapshot, "ok": True}
        if kind == "text":
            return dict(read_text_file(root, path))
        raise ValueError(f"Unsupported file kind: {kind}")

    def open_external_link(self, url: str) -> None:
        """Open an ordinary web link in the user's default browser."""
        if not isinstance(url, str) or urlsplit(url).scheme.lower() not in (
            "http", "https"
        ):
            raise ValueError("Only HTTP and HTTPS links are supported")
        webbrowser.open(url)

    def _resolve_media(self, workspace_id: str, note: str, href: str) -> Path:
        with self._lock:
            root = self._require_tree(workspace_id).root
            path, fragment = resolve_note_link(root, note, href)
            if fragment:
                raise ValueError("Image fragments are not supported")
            return root / path

    def set_active_note(self, workspace_id: str, path: str) -> None:
        """Remember the active note for compatibility with older frontends."""
        with self._lock:
            root = self._require_tree(workspace_id).root
            self._active_note = os.path.normcase(
                os.path.abspath(note_path(root, path))
            )

    def set_open_files(self, workspace_id: str, paths: list[str]) -> None:
        """Replace the set of open workspace tabs watched for external changes."""
        if not isinstance(paths, list) or any(
            not isinstance(path, str) for path in paths
        ):
            raise ValueError("Expected a list of workspace-relative file paths")
        with self._lock:
            root = self._require_tree(workspace_id).root
            open_files = {
                os.path.normcase(os.path.abspath(workspace_file_path(root, path)))
                for path in paths
            }
            self._open_notes = open_files
            self._open_notes_registered = True
            if self._active_note not in open_files:
                self._active_note = None

    def check_session_paths(self, workspace_id: str, paths: list[str]) -> list[str]:
        """Return workspace-relative session paths that exist as openable regular files without reading full contents."""
        if not isinstance(paths, list) or any(
            not isinstance(path, str) for path in paths
        ):
            raise ValueError("Expected a list of workspace-relative file paths")
        existing: list[str] = []
        with self._lock:
            root = self._require_tree(workspace_id).root
            for rel in paths:
                try:
                    target = workspace_file_path(root, rel)
                    info = target.stat()
                    if not stat.S_ISREG(info.st_mode):
                        continue
                    if not rel.lower().endswith(".md"):
                        if info.st_size > TEXT_FILE_MAX_BYTES:
                            continue
                        with target.open("rb") as handle:
                            head = handle.read(8192)
                        if head.startswith(UTF16_UTF32_BOMS) or b"\x00" in head:
                            continue
                    existing.append(rel)
                except (ValueError, OSError):
                    continue
        return existing

    def set_open_notes(self, workspace_id: str, paths: list[str]) -> None:
        """Compatibility alias for replacing the set of watched open tabs."""
        self.set_open_files(workspace_id, paths)

    @staticmethod
    def _format_history_error(error: LocalHistoryStorageError) -> LocalHistoryStorageError:
        payload = json.dumps(error.to_payload(), ensure_ascii=False, separators=(",", ":"))
        return LocalHistoryStorageError(
            f"{error.message} [pynepad-history-error:{payload}]",
            category=error.category,
            operation=error.operation,
            error_code=error.error_code,
            path=error.path,
            errno_value=getattr(error, "errno", None),
            winerror_value=getattr(error, "winerror", None),
        )

    def save_note(
        self,
        workspace_id: str,
        path: str,
        content: str,
        version: str,
        has_bom: bool = False,
        diagnostic_source: object = "manual",
        skip_history: bool = False,
    ) -> NoteSnapshot:
        diagnostics = self._save_diagnostics
        source = (
            safe_save_source(diagnostic_source)
            if diagnostics is not None
            else "unknown"
        )
        phase: SavePhase = "workspace"

        def set_phase(next_phase: SavePhase) -> None:
            nonlocal phase
            phase = next_phase

        try:
            with self._lock:
                root = self._require_tree(workspace_id).root
                set_phase("validation")
                snapshot = save_note(
                    root,
                    path,
                    content,
                    version,
                    has_bom,
                    history=self._history,
                    skip_history=skip_history,
                    phase_callback=set_phase if diagnostics is not None else None,
                )
                set_phase("post_save_refresh")
                try:
                    self._recheck_index(path)
                except Exception:
                    pass
        except LocalHistoryStorageError as error:
            if diagnostics is not None:
                diagnostics.record(source, phase, error)
            raise self._format_history_error(error) from error
        except Exception as error:
            if diagnostics is not None:
                diagnostics.record(source, phase, error)
            raise
        if diagnostics is not None:
            diagnostics.record(source, "complete")
        return snapshot

    def save_text_file(
        self,
        workspace_id: str,
        path: str,
        content: str,
        version: str,
        has_bom: bool = False,
        diagnostic_source: object = "manual",
        skip_history: bool = False,
    ) -> TextFileSnapshot:
        diagnostics = self._save_diagnostics
        source = (
            safe_save_source(diagnostic_source)
            if diagnostics is not None
            else "unknown"
        )
        phase: SavePhase = "workspace"

        def set_phase(next_phase: SavePhase) -> None:
            nonlocal phase
            phase = next_phase

        try:
            with self._lock:
                tree = self._require_tree(workspace_id)
                set_phase("validation")
                snapshot = save_text_file(
                    tree.root,
                    path,
                    content,
                    version,
                    has_bom,
                    history=self._history,
                    skip_history=skip_history,
                    phase_callback=set_phase if diagnostics is not None else None,
                )
                if tree.ignore.is_ignore_file(Path(path)):
                    set_phase("post_save_refresh")
                    try:
                        tree.ignore_file_changed((tree.root / path, None))
                        self._recheck_index(path)
                    except Exception:
                        pass
        except LocalHistoryStorageError as error:
            if diagnostics is not None:
                diagnostics.record(source, phase, error)
            raise self._format_history_error(error) from error
        except Exception as error:
            if diagnostics is not None:
                diagnostics.record(source, phase, error)
            raise
        if diagnostics is not None:
            diagnostics.record(source, "complete")
        return snapshot

    def set_directory_visible(
        self, workspace_id: str, path: str, visible: bool
    ) -> TreeSnapshot:
        with self._lock:
            tree = self._require_tree(workspace_id)
            tree.set_visible(path, visible)
            return tree.snapshot()

    def set_tree_sort(self, workspace_id: str, sort_mode: str) -> TreeSnapshot:
        with self._lock:
            tree = self._require_tree(workspace_id)
            tree.set_sort(sort_mode)
            return tree.snapshot()

    def refresh_tree(self, workspace_id: str, path: str | None = None) -> TreeSnapshot:
        with self._lock:
            tree = self._require_tree(workspace_id)
            tree.refresh(path)
            return tree.snapshot()

    def close_workspace(self, workspace_id: str) -> None:
        with self._lock:
            self._require_tree(workspace_id)
            self._close_workspace()

    def _close_workspace(self) -> None:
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

    def _close(self) -> None:
        with self._lock:
            self._close_workspace()
        self._stopped = True
        self._signal_event.set()
        self._notifier.join(timeout=3)
