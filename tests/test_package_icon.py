"""Inspect the Windows packager invocation without downloading or building."""
import tempfile
import unittest
import importlib.util
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    "package_windows_test", Path(__file__).resolve().parents[1] / "scripts" / "package_windows.py"
)
assert spec and spec.loader
package_windows = importlib.util.module_from_spec(spec)
spec.loader.exec_module(package_windows)


class PackageIconTests(unittest.TestCase):
    def test_pyinstaller_receives_approved_icon_and_runtime_assets(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            (root / 'frontend' / 'dist').mkdir(parents=True)
            (root / 'frontend' / 'dist' / 'index.html').write_text('test')
            (root / 'frontend' / 'logo_ideas').mkdir()
            (root / 'frontend' / 'logo_ideas' / 'pynepad.ico').write_bytes(b'ico')
            (root / 'frontend' / 'logo_ideas' / 'pynepad-256.png').write_bytes(b'png')
            (root / 'licenses' / 'cosmos-gl').mkdir(parents=True)
            (root / 'licenses' / 'cosmos-gl' / 'LICENSE').write_text('mit')
            (root / 'pyproject.toml').write_text('[project]\nname = "pynepad"\nversion = "0.2.3"\n', encoding='utf-8')
            captured_version_text = {}

            def fake_run(cmd, **_kwargs):
                vf = Path(cmd[cmd.index('--version-file') + 1])
                captured_version_text['text'] = vf.read_text(encoding='utf-8')

            with patch.object(package_windows, 'ROOT', root), \
                 patch.object(package_windows.sys, 'platform', 'win32'), \
                 patch.object(package_windows.platform, 'machine', return_value='AMD64'), \
                 patch.object(package_windows, 'download_ripgrep', return_value=root / 'rg.exe'), \
                 patch.object(package_windows, 'build_markdown_extension', return_value=root / 'extension.pyd'), \
                 patch.object(package_windows.subprocess, 'run', side_effect=fake_run) as run:
                package_windows.main([])
            args = run.call_args.args[0]
            self.assertEqual(args[args.index('--icon') + 1], str(root / 'frontend' / 'logo_ideas' / 'pynepad.ico'))
            self.assertIn('--version-file', args)
            self.assertIn("StringStruct('FileDescription', 'pynepad')", captured_version_text['text'])
            self.assertIn("StringStruct('ProductName', 'pynepad')", captured_version_text['text'])
            self.assertIn("StringStruct('OriginalFilename', 'pynepad.exe')", captured_version_text['text'])
            self.assertIn("StringStruct('FileVersion', '0.2.3.0')", captured_version_text['text'])
            self.assertIn(f"{root / 'frontend' / 'logo_ideas' / 'pynepad.ico'};frontend/logo_ideas", args)
            self.assertIn(f"{root / 'frontend' / 'logo_ideas' / 'pynepad-256.png'};frontend/logo_ideas", args)


if __name__ == '__main__':
    unittest.main()
