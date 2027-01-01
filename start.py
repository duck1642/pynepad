"""Open the bundled desktop app or start the frontend development server."""

import inspect
import socket
import subprocess
import sys
import time
from pathlib import Path
from urllib.error import URLError
from urllib.request import urlopen

import webview

from backend.app.bridge import Bridge
from backend.app.settings import normalize_window_state
from backend.app.webview_zoom import (
    DEFAULT_WINDOW_BACKGROUND,
    THEME_BACKGROUND_COLORS,
)
from backend.services.media import MediaServer

_WINDOW_STATE_KWARGS: tuple[str, ...] = (
    "width",
    "height",
    "x",
    "y",
    "fullscreen",
    "maximized",
)


def _virtual_screen_bounds() -> tuple[int, int, int, int] | None:
    """Return (left, top, right, bottom) for the active Windows virtual screen."""
    if sys.platform != "win32":
        return None
    import ctypes

    try:
        user32 = ctypes.windll.user32
        left = int(user32.GetSystemMetrics(76))
        top = int(user32.GetSystemMetrics(77))
        width = int(user32.GetSystemMetrics(78))
        height = int(user32.GetSystemMetrics(79))
        if width <= 0 or height <= 0:
            return None
        return (left, top, left + width, top + height)
    except Exception:
        return None


def _drop_offscreen_coords(state: dict[str, object]) -> dict[str, object]:
    """Drop saved x/y coordinates if the window title area falls outside active monitors."""
    x = state.get("x")
    y = state.get("y")
    if not isinstance(x, int) or not isinstance(y, int):
        return state
    bounds = _virtual_screen_bounds()
    if bounds is None:
        return state
    left, top, right, bottom = bounds
    raw_w = state.get("width")
    width = raw_w if isinstance(raw_w, int) and raw_w > 0 else 1000
    visible_x = min(x + width, right) - max(x, left)
    visible_y = min(y + 60, bottom) - max(y, top)
    if visible_x < 100 or visible_y < 40:
        return {k: v for k, v in state.items() if k not in ("x", "y")}
    return state


def _resolve_window_state_kwargs(bridge: Bridge) -> dict[str, object]:
    """Resolve supported persisted window geometry kwargs without risking startup failure."""
    try:
        state = normalize_window_state(bridge.get_window_state())
    except Exception:
        return {}
    if not state:
        return {}
    try:
        parameters = inspect.signature(webview.create_window).parameters
    except (TypeError, ValueError):
        parameters = None
    has_var_kwargs = (
        parameters is None
        or any(
            param.kind == inspect.Parameter.VAR_KEYWORD
            for param in parameters.values()
        )
    )
    return _drop_offscreen_coords({
        key: state[key]
        for key in _WINDOW_STATE_KWARGS
        if key in state and (has_var_kwargs or (parameters is not None and key in parameters))
    })


def _resolve_window_background(bridge: Bridge) -> str:
    """Resolve the startup window background color without risking startup failure."""
    try:
        settings = bridge.get_settings()
        workspaces = settings.get("workspaces")
        if isinstance(workspaces, list) and workspaces and isinstance(workspaces[-1], str):
            ws_settings = bridge.get_workspace_settings(workspaces[-1])
            appearance = ws_settings.get("appearance")
            if isinstance(appearance, dict):
                theme = appearance.get("theme")
                if isinstance(theme, str) and theme in THEME_BACKGROUND_COLORS:
                    return THEME_BACKGROUND_COLORS[theme]
    except Exception:
        pass
    return DEFAULT_WINDOW_BACKGROUND


def set_taskbar_identity() -> None:
    """Group Python-launched windows under pynepad before WinForms creates them."""
    if sys.platform != "win32":
        return
    import ctypes

    try:
        ctypes.OleDLL("shell32").SetCurrentProcessExplicitAppUserModelID("Pynepad.Desktop")
    except OSError as error:
        # An unavailable shell must not prevent opening the editor.
        if sys.stderr is not None:
            print(f"Could not set the pynepad taskbar identity: {error}", file=sys.stderr)


def available_port() -> int:
    """Choose an available local port for the development server."""
    with socket.socket() as connection:
        connection.bind(("127.0.0.1", 0))
        return connection.getsockname()[1]


def wait_for_vite(process: subprocess.Popen[bytes], address: str) -> None:
    """Wait until Vite responds or report a startup failure."""
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError("Vite stopped before it was ready")

        try:
            with urlopen(f"{address}/@vite/client", timeout=1) as response:
                if response.status == 200:
                    return
        except (URLError, TimeoutError):
            time.sleep(0.2)

    raise TimeoutError("Vite did not become ready within 30 seconds")


def run_window(
    address: str,
    *,
    serve_files: bool = False,
    bridge: Bridge | None = None,
    window_title: str = "pynepad",
) -> None:
    """Start PyWebView for the given local frontend."""
    set_taskbar_identity()
    bridge = bridge or Bridge()
    media = MediaServer(
        bridge._resolve_media,
        read_file=bridge._read_http_file,
        read_graph=bridge._read_http_graph,
        read_graph_layout=bridge._read_http_graph_layout,
        write_graph_layout=bridge._write_http_graph_layout,
    )
    bridge._media_url = media.url
    bridge._file_read_url = media.file_url
    bridge._graph_url = media.graph_url
    bridge._graph_layout_url = media.graph_layout_url
    try:
        background_color = _resolve_window_background(bridge)
        window_kwargs = _resolve_window_state_kwargs(bridge)
        # PyWebView's create_window signature has incomplete type information.
        window = webview.create_window(  # pyright: ignore[reportUnknownMemberType]
            window_title,
            address,
            js_api=bridge,
            min_size=(480, 360),
            background_color=background_color,
            **window_kwargs,
        )
        if window is None:
            raise RuntimeError("PyWebView window could not be created")
        # PyWebView types Window.state as a property rather than its state object.
        bridge._attach_window(window)  # pyright: ignore[reportArgumentType]
        window.events.loaded += bridge._on_window_loaded
        window.events.closing += bridge._request_close
        webview.settings["OPEN_DEVTOOLS_IN_DEBUG"] = False
        try:
            debug = bridge.get_settings()["debug"]
        except (OSError, ValueError):
            # Let the frontend show the settings recovery notice. Keep the
            # original file untouched and disable debug while it is unreadable.
            debug = False
        icon_name = "pynepad.ico" if sys.platform == "win32" else "pynepad-256.png"
        icon = Path(__file__).resolve().parent / "frontend" / "logo_ideas" / icon_name
        webview.start(debug=debug is True, http_server=serve_files, icon=str(icon))
    finally:
        media.close()
        bridge._close()


def main(*, vite_env: dict[str, str] | None = None) -> None:
    frontend_dir = Path(__file__).resolve().parent / "frontend"
    if getattr(sys, "frozen", False):
        run_window(str(frontend_dir / "index.html"), serve_files=True)
        return

    vite_script = frontend_dir / "node_modules" / "vite" / "bin" / "vite.js"
    if not vite_script.is_file():
        raise FileNotFoundError("Vite is missing; install the frontend dependencies")

    port = available_port()
    address = f"http://127.0.0.1:{port}"
    process = subprocess.Popen(
        [
            "node",
            str(vite_script),
            "--host",
            "127.0.0.1",
            "--port",
            str(port),
            "--strictPort",
        ],
        cwd=frontend_dir,
        env=vite_env,
        creationflags=subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0,
    )

    try:
        wait_for_vite(process, address)
        print(f"Vite is ready: {address}")
        run_window(address)
    finally:
        if process.poll() is None:
            process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()


if __name__ == "__main__":
    main()
