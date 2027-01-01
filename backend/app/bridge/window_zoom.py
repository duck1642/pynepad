"""Window lifecycle, notification loop, background color, and zoom controls."""

from backend.app.bridge._base import Window, _BridgeBase, _settings_path
from backend.app.settings import load_settings, normalize_window_state, save_settings
from backend.app.webview_zoom import is_valid_hex_color


class WindowZoomMixin(_BridgeBase):
    """Bridge methods for native window management, signals, and WebView2 zoom."""

    def _load_zoom_setting(self) -> object:
        return load_settings(_settings_path()).get("zoom")

    def _save_zoom_setting(self, percent: int) -> None:
        with self._lock:
            path = _settings_path()
            settings = load_settings(path)
            settings["zoom"] = percent
            save_settings(path, settings)

    def _on_window_loaded(self) -> None:
        """Apply persisted WebView2 zoom and subscribe to native zoom changes."""
        from backend.app import bridge as bridge_module

        self._zoom.on_window_loaded()
        if self._window_background is not None:
            bridge_module.set_window_background(self._window, self._window_background)

    def set_window_background(self, color: str) -> bool:
        """Validate and apply a #RRGGBB background color to the native window."""
        from backend.app import bridge as bridge_module

        if not is_valid_hex_color(color):
            return False
        self._window_background = color
        return bridge_module.set_window_background(self._window, color)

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

    def get_window_state(self) -> dict[str, object] | None:
        """Return the normalized persisted window state, or None if unset."""
        with self._lock:
            return normalize_window_state(load_settings(_settings_path()).get("window_state"))

    def set_window_state(self, state: object) -> dict[str, object] | None:
        """Validate, normalize, and persist optional window bounds and flags."""
        normalized = normalize_window_state(state)
        with self._lock:
            path = _settings_path()
            settings = load_settings(path)
            settings["window_state"] = normalized
            save_settings(path, settings)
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

    def _persist_window_state(self) -> None:
        """Capture and persist current native window geometry without disrupting close."""
        window = self._window
        if window is None:
            return
        raw: dict[str, object] = {}
        try:
            native = getattr(window, "native", None)
            native_state = getattr(native, "WindowState", None)
            native_state_text = str(native_state) if native_state is not None else ""
            is_maximized: bool | None = None
            if native_state_text.endswith("Minimized"):
                return
            if native_state_text.endswith("Maximized"):
                is_maximized = True
            elif native_state_text.endswith("Normal"):
                is_maximized = False
            else:
                if getattr(window, "minimized", None) is True:
                    return
                fallback_maximized = getattr(window, "maximized", None)
                if isinstance(fallback_maximized, bool):
                    is_maximized = fallback_maximized

            if is_maximized is True:
                restore_bounds = getattr(native, "RestoreBounds", None)
                if restore_bounds is not None and not getattr(
                    restore_bounds, "IsEmpty", False
                ):
                    for key, attr in (
                        ("width", "Width"),
                        ("height", "Height"),
                        ("x", "X"),
                        ("y", "Y"),
                    ):
                        value = getattr(restore_bounds, attr, None)
                        if type(value) is int and (
                            key not in ("width", "height") or value > 0
                        ):
                            raw[key] = value
            for key in ("width", "height", "x", "y"):
                if key in raw:
                    continue
                value = getattr(window, key, None)
                if type(value) is int:
                    raw[key] = value
            fullscreen = getattr(window, "fullscreen", None)
            if isinstance(fullscreen, bool):
                raw["fullscreen"] = fullscreen
            if is_maximized is not None:
                raw["maximized"] = is_maximized
        except Exception:
            return
        if not raw:
            return
        try:
            self.set_window_state(raw)
        except Exception:
            # Never block window closing or throw on unreadable settings/stub windows.
            pass

    def _request_close(self) -> bool:
        """Cancel native closing until the frontend resolves unsaved edits."""
        if self._allow_close:
            self._persist_window_state()
            return True
        with self._signal_lock:
            self._close_requested = True
            self._signal_event.set()
        return False

    def finish_close(self) -> None:
        """Close the window after the editor has approved the request."""
        self._persist_window_state()
        self._allow_close = True
        if self._window is not None:
            self._window.destroy()

    def _close(self) -> None:
        with self._lock:
            self._close_workspace()
        self._stopped = True
        self._signal_event.set()
        self._notifier.join(timeout=3)
