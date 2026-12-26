"""Isolated tests for safe workspace attachment creation."""

import base64
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.parse import quote

from backend.app.bridge import Bridge
from backend.app.workspace import load_workspace_settings, save_workspace_settings
from backend.modules.notes import read_text_file
from backend.services.attachments import save_image_attachment, save_workspace_attachment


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
        self.assertEqual(resolved, self.workspace.resolve() / saved["path"])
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

    def test_saves_pdf_text_and_media_with_relative_links_and_exact_bytes(self) -> None:
        self.set_attachment_folder("assets")
        pdf = b"%PDF-1.7\r\nfixture bytes\r\n%%EOF"
        text = b"#!/usr/bin/env python3\r\nprint('hello')\r\n"
        media = b"fake media bytes"

        pdf_result = self.bridge.save_attachment(
            self.workspace_id,
            "notes/topic.md",
            "Gorsel referans #1.PDF",
            "application/pdf",
            base64.b64encode(pdf).decode("ascii"),
        )
        text_result = self.bridge.save_attachment(
            self.workspace_id,
            "notes/topic.md",
            "Türkçe code.py",
            "text/x-python",
            base64.b64encode(text).decode("ascii"),
        )
        media_result = self.bridge.save_attachment(
            self.workspace_id,
            "notes/topic.md",
            "Short clip.MP4",
            "video/mp4",
            base64.b64encode(media).decode("ascii"),
        )

        self.assertEqual(pdf_result["path"], "assets/Gorsel referans #1.pdf")
        self.assertEqual(pdf_result["relative_href"], "../assets/Gorsel referans #1.pdf")
        self.assertEqual((self.workspace / pdf_result["path"]).read_bytes(), pdf)
        self.assertEqual((self.workspace / text_result["path"]).read_bytes(), text)
        self.assertEqual((self.workspace / media_result["path"]).read_bytes(), media)
        self.assertEqual(
            self.bridge.resolve_note_link(
                self.workspace_id,
                "notes/topic.md",
                quote(text_result["relative_href"], safe="/.-_~"),
            )["path"],
            text_result["path"],
        )
        self.assertEqual(
            self.bridge._resolve_media(
                self.workspace_id,
                "notes/topic.md",
                quote(media_result["relative_href"], safe="/.-_~"),
            ).read_bytes(),
            media,
        )
        self.assertEqual(
            read_text_file(self.workspace, text_result["path"])["content"],
            "#!/usr/bin/env python3\r\nprint('hello')\r\n",
        )

    def test_generic_attachment_collisions_never_replace_existing_bytes(self) -> None:
        folder = self.workspace / ".attachments"
        folder.mkdir()
        original = b"original"
        (folder / "reference.md").write_bytes(original)
        content = b"uploaded text"
        result = save_workspace_attachment(
            self.workspace,
            ".attachments",
            "reference.md",
            "text/markdown",
            base64.b64encode(content).decode("ascii"),
        )
        self.assertEqual(result["name"], "reference-2.md")
        self.assertEqual((folder / "reference.md").read_bytes(), original)
        self.assertEqual((folder / "reference-2.md").read_bytes(), content)

    def test_generic_attachment_rejects_unsupported_mime_binary_text_and_invalid_pdf(self) -> None:
        valid = base64.b64encode(b"text").decode("ascii")
        invalid_utf8 = base64.b64encode(b"\xff\xfeinvalid").decode("ascii")
        invalid_pdf = base64.b64encode(b"not a pdf").decode("ascii")
        with self.assertRaisesRegex(ValueError, "not supported"):
            save_workspace_attachment(self.workspace, "assets", "program.exe", "application/octet-stream", valid)
        with self.assertRaisesRegex(ValueError, "MIME type"):
            save_workspace_attachment(self.workspace, "assets", "file.pdf", "video/mp4", invalid_pdf)
        with self.assertRaisesRegex(ValueError, "MIME type"):
            save_workspace_attachment(
                self.workspace,
                "assets",
                "file.mp3",
                "audio/wav",
                base64.b64encode(b"fake audio").decode("ascii"),
            )
        with self.assertRaisesRegex(ValueError, "PDF data"):
            save_workspace_attachment(self.workspace, "assets", "file.pdf", "application/pdf", invalid_pdf)
        with self.assertRaisesRegex(ValueError, "UTF-8"):
            save_workspace_attachment(self.workspace, "assets", "file.py", "text/x-python", invalid_utf8)
        self.assertFalse((self.workspace / "assets").exists())

    def test_text_attachment_preview_limit_matches_text_file_reader(self) -> None:
        content = base64.b64encode(b"four").decode("ascii")
        with patch("backend.services.attachments.MAX_TEXT_ATTACHMENT_BYTES", 3):
            with self.assertRaisesRegex(ValueError, "2 MiB"):
                save_workspace_attachment(
                    self.workspace, "assets", "file.py", "text/x-python", content
                )
        self.assertFalse((self.workspace / "assets").exists())

    def test_generic_raster_extension_is_canonicalized_without_replacing_input(self) -> None:
        jpeg = b"\xff\xd8\xfffixture"
        saved = save_workspace_attachment(
            self.workspace,
            "assets",
            "Photo.JPEG",
            "image/jpeg",
            base64.b64encode(jpeg).decode("ascii"),
        )
        self.assertEqual(saved["name"], "Photo.jpg")
        self.assertEqual((self.workspace / saved["path"]).read_bytes(), jpeg)

        unnamed = save_workspace_attachment(
            self.workspace,
            "assets",
            "pasted-image",
            "image/png",
            self.encoded_png(),
        )
        self.assertEqual(unnamed["name"], "pasted-image.png")
        self.assertEqual((self.workspace / unnamed["path"]).read_bytes(), PNG)

    def test_generic_attachment_enforces_byte_limit_before_writing(self) -> None:
        content = base64.b64encode(b"four").decode("ascii")
        with patch("backend.services.attachments.MAX_ATTACHMENT_BYTES", 3):
            with self.assertRaisesRegex(ValueError, "20 MiB"):
                save_workspace_attachment(self.workspace, "assets", "file.txt", "text/plain", content)
        self.assertFalse((self.workspace / "assets").exists())

    def test_mime_parameters_and_opus_alias_are_accepted(self) -> None:
        cases = [
            ("clip.ogg", "audio/ogg; codecs=opus", b"OggS1234"),
            ("clip.opus", "audio/opus", b"OggS1234"),
            ("clip.opus", "audio/ogg", b"OggS1234"),
            ("video.webm", "video/webm; codecs=vp9", b"\x1a\x45\xdf\xa3"),
            ("data.json", "application/json; charset=utf-8", b"{}"),
            ("doc.pdf", "application/pdf; charset=binary", b"%PDF-1.4\n"),
            ("pic.png", "image/png; charset=binary", PNG),
            ("blob", "image/png; charset=binary", PNG),
        ]
        for fname, mime, payload in cases:
            with self.subTest(fname=fname, mime=mime):
                saved = save_workspace_attachment(
                    self.workspace,
                    "assets",
                    fname,
                    mime,
                    base64.b64encode(payload).decode("ascii"),
                )
                self.assertEqual((self.workspace / saved["path"]).read_bytes(), payload)

    def test_safe_stem_prefixes_windows_extended_reserved_names(self) -> None:
        for fname in ("CONIN$.txt", "CONOUT$.txt", "COM\u00b9.txt"):
            with self.subTest(fname=fname):
                saved = save_workspace_attachment(
                    self.workspace,
                    "assets",
                    fname,
                    "text/plain",
                    base64.b64encode(b"ok").decode("ascii"),
                )
                self.assertTrue(saved["name"].startswith("_"), f"expected '_' prefix for {saved['name']}")

    def test_text_attachment_rejects_oversized_base64_before_decoding(self) -> None:
        oversized = "A" * (4 * ((2 * 1024 * 1024 + 2) // 3) + 4)
        with patch("backend.services.attachments.base64.b64decode", side_effect=AssertionError("should not decode")):
            with self.assertRaisesRegex(ValueError, "2 MiB"):
                save_workspace_attachment(self.workspace, "assets", "huge.txt", "text/plain", oversized)
        self.assertFalse((self.workspace / "assets").exists())


if __name__ == "__main__":
    unittest.main()
