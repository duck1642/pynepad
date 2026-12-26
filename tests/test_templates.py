"""Workspace-scoped template discovery and settings tests."""

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from backend.app.bridge import Bridge
from backend.app.workspace import create_workspace_settings, load_workspace_settings


class WorkspaceTemplateTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.base = Path(self._tmp.name)
        self.workspace = self.base / "workspace"
        self.workspace.mkdir()
        app_data = self.base / "app-data"
        app_data.mkdir()
        settings_path = app_data / "settings.json"
        with patch("backend.app.bridge.SETTINGS_PATH", settings_path):
            self.bridge = Bridge(
                index_directory=app_data / "indexes",
                recovery_directory=app_data,
            )
        self.addCleanup(self.bridge._close)
        self.workspace_id = self.bridge.open_workspace(str(self.workspace))["workspace_id"]
        self.addCleanup(lambda: self.bridge.close_workspace(self.workspace_id))

    def test_defaults_and_workspace_template_settings(self) -> None:
        settings = load_workspace_settings(self.workspace)
        self.assertIsNone(settings["templates_folder"])
        self.assertEqual(settings["template_date_format"], "YYYY-MM-DD")
        self.assertEqual(settings["template_time_format"], "HH:mm")
        self.assertEqual(self.bridge.list_templates(self.workspace_id), [])

        folder = self.workspace / "templates"
        folder.mkdir()
        saved = self.bridge.set_template_settings(
            self.workspace_id, "templates", "YYYY/MM/DD", "HH:mm:ss"
        )
        self.assertEqual(saved, {
            "templates_folder": "templates",
            "template_date_format": "YYYY/MM/DD",
            "template_time_format": "HH:mm:ss",
        })
        persisted = self.bridge.get_workspace_settings(str(self.workspace))
        self.assertEqual(persisted["templates_folder"], "templates")
        self.assertEqual(persisted["template_date_format"], "YYYY/MM/DD")
        self.assertEqual(persisted["template_time_format"], "HH:mm:ss")

    def test_legacy_workspace_settings_receive_template_defaults(self) -> None:
        create_workspace_settings(self.workspace)
        settings_path = self.workspace / ".acornwiki" / "settings.json"
        legacy = json.loads(settings_path.read_text(encoding="utf-8"))
        for key in ("templates_folder", "template_date_format", "template_time_format"):
            legacy.pop(key)
        settings_path.write_text(json.dumps(legacy), encoding="utf-8")
        loaded = load_workspace_settings(self.workspace)
        self.assertIsNone(loaded["templates_folder"])
        self.assertEqual(loaded["template_date_format"], "YYYY-MM-DD")
        self.assertEqual(loaded["template_time_format"], "HH:mm")

    def test_templates_are_recursive_markdown_files_only(self) -> None:
        root = self.workspace / "templates"
        nested = root / "meetings"
        nested.mkdir(parents=True)
        (root / "daily.md").write_text("Daily", encoding="utf-8")
        (nested / "standup.MD").write_text("Standup", encoding="utf-8")
        (nested / "notes.txt").write_text("Ignore", encoding="utf-8")
        (self.workspace / "not-template.md").write_text("Outside configured folder", encoding="utf-8")
        self.bridge.set_template_settings(self.workspace_id, "templates", "YYYY-MM-DD", "HH:mm")
        self.assertEqual(
            self.bridge.list_templates(self.workspace_id),
            ["templates/daily.md", "templates/meetings/standup.MD"],
        )
        self.assertEqual(self.bridge.read_template(self.workspace_id, "templates/daily.md")["content"], "Daily")
        with self.assertRaisesRegex(ValueError, "configured template folder"):
            self.bridge.read_template(self.workspace_id, "not-template.md")
        with self.assertRaises(ValueError):
            self.bridge.read_template(self.workspace_id, "../outside/outside.md")

    def test_template_folder_must_be_an_existing_workspace_folder(self) -> None:
        outside = self.base / "outside"
        outside.mkdir()
        for folder in ("../outside", str(outside), "missing"):
            with self.subTest(folder=folder), self.assertRaises((ValueError, FileNotFoundError)):
                self.bridge.set_template_settings(self.workspace_id, folder, "YYYY-MM-DD", "HH:mm")
        self.assertIsNone(load_workspace_settings(self.workspace)["templates_folder"])

    def test_invalid_formats_do_not_replace_saved_settings(self) -> None:
        (self.workspace / "templates").mkdir()
        self.bridge.set_template_settings(self.workspace_id, "templates", "YYYY-MM-DD", "HH:mm")
        invalid = (
            ("", "HH:mm"),
            ("   ", "HH:mm"),
            ("\t", "HH:mm"),
            ("YYYY-MM-DD", "   "),
            ("YYYY-MM-DD", "x" * 101),
            ("YYYY\nMM", "HH:mm"),
            ("MMM DD, YYYY", "HH:mm"),
            ("YYYY-MM-Do", "HH:mm"),
            ("dddd, MMMM D", "HH:mm"),
            ("[YYYY]", "HH:mm"),
        )
        for date_format, time_format in invalid:
            with self.subTest(date_format=date_format, time_format=time_format):
                with self.assertRaises(ValueError):
                    self.bridge.set_template_settings(
                        self.workspace_id,
                        "templates",
                        date_format,
                        time_format,
                    )
        settings = load_workspace_settings(self.workspace)
        self.assertEqual(settings["template_date_format"], "YYYY-MM-DD")
        self.assertEqual(settings["template_time_format"], "HH:mm")

    def test_contiguous_numeric_template_tokens_are_valid(self) -> None:
        (self.workspace / "templates").mkdir()
        saved = self.bridge.set_template_settings(
            self.workspace_id, "templates", "YYYYMMDDHHmmss", "HHmmss"
        )
        self.assertEqual(saved["template_date_format"], "YYYYMMDDHHmmss")
        self.assertEqual(saved["template_time_format"], "HHmmss")

    def test_symlinked_template_files_and_directories_are_skipped(self) -> None:
        root = self.workspace / "templates"
        root.mkdir()
        (root / "inside.md").write_text("Inside", encoding="utf-8")
        outside = self.base / "outside"
        outside.mkdir()
        (outside / "outside.md").write_text("Outside", encoding="utf-8")
        try:
            (root / "linked.md").symlink_to(outside / "outside.md")
            (root / "linked-folder").symlink_to(outside, target_is_directory=True)
        except OSError:
            self.skipTest("This platform does not allow creating symlinks in the test environment")
        self.bridge.set_template_settings(self.workspace_id, "templates", "YYYY-MM-DD", "HH:mm")
        self.assertEqual(self.bridge.list_templates(self.workspace_id), ["templates/inside.md"])
        with self.assertRaisesRegex(ValueError, "symlink or junction"):
            self.bridge.read_template(self.workspace_id, "templates/linked.md")
        with self.assertRaises((ValueError, FileNotFoundError)):
            self.bridge.set_template_settings(self.workspace_id, "templates/linked-folder", "YYYY-MM-DD", "HH:mm")


if __name__ == "__main__":
    unittest.main()
