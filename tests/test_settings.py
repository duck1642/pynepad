"""Unit tests for application settings, palette prefixes, shortcuts, and zoom."""

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from backend.app import bridge as bridge_mod
from backend.app.settings import (
    DEFAULT_PALETTE_PREFIXES,
    SHORTCUT_ACTION_IDS,
    TAB_SIZE_DEFAULT,
    TAB_SIZE_MAX,
    TAB_SIZE_MIN,
    ZOOM_DEFAULT,
    ZOOM_MAX,
    ZOOM_MIN,
    load_settings,
    save_settings,
    validate_palette_prefixes,
)


class SettingsTests(unittest.TestCase):
    def test_command_palette_in_shortcut_action_ids(self) -> None:
        self.assertIn("command_palette", SHORTCUT_ACTION_IDS)

    def test_legacy_settings_backfills_palette_prefixes_and_zoom(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "settings.json"
            legacy = {
                "language": "en",
                "workspaces": [],
                "editor": {"autosave": False, "auto_reload": True, "reload_notice": True},
                "debug": False,
                "blocked_extensions": [],
                "shortcuts": {},
            }
            path.write_text(json.dumps(legacy), encoding="utf-8")
            loaded = load_settings(path)
            self.assertEqual(loaded["palette_prefixes"], {})
            self.assertEqual(loaded["zoom"], ZOOM_DEFAULT)
            self.assertEqual(loaded["tab_size"], TAB_SIZE_DEFAULT)
            self.assertEqual(loaded["selection_toolbar"], {"mode": "off", "delay": 500})

    def test_selection_toolbar_settings_persist_and_reject_invalid_values(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "settings.json"
            with patch.object(bridge_mod, "SETTINGS_PATH", path):
                b = bridge_mod.Bridge(recovery_directory=Path(tmp))
                self.assertEqual(b.set_selection_toolbar("auto", 250), {"mode": "auto", "delay": 250})
                self.assertEqual(load_settings(path)["selection_toolbar"], {"mode": "auto", "delay": 250})
                for mode, delay in [("invalid", 250), ("auto", -1), ("auto", True), ("auto", 300)]:
                    with self.subTest(mode=mode, delay=delay), self.assertRaises(ValueError):
                        b.set_selection_toolbar(mode, delay)
                self.assertEqual(load_settings(path)["selection_toolbar"], {"mode": "auto", "delay": 250})

    def test_highlight_colors_persist_and_reject_duplicates(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "settings.json"
            with patch.object(bridge_mod, "SETTINGS_PATH", path):
                b = bridge_mod.Bridge(recovery_directory=Path(tmp))
                valid = [
                    {"id": "default", "hex": "#e2c968"},
                    {"id": "urgent", "hex": "#e08f6a"},
                ]
                self.assertEqual(b.set_highlight_colors(valid), valid)
                self.assertEqual(load_settings(path)["highlight_colors"], valid)
                # Uppercase hex and padded id normalize on write and load
                padded = [{"id": " DEFAULT ", "hex": "#E2C968"}, {"id": "a" * 32, "hex": "#ABCDEF"}]
                expected_norm = [{"id": "default", "hex": "#e2c968"}, {"id": "a" * 32, "hex": "#abcdef"}]
                self.assertEqual(b.set_highlight_colors(padded), expected_norm)
                raw = json.loads(path.read_text(encoding="utf-8"))
                raw["highlight_colors"] = padded
                path.write_text(json.dumps(raw), encoding="utf-8")
                self.assertEqual(load_settings(path)["highlight_colors"], expected_norm)
                b.set_highlight_colors(valid)
                invalid_payloads: list[object] = [
                    "red",
                    {"default": "#e2c968"},
                    [],
                    [{"id": "default", "hex": "#e2c968", "extra": "x"}],
                    [{"id": "default", "hex": "#fff"}],
                    [{"id": "default", "hex": ""}],
                    [{"id": "default", "hex": "#e2c968"}, {"id": "", "hex": "#112233"}],
                    [{"id": "default", "hex": "#e2c968"}, {"id": "   ", "hex": "#112233"}],
                    [{"id": "default", "hex": "#e2c968"}, {"id": "a" * 33, "hex": "#112233"}],
                    [{"id": "default", "hex": "#e2c968"}, {"id": "DEFAULT", "hex": "#112233"}],
                    [{"id": "default", "hex": "#e2c968"}, {"id": "dup", "hex": "#E2C968"}],
                    [{"id": "blue", "hex": "#89bce5"}],
                ]
                for payload in invalid_payloads:
                    with self.subTest(payload=payload), self.assertRaises(ValueError):
                        b.set_highlight_colors(payload)  # type: ignore[arg-type]
                self.assertEqual(load_settings(path)["highlight_colors"], valid)

    def test_validate_palette_prefixes_accepts_valid_and_atomic_swap(self) -> None:
        validate_palette_prefixes({})
        validate_palette_prefixes({"content": "!"})
        validate_palette_prefixes({"command": "?", "content": ">"})
        validate_palette_prefixes({"metadata": "$", "heading": "~"})

    def test_validate_palette_prefixes_rejects_invalid_values(self) -> None:
        invalid_cases = [
            "not-a-dict",
            {"unknown": "!"},
            {"content": ""},
            {"content": "!!"},
            {"content": "a"},
            {"content": "1"},
            {"content": " "},
            {"content": "\n"},
            {"content": "\\"},
            {"content": "\u2800"},  # Braille pattern blank
            {"content": "🔍"},      # Non-BMP emoji/symbol
            {"content": ">"},       # Collides with default command prefix
            {"command": "!", "content": "!"},
        ]
        for case in invalid_cases:
            with self.subTest(case=case):
                with self.assertRaises(ValueError):
                    validate_palette_prefixes(case)

    def test_bridge_set_palette_prefixes_stores_overrides_only(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "settings.json"
            with patch.object(bridge_mod, "SETTINGS_PATH", path):
                b = bridge_mod.Bridge(recovery_directory=Path(tmp))
                saved = b.set_palette_prefixes(
                    {"content": "!", "command": DEFAULT_PALETTE_PREFIXES["command"]}
                )
                self.assertEqual(saved, {"content": "!"})
                self.assertEqual(load_settings(path)["palette_prefixes"], {"content": "!"})

                swapped = b.set_palette_prefixes({"command": "?", "content": ">"})
                self.assertEqual(swapped, {"command": "?", "content": ">"})
                self.assertEqual(load_settings(path)["palette_prefixes"], {"command": "?", "content": ">"})

                with self.assertRaises(ValueError):
                    b.set_palette_prefixes({"content": "🔍"})
                self.assertEqual(load_settings(path)["palette_prefixes"], {"command": "?", "content": ">"})

                self.assertEqual(b.set_palette_prefixes({}), {})
                self.assertEqual(load_settings(path)["palette_prefixes"], {})

    def test_bridge_zoom_clamps_steps_and_persists(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "settings.json"
            with patch.object(bridge_mod, "SETTINGS_PATH", path):
                b = bridge_mod.Bridge(recovery_directory=Path(tmp))
                self.assertEqual(b.get_zoom(), ZOOM_DEFAULT)
                self.assertEqual(b.zoom_in(), 110)
                self.assertEqual(b.zoom_out(), 100)
                self.assertEqual(b.set_zoom(500), ZOOM_MAX)
                self.assertEqual(b.set_zoom(10), ZOOM_MIN)
                self.assertEqual(b.reset_zoom(), ZOOM_DEFAULT)
                self.assertEqual(load_settings(path)["zoom"], ZOOM_DEFAULT)
                with self.assertRaises(TypeError):
                    b.set_zoom(True)  # type: ignore[arg-type]

    def test_bridge_tab_size_validation_and_persistence(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "settings.json"
            with patch.object(bridge_mod, "SETTINGS_PATH", path):
                b = bridge_mod.Bridge(recovery_directory=Path(tmp))
                self.assertEqual(load_settings(path)["tab_size"], 4)
                for valid in (TAB_SIZE_MIN, 4, TAB_SIZE_MAX):
                    self.assertEqual(b.set_tab_size(valid), valid)
                    self.assertEqual(load_settings(path)["tab_size"], valid)
                for bad_range in (1, 9, 0, -2):
                    with self.assertRaises(ValueError):
                        b.set_tab_size(bad_range)
                for bad_type in (True, "4", 4.0):
                    with self.assertRaises(TypeError):
                        b.set_tab_size(bad_type)  # type: ignore[arg-type]


if __name__ == "__main__":
    unittest.main()
