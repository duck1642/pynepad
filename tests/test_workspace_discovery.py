"""Exercise workspace discovery through the same bridge callers use."""

import shutil
import tempfile
import time
import unittest
from importlib.util import find_spec
from pathlib import Path

from backend.app.bridge import Bridge
from backend.modules.notes import NoteConflictError


class WorkspaceDiscoveryTests(unittest.TestCase):
    def setUp(self) -> None:
        directory = self.enterContext(tempfile.TemporaryDirectory())
        self.base = Path(directory)
        self.root = self.base / "notes"
        self.root.mkdir()
        self.bridge = Bridge(index_directory=self.base / "indexes")
        self.addCleanup(self.bridge._close)

    def test_name_search_and_move_plan_follow_hide_rules(self) -> None:
        (self.root / ".acornwikiignore").write_text("archive/\n", encoding="utf-8")
        archive = self.root / "archive"
        archive.mkdir()
        (archive / "hidden-plan.md").write_text("[Link](../plan.md)", encoding="utf-8")
        (self.root / "plan.md").write_text("# Plan", encoding="utf-8")
        workspace = self.bridge.open_workspace(str(self.root))["workspace_id"]

        search = self.bridge.search_workspace(workspace, "plan")
        self.assertEqual(search["items"], [{"path": "plan.md", "is_directory": False}])
        self.assertEqual(self.bridge.list_plan_notes(workspace), ["plan.md"])
        snapshots = self.bridge.read_plan_notes(workspace, ["plan.md"], 0, 1000, 10)
        self.bridge.validate_link_plan(
            workspace,
            [
                {"path": note["path"], "version": note["version"]}
                for note in snapshots["notes"]
            ],
            [],
        )
        self.bridge.set_link_update_scope(workspace, "include_hidden")
        self.assertEqual(
            self.bridge.list_plan_notes(workspace),
            ["archive/hidden-plan.md", "plan.md"],
        )
        with self.assertRaises(NoteConflictError):
            self.bridge.validate_link_plan(workspace, [], [])

        paths = self.bridge.list_plan_notes(workspace)
        batch = self.bridge.read_plan_notes(workspace, paths, 0, 1000, 10)
        notes = batch["notes"]
        hidden_note = next(
            note for note in notes if note["path"].startswith("archive/")
        )
        self.bridge.commit_move(
            workspace,
            "plan.md",
            "moved.md",
            [{"path": note["path"], "version": note["version"]} for note in notes],
            [{**hidden_note, "content": "[Link](../moved.md)"}],
        )
        self.assertEqual(
            (archive / "hidden-plan.md").read_text(encoding="utf-8"),
            "[Link](../moved.md)",
        )

    @unittest.skipUnless(shutil.which("rg"), "ripgrep is required")
    def test_search_prefers_editor_snapshot_only_for_its_own_path(self) -> None:
        (self.root / "plan.md").write_text("May", encoding="utf-8")
        (self.root / "other.txt").write_text("May", encoding="utf-8")
        workspace = self.bridge.open_workspace(str(self.root))["workspace_id"]
        response = self.bridge.search_workspace_content(
            workspace, "May", snapshots=[{"path": "plan.md", "content": "June"}]
        )
        self.assertIsNone(response["error"])
        self.assertEqual(
            [result["path"] for result in response["results"]], ["other.txt"]
        )

    def test_backlinks_follow_saved_notes_and_can_be_rebuilt(self) -> None:
        if find_spec("backend.services._markdown_links") is None:
            self.skipTest("The development Rust parser has not been built")
        (self.root / "plan.md").write_text("# Plan", encoding="utf-8")
        (self.root / "calendar.md").write_text("# Calendar", encoding="utf-8")
        workspace = self.bridge.open_workspace(str(self.root))["workspace_id"]
        self._wait_for_index(workspace)
        self.assertEqual(self.bridge.get_backlinks(workspace, "calendar.md"), [])

        source = self.bridge.read_note(workspace, "plan.md")
        self.bridge.save_note(
            workspace, "plan.md", "[Calendar](calendar.md#events)", source["version"]
        )
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            links = self.bridge.get_backlinks(workspace, "calendar.md")
            if links:
                break
            time.sleep(0.02)
        else:
            self.fail("The index did not report the saved link")
        self.assertEqual(
            [(link["source"], link["line"]) for link in links], [("plan.md", 1)]
        )

        self.bridge.rebuild_backlink_index(workspace)
        self._wait_for_index(workspace)
        self.assertEqual(len(self.bridge.get_backlinks(workspace, "calendar.md")), 1)

    def test_external_changes_and_ignore_rules_refresh_backlinks(self) -> None:
        if find_spec("backend.services._markdown_links") is None:
            self.skipTest("The development Rust parser has not been built")
        (self.root / "target.md").write_text("# Target", encoding="utf-8")
        workspace = self.bridge.open_workspace(str(self.root))["workspace_id"]
        self._wait_for_index(workspace)

        (self.root / "source.md").write_text("[Target](target.md)", encoding="utf-8")
        self._wait_for_backlink_count(workspace, 1)
        ignore_file = self.root / ".acornwikiignore"
        ignore_file.write_text("source.md\n", encoding="utf-8")
        self._wait_for_backlink_count(workspace, 0)
        ignore_file.unlink()
        self._wait_for_backlink_count(workspace, 1)

    def _wait_for_backlink_count(self, workspace: str, expected: int) -> None:
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            status = self.bridge.get_index_status(workspace)
            if status["state"] == "error":
                self.fail(str(status))
            if status["state"] == "ready":
                links = self.bridge.get_backlinks(workspace, "target.md")
                if len(links) == expected:
                    return
            time.sleep(0.02)
        self.fail(f"The index did not report {expected} backlinks")

    def _wait_for_index(self, workspace: str) -> None:
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            status = self.bridge.get_index_status(workspace)
            if status["state"] == "ready":
                return
            if status["state"] == "error":
                self.fail(str(status))
            time.sleep(0.02)
        self.fail("The index did not finish")
