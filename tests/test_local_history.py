"""Exercise local-history snapshots through isolated app-data directories."""

import errno
import hashlib
import ntpath
import os
import stat
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from backend.app.bridge import Bridge
from backend.app.local_history import (
    HistoryReason,
    LocalHistoryStorageError,
    LocalHistoryStore,
    _path_identity,
)
from backend.services.workspace_ops import editable_regular_files_under_move
from backend.modules.notes import (
    UTF8_BOM,
    NoteConflictError,
    read_note,
    read_text_file,
    save_note,
    save_text_file,
)


class _FakeScandir:
    def __init__(self, entries: list[object]) -> None:
        self.entries = entries

    def __enter__(self):
        return iter(self.entries)

    def __exit__(self, _type: object, _value: object, _traceback: object) -> None:
        return None


def _same_path(left: Path, right: Path) -> bool:
    """Compare Windows short/long path aliases and not-yet-created children."""
    try:
        return left.samefile(right)
    except OSError:
        if left.name != right.name:
            return False
        if left.parent == left or right.parent == right:
            return os.path.normcase(str(left)) == os.path.normcase(str(right))
        return _same_path(left.parent, right.parent)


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
            defer_prune: bool = False,
        ) -> None:
            record(
                workspace_root,
                relative_path,
                source_path,
                expected_version,
                reason=reason,
                defer_prune=defer_prune,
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

    def test_workspace_usage_counts_only_regular_snapshots_for_that_workspace(self) -> None:
        usage_store = LocalHistoryStore(self.data / "usage")
        expected_on_disk = 0
        for relative, payload in (("note.md", b"one"), ("src/tool.py", b"two-two")):
            source = self.root / relative
            source.parent.mkdir(parents=True, exist_ok=True)
            source.write_bytes(payload)
            usage_store.record_current_file(
                self.root, relative, source, hashlib.sha256(payload).hexdigest()
            )
            bucket = usage_store._entry_directory(self.root, relative)
            expected_on_disk += sum(p.stat().st_size for p in bucket.iterdir() if p.is_file())

        first_bucket = usage_store._entry_directory(self.root, "note.md")
        (first_bucket / ".pending-test.tmp").write_bytes(b"ignored temporary data")
        (first_bucket / "not-a-snapshot.snapshot").write_bytes(b"ignored invalid name")

        other_root = self.base / "other-workspace"
        other_root.mkdir()
        other_path = other_root / "other.md"
        other_path.write_bytes(b"different workspace")
        usage_store.record_current_file(
            other_root,
            "other.md",
            other_path,
            hashlib.sha256(b"different workspace").hexdigest(),
        )

        self.assertEqual(
            usage_store.workspace_usage(self.root),
            {"snapshot_count": 2, "size_bytes": expected_on_disk},
        )

    def test_workspace_usage_of_missing_store_is_zero_without_creating_it(self) -> None:
        missing_store = LocalHistoryStore(self.data / "not-created")
        self.assertEqual(
            missing_store.workspace_usage(self.root),
            {"snapshot_count": 0, "size_bytes": 0},
        )
        self.assertFalse(missing_store.data_directory.exists())

    def test_workspace_usage_refuses_symlink_bucket_before_scanning_its_target(self) -> None:
        usage_store = LocalHistoryStore(self.data / "usage-link")
        bucket = usage_store._entry_directory(self.root, "note.md")
        bucket.parent.mkdir(parents=True)
        outside = self.base / "outside-history-target"
        outside.mkdir()
        (outside / ("00000000000000000001-save-" + "a" * 64 + "-1234abcd.snapshot")).write_bytes(b"outside")

        scanned_paths: list[Path] = []

        class LinkedBucket:
            name = bucket.name

            @staticmethod
            def is_symlink() -> bool:
                return True

        def record_scandir(path: object):
            if isinstance(path, (str, bytes, os.PathLike)):
                scanned_paths.append(Path(path))
                if _same_path(Path(path), bucket.parent):
                    return _FakeScandir([LinkedBucket()])
            raise AssertionError(f"Unexpected scan path: {path}")

        with patch("backend.app.local_history.os.scandir", side_effect=record_scandir):
            with self.assertRaisesRegex(OSError, "cannot follow a link or junction"):
                usage_store.workspace_usage(self.root)
        self.assertFalse(any(_same_path(scanned, outside) for scanned in scanned_paths))

    def test_workspace_usage_refuses_junction_bucket_before_scanning_it(self) -> None:
        usage_store = LocalHistoryStore(self.data / "usage-junction")
        bucket = usage_store._entry_directory(self.root, "note.md")
        bucket.parent.mkdir(parents=True)
        scanned_paths: list[Path] = []

        class JunctionBucket:
            name = bucket.name

            @staticmethod
            def is_symlink() -> bool:
                return False

            @staticmethod
            def stat(*, follow_symlinks: bool):
                if follow_symlinks:
                    raise AssertionError("Symlink or junction must not be followed")
                return type("Info", (), {"st_mode": stat.S_IFDIR})()

        def record_scandir(path: object):
            if isinstance(path, (str, bytes, os.PathLike)):
                scanned_paths.append(Path(path))
                if _same_path(Path(path), bucket.parent):
                    return _FakeScandir([JunctionBucket()])
            raise AssertionError(f"Unexpected scan path: {path}")

        def is_junction(candidate: Path) -> bool:
            return _same_path(candidate, bucket)

        with patch("backend.app.local_history.os.scandir", side_effect=record_scandir):
            with patch.object(type(bucket), "is_junction", is_junction):
                with self.assertRaisesRegex(OSError, "cannot follow a link or junction"):
                    usage_store.workspace_usage(self.root)
        self.assertEqual(len(scanned_paths), 1)
        self.assertTrue(_same_path(scanned_paths[0], bucket.parent))

    def test_workspace_usage_refuses_symlink_snapshot_without_following_it(self) -> None:
        usage_store = LocalHistoryStore(self.data / "usage-snapshot-link")
        bucket = usage_store._entry_directory(self.root, "note.md")
        bucket.parent.mkdir(parents=True)
        outside = self.base / "outside-snapshot-target"
        outside.mkdir()
        snapshot_name = "00000000000000000001-save-" + "b" * 64 + "-1234abcd.snapshot"
        (outside / snapshot_name).write_bytes(b"outside")
        scanned_paths: list[Path] = []

        class RegularBucket:
            name = bucket.name

            @staticmethod
            def is_symlink() -> bool:
                return False

            @staticmethod
            def stat(*, follow_symlinks: bool):
                if follow_symlinks:
                    raise AssertionError("Bucket scan must not follow links")
                return type("Info", (), {"st_mode": stat.S_IFDIR})()

        class LinkedSnapshot:
            name = snapshot_name

            @staticmethod
            def is_symlink() -> bool:
                return True

        def record_scandir(path: object):
            if isinstance(path, (str, bytes, os.PathLike)):
                scanned = Path(path)
                scanned_paths.append(scanned)
                if _same_path(scanned, bucket.parent):
                    return _FakeScandir([RegularBucket()])
                if _same_path(scanned, bucket):
                    return _FakeScandir([LinkedSnapshot()])
            raise AssertionError(f"Unexpected scan path: {path}")

        with patch("backend.app.local_history.os.scandir", side_effect=record_scandir):
            with self.assertRaisesRegex(OSError, "cannot follow a link or junction"):
                usage_store.workspace_usage(self.root)
        self.assertEqual(len(scanned_paths), 2)
        self.assertTrue(_same_path(scanned_paths[0], bucket.parent))
        self.assertTrue(_same_path(scanned_paths[1], bucket))
        self.assertFalse(any(_same_path(scanned, outside) for scanned in scanned_paths))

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

    def test_path_identity_canonicalizes_relative_variants(self) -> None:
        canonical_win = _path_identity("folder/note.md", windows=True)
        for variant in ("./folder/note.md", "folder//note.md", r"folder\note.md", r".\folder\\note.md"):
            self.assertEqual(_path_identity(variant, windows=True), canonical_win)
        canonical_posix = _path_identity("folder/note.md", windows=False)
        for variant in ("./folder/note.md", "folder//note.md"):
            self.assertEqual(_path_identity(variant, windows=False), canonical_posix)

    def test_noncanonical_saves_share_one_history_bucket(self) -> None:
        (self.root / "folder").mkdir()
        path = self.root / "folder" / "note.md"
        path.write_bytes(b"v1")
        save_note(
            self.root,
            "./folder/note.md",
            "v2",
            hashlib.sha256(b"v1").hexdigest(),
            history=self.store,
        )
        save_note(
            self.root,
            "folder//note.md",
            "v3",
            hashlib.sha256(b"v2").hexdigest(),
            history=self.store,
        )
        self.assertEqual(
            [item["data"] for item in self.store.list_snapshots(self.root, "folder/note.md")],
            [b"v1", b"v2"],
        )

    def test_prune_failure_after_commit_keeps_saved_file_and_history(self) -> None:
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
            save_note(
                self.root,
                "note.md",
                "three",
                hashlib.sha256(b"two").hexdigest(),
                history=retained,
            )

        self.assertEqual(path.read_bytes(), b"three")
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

    @unittest.skipUnless(os.name == "nt", "Windows path identity")
    def test_case_only_move_keeps_the_same_history_bucket(self) -> None:
        path = self.root / "note.md"
        path.write_bytes(b"previous")
        self.store.record_current_file(
            self.root, "note.md", path, hashlib.sha256(b"previous").hexdigest()
        )

        plan = self.store.plan_path_moves(self.root, [("note.md", "NOTE.md")])

        self.assertEqual(plan, [])
        self.assertEqual(
            [item["data"] for item in self.store.list_snapshots(self.root, "NOTE.md")],
            [b"previous"],
        )

    @unittest.skipUnless(os.name == "nt", "Windows path identity")
    def test_plan_rejects_one_source_identity_mapped_to_two_destinations(self) -> None:
        path = self.root / "folder" / "note.md"
        path.parent.mkdir()
        path.write_bytes(b"previous")
        self.store.record_current_file(
            self.root,
            "folder/note.md",
            path,
            hashlib.sha256(b"previous").hexdigest(),
        )

        with self.assertRaisesRegex(ValueError, "share one Local History identity"):
            self.store.plan_path_moves(
                self.root,
                [
                    ("folder/note.md", "new/one.md"),
                    ("FOLDER/NOTE.MD", "new/two.md"),
                ],
            )

    @unittest.skipUnless(os.name == "nt", "Windows no-replace rename semantics")
    def test_destination_created_after_preflight_is_never_replaced(self) -> None:
        source = self.root / "old.md"
        source.write_bytes(b"previous")
        self.store.record_current_file(
            self.root, "old.md", source, hashlib.sha256(b"previous").hexdigest()
        )
        plan = self.store.plan_path_moves(self.root, [("old.md", "new.md")])
        destination_bucket = plan[0]["destination_bucket"]
        actual_rename = self.store._rename_directory_without_replacement

        def create_collision(source_bucket: Path, target_bucket: Path) -> None:
            target_bucket.mkdir()
            (target_bucket / "unrelated-data").write_bytes(b"keep")
            actual_rename(source_bucket, target_bucket)

        with patch.object(
            self.store,
            "_rename_directory_without_replacement",
            side_effect=create_collision,
        ):
            failures = self.store.apply_path_moves(plan)

        self.assertEqual(len(failures), 1)
        self.assertEqual((destination_bucket / "unrelated-data").read_bytes(), b"keep")
        self.assertEqual(
            [item["data"] for item in self.store.list_snapshots(self.root, "old.md")],
            [b"previous"],
        )
        self.assertEqual(self.store.list_snapshots(self.root, "new.md"), [])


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

    def _restart_bridge(self) -> tuple[Bridge, str]:
        self.bridge._close()
        with patch("backend.app.bridge.SETTINGS_PATH", self.app_data / "settings.json"):
            restarted = Bridge(
                index_directory=self.app_data / "indexes",
                recovery_directory=self.app_data,
            )
        self.addCleanup(restarted._close)
        workspace = restarted.open_workspace(str(self.root))["workspace_id"]
        return restarted, workspace

    def test_ordinary_save_history_survives_bridge_restart(self) -> None:
        path = self.root / "note.md"
        path.write_bytes(b"before save\r\n")
        before = self.bridge.read_note(self.workspace, "note.md")
        saved = self.bridge.save_note(
            self.workspace, "note.md", "after save\r\n", before["version"]
        )

        restarted, workspace = self._restart_bridge()
        listing = restarted.list_local_history(workspace, "note.md")
        self.assertEqual(listing["current_version"], saved["version"])
        self.assertEqual(len(listing["entries"]), 1)
        historical = restarted.get_local_history_snapshot(
            workspace, "note.md", listing["entries"][0]["id"]
        )
        self.assertEqual(historical["content"], "before save\r\n")
        self.assertFalse(historical["has_bom"])
        self.assertEqual(path.read_bytes(), b"after save\r\n")

    def test_failed_save_preserves_history_and_draft_across_bridge_restart(self) -> None:
        path = self.root / "note.md"
        path.write_bytes(b"before save\r\n")
        before = self.bridge.read_note(self.workspace, "note.md")
        saved = self.bridge.save_note(
            self.workspace, "note.md", "saved version\r\n", before["version"]
        )
        draft_text = "latest unsaved draft\r\n"
        draft_revision = self.bridge.save_draft(
            self.workspace, "note.md", draft_text, saved["version"]
        )
        actual_replace = os.replace

        def fail_workspace_replace(source: object, destination: object) -> None:
            if Path(destination).resolve() == path.resolve():
                raise PermissionError("save destination is locked")
            actual_replace(source, destination)

        with patch("backend.modules.notes.os.replace", side_effect=fail_workspace_replace):
            with self.assertRaisesRegex(PermissionError, "save destination is locked"):
                self.bridge.save_note(
                    self.workspace, "note.md", draft_text, saved["version"]
                )

        restarted, workspace = self._restart_bridge()
        self.assertEqual(path.read_bytes(), b"saved version\r\n")
        recovered = restarted.get_draft(workspace, "note.md", draft_revision)
        self.assertIsNotNone(recovered)
        assert recovered is not None
        self.assertEqual(recovered["revision"], draft_revision)
        self.assertEqual(recovered["path"], "note.md")
        self.assertEqual(recovered["text"], draft_text)
        self.assertEqual(recovered["version"], saved["version"])
        listing = restarted.list_local_history(workspace, "note.md")
        self.assertEqual(listing["current_version"], saved["version"])
        historical_contents = [
            restarted.get_local_history_snapshot(workspace, "note.md", item["id"])[
                "content"
            ]
            for item in listing["entries"]
        ]
        self.assertCountEqual(
            historical_contents, ["before save\r\n", "saved version\r\n"]
        )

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

    def test_bridge_local_history_usage_reports_workspace_totals_on_request(self) -> None:
        note = self.root / "note.md"
        previous = b"previous saved bytes\r\n"
        note.write_bytes(previous)
        snapshot = self.bridge.read_note(self.workspace, "note.md")
        self.bridge.save_note(
            self.workspace,
            "note.md",
            "next saved bytes\r\n",
            snapshot["version"],
        )

        bucket = self.bridge._history._entry_directory(self.root, "note.md")
        actual_size = sum(p.stat().st_size for p in bucket.iterdir() if p.is_file())
        self.assertGreater(actual_size, len(previous))
        self.assertEqual(
            self.bridge.get_local_history_usage(self.workspace),
            {"snapshot_count": 1, "size_bytes": actual_size},
        )

    @unittest.skipUnless(os.name == "nt", "Windows rename semantics")
    def test_move_rekeys_file_history_and_survives_store_restart(self) -> None:
        path = self.root / "old.md"
        path.write_bytes(b"version one")
        before = self.bridge.read_note(self.workspace, "old.md")
        self.bridge.save_note(self.workspace, "old.md", "version two", before["version"])

        result = self.bridge.commit_move(
            self.workspace, "old.md", "new.md", None, []
        )

        self.assertEqual(result["history_failures"], [])
        self.assertEqual(self.bridge._history.list_snapshots(self.root, "old.md"), [])
        moved = self.bridge._history.list_snapshots(self.root, "new.md")
        self.assertEqual([item["data"] for item in moved], [b"version one"])
        restarted_store = LocalHistoryStore(self.app_data / "history")
        self.assertEqual(
            [item["data"] for item in restarted_store.list_snapshots(self.root, "new.md")],
            [b"version one"],
        )

    @unittest.skipUnless(os.name == "nt", "Windows rename semantics")
    def test_folder_move_rekeys_text_histories_and_keeps_nontext_history_out(self) -> None:
        source = self.root / "docs"
        source.mkdir()
        (self.root / "archive").mkdir()
        note = source / "note.md"
        helper = source / "helper.py"
        image = source / "image.png"
        note.write_bytes(b"note before")
        helper.write_bytes(b"code before")
        image.write_bytes(b"image bytes")
        for relative, path, content in (
            ("docs/note.md", note, b"note before"),
            ("docs/helper.py", helper, b"code before"),
        ):
            self.bridge._history.record_current_file(
                self.root, relative, path, hashlib.sha256(content).hexdigest()
            )
        result = self.bridge.commit_move(self.workspace, "docs", "archive/docs", None, [])
        self.assertEqual(result["history_failures"], [])
        for name, expected in (("note.md", b"note before"), ("helper.py", b"code before")):
            self.assertEqual(
                [
                    item["data"]
                    for item in self.bridge._history.list_snapshots(
                        self.root, f"archive/docs/{name}"
                    )
                ],
                [expected],
            )
        self.assertEqual(self.bridge._history.list_snapshots(self.root, "docs/image.png"), [])

    @unittest.skipUnless(os.name == "nt", "Windows path semantics")
    def test_folder_history_enumeration_does_not_follow_junction_or_symlink(self) -> None:
        source = self.root / "docs"
        source.mkdir()
        (source / "note.md").write_bytes(b"note")
        junction = source / "junction-like"
        junction.mkdir()
        (junction / "ignored.md").write_bytes(b"ignored")
        external_dir = self.base / "external"
        external_dir.mkdir()
        (external_dir / "outside.md").write_bytes(b"outside workspace")
        link = source / "linked-dir"
        try:
            os.symlink(external_dir, link, target_is_directory=True)
        except OSError:
            link = Path()

        original_is_junction = getattr(Path, "is_junction", None)
        if original_is_junction is not None:
            with patch.object(
                Path,
                "is_junction",
                lambda candidate: candidate == junction or original_is_junction(candidate),
            ):
                paths = editable_regular_files_under_move(
                    self.root, source, "archive/docs", True
                )
        else:
            paths = editable_regular_files_under_move(
                self.root, source, "archive/docs", True
            )
        self.assertEqual(paths, [("docs/note.md", "archive/docs/note.md")])

        if link != Path() and (link.is_symlink() or getattr(link, "is_junction", lambda: False)()):
            link.unlink()

    @unittest.skipUnless(os.name == "nt", "Windows rename semantics")
    def test_stale_destination_history_stops_move_before_workspace_change(self) -> None:
        source = self.root / "old.md"
        destination = self.root / "new.md"
        source.write_bytes(b"new source")
        destination.write_bytes(b"previous destination")
        self.bridge._history.record_current_file(
            self.root,
            "new.md",
            destination,
            hashlib.sha256(b"previous destination").hexdigest(),
        )
        destination.unlink()

        with self.assertRaisesRegex(FileExistsError, "Stale Local History"):
            self.bridge.commit_move(self.workspace, "old.md", "new.md", None, [])

        self.assertEqual(source.read_bytes(), b"new source")
        self.assertFalse(destination.exists())
        self.assertEqual(
            [
                item["data"]
                for item in self.bridge._history.list_snapshots(self.root, "new.md")
            ],
            [b"previous destination"],
        )

    @unittest.skipUnless(os.name == "nt", "Windows rename semantics")
    def test_preflight_collision_preserves_both_history_buckets_and_workspace_files(self) -> None:
        source = self.root / "old.md"
        destination = self.root / "new.md"
        source.write_bytes(b"source history")
        destination.write_bytes(b"destination history")
        for relative, path, content in (
            ("old.md", source, b"source history"),
            ("new.md", destination, b"destination history"),
        ):
            self.bridge._history.record_current_file(
                self.root, relative, path, hashlib.sha256(content).hexdigest()
            )
        destination.unlink()

        with self.assertRaisesRegex(FileExistsError, "already exists for new.md"):
            self.bridge.commit_move(self.workspace, "old.md", "new.md", None, [])

        self.assertEqual(source.read_bytes(), b"source history")
        self.assertFalse(destination.exists())
        self.assertEqual(
            [item["data"] for item in self.bridge._history.list_snapshots(self.root, "old.md")],
            [b"source history"],
        )
        self.assertEqual(
            [item["data"] for item in self.bridge._history.list_snapshots(self.root, "new.md")],
            [b"destination history"],
        )

    @unittest.skipUnless(os.name == "nt", "Windows rename semantics")
    def test_history_failure_after_workspace_move_is_reported_and_old_bucket_survives_restart(self) -> None:
        source = self.root / "old.md"
        source.write_bytes(b"before")
        self.bridge._history.record_current_file(
            self.root, "old.md", source, hashlib.sha256(b"before").hexdigest()
        )
        with patch.object(
            self.bridge._history,
            "_rename_directory_without_replacement",
            side_effect=PermissionError("history storage is read-only"),
        ):
            result = self.bridge.commit_move(self.workspace, "old.md", "new.md", None, [])

        self.assertEqual((self.root / "new.md").read_bytes(), b"before")
        self.assertFalse(source.exists())
        self.assertEqual(
            result["history_failures"],
            [
                {
                    "source_path": "old.md",
                    "destination_path": "new.md",
                    "error": "history storage is read-only",
                }
            ],
        )
        restarted_store = LocalHistoryStore(self.app_data / "history")
        self.assertEqual(
            [item["data"] for item in restarted_store.list_snapshots(self.root, "old.md")],
            [b"before"],
        )
        self.assertEqual(restarted_store.list_snapshots(self.root, "new.md"), [])

    @unittest.skipUnless(os.name == "nt", "Windows rename semantics")
    def test_folder_history_failure_reports_partial_bucket_move(self) -> None:
        source = self.root / "docs"
        source.mkdir()
        (self.root / "archive").mkdir()
        histories = {
            "a.md": b"alpha",
            "b.md": b"beta",
        }
        for name, content in histories.items():
            path = source / name
            path.write_bytes(content)
            self.bridge._history.record_current_file(
                self.root,
                f"docs/{name}",
                path,
                hashlib.sha256(content).hexdigest(),
            )
        failed_destination = self.bridge._history._entry_directory(
            self.root, "archive/docs/b.md"
        )
        actual_rename = self.bridge._history._rename_directory_without_replacement

        def fail_one(source_bucket: Path, destination_bucket: Path) -> None:
            if destination_bucket == failed_destination:
                raise PermissionError("one bucket is locked")
            actual_rename(source_bucket, destination_bucket)

        with patch.object(
            self.bridge._history,
            "_rename_directory_without_replacement",
            side_effect=fail_one,
        ):
            result = self.bridge.commit_move(
                self.workspace, "docs", "archive/docs", None, []
            )

        self.assertEqual(
            result["history_failures"],
            [
                {
                    "source_path": "docs/b.md",
                    "destination_path": "archive/docs/b.md",
                    "error": "one bucket is locked",
                }
            ],
        )
        self.assertEqual(
            [
                item["data"]
                for item in self.bridge._history.list_snapshots(
                    self.root, "archive/docs/a.md"
                )
            ],
            [b"alpha"],
        )
        self.assertEqual(
            [item["data"] for item in self.bridge._history.list_snapshots(self.root, "docs/b.md")],
            [b"beta"],
        )
        self.assertEqual(
            self.bridge._history.list_snapshots(self.root, "archive/docs/b.md"), []
        )

    @unittest.skipUnless(os.name == "nt", "Windows rename semantics")
    def test_interrupted_move_leaves_source_history_bucket_for_restart_recovery(self) -> None:
        source = self.root / "old.md"
        source.write_bytes(b"before")
        self.bridge._history.record_current_file(
            self.root, "old.md", source, hashlib.sha256(b"before").hexdigest()
        )

        with patch.object(self.bridge._history, "apply_path_moves", side_effect=SystemExit(42)):
            with self.assertRaises(SystemExit):
                self.bridge.commit_move(self.workspace, "old.md", "new.md", None, [])

        restarted_store = LocalHistoryStore(self.app_data / "history")
        self.assertEqual((self.root / "new.md").read_bytes(), b"before")
        self.assertEqual(
            [item["data"] for item in restarted_store.list_snapshots(self.root, "old.md")],
            [b"before"],
        )
        self.assertEqual(restarted_store.list_snapshots(self.root, "new.md"), [])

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

    @unittest.skipUnless(os.name == "nt", "Windows transient file-handle semantics")
    def test_save_retries_transient_windows_replace_access_denied(self) -> None:
        path = self.root / "note.md"
        path.write_bytes(b"before")
        initial = self.bridge.read_note(self.workspace, "note.md")
        actual_replace = os.replace
        target_attempts = 0
        synthetic_error_raised = False

        def normalized(value: object) -> str:
            return os.path.normcase(
                os.path.normpath(str(Path(value).resolve(strict=False)))
            )

        def deny_once(source: object, destination: object) -> None:
            nonlocal synthetic_error_raised, target_attempts
            if normalized(destination) == normalized(path):
                target_attempts += 1
                if target_attempts == 1:
                    synthetic_error_raised = True
                    raise PermissionError(
                        errno.EACCES, "simulated reader lock", str(destination), 5
                    )
            actual_replace(source, destination)

        with patch("backend.modules.notes.os.replace", side_effect=deny_once):
            saved = self.bridge.save_note(
                self.workspace, "note.md", "after", initial["version"]
            )

        self.assertTrue(
            synthetic_error_raised,
            "The first replacement attempt must hit the synthetic Windows "
            "sharing error.",
        )
        self.assertGreaterEqual(
            target_attempts,
            2,
            "The save must retry after the synthetic sharing error.",
        )
        self.assertLessEqual(
            target_attempts, 6, "The save must stay within its six-attempt retry bound."
        )
        self.assertEqual(path.read_bytes(), b"after")
        self.assertEqual(saved["version"], hashlib.sha256(b"after").hexdigest())

    @unittest.skipUnless(os.name == "nt", "Windows transient file-handle semantics")
    def test_save_stops_after_six_transient_windows_replace_errors(self) -> None:
        path = self.root / "note.md"
        path.write_bytes(b"before")
        initial = self.bridge.read_note(self.workspace, "note.md")
        actual_replace = os.replace
        replace_attempts = 0

        def normalized(value: object) -> str:
            return os.path.normcase(
                os.path.normpath(str(Path(value).resolve(strict=False)))
            )

        def always_deny(source: object, destination: object) -> None:
            nonlocal replace_attempts
            if normalized(destination) == normalized(path):
                replace_attempts += 1
                raise PermissionError(
                    errno.EACCES,
                    "simulated persistent reader lock",
                    str(destination),
                    5,
                )
            actual_replace(source, destination)

        with patch("backend.modules.notes.os.replace", side_effect=always_deny):
            with self.assertRaisesRegex(
                PermissionError, "simulated persistent reader lock"
            ):
                self.bridge.save_note(
                    self.workspace, "note.md", "after", initial["version"]
                )

        self.assertEqual(replace_attempts, 6)
        self.assertEqual(path.read_bytes(), b"before")
        self.assertEqual(list(path.parent.glob(".pynepad-*")), [])

    def test_snapshot_path_stays_under_legacy_windows_max_path(self) -> None:
        source = self.root / "note.md"
        source.write_bytes(b"before")
        version = hashlib.sha256(b"before").hexdigest()
        store = self.bridge._history
        store.record_current_file(
            self.root, "note.md", source, version, reason="link-rewrite"
        )
        entries = store.list_entries(self.root, "note.md")
        self.assertEqual(len(entries), 1)
        self.assertEqual(entries[0]["reason"], "link-rewrite")
        self.assertEqual(entries[0]["version"], version)
        bucket = store._entry_directory(self.root, "note.md")
        # Worst-case Windows path with a 30-char username under C:\Users\<user>\pynepad\history
        projected = (
            len("C:\\Users\\")
            + 30
            + len("\\pynepad\\history\\")
            + len(bucket.parent.name)
            + 1
            + len(bucket.name)
            + 1
            + len(entries[0]["id"])
        )
        self.assertLess(projected, 259)

    @unittest.skipUnless(os.name == "nt", "Windows transient file-handle semantics")
    def test_save_retries_transient_permission_error_during_version_recheck(self) -> None:
        path = self.root / "note.md"
        path.write_bytes(b"before")
        initial = self.bridge.read_note(self.workspace, "note.md")
        actual_replace = os.replace
        actual_check = None
        from backend.modules import notes as notes_mod
        actual_check = notes_mod._file_version_and_mode
        replace_calls = 0
        check_calls = 0

        def flaky_replace(source: object, destination: object) -> None:
            nonlocal replace_calls
            if os.path.normcase(os.path.normpath(str(Path(destination).resolve(strict=False)))) == os.path.normcase(os.path.normpath(str(path.resolve(strict=False)))):
                replace_calls += 1
                if replace_calls == 1:
                    raise PermissionError(errno.EACCES, "transient lock", str(destination), 32)
            actual_replace(source, destination)

        def flaky_check(target: Path, label: str) -> tuple[str, int]:
            nonlocal check_calls
            check_calls += 1
            if check_calls == 2:
                raise PermissionError(errno.EACCES, "transient check lock", str(target), 32)
            return actual_check(target, label)

        with (
            patch("backend.modules.notes.os.replace", side_effect=flaky_replace),
            patch("backend.modules.notes._file_version_and_mode", side_effect=flaky_check),
        ):
            saved = self.bridge.save_note(self.workspace, "note.md", "after", initial["version"])

        self.assertEqual(saved["content"], "after")
        self.assertEqual(path.read_bytes(), b"after")
        self.assertGreaterEqual(replace_calls, 2)
        self.assertGreaterEqual(check_calls, 2)

    @unittest.skipUnless(os.name == "nt", "Windows transient file-handle semantics")
    def test_save_does_not_overwrite_external_change_after_retryable_replace_error(
        self,
    ) -> None:
        path = self.root / "note.md"
        path.write_bytes(b"before")
        initial = self.bridge.read_note(self.workspace, "note.md")
        actual_replace = os.replace
        blocked = False

        def normalized(value: object) -> str:
            return os.path.normcase(
                os.path.normpath(str(Path(value).resolve(strict=False)))
            )

        def change_then_deny(source: object, destination: object) -> None:
            nonlocal blocked
            if normalized(destination) == normalized(path) and not blocked:
                blocked = True
                path.write_bytes(b"external change")
                raise PermissionError(
                    errno.EACCES, "simulated reader lock", str(destination), 5
                )
            actual_replace(source, destination)

        with patch("backend.modules.notes.os.replace", side_effect=change_then_deny):
            with self.assertRaisesRegex(NoteConflictError, "changed on disk"):
                self.bridge.save_note(
                    self.workspace, "note.md", "local save", initial["version"]
                )

        self.assertTrue(blocked)
        self.assertEqual(path.read_bytes(), b"external change")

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

    def test_restore_as_copy_preserves_opaque_bytes_and_leaves_source_unchanged(self) -> None:
        source_path = self.root / "source.txt"
        historical = UTF8_BOM + b"first\r\n\x00opaque bytes\r\n"
        current = b"current file bytes\n"
        source_path.write_bytes(historical)
        self.bridge._history.record_current_file(
            self.root,
            "source.txt",
            source_path,
            hashlib.sha256(historical).hexdigest(),
        )
        entry = self.bridge._history.list_entries(self.root, "source.txt")[0]
        source_path.write_bytes(current)

        result = self.bridge.copy_local_history_snapshot(
            self.workspace,
            "source.txt",
            entry["id"],
            "source-restored.txt",
        )

        copy_path = self.root / "source-restored.txt"
        self.assertEqual(result["path"], "source-restored.txt")
        self.assertEqual(result["size_bytes"], len(historical))
        self.assertEqual(result["version"], hashlib.sha256(historical).hexdigest())
        self.assertEqual(copy_path.read_bytes(), historical)
        self.assertEqual(source_path.read_bytes(), current)
        self.assertEqual(
            [item["data"] for item in self.bridge._history.list_snapshots(self.root, "source.txt")],
            [historical],
        )

    def test_restore_as_copy_rejects_collisions_and_traversal_without_overwrite(self) -> None:
        source_path = self.root / "source.txt"
        historical = b"saved bytes\r\n"
        source_path.write_bytes(historical)
        self.bridge._history.record_current_file(
            self.root,
            "source.txt",
            source_path,
            hashlib.sha256(historical).hexdigest(),
        )
        entry = self.bridge._history.list_entries(self.root, "source.txt")[0]
        collision = self.root / "copy.txt"
        collision.write_bytes(b"keep this existing file")

        with self.assertRaises(FileExistsError):
            self.bridge.copy_local_history_snapshot(
                self.workspace, "source.txt", entry["id"], "copy.txt"
            )
        self.assertEqual(collision.read_bytes(), b"keep this existing file")

        for target in ("../outside.txt", "folder/../../outside.txt", r"folder\outside.txt"):
            with self.subTest(target=target):
                with self.assertRaises(ValueError):
                    self.bridge.copy_local_history_snapshot(
                        self.workspace, "source.txt", entry["id"], target
                    )
        with self.assertRaisesRegex(ValueError, r"keep the \.txt extension"):
            self.bridge.copy_local_history_snapshot(
                self.workspace, "source.txt", entry["id"], "copy.md"
            )
        self.assertFalse((self.base / "outside.txt").exists())

    def test_restore_as_copy_publish_race_does_not_overwrite_collision(self) -> None:
        source_path = self.root / "source.txt"
        historical = b"saved bytes"
        source_path.write_bytes(historical)
        self.bridge._history.record_current_file(
            self.root,
            "source.txt",
            source_path,
            hashlib.sha256(historical).hexdigest(),
        )
        entry = self.bridge._history.list_entries(self.root, "source.txt")[0]
        target = self.root / "raced.txt"

        def create_collision_before_link(_source: str, _destination: Path) -> None:
            target.write_bytes(b"created concurrently")
            if os.name == "nt":
                raise PermissionError(errno.EACCES, "hard links unavailable")
            raise FileExistsError(errno.EEXIST, "destination already exists")

        with patch("backend.modules.notes.os.link", side_effect=create_collision_before_link):
            with self.assertRaises(FileExistsError):
                self.bridge.copy_local_history_snapshot(
                    self.workspace, "source.txt", entry["id"], "raced.txt"
                )

        self.assertEqual(target.read_bytes(), b"created concurrently")
        self.assertEqual(
            list(self.root.glob(".pynepad-history-copy-*.tmp")),
            [],
            "A failed atomic publish must remove its temporary file.",
        )

    def test_restore_as_copy_cleans_temporary_file_when_hard_links_are_unavailable(self) -> None:
        source_path = self.root / "source.txt"
        historical = b"saved bytes"
        source_path.write_bytes(historical)
        self.bridge._history.record_current_file(
            self.root,
            "source.txt",
            source_path,
            hashlib.sha256(historical).hexdigest(),
        )
        entry = self.bridge._history.list_entries(self.root, "source.txt")[0]

        with patch(
            "backend.modules.notes.os.link",
            side_effect=OSError(errno.EOPNOTSUPP, "hard links unavailable"),
        ):
            if os.name == "nt":
                result = self.bridge.copy_local_history_snapshot(
                    self.workspace, "source.txt", entry["id"], "copy.txt"
                )
                self.assertEqual(result["path"], "copy.txt")
                self.assertEqual((self.root / "copy.txt").read_bytes(), historical)
            else:
                with self.assertRaisesRegex(OSError, "cannot safely create a no-overwrite copy"):
                    self.bridge.copy_local_history_snapshot(
                        self.workspace, "source.txt", entry["id"], "copy.txt"
                    )
                self.assertFalse((self.root / "copy.txt").exists())
        self.assertEqual(
            list(self.root.glob(".pynepad-history-copy-*.tmp")),
            [],
        )

    def test_failed_save_keeps_existing_history_until_successful_commit(self) -> None:
        path = self.root / "source.py"
        path.write_bytes(b"old version")
        self.bridge._history.keep = 1
        old = self.bridge.read_text_file(self.workspace, "source.py")
        current = self.bridge.save_text_file(
            self.workspace, "source.py", "current version", old["version"]
        )
        actual_replace = os.replace

        def fail_workspace_replace(source: object, destination: object) -> None:
            if os.path.normcase(str(Path(destination).resolve())) == os.path.normcase(str(path.resolve())):
                raise PermissionError("save destination is locked")
            actual_replace(source, destination)

        with patch("backend.modules.notes.os.replace", side_effect=fail_workspace_replace):
            with self.assertRaisesRegex(PermissionError, "destination is locked"):
                self.bridge.save_text_file(
                    self.workspace, "source.py", "new version", current["version"]
                )

        self.assertEqual(path.read_bytes(), b"current version")
        retained = self.bridge._history.list_snapshots(self.root, "source.py")
        self.assertEqual([entry["data"] for entry in retained], [b"old version", b"current version"])

        self.bridge.save_text_file(
            self.workspace, "source.py", "new version", current["version"]
        )
        retained = self.bridge._history.list_snapshots(self.root, "source.py")
        self.assertEqual([entry["data"] for entry in retained], [b"current version"])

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
        normalized_path = os.path.normcase(
            os.path.normpath(str(path.resolve(strict=False)))
        )

        def fail_workspace_replace(source: object, destination: object) -> None:
            destination_path = os.path.normcase(
                os.path.normpath(str(Path(destination).resolve(strict=False)))
            )
            if destination_path == normalized_path:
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

    @unittest.skipUnless(os.name == "nt", "Windows transient file-handle semantics")
    def test_save_retries_transient_windows_sharing_violation_32(self) -> None:
        path = self.root / "note.md"
        path.write_bytes(b"before")
        initial = self.bridge.read_note(self.workspace, "note.md")
        actual_replace = os.replace
        attempts = 0

        def deny_once_32(source: object, destination: object) -> None:
            nonlocal attempts
            if os.path.normcase(str(Path(destination).resolve(strict=False))) == os.path.normcase(
                str(path.resolve(strict=False))
            ):
                attempts += 1
                if attempts == 1:
                    raise PermissionError(
                        errno.EACCES, "simulated sharing violation", str(destination), 32
                    )
            actual_replace(source, destination)

        with patch("backend.modules.notes.os.replace", side_effect=deny_once_32):
            saved = self.bridge.save_note(
                self.workspace, "note.md", "after", initial["version"]
            )

        self.assertGreaterEqual(attempts, 2)
        self.assertLessEqual(attempts, 6)
        self.assertEqual(path.read_bytes(), b"after")
        self.assertEqual(saved["version"], hashlib.sha256(b"after").hexdigest())

    @unittest.skipUnless(os.name == "nt", "Windows transient file-handle semantics")
    def test_move_entry_retries_transient_windows_sharing_violation_32(self) -> None:
        source = self.root / "old.md"
        destination = self.root / "new.md"
        source.write_bytes(b"content")
        tree = self.bridge._require_tree(self.workspace)
        actual_rename = Path.rename
        attempts = 0

        def deny_once_32(self_path: Path, target: Path):
            nonlocal attempts
            if self_path == source.resolve():
                attempts += 1
                if attempts == 1:
                    raise PermissionError(
                        errno.EACCES, "simulated sharing violation", str(self_path), 32
                    )
            return actual_rename(self_path, target)

        with patch.object(Path, "rename", deny_once_32):
            result = tree.move_entry("old.md", "new.md")

        self.assertEqual(result, "new.md")
        self.assertGreaterEqual(attempts, 2)
        self.assertLessEqual(attempts, 6)
        self.assertFalse(source.exists())
        self.assertEqual(destination.read_bytes(), b"content")

    @unittest.skipUnless(os.name == "nt", "Windows transient file-handle semantics")
    def test_move_entry_retry_stops_if_destination_appears(self) -> None:
        source = self.root / "old.md"
        destination = self.root / "new.md"
        source.write_bytes(b"source")
        tree = self.bridge._require_tree(self.workspace)
        created = False

        def deny_and_create(self_path: Path, _target: Path):
            nonlocal created
            if self_path == source.resolve() and not created:
                created = True
                destination.write_bytes(b"existing")
                raise PermissionError(
                    errno.EACCES, "simulated sharing violation", str(self_path), 32
                )
            raise AssertionError("Rename must not run after destination appears")

        with patch.object(Path, "rename", deny_and_create):
            with self.assertRaisesRegex(FileExistsError, "destination already exists"):
                tree.move_entry("old.md", "new.md")

        self.assertEqual(source.read_bytes(), b"source")
        self.assertEqual(destination.read_bytes(), b"existing")

    def test_list_previous_drafts_rejects_linked_recovery_directory(self) -> None:
        original_is_junction = Path.is_junction
        recovery_dir = self.bridge._recovery_directory

        def fake_is_junction(candidate: Path) -> bool:
            return candidate == recovery_dir or original_is_junction(candidate)

        with patch.object(Path, "is_junction", fake_is_junction):
            with self.assertRaisesRegex(OSError, "cannot follow a link or junction"):
                self.bridge.list_previous_drafts(str(self.root))

    def test_get_local_history_usage_does_not_hold_bridge_lock(self) -> None:
        acquired_inside = False

        def fake_usage(_root: Path):
            nonlocal acquired_inside
            acquired_inside = self.bridge._lock.acquire(blocking=False)
            if acquired_inside:
                self.bridge._lock.release()
            return {"snapshot_count": 0, "size_bytes": 0}

        with patch.object(self.bridge._history, "workspace_usage", side_effect=fake_usage):
            self.assertEqual(
                self.bridge.get_local_history_usage(self.workspace),
                {"snapshot_count": 0, "size_bytes": 0},
            )
        self.assertTrue(acquired_inside)

    def test_open_workspace_warns_when_app_data_is_inside_workspace(self) -> None:
        with tempfile.TemporaryDirectory(prefix="pynepad-nested-data-") as tmp_dir:
            nested_workspace = Path(tmp_dir)
            inside_recovery = nested_workspace / "pynepad-data"
            inside_index = nested_workspace / "pynepad-index"
            bridge = Bridge(
                index_directory=inside_index,
                recovery_directory=inside_recovery,
            )
            try:
                snapshot = bridge.open_workspace(str(nested_workspace))
                warnings = snapshot.get("warnings")
                self.assertIsInstance(warnings, list)
                assert warnings is not None
                self.assertTrue(any("Local history" in item for item in warnings))
                self.assertNotIn(str(inside_recovery), " ".join(warnings))
            finally:
                bridge._close()

    def test_v2_filename_header_and_same_second_ordering(self) -> None:
        import re

        note = self.root / "note.md"
        base_ns = 1_767_096_000_000_000_000  # fixed UTC second
        contents = [b"first\r\n", UTF8_BOM + b"second\r\n", b"third\x00bytes\n"]
        with patch("backend.app.local_history.time.time_ns", return_value=base_ns):
            for idx, payload in enumerate(contents):
                note.write_bytes(payload)
                self.bridge._history.record_current_file(
                    self.root,
                    "note.md",
                    note,
                    hashlib.sha256(payload).hexdigest(),
                    reason=("save", "replace", "link-rewrite")[idx],  # type: ignore[arg-type]
                )
        entries = self.bridge._history.list_entries(self.root, "note.md")
        self.assertEqual(len(entries), 3)
        for entry, expected_reason, offset in zip(
            entries, ("save", "replace", "link-rewrite"), (0, 1, 2)
        ):
            self.assertEqual(len(entry["id"]), 30)
            self.assertRegex(entry["id"], r"^\d{8}-\d{6}-[srlt]-[0-9a-f]{8}\.snp$")
            self.assertEqual(entry["reason"], expected_reason)
            self.assertEqual(entry["created_ns"], base_ns + offset)
        self.assertEqual(
            [item["data"] for item in self.bridge._history.list_snapshots(self.root, "note.md")],
            contents,
        )
        # Verify raw on-disk header fields.
        bucket = self.bridge._history._entry_directory(self.root, "note.md")
        raw = (bucket / entries[0]["id"]).read_bytes()
        self.assertTrue(raw.startswith(b"PYNH1\n"))
        self.assertIn(f"created_ns:{base_ns}\n".encode("ascii"), raw)
        self.assertIn(
            f"sha256:{hashlib.sha256(contents[0]).hexdigest()}\n\n".encode("ascii"),
            raw,
        )
        self.assertTrue(raw.endswith(contents[0]))
        # Check long Windows profile path stays well under MAX_PATH (260).
        projected = (
            len("C:\\Users\\")
            + 100
            + len("\\pynepad\\history\\")
            + len(bucket.parent.name)
            + 1
            + len(bucket.name)
            + 1
            + len(entries[0]["id"])
        )
        self.assertLess(projected, 260)

    def test_v2_collision_retries_and_exhaustion(self) -> None:
        note = self.root / "collide.md"
        note.write_bytes(b"payload")
        version = hashlib.sha256(b"payload").hexdigest()
        store = self.bridge._history
        bucket = store._entry_directory(self.root, "collide.md")
        bucket.mkdir(parents=True, exist_ok=True)
        attempts = 0
        from backend.app import local_history as lh_mod

        real_publish = lh_mod._publish_file_without_replacement

        def collide_four_times(src: object, dst: object) -> None:
            nonlocal attempts
            attempts += 1
            if attempts <= 4:
                raise FileExistsError(errno.EEXIST, "forced collision", str(dst))
            real_publish(src, dst)

        with patch("backend.app.local_history._publish_file_without_replacement", side_effect=collide_four_times):
            store.record_current_file(self.root, "collide.md", note, version)
        self.assertEqual(attempts, 5)
        self.assertEqual(len(store.list_entries(self.root, "collide.md")), 1)

        note.write_bytes(b"payload-2")
        version2 = hashlib.sha256(b"payload-2").hexdigest()
        exhaust_attempts = 0

        def always_collide(_src: object, dst: object) -> None:
            nonlocal exhaust_attempts
            exhaust_attempts += 1
            raise FileExistsError(errno.EEXIST, "forced collision", str(dst))

        with patch("backend.app.local_history._publish_file_without_replacement", side_effect=always_collide):
            with self.assertRaises(LocalHistoryStorageError) as ctx:
                store.record_current_file(self.root, "collide.md", note, version2)
        self.assertEqual(exhaust_attempts, 5)
        self.assertEqual(ctx.exception.category, "collision_exhausted")
        self.assertEqual(ctx.exception.operation, "publish_snapshot")
        self.assertEqual(list(bucket.glob(".pending-*.tmp")), [])

    def test_mixed_legacy_and_v2_ordering_dedup_move_retention_and_restore(self) -> None:
        note = self.root / "mixed.md"
        store = LocalHistoryStore(self.app_data / "history", keep=3)
        bucket = store._entry_directory(self.root, "mixed.md")
        bucket.mkdir(parents=True, exist_ok=True)
        v1_data = b"legacy-dot-snapshot"
        v1_hash = hashlib.sha256(v1_data).hexdigest()
        v1_ns = 1_700_000_000_000_000_000
        (bucket / f"{v1_ns:020d}-save-{v1_hash}-1111aaaa.snapshot").write_bytes(v1_data)

        v2_legacy_data = b"legacy-dot-snp"
        v2_legacy_hash = hashlib.sha256(v2_legacy_data).hexdigest()
        v2_legacy_ns = v1_ns + 1_000_000_000
        (bucket / f"{v2_legacy_ns:020d}-r-{v2_legacy_hash}-2222bbbb.snp").write_bytes(
            v2_legacy_data
        )

        # Dedup against latest legacy .snp must skip duplicate write.
        note.write_bytes(v2_legacy_data)
        store.record_current_file(self.root, "mixed.md", note, v2_legacy_hash)
        self.assertEqual(len(store.list_entries(self.root, "mixed.md")), 2)

        # Add a new v2 snapshot after legacy entries.
        v3_data = UTF8_BOM + b"new-v2-entry\r\n"
        v3_hash = hashlib.sha256(v3_data).hexdigest()
        note.write_bytes(v3_data)
        with patch("backend.app.local_history.time.time_ns", return_value=v2_legacy_ns + 2_000_000_000):
            store.record_current_file(self.root, "mixed.md", note, v3_hash)

        entries = store.list_entries(self.root, "mixed.md")
        self.assertEqual(len(entries), 3)
        self.assertEqual(
            [item["data"] for item in store.list_snapshots(self.root, "mixed.md")],
            [v1_data, v2_legacy_data, v3_data],
        )
        # Adding a fourth prunes the oldest legacy .snapshot.
        v4_data = b"fourth-entry"
        v4_hash = hashlib.sha256(v4_data).hexdigest()
        note.write_bytes(v4_data)
        with patch("backend.app.local_history.time.time_ns", return_value=v2_legacy_ns + 3_000_000_000):
            store.record_current_file(self.root, "mixed.md", note, v4_hash)
        entries_after = store.list_entries(self.root, "mixed.md")
        self.assertEqual(len(entries_after), 3)
        self.assertEqual(
            [item["data"] for item in store.list_snapshots(self.root, "mixed.md")],
            [v2_legacy_data, v3_data, v4_data],
        )
        # Verify move rekeys mixed bucket cleanly.
        if os.name == "nt":
            self.bridge.commit_move(self.workspace, "mixed.md", "moved-mixed.md", None, [])
            self.assertEqual(
                [item["data"] for item in store.list_snapshots(self.root, "moved-mixed.md")],
                [v2_legacy_data, v3_data, v4_data],
            )
            # Verify exact-byte restore from legacy entry in moved mixed bucket.
            moved_entries = store.list_entries(self.root, "moved-mixed.md")
            restored = self.bridge.restore_local_history_snapshot(
                self.workspace,
                "moved-mixed.md",
                moved_entries[0]["id"],
                v4_hash,
            )
            self.assertEqual((self.root / "moved-mixed.md").read_bytes(), v2_legacy_data)
            self.assertEqual(restored["version"], v2_legacy_hash)

    def test_damaged_v2_header_and_payload_errors_and_dedup_recovery(self) -> None:
        note = self.root / "damaged.md"
        note.write_bytes(b"healthy")
        healthy_hash = hashlib.sha256(b"healthy").hexdigest()
        store = self.bridge._history
        bucket = store._entry_directory(self.root, "damaged.md")
        bucket.mkdir(parents=True, exist_ok=True)
        bad_header_name = "20261230-120000-s-aaaaaaaa.snp"
        (bucket / bad_header_name).write_bytes(b"PYNH9\nbad header\n\nhealthy")
        with self.assertRaises(LocalHistoryStorageError) as ctx:
            store.read_snapshot(self.root, "damaged.md", bad_header_name)
        self.assertEqual(ctx.exception.category, "damaged_snapshot")
        self.assertEqual(ctx.exception.error_code, "INVALID_HEADER")

        bad_payload_name = "20261230-120001-s-bbbbbbbb.snp"
        (bucket / bad_payload_name).write_bytes(
            f"PYNH1\ncreated_ns:1767096001000000000\nsha256:{healthy_hash}\n\ntampered".encode("ascii")
        )
        with self.assertRaises(LocalHistoryStorageError) as ctx2:
            store.read_snapshot(self.root, "damaged.md", bad_payload_name)
        self.assertEqual(ctx2.exception.category, "damaged_snapshot")
        self.assertEqual(ctx2.exception.error_code, "CHECKSUM_MISMATCH")

        # Damaged latest snapshot must NOT suppress a fresh valid snapshot of the same bytes.
        store.record_current_file(self.root, "damaged.md", note, healthy_hash)
        entries = store.list_entries(self.root, "damaged.md")
        self.assertEqual(len(entries), 3)
        self.assertEqual(store.read_snapshot(self.root, "damaged.md", entries[-1]["id"])["data"], b"healthy")

    def test_error_classification_and_bridge_marker(self) -> None:
        note = self.root / "note.md"
        note.write_bytes(b"before")
        initial = self.bridge.read_note(self.workspace, "note.md")
        cases = [
            (OSError(errno.ENAMETOOLONG, "too long", None, 206), "path_too_long"),
            (OSError(errno.ENOSPC, "no space", None, 112), "disk_full"),
            (PermissionError(errno.EACCES, "denied", None, 5), "permission_denied"),
            (PermissionError(errno.EACCES, "locked", None, 32), "file_locked"),
            (OSError(errno.EIO, "io failure"), "unknown"),
        ]
        for exc, expected_category in cases:
            with self.subTest(category=expected_category):
                with patch("backend.app.local_history.Path.mkdir", side_effect=exc):
                    with self.assertRaises(LocalHistoryStorageError) as ctx:
                        self.bridge.save_note(
                            self.workspace, "note.md", "after", initial["version"]
                        )
                self.assertEqual(ctx.exception.category, expected_category)
                self.assertIn("[pynepad-history-error:", str(ctx.exception))
                self.assertIn(f'"category":"{expected_category}"', str(ctx.exception))
                self.assertEqual(note.read_bytes(), b"before")

    def test_skip_history_bypasses_once_and_preserves_conflict_checks(self) -> None:
        note = self.root / "note.md"
        note.write_bytes(b"v1")
        s1 = self.bridge.read_note(self.workspace, "note.md")
        with patch.object(self.bridge._history, "record_current_file", side_effect=AssertionError("should be skipped")):
            s2 = self.bridge.save_note(
                self.workspace, "note.md", "v2", s1["version"], skip_history=True
            )
        self.assertEqual(note.read_bytes(), b"v2")
        self.assertEqual(self.bridge._history.list_entries(self.root, "note.md"), [])

        # Next normal save captures history again.
        s3 = self.bridge.save_note(self.workspace, "note.md", "v3", s2["version"])
        self.assertEqual(
            [item["data"] for item in self.bridge._history.list_snapshots(self.root, "note.md")],
            [b"v2"],
        )

        # Conflict check still runs when skip_history=True.
        note.write_bytes(b"external")
        with self.assertRaises(NoteConflictError):
            self.bridge.save_note(
                self.workspace, "note.md", "v4", s3["version"], skip_history=True
            )
        self.assertEqual(note.read_bytes(), b"external")


if __name__ == "__main__":
    unittest.main()
