"""Tests for native Windows window/WebView2 background synchronization."""

import sys
import tempfile
import types
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import start
from backend.app import bridge as bridge_module
from backend.app.webview_zoom import (
    DEFAULT_WINDOW_BACKGROUND,
    THEME_BACKGROUND_COLORS,
    set_window_background,
)


class _Event:
    def __iadd__(self, callback):
        return self


class WindowBackgroundTests(unittest.TestCase):
    def test_theme_background_colors_match_tokens_css(self):
        self.assertEqual(
            THEME_BACKGROUND_COLORS,
            {
                "warm-charcoal": "#141210",
                "warm-paper": "#ebe5d9",
                "sage-dark": "#121412",
                "sage-light": "#eae7df",
            },
        )
        self.assertEqual(DEFAULT_WINDOW_BACKGROUND, "#141210")

    def test_invalid_hex_colors_rejected_without_invoking(self):
        invoke = MagicMock(return_value=True)
        window = SimpleNamespace(native=SimpleNamespace(webview=SimpleNamespace()))
        for bad in ("", "#fff", "#12345g", "141210", "#141210ff", "red", None, 123):
            with self.subTest(bad=bad):
                self.assertFalse(set_window_background(window, bad, invoke=invoke))  # type: ignore[arg-type]
        invoke.assert_not_called()

    def test_none_window_returns_false_without_invoking(self):
        invoke = MagicMock(return_value=True)
        self.assertFalse(set_window_background(None, "#ebe5d9", invoke=invoke))
        invoke.assert_not_called()

    def test_valid_hex_sets_form_and_webview_background(self):
        wv = SimpleNamespace(DefaultBackgroundColor=None)
        form = SimpleNamespace(BackColor=None, webview=wv)
        window = SimpleNamespace(native=form)

        translated = []

        def fake_from_html(hex_color: str) -> str:
            translated.append(hex_color)
            return f"COLOR({hex_color})"

        fake_drawing = types.ModuleType("System.Drawing")
        fake_drawing.ColorTranslator = SimpleNamespace(FromHtml=fake_from_html)  # type: ignore[attr-defined]
        fake_system = types.ModuleType("System")
        fake_system.Drawing = fake_drawing  # type: ignore[attr-defined]

        def fake_invoke(target, fn):
            self.assertIs(target, window)
            fn(wv)
            return True

        with patch.dict(sys.modules, {"System": fake_system, "System.Drawing": fake_drawing}):
            ok = set_window_background(window, "#121412", invoke=fake_invoke)

        self.assertTrue(ok)
        self.assertEqual(translated, ["#121412"])
        self.assertEqual(form.BackColor, "COLOR(#121412)")
        self.assertEqual(wv.DefaultBackgroundColor, "COLOR(#121412)")

    def test_invoke_error_returns_false_safely(self):
        window = SimpleNamespace(native=SimpleNamespace(webview=SimpleNamespace()))

        def boom(_window, _fn):
            raise RuntimeError("disposed")

        self.assertFalse(set_window_background(window, "#eae7df", invoke=boom))

    def test_bridge_stores_color_until_window_loaded(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            bridge = bridge_module.Bridge(
                index_directory=root / "index", recovery_directory=root / "recovery"
            )
            try:
                with patch.object(bridge_module, "set_window_background", return_value=True) as setter:
                    self.assertFalse(bridge.set_window_background("not-a-color"))
                    setter.assert_not_called()

                    bridge.set_window_background("#ebe5d9")
                    setter.assert_called_once_with(None, "#ebe5d9")

                    fake_window = SimpleNamespace(state={})
                    bridge._attach_window(fake_window)  # type: ignore[arg-type]
                    bridge._zoom.on_window_loaded = MagicMock()  # type: ignore[method-assign]
                    bridge._on_window_loaded()
                    self.assertEqual(setter.call_args_list[-1].args, (fake_window, "#ebe5d9"))
            finally:
                bridge._close()

    def test_run_window_passes_default_background_color(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            settings = root / "settings.json"
            settings.write_bytes(b'{"debug":')
            window = SimpleNamespace(events=SimpleNamespace(loaded=_Event(), closing=_Event()))
            media = SimpleNamespace(
                url="http://localhost/",
                file_url="http://localhost/file",
                graph_url="http://localhost/graph",
                graph_layout_url="http://localhost/graph-layout",
                close=lambda: None,
            )
            real_bridge = bridge_module.Bridge

            def create_bridge():
                return real_bridge(index_directory=root / "index", recovery_directory=root / "recovery")

            with patch.object(start, "set_taskbar_identity"), \
                 patch.object(bridge_module, "SETTINGS_PATH", settings), \
                 patch.object(start, "Bridge", side_effect=create_bridge), \
                 patch.object(start, "MediaServer", return_value=media), \
                 patch.object(start.webview, "create_window", return_value=window) as create_window, \
                 patch.object(start.webview, "start"):
                start.run_window("http://localhost/")
                self.assertEqual(create_window.call_args.kwargs["background_color"], "#141210")

    def test_run_window_resolves_workspace_theme_background(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            ws = root / "notes"
            ws.mkdir()
            (ws / ".pynepad.json").write_text('{"appearance": {"theme": "sage-dark"}}', encoding="utf-8")
            window = SimpleNamespace(events=SimpleNamespace(loaded=_Event(), closing=_Event()))
            media = SimpleNamespace(
                url="http://localhost/",
                file_url="http://localhost/file",
                graph_url="http://localhost/graph",
                graph_layout_url="http://localhost/graph-layout",
                close=lambda: None,
            )
            bridge = MagicMock()
            bridge.get_settings.return_value = {"workspaces": [str(ws)], "debug": False}
            bridge.get_workspace_settings.return_value = {"appearance": {"theme": "sage-dark"}}

            with patch.object(start, "set_taskbar_identity"), \
                 patch.object(start, "MediaServer", return_value=media), \
                 patch.object(start.webview, "create_window", return_value=window) as create_window, \
                 patch.object(start.webview, "start"):
                start.run_window("http://localhost/", bridge=bridge)
                self.assertEqual(create_window.call_args.kwargs["background_color"], "#121412")


if __name__ == "__main__":
    unittest.main()
