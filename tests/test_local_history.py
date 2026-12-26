"""Exercise local-history snapshots through isolated app-data directories."""

import hashlib
import ntpath
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from backend.app.bridge import Bridge
from backend.app.local_history import HistoryReason, LocalHistoryStore, _path_identity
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
            *,
            reason: HistoryReason = "save",
        ) -> None:
            record(
                workspace_root,
                relative_path,
                source_path,
                expected_version,
                reason=reason,
            )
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

    def test_clock_rollback_does_not_prune_the_newest_snapshot(self) -> None:
        path = self.root / "note.md"
        retained = LocalHistoryStore(self.data / "clock", keep=1)
        for content, timestamp in ((b"before clock rollback", 200), (b"newest", 100)):
            path.write_bytes(content)
            with patch("backend.app.local_history.time.time_ns", return_value=timestamp):
                retained.record_current_file(
                    self.root,
                    "note.md",
                    path,
                    hashlib.sha256(content).hexdigest(),
                )

        entries = retained.list_entries(self.root, "note.md")
        self.assertEqual(len(entries), 1)
        self.assertEqual(entries[0]["created_ns"], 201)
        self.assertEqual(
            [item["data"] for item in retained.list_snapshots(self.root, "note.md")],
            [b"newest"],
        )

    def test_path_identity_preserves_posix_backslashes(self) -> None:
        self.assertNotEqual(
            _path_identity(r"folder\file.md", windows=False),
            _path_identity("folder/file.md", windows=False),
        )
        self.assertEqual(
            _path_identity(r"folder\file.md", windows=True),
            _path_identity("folder/file.md", windows=True),
        )

    def test_windows_path_identity_preserves_legacy_nested_keys_and_case_distinctions(self) -> None:
        legacy_nested_key = ntpath.normcase(r"folder\nested\note.md")
        self.assertEqual(
            _path_identity("folder/nested/note.md", windows=True),
            legacy_nested_key,
        )
        self.assertNotEqual(
            _path_identity("folder/ß.md", windows=True),
            _path_identity("folder/ss.md", windows=True),
        )

    def test_prune_failure_propagates_without_falling_back_with_missing_temp(self) -> None:
        path = self.root / "note.md"
        retained = LocalHistoryStore(self.data / "prune-failure", keep=2)
        for content in (b"one", b"two"):
            path.write_bytes(content)
            retained.record_current_file(
                self.root,
                "note.md",
                path,
                hashlib.sha256(content).hexdigest(),
            )
        retained.keep = 1
        oldest_snapshot = retained._entries(
            retained._entry_directory(self.root, "note.md")
        )[0][0]
        original_unlink = Path.unlink

        def fail_oldest_unlink(candidate: Path, *args: object, **kwargs: object) -> None:
            if candidate == oldest_snapshot:
                raise OSError("prune blocked")
            original_unlink(candidate, *args, **kwargs)

        with patch.object(Path, "unlink", fail_oldest_unlink):
            with self.assertRaisesRegex(OSError, "prune blocked"):
                save_note(
                    self.root,
                    "note.md",
                    "three",
                    hashlib.sha256(b"two").hexdigest(),
                    history=retained,
                )

        self.assertEqual(path.read_bytes(), b"two")
        self.assertEqual(
            [item["data"] for item in retained.list_snapshots(self.root, "note.md")],
            [b"one", b"two"],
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
        self.assertEqual(
            self.bridge._history.list_entries(self.root, "link.md")[0]["reason"],
            "link-rewrite",
        )

    def test_restore_keeps_exact_bytes_and_previous_current_version(self) -> None:
        path = self.root / "note.md"
        original = UTF8_BOM + b"# Before\r\nsecond\r\n"
        current = UTF8_BOM + b"# Current\r\nsecond\r\n"
        path.write_bytes(original)
        initial = self.bridge.read_note(self.workspace, "note.md")
        self.bridge.save_note(
            self.workspace,
            "note.md",
            "# Current\r\nsecond\r\n",
            initial["version"],
            True,
        )

        listing = self.bridge.list_local_history(self.workspace, "note.md")
        self.assertEqual(
            listing["current_version"], hashlib.sha256(current).hexdigest()
        )
        self.assertEqual(len(listing["entries"]), 1)
        entry = listing["entries"][0]
        self.assertEqual(entry["reason"], "save")
        selected = self.bridge.get_local_history_snapshot(
            self.workspace, "note.md", entry["id"]
        )
        self.assertEqual(selected["content"], "# Before\r\nsecond\r\n")
        self.assertTrue(selected["has_bom"])

        restored = self.bridge.restore_local_history_snapshot(
            self.workspace,
            "note.md",
            entry["id"],
            listing["current_version"],
        )

        self.assertEqual(path.read_bytes(), original)
        self.assertEqual(restored["content"], "# Before\r\nsecond\r\n")
        self.assertEqual(restored["version"], hashlib.sha256(original).hexdigest())
        self.assertTrue(restored["has_bom"])
        new_history = self.bridge._history.list_snapshots(self.root, "note.md")
        self.assertEqual([item["data"] for item in new_history], [original, current])
        self.assertEqual(new_history[-1]["reason"], "restore")

    def test_text_restore_keeps_exact_bom_and_line_endings(self) -> None:
        path = self.root / "source.py"
        original = UTF8_BOM + b"first\r\nsecond\r\n"
        current = UTF8_BOM + b"changed\r\nsecond\r\n"
        path.write_bytes(original)
        initial = self.bridge.read_text_file(self.workspace, "source.py")
        self.assertTrue(initial["ok"])
        self.bridge.save_text_file(
            self.workspace,
            "source.py",
            "changed\r\nsecond\r\n",
            initial["version"],
            True,
        )

        listing = self.bridge.list_local_history(self.workspace, "source.py")
        selected = self.bridge.get_local_history_snapshot(
            self.workspace, "source.py", listing["entries"][0]["id"]
        )
        restored = self.bridge.restore_local_history_snapshot(
            self.workspace,
            "source.py",
            selected["id"],
            listing["current_version"],
        )

        self.assertEqual(path.read_bytes(), original)
        self.assertEqual(restored["content"], "first\r\nsecond\r\n")
        self.assertTrue(restored["has_bom"])
        self.assertEqual(restored["version"], hashlib.sha256(original).hexdigest())
        self.assertEqual(
            [item["data"] for item in self.bridge._history.list_snapshots(self.root, "source.py")],
            [original, current],
        )

    def test_failed_restore_keeps_selected_snapshot_until_commit_then_prunes(self) -> None:
        path = self.root / "source.py"
        path.write_bytes(b"old version")
        old = self.bridge.read_text_file(self.workspace, "source.py")
        self.assertTrue(old["ok"])
        middle = self.bridge.save_text_file(
            self.workspace, "source.py", "middle version", old["version"]
        )
        current = self.bridge.save_text_file(
            self.workspace, "source.py", "current version", middle["version"]
        )
        selected = self.bridge.list_local_history(self.workspace, "source.py")["entries"][0]
        self.bridge._history.keep = 2
        actual_replace = os.replace

        def fail_workspace_replace(source: object, destination: object) -> None:
            if Path(destination) == path:
                raise PermissionError("restore destination is locked")
            actual_replace(source, destination)

        with patch("backend.modules.notes.os.replace", side_effect=fail_workspace_replace):
            with self.assertRaisesRegex(PermissionError, "destination is locked"):
                self.bridge.restore_local_history_snapshot(
                    self.workspace,
                    "source.py",
                    selected["id"],
                    current["version"],
                )

        self.assertEqual(path.read_bytes(), b"current version")
        retained_after_failure = self.bridge._history.list_snapshots(
            self.root, "source.py"
        )
        self.assertEqual(
            [item["data"] for item in retained_after_failure],
            [b"old version", b"middle version", b"current version"],
            "A failed restore must leave every pre-existing snapshot intact.",
        )

        restored = self.bridge.restore_local_history_snapshot(
            self.workspace,
            "source.py",
            selected["id"],
            current["version"],
        )

        self.assertEqual(restored["content"], "old version")
        self.assertEqual(path.read_bytes(), b"old version")
        self.assertEqual(
            [item["data"] for item in self.bridge._history.list_snapshots(self.root, "source.py")],
            [b"middle version", b"current version"],
        )

    def test_restore_rejects_external_change_since_history_list(self) -> None:
        path = self.root / "note.md"
        path.write_bytes(b"old")
        original = self.bridge.read_note(self.workspace, "note.md")
        self.bridge.save_note(
            self.workspace, "note.md", "current", original["version"]
        )
        listing = self.bridge.list_local_history(self.workspace, "note.md")
        path.write_bytes(b"external update")

        with self.assertRaises(NoteConflictError):
            self.bridge.restore_local_history_snapshot(
                self.workspace,
                "note.md",
                listing["entries"][0]["id"],
                listing["current_version"],
            )

        self.assertEqual(path.read_bytes(), b"external update")

    @unittest.skipUnless(os.name == "nt", "Windows read-only replacement semantics")
    def test_read_only_file_restore_failure_keeps_current_bytes(self) -> None:
        path = self.root / "note.md"
        path.write_bytes(b"old")
        initial = self.bridge.read_note(self.workspace, "note.md")
        saved = self.bridge.save_note(
            self.workspace, "note.md", "current", initial["version"]
        )
        listing = self.bridge.list_local_history(self.workspace, "note.md")
        path.chmod(0o444)
        self.addCleanup(lambda: path.exists() and path.chmod(0o644))

        with self.assertRaises(OSError):
            self.bridge.restore_local_history_snapshot(
                self.workspace,
                "note.md",
                listing["entries"][0]["id"],
                saved["version"],
            )

        self.assertEqual(path.read_bytes(), b"current")


if __name__ == "__main__":
    unittest.main()
