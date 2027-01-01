"""Application settings, workspace registry, workspace settings, and templates."""

from pathlib import Path

from backend.app.bridge._base import _BridgeBase, _settings_path
from backend.app.settings import (
    DEFAULT_PALETTE_PREFIXES,
    GRAPH_FPS_MAX,
    GRAPH_FPS_MIN,
    SHORTCUT_ACTION_IDS,
    STARTUP_MODE_DEFAULT,
    STARTUP_MODES,
    TAB_SIZE_MAX,
    TAB_SIZE_MIN,
    default_editor_settings,
    load_settings,
    save_settings,
    validate_highlight_colors,
    validate_palette_prefixes,
)
from backend.app.workspace import (
    DEFAULT_ATTACHMENT_FOLDER,
    load_workspace_settings,
    save_workspace_settings,
    update_workspace_appearance,
    validate_template_date_format,
    validate_workspace_homepage,
)
from backend.modules.notes import NoteSnapshot
from backend.services.attachments import validate_attachment_folder
from backend.services.templates import (
    list_workspace_templates,
    read_workspace_template,
    validate_template_folder,
)


class WorkspaceSettingsMixin(_BridgeBase):
    """Bridge methods for global preferences, workspace registry, and templates."""

    def get_settings(self) -> dict[str, object]:
        with self._lock:
            return load_settings(_settings_path())

    def choose_workspace_directory(self) -> str | None:
        """Ask the user to select a folder; cancellation leaves settings unchanged."""
        import webview

        window = self._window
        if window is None:
            raise RuntimeError("Application window is not ready")
        selected = window.create_file_dialog(webview.FileDialog.FOLDER)
        return str(selected[0]) if selected else None

    def add_workspace(self, workspace_root: str) -> list[str]:
        """Register an existing directory without changing its contents."""
        if not isinstance(workspace_root, str) or not workspace_root.strip():
            raise ValueError("A workspace directory is required")
        with self._lock:
            root = Path(workspace_root).expanduser().resolve(strict=True)
            if not root.is_dir():
                raise NotADirectoryError(str(root))
            path = _settings_path()
            settings = load_settings(path)
            paths = settings["workspaces"]
            if not isinstance(paths, list) or any(not isinstance(p, str) for p in paths):
                raise ValueError("Invalid workspace list")
            if any(
                self._workspace_path_key(p) == self._workspace_path_key(str(root))
                for p in paths
            ):
                raise ValueError("Workspace is already registered")
            result = [*paths, str(root)]
            settings["workspaces"] = result
            save_settings(path, settings)
            return result

    def remove_workspace(self, workspace_root: str) -> list[str]:
        """Remove a workspace from the list without deleting its files."""
        if not isinstance(workspace_root, str) or not workspace_root.strip():
            raise ValueError("A workspace path is required")
        with self._lock:
            path = _settings_path()
            settings = load_settings(path)
            paths = settings["workspaces"]
            if not isinstance(paths, list) or any(not isinstance(p, str) for p in paths):
                raise ValueError("Invalid workspace list")
            key = self._workspace_path_key(workspace_root)
            result = [p for p in paths if self._workspace_path_key(p) != key]
            if len(result) == len(paths):
                raise ValueError("Workspace is not registered")
            settings["workspaces"] = result
            last = settings.get("last_workspace")
            if isinstance(last, str) and self._workspace_path_key(last) == key:
                settings["last_workspace"] = None
            active_id: str | None = None
            if self._tree is not None:
                matches_active = self._is_active_workspace(workspace_root)
                if not matches_active:
                    try:
                        target_resolved = self._workspace_path_key(
                            str(Path(workspace_root).expanduser().resolve(strict=False))
                        )
                        active_resolved = self._workspace_path_key(
                            str(self._tree.root.resolve(strict=False))
                        )
                        matches_active = target_resolved == active_resolved
                    except OSError:
                        matches_active = False
                if matches_active:
                    active_id = self._tree.workspace_id
            save_settings(path, settings)
            if active_id is not None:
                self._close_workspace(active_id)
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
            path = _settings_path()
            settings = load_settings(path)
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
            last = settings.get("last_workspace")
            if isinstance(last, str) and _matches_old(last):
                settings["last_workspace"] = str(root)
            save_settings(path, settings)
            return result

    def set_interface_font(self, font: dict[str, object]) -> None:
        """Persist the interface font independently of the active workspace."""
        with self._lock:
            path = _settings_path()
            settings = load_settings(path)
            settings["interface_font"] = font
            save_settings(path, settings)

    def set_tab_size(self, tab_size: int) -> int:
        """Validate and persist editor tab indentation width in spaces."""
        if type(tab_size) is not int:
            raise TypeError("tab_size must be an integer")
        if not TAB_SIZE_MIN <= tab_size <= TAB_SIZE_MAX:
            raise ValueError(
                f"tab_size must be between {TAB_SIZE_MIN} and {TAB_SIZE_MAX}"
            )
        with self._lock:
            path = _settings_path()
            settings = load_settings(path)
            settings["tab_size"] = tab_size
            save_settings(path, settings)
            return tab_size

    def set_graph_fps(self, fps: int) -> int:
        """Validate and persist the target frame rate for Graph View."""
        if type(fps) is not int:
            raise TypeError("graph_fps must be an integer")
        if not GRAPH_FPS_MIN <= fps <= GRAPH_FPS_MAX:
            raise ValueError(
                f"graph_fps must be between {GRAPH_FPS_MIN} and {GRAPH_FPS_MAX}"
            )
        with self._lock:
            path = _settings_path()
            settings = load_settings(path)
            settings["graph_fps"] = fps
            save_settings(path, settings)
            return fps

    def set_selection_toolbar(self, mode: str, delay: int) -> dict[str, object]:
        """Persist the selection toolbar trigger and a predefined delay."""
        if (
            mode not in ("off", "auto", "context")
            or type(delay) is not int
            or delay not in (0, 250, 500, 900)
        ):
            raise ValueError("Invalid selection toolbar mode or delay")
        with self._lock:
            path = _settings_path()
            settings = load_settings(path)
            settings["selection_toolbar"] = {"mode": mode, "delay": delay}
            save_settings(path, settings)
            return {"mode": mode, "delay": delay}

    def set_highlight_colors(
        self, colors: list[dict[str, object]]
    ) -> list[dict[str, object]]:
        """Persist validated custom highlight colors without duplicates."""
        normalized = validate_highlight_colors(colors)
        with self._lock:
            path = _settings_path()
            settings = load_settings(path)
            settings["highlight_colors"] = normalized
            save_settings(path, settings)
            return normalized

    def set_debug(self, enabled: bool) -> None:
        """Save the debug preference for the next application launch."""
        if not isinstance(enabled, bool):
            raise TypeError("debug must be a boolean")
        with self._lock:
            path = _settings_path()
            settings = load_settings(path)
            settings["debug"] = enabled
            save_settings(path, settings)

    def get_startup_mode(self) -> str:
        """Return the configured application startup mode ('picker' or 'last')."""
        with self._lock:
            value = load_settings(_settings_path()).get("startup_mode", STARTUP_MODE_DEFAULT)
            return value if isinstance(value, str) and value in STARTUP_MODES else STARTUP_MODE_DEFAULT

    def set_startup_mode(self, mode: str) -> str:
        """Validate and persist the application startup mode ('picker' or 'last')."""
        if not isinstance(mode, str) or mode not in STARTUP_MODES:
            raise ValueError("startup_mode must be 'picker' or 'last'")
        with self._lock:
            path = _settings_path()
            settings = load_settings(path)
            settings["startup_mode"] = mode
            save_settings(path, settings)
            return mode

    def get_last_workspace(self) -> str | None:
        """Return the registered path for the last successfully opened workspace, if any."""
        with self._lock:
            settings = load_settings(_settings_path())
            last = settings.get("last_workspace")
            if not isinstance(last, str) or not last.strip():
                return None
            paths = settings.get("workspaces")
            if not isinstance(paths, list):
                return None
            last_key = self._workspace_path_key(last)
            for entry in paths:
                if isinstance(entry, str) and self._workspace_path_key(entry) == last_key:
                    return entry
            return None

    def set_last_workspace(self, workspace_root: str | None) -> str | None:
        """Persist the last successfully opened workspace path without reordering workspaces."""
        if workspace_root is not None and not isinstance(workspace_root, str):
            raise TypeError("workspace_root must be a string or null")
        with self._lock:
            path = _settings_path()
            settings = load_settings(path)
            if workspace_root is None or not workspace_root.strip():
                settings["last_workspace"] = None
                save_settings(path, settings)
                return None
            target = str(Path(workspace_root).expanduser().resolve(strict=False))
            target_key = self._workspace_path_key(target)
            stored = target
            paths = settings.get("workspaces")
            if isinstance(paths, list):
                for entry in paths:
                    if isinstance(entry, str):
                        try:
                            entry_resolved = self._workspace_path_key(
                                str(Path(entry).expanduser().resolve(strict=False))
                            )
                        except OSError:
                            entry_resolved = self._workspace_path_key(entry)
                        if (
                            self._workspace_path_key(entry) == target_key
                            or entry_resolved == target_key
                        ):
                            stored = entry
                            break
            settings["last_workspace"] = stored
            save_settings(path, settings)
            return stored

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
            path = _settings_path()
            settings = load_settings(path)
            settings["shortcuts"] = cleaned
            save_settings(path, settings)
            return cleaned

    def set_palette_prefixes(self, prefixes: dict[str, str]) -> dict[str, str]:
        """Save command palette prefix overrides atomically."""
        if not isinstance(prefixes, dict):
            raise TypeError(
                "palette_prefixes must be a dictionary of mode ids to symbols"
            )
        validate_palette_prefixes(prefixes)
        overrides = {
            mode: char
            for mode, char in prefixes.items()
            if char != DEFAULT_PALETTE_PREFIXES[mode]
        }
        with self._lock:
            path = _settings_path()
            settings = load_settings(path)
            settings["palette_prefixes"] = overrides
            save_settings(path, settings)
            return overrides

    def set_editor_preference(self, name: str, value: bool) -> None:
        """Update one editor preference without replacing workspace choices."""
        if name not in default_editor_settings():
            raise ValueError("Unknown editor preference")
        if not isinstance(value, bool):
            raise TypeError("Editor preference must be a boolean")
        with self._lock:
            path = _settings_path()
            settings = load_settings(path)
            editor = settings["editor"]
            if not isinstance(editor, dict):
                raise ValueError("Invalid editor preferences")
            editor[name] = value
            save_settings(path, settings)

    def set_blocked_extensions(self, extensions: list[str]) -> None:
        """Save the user-editable list of file extensions blocked from opening."""
        if not isinstance(extensions, list) or any(
            not isinstance(x, str) for x in extensions
        ):
            raise ValueError("Expected a list of extensions")
        with self._lock:
            path = _settings_path()
            settings = load_settings(path)
            settings["blocked_extensions"] = list(
                dict.fromkeys(x.strip().lower() for x in extensions)
            )
            save_settings(path, settings)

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
            raise TypeError(
                "Attachment folder must be a workspace-relative path or null"
            )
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

    def set_workspace_homepage(self, workspace_id: str, homepage: str | None) -> str:
        """Save an optional workspace-relative homepage note path."""
        normalized = "" if homepage is None else validate_workspace_homepage(homepage)
        with self._lock:
            tree = self._require_tree(workspace_id)
            if normalized:
                target = (tree.root / normalized).resolve(strict=False)
                if not target.is_relative_to(tree.root.resolve()):
                    raise ValueError("homepage must be workspace-relative")
            settings = load_workspace_settings(tree.root)
            settings["homepage"] = normalized
            save_workspace_settings(tree.root, settings)
            return normalized
