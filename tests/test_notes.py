"""Exercise note boundaries, version conflicts, and safe replacement."""

import hashlib
import os
import stat
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import urlopen

from backend.app.bridge import Bridge, SharedState
from backend.modules.notes import (
    TEXT_FILE_MAX_BYTES,
    UTF8_BOM,
    NoteConflictError,
    list_markdown_notes,
    markdown_name,
    read_note,
    read_text_file,
    resolve_note_link,
    save_note,
    save_text_file,
    workspace_file_path,
)
from backend.services.media import MediaServer


class NoteTests(unittest.TestCase):
    def _make_bridge(self) -> Bridge:
        app_data = Path(self.enterContext(tempfile.TemporaryDirectory()))
        bridge = Bridge(
            index_directory=app_data / "indexes",
            recovery_directory=app_data,
        )
        self.addCleanup(bridge._close)
        return bridge

    def test_markdown_extension_as_filename_is_supported(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            (root / ".md").write_text("note", encoding="utf-8")
            self.assertEqual(read_note(root, ".md")["content"], "note")
            self.assertEqual(list_markdown_notes(root), [".md"])
        for name in (".md", ".MD"):
            with self.subTest(name=name):
                self.assertEqual(markdown_name(name), name)
        self.assertEqual(markdown_name("note"), "note.md")

    def setUp(self) -> None:
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name).resolve()
        self.path = self.root / "note.md"
        self.path.write_bytes(b"first\r\n")

    def test_read_and_save_preserve_exact_text(self) -> None:
        note = read_note(self.root, "note.md")
        self.assertEqual(note["content"], "first\r\n")
        saved = save_note(self.root, "note.md", "edited\r\n", note["version"])
        self.assertEqual(read_note(self.root, "note.md"), saved)
        self.assertEqual(self.path.read_bytes(), b"edited\r\n")

    def test_failed_bridge_save_preserves_independently_read_draft(self) -> None:
        bridge = self._make_bridge()
        workspace = bridge.open_workspace(str(self.root))["workspace_id"]
        original = bridge.read_note(workspace, "note.md")
        revision = bridge.save_draft(workspace, "note.md", "unsaved latest", original["version"])
        for failure in ("conflict", "replace"):
            with self.subTest(failure=failure):
                self.path.write_bytes(b"external" if failure == "conflict" else b"first\r\n")
                real_replace = os.replace
                def fail_workspace_replace(src: str, dst: str | Path) -> None:
                    if Path(dst) == self.path:
                        raise PermissionError("injected")
                    real_replace(src, dst)
                with patch("backend.modules.notes.os.replace", side_effect=fail_workspace_replace):
                    with self.assertRaises((NoteConflictError, PermissionError)):
                        bridge.save_note(workspace, "note.md", "unsaved latest", original["version"])
                recovered = bridge.get_draft(workspace, "note.md", revision)
                self.assertEqual(recovered["text"], "unsaved latest")
                self.assertEqual(recovered["version"], original["version"])
                self.assertEqual(self.path.read_bytes(), b"external" if failure == "conflict" else b"first\r\n")

    def test_outside_and_non_markdown_paths_are_rejected(self) -> None:
        for path in ("../note.md", str(self.path), "note.txt"):
            with self.subTest(path=path), self.assertRaises(ValueError):
                read_note(self.root, path)

    def test_invalid_utf8_does_not_change_file(self) -> None:
        self.path.write_bytes(b"\xff")
        with self.assertRaises(UnicodeDecodeError):
            read_note(self.root, "note.md")
        self.assertEqual(self.path.read_bytes(), b"\xff")

    def test_relative_links_stay_within_workspace(self) -> None:
        (self.root / "nested").mkdir()
        note = "nested/note.md"
        self.assertEqual(
            resolve_note_link(self.root, note, "../images/a%20b.png"),
            ("images/a b.png", ""),
        )
        self.assertEqual(resolve_note_link(self.root, note, "#my-heading"), (note, "my-heading"))
        for href in (
            "../../outside.png", "https://example.com/a", "C:/test.png",
            "..%2F..%2Foutside.png",
        ):
            with self.subTest(href=href), self.assertRaises(ValueError):
                resolve_note_link(self.root, note, href)

    def test_media_server_uses_active_workspace_and_serves_images(self) -> None:
        image = self.root / "image.png"
        image.write_bytes(b"image bytes")
        bridge = self._make_bridge()
        workspace = bridge.open_workspace(str(self.root))["workspace_id"]
        server = MediaServer(bridge._resolve_media)
        self.addCleanup(server.close)

        def url(src: str, workspace_id: str = workspace) -> str:
            return server.url + "?" + urlencode(
                {"workspace": workspace_id, "note": "note.md", "src": src}
            )

        with urlopen(url("image.png")) as result:
            self.assertEqual(result.headers.get_content_type(), "image/png")
            self.assertEqual(result.read(), b"image bytes")
        for address in (url("../image.png"), url("note.md"), url("image.png", "old")):
            with self.subTest(address=address), self.assertRaises(HTTPError) as error:
                urlopen(address)
            self.assertEqual(error.exception.code, 404)

    def test_nested_note_resolves_unicode_images_and_rejects_missing_targets(self) -> None:
        nested = self.root / "notes"
        nested.mkdir()
        (nested / "günlük.md").write_text("test", encoding="utf-8")
        image_dir = self.root / "görseller"
        image_dir.mkdir()
        (image_dir / "bir resim.png").write_bytes(b"image")
        bridge = self._make_bridge()
        workspace = bridge.open_workspace(str(self.root))["workspace_id"]
        server = MediaServer(bridge._resolve_media)
        self.addCleanup(server.close)

        def request(src: str) -> str:
            return server.url + "?" + urlencode(
                {"workspace": workspace, "note": "notes/günlük.md", "src": src}
            )

        with urlopen(request("../görseller/bir%20resim.png")) as response:
            self.assertEqual(response.read(), b"image")
        for src in ("../görseller/yok.png", "../../outside.png", "../görseller/%00.png"):
            with self.subTest(src=src), self.assertRaises(HTTPError) as error:
                urlopen(request(src))
            self.assertEqual(error.exception.code, 404)

    def test_symlink_outside_workspace_is_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as outside:
            target = Path(outside) / "outside.md"
            target.write_text("external", encoding="utf-8")
            try:
                (self.root / "link.md").symlink_to(target)
            except OSError as error:
                self.skipTest(f"Symlink creation unavailable: {error}")
            with self.assertRaises(ValueError):
                read_note(self.root, "link.md")

    def test_changed_or_deleted_file_is_not_overwritten(self) -> None:
        version = read_note(self.root, "note.md")["version"]
        self.path.write_text("external", encoding="utf-8")
        with self.assertRaises(NoteConflictError):
            save_note(self.root, "note.md", "local", version)
        self.assertEqual(self.path.read_text(encoding="utf-8"), "external")
        self.path.unlink()
        with self.assertRaises(NoteConflictError):
            save_note(self.root, "note.md", "local", version)
        self.assertFalse(self.path.exists())
        self.assertEqual(list(self.root.iterdir()), [])

    def test_same_size_external_change_is_rejected_and_temp_cleaned(self) -> None:
        original_bytes = b"first\r\n"
        same_size_external = b"other\r\n"
        self.assertEqual(len(original_bytes), len(same_size_external))
        version = read_note(self.root, "note.md")["version"]
        self.path.write_bytes(same_size_external)
        with self.assertRaises(NoteConflictError):
            save_note(self.root, "note.md", "local\r\n", version)
        self.assertEqual(self.path.read_bytes(), same_size_external)
        leftovers = [p.name for p in self.root.iterdir() if p.name.startswith(".pynepad-")]
        self.assertEqual(leftovers, [])

    def test_replace_failure_leaves_original_and_cleans_temporary_file(self) -> None:
        version = read_note(self.root, "note.md")["version"]
        with patch("backend.modules.notes.os.replace", side_effect=OSError("failure")):
            with self.assertRaises(OSError):
                save_note(self.root, "note.md", "local", version)
        self.assertEqual(self.path.read_bytes(), b"first\r\n")
        self.assertEqual(list(self.root.iterdir()), [self.path])

    def test_bridge_rejects_stale_workspace(self) -> None:
        bridge = self._make_bridge()
        first = bridge.open_workspace(str(self.root))["workspace_id"]
        self.assertEqual(bridge.read_note(first, "note.md")["content"], "first\r\n")
        second = bridge.open_workspace(str(self.root))["workspace_id"]
        with self.assertRaises(ValueError):
            bridge.save_note(first, "note.md", "stale", "anything")
        self.assertEqual(bridge.read_note(second, "note.md")["content"], "first\r\n")

    def test_local_file_opens_only_from_active_workspace(self) -> None:
        document = self.root / "guide.pdf"
        document.write_bytes(b"pdf")
        bridge = self._make_bridge()
        workspace = bridge.open_workspace(str(self.root))["workspace_id"]
        with patch("backend.app.bridge.os.startfile", create=True) as open_file:
            with patch("backend.app.bridge.sys.platform", "win32"):
                bridge.open_workspace_file(workspace, "guide.pdf")
                open_file.assert_called_once_with(document)
                for invalid in ("../outside.pdf", "missing.pdf"):
                    with self.subTest(invalid=invalid), self.assertRaises((ValueError, OSError)):
                        bridge.open_workspace_file(workspace, invalid)
                with self.assertRaises(ValueError):
                    bridge.open_workspace_file("old", "guide.pdf")
                open_file.assert_called_once()

    def test_blocked_file_is_not_opened_and_can_be_revealed(self) -> None:
        script = self.root / "run.EXE"
        script.write_bytes(b"")
        bridge = self._make_bridge()
        workspace = bridge.open_workspace(str(self.root))["workspace_id"]
        settings = self.root / "app-settings.json"
        with patch("backend.app.bridge.SETTINGS_PATH", settings):
            with patch("backend.app.bridge.sys.platform", "win32"):
                with patch("backend.app.bridge.os.startfile", create=True) as open_file:
                    self.assertFalse(bridge.open_workspace_file(workspace, "run.EXE"))
                    open_file.assert_not_called()
                    with patch("backend.app.bridge.subprocess.Popen") as launch:
                        bridge.reveal_workspace_file(workspace, "run.EXE")
                        launch.assert_called_once_with(["explorer.exe", "/select,", str(script)])
                    folder = self.root / "docs"
                    folder.mkdir()
                    with patch("backend.app.bridge.subprocess.Popen") as launch:
                        bridge.reveal_workspace_file(workspace, "docs")
                        launch.assert_called_once_with(["explorer.exe", "/select,", str(folder)])
                    bridge.set_blocked_extensions([".bat"])
                    self.assertTrue(bridge.open_workspace_file(workspace, "run.EXE"))
                    open_file.assert_called_once_with(script)

    def test_open_note_content_change_has_its_own_signal(self) -> None:
        class TestWindow:
            def __init__(self) -> None:
                self.values: dict[str, int] = {}
                self.state: SharedState = self.values

            def destroy(self) -> None:
                pass

        bridge = self._make_bridge()
        window = TestWindow()
        bridge._attach_window(window)
        workspace = bridge.open_workspace(str(self.root))["workspace_id"]
        bridge.read_note(workspace, "note.md")
        bridge.set_active_note(workspace, "note.md")
        self.path.write_text("external", encoding="utf-8")
        deadline = time.monotonic() + 3
        while "note_revision" not in window.values and time.monotonic() < deadline:
            time.sleep(0.01)
        self.assertIn("note_revision", window.values)

    def test_open_tabs_are_watched_as_a_complete_set(self) -> None:
        class TestWindow:
            def __init__(self) -> None:
                self.values: dict[str, int] = {}
                self.state: SharedState = self.values

            def destroy(self) -> None:
                pass

        other_path = self.root / "other.md"
        other_path.write_text("other", encoding="utf-8")
        bridge = self._make_bridge()
        window = TestWindow()
        bridge._attach_window(window)
        workspace = bridge.open_workspace(str(self.root))["workspace_id"]

        bridge.set_open_notes(workspace, ["note.md", "other.md"])
        bridge._note_changed(other_path)
        deadline = time.monotonic() + 3
        while "note_revision" not in window.values and time.monotonic() < deadline:
            time.sleep(0.01)
        self.assertIn("note_revision", window.values)

        bridge.set_open_notes(workspace, [])
        # A late legacy active-note update must not override the full-set API.
        bridge.set_active_note(workspace, "other.md")
        with bridge._signal_lock:
            bridge._note_pending = False
        bridge._note_changed(other_path)
        with bridge._signal_lock:
            self.assertFalse(bridge._note_pending)

    def test_open_note_registration_validates_before_replacing(self) -> None:
        bridge = self._make_bridge()
        workspace = bridge.open_workspace(str(self.root))["workspace_id"]
        bridge.set_open_notes(workspace, ["note.md"])

        with self.assertRaises(ValueError):
            bridge.set_open_notes(workspace, ["../outside.md"])

        self.assertEqual(len(bridge._open_notes), 1)
        self.assertTrue(bridge._open_notes_registered)

    def test_note_bom_is_stripped_preserved_and_versioned(self) -> None:
        self.path.write_bytes(UTF8_BOM + b"# Title\r\n")
        note = read_note(self.root, "note.md")
        self.assertEqual(note["content"], "# Title\r\n")
        self.assertTrue(note.get("has_bom"))
        saved = save_note(
            self.root, "note.md", "# Edited\r\n", note["version"], has_bom=True
        )
        self.assertTrue(saved.get("has_bom"))
        self.assertEqual(self.path.read_bytes(), UTF8_BOM + b"# Edited\r\n")
        self.path.write_bytes(b"# Edited\r\n")
        with self.assertRaises(NoteConflictError):
            save_note(
                self.root, "note.md", "# Local\r\n", saved["version"], has_bom=True
            )

    def test_text_file_read_save_bom_and_conflict(self) -> None:
        script = self.root / "helper.py"
        script.write_bytes(UTF8_BOM + b"print('hi')\r\n")
        makefile = self.root / "Makefile"
        makefile.write_bytes(b"all:\n\techo ok\n")

        loaded = read_text_file(self.root, "helper.py")
        assert loaded["ok"] is True, loaded
        self.assertEqual(loaded["content"], "print('hi')\r\n")
        self.assertTrue(loaded["has_bom"])

        saved = save_text_file(
            self.root, "helper.py", "print('bye')\r\n", loaded["version"], has_bom=True
        )
        self.assertEqual(script.read_bytes(), UTF8_BOM + b"print('bye')\r\n")
        self.assertTrue(saved["has_bom"])

        script.write_bytes(b"print('bye')\r\n")
        with self.assertRaises(NoteConflictError):
            save_text_file(
                self.root,
                "helper.py",
                "print('next')\r\n",
                saved["version"],
                has_bom=True,
            )

        loaded_make = read_text_file(self.root, "Makefile")
        assert loaded_make["ok"] is True, loaded_make
        self.assertFalse(loaded_make["has_bom"])
        self.assertEqual(loaded_make["content"], "all:\n\techo ok\n")
        with self.assertRaises(ValueError):
            read_text_file(self.root, "../outside.py")
        with self.assertRaises(ValueError):
            save_text_file(self.root, "../outside.py", "x", "v")

    def test_text_file_rejects_binary_encoding_and_oversized(self) -> None:
        binary = self.root / "blob.dat"
        binary.write_bytes(b"abc\x00def")
        binary_res = read_text_file(self.root, "blob.dat")
        assert binary_res["ok"] is False
        self.assertEqual(binary_res["reason"], "binary")

        bad_utf8 = self.root / "latin1.txt"
        bad_utf8.write_bytes(b"caf\xe9")
        enc_res = read_text_file(self.root, "latin1.txt")
        assert enc_res["ok"] is False
        self.assertEqual(enc_res["reason"], "unsupported_encoding")
        self.assertEqual(bad_utf8.read_bytes(), b"caf\xe9")

        large = self.root / "large.log"
        large.write_bytes(b"a" * 32)
        large_res = read_text_file(self.root, "large.log", max_bytes=16)
        assert large_res["ok"] is False
        self.assertEqual(large_res["reason"], "too_large")
        self.assertEqual(large_res["size_bytes"], 32)
        self.assertEqual(large_res["max_bytes"], 16)

    def test_text_file_save_enforces_utf8_byte_limit_and_rejects_nul(self) -> None:
        path = self.root / "script.py"
        path.write_bytes(UTF8_BOM + b"initial")
        loaded = read_text_file(self.root, path.name)
        assert loaded["ok"] is True, loaded

        prefix = "é"
        padding = TEXT_FILE_MAX_BYTES - len(UTF8_BOM) - len(prefix.encode("utf-8"))
        content = prefix + ("a" * padding)
        saved = save_text_file(
            self.root, path.name, content, loaded["version"], has_bom=True
        )
        reread = read_text_file(self.root, path.name)
        assert reread["ok"] is True, reread
        self.assertEqual(reread["size_bytes"], TEXT_FILE_MAX_BYTES)
        self.assertEqual(reread["version"], saved["version"])

        with self.assertRaisesRegex(ValueError, "byte limit"):
            save_text_file(
                self.root, path.name, content + "x", saved["version"], has_bom=True
            )
        with self.assertRaisesRegex(ValueError, "NUL"):
            save_text_file(
                self.root, path.name, "text\x00more", saved["version"], has_bom=True
            )
        self.assertEqual(path.read_bytes(), UTF8_BOM + content.encode("utf-8"))

    def test_open_files_watch_non_markdown_while_link_scans_ignore_them(self) -> None:
        class TestWindow:
            def __init__(self) -> None:
                self.values: dict[str, int] = {}
                self.state: SharedState = self.values

            def destroy(self) -> None:
                pass

        script = self.root / "tool.py"
        script.write_text("x = 1\n", encoding="utf-8")
        batch = self.root / "run.bat"
        batch.write_text("@echo off\r\n", encoding="utf-8")

        self.assertEqual(list_markdown_notes(self.root), ["note.md"])

        bridge = self._make_bridge()
        window = TestWindow()
        bridge._attach_window(window)
        workspace = bridge.open_workspace(str(self.root))["workspace_id"]

        bridge.set_open_files(workspace, ["note.md", "tool.py", "run.bat"])
        bridge._note_changed(script)
        deadline = time.monotonic() + 3
        while "note_revision" not in window.values and time.monotonic() < deadline:
            time.sleep(0.01)
        self.assertIn("note_revision", window.values)

        with self.assertRaises(ValueError):
            bridge.set_open_files(workspace, ["../outside.py"])
        self.assertEqual(len(bridge._open_notes), 3)

    def test_workspace_file_path_rejects_root_reserved_and_ads_and_handles_unresolved_root(
        self,
    ) -> None:
        (self.root / "data.txt").write_text("ok", encoding="utf-8")
        for invalid in (".", "./", "NUL", "CON", "CON.txt", "sub/NUL.md", "data.txt:probe"):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                workspace_file_path(self.root, invalid)
        with self.assertRaises(ValueError):
            save_text_file(self.root, ".", "x", "v")
        # Unresolved relative root still resolves workspace files cleanly.
        previous_cwd = os.getcwd()
        try:
            os.chdir(self.root.parent)
            relative_root = Path(self.root.name)
            loaded = read_text_file(relative_root, "data.txt")
            self.assertTrue(loaded["ok"])
            self.assertEqual(loaded["content"], "ok")
            self.assertEqual(read_note(relative_root, "note.md")["content"], "first\r\n")
        finally:
            os.chdir(previous_cwd)

    def test_read_text_file_directory_utf16_and_max_bytes_validation(self) -> None:
        folder = self.root / "subdir"
        folder.mkdir()
        with self.assertRaises(IsADirectoryError):
            read_text_file(self.root, "subdir")

        utf16_le = self.root / "utf16le.txt"
        utf16_le.write_bytes(b"\xff\xfe" + "hello".encode("utf-16-le"))
        res_le = read_text_file(self.root, "utf16le.txt")
        self.assertFalse(res_le["ok"])
        self.assertEqual(res_le["reason"], "unsupported_encoding")

        utf16_be = self.root / "utf16be.txt"
        utf16_be.write_bytes(b"\xfe\xff" + "hello".encode("utf-16-be"))
        res_be = read_text_file(self.root, "utf16be.txt")
        self.assertFalse(res_be["ok"])
        self.assertEqual(res_be["reason"], "unsupported_encoding")

        with self.assertRaises(TypeError):
            read_text_file(self.root, "note.md", max_bytes=True)
        with self.assertRaises(ValueError):
            read_text_file(self.root, "note.md", max_bytes=0)

    def test_readonly_file_save_cleans_temporary_file(self) -> None:
        readonly = self.root / "readonly.txt"
        readonly.write_bytes(b"original")
        version = read_text_file(self.root, "readonly.txt")["version"]
        readonly.chmod(stat.S_IREAD)
        self.addCleanup(lambda: readonly.exists() and readonly.chmod(stat.S_IWRITE | stat.S_IREAD))
        if os.name == "nt":
            with self.assertRaises(PermissionError) as caught:
                save_text_file(self.root, "readonly.txt", "changed", version)
            self.assertIn("is read-only", str(caught.exception))
            self.assertEqual(readonly.read_bytes(), b"original")
            leftovers = [p.name for p in self.root.iterdir() if p.name.startswith(".pynepad-")]
            self.assertEqual(leftovers, [])

    def test_readonly_note_preserves_conflict_priority_and_skips_history(self) -> None:
        if os.name != "nt":
            self.skipTest("Windows FILE_ATTRIBUTE_READONLY behavior")
        from backend.app.local_history import LocalHistoryStore
        from backend.modules.notes import NoteReadOnlyError

        target = self.root / "readonly.md"
        target.write_bytes(b"original")
        version = read_note(self.root, "readonly.md")["version"]
        history_dir = Path(tempfile.mkdtemp(prefix="pynepad-ro-hist-"))
        self.addCleanup(lambda: __import__("shutil").rmtree(history_dir, ignore_errors=True))
        history = LocalHistoryStore(history_dir)
        target.chmod(stat.S_IREAD)
        self.addCleanup(lambda: target.exists() and target.chmod(stat.S_IWRITE | stat.S_IREAD))

        with self.assertRaises(NoteReadOnlyError):
            save_note(self.root, "readonly.md", "changed", version, history=history)
        self.assertEqual(target.read_bytes(), b"original")
        self.assertEqual(list(history_dir.rglob("*.snp")), [])
        self.assertEqual([p.name for p in self.root.iterdir() if p.name.startswith(".pynepad-")], [])

        with self.assertRaises(NoteConflictError):
            save_note(self.root, "readonly.md", "changed", "0" * 64, history=history)

    def test_workspace_file_path_rejects_mocked_junction_component(self) -> None:
        nested = self.root / "linked"
        nested.mkdir()
        target = nested / "note.md"
        target.write_text("ok", encoding="utf-8")
        real_is_junction = Path.is_junction
        resolved_nested = nested.resolve()

        def fake_is_junction(path: Path) -> bool:
            if path.resolve(strict=False) == resolved_nested:
                return True
            return real_is_junction(path)

        with patch.object(Path, "is_junction", fake_is_junction):
            with self.assertRaisesRegex(ValueError, "link or junction"):
                workspace_file_path(self.root, "linked/note.md")

    def test_failed_save_cleanup_ignores_swapped_temporary_file(self) -> None:
        target = self.root / "note.md"
        target.write_bytes(b"original")
        version = read_note(self.root, "note.md")["version"]
        victim = self.root / "victim.md"
        victim.write_bytes(b"preserve me")
        swapped_holder: dict[str, Path] = {}

        real_replace = os.replace

        def swap_and_fail(src: str | os.PathLike[str], dst: str | os.PathLike[str]) -> None:
            if Path(dst) == target:
                temp_path = Path(src)
                backup = self.root / "orig-temp.bin"
                real_replace(temp_path, backup)
                real_replace(victim, temp_path)
                swapped_holder["path"] = temp_path
                raise OSError("injected replace failure after swap")
            real_replace(src, dst)

        with patch("backend.modules.notes.os.replace", side_effect=swap_and_fail):
            with self.assertRaises(OSError):
                save_note(self.root, "note.md", "updated", version)

        self.assertEqual(target.read_bytes(), b"original")
        self.assertTrue(swapped_holder["path"].exists())
        self.assertEqual(swapped_holder["path"].read_bytes(), b"preserve me")

    def test_save_conflict_streams_large_disk_file_without_overwriting(self) -> None:
        target = self.root / "grown.txt"
        target.write_bytes(b"small")
        version = read_text_file(self.root, "grown.txt")["version"]
        target.write_bytes(b"x" * (3 * 1024 * 1024))
        with patch.object(Path, "read_bytes", side_effect=AssertionError("Version check must stream the file")):
            with self.assertRaises(NoteConflictError):
                save_text_file(self.root, "grown.txt", "local", version)
        self.assertEqual(target.stat().st_size, 3 * 1024 * 1024)

    def test_save_hashes_existing_file_once(self) -> None:
        target = self.root / "once.txt"
        target.write_bytes(b"original")
        version = read_text_file(self.root, "once.txt")["version"]
        with patch("backend.modules.notes.hashlib.file_digest", wraps=hashlib.file_digest) as digest:
            save_text_file(self.root, "once.txt", "updated", version)
        self.assertEqual(digest.call_count, 1)
        self.assertEqual(target.read_bytes(), b"updated")

    def test_bridge_text_file_api_and_commit_move_rebases_open_files(self) -> None:
        class TestWindow:
            def __init__(self) -> None:
                self.values: dict[str, int] = {}
                self.state: SharedState = self.values

            def destroy(self) -> None:
                pass

        old_file = self.root / "old.txt"
        old_file.write_bytes(UTF8_BOM + b"hello\r\n")
        app_data_directory = tempfile.TemporaryDirectory()
        self.addCleanup(app_data_directory.cleanup)
        app_data = Path(app_data_directory.name)
        bridge = Bridge(index_directory=app_data / "indexes", recovery_directory=app_data)
        self.addCleanup(bridge._close)
        window = TestWindow()
        bridge._attach_window(window)
        workspace = bridge.open_workspace(str(self.root))["workspace_id"]

        loaded = bridge.read_text_file(workspace, "old.txt")
        self.assertTrue(loaded["ok"])
        self.assertTrue(loaded["has_bom"])
        saved = bridge.save_text_file(
            workspace, "old.txt", "updated\r\n", loaded["version"], True
        )
        self.assertEqual(old_file.read_bytes(), UTF8_BOM + b"updated\r\n")
        self.assertTrue(saved["has_bom"])

        if os.name == "nt":
            bridge.set_open_files(workspace, ["old.txt"])
            bridge.commit_move(workspace, "old.txt", "new.txt", None, [])
            expected_watched = os.path.normcase(os.path.abspath(self.root / "new.txt"))
            self.assertEqual(bridge._open_notes, {expected_watched})
            deadline = time.monotonic() + 3
            while "note_revision" not in window.values and time.monotonic() < deadline:
                time.sleep(0.01)
            self.assertIn("note_revision", window.values)

        second = bridge.open_workspace(str(self.root))["workspace_id"]
        self.assertNotEqual(workspace, second)
        with self.assertRaises(ValueError):
            bridge.read_text_file(workspace, "new.txt" if os.name == "nt" else "old.txt")

    def test_resolve_note_link_can_create_and_create_text_file(self) -> None:
        source = self.root / "source.md"
        source.write_text("# Source\n", encoding="utf-8")
        (self.root / "folder").mkdir()
        app_data_directory = tempfile.TemporaryDirectory()
        self.addCleanup(app_data_directory.cleanup)
        app_data = Path(app_data_directory.name)
        bridge = Bridge(index_directory=app_data / "indexes", recovery_directory=app_data)
        self.addCleanup(bridge._close)
        workspace = bridge.open_workspace(str(self.root))["workspace_id"]

        # Allowed editable targets when parent exists.
        for href in ("missing.md", "missing.txt", "helper.py", "app.js", "style.css"):
            info = bridge.resolve_note_link(workspace, "source.md", href)
            self.assertFalse(info["is_file"])
            self.assertTrue(info["parent_exists"])
            self.assertTrue(info["can_create"], f"Expected can_create=True for {href}")

        # Blocked binary / unknown / missing-parent / existing-dir targets.
        for href in ("img.png", "doc.pdf", "clip.mp3", "vid.mp4", "arch.zip", "blob.unknownext", "noext", "no-parent/new.md", "folder"):
            info = bridge.resolve_note_link(workspace, "source.md", href)
            self.assertFalse(info["is_file"])
            self.assertFalse(info["can_create"], f"Expected can_create=False for {href}")

        # Exclusive creation succeeds for recognized text/code and Markdown.
        self.assertEqual(bridge.create_text_file(workspace, "helper.py"), "helper.py")
        self.assertEqual(bridge.create_text_file(workspace, "new.md"), "new.md")
        self.assertEqual((self.root / "helper.py").read_text(encoding="utf-8"), "")
        self.assertEqual((self.root / "new.md").read_text(encoding="utf-8"), "")

        # Never overwrite an existing file.
        (self.root / "helper.py").write_text("print('keep')\n", encoding="utf-8")
        with self.assertRaises(FileExistsError):
            bridge.create_text_file(workspace, "helper.py")
        self.assertEqual((self.root / "helper.py").read_text(encoding="utf-8"), "print('keep')\n")

        # Reject non-allowlisted extensions, missing parents, and traversal.
        with self.assertRaises(ValueError):
            bridge.create_text_file(workspace, "img.png")
        with self.assertRaises(ValueError):
            bridge.create_text_file(workspace, "blob.unknownext")
        with self.assertRaises(ValueError):
            bridge.create_text_file(workspace, "../outside.md")
        with self.assertRaises(FileNotFoundError):
            bridge.create_text_file(workspace, "no-parent/new.md")
