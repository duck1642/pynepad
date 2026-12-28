"""Unit tests for application settings, palette prefixes, shortcuts, and zoom."""

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from backend.app import bridge as bridge_mod
from backend.app.settings import (
    DEFAULT_PALETTE_PREFIXES,
    GRAPH_FPS_DEFAULT,
    GRAPH_FPS_MAX,
    GRAPH_FPS_MIN,
    SHORTCUT_ACTION_IDS,
    TAB_SIZE_DEFAULT,
    TAB_SIZE_MAX,
    TAB_SIZE_MIN,
    ZOOM_DEFAULT,
    ZOOM_MAX,
    ZOOM_MIN,
    default_settings,
    load_settings,
    save_settings,
    validate_palette_prefixes,
)


class SettingsTests(unittest.TestCase):
    def test_nested_missing_fields_backfill_without_overwriting_existing_values(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "settings.json"
            data = default_settings()
            data["interface_font"] = {"size": 16}
            data["selection_toolbar"] = {"mode": "auto"}
            data["shortcuts"] = {}
            raw = json.dumps(data)
            path.write_text(raw, encoding="utf-8")
            loaded = load_settings(path)
            self.assertEqual(loaded["interface_font"], {"family": ["system-ui"], "size": 16, "weight": 400})
            self.assertEqual(loaded["selection_toolbar"], {"mode": "auto", "delay": 500})
            self.assertEqual(loaded["shortcuts"], {})
            self.assertEqual(path.read_text(encoding="utf-8"), raw)

    def test_invalid_nested_value_reports_path_without_writing(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "settings.json"
            data = default_settings()
            data["selection_toolbar"] = {"delay": "bad"}
            raw = json.dumps(data)
            path.write_text(raw, encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "left unchanged") as error:
                load_settings(path)
            self.assertIn(str(path), str(error.exception))
            self.assertEqual(path.read_text(encoding="utf-8"), raw)
    def test_command_palette_in_shortcut_action_ids(self) -> None:
        self.assertIn("command_palette", SHORTCUT_ACTION_IDS)

    def test_legacy_settings_backfills_palette_prefixes_and_zoom(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "settings.json"
            legacy = {
                "language": "en",
                "workspaces": [],
                "editor": {"autosave": False, "auto_reload": True, "reload_notice": True, "find_replace": True},
                "debug": False,
                "blocked_extensions": [],
                "shortcuts": {},
            }
            path.write_text(json.dumps(legacy), encoding="utf-8")
            loaded = load_settings(path)
            self.assertEqual(loaded["palette_prefixes"], {})
            self.assertEqual(loaded["zoom"], ZOOM_DEFAULT)
            self.assertEqual(loaded["tab_size"], TAB_SIZE_DEFAULT)
            self.assertEqual(loaded["graph_fps"], GRAPH_FPS_DEFAULT)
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

    def test_interface_font_is_global_and_validated(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "settings.json"
            with patch.object(bridge_mod, "SETTINGS_PATH", path):
                bridge = bridge_mod.Bridge(recovery_directory=Path(tmp))
                font = {"family": ["Segoe UI"], "size": 15, "weight": 500}
                bridge.set_interface_font(font)
                for bad in ({"family": []}, {"size": 0}, {"weight": True}):
                    with self.assertRaises(ValueError):
                        bridge.set_interface_font({**font, **bad})
                self.assertEqual(load_settings(path)["interface_font"], font)
                legacy = load_settings(path)
                del legacy["interface_font"]
                path.write_text(json.dumps(legacy), encoding="utf-8")
                self.assertEqual(load_settings(path)["interface_font"],
                                 {"family": ["system-ui"], "size": 13, "weight": 400})

    def test_legacy_highlight_palette_migration(self) -> None:
        from backend.app.settings import validate_highlight_colors

        legacy = [
            {"id": "default", "hex": "#e2c968"},
            {"id": "yellow", "hex": "#dfc761"},
        ]
        self.assertEqual(validate_highlight_colors(legacy), [
            {"id": "yellow", "hex": "#e2c968", "is_default": True},
        ])
        legacy[1]["hex"] = "#ffeedd"
        migrated = validate_highlight_colors(legacy)
        self.assertEqual(migrated[1], legacy[1])
        self.assertEqual(migrated[0]["hex"], "#e2c968")
        self.assertTrue(migrated[0]["is_default"])
        self.assertEqual(validate_highlight_colors(migrated), migrated)

    def test_highlight_colors_persist_and_reject_duplicates(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "settings.json"
            with patch.object(bridge_mod, "SETTINGS_PATH", path):
                b = bridge_mod.Bridge(recovery_directory=Path(tmp))
                valid = [
                    {"id": "yellow", "hex": "#e2c968", "is_default": True},
                    {"id": "urgent", "hex": "#e08f6a"},
                ]
                self.assertEqual(b.set_highlight_colors(valid), valid)
                self.assertEqual(load_settings(path)["highlight_colors"], valid)
                # Uppercase hex and padded id normalize on write and load
                padded = [{"id": " DEFAULT ", "hex": "#E2C968"}, {"id": "a" * 32, "hex": "#ABCDEF"}]
                expected_norm = [
                    {"id": "yellow", "hex": "#e2c968", "is_default": True},
                    {"id": "a" * 32, "hex": "#abcdef"},
                ]
                self.assertEqual(b.set_highlight_colors(padded), expected_norm)
                raw = json.loads(path.read_text(encoding="utf-8"))
                raw["highlight_colors"] = padded
                path.write_text(json.dumps(raw), encoding="utf-8")
                self.assertEqual(load_settings(path)["highlight_colors"], expected_norm)
                archived = [valid[0], {**valid[1], "archived": True}]
                self.assertEqual(b.set_highlight_colors(archived), archived)
                self.assertEqual(load_settings(path)["highlight_colors"], archived)
                b.set_highlight_colors(valid)
                invalid_payloads: list[object] = [
                    [{**valid[0], "archived": True}],
                    [valid[0], {**valid[1], "is_default": True}],
                    [valid[0], {**valid[1], "archived": 1}],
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

    def test_find_replace_is_app_scoped_and_persisted(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "settings.json"
            with patch.object(bridge_mod, "SETTINGS_PATH", path):
                bridge = bridge_mod.Bridge(recovery_directory=Path(tmp))
                self.assertTrue(load_settings(path)["editor"]["find_replace"])
                for enabled in (False, True):
                    bridge.set_editor_preference("find_replace", enabled)
                    self.assertIs(load_settings(path)["editor"]["find_replace"], enabled)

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

    def test_bridge_graph_fps_validation_and_persistence(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "settings.json"
            with patch.object(bridge_mod, "SETTINGS_PATH", path):
                b = bridge_mod.Bridge(recovery_directory=Path(tmp))
                self.assertEqual(load_settings(path)["graph_fps"], GRAPH_FPS_DEFAULT)
                for valid in (GRAPH_FPS_MIN, 60, 120, GRAPH_FPS_MAX):
                    self.assertEqual(b.set_graph_fps(valid), valid)
                    self.assertEqual(load_settings(path)["graph_fps"], valid)
                for bad_range in (29, 145, 0, -60):
                    with self.assertRaises(ValueError):
                        b.set_graph_fps(bad_range)
                for bad_type in (True, False, "60", 60.0):
                    with self.assertRaises(TypeError):
                        b.set_graph_fps(bad_type)  # type: ignore[arg-type]
                self.assertEqual(load_settings(path)["graph_fps"], GRAPH_FPS_MAX)
                legacy = default_settings()
                del legacy["graph_fps"]
                raw = json.dumps(legacy)
                path.write_text(raw, encoding="utf-8")
                with self.assertLogs("backend.app.settings", level="WARNING") as logs:
                    loaded = load_settings(path)
                self.assertEqual(loaded["graph_fps"], GRAPH_FPS_DEFAULT)
                self.assertTrue(any("graph_fps" in msg for msg in logs.output))
                self.assertEqual(path.read_text(encoding="utf-8"), raw)

    def test_utf8_bom_read_and_bom_free_write(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "settings.json"
            data = default_settings()
            data["zoom"] = 120
            path.write_bytes(b"\xef\xbb\xbf" + json.dumps(data).encode("utf-8"))
            loaded = load_settings(path)
            self.assertEqual(loaded["zoom"], 120)
            save_settings(path, loaded)
            self.assertFalse(path.read_bytes().startswith(b"\xef\xbb\xbf"))
            self.assertEqual(load_settings(path), loaded)

    def test_missing_fields_and_partial_editor_backfill_with_warning_without_rewriting(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "settings.json"
            raw = json.dumps({"language": "tr", "editor": {"autosave": True}})
            path.write_text(raw, encoding="utf-8")
            with self.assertLogs("backend.app.settings", level="WARNING") as logs:
                loaded = load_settings(path)
            self.assertEqual(loaded["language"], "tr")
            self.assertEqual(loaded["workspaces"], [])
            self.assertEqual(
                loaded["editor"],
                {"autosave": True, "auto_reload": True, "reload_notice": True, "find_replace": True},
            )
            self.assertTrue(any("workspaces" in msg and "editor.auto_reload" in msg for msg in logs.output))
            self.assertEqual(path.read_text(encoding="utf-8"), raw)

    def test_corrupt_invalid_utf8_and_non_object_json_preserve_file(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "settings.json"
            for label, payload in (
                ("corrupt_json", b"{bad json"),
                ("invalid_utf8", b"\xff\xfe"),
                ("non_object", b"[]"),
            ):
                with self.subTest(case=label):
                    path.write_bytes(payload)
                    with self.assertRaises(ValueError) as ctx:
                        load_settings(path)
                    message = str(ctx.exception)
                    self.assertIn(str(path), message)
                    self.assertIn("left unchanged", message)
                    self.assertEqual(path.read_bytes(), payload)

    def test_invalid_and_unknown_fields_still_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "settings.json"
            bad_zoom = {**default_settings(), "zoom": 999}
            raw_bad_zoom = json.dumps(bad_zoom).encode("utf-8")
            path.write_bytes(raw_bad_zoom)
            with self.assertRaisesRegex(ValueError, "zoom"):
                load_settings(path)
            self.assertEqual(path.read_bytes(), raw_bad_zoom)

            unknown = {**default_settings(), "unexpected_key": True}
            raw_unknown = json.dumps(unknown).encode("utf-8")
            path.write_bytes(raw_unknown)
            with self.assertRaisesRegex(ValueError, "unexpected_key"):
                load_settings(path)
            self.assertEqual(path.read_bytes(), raw_unknown)


if __name__ == "__main__":
    unittest.main()
