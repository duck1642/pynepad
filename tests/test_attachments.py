"""Isolated tests for safe workspace image attachment creation."""

import base64
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.parse import quote

from backend.app.bridge import Bridge
from backend.app.workspace import load_workspace_settings, save_workspace_settings
from backend.services.attachments import save_image_attachment


PNG = bytes.fromhex(
    "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489"
    "0000000b49444154789c636000020000050001a5f645400000000049454e44ae426082"
)


class WorkspaceImageAttachmentTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.base = Path(self._tmp.name)
        self.workspace = self.base / "workspace"
        self.workspace.mkdir()
        (self.workspace / "notes").mkdir()
        (self.workspace / "notes" / "topic.md").write_text("# Topic", encoding="utf-8")
        app_data = self.base / "app-data"
        app_data.mkdir()
        with patch("backend.app.bridge.SETTINGS_PATH", app_data / "settings.json"):
            self.bridge = Bridge(
                index_directory=app_data / "indexes",
                recovery_directory=app_data,
            )
        self.addCleanup(self.bridge._close)
        self.workspace_id = self.bridge.open_workspace(str(self.workspace))["workspace_id"]
        self.addCleanup(lambda: self.bridge.close_workspace(self.workspace_id))

    @staticmethod
    def encoded_png() -> str:
        return base64.b64encode(PNG).decode("ascii")

    def set_attachment_folder(self, folder: str) -> None:
        settings = load_workspace_settings(self.workspace)
        settings["attachment_folder"] = folder
        save_workspace_settings(self.workspace, settings)

    def test_attachment_folder_setting_normalizes_and_resets_without_creating_directory(self) -> None:
        saved = self.bridge.set_attachment_folder(
            self.workspace_id, r"assets\Images"
        )
        self.assertEqual(saved, "assets/Images")
        self.assertEqual(
            load_workspace_settings(self.workspace)["attachment_folder"],
            "assets/Images",
        )
        self.assertFalse((self.workspace / "assets").exists())

        reset = self.bridge.set_attachment_folder(self.workspace_id, None)
        self.assertEqual(reset, ".attachments")
        self.assertEqual(
            load_workspace_settings(self.workspace)["attachment_folder"],
            ".attachments",
        )

    def test_attachment_folder_setting_rejects_traversal_and_external_paths_without_saving(self) -> None:
        original = load_workspace_settings(self.workspace)
        for folder in (
            "../outside",
            "assets/../../outside",
            "/tmp/outside",
            r"C:\outside",
            r"\\server\share",
            "assets/invalid:name",
            "assets/CON",
            "assets/trailing.",
        ):
            with self.subTest(folder=folder), self.assertRaises(ValueError):
                self.bridge.set_attachment_folder(self.workspace_id, folder)
            self.assertEqual(load_workspace_settings(self.workspace), original)

    def test_attachment_folder_setting_rejects_symlink_escape(self) -> None:
        outside = self.base / "outside"
        outside.mkdir()
        link = self.workspace / "external-assets"
        try:
            link.symlink_to(outside, target_is_directory=True)
        except OSError as error:
            self.skipTest(f"directory symlink is unavailable in this environment: {error}")

        original = load_workspace_settings(self.workspace)
        with self.assertRaises(ValueError):
            self.bridge.set_attachment_folder(
                self.workspace_id, "external-assets/images"
            )
        self.assertEqual(load_workspace_settings(self.workspace), original)
        self.assertEqual(list(outside.iterdir()), [])

    def test_saves_under_configured_folder_and_returns_note_relative_link(self) -> None:
        self.set_attachment_folder("assets/Images")
        result = self.bridge.save_image_attachment(
            self.workspace_id,
            "notes/topic.md",
            "Screenshot.png",
            "image/png",
            self.encoded_png(),
        )
        self.assertEqual(result["path"], "assets/Images/Screenshot.png")
        self.assertEqual(result["relative_href"], "../assets/Images/Screenshot.png")
        self.assertEqual(result["name"], "Screenshot.png")
        self.assertEqual((self.workspace / result["path"]).read_bytes(), PNG)

    def test_collisions_create_a_new_file_without_replacing_existing_bytes(self) -> None:
        self.set_attachment_folder(".attachments")
        folder = self.workspace / ".attachments"
        folder.mkdir()
        original = b"older file must survive"
        (folder / "Diagram.png").write_bytes(original)
        result = self.bridge.save_image_attachment(
            self.workspace_id,
            "notes/topic.md",
            "Diagram.png",
            "image/png",
            self.encoded_png(),
        )
        self.assertEqual(result["path"], ".attachments/Diagram-2.png")
        self.assertEqual((folder / "Diagram.png").read_bytes(), original)
        self.assertEqual((folder / "Diagram-2.png").read_bytes(), PNG)

    def test_filename_path_is_discarded_and_portable_name_is_kept(self) -> None:
        saved = save_image_attachment(
            self.workspace,
            ".attachments",
            r"C:\outside\Diagram #1 [final].png",
            "image/png",
            self.encoded_png(),
        )
        self.assertEqual(saved["path"], ".attachments/Diagram #1 [final].png")
        self.assertEqual((self.workspace / saved["path"]).read_bytes(), PNG)

    def test_encoded_unicode_and_punctuation_resolve_through_workspace_media_path(self) -> None:
        self.set_attachment_folder("assets")
        saved = self.bridge.save_image_attachment(
            self.workspace_id,
            "notes/topic.md",
            "Türkçe Diagram #1 [final] (draft).png",
            "image/png",
            self.encoded_png(),
        )
        href = quote(saved["relative_href"], safe="/.-_~")
        resolved = self.bridge._resolve_media(self.workspace_id, "notes/topic.md", href)
        self.assertEqual(resolved, self.workspace / saved["path"])
        self.assertEqual(resolved.read_bytes(), PNG)

    def test_rejects_traversal_and_absolute_attachment_folders(self) -> None:
        for folder in ("../outside", "/tmp/outside", r"C:\outside", r"\\server\share"):
            with self.subTest(folder=folder), self.assertRaises(ValueError):
                save_image_attachment(
                    self.workspace, folder, "image.png", "image/png", self.encoded_png()
                )
        self.assertFalse((self.base / "outside").exists())

    def test_rejects_symlink_folder_escaping_workspace(self) -> None:
        outside = self.base / "outside"
        outside.mkdir()
        link = self.workspace / "external-assets"
        try:
            link.symlink_to(outside, target_is_directory=True)
        except OSError as error:
            self.skipTest(f"directory symlink is unavailable in this environment: {error}")
        with self.assertRaises(ValueError):
            save_image_attachment(
                self.workspace,
                "external-assets",
                "image.png",
                "image/png",
                self.encoded_png(),
            )
        self.assertEqual(list(outside.iterdir()), [])

    def test_rejects_unsupported_or_mismatched_image_data_before_creating_folder(self) -> None:
        with self.assertRaisesRegex(ValueError, "not supported"):
            save_image_attachment(
                self.workspace,
                "assets",
                "image.svg",
                "image/svg+xml",
                base64.b64encode(b"<svg/>").decode("ascii"),
            )
        with self.assertRaisesRegex(ValueError, "does not match"):
            save_image_attachment(
                self.workspace,
                "assets",
                "image.png",
                "image/png",
                base64.b64encode(b"not a png").decode("ascii"),
            )
        self.assertFalse((self.workspace / "assets").exists())

    def test_rejects_invalid_base64_without_writing(self) -> None:
        with self.assertRaisesRegex(ValueError, "valid base64"):
            save_image_attachment(
                self.workspace, ".attachments", "image.png", "image/png", "not_base64!"
            )
        self.assertFalse((self.workspace / ".attachments").exists())


if __name__ == "__main__":
    unittest.main()
