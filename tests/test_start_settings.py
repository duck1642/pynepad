"""Check startup reaches the frontend when configuration is invalid."""
import tempfile
import unittest
import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import start
from backend.app import bridge as bridge_module


class Event:
    def __iadd__(self, callback):
        return self


class StartupSettingsTests(unittest.TestCase):
    @unittest.skipUnless(sys.platform == "win32", "Windows shell identity")
    def test_taskbar_identity_uses_pynepad(self):
        with patch("ctypes.OleDLL") as dll:
            start.set_taskbar_identity()
            dll.return_value.SetCurrentProcessExplicitAppUserModelID.assert_called_once_with(
                "Pynepad.Desktop"
            )

    def test_invalid_settings_do_not_prevent_recovery_ui(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            settings = root / 'settings.json'
            raw = b'{"debug":'
            settings.write_bytes(raw)
            window = SimpleNamespace(events=SimpleNamespace(loaded=Event(), closing=Event()))
            media = SimpleNamespace(
                url='http://localhost/',
                file_url='http://localhost/file',
                graph_url='http://localhost/graph',
                graph_layout_url='http://localhost/graph-layout',
                close=lambda: None,
            )
            real_bridge = bridge_module.Bridge

            def create_bridge():
                return real_bridge(index_directory=root / 'index', recovery_directory=root / 'recovery')

            with patch.object(start, 'set_taskbar_identity') as identity, \
                 patch.object(bridge_module, 'SETTINGS_PATH', settings), \
                 patch.object(start, 'Bridge', side_effect=create_bridge), \
                 patch.object(start, 'MediaServer', return_value=media), \
                 patch.object(start.webview, 'create_window', return_value=window) as create_window, \
                 patch.object(start.webview, 'start') as run:
                start.run_window('http://localhost/')
                self.assertEqual(create_window.call_args.kwargs['min_size'], (480, 360))
                identity.assert_called_once_with()
                icon_name = "pynepad.ico" if sys.platform == "win32" else "pynepad-256.png"
                icon = Path(start.__file__).resolve().parent / "frontend" / "logo_ideas" / icon_name
                run.assert_called_once_with(debug=False, http_server=False, icon=str(icon))
                self.assertTrue(icon.is_file())
            self.assertEqual(settings.read_bytes(), raw)


if __name__ == '__main__':
    unittest.main()
