"""Check workspace appearance settings and their bridge update path."""

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from backend.app.bridge import Bridge
from backend.app.workspace import (
    create_workspace_settings,
    default_workspace_settings,
    load_workspace_settings,
    save_workspace_settings,
)


class WorkspaceSettingsTests(unittest.TestCase):
    def test_nested_backfill_and_legacy_fields_survive_bridge_save(self) -> None:
        root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        create_workspace_settings(root)
        path = root / ".pynepad" / "settings.json"
        data = json.loads(path.read_text(encoding="utf-8"))
        data["appearance"]["fonts"] = {"body": ["Georgia"]}
        data["appearance"]["font_sizes"] = {"body": 19}
        data["appearance"]["font_weights"] = {"body": 600}
        data["appearance"]["file_icons"] = {"extensions": {".foo": "code"}}
        data["appearance"]["custom_themes"] = {}
        data["appearance"]["markdown"]["heading_underlines"] = ["h1"]
        data["excluded_files"] = ["private.md"]
        path.write_text(json.dumps(data), encoding="utf-8")
        bridge = self._make_bridge()
        loaded = bridge.get_workspace_settings(str(root))
        appearance = loaded["appearance"]
        self.assertEqual(appearance["fonts"]["body"], ["Georgia"])
        self.assertEqual(appearance["fonts"]["monospace"], ["monospace"])
        self.assertEqual(appearance["font_sizes"]["body"], 19)
        self.assertEqual(appearance["font_weights"]["ui"], 400)
        self.assertEqual(appearance["file_icons"]["extensions"], {".foo": "code"})
        self.assertEqual(appearance["custom_themes"], {})
        save_workspace_settings(root, loaded)
        saved = json.loads(path.read_text(encoding="utf-8"))
        self.assertEqual(saved["excluded_files"], ["private.md"])
        self.assertEqual(saved["appearance"]["markdown"]["heading_underlines"], ["h1"])

    def test_save_refuses_to_replace_corrupt_existing_settings(self) -> None:
        root = Path(self.enterContext(tempfile.TemporaryDirectory())).resolve()
        create_workspace_settings(root)
        path = root / ".pynepad" / "settings.json"
        raw = b'{"broken":'
        path.write_bytes(raw)
        with self.assertRaisesRegex(ValueError, "left unchanged"):
            save_workspace_settings(root, default_workspace_settings())
        self.assertEqual(path.read_bytes(), raw)
    def _make_bridge(self) -> Bridge:
        app_data = Path(self.enterContext(tempfile.TemporaryDirectory()))
        bridge = Bridge(
            index_directory=app_data / "indexes",
            recovery_directory=app_data,
        )
        self.addCleanup(bridge._close)
        return bridge

    def test_new_items_folder_and_recursive_search(self) -> None:
        directory = self.enterContext(tempfile.TemporaryDirectory())
        root = Path(directory)
        (root / "nested").mkdir()
        (root / "nested" / "Example.md").write_text("test", encoding="utf-8")
        bridge = self._make_bridge()
        workspace_id = bridge.open_workspace(str(root))["workspace_id"]
        self.addCleanup(lambda: bridge.close_workspace(workspace_id))
        bridge.set_new_items_folder(workspace_id, "nested")
        self.assertEqual(load_workspace_settings(root)["new_notes_folder"], "nested")
        self.assertEqual(bridge.create_note(workspace_id, "nested", "New"), "nested/New.md")
        self.assertEqual(bridge.search_workspace(workspace_id, "example")["items"], [{"path": "nested/Example.md", "is_directory": False}])
        with self.assertRaises((ValueError, FileNotFoundError)):
            bridge.set_new_items_folder(workspace_id, "../outside")
        self.assertEqual(load_workspace_settings(root)["new_notes_folder"], "nested")

    def test_default_markdown_note_mode_can_be_changed_per_workspace(self) -> None:
        directory = self.enterContext(tempfile.TemporaryDirectory())
        root = Path(directory)
        bridge = self._make_bridge()
        workspace_id = bridge.open_workspace(str(root))["workspace_id"]
        self.addCleanup(lambda: bridge.close_workspace(workspace_id))

        settings = bridge.get_workspace_settings(str(root))
        self.assertEqual(settings["default_note_mode"], "live")
        for mode in ("source", "read", "live"):
            with self.subTest(mode=mode):
                bridge.set_default_note_mode(workspace_id, mode)
                settings = load_workspace_settings(root)
                self.assertEqual(settings["default_note_mode"], mode)

        with self.assertRaisesRegex(ValueError, "default_note_mode"):
            bridge.set_default_note_mode(workspace_id, "preview")
        self.assertEqual(load_workspace_settings(root)["default_note_mode"], "live")

    def test_defaults_include_workspace_appearance(self) -> None:
        settings = default_workspace_settings()
        appearance = settings["appearance"]
        assert isinstance(appearance, dict)
        self.assertEqual(appearance["theme"], "warm-charcoal")
        self.assertNotIn("surface_mode", appearance)
        self.assertEqual(appearance["page_width"], "96ch")
        self.assertEqual(appearance["file_icons"], {"set": "minimal", "extensions": {}})

    def test_retired_exclusions_are_preserved_when_saving_settings(self) -> None:
        directory = self.enterContext(tempfile.TemporaryDirectory())
        root = Path(directory)
        create_workspace_settings(root)
        path = root / ".pynepad" / "settings.json"
        retired = {
            "separate_excluded_from_index": True,
            "excluded_files": ["draft.md"],
            "excluded_folders": ["archive"],
            "not_indexed_files": ["reference.md"],
            "not_indexed_folders": ["logs"],
        }
        defaults = default_workspace_settings()
        self.assertTrue(defaults.keys().isdisjoint(retired))
        created = json.loads(path.read_text(encoding="utf-8"))
        self.assertTrue(created.keys().isdisjoint(retired))
        current = {**defaults, "attachment_folder": "assets"}
        legacy = json.dumps({**current, **retired})
        path.write_text(legacy, encoding="utf-8")

        loaded = load_workspace_settings(root)
        self.assertEqual(loaded, current)
        self.assertEqual(path.read_text(encoding="utf-8"), legacy)
        save_workspace_settings(root, loaded)
        self.assertEqual(json.loads(path.read_text(encoding="utf-8")), {**current, **retired})

    def test_unknown_theme_and_icon_set_ids_are_preserved(self) -> None:
        directory = self.enterContext(tempfile.TemporaryDirectory())
        root = Path(directory)
        create_workspace_settings(root)
        settings = load_workspace_settings(root)
        appearance = settings["appearance"]
        assert isinstance(appearance, dict)
        appearance["theme"] = "third-party-theme"
        appearance["file_icons"] = {"set": "third-party-icons", "extensions": {}}
        save_workspace_settings(root, settings)

        loaded = load_workspace_settings(root)
        loaded_appearance = loaded["appearance"]
        assert isinstance(loaded_appearance, dict)
        self.assertEqual(loaded_appearance["theme"], "third-party-theme")
        self.assertEqual(
            loaded_appearance["file_icons"],
            {"set": "third-party-icons", "extensions": {}},
        )

    def test_bridge_updates_appearance_and_preserves_other_settings(self) -> None:
        directory = self.enterContext(tempfile.TemporaryDirectory())
        root = Path(directory)
        create_workspace_settings(root)
        settings = load_workspace_settings(root)
        settings["automatic_link_update"] = False
        settings["attachment_folder"] = "assets"
        save_workspace_settings(root, settings)

        bridge = self._make_bridge()
        snapshot = bridge.open_workspace(str(root))
        self.addCleanup(lambda: bridge.close_workspace(snapshot["workspace_id"]))

        bridge.set_workspace_appearance(
            snapshot["workspace_id"],
            {"theme": "warm-paper", "page_width": "74ch"},
        )

        updated = load_workspace_settings(root)
        appearance = updated["appearance"]
        assert isinstance(appearance, dict)
        self.assertEqual(appearance["theme"], "warm-paper")
        self.assertNotIn("surface_mode", appearance)
        self.assertEqual(appearance["page_width"], "74ch")
        self.assertFalse(updated["automatic_link_update"])
        self.assertEqual(updated["attachment_folder"], "assets")

    def test_appearance_update_rejects_workspace_id_from_another_context(self) -> None:
        directory = self.enterContext(tempfile.TemporaryDirectory())
        root = Path(directory)
        create_workspace_settings(root)
        original = (root / ".pynepad" / "settings.json").read_text(encoding="utf-8")

        bridge = self._make_bridge()
        snapshot = bridge.open_workspace(str(root))
        self.addCleanup(lambda: bridge.close_workspace(snapshot["workspace_id"]))

        with self.assertRaisesRegex(ValueError, "no longer active"):
            bridge.set_workspace_appearance(
                "another-workspace", {"theme": "warm-paper"}
            )

        self.assertEqual(
            (root / ".pynepad" / "settings.json").read_text(encoding="utf-8"),
            original,
        )

    def test_failed_appearance_replacement_preserves_previous_file(self) -> None:
        directory = self.enterContext(tempfile.TemporaryDirectory())
        root = Path(directory)
        create_workspace_settings(root)
        path = root / ".pynepad" / "settings.json"
        original = path.read_text(encoding="utf-8")
        bridge = self._make_bridge()
        snapshot = bridge.open_workspace(str(root))
        self.addCleanup(lambda: bridge.close_workspace(snapshot["workspace_id"]))

        with patch("backend.app.workspace.os.replace", side_effect=OSError):
            with self.assertRaises(OSError):
                bridge.set_workspace_appearance(
                    snapshot["workspace_id"], {"theme": "warm-paper"}
                )

        self.assertEqual(path.read_text(encoding="utf-8"), original)
        self.assertEqual(list(path.parent.iterdir()), [path])

    def test_workspace_settings_reject_unknown_appearance_fields(self) -> None:
        settings = default_workspace_settings()
        appearance = settings["appearance"]
        assert isinstance(appearance, dict)
        appearance["future_field"] = True
        directory = self.enterContext(tempfile.TemporaryDirectory())
        root = Path(directory)
        path = root / ".pynepad" / "settings.json"
        path.parent.mkdir(parents=True)
        path.write_text(json.dumps(settings), encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "appearance contains"):
            load_workspace_settings(root)

    def test_font_weights_defaults_and_legacy_file_compatibility(self) -> None:
        directory = self.enterContext(tempfile.TemporaryDirectory())
        root = Path(directory)
        legacy = default_workspace_settings()
        appearance = legacy["appearance"]
        assert isinstance(appearance, dict)
        del appearance["font_weights"]
        path = root / ".pynepad" / "settings.json"
        path.parent.mkdir(parents=True)
        path.write_text(json.dumps(legacy), encoding="utf-8")

        loaded = load_workspace_settings(root)
        loaded_appearance = loaded["appearance"]
        assert isinstance(loaded_appearance, dict)
        self.assertEqual(loaded_appearance["font_weights"], {"ui": 400, "body": 400, "monospace": 400})

        bridge = self._make_bridge()
        snapshot = bridge.open_workspace(str(root))
        self.addCleanup(lambda: bridge.close_workspace(snapshot["workspace_id"]))
        bridge.set_workspace_appearance(
            snapshot["workspace_id"],
            {"font_weights": {"ui": 500, "body": 400, "monospace": 500}},
        )
        updated = load_workspace_settings(root)["appearance"]
        assert isinstance(updated, dict)
        self.assertEqual(updated["font_weights"], {"ui": 500, "body": 400, "monospace": 500})

    def test_markdown_appearance_defaults_legacy_and_validation(self) -> None:
        directory = self.enterContext(tempfile.TemporaryDirectory())
        root = Path(directory)
        legacy = default_workspace_settings()
        appearance = legacy["appearance"]
        assert isinstance(appearance, dict)
        self.assertEqual(
            appearance["markdown"],
            {
                "heading_font": None,
                "heading_weight": None,
                "heading_italic": False,
                "blockquote_weight": None,
                "blockquote_italic": False,
                "strike_completed": True,
                "link_underline": True,
                "table_striped": False,
                "frontmatter_font": "mono",
            },
        )
        del appearance["markdown"]
        path = root / ".pynepad" / "settings.json"
        path.parent.mkdir(parents=True)
        path.write_text(json.dumps(legacy), encoding="utf-8")

        loaded = load_workspace_settings(root)
        loaded_appearance = loaded["appearance"]
        assert isinstance(loaded_appearance, dict)
        self.assertEqual(
            loaded_appearance["markdown"],
            {
                "heading_font": None,
                "heading_weight": None,
                "heading_italic": False,
                "blockquote_weight": None,
                "blockquote_italic": False,
                "strike_completed": True,
                "link_underline": True,
                "table_striped": False,
                "frontmatter_font": "mono",
            },
        )

        # Partial markdown object in legacy file is backfilled with defaults.
        loaded_appearance["markdown"] = {"heading_italic": True}
        path.write_text(json.dumps(loaded), encoding="utf-8")
        partial_loaded = load_workspace_settings(root)["appearance"]
        assert isinstance(partial_loaded, dict)
        self.assertEqual(
            partial_loaded["markdown"],
            {
                "heading_font": None,
                "heading_weight": None,
                "heading_italic": True,
                "blockquote_weight": None,
                "blockquote_italic": False,
                "strike_completed": True,
                "link_underline": True,
                "table_striped": False,
                "frontmatter_font": "mono",
            },
        )

        bridge = self._make_bridge()
        snapshot = bridge.open_workspace(str(root))
        self.addCleanup(lambda: bridge.close_workspace(snapshot["workspace_id"]))
        bridge.set_workspace_appearance(
            snapshot["workspace_id"],
            {
                "theme_overrides": {"warm-charcoal": {"h1": "#ff6633", "bold": "#33aaff"}},
                "markdown": {
                    "heading_font": ["Georgia", "serif"],
                    "heading_weight": 700,
                    "heading_italic": True,
                    "blockquote_weight": 500,
                    "blockquote_italic": True,
                    "strike_completed": False,
                    "link_underline": False,
                    "table_striped": True,
                    "frontmatter_font": "body",
                },
            },
        )
        updated = load_workspace_settings(root)["appearance"]
        assert isinstance(updated, dict)
        self.assertEqual(updated["theme_overrides"], {"warm-charcoal": {"h1": "#ff6633", "bold": "#33aaff"}})
        self.assertEqual(
            updated["markdown"],
            {
                "heading_font": ["Georgia", "serif"],
                "heading_weight": 700,
                "heading_italic": True,
                "blockquote_weight": 500,
                "blockquote_italic": True,
                "strike_completed": False,
                "link_underline": False,
                "table_striped": True,
                "frontmatter_font": "body",
            },
        )

        markdown = updated["markdown"]
        assert isinstance(markdown, dict)
        invalid_patches: list[dict[str, object]] = [
            {"markdown": {**markdown, "strike_completed": 1}},
            {"markdown": {**markdown, "link_underline": "no"}},
            {"theme_overrides": {"warm-charcoal": {"h1": "red"}}},
            {"theme_overrides": {"warm-charcoal": {"h1": "#fff"}}},
            {"markdown": {**markdown, "heading_font": []}},
            {"markdown": {**markdown, "heading_font": [""]}},
            {"markdown": {**markdown, "heading_weight": 200}},
            {"markdown": {**markdown, "heading_weight": 900}},
            {"markdown": {**markdown, "heading_weight": True}},
            {"markdown": {**markdown, "heading_italic": "yes"}},
            {"markdown": {**markdown, "blockquote_weight": 100}},
            {"markdown": {**markdown, "blockquote_italic": 1}},
            {"markdown": {**markdown, "table_striped": "yes"}},
            {"markdown": {**markdown, "frontmatter_font": "serif"}},
            {"markdown": {**markdown, "extra": 1}},
        ]
        for bad_patch in invalid_patches:
            with self.assertRaises(ValueError):
                bridge.set_workspace_appearance(snapshot["workspace_id"], bad_patch)

    def test_utf8_bom_read_and_bom_free_write(self) -> None:
        directory = self.enterContext(tempfile.TemporaryDirectory())
        root = Path(directory)
        create_workspace_settings(root)
        path = root / ".pynepad" / "settings.json"
        self.assertFalse(path.read_bytes().startswith(b"\xef\xbb\xbf"))

        data = default_workspace_settings()
        data["attachment_folder"] = "media"
        path.write_bytes(b"\xef\xbb\xbf" + json.dumps(data).encode("utf-8"))
        loaded = load_workspace_settings(root)
        self.assertEqual(loaded["attachment_folder"], "media")

        save_workspace_settings(root, loaded)
        self.assertFalse(path.read_bytes().startswith(b"\xef\xbb\xbf"))
        self.assertEqual(load_workspace_settings(root), loaded)

    def test_missing_top_level_and_appearance_fields_backfill_with_warning(self) -> None:
        directory = self.enterContext(tempfile.TemporaryDirectory())
        root = Path(directory)
        path = root / ".pynepad" / "settings.json"
        path.parent.mkdir(parents=True)
        raw = json.dumps({"attachment_folder": "media", "appearance": {"theme": "custom"}})
        path.write_text(raw, encoding="utf-8")

        with self.assertLogs("backend.app.workspace", level="WARNING") as logs:
            loaded = load_workspace_settings(root)

        self.assertEqual(loaded["attachment_folder"], "media")
        self.assertEqual(loaded["default_note_mode"], "live")
        appearance = loaded["appearance"]
        assert isinstance(appearance, dict)
        self.assertEqual(appearance["theme"], "custom")
        self.assertNotIn("surface_mode", appearance)
        self.assertEqual(appearance["font_weights"], {"ui": 400, "body": 400, "monospace": 400})
        self.assertTrue(any("default_note_mode" in msg and "appearance.page_width" in msg for msg in logs.output))
        self.assertEqual(path.read_text(encoding="utf-8"), raw)

    def test_legacy_surface_mode_is_silently_ignored_on_load(self) -> None:
        directory = self.enterContext(tempfile.TemporaryDirectory())
        root = Path(directory)
        create_workspace_settings(root)
        path = root / ".pynepad" / "settings.json"
        settings = json.loads(path.read_text(encoding="utf-8"))
        settings["appearance"]["surface_mode"] = "framed"
        path.write_text(json.dumps(settings), encoding="utf-8")

        loaded = load_workspace_settings(root)
        appearance = loaded["appearance"]
        assert isinstance(appearance, dict)
        self.assertNotIn("surface_mode", appearance)

    def test_corrupt_invalid_utf8_and_non_object_json_preserve_file(self) -> None:
        directory = self.enterContext(tempfile.TemporaryDirectory())
        root = Path(directory)
        path = root / ".pynepad" / "settings.json"
        path.parent.mkdir(parents=True)
        for label, payload in (
            ("corrupt_json", b"{bad json"),
            ("invalid_utf8", b"\xff\xfe"),
            ("non_object", b"[]"),
        ):
            with self.subTest(case=label):
                path.write_bytes(payload)
                with self.assertRaises(ValueError) as ctx:
                    load_workspace_settings(root)
                message = str(ctx.exception)
                self.assertIn(str(path.resolve()), message)
                self.assertIn("left unchanged", message)
                self.assertEqual(path.read_bytes(), payload)

    def test_invalid_field_values_still_rejected(self) -> None:
        directory = self.enterContext(tempfile.TemporaryDirectory())
        root = Path(directory)
        path = root / ".pynepad" / "settings.json"
        path.parent.mkdir(parents=True)
        for label, data, pattern in (
            ("bad_mode", {**default_workspace_settings(), "default_note_mode": "invalid"}, "default_note_mode"),
            ("null_appearance", {**default_workspace_settings(), "appearance": None}, "appearance"),
            ("unknown_top", {**default_workspace_settings(), "extra_top": 1}, "extra_top"),
        ):
            with self.subTest(case=label):
                raw = json.dumps(data).encode("utf-8")
                path.write_bytes(raw)
                with self.assertRaisesRegex(ValueError, pattern):
                    load_workspace_settings(root)
                self.assertEqual(path.read_bytes(), raw)
