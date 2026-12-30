"""Focused tests for file-tree caching, scheduling and Windows watcher events."""

import os
import tempfile
import threading
import time
import unittest
from pathlib import Path
from typing import Callable
from unittest.mock import patch

from backend.app.bridge import Bridge
from backend.app.local_history import HistoryReason, LocalHistoryStore
from backend.modules.notes import (
    UTF8_BOM,
    NoteConflictError,
    NoteSnapshot,
    NoteVersion,
    save_note,
)
from backend.services.filesystem import (
    DirectorySnapshot,
    FileTree,
    FileTreeItem,
    scan_dir,
    sort_items,
)
from backend.services.workspace_ignore import WorkspaceIgnore


class SortOptionsTests(unittest.TestCase):
    def test_date_sort_keeps_folders_before_files_in_both_directions(self) -> None:
        items: list[FileTreeItem] = [
            {"name": "old-file", "is_directory": False, "modified_time": 1, "created_time": 4},
            {"name": "new-folder", "is_directory": True, "modified_time": 3, "created_time": 2},
            {"name": "new-file", "is_directory": False, "modified_time": 4, "created_time": 3},
            {"name": "old-folder", "is_directory": True, "modified_time": 2, "created_time": 1},
        ]
        for mode, expected in {
            "modified": ["new-folder", "old-folder", "new-file", "old-file"],
            "modified_asc": ["old-folder", "new-folder", "old-file", "new-file"],
            "created": ["new-folder", "old-folder", "old-file", "new-file"],
            "created_asc": ["old-folder", "new-folder", "new-file", "old-file"],
        }.items():
            with self.subTest(mode=mode):
                self.assertEqual([item["name"] for item in sort_items(items, mode)], expected)

    def test_name_sort_keeps_folders_before_files_in_both_directions(self) -> None:
        items: list[FileTreeItem] = [
            {"name": "a.md", "is_directory": False, "modified_time": None, "created_time": None},
            {"name": "z-folder", "is_directory": True, "modified_time": None, "created_time": None},
            {"name": "z.md", "is_directory": False, "modified_time": None, "created_time": None},
            {"name": "a-folder", "is_directory": True, "modified_time": None, "created_time": None},
        ]
        self.assertEqual([item["name"] for item in sort_items(items, "alphabetic")], ["a-folder", "z-folder", "a.md", "z.md"])
        self.assertEqual([item["name"] for item in sort_items(items, "alphabetic_desc")], ["z-folder", "a-folder", "z.md", "a.md"])

    def test_bridge_sorts_without_an_open_note(self) -> None:
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        workspace_root = Path(temporary.name) / "workspace"
        workspace_root.mkdir()
        app_data = Path(temporary.name) / "app-data"
        bridge = Bridge(
            index_directory=app_data / "indexes",
            recovery_directory=app_data,
        )
        # Close the watcher before deleting the directory it watches.
        self.addCleanup(bridge._close)
        workspace_id = bridge.open_workspace(str(workspace_root))["workspace_id"]
        for mode in ("alphabetic", "alphabetic_desc", "modified", "modified_asc", "created", "created_asc"):
            with self.subTest(mode=mode):
                self.assertEqual(bridge.set_tree_sort(workspace_id, mode)["workspace_id"], workspace_id)

    def test_all_six_sort_orders(self) -> None:
        items: list[FileTreeItem] = [
            {"name": "b.md", "is_directory": False, "modified_time": 1, "created_time": 3},
            {"name": "a.md", "is_directory": False, "modified_time": 3, "created_time": 2},
            {"name": "c.md", "is_directory": False, "modified_time": 2, "created_time": 1},
        ]
        for mode, expected in {
            "alphabetic": ["a.md", "b.md", "c.md"],
            "alphabetic_desc": ["c.md", "b.md", "a.md"],
            "modified": ["a.md", "c.md", "b.md"],
            "modified_asc": ["b.md", "c.md", "a.md"],
            "created": ["b.md", "a.md", "c.md"],
            "created_asc": ["c.md", "a.md", "b.md"],
        }.items():
            with self.subTest(mode=mode):
                self.assertEqual([item["name"] for item in sort_items(items, mode)], expected)

    @unittest.skipUnless(os.name == "nt", "Windows creation time")
    def test_creation_time_is_read_only_with_date_metadata(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "note.md"
            path.touch()
            self.assertIsNone(scan_dir(path.parent)[0]["created_time"])
            self.assertEqual(scan_dir(path.parent, True)[0]["created_time"], path.stat().st_birthtime)


def wait_until(predicate: Callable[[], bool], timeout: float = 5) -> None:
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if predicate():
            return
        time.sleep(0.02)
    raise AssertionError("Timed out waiting for file-tree update")


def directory(tree: FileTree, path: str) -> DirectorySnapshot:
    return next(d for d in tree.snapshot()["directories"] if d["path"] == path)


@unittest.skipUnless(os.name == "nt", "Windows rename semantics")
class MoveCommitTests(unittest.TestCase):
    def setUp(self) -> None:
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        base = Path(temporary.name).resolve()
        self.root = base / "workspace"
        self.root.mkdir()
        self.bridge = Bridge(
            index_directory=base / "indexes",
            recovery_directory=base / "app-data",
        )
        self.addCleanup(self.bridge._close)
        self.workspace = self.bridge.open_workspace(str(self.root))["workspace_id"]

    def versions(self) -> list[NoteVersion]:
        return [
            {
                "path": path,
                "version": self.bridge.read_note(self.workspace, path)["version"],
            }
            for path in self.bridge.list_plan_notes(self.workspace)
        ]

    def test_move_folder_rebases_rewrites_and_active_note(self) -> None:
        (self.root / "docs").mkdir()
        (self.root / "archive").mkdir()
        (self.root / "docs" / "a.md").write_bytes(b"[outside](../b.md)\r\n")
        (self.root / "docs" / "b.md").write_bytes(b"[internal](a.md)")
        (self.root / "b.md").write_bytes(b"[inside](docs/a.md)")
        self.bridge.set_active_note(self.workspace, "docs/a.md")
        versions = self.versions()
        rewrites: list[NoteSnapshot] = [
            {**versions[0], "content": "[inside](archive/docs/a.md)"},
            {**versions[1], "content": "[outside](../../b.md)\r\n"},
        ]

        result = self.bridge.commit_move(
            self.workspace, "docs", "archive/docs", versions, rewrites
        )

        self.assertEqual(
            result,
            {
                "destination": "archive/docs",
                "updated": ["b.md", "archive/docs/a.md"],
                "failures": [],
                "history_failures": [],
            },
        )
        self.assertFalse((self.root / "docs").exists())
        moved = self.root / "archive" / "docs"
        self.assertEqual((moved / "a.md").read_bytes(), b"[outside](../../b.md)\r\n")
        self.assertEqual((moved / "b.md").read_bytes(), b"[internal](a.md)")
        self.assertEqual(
            (self.root / "b.md").read_bytes(), b"[inside](archive/docs/a.md)"
        )
        self.assertEqual(
            self.bridge._active_note, os.path.normcase(str(moved / "a.md"))
        )

    def test_destination_conflicts_and_stale_notes_stop_before_the_rename(self) -> None:
        source = self.root / "old.md"
        source.write_bytes(b"old")
        destination = self.root / "new.md"
        destination.write_bytes(b"existing")
        link = self.root / "link.md"
        link.write_bytes(b"[link](old.md)")
        outside = self.root / "outside.md"
        outside.write_bytes(b"original")
        versions = self.versions()
        rewrites: list[NoteSnapshot] = [{**versions[0], "content": "[link](new.md)"}]
        with self.assertRaises(FileExistsError):
            self.bridge.commit_move(
                self.workspace, "old.md", "new.md", versions, rewrites
            )
        self.assertEqual(destination.read_bytes(), b"existing")
        destination.unlink()
        versions = self.versions()
        outside.write_bytes(b"changed")
        with self.assertRaisesRegex(NoteConflictError, "outside.md"):
            self.bridge.commit_move(
                self.workspace, "old.md", "new.md", versions, rewrites
            )
        self.assertTrue(source.exists())
        self.assertFalse(destination.exists())
        self.assertEqual(link.read_bytes(), b"[link](old.md)")

    def test_rename_allows_editable_extensions_and_blocks_external(self) -> None:
        (self.root / "old.md").write_bytes(b"old")
        (self.root / "plain.txt").write_bytes(b"plain")
        link = self.root / "link.md"
        link.write_bytes(b"[link](old.md?version=1)")
        with self.assertRaisesRegex(ValueError, r"text and external file types"):
            self.bridge.commit_move(self.workspace, "plain.txt", "plain.pdf", None, [])
        with self.assertRaisesRegex(ValueError, r"text and external file types"):
            self.bridge.commit_move(self.workspace, "old.md", "old.pdf", None, [])
        self.assertEqual(
            self.bridge.commit_move(self.workspace, "old.md", "new.txt", None, []),
            {
                "destination": "new.txt",
                "updated": [],
                "failures": [],
                "history_failures": [],
            },
        )
        self.assertEqual((self.root / "new.txt").read_bytes(), b"old")
        self.assertEqual(
            self.bridge.commit_move(self.workspace, "plain.txt", "plain.md", None, []),
            {
                "destination": "plain.md",
                "updated": [],
                "failures": [],
                "history_failures": [],
            },
        )
        self.assertEqual((self.root / "plain.md").read_bytes(), b"plain")
        self.assertEqual(
            self.bridge.commit_move(self.workspace, "plain.md", "New.MD", None, []),
            {
                "destination": "New.MD",
                "updated": [],
                "failures": [],
                "history_failures": [],
            },
        )
        self.assertEqual((self.root / "New.MD").read_bytes(), b"plain")
        self.assertEqual(link.read_bytes(), b"[link](old.md?version=1)")

    def test_move_link_rewrite_preserves_note_bom(self) -> None:
        (self.root / "old.png").write_bytes(b"image")
        note = self.root / "link.md"
        note.write_bytes(UTF8_BOM + b"[image](old.png)\r\n")
        snapshot = self.bridge.read_note(self.workspace, note.name)
        rewrite: NoteSnapshot = {**snapshot, "content": "[image](new.png)\r\n"}

        result = self.bridge.commit_move(
            self.workspace, "old.png", "new.png", self.versions(), [rewrite]
        )

        self.assertEqual(
            result,
            {
                "destination": "new.png",
                "updated": ["link.md"],
                "failures": [],
                "history_failures": [],
            },
        )
        self.assertEqual(note.read_bytes(), UTF8_BOM + b"[image](new.png)\r\n")

    def test_folder_move_updates_embed_and_link_targets_across_source_folders(
        self,
    ) -> None:
        attachments = self.root / "attachments"
        attachments.mkdir()
        (self.root / "archive").mkdir()
        attachment_names = [
            "çay #1.png",
            "voice #1.mp3",
            "clip #1.mp4",
            "Report #1.pdf",
            "İşlem #1.py",
            "Embedded note.md",
            "Ordinary note.md",
        ]
        for name in attachment_names:
            (attachments / name).write_bytes(b"fixture bytes\n")

        source_paths = ["notes/source.md", "research/deep/source.md"]
        source_prefixes = {source_paths[0]: "../", source_paths[1]: "../../"}
        relative_names = [
            "%C3%A7ay%20%231.png",
            "voice%20%231.mp3",
            "clip%20%231.mp4",
            "Report%20%231.pdf",
            "%C4%B0%C5%9Flem%20%231.py",
            "Embedded%20note.md#section%20one",
            "Ordinary%20note.md",
        ]
        expected_path_by_name = {
            encoded: f"attachments/{name}"
            for encoded, name in zip(relative_names, attachment_names, strict=True)
        }
        contents: dict[str, str] = {}
        for note_path, prefix in source_prefixes.items():
            note = self.root / note_path
            note.parent.mkdir(parents=True, exist_ok=True)
            references = [
                f"![Raster]({prefix}attachments/{relative_names[0]})",
                f"![Audio]({prefix}attachments/{relative_names[1]})",
                f"![Video]({prefix}attachments/{relative_names[2]})",
                f"![PDF]({prefix}attachments/{relative_names[3]})",
                f"![Text]({prefix}attachments/{relative_names[4]})",
                f"![Markdown embed]({prefix}attachments/{relative_names[5]})",
                f"[Ordinary note]({prefix}attachments/{relative_names[6]})",
            ]
            contents[note_path] = "\n".join(references) + "\n"
        (self.root / source_paths[0]).write_bytes(
            contents[source_paths[0]].encode("utf-8")
        )
        (self.root / source_paths[1]).write_bytes(
            UTF8_BOM + contents[source_paths[1]].replace("\n", "\r\n").encode("utf-8")
        )

        for note_path, prefix in source_prefixes.items():
            for encoded_name, expected_target in expected_path_by_name.items():
                href = f"{prefix}attachments/{encoded_name}"
                resolved = self.bridge.resolve_note_link(
                    self.workspace, note_path, href
                )
                self.assertEqual(resolved["path"], expected_target)
        self.assertEqual(
            self.bridge.resolve_note_link(
                self.workspace,
                source_paths[0],
                "../attachments/Embedded%20note.md#section%20one",
            )["fragment"],
            "section one",
        )

        plan_notes = [
            {
                "path": note_path,
                "targets": [
                    f"{prefix}attachments/{encoded_name}"
                    for encoded_name in relative_names
                ],
            }
            for note_path, prefix in source_prefixes.items()
        ]
        replacements = self.bridge.plan_link_targets_batch(
            self.workspace, "attachments", "archive/attachments", plan_notes
        )
        expected_prefixes = {
            source_paths[0]: "../archive/attachments/",
            source_paths[1]: "../../archive/attachments/",
        }
        expected_replacements = [
            f"{expected_prefixes[note_path]}{encoded_name}"
            for note_path in source_paths
            for encoded_name in relative_names
        ]
        self.assertEqual(
            [target for group in replacements for target in group],
            expected_replacements,
        )

        note_snapshots = {
            path: self.bridge.read_note(self.workspace, path) for path in source_paths
        }
        rewrites: list[NoteSnapshot] = []
        for note_path, targets, new_targets in zip(
            source_paths,
            (plan["targets"] for plan in plan_notes),
            replacements,
            strict=True,
        ):
            updated_content = note_snapshots[note_path]["content"]
            for old_target, new_target in zip(targets, new_targets, strict=True):
                self.assertIsNotNone(new_target)
                updated_content = updated_content.replace(
                    f"]({old_target})", f"]({new_target})"
                )
            rewrites.append({**note_snapshots[note_path], "content": updated_content})

        result = self.bridge.commit_move(
            self.workspace,
            "attachments",
            "archive/attachments",
            self.versions(),
            rewrites,
        )

        self.assertEqual(result["updated"], source_paths)
        self.assertEqual(result["failures"], [])
        self.assertEqual(result["history_failures"], [])
        self.assertFalse(attachments.exists())
        self.assertEqual(
            self.bridge.read_note(self.workspace, source_paths[0])["content"],
            contents[source_paths[0]].replace(
                "../attachments/", "../archive/attachments/"
            ),
        )
        moved_second = (self.root / source_paths[1]).read_bytes()
        self.assertEqual(
            moved_second,
            UTF8_BOM
            + contents[source_paths[1]]
            .replace("\n", "\r\n")
            .replace("../../attachments/", "../../archive/attachments/")
            .encode("utf-8"),
        )
        self.assertTrue((self.root / "archive/attachments/Embedded note.md").is_file())
        self.assertTrue((self.root / "archive/attachments/Report #1.pdf").is_file())

        self.bridge.rebuild_backlink_index(self.workspace)
        self.assertTrue(self.bridge._index.wait_until_ready())
        embedded_backlinks = self.bridge.get_backlinks(
            self.workspace, "archive/attachments/Embedded note.md"
        )
        self.assertEqual(
            {item["source"] for item in embedded_backlinks}, set(source_paths)
        )
        ordinary_backlinks = self.bridge.get_backlinks(
            self.workspace, "archive/attachments/Ordinary note.md"
        )
        self.assertEqual(
            {item["source"] for item in ordinary_backlinks}, set(source_paths)
        )

    def test_failure_after_rename_reports_the_note_and_continues(self) -> None:
        (self.root / "old.png").write_bytes(b"image")
        (self.root / "a.md").write_bytes(b"[image](old.png)")
        (self.root / "b.md").write_bytes(b"[image](old.png)")
        versions = self.versions()
        rewrites: list[NoteSnapshot] = [
            {**version, "content": "[image](new.png)"} for version in versions
        ]

        def save_with_external_edit(
            root: Path,
            path: str,
            content: str,
            version: str,
            has_bom: bool,
            *,
            history: LocalHistoryStore | None = None,
            history_reason: HistoryReason = "save",
        ) -> NoteSnapshot:
            if path == "a.md":
                (root / path).write_bytes(b"external edit")
            return save_note(
                root,
                path,
                content,
                version,
                has_bom,
                history=history,
                history_reason=history_reason,
            )

        with patch("backend.services.workspace_ops.save_note", side_effect=save_with_external_edit):
            result = self.bridge.commit_move(
                self.workspace, "old.png", "new.png", versions, rewrites
            )

        self.assertEqual(
            result,
            {
                "destination": "new.png",
                "updated": ["b.md"],
                "failures": [{"path": "a.md", "error": "Note changed on disk"}],
                "history_failures": [],
            },
        )
        self.assertEqual((self.root / "new.png").read_bytes(), b"image")
        self.assertEqual((self.root / "a.md").read_bytes(), b"external edit")
        self.assertEqual((self.root / "b.md").read_bytes(), b"[image](new.png)")


class FileTreeTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name).resolve()
        self.tree = FileTree(self.root, lambda: None)
        self.addCleanup(self.temp.cleanup)
        self.addCleanup(self.tree.close)

    def test_lazy_load_cache_and_boundaries(self) -> None:
        (self.root / "nested").mkdir()
        (self.root / "nested" / "file.md").write_text("hello")
        self.tree.set_visible("", True)
        wait_until(lambda: directory(self.tree, "")["items"] is not None)
        self.assertEqual([d["path"] for d in self.tree.snapshot()["directories"]], [""])
        self.tree.set_visible("nested", True)
        wait_until(lambda: directory(self.tree, "nested")["items"] is not None)
        self.tree.set_visible("nested", False)
        items = directory(self.tree, "nested")["items"] or []
        self.assertEqual(items[0]["name"], "file.md")
        with self.assertRaises(ValueError):
            self.tree.set_visible("../outside", True)

    def test_create_note_and_folder_without_overwriting(self) -> None:
        app_data = Path(self.enterContext(tempfile.TemporaryDirectory()))
        bridge = Bridge(
            index_directory=app_data / "indexes",
            recovery_directory=app_data,
        )
        self.addCleanup(bridge._close)
        workspace = bridge.open_workspace(str(self.root))["workspace_id"]
        self.assertEqual(bridge.create_directory(workspace, "", "Notes"), "Notes")
        self.assertEqual(bridge.create_note(workspace, "Notes", "Günlük"), "Notes/Günlük.md")
        self.assertEqual(bridge.create_note(workspace, "Notes", "other.MD"), "Notes/other.MD")
        existing = self.root / "Notes" / "Günlük.md"
        existing.write_text("keep", encoding="utf-8")
        with self.assertRaises(FileExistsError):
            bridge.create_note(workspace, "Notes", "Günlük")
        with self.assertRaises(FileExistsError):
            bridge.create_directory(workspace, "", "Notes")
        self.assertEqual(existing.read_text(encoding="utf-8"), "keep")
        with self.assertRaises(ValueError):
            bridge.create_note("old", "", "stale")

    def test_plan_link_targets_checks_workspace_without_changing_files(self) -> None:
        app_data = Path(self.enterContext(tempfile.TemporaryDirectory()))
        bridge = Bridge(
            index_directory=app_data / "indexes",
            recovery_directory=app_data,
        )
        self.addCleanup(bridge._close)
        workspace = bridge.open_workspace(str(self.root))["workspace_id"]
        note = self.root / "note.md"
        note.write_text("[link](old.md)", encoding="utf-8")
        self.assertEqual(
            bridge.plan_link_targets(workspace, "note.md", "old.md", "new.md", ["old.md"]),
            ["new.md"],
        )
        self.assertEqual(note.read_text(encoding="utf-8"), "[link](old.md)")
        paths = bridge.list_plan_notes(workspace)
        batch = bridge.read_plan_notes(workspace, paths, 0, 1000, 10)
        self.assertEqual(batch["notes"][0]["path"], "note.md")
        self.assertEqual(
            bridge.plan_link_targets_batch(workspace, "old.md", "new.md", [{"path": "note.md", "targets": ["old.md"]}]),
            [["new.md"]],
        )
        with self.assertRaises(ValueError):
            bridge.plan_link_targets("stale", "note.md", "old.md", "new.md", ["old.md"])
        with self.assertRaises(ValueError):
            bridge.read_plan_notes("stale", paths, 0, 1000, 10)

    def test_create_rejects_invalid_names_and_outside_directory(self) -> None:
        for name in ("", "..", " ", "CON", "bad/name", "bad\\name", "bad?.txt", "end."):
            with self.subTest(name=name), self.assertRaises(ValueError):
                self.tree.create_entry("", name, False)
        with self.assertRaises(ValueError):
            self.tree.create_entry("../outside", "note.md", False)
        with self.assertRaises(FileNotFoundError):
            self.tree.create_entry("missing", "note.md", False)

    def test_created_entry_refreshes_visible_tree(self) -> None:
        self.tree.set_visible("", True)
        wait_until(lambda: directory(self.tree, "")["items"] == [])
        self.tree.create_entry("", "new.md", False)
        wait_until(lambda: any(i["name"] == "new.md" for i in (directory(self.tree, "")["items"] or [])))

    @unittest.skipUnless(os.name == "nt", "Windows rename semantics")
    def test_move_entry_preserves_existing_files_and_workspace_boundary(self) -> None:
        (self.root / "source").mkdir()
        (self.root / "target").mkdir()
        (self.root / "source" / "note.md").write_text("original", encoding="utf-8")
        (self.root / "target" / "note.md").write_text("keep", encoding="utf-8")
        with self.assertRaises(FileExistsError):
            self.tree.move_entry("source/note.md", "target/note.md")
        self.assertEqual((self.root / "target" / "note.md").read_text(), "keep")
        with self.assertRaises(ValueError):
            self.tree.move_entry("source", "source/child")
        with self.assertRaises(ValueError):
            self.tree.move_entry("source", "../outside")
        with self.assertRaises(ValueError):
            self.tree.move_entry("", "target/root")
        self.assertEqual(self.tree.move_entry("source/note.md", "target/moved.md"), "target/moved.md")
        self.assertEqual((self.root / "target" / "moved.md").read_text(), "original")
        (self.root / "source" / "child").mkdir()
        (self.root / "source" / "child" / "inside.md").write_text("nested", encoding="utf-8")
        self.tree.move_entry("source", "target/source")
        self.assertEqual((self.root / "target" / "source" / "child" / "inside.md").read_text(), "nested")

    @unittest.skipUnless(os.name == "nt", "Windows rename semantics")
    def test_move_directory_case_and_remove_stale_cached_descendants(self) -> None:
        (self.root / "docs" / "nested").mkdir(parents=True)
        self.tree.set_visible("docs", True)
        self.tree.set_visible("docs/nested", True)
        wait_until(lambda: directory(self.tree, "docs/nested")["items"] is not None)
        self.assertEqual(self.tree.move_entry("docs", "Docs"), "Docs")
        self.assertEqual([p.name for p in self.root.iterdir()], ["Docs"])
        self.assertFalse(any(d["path"].lower().startswith("docs") for d in self.tree.snapshot()["directories"]))
        self.tree.set_visible("Docs", True)
        self.tree.set_visible("Docs/nested", True)
        wait_until(lambda: directory(self.tree, "Docs/nested")["items"] is not None)
        self.tree.move_entry("Docs", "archive")
        self.assertFalse(any(d["path"].lower().startswith("docs") for d in self.tree.snapshot()["directories"]))

    @unittest.skipUnless(os.name == "nt", "Windows rename semantics")
    def test_move_discards_an_inflight_scan_for_old_directory(self) -> None:
        (self.root / "old").mkdir()
        started, release, finished = threading.Event(), threading.Event(), threading.Event()
        real_scan = scan_dir

        def delayed_scan(
            path: Path,
            include_modified: bool = False,
            *,
            ignore: WorkspaceIgnore | None = None,
            relative_directory: str = "",
        ) -> list[FileTreeItem]:
            if path.name == "old":
                started.set()
                release.wait(5)
            try:
                return real_scan(
                    path,
                    include_modified,
                    ignore=ignore,
                    relative_directory=relative_directory,
                )
            finally:
                finished.set()

        with patch("backend.services.filesystem.scan_dir", side_effect=delayed_scan):
            self.tree.set_visible("old", True)
            self.assertTrue(started.wait(5))
            try:
                self.tree.move_entry("old", "new")
            finally:
                release.set()
            self.assertTrue(finished.wait(5))
            wait_until(lambda: not any(d["path"] == "old" for d in self.tree.snapshot()["directories"]))

    def test_watcher_create_rename_delete_and_sort(self) -> None:
        self.tree.set_visible("", True)
        wait_until(lambda: directory(self.tree, "")["items"] is not None)
        first = self.root / "z.md"
        first.write_text("one")
        wait_until(
            lambda: any(
                i["name"] == "z.md" for i in (directory(self.tree, "")["items"] or [])
            )
        )
        first.rename(self.root / "a.md")
        wait_until(
            lambda: (
                [i["name"] for i in (directory(self.tree, "")["items"] or [])]
                == ["a.md"]
            )
        )
        self.tree.set_sort("modified")
        wait_until(
            lambda: (
                not directory(self.tree, "")["stale"]
                and any(
                    i["modified_time"] is not None
                    for i in (directory(self.tree, "")["items"] or [])
                )
            )
        )
        (self.root / "a.md").unlink()
        wait_until(lambda: directory(self.tree, "")["items"] == [])

    def test_changes_during_scan_are_rescanned(self) -> None:
        started, release = threading.Event(), threading.Event()
        calls: list[Path] = []

        def delayed(
            path: Path,
            include_modified: bool = False,
            *,
            ignore: WorkspaceIgnore | None = None,
            relative_directory: str = "",
        ) -> list[FileTreeItem]:
            calls.append(path)
            if len(calls) == 1:
                started.set()
                release.wait(3)
            return scan_dir(
                path,
                include_modified,
                ignore=ignore,
                relative_directory=relative_directory,
            )

        with patch("backend.services.filesystem.scan_dir", side_effect=delayed):
            self.tree.set_visible("", True)
            self.assertTrue(started.wait(3))
            self.tree.path_changed(self.root / "new.md")
            release.set()
            wait_until(
                lambda: len(calls) >= 2 and not directory(self.tree, "")["stale"]
            )

    def test_watcher_failure_and_refresh(self) -> None:
        self.tree.set_visible("", True)
        wait_until(lambda: directory(self.tree, "")["items"] is not None)
        self.tree.invalidate_all("events lost")
        self.assertEqual(self.tree.snapshot()["watcher_error"], "events lost")
        wait_until(lambda: not directory(self.tree, "")["stale"])

    def test_deleted_workspace_root_reports_clear_error(self) -> None:
        import shutil
        with tempfile.TemporaryDirectory() as parent:
            disposable_root = Path(parent) / "vault"
            disposable_root.mkdir()
            (disposable_root / "a.md").write_text("hello", encoding="utf-8")
            tree = FileTree(disposable_root, notify=lambda: None)
            try:
                tree.set_visible("", True)
                wait_until(lambda: directory(tree, "")["items"] is not None)
                shutil.rmtree(disposable_root)
                wait_until(
                    lambda: tree.snapshot()["watcher_error"] is not None,
                    timeout=5.0,
                )
                error = tree.snapshot()["watcher_error"] or ""
                self.assertIn("Workspace folder is missing or was deleted", error)
                tree.refresh("")
                wait_until(lambda: directory(tree, "")["error"] is not None)
            finally:
                tree.close()

    def test_missing_directory_reports_error_and_retries(self) -> None:
        self.tree.set_visible("missing", True)
        wait_until(lambda: directory(self.tree, "missing")["error"] is not None)
        (self.root / "missing").mkdir()
        self.tree.refresh("missing")
        wait_until(lambda: directory(self.tree, "missing")["items"] == [])

    def test_closed_folder_updates_after_delay(self) -> None:
        (self.root / "folder").mkdir()
        with patch("backend.services.filesystem.CLOSED_DELAY", 0.1):
            self.tree.set_visible("folder", True)
            wait_until(lambda: directory(self.tree, "folder")["items"] == [])
            self.tree.set_visible("folder", False)
            (self.root / "folder" / "added.md").write_text("content")
            wait_until(
                lambda: any(
                    item["name"] == "added.md"
                    for item in (directory(self.tree, "folder")["items"] or [])
                )
            )

    def test_bridge_rejects_previous_workspace(self) -> None:
        app_data = Path(self.enterContext(tempfile.TemporaryDirectory()))
        bridge = Bridge(
            index_directory=app_data / "indexes",
            recovery_directory=app_data,
        )
        self.addCleanup(bridge._close)
        first = bridge.open_workspace(str(self.root))["workspace_id"]
        other = self.root / "other"
        other.mkdir()
        second = bridge.open_workspace(str(other))["workspace_id"]
        self.assertNotEqual(first, second)
        with self.assertRaises(ValueError):
            bridge.get_tree(first)

    def test_visible_scan_precedes_queued_closed_scan(self) -> None:
        for name in ("busy1", "busy2", "closed", "open"):
            (self.root / name).mkdir()
        release = threading.Event()
        started: list[str] = []
        lock = threading.Lock()

        def delayed(
            path: Path,
            include_modified: bool = False,
            *,
            ignore: WorkspaceIgnore | None = None,
            relative_directory: str = "",
        ) -> list[FileTreeItem]:
            with lock:
                started.append(path.name)
            if path.name.startswith("busy"):
                release.wait(5)
            return scan_dir(
                path,
                include_modified,
                ignore=ignore,
                relative_directory=relative_directory,
            )

        with patch("backend.services.filesystem.scan_dir", side_effect=delayed):
            self.tree.set_visible("busy1", True)
            self.tree.set_visible("busy2", True)
            try:
                wait_until(lambda: len(started) == 2)
                with self.tree._condition:
                    self.tree.set_visible("closed", True)
                    self.tree.set_visible("closed", False)
                    self.tree.set_visible("open", True)
                release.set()
                wait_until(lambda: len(started) == 4)
                self.assertEqual(started[2], "open")
            finally:
                release.set()

    def test_snapshot_reuses_sorted_items_until_sort_or_items_change(self) -> None:
        from backend.services.filesystem import sort_items as real_sort

        (self.root / "b.md").write_text("b", encoding="utf-8")
        (self.root / "a.md").write_text("a", encoding="utf-8")
        self.tree.set_visible("", True)
        wait_until(lambda: any(d["path"] == "" and d["items"] is not None for d in self.tree.snapshot()["directories"]))

        with patch("backend.services.filesystem.sort_items", wraps=real_sort) as spy:
            first = self.tree.snapshot()
            second = self.tree.snapshot()
            self.assertEqual(spy.call_count, 0)
            self.assertEqual(
                [item["name"] for item in first["directories"][0]["items"] or []],
                ["a.md", "b.md"],
            )
            self.assertEqual(
                [item["name"] for item in second["directories"][0]["items"] or []],
                ["a.md", "b.md"],
            )

            self.tree.set_sort("alphabetic_desc")
            desc = self.tree.snapshot()
            self.assertEqual(spy.call_count, 1)
            self.assertEqual(
                [item["name"] for item in desc["directories"][0]["items"] or []],
                ["b.md", "a.md"],
            )


if __name__ == "__main__":
    unittest.main()
