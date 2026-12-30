"""Unit tests for backend.services.workspace_ops contracts and edge cases."""

import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from backend.app.local_history import LocalHistoryStore
from backend.app.workspace import (
    create_workspace_settings,
    load_workspace_settings,
    save_workspace_settings,
)
from backend.modules.notes import NoteSnapshot, NoteVersion, read_note, save_note
from backend.services.filesystem import FileTree
from backend.services.workspace_ops import (
    commit_workspace_move,
    delete_workspace_entry,
    editable_regular_files_under_move,
    search_workspace_names,
)


class WorkspaceOpsTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self._tmp.cleanup)
        self.base = Path(self._tmp.name).resolve()
        self.root = self.base / "workspace"
        self.root.mkdir()
        create_workspace_settings(self.root)
        self.tree = FileTree(self.root, lambda: None)
        self.addCleanup(self.tree.close)
        self.history = LocalHistoryStore(self.base / "history")

    def test_search_workspace_names_validation_truncation_and_ignore(self) -> None:
        for bad in ("", "   ", None):
            with self.subTest(query=bad), self.assertRaises(ValueError):
                search_workspace_names(
                    self.tree,
                    bad,  # type: ignore[arg-type]
                    is_current=lambda: True,
                )

        (self.root / ".pynepadignore").write_text("hidden/\n", encoding="utf-8")
        self.tree.ignore.invalidate()
        (self.root / "hidden").mkdir()
        (self.root / "hidden" / "item-secret.md").write_text("x", encoding="utf-8")
        for i in range(5):
            (self.root / f"item-{i}.md").write_text("x", encoding="utf-8")

        truncated = search_workspace_names(
            self.tree,
            "ITEM",
            is_current=lambda: True,
            limit=3,
        )
        self.assertTrue(truncated["truncated"])
        self.assertIsNone(truncated["error"])
        self.assertEqual(len(truncated["items"]), 3)  # type: ignore[arg-type]

        full = search_workspace_names(
            self.tree,
            "ITEM",
            is_current=lambda: True,
            limit=500,
        )
        self.assertFalse(full["truncated"])
        paths = [item["path"] for item in full["items"]]  # type: ignore[attr-defined]
        self.assertEqual(len(paths), 5)
        self.assertNotIn("hidden/item-secret.md", paths)

    def test_search_workspace_names_respects_default_500_limit(self) -> None:
        folder = self.root / "many"
        folder.mkdir()
        for i in range(505):
            (folder / f"note-{i:03d}.md").write_bytes(b"")

        result = search_workspace_names(
            self.tree,
            "note-",
            is_current=lambda: True,
        )
        self.assertTrue(result["truncated"])
        self.assertEqual(len(result["items"]), 500)  # type: ignore[arg-type]

    def test_search_workspace_names_cooperative_cancellation(self) -> None:
        (self.root / "a.md").write_bytes(b"")
        sub = self.root / "sub"
        sub.mkdir()
        (sub / "b.md").write_bytes(b"")

        cancelled_immediately = search_workspace_names(
            self.tree,
            "a",
            is_current=lambda: False,
        )
        self.assertEqual(
            cancelled_immediately,
            {"items": [], "truncated": False, "error": None},
        )

        # Allow the root directory iteration, then cancel before descending into sub/.
        checks = iter([True, False, False])
        cancelled_mid_walk = search_workspace_names(
            self.tree,
            ".md",
            is_current=lambda: next(checks, False),
        )
        self.assertEqual(
            cancelled_mid_walk,
            {"items": [], "truncated": False, "error": None},
        )

    def test_search_workspace_names_uses_catalog_and_falls_back_when_none(self) -> None:
        (self.root / "alpha.md").write_bytes(b"")
        calls: list[tuple[str, int, int]] = []

        def hit_catalog(
            query: str,
            expected_revision: int,
            is_current: object,
            limit: int,
        ) -> dict[str, object]:
            calls.append((query, expected_revision, limit))
            return {
                "items": [{"path": "alpha.md", "is_directory": False}],
                "truncated": False,
                "error": None,
            }

        with patch.object(
            self.tree.ignore,
            "walk_visible",
            side_effect=AssertionError("walk_visible must not run on catalog hit"),
        ):
            res = search_workspace_names(
                self.tree,
                "alpha",
                is_current=lambda: True,
                limit=25,
                catalog_search=hit_catalog,  # type: ignore[arg-type]
            )
        self.assertEqual(
            res,
            {
                "items": [{"path": "alpha.md", "is_directory": False}],
                "truncated": False,
                "error": None,
            },
        )
        self.assertEqual(calls, [("alpha", self.tree.ignore.revision, 25)])

        # Returning None (e.g. while scanning or stale revision) falls back cleanly.
        fallback = search_workspace_names(
            self.tree,
            "alpha",
            is_current=lambda: True,
            limit=25,
            catalog_search=lambda _q, _r, _c, _l: None,
        )
        self.assertEqual(
            fallback,
            {
                "items": [{"path": "alpha.md", "is_directory": False}],
                "truncated": False,
                "error": None,
            },
        )

    def test_delete_workspace_entry_mode_mismatch_and_invalid_modes(self) -> None:
        note = self.root / "keep.md"
        note.write_text("keep", encoding="utf-8")
        rechecked: list[tuple[str, bool]] = []

        with self.assertRaisesRegex(ValueError, "Unsupported deletion mode"):
            delete_workspace_entry(
                self.tree,
                "keep.md",
                "custom",
                active_note=None,
                open_notes=set(),
                open_notes_registered=False,
                recheck_index=lambda p, d: rechecked.append((p, d)),
            )

        settings = load_workspace_settings(self.root)
        settings["deletion_mode"] = "permanent"
        save_workspace_settings(self.root, settings)
        with self.assertRaisesRegex(ValueError, "Deletion mode changed"):
            delete_workspace_entry(
                self.tree,
                "keep.md",
                "recycle_bin",
                active_note=None,
                open_notes=set(),
                open_notes_registered=False,
                recheck_index=lambda p, d: rechecked.append((p, d)),
            )
        self.assertTrue(note.exists())
        self.assertEqual(rechecked, [])

    def test_delete_workspace_entry_clears_state_and_warns_if_new_notes_reset_fails(
        self,
    ) -> None:
        folder = self.root / "inbox"
        folder.mkdir()
        nested = folder / "active.md"
        nested.write_text("hi", encoding="utf-8")
        outside_watch = str(self.base / "other" / "doc.md")
        settings = load_workspace_settings(self.root)
        settings["deletion_mode"] = "permanent"
        settings["new_notes_folder"] = "inbox"
        save_workspace_settings(self.root, settings)
        rechecked: list[tuple[str, bool]] = []

        with patch(
            "backend.services.workspace_ops.save_workspace_settings",
            side_effect=OSError("read-only settings"),
        ):
            result, next_active, next_open = delete_workspace_entry(
                self.tree,
                "inbox",
                "permanent",
                active_note=str(nested),
                open_notes={str(nested), outside_watch},
                open_notes_registered=True,
                recheck_index=lambda p, d: rechecked.append((p, d)),
            )

        self.assertFalse(folder.exists())
        self.assertEqual(result["is_directory"], True)
        self.assertEqual(result["mode"], "permanent")
        self.assertIsNotNone(result["warning"])
        self.assertIn("default new notes folder", result["warning"] or "")
        self.assertIsNone(next_active)
        self.assertEqual(next_open, {outside_watch})
        self.assertEqual(rechecked, [("inbox", True)])

    def test_commit_workspace_move_callback_ordering_and_partial_failures(self) -> None:
        (self.root / "docs").mkdir()
        source = self.root / "docs" / "old.md"
        source.write_text("# Old\n", encoding="utf-8")
        good = self.root / "good.md"
        good.write_text("[old](docs/old.md)\n", encoding="utf-8")
        stale = self.root / "stale.md"
        stale.write_text("[old](docs/old.md)\n", encoding="utf-8")

        good_snap = read_note(self.root, "good.md")
        stale_snap = read_note(self.root, "stale.md")
        old_snap = read_note(self.root, "docs/old.md")
        snapshots: list[NoteVersion] = [
            {"path": n["path"], "version": n["version"]}
            for n in (old_snap, good_snap, stale_snap)
        ]
        rewrites: list[NoteSnapshot] = [
            {**good_snap, "content": "[new](docs/new.md)\n"},
            {**stale_snap, "content": "[new](docs/new.md)\n"},
        ]

        events: list[str] = []
        moved_state: list[tuple[str | None, set[str]]] = []

        def on_paths_moved(next_active: str | None, next_open: set[str]) -> None:
            self.assertFalse(source.exists())
            self.assertTrue((self.root / "docs" / "new.md").exists())
            events.append("on_paths_moved")
            moved_state.append((next_active, next_open))

        def wrapped_save(
            root: Path,
            path: str,
            content: str,
            version: str,
            has_bom: bool,
            *,
            history: LocalHistoryStore | None = None,
            history_reason: str = "save",
        ) -> NoteSnapshot:
            events.append(f"save:{path}")
            if path == "stale.md":
                (root / path).write_text("external edit", encoding="utf-8")
            return save_note(
                root,
                path,
                content,
                version,
                has_bom,
                history=history,
                history_reason=history_reason,  # type: ignore[arg-type]
            )

        with patch("backend.services.workspace_ops.save_note", side_effect=wrapped_save):
            result = commit_workspace_move(
                self.tree,
                self.history,
                "docs/old.md",
                "docs/new.md",
                snapshots,
                rewrites,
                active_note=str(source),
                open_notes={str(source), str(good)},
                open_notes_registered=True,
                validate_link_plan=lambda _s, _r: events.append("validate"),
                on_paths_moved=on_paths_moved,
                recheck_index=lambda path, _is_dir: events.append(f"recheck:{path}"),
                note_changed=lambda path: events.append(f"notify:{path.name}"),
            )

        expected_moved = os.path.normcase(os.path.abspath(self.root / "docs" / "new.md"))
        self.assertEqual(moved_state[0][0], expected_moved)
        self.assertIn(expected_moved, moved_state[0][1])
        self.assertIn(str(good), moved_state[0][1])

        # Exact lifecycle ordering: validate -> on_paths_moved -> rewrites -> rechecks -> notify
        self.assertEqual(events[0], "validate")
        self.assertEqual(events[1], "on_paths_moved")
        self.assertLess(events.index("on_paths_moved"), events.index("save:good.md"))
        self.assertLess(events.index("save:good.md"), events.index("recheck:docs/old.md"))
        self.assertLess(
            events.index("recheck:docs/new.md"), events.index("notify:new.md")
        )

        self.assertEqual(result["destination"], "docs/new.md")
        self.assertEqual(result["updated"], ["good.md"])
        self.assertEqual(len(result["failures"]), 1)
        self.assertEqual(result["failures"][0]["path"], "stale.md")
        self.assertEqual(result["history_failures"], [])
        self.assertEqual(good.read_text(encoding="utf-8"), "[new](docs/new.md)\n")
        self.assertEqual(stale.read_text(encoding="utf-8"), "external edit")

    def test_commit_workspace_move_rejects_kind_changes_and_unscanned_rewrites(
        self,
    ) -> None:
        (self.root / "note.md").write_text("hi", encoding="utf-8")
        (self.root / "file.txt").write_text("hi", encoding="utf-8")
        (self.root / "pic.png").write_bytes(b"png")

        cases = (
            ("file.txt", "file.png", None, [], "between text and external"),
            ("note.md", "note.pdf", None, [], "between text and external"),
            (
                "note.md",
                "other.md",
                None,
                [read_note(self.root, "note.md")],
                "require a complete scan",
            ),
            ("note.md", "note.md", None, [], "different destination"),
        )
        for src, dst, snaps, rewrites, message in cases:
            with self.subTest(src=src, dst=dst), self.assertRaisesRegex(
                ValueError, message
            ):
                commit_workspace_move(
                    self.tree,
                    self.history,
                    src,
                    dst,
                    snaps,
                    rewrites,
                    active_note=None,
                    open_notes=set(),
                    open_notes_registered=False,
                    validate_link_plan=lambda _s, _r: None,
                    on_paths_moved=lambda _a, _o: None,
                    recheck_index=lambda _p, _d: None,
                    note_changed=lambda _p: None,
                )

        # Editable .md <-> plain-text renames are permitted (switching editor kind).
        moved_to_txt = commit_workspace_move(
            self.tree,
            self.history,
            "note.md",
            "note.txt",
            None,
            [],
            active_note=None,
            open_notes=set(),
            open_notes_registered=False,
            validate_link_plan=lambda _s, _r: None,
            on_paths_moved=lambda _a, _o: None,
            recheck_index=lambda _p, _d: None,
            note_changed=lambda _p: None,
        )
        self.assertEqual(moved_to_txt["destination"], "note.txt")
        moved_to_md = commit_workspace_move(
            self.tree,
            self.history,
            "file.txt",
            "file.md",
            None,
            [],
            active_note=None,
            open_notes=set(),
            open_notes_registered=False,
            validate_link_plan=lambda _s, _r: None,
            on_paths_moved=lambda _a, _o: None,
            recheck_index=lambda _p, _d: None,
            note_changed=lambda _p: None,
        )
        self.assertEqual(moved_to_md["destination"], "file.md")

    def test_editable_regular_files_under_move_filters_external_files(self) -> None:
        folder = self.root / "bundle"
        folder.mkdir()
        (folder / "note.md").write_text("md", encoding="utf-8")
        (folder / "code.py").write_text("py", encoding="utf-8")
        (folder / "image.png").write_bytes(b"png")
        mapped = editable_regular_files_under_move(
            self.root, folder, "moved", is_directory=True
        )
        self.assertEqual(
            mapped,
            [
                ("bundle/code.py", "moved/code.py"),
                ("bundle/note.md", "moved/note.md"),
            ],
        )


if __name__ == "__main__":
    unittest.main()
