"""Exercise local-history snapshots through isolated app-data directories."""

import hashlib
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from backend.app.bridge import Bridge
from backend.app.local_history import LocalHistoryStore
from backend.modules.notes import (
    UTF8_BOM,
    NoteConflictError,
    read_note,
    read_text_file,
    save_note,
    save_text_file,
)


class LocalHistoryStoreTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.base = Path(self.temporary.name)
        self.root = self.base / "workspace"
        self.root.mkdir()
        self.data = self.base / "app-data"
        self.store = LocalHistoryStore(self.data)

    def test_save_note_keeps_exact_previous_bom_and_line_endings(self) -> None:
        original = UTF8_BOM + b"# Before\r\nsecond\r\n"
        path = self.root / "note.md"
        path.write_bytes(original)
        snapshot = read_note(self.root, "note.md")

        saved = save_note(
            self.root,
            "note.md",
            "# After\r\nsecond\r\n",
            snapshot["version"],
            has_bom=True,
            history=self.store,
        )

        self.assertEqual(path.read_bytes(), UTF8_BOM + b"# After\r\nsecond\r\n")
        self.assertNotEqual(saved["version"], snapshot["version"])
        self.assertEqual(
            [item["data"] for item in self.store.list_snapshots(self.root, "note.md")],
            [original],
        )

    def test_save_text_file_uses_the_same_exact_snapshot_path(self) -> None:
        original = b"value = 'before'\r\n"
        path = self.root / "helper.py"
        path.write_bytes(original)
        loaded = read_text_file(self.root, "helper.py")
        self.assertTrue(loaded["ok"])
        if not loaded["ok"]:
            self.fail("Expected the temporary text file to load")

        save_text_file(
            self.root,
            "helper.py",
            "value = 'after'\r\n",
            loaded["version"],
            history=self.store,
        )

        self.assertEqual(
            [
                item["data"]
                for item in self.store.list_snapshots(self.root, "helper.py")
            ],
            [original],
        )

    def test_stale_version_is_rejected_without_saving_history(self) -> None:
        path = self.root / "note.md"
        path.write_bytes(b"before\r\n")
        snapshot = read_note(self.root, "note.md")
        path.write_bytes(b"outside edit\r\n")

        with self.assertRaises(NoteConflictError):
            save_note(
                self.root,
                "note.md",
                "local edit\r\n",
                snapshot["version"],
                history=self.store,
            )

        self.assertEqual(path.read_bytes(), b"outside edit\r\n")
        self.assertEqual(self.store.list_snapshots(self.root, "note.md"), [])

    def test_history_write_failure_aborts_workspace_save(self) -> None:
        path = self.root / "note.md"
        original = b"before\r\n"
        path.write_bytes(original)
        snapshot = read_note(self.root, "note.md")

        with patch.object(
            self.store,
            "record_current_file",
            side_effect=OSError("history device unavailable"),
        ):
            with self.assertRaisesRegex(OSError, "history device unavailable"):
                save_note(
                    self.root,
                    "note.md",
                    "after\r\n",
                    snapshot["version"],
                    history=self.store,
                )

        self.assertEqual(path.read_bytes(), original)
        self.assertEqual(self.store.list_snapshots(self.root, "note.md"), [])
        self.assertEqual(list(self.root.iterdir()), [path])

    def test_final_check_catches_external_edit_after_snapshot(self) -> None:
        path = self.root / "note.md"
        original = b"before\r\n"
        external = b"outside edit\r\n"
        path.write_bytes(original)
        snapshot = read_note(self.root, "note.md")
        record = self.store.record_current_file

        def record_then_external_edit(
            workspace_root: Path,
            relative_path: str,
            source_path: Path,
            expected_version: str,
        ) -> None:
            record(workspace_root, relative_path, source_path, expected_version)
            path.write_bytes(external)

        with patch.object(
            self.store,
            "record_current_file",
            side_effect=record_then_external_edit,
        ):
            with self.assertRaises(NoteConflictError):
                save_note(
                    self.root,
                    "note.md",
                    "local edit\r\n",
                    snapshot["version"],
                    history=self.store,
                )

        self.assertEqual(path.read_bytes(), external)
        self.assertEqual(
            [item["data"] for item in self.store.list_snapshots(self.root, "note.md")],
            [original],
        )

    def test_adjacent_duplicate_is_skipped_and_retention_keeps_newest(self) -> None:
        path = self.root / "note.md"
        path.write_bytes(b"same")
        version = hashlib.sha256(b"same").hexdigest()
        deduplicating = LocalHistoryStore(self.data / "deduplicate", keep=2)
        deduplicating.record_current_file(self.root, "note.md", path, version)
        deduplicating.record_current_file(self.root, "note.md", path, version)
        self.assertEqual(
            [
                item["data"]
                for item in deduplicating.list_snapshots(self.root, "note.md")
            ],
            [b"same"],
        )

        retained = LocalHistoryStore(self.data / "retained", keep=2)
        for content in (b"one", b"two", b"three"):
            path.write_bytes(content)
            retained.record_current_file(
                self.root, "note.md", path, hashlib.sha256(content).hexdigest()
            )
        self.assertEqual(
            [item["data"] for item in retained.list_snapshots(self.root, "note.md")],
            [b"two", b"three"],
        )

    def test_history_directory_inside_workspace_is_rejected(self) -> None:
        path = self.root / "note.md"
        path.write_bytes(b"before")
        snapshot = read_note(self.root, "note.md")
        unsafe_store = LocalHistoryStore(self.root / ".app-data")

        with self.assertRaisesRegex(OSError, "outside the workspace"):
            save_note(
                self.root,
                "note.md",
                "after",
                snapshot["version"],
                history=unsafe_store,
            )

        self.assertEqual(path.read_bytes(), b"before")


class BridgeLocalHistoryTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.base = Path(self.temporary.name)
        self.root = self.base / "workspace"
        self.root.mkdir()
        self.app_data = self.base / "app-data"
        with patch("backend.app.bridge.SETTINGS_PATH", self.app_data / "settings.json"):
            self.bridge = Bridge(
                index_directory=self.app_data / "indexes",
                recovery_directory=self.app_data,
            )
        self.addCleanup(self.bridge._close)
        self.workspace = self.bridge.open_workspace(str(self.root))["workspace_id"]

    def test_bridge_save_and_replace_all_capture_previous_bytes(self) -> None:
        note = self.root / "note.md"
        note.write_bytes(UTF8_BOM + b"before token\r\n")
        snapshot = self.bridge.read_note(self.workspace, "note.md")
        self.bridge.save_note(
            self.workspace,
            "note.md",
            "before token saved\r\n",
            snapshot["version"],
            True,
        )

        code = self.root / "helper.py"
        code.write_bytes(b"token = 'before'\n")
        preview = self.bridge.preview_workspace_replace(
            self.workspace, "before", "after"
        )
        targets = [
            {"path": item["path"], "version": item["version"]}
            for item in preview["files"]
        ]
        result = self.bridge.apply_workspace_replace(
            self.workspace, "before", "after", targets
        )

        self.assertEqual(result["failures"], [])
        self.assertEqual(
            [
                item["data"]
                for item in self.bridge._history.list_snapshots(self.root, "note.md")
            ],
            [
                UTF8_BOM + b"before token\r\n",
                UTF8_BOM + b"before token saved\r\n",
            ],
        )
        self.assertEqual(
            [
                item["data"]
                for item in self.bridge._history.list_snapshots(self.root, "helper.py")
            ],
            [b"token = 'before'\n"],
        )

    @unittest.skipUnless(os.name == "nt", "Windows rename semantics")
    def test_link_rewrite_records_pre_rewrite_content_at_destination_path(self) -> None:
        (self.root / "old.png").write_bytes(b"image")
        note = self.root / "link.md"
        original = UTF8_BOM + b"[image](old.png)\r\n"
        note.write_bytes(original)
        snapshot = self.bridge.read_note(self.workspace, "link.md")
        versions = [
            {
                "path": path,
                "version": self.bridge.read_note(self.workspace, path)["version"],
            }
            for path in self.bridge.list_plan_notes(self.workspace)
        ]

        result = self.bridge.commit_move(
            self.workspace,
            "old.png",
            "new.png",
            versions,
            [{**snapshot, "content": "[image](new.png)\r\n"}],
        )

        self.assertEqual(result["failures"], [])
        self.assertEqual(
            [
                item["data"]
                for item in self.bridge._history.list_snapshots(self.root, "link.md")
            ],
            [original],
        )


if __name__ == "__main__":
    unittest.main()
