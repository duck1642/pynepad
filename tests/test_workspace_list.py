"""Tests for registration of workspace paths without changing workspace files."""

import hashlib
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from backend.app.bridge import Bridge
from backend.app.recovery import WorkspaceSession
from backend.app.settings import load_settings


class WorkspaceListTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.settings = self.root / "settings.json"
        self.workspace = self.root / "workspace"
        self.workspace.mkdir()
        (self.workspace / "keep.txt").write_text("keep", encoding="utf-8")
        self.patcher = patch("backend.app.bridge.SETTINGS_PATH", self.settings)
        self.patcher.start()
        self.bridge = Bridge()

    def tearDown(self) -> None:
        self.bridge._close()
        self.patcher.stop()
        self.temp.cleanup()

    def test_add_remove_and_duplicate(self) -> None:
        root = str(self.workspace.resolve())
        self.assertEqual(self.bridge.add_workspace(root), [root])
        with self.assertRaises(ValueError):
            self.bridge.add_workspace(root)
        self.assertEqual(self.bridge.remove_workspace(root), [])
        self.assertTrue((self.workspace / "keep.txt").is_file())

    def test_relocate_and_reject_duplicates(self) -> None:
        other = self.root / "other"
        other.mkdir()
        old = str(self.workspace.resolve())
        new = str(other.resolve())
        self.bridge.add_workspace(old)
        self.assertEqual(self.bridge.relocate_workspace(old, new), [new])
        self.bridge.add_workspace(old)
        with self.assertRaises(ValueError):
            self.bridge.relocate_workspace(old, new)
        self.assertEqual(load_settings(self.settings)["workspaces"], [new, old])

    def test_previous_location_is_read_only_and_separate_after_relocation(self) -> None:
        old = self.workspace.resolve()
        target = (self.root / "replacement").resolve()
        target.mkdir()
        self.bridge.add_workspace(str(old))
        for root, text in ((old, "old"), (target, "different")):
            file = root / "keep.txt"
            file.write_bytes(("\ufeff" + text + "\r\n").encode())
            version = hashlib.sha256(file.read_bytes()).hexdigest()
            self.bridge._history.record_current_file(root, "keep.txt", file, version)
            workspace = self.bridge.open_workspace(str(root))["workspace_id"]
            self.bridge.save_draft(workspace, "keep.txt", text + " draft", version)
            self.bridge.close_workspace(workspace)
        old.rename(self.root / "elsewhere")

        def records() -> dict[Path, bytes]:
            return {p: p.read_bytes() for folder in ["drafts", "history", "replacement"]
                    for p in (self.root / folder).rglob("*") if p.is_file()}

        before = records()
        self.bridge.relocate_workspace(str(old), str(target))
        workspace = self.bridge.open_workspace(str(target))["workspace_id"]
        self.assertEqual(self.bridge.get_drafts(workspace, "keep.txt")[0]["text"], "different draft")
        self.assertEqual(self.bridge.list_previous_drafts(str(old))[0]["text"], "old draft")
        entry = self.bridge.list_previous_history(str(old), "keep.txt")[0]
        self.assertEqual(self.bridge.read_previous_history(str(old), "keep.txt", entry["id"]), "old\r\n")
        with self.assertRaises(FileNotFoundError):
            self.bridge.read_previous_history(str(target), "keep.txt", entry["id"])
        with self.assertRaises(ValueError):
            self.bridge.list_previous_history(str(old), "../keep.txt")
        with self.assertRaises(ValueError):
            self.bridge.list_previous_drafts("relative")
        self.assertFalse(old.exists())
        self.assertEqual(records(), before)
        self.bridge._close()
        self.bridge = Bridge()
        self.assertEqual(self.bridge.list_previous_drafts(str(old))[0]["text"], "old draft")
        self.assertEqual(self.bridge.read_previous_history(str(old), "keep.txt", entry["id"]), "old\r\n")
        self.assertEqual(records(), before)
        # Corrupt an isolated snapshot, then ensure previous-location recovery
        # rejects it rather than presenting the altered bytes as saved history.
        snapshot = self.bridge._history._previous_directory(old, "keep.txt") / entry["id"]
        snapshot.write_bytes(b"damaged fixture")
        with self.assertRaisesRegex(OSError, "snapshot is damaged"):
            self.bridge.read_previous_history(str(old), "keep.txt", entry["id"])

    def test_relocate_matches_resolved_alias_for_registered_workspace(self) -> None:
        other = self.root / "other"
        other.mkdir()
        registered = str(self.workspace.resolve())
        replacement = str(other.resolve())
        self.bridge.add_workspace(registered)
        # Pass the un-resolved path (an 8.3 short alias on Windows temp dirs).
        self.assertEqual(
            self.bridge.relocate_workspace(str(self.workspace), replacement),
            [replacement],
        )
        self.assertEqual(load_settings(self.settings)["workspaces"], [replacement])

    def test_invalid_directory_does_not_change_list(self) -> None:
        self.bridge.add_workspace(str(self.workspace))
        with self.assertRaises(FileNotFoundError):
            self.bridge.add_workspace(str(self.root / "missing"))
        self.assertEqual(len(load_settings(self.settings)["workspaces"]), 1)

    def test_active_workspace_relocate_blocked_while_open_and_remove_closes_session(self) -> None:
        other = self.root / "other"
        other.mkdir()
        root = str(self.workspace.resolve())
        other_resolved = str(other.resolve())
        self.bridge.add_workspace(root)
        snap = self.bridge.open_workspace(root)
        with self.assertRaisesRegex(ValueError, "Close or switch"):
            self.bridge.relocate_workspace(root, other_resolved)
        self.assertEqual(self.bridge.remove_workspace(root), [])
        self.assertIsNone(self.bridge._tree)
        self.assertIsNone(self.bridge._index)
        with self.assertRaisesRegex(ValueError, "no longer active"):
            self.bridge.close_workspace(snap["workspace_id"])
        self.bridge.add_workspace(root)
        self.assertEqual(self.bridge.relocate_workspace(root, other_resolved), [other_resolved])
        self.assertEqual(self.bridge.remove_workspace(other_resolved), [])

    def test_editor_session_survives_workspace_reopen(self) -> None:
        first_id = self.bridge.open_workspace(str(self.workspace))["workspace_id"]
        session: WorkspaceSession = {
            "panes": {
                "left": {"paths": ["keep.txt"], "activePath": "keep.txt"},
                "right": {"paths": [], "activePath": None},
            },
            "splitOpen": False,
            "focusedPane": "left",
        }
        self.bridge.save_session(first_id, session)
        self.bridge.close_workspace(first_id)

        second_id = self.bridge.open_workspace(str(self.workspace))["workspace_id"]
        self.assertNotEqual(first_id, second_id)
        self.assertEqual(self.bridge.get_session(second_id), session)
        with self.assertRaisesRegex(ValueError, "Workspace is no longer active"):
            self.bridge.save_session(first_id, session)
        self.assertEqual(len(list((self.root / "sessions").glob("*.json"))), 1)

        parent_id = self.bridge.open_workspace(str(self.root))["workspace_id"]
        self.assertEqual(
            self.bridge.search_workspace(parent_id, "sessions")["items"], []
        )

    def test_draft_storage_is_separate_from_the_workspace_file(self) -> None:
        workspace_id = self.bridge.open_workspace(str(self.workspace))["workspace_id"]
        original = self.bridge.read_text_file(workspace_id, "keep.txt")
        assert original["ok"] is True, "Could not read the test file"

        revision = self.bridge.save_draft(workspace_id, "keep.txt", "unsaved", original["version"])
        self.assertEqual(self.bridge.list_draft_paths(workspace_id), ["keep.txt"])
        self.assertEqual((self.workspace / "keep.txt").read_text(encoding="utf-8"), "keep")
        draft = self.bridge.get_draft(workspace_id, "keep.txt")
        assert draft is not None
        self.assertEqual(draft["revision"], revision)
        self.assertEqual(
            {key: draft[key] for key in ("path", "text", "version")},
            {"path": "keep.txt", "text": "unsaved", "version": original["version"]},
        )
        self.bridge.discard_draft(workspace_id, "keep.txt", revision)
        self.assertIsNone(self.bridge.get_draft(workspace_id, "keep.txt"))


if __name__ == "__main__":
    unittest.main()
