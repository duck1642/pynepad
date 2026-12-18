"""Tests for persistent workspace sessions and editor drafts."""

import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from backend.app.recovery import (
    RecoveryDraft,
    WorkspaceSession,
    discard_draft,
    list_drafts,
    load_draft,
    load_session,
    save_draft,
    save_session,
)


class RecoveryStorageTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = self.enterContext(tempfile.TemporaryDirectory())
        base = Path(self.temporary)
        self.workspace = base / "workspace"
        self.workspace.mkdir()
        self.other_workspace = base / "other-workspace"
        self.other_workspace.mkdir()
        self.data_dir = base / "app-data"

    @staticmethod
    def session() -> WorkspaceSession:
        return {
            "panes": {
                "left": {
                    "paths": ["Notes/first.md", "Notes/not-created-yet.md"],
                    "activePath": "Notes/not-created-yet.md",
                },
                "right": {"paths": [], "activePath": None},
            },
            "splitOpen": True,
            "focusedPane": "left",
        }

    def test_session_round_trip_stores_workspace_identity(self) -> None:
        session = self.session()
        session["splitRatio"] = 0.63

        save_session(self.data_dir, self.workspace, session)

        self.assertEqual(load_session(self.data_dir, self.workspace), session)
        self.assertIsNone(load_session(self.data_dir, self.other_workspace))
        session_file = next((self.data_dir / "sessions").glob("*.json"))
        stored = session_file.read_text(encoding="utf-8")
        self.assertIn('"workspaceIdentity":', stored)
        self.assertIn('"panes":', stored)
        loaded = load_session(self.data_dir, self.workspace)
        self.assertIsNotNone(loaded)
        if loaded is not None:
            self.assertNotIn("workspaceIdentity", loaded)

    def test_session_without_split_ratio_remains_supported(self) -> None:
        session = self.session()
        save_session(self.data_dir, self.workspace, session)

        self.assertEqual(load_session(self.data_dir, self.workspace), session)

    def test_session_split_ratio_rejects_invalid_values(self) -> None:
        for ratio in (-0.1, 1.1, float("nan"), float("inf"), True, "0.5"):
            with self.subTest(ratio=ratio):
                session = self.session()
                session["splitRatio"] = ratio  # type: ignore[typeddict-item]
                with self.assertRaises((TypeError, ValueError)):
                    save_session(self.data_dir, self.workspace, session)

    def test_session_rejects_noncanonical_paths(self) -> None:
        session = self.session()
        session["panes"]["left"]["paths"] = ["../outside.md"]
        session["panes"]["left"]["activePath"] = "../outside.md"

        with self.assertRaisesRegex(ValueError, "workspace-relative"):
            save_session(self.data_dir, self.workspace, session)

    def test_corrupt_session_is_ignored(self) -> None:
        save_session(self.data_dir, self.workspace, self.session())
        session_file = next((self.data_dir / "sessions").glob("*.json"))
        session_file.write_text("{broken", encoding="utf-8")

        self.assertIsNone(load_session(self.data_dir, self.workspace))

    def test_session_rejects_paths_shared_between_panes(self) -> None:
        original = self.session()
        save_session(self.data_dir, self.workspace, original)
        session_file = next((self.data_dir / "sessions").glob("*.json"))
        paths = ["Notes/first.md"]
        if os.name == "nt":
            paths.append("notes/FIRST.md")

        original_content = session_file.read_text(encoding="utf-8")
        for path in paths:
            with self.subTest(path=path):
                duplicate = self.session()
                duplicate["panes"]["right"] = {"paths": [path], "activePath": path}
                session_file.write_text(original_content, encoding="utf-8")
                with self.assertRaisesRegex(ValueError, "must not share paths"):
                    save_session(self.data_dir, self.workspace, duplicate)
                self.assertEqual(load_session(self.data_dir, self.workspace), original)

                stored: dict[str, object] = json.loads(original_content)
                stored["panes"] = duplicate["panes"]
                session_file.write_text(json.dumps(stored), encoding="utf-8")
                self.assertIsNone(load_session(self.data_dir, self.workspace))

    def test_failed_session_replacement_preserves_previous_file(self) -> None:
        original = self.session()
        save_session(self.data_dir, self.workspace, original)
        session_file = next((self.data_dir / "sessions").glob("*.json"))
        original_content = session_file.read_text(encoding="utf-8")
        changed = self.session()
        changed["splitOpen"] = False

        with patch("backend.app.recovery.os.replace", side_effect=OSError("denied")):
            with self.assertRaisesRegex(
                OSError, "Could not save session recovery data"
            ):
                save_session(self.data_dir, self.workspace, changed)

        self.assertEqual(session_file.read_text(encoding="utf-8"), original_content)
        self.assertEqual(load_session(self.data_dir, self.workspace), original)
        self.assertEqual(list(session_file.parent.iterdir()), [session_file])

    def test_drafts_round_trip_list_per_workspace_and_discard(self) -> None:
        save_draft(
            self.data_dir,
            self.workspace,
            "Notes/first.md",
            "unsaved text",
            "disk-version-1",
        )
        save_draft(
            self.data_dir,
            self.workspace,
            "missing/future.md",
            "also unsaved",
            "",
        )
        save_draft(
            self.data_dir,
            self.other_workspace,
            "Notes/first.md",
            "another workspace",
            "other-version",
        )

        first: RecoveryDraft = {
            "path": "Notes/first.md",
            "text": "unsaved text",
            "version": "disk-version-1",
        }
        second: RecoveryDraft = {
            "path": "missing/future.md",
            "text": "also unsaved",
            "version": "",
        }
        other: RecoveryDraft = {
            "path": "Notes/first.md",
            "text": "another workspace",
            "version": "other-version",
        }

        self.assertEqual(
            load_draft(self.data_dir, self.workspace, first["path"]), first
        )
        self.assertEqual(
            load_draft(self.data_dir, self.other_workspace, other["path"]), other
        )
        self.assertEqual(
            set(draft["path"] for draft in list_drafts(self.data_dir, self.workspace)),
            {first["path"], second["path"]},
        )
        self.assertEqual(list_drafts(self.data_dir, self.other_workspace), [other])
        draft_files = list((self.data_dir / "drafts").iterdir())
        self.assertTrue(all(path.is_file() for path in draft_files))

        discard_draft(self.data_dir, self.workspace, first["path"])
        discard_draft(self.data_dir, self.workspace, first["path"])
        self.assertIsNone(load_draft(self.data_dir, self.workspace, first["path"]))
        self.assertEqual(
            [draft["path"] for draft in list_drafts(self.data_dir, self.workspace)],
            [second["path"]],
        )

    def test_draft_path_and_text_are_validated_at_runtime(self) -> None:
        invalid_paths = [
            "../outside.md",
            "/absolute.md",
            "a//b.md",
            "a\\b.md",
        ]
        if os.name == "nt":
            invalid_paths.append("C:/drive.md")
        else:
            save_draft(self.data_dir, self.workspace, "C:/drive.md", "text", "v1")
            self.assertEqual(
                load_draft(self.data_dir, self.workspace, "C:/drive.md"),
                {"path": "C:/drive.md", "text": "text", "version": "v1"},
            )
        for path in invalid_paths:
            with self.subTest(path=path):
                with self.assertRaises(ValueError):
                    save_draft(self.data_dir, self.workspace, path, "text", "v1")

        with self.assertRaisesRegex(TypeError, "text must be a string"):
            save_draft(self.data_dir, self.workspace, "note.md", 5, "v1")  # type: ignore[arg-type]
        with self.assertRaisesRegex(TypeError, "version must be a string"):
            save_draft(self.data_dir, self.workspace, "note.md", "text", 2)  # type: ignore[arg-type]

    def test_corrupt_draft_does_not_hide_other_drafts(self) -> None:
        save_draft(self.data_dir, self.workspace, "Notes/broken.md", "draft", "v1")
        save_draft(self.data_dir, self.workspace, "Notes/good.md", "good", "v2")
        broken_file = next(
            candidate
            for candidate in (self.data_dir / "drafts").glob("*.json")
            if '"path": "Notes/broken.md"' in candidate.read_text(encoding="utf-8")
        )
        broken_file.write_text("{broken", encoding="utf-8")

        self.assertIsNone(load_draft(self.data_dir, self.workspace, "Notes/broken.md"))
        self.assertEqual(
            list_drafts(self.data_dir, self.workspace),
            [{"path": "Notes/good.md", "text": "good", "version": "v2"}],
        )

    def test_failed_draft_replacement_preserves_previous_file(self) -> None:
        save_draft(self.data_dir, self.workspace, "note.md", "original", "v1")
        draft_file = next((self.data_dir / "drafts").glob("*.json"))
        original_content = draft_file.read_text(encoding="utf-8")

        with patch("backend.app.recovery.os.replace", side_effect=OSError("denied")):
            with self.assertRaisesRegex(OSError, "Could not save draft for note.md"):
                save_draft(self.data_dir, self.workspace, "note.md", "changed", "v2")

        self.assertEqual(draft_file.read_text(encoding="utf-8"), original_content)
        self.assertEqual(
            load_draft(self.data_dir, self.workspace, "note.md"),
            {"path": "note.md", "text": "original", "version": "v1"},
        )
        self.assertEqual(list(draft_file.parent.iterdir()), [draft_file])

    def test_bridge_check_session_paths(self) -> None:
        from backend.app.bridge import Bridge
        from backend.modules.notes import TEXT_FILE_MAX_BYTES

        (self.workspace / "present.md").write_text("# Present\n", encoding="utf-8")
        (self.workspace / "good.txt").write_text("hello\n", encoding="utf-8")
        (self.workspace / "bin.txt").write_bytes(b"abc\x00def")
        (self.workspace / "huge.txt").write_bytes(b"x" * (TEXT_FILE_MAX_BYTES + 1))
        (self.workspace / "folder").mkdir()
        bridge = Bridge()
        ws_id = ""
        try:
            snap = bridge.open_workspace(str(self.workspace))
            ws_id = snap["workspace_id"]
            result = bridge.check_session_paths(
                ws_id,
                ["present.md", "good.txt", "bin.txt", "huge.txt", "missing.md", "folder", "../outside.md"],
            )
            self.assertEqual(result, ["present.md", "good.txt"])
        finally:
            if ws_id:
                bridge.close_workspace(ws_id)


if __name__ == "__main__":
    unittest.main()
