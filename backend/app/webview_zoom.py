"""Native WebView2 UI-thread dispatch and persisted zoom management."""

import re
import threading
from collections.abc import Callable

from backend.app.settings import ZOOM_DEFAULT, ZOOM_MAX, ZOOM_MIN, ZOOM_STEP

ZOOM_SAVE_DEBOUNCE_SECONDS = 0.25

HEX_COLOR_RE = re.compile(r"^#[0-9a-fA-F]{6}$")
DEFAULT_WINDOW_BACKGROUND = "#141210"
THEME_BACKGROUND_COLORS: dict[str, str] = {
    "warm-charcoal": "#141210",
    "warm-paper": "#ebe5d9",
    "sage-dark": "#121412",
    "sage-light": "#eae7df",
}


def is_valid_hex_color(value: object) -> bool:
    """Return True only for strict #RRGGBB hex color strings."""
    return isinstance(value, str) and HEX_COLOR_RE.fullmatch(value) is not None


def invoke_webview(window: object, fn: Callable[[object], None]) -> bool:
    """Run a callback against the native WebView2 control on its UI thread."""
    form = getattr(window, "native", None)
    wv = getattr(form, "webview", None)
    if form is None or wv is None:
        return False
    if getattr(form, "IsDisposed", False) or not getattr(form, "IsHandleCreated", True):
        return False
    from System import Action

    if getattr(form, "InvokeRequired", False):
        form.Invoke(Action(lambda: fn(wv)))
    else:
        fn(wv)
    return True


def set_window_background(
    window: object | None,
    hex_color: str,
    invoke: Callable[[object, Callable[[object], None]], bool] = invoke_webview,
) -> bool:
    """Set WinForms Form.BackColor and WebView2 DefaultBackgroundColor on the UI thread."""
    if not is_valid_hex_color(hex_color) or window is None:
        return False
    form = getattr(window, "native", None)

    def apply(wv: object) -> None:
        from System.Drawing import ColorTranslator

        color = ColorTranslator.FromHtml(hex_color)
        if form is not None:
            form.BackColor = color  # type: ignore[attr-defined]
        wv.DefaultBackgroundColor = color  # type: ignore[attr-defined]

    try:
        return bool(invoke(window, apply))
    except Exception:
        return False


class ZoomController:
    """Manage clamped, debounced, persisted WebView2 zoom state."""

    def __init__(
        self,
        *,
        get_window: Callable[[], object | None],
        on_zoom_changed: Callable[[], None],
        load_zoom: Callable[[], object],
        save_zoom: Callable[[int], None],
        invoke: Callable[[object, Callable[[object], None]], bool] = invoke_webview,
    ) -> None:
        self._get_window = get_window
        self._on_zoom_changed = on_zoom_changed
        self._save_zoom = save_zoom
        self._invoke = invoke
        self._lock = threading.Lock()
        self._save_timer: threading.Timer | None = None
        self._applying = False
        self._generation = 0
        self._handler: object | None = None
        self._percent = ZOOM_DEFAULT
        try:
            initial_zoom = load_zoom()
            if type(initial_zoom) is int and ZOOM_MIN <= initial_zoom <= ZOOM_MAX:
                self._percent = initial_zoom
        except Exception:
            pass

    def _schedule_save(self, percent: int) -> None:
        with self._lock:
            self._generation += 1
            generation = self._generation
            old_timer = self._save_timer
            if old_timer is not None:
                old_timer.cancel()

            def persist() -> None:
                with self._lock:
                    if generation != self._generation:
                        return
                try:
                    self._save_zoom(percent)
                except Exception:
                    pass

            timer = threading.Timer(ZOOM_SAVE_DEBOUNCE_SECONDS, persist)
            timer.daemon = True
            self._save_timer = timer
            timer.start()

    def _apply_to_webview(self, percent: int, generation: int) -> None:
        def apply(wv: object) -> None:
            with self._lock:
                if generation != self._generation:
                    return
            self._applying = True
            try:
                wv.ZoomFactor = percent / 100.0  # type: ignore[attr-defined]
            finally:
                self._applying = False

        try:
            self._invoke(self._get_window(), apply)
        except Exception:
            pass

    def on_window_loaded(self) -> None:
        """Apply persisted WebView2 zoom and subscribe to native zoom changes."""

        def setup(wv: object) -> None:
            def on_zoom_changed(_sender: object, _args: object) -> None:
                if self._applying:
                    return
                raw = getattr(wv, "ZoomFactor", None)
                if raw is None:
                    return
                rounded = round(float(raw) * 100)
                actual = max(ZOOM_MIN, min(ZOOM_MAX, rounded))
                if rounded != actual:
                    self._applying = True
                    try:
                        wv.ZoomFactor = actual / 100.0  # type: ignore[attr-defined]
                    finally:
                        self._applying = False
                with self._lock:
                    if actual == self._percent:
                        return
                    self._percent = actual
                self._schedule_save(actual)
                self._on_zoom_changed()

            if self._handler is None:
                self._handler = on_zoom_changed
                wv.ZoomFactorChanged += on_zoom_changed  # type: ignore[attr-defined]
            with self._lock:
                initial = self._percent
            self._applying = True
            try:
                wv.ZoomFactor = initial / 100.0  # type: ignore[attr-defined]
            finally:
                self._applying = False

        try:
            self._invoke(self._get_window(), setup)
        except Exception:
            pass

    def get_zoom(self) -> int:
        """Return the current application zoom percentage."""
        with self._lock:
            return self._percent

    def set_zoom(self, percent: int) -> int:
        """Clamp, persist, and apply application zoom percentage."""
        if type(percent) is not int:
            raise TypeError("zoom must be an integer percentage")
        clamped = max(ZOOM_MIN, min(ZOOM_MAX, percent))
        with self._lock:
            self._percent = clamped
            self._generation += 1
            generation = self._generation
            old_timer = self._save_timer
            self._save_timer = None
        if old_timer is not None:
            old_timer.cancel()
        self._save_zoom(clamped)
        self._apply_to_webview(clamped, generation)
        return clamped

    def zoom_in(self) -> int:
        """Increase zoom to the next step."""
        with self._lock:
            target = min(ZOOM_MAX, ((self._percent // ZOOM_STEP) + 1) * ZOOM_STEP)
        return self.set_zoom(target)

    def zoom_out(self) -> int:
        """Decrease zoom to the previous step."""
        with self._lock:
            target = max(ZOOM_MIN, ((self._percent - 1) // ZOOM_STEP) * ZOOM_STEP)
        return self.set_zoom(target)

    def reset_zoom(self) -> int:
        """Reset application zoom to 100%."""
        return self.set_zoom(ZOOM_DEFAULT)
