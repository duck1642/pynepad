"""Exercise saved Markdown link indexing and workspace reconciliation."""

import hashlib
import os
import sqlite3
import stat
import sys
import tempfile
import threading
import types
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from backend.app.bridge import Bridge
from backend.modules.notes import UTF8_BOM
from backend.services.index_queries import (
    query_backlinks,
    query_metadata,
    query_metadata_facets,
    query_outgoing,
    query_unresolved,
)
from backend.services.index_schema import (
    INDEX_SCHEMA_VERSION,
    IndexStatus,
    build_link_excerpt,
    create_schema,
    empty_metadata_query,
    escape_like,
)
from backend.services.indexing import WorkspaceIndex


class WorkspaceIndexTests(unittest.TestCase):
    def setUp(self) -> None:
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.database_directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.database_directory.cleanup)
        self.root = Path(self.directory.name).resolve()
        self.hidden: set[str] = set()
        self.statuses: list[IndexStatus] = []
        self.database_path = Path(self.database_directory.name) / "links.sqlite3"
        self.index = self._new_index()
        self.addCleanup(self.index.close)

    def _is_hidden(self, relative: str, _is_directory: bool) -> bool:
        return any(
            relative == hidden or relative.startswith(hidden + "/")
            for hidden in self.hidden
        )

    def _new_index(self) -> WorkspaceIndex:
        return WorkspaceIndex(
            self.root,
            self.database_path,
            self._is_hidden,
            self.statuses.append,
        )

    def _start(self) -> None:
        self.index.start()
        self.assertTrue(self.index.wait_until_ready())

    def test_unreadable_note_does_not_disable_backlinks(self) -> None:
        (self.root / "target.md").touch()
        for name in ("good.md", "busy.md"):
            (self.root / name).write_text("[Target](target.md)", encoding="utf-8")
        read_bytes = Path.read_bytes

        def read_note(path: Path) -> bytes:
            if path.name == "busy.md":
                raise PermissionError("File is busy")
            return read_bytes(path)

        with patch.object(Path, "read_bytes", read_note):
            self._start()
            self.index.recheck_path("busy.md")
            self.assertTrue(self.index.wait_until_ready())
            self.assertEqual(
                [link["source"] for link in self.index.backlinks("target.md")],
                ["good.md"],
            )
        self.index.recheck_path("busy.md")
        self.assertTrue(self.index.wait_until_ready())
        self.assertEqual(len(self.index.backlinks("target.md")), 2)

    def test_warm_reconcile_skips_unchanged_reads_and_rebuild_rehashes(self) -> None:
        note = self.root / "note.md"
        original = b"# Note\n[Old](old.md)\n"
        note.write_bytes(original)
        self._start()
        self.assertEqual([item["target"] for item in self.index.outgoing("note.md")], ["old.md"])

        orig_read = Path.read_bytes
        reads: list[str] = []

        def spy_read(path: Path) -> bytes:
            if path == note:
                reads.append(path.name)
            return orig_read(path)

        with patch.object(Path, "read_bytes", spy_read):
            self.index.reconcile(rebuild=False)
            self.assertTrue(self.index.wait_until_ready())
        self.assertEqual(reads, [])

        # Same byte length and preserved mtime_ns: warm reconcile skips, rebuild detects.
        st = note.stat()
        replaced = b"# Note\n[New](new.md)\n"
        self.assertEqual(len(replaced), len(original))
        note.write_bytes(replaced)
        os.utime(note, ns=(st.st_atime_ns, st.st_mtime_ns))

        self.index.reconcile(rebuild=False)
        self.assertTrue(self.index.wait_until_ready())
        self.assertEqual([item["target"] for item in self.index.outgoing("note.md")], ["old.md"])

        self.index.reconcile(rebuild=True)
        self.assertTrue(self.index.wait_until_ready())
        self.assertEqual([item["target"] for item in self.index.outgoing("note.md")], ["new.md"])

        # Same byte length with bumped mtime_ns: warm reconcile reindexes.
        replaced2 = b"# Note\n[Two](two.md)\n"
        self.assertEqual(len(replaced2), len(replaced))
        note.write_bytes(replaced2)
        os.utime(note, ns=(st.st_atime_ns, st.st_mtime_ns + 1_000_000_000))
        self.index.reconcile(rebuild=False)
        self.assertTrue(self.index.wait_until_ready())
        self.assertEqual([item["target"] for item in self.index.outgoing("note.md")], ["two.md"])

    def test_extracts_note_links_with_ranges_and_resolves_once(self) -> None:
        (self.root / "Team Plan.md").write_text("Target", encoding="utf-8")
        (self.root / "legacy&amp;name.md").write_text("Target", encoding="utf-8")
        content = (
            "🙂 [inline](Team%20Plan.md#Launch%20Notes)\r\n"
            "[reference][project]\r\n"
            "![image](image.md)\r\n"
            "`[inline code](fake.md)`\r\n"
            "```markdown\r\n[code block](fake.md)\r\n```\r\n"
            "[entity](legacy&amp;amp;name.md)\r\n"
            "[website](https://example.com/note.md)\r\n"
            "\r\n"
            "[project]: Missing.md#Part%20Two\r\n"
        )
        (self.root / "source.md").write_bytes(UTF8_BOM + content.encode("utf-8"))

        self._start()

        outgoing = self.index.outgoing("source.md")
        self.assertEqual(len(outgoing), 4)
        self.assertEqual(
            [(item["target"], item["line"], item["resolved"]) for item in outgoing],
            [
                ("Team Plan.md", 1, True),
                ("Missing.md", 2, False),
                ("image.md", 3, False),
                ("legacy&amp;name.md", 8, True),
            ],
        )
        self.assertEqual(outgoing[0]["fragment"], "Launch Notes")
        self.assertEqual(outgoing[1]["fragment"], "Part Two")
        self.assertEqual(outgoing[0]["column"], 4)
        self.assertEqual(outgoing[0]["byte_start"], 5)
        self.assertEqual(
            [item["target"] for item in self.index.unresolved()],
            ["Missing.md", "image.md"],
        )
        self.assertEqual(self.index.backlinks("Team Plan.md")[0]["source"], "source.md")
        self.assertEqual(self.statuses[0]["state"], "scanning")
        self.assertEqual(self.statuses[-1]["state"], "ready")

    def test_line_starts_and_reconcile_link_resolution_edges(self) -> None:
        self.assertEqual(WorkspaceIndex._line_starts(b""), [0])
        self.assertEqual(WorkspaceIndex._line_starts(b"abc"), [0])
        self.assertEqual(WorkspaceIndex._line_starts(b"a\nb\n"), [0, 2, 4])
        self.assertEqual(WorkspaceIndex._line_starts(b"a\r\nb\r\nc"), [0, 3, 6])

        folder = self.root / "area" / "group"
        folder.mkdir(parents=True)
        (self.root / "Hub.md").write_text("# Hub\n", encoding="utf-8")
        (folder / "note.md").write_text("# Note\n", encoding="utf-8")
        (self.root / "other.md").write_text("# Other\n", encoding="utf-8")

        known_dirs = {"", "area", "area/group"}
        known_notes = {
            self.index._path_key("Hub.md"): "Hub.md",
            self.index._path_key("area/group/note.md"): "area/group/note.md",
            self.index._path_key("other.md"): "other.md",
        }
        # Self-link keeps relative path and unquotes fragment.
        self.assertEqual(
            self.index._resolve_link_for_reconcile(
                "area/group/note.md", "#Sec%201", known_notes, known_dirs
            ),
            ("area/group/note.md", "Sec 1"),
        )
        # Valid parent traversal resolves through known_notes with canonical spelling.
        self.assertEqual(
            self.index._resolve_link_for_reconcile(
                "area/group/note.md", "../../Hub.md#Top", known_notes, known_dirs
            ),
            ("Hub.md", "Top"),
        )
        # Escaping workspace still raises ValueError via fallback.
        with self.assertRaises(ValueError):
            self.index._resolve_link_for_reconcile(
                "area/group/note.md", "../../../outside.md", known_notes, known_dirs
            )
        # Unknown intermediate dir before `..` falls back cleanly to resolve_note_link.
        self.assertEqual(
            self.index._resolve_link_for_reconcile(
                "area/group/note.md", "../../unknown/../other.md", known_notes, known_dirs
            ),
            ("other.md", ""),
        )

    def test_markdown_note_embeds_create_backlinks_without_indexing_binary_assets(
        self,
    ) -> None:
        notes = self.root / "notes"
        notes.mkdir()
        (notes / "çay #1.md").write_text("# Embedded note\n", encoding="utf-8")
        (notes / "ordinary.md").write_text("# Ordinary note\n", encoding="utf-8")
        images = self.root / "images"
        images.mkdir()
        (images / "photo.png").write_bytes(b"fixture")
        source = self.root / "source.md"
        source.write_text(
            "![Embedded note](notes/%C3%A7ay%20%231.md)\n"
            "[Ordinary link](notes/ordinary.md)\n"
            "![Binary image](images/photo.png)\n"
            "![Outer [inner link](notes/ordinary.md)](notes/%C3%A7ay%20%231.md)\n",
            encoding="utf-8",
        )

        self._start()

        outgoing = self.index.outgoing("source.md")
        self.assertCountEqual(
            [(item["target"], item["line"]) for item in outgoing],
            [
                ("notes/çay #1.md", 1),
                ("notes/ordinary.md", 2),
                ("notes/ordinary.md", 4),
                ("notes/çay #1.md", 4),
            ],
        )
        source_bytes = source.read_bytes()
        for item in outgoing:
            with self.subTest(destination=item["destination"]):
                source_range = source_bytes[item["byte_start"] : item["byte_end"]]
                self.assertIn(item["destination"].encode("utf-8"), source_range)
        embedded_backlinks = self.index.backlinks("notes/çay #1.md")
        self.assertEqual(len(embedded_backlinks), 2)
        self.assertEqual({item["source"] for item in embedded_backlinks}, {"source.md"})
        ordinary_backlinks = self.index.backlinks("notes/ordinary.md")
        self.assertEqual(len(ordinary_backlinks), 2)
        self.assertEqual({item["source"] for item in ordinary_backlinks}, {"source.md"})

    def test_changed_targets_and_source_saves_update_results(self) -> None:
        source = self.root / "source.md"
        source.write_text("[missing](Missing.md#part)\n", encoding="utf-8")
        self._start()
        self.assertEqual(len(self.index.unresolved()), 1)

        (self.root / "Missing.md").write_text("Now exists", encoding="utf-8")
        self.index.recheck_path("Missing.md")
        self.assertTrue(self.index.wait_until_ready())
        self.assertEqual(self.index.unresolved(), [])
        self.assertEqual(self.index.backlinks("Missing.md")[0]["fragment"], "part")

        (self.root / "Missing.md").rename(self.root / "Renamed.md")
        self.index.recheck_path("Missing.md")
        self.index.recheck_path("Renamed.md")
        self.assertTrue(self.index.wait_until_ready())
        self.assertFalse(self.index.outgoing("source.md")[0]["resolved"])
        self.assertEqual(self.index.unresolved()[0]["target"], "Missing.md")
        self.assertEqual(self.index.backlinks("Renamed.md"), [])

        source.write_text("No links remain\n", encoding="utf-8")
        self.index.recheck_path("source.md")
        self.assertTrue(self.index.wait_until_ready())
        self.assertEqual(self.index.outgoing("source.md"), [])
        self.assertEqual(self.index.backlinks("Missing.md"), [])

    def test_results_stay_empty_until_initial_scan_is_ready(self) -> None:
        (self.root / "source.md").write_text("[target](Target.md)\n", encoding="utf-8")
        (self.root / "Target.md").write_text("Target", encoding="utf-8")
        entered = threading.Event()
        resume = threading.Event()

        def pause_on_source(relative: str, _is_directory: bool) -> bool:
            if relative == "source.md":
                entered.set()
                resume.wait(timeout=5)
            return False

        index = WorkspaceIndex(
            self.root,
            self.database_path,
            pause_on_source,
        )
        self.addCleanup(index.close)
        self.addCleanup(resume.set)
        index.start()
        self.assertTrue(entered.wait(timeout=5))
        self.assertEqual(index.status()["state"], "scanning")
        self.assertEqual(index.outgoing("source.md"), [])
        self.assertEqual(index.backlinks("Target.md"), [])

        resume.set()
        self.assertTrue(index.wait_until_ready())
        self.assertEqual(len(index.outgoing("source.md")), 1)

    def test_hidden_sources_and_targets_are_suppressed(self) -> None:
        (self.root / "visible.md").write_text(
            "[secret](Archive/secret.md)\n[missing](Archive/missing.md)\n",
            encoding="utf-8",
        )
        (self.root / "Archive").mkdir()
        (self.root / "Archive" / "secret.md").write_text("Secret", encoding="utf-8")
        (self.root / "Archive" / "source.md").write_text(
            "[visible](../visible.md)\n", encoding="utf-8"
        )
        self._start()

        self.hidden.add("Archive")
        self.index.reconcile()
        self.assertTrue(self.index.wait_until_ready())
        self.assertEqual(self.index.outgoing("visible.md"), [])
        self.assertEqual(self.index.unresolved(), [])
        self.assertEqual(self.index.backlinks("visible.md"), [])

        self.hidden.clear()
        self.index.reconcile()
        self.assertTrue(self.index.wait_until_ready())
        self.assertEqual(
            self.index.outgoing("Archive/source.md")[0]["target"], "visible.md"
        )
        self.assertEqual(len(self.index.backlinks("visible.md")), 1)

    def test_backlinks_batch_source_checks_and_skip_deleted_sources(self) -> None:
        (self.root / "target.md").write_text("Target", encoding="utf-8")
        source_directory = self.root / "notes"
        source_directory.mkdir()
        source_paths: list[Path] = []
        for number in range(20):
            source = source_directory / f"source-{number:02d}.md"
            source.write_text("[target](../target.md)\n", encoding="utf-8")
            source_paths.append(source)
        self._start()

        checked_paths: list[str] = []
        original_absolute_path = self.index._absolute_path

        def count_absolute_path(relative: str) -> Path:
            checked_paths.append(relative)
            return original_absolute_path(relative)

        with patch.object(self.index, "_absolute_path", count_absolute_path):
            backlinks = self.index.backlinks("target.md")

        self.assertEqual(len(backlinks), len(source_paths))
        self.assertEqual(checked_paths.count("notes"), 1)
        self.assertEqual(checked_paths.count("target.md"), 2)

        source_paths[0].unlink()
        backlinks = self.index.backlinks("target.md")
        self.assertEqual(len(backlinks), len(source_paths) - 1)
        self.assertNotIn("notes/source-00.md", {link["source"] for link in backlinks})

    def test_backlinks_skip_sources_replaced_with_symlinks(self) -> None:
        (self.root / "target.md").write_text("Target", encoding="utf-8")
        source = self.root / "source.md"
        source.write_text("[target](target.md)\n", encoding="utf-8")
        self._start()
        source.unlink()
        try:
            source.symlink_to(self.root / "target.md")
        except OSError as error:
            self.skipTest(f"Symlink creation is unavailable: {error}")

        self.assertEqual(self.index.backlinks("target.md"), [])

    def test_backlinks_reject_symlink_and_reparse_source_entries(self) -> None:
        (self.root / "target.md").write_text("Target", encoding="utf-8")
        source_directory = self.root / "notes"
        source_directory.mkdir()
        regular_sources = [f"source-{number:02d}.md" for number in range(6)]
        for name in ("linked.md", "junction.md", *regular_sources):
            (source_directory / name).write_text(
                "[target](../target.md)\n", encoding="utf-8"
            )
        self._start()

        class FakeEntry:
            def __init__(self, name: str, mode: int, attributes: int) -> None:
                self.name = name
                self._info = SimpleNamespace(
                    st_mode=mode,
                    st_file_attributes=attributes,
                )

            def stat(self, *, follow_symlinks: bool) -> SimpleNamespace:
                if follow_symlinks:
                    raise AssertionError("Source metadata must not follow links")
                return self._info

        class FakeScan:
            def __enter__(self) -> list[FakeEntry]:
                return [
                    FakeEntry("linked.md", stat.S_IFLNK, 0x400),
                    FakeEntry("junction.md", stat.S_IFREG, 0x400),
                    *(
                        FakeEntry(name, stat.S_IFREG, 0)
                        for name in regular_sources
                    ),
                ]

            def __exit__(self, *_args: object) -> bool:
                return False

        with patch("backend.services.indexing.os.scandir", return_value=FakeScan()):
            backlinks = self.index.backlinks("target.md")

        self.assertEqual(
            {link["source"] for link in backlinks},
            {f"notes/{name}" for name in regular_sources},
        )

    def test_backlinks_discard_a_folder_changed_during_scan(self) -> None:
        (self.root / "target.md").write_text("Target", encoding="utf-8")
        source_directory = self.root / "notes"
        source_directory.mkdir()
        for number in range(8):
            (source_directory / f"source-{number:02d}.md").write_text(
                "[target](../target.md)\n", encoding="utf-8"
            )
        self._start()
        real_scandir = os.scandir
        moved_directory = self.root / "notes-moved"
        scans = 0

        class MoveAfterScan:
            def __init__(self, path: Path) -> None:
                self._scan = real_scandir(path)

            def __enter__(self):
                return self._scan.__enter__()

            def __exit__(self, *args: object) -> bool:
                nonlocal scans
                result = self._scan.__exit__(*args)
                source_directory.rename(moved_directory)
                scans += 1
                return result

        def scan_and_move(path: str | bytes | os.PathLike[str]) -> MoveAfterScan:
            return MoveAfterScan(Path(path))

        with patch("backend.services.indexing.os.scandir", scan_and_move):
            backlinks = self.index.backlinks("target.md")

        self.assertEqual(scans, 1)
        self.assertEqual(backlinks, [])

    def test_backlinks_fall_back_when_parent_scan_fails_or_reaches_limit(self) -> None:
        (self.root / "target.md").write_text("Target", encoding="utf-8")
        source_directory = self.root / "notes"
        source_directory.mkdir()
        source_names = [f"source-{number:02d}.md" for number in range(8)]
        for name in source_names:
            (source_directory / name).write_text(
                "[target](../target.md)\n", encoding="utf-8"
            )
        self._start()

        class Entry:
            def __init__(self, name: str) -> None:
                self.name = name

            def stat(self, *, follow_symlinks: bool) -> SimpleNamespace:
                if follow_symlinks:
                    raise AssertionError("Source metadata must not follow links")
                return SimpleNamespace(st_mode=stat.S_IFREG, st_file_attributes=0)

        class Scan:
            def __init__(self, entries: list[Entry]) -> None:
                self.entries = entries

            def __enter__(self) -> list[Entry]:
                return self.entries

            def __exit__(self, *_args: object) -> bool:
                return False

        long_scan = Scan(
            [Entry(f"unrelated-{number:03d}.md") for number in range(128)]
            + [Entry(name) for name in source_names]
        )
        with patch(
            "backend.services.indexing.os.scandir", return_value=long_scan
        ) as scan:
            self.assertEqual(len(self.index.backlinks("target.md")), 8)
        self.assertEqual(scan.call_count, 1)

        with patch(
            "backend.services.indexing.os.scandir",
            side_effect=PermissionError("Synthetic directory scan failure"),
        ) as failed_scan:
            self.assertEqual(len(self.index.backlinks("target.md")), 8)
        self.assertEqual(failed_scan.call_count, 1)

    def test_reopen_reconciles_saved_files_and_rebuild_is_explicit(self) -> None:
        source = self.root / "source.md"
        source.write_text("[old](Old.md)\n", encoding="utf-8")
        (self.root / "Old.md").write_text("Old", encoding="utf-8")
        self._start()
        self.index.close()

        source.write_text("[new](New.md)\n", encoding="utf-8")
        (self.root / "New.md").write_text("New", encoding="utf-8")
        reopened = self._new_index()
        self.addCleanup(reopened.close)
        self.index = reopened
        self._start()
        self.assertEqual(self.index.outgoing("source.md")[0]["target"], "New.md")

        connection = sqlite3.connect(self.database_path)
        try:
            connection.execute("DELETE FROM links")
            connection.commit()
        finally:
            connection.close()
        self.index.reconcile(rebuild=True)
        self.assertTrue(self.index.wait_until_ready())
        self.assertEqual(self.index.outgoing("source.md")[0]["target"], "New.md")

    def test_frontmatter_extracts_valid_yaml_string_links_only(self) -> None:
        for name in (
            "Plain.md",
            "Single.md",
            "Double.md",
            "Second.md",
            "List.md",
            "Nested.md",
            "Indented.md",
            "Tabbed.md",
            "Block.md",
            "Anchored.md",
            "Body.md",
        ):
            (self.root / name).write_text("Target", encoding="utf-8")
        content = (
            "---\n"
            "# [comment](Comment.md)\n"
            '"[key](Key.md)": "ignored key"\n'
            "plain: see [plain](Plain.md) here\n"
            "single: '[single](Single.md)'\n"
            'multi: "[double](Double.md) and [second](Second.md)"\n'
            'indented: "    [ind](Indented.md)"\n'
            'tabbed: "\t[tab](Tabbed.md)"\n'
            "num: 42\n"
            "bool: true\n"
            "items:\n"
            '  - "[list](List.md)"\n'
            "  - nested:\n"
            "      ref: '[nested](Nested.md)'\n"
            "block: |\n"
            "  ---\n"
            "  [block](Block.md)\n"
            'anchor: &anc "[anc](Anchored.md)"\n'
            "alias: *anc\n"
            "---\n"
            "[body](Body.md)\n"
        )
        content_bytes = content.encode("utf-8")
        (self.root / "source.md").write_bytes(content_bytes)

        self._start()

        outgoing = self.index.outgoing("source.md")
        self.assertEqual(
            [item["target"] for item in outgoing],
            [
                "Plain.md",
                "Single.md",
                "Double.md",
                "Second.md",
                "Indented.md",
                "Tabbed.md",
                "List.md",
                "Nested.md",
                "Block.md",
                "Anchored.md",
                "Body.md",
            ],
        )
        self.assertTrue(all(item["resolved"] for item in outgoing))
        byte_starts = [item["byte_start"] for item in outgoing]
        self.assertEqual(byte_starts, sorted(set(byte_starts)))
        for item in outgoing:
            self.assertLess(item["byte_start"], item["byte_end"])
            self.assertLessEqual(item["byte_end"], len(content_bytes))
        by_target = {item["target"]: item for item in outgoing}
        self.assertEqual(
            content_bytes[
                by_target["Double.md"]["byte_start"] : by_target["Double.md"][
                    "byte_end"
                ]
            ],
            b"[double](Double.md)",
        )
        self.assertEqual(
            content_bytes[
                by_target["Second.md"]["byte_start"] : by_target["Second.md"][
                    "byte_end"
                ]
            ],
            b"[second](Second.md)",
        )
        self.assertEqual(
            content_bytes[
                by_target["Indented.md"]["byte_start"] : by_target["Indented.md"][
                    "byte_end"
                ]
            ],
            b"[ind](Indented.md)",
        )
        self.assertEqual(
            content_bytes[
                by_target["Anchored.md"]["byte_start"] : by_target["Anchored.md"][
                    "byte_end"
                ]
            ],
            b"[anc](Anchored.md)",
        )
        self.assertEqual(by_target["Body.md"]["line"], 21)
        self.assertEqual(by_target["Body.md"]["column"], 1)

    def test_frontmatter_key_anchor_alias_and_cycles_do_not_collide(self) -> None:
        for name in ("KeyVal.md", "Bomb.md", "Cyc.md", "Body.md"):
            (self.root / name).write_text("Target", encoding="utf-8")

        (self.root / "key_alias.md").write_text(
            '---\n&k "[k](KeyVal.md)": "v [b](Body.md)"\nref: *k\n---\n',
            encoding="utf-8",
        )
        bomb_lines = ['---\na0: &a0 ["[bomb](Bomb.md)"]']
        for i in range(1, 25):
            bomb_lines.append(f"a{i}: &a{i} [*a{i - 1}, *a{i - 1}]")
        bomb_lines.append("---\n")
        (self.root / "bomb.md").write_text("\n".join(bomb_lines), encoding="utf-8")
        (self.root / "cyclic.md").write_text(
            '---\n&root\nnext: *root\nlink: "[c](Cyc.md)"\n---\n',
            encoding="utf-8",
        )

        self._start()

        self.assertEqual(
            [item["target"] for item in self.index.outgoing("key_alias.md")],
            ["Body.md"],
        )
        self.assertEqual(
            [item["target"] for item in self.index.outgoing("bomb.md")],
            ["Bomb.md"],
        )
        self.assertEqual(
            [item["target"] for item in self.index.outgoing("cyclic.md")],
            ["Cyc.md"],
        )

    def test_invalid_empty_and_duplicate_frontmatter_skip_fm_but_keep_body(
        self,
    ) -> None:
        (self.root / "Body.md").write_text("Body", encoding="utf-8")
        cases = {
            "invalid.md": "---\na: [broken [fm](Body.md)\n---\n[body](Body.md)\n",
            "empty.md": "---\n---\n[body](Body.md)\n",
            "dup.md": (
                "---\n"
                'a: "[first](Body.md)"\n'
                'a: "[second](Body.md)"\n'
                "---\n"
                "[body](Body.md)\n"
            ),
            "deep.md": (
                "---\n"
                + "a: "
                + "[" * 500
                + '"[fm](Body.md)"'
                + "]" * 500
                + "\n---\n"
                + "[body](Body.md)\n"
            ),
        }
        for name, content in cases.items():
            (self.root / name).write_text(content, encoding="utf-8")

        self._start()

        for name, content in cases.items():
            with self.subTest(name=name):
                outgoing = self.index.outgoing(name)
                self.assertEqual(len(outgoing), 1)
                self.assertEqual(outgoing[0]["target"], "Body.md")
                self.assertEqual(outgoing[0]["line"], content.count("\n"))
                self.assertEqual(outgoing[0]["column"], 1)

    def test_frontmatter_crlf_bom_and_unicode_offsets(self) -> None:
        (self.root / "Fm.md").write_text("FM", encoding="utf-8")
        (self.root / "Body.md").write_text("Body", encoding="utf-8")
        content = (
            "---\r\n"
            'title: "\U0001f600 caf\u00e9 [fm](Fm.md)"\r\n'
            "---\r\n"
            "\U0001f680 [body](Body.md)\r\n"
        )
        content_bytes = content.encode("utf-8")
        (self.root / "unicode.md").write_bytes(UTF8_BOM + content_bytes)

        self._start()

        outgoing = self.index.outgoing("unicode.md")
        self.assertEqual([item["target"] for item in outgoing], ["Fm.md", "Body.md"])
        fm_link, body_link = outgoing
        self.assertEqual(
            content_bytes[fm_link["byte_start"] : fm_link["byte_end"]],
            b"[fm](Fm.md)",
        )
        self.assertEqual(
            content_bytes[body_link["byte_start"] : body_link["byte_end"]],
            b"[body](Body.md)",
        )
        self.assertEqual(fm_link["line"], 2)
        self.assertEqual(body_link["line"], 4)
        self.assertEqual(body_link["column"], 4)

    def test_frontmatter_inner_bom_and_property_prefixes_have_exact_ranges(
        self,
    ) -> None:
        for name in ("X.md", "Y.md", "Z.md", "W.md", "B.md", "Body.md"):
            (self.root / name).write_text("Target", encoding="utf-8")

        prefixed = (
            "---\n"
            'a: &anc "[x](X.md)"\n'
            'b: !!str "[y](Y.md)"\n'
            'c: &anc2 !!str "[z](Z.md)"\n'
            'd: !<tag:yaml.org,2002:str> "[w](W.md)"\n'
            "---\n"
            "[body](Body.md)\n"
        )
        prefixed_bytes = prefixed.encode("utf-8")
        (self.root / "prefixed.md").write_bytes(prefixed_bytes)

        bom_inner = '---\n\ufeffa: "[b](B.md)"\n---\n[body](Body.md)\n'
        bom_inner_bytes = bom_inner.encode("utf-8")
        (self.root / "bom_inner.md").write_bytes(bom_inner_bytes)

        self._start()

        prefixed_outgoing = self.index.outgoing("prefixed.md")
        self.assertEqual(
            [item["target"] for item in prefixed_outgoing],
            ["X.md", "Y.md", "Z.md", "W.md", "Body.md"],
        )
        expected_prefixed = {
            "X.md": (b"[x](X.md)", 2, 10),
            "Y.md": (b"[y](Y.md)", 3, 11),
            "Z.md": (b"[z](Z.md)", 4, 17),
            "W.md": (b"[w](W.md)", 5, 30),
        }
        by_target = {item["target"]: item for item in prefixed_outgoing}
        for target, (expected_slice, line, column) in expected_prefixed.items():
            item = by_target[target]
            with self.subTest(target=target):
                self.assertEqual(
                    prefixed_bytes[item["byte_start"] : item["byte_end"]],
                    expected_slice,
                )
                self.assertEqual(item["line"], line)
                self.assertEqual(item["column"], column)

        bom_outgoing = self.index.outgoing("bom_inner.md")
        self.assertEqual([item["target"] for item in bom_outgoing], ["B.md", "Body.md"])
        bom_fm, bom_body = bom_outgoing
        self.assertEqual(
            bom_inner_bytes[bom_fm["byte_start"] : bom_fm["byte_end"]],
            b"[b](B.md)",
        )
        self.assertEqual(bom_fm["line"], 2)
        self.assertEqual(bom_fm["column"], 6)
        self.assertEqual(
            bom_inner_bytes[bom_body["byte_start"] : bom_body["byte_end"]],
            b"[body](Body.md)",
        )
        self.assertEqual(bom_body["line"], 4)
        self.assertEqual(bom_body["column"], 1)

    def test_schema_version_upgrade_rebuilds_stale_index(self) -> None:
        (self.root / "Body.md").write_text("Body", encoding="utf-8")
        source = self.root / "note.md"
        content = (
            "---\n# [stale](Body.md)\n---\n"
            "![embed](Body.md)\n[body](Body.md)\n"
        )
        source.write_text(content, encoding="utf-8")
        raw = source.read_bytes()
        digest = hashlib.sha256(raw).hexdigest()
        stat_info = source.stat()

        self.index._initialize_database()
        connection = sqlite3.connect(self.database_path)
        try:
            connection.execute("PRAGMA user_version = 5")
            connection.execute(
                """
                INSERT INTO notes (path_key, path, version, size_bytes, modified_ns)
                VALUES (?, ?, ?, ?, ?)
                """,
                ("note.md", "note.md", digest, len(raw), stat_info.st_mtime_ns),
            )
            connection.execute(
                """
                INSERT INTO links (
                    source_key, source, target_key, target, fragment, destination,
                    line, column_number, byte_start, byte_end
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    "note.md",
                    "note.md",
                    "body.md",
                    "Body.md",
                    "",
                    "Body.md",
                    2,
                    3,
                    6,
                    21,
                ),
            )
            connection.commit()
        finally:
            connection.close()

        self._start()

        connection = sqlite3.connect(self.database_path)
        try:
            version = connection.execute("PRAGMA user_version").fetchone()[0]
        finally:
            connection.close()
        self.assertEqual(version, INDEX_SCHEMA_VERSION)
        outgoing = self.index.outgoing("note.md")
        self.assertEqual(
            [(item["target"], item["line"]) for item in outgoing],
            [("Body.md", 4), ("Body.md", 5)],
        )

    def test_old_extractor_cannot_advance_or_rewrite_schema_v5(self) -> None:
        connection = sqlite3.connect(self.database_path)
        try:
            connection.execute("CREATE TABLE links (sentinel TEXT NOT NULL)")
            connection.execute("INSERT INTO links VALUES ('keep-this-row')")
            connection.execute("PRAGMA user_version = 5")
            connection.commit()
        finally:
            connection.close()

        old_extension = types.ModuleType("backend.services._markdown_links")
        old_extension.extract_links = lambda _markdown: []  # type: ignore[attr-defined]
        with patch.dict(
            sys.modules,
            {"backend.services._markdown_links": old_extension},
        ):
            self.index.start()
            self.assertFalse(self.index.wait_until_ready())
            status = self.index.status()
            self.assertEqual(status["state"], "error")
            self.assertRegex(status["error"] or "", "outdated.*schema v6")

        connection = sqlite3.connect(self.database_path)
        try:
            version = connection.execute("PRAGMA user_version").fetchone()[0]
            rows = connection.execute("SELECT sentinel FROM links").fetchall()
        finally:
            connection.close()
        self.assertEqual(version, 5)
        self.assertEqual(rows, [("keep-this-row",)])

    def test_schema_v2_upgrade_recreates_metadata_tables(self) -> None:
        note = self.root / "meta.md"
        note.write_text("---\nstatus: open\n---\n#alpha\n", encoding="utf-8")
        raw = note.read_bytes()
        digest = hashlib.sha256(raw).hexdigest()
        stat_info = note.stat()

        connection = sqlite3.connect(self.database_path)
        try:
            connection.executescript(
                """
                CREATE TABLE notes (
                    path_key TEXT PRIMARY KEY,
                    path TEXT NOT NULL,
                    version TEXT NOT NULL,
                    size_bytes INTEGER NOT NULL,
                    modified_ns INTEGER NOT NULL
                );
                CREATE TABLE links (
                    source_key TEXT NOT NULL,
                    source TEXT NOT NULL,
                    target_key TEXT NOT NULL,
                    target TEXT NOT NULL,
                    fragment TEXT NOT NULL,
                    destination TEXT NOT NULL,
                    line INTEGER NOT NULL,
                    column_number INTEGER NOT NULL,
                    byte_start INTEGER NOT NULL,
                    byte_end INTEGER NOT NULL,
                    PRIMARY KEY (source_key, byte_start)
                );
                PRAGMA user_version = 2;
                """
            )
            connection.execute(
                """
                INSERT INTO notes (path_key, path, version, size_bytes, modified_ns)
                VALUES (?, ?, ?, ?, ?)
                """,
                ("meta.md", "meta.md", digest, len(raw), stat_info.st_mtime_ns),
            )
            connection.commit()
        finally:
            connection.close()

        self._start()

        connection = sqlite3.connect(self.database_path)
        try:
            version = connection.execute("PRAGMA user_version").fetchone()[0]
            columns = {
                row[1]
                for row in connection.execute("PRAGMA table_info(notes)").fetchall()
            }
            tables = {
                row[0]
                for row in connection.execute(
                    "SELECT name FROM sqlite_master WHERE type = 'table'"
                ).fetchall()
            }
        finally:
            connection.close()
        self.assertEqual(version, INDEX_SCHEMA_VERSION)
        self.assertIn("frontmatter_error", columns)
        self.assertTrue({"notes", "links", "note_properties", "note_tags"} <= tables)
        queried = self.index.query_metadata("status=open #alpha")
        self.assertTrue(queried["ready"])
        self.assertEqual([item["path"] for item in queried["results"]], ["meta.md"])

    def test_metadata_queries_escaping_facets_filtering_and_malformed(self) -> None:
        (self.root / "task_a.md").write_text(
            "---\n"
            "status: pending\n"
            "owner: me\n"
            "code: '100%_done\\ok'\n"
            "tags:\n"
            "  - Work\n"
            "  - proj_x/backend\n"
            "---\n"
            "Follow-up #work #team/core\n",
            encoding="utf-8",
        )
        (self.root / "task_b.md").write_text(
            "---\n"
            "status: done\n"
            "owner: me\n"
            "code: '100XXdoneok'\n"
            "tags:\n"
            "  - projax/backend\n"
            "---\n"
            "Ship #work/ops\n",
            encoding="utf-8",
        )
        (self.root / "broken.md").write_text(
            "---\na: [unclosed\n---\nBody #recovered\n",
            encoding="utf-8",
        )
        (self.root / "Archive").mkdir()
        (self.root / "Archive" / "secret.md").write_text(
            "---\nstatus: pending\nowner: me\nsecret: yes\n---\n#work #hidden\n",
            encoding="utf-8",
        )
        (self.root / "Archive" / "bad.md").write_text(
            "---\na: 1\na: 2\n---\n",
            encoding="utf-8",
        )
        self.hidden.add("Archive")
        self._start()

        combined = self.index.query_metadata("status=pending owner=me #work")
        self.assertTrue(combined["ready"])
        self.assertIsNone(combined["error"])
        self.assertEqual(combined["total"], 1)
        self.assertFalse(combined["truncated"])
        self.assertEqual([item["path"] for item in combined["results"]], ["task_a.md"])
        self.assertEqual(
            combined["results"][0]["tags"], ["proj_x/backend", "team/core", "Work"]
        )
        self.assertEqual(
            [item["path"] for item in combined["malformed_notes"]], ["broken.md"]
        )

        # Nested tag prefix match respects case folding and escapes underscores.
        work_nested = self.index.query_metadata("#WORK")
        self.assertEqual(
            [item["path"] for item in work_nested["results"]],
            ["task_a.md", "task_b.md"],
        )
        underscore_tag = self.index.query_metadata("#proj_x")
        self.assertEqual(
            [item["path"] for item in underscore_tag["results"]], ["task_a.md"]
        )

        # contains escapes LIKE wildcards and backslashes.
        wildcard = self.index.query_metadata(r'code="%_done\ok"'.replace("=", "~"))
        self.assertEqual(
            [item["path"] for item in wildcard["results"]], ["task_a.md"]
        )

        # exists operator works with both has:<key> and <key>:*.
        has_owner = self.index.query_metadata("has:owner")
        self.assertEqual(
            [item["path"] for item in has_owner["results"]],
            ["task_a.md", "task_b.md"],
        )
        star_code = self.index.query_metadata("code:*")
        self.assertEqual(
            [item["path"] for item in star_code["results"]],
            ["task_a.md", "task_b.md"],
        )

        # Limit reports total and truncated accurately.
        limited = self.index.query_metadata("", limit=1)
        self.assertEqual(limited["total"], 3)
        self.assertTrue(limited["truncated"])
        self.assertEqual(len(limited["results"]), 1)

        # Invalid query returns structured error.
        bad_query = self.index.query_metadata('owner="unclosed')
        self.assertTrue(bad_query["ready"])
        self.assertIsNotNone(bad_query["error"])
        self.assertEqual(bad_query["results"], [])

        # Overly large query returns clean error instead of OperationalError.
        huge_query = self.index.query_metadata(" ".join(f"k{i}=v" for i in range(1050)))
        self.assertTrue(huge_query["ready"])
        self.assertIsNotNone(huge_query["error"])
        self.assertEqual(huge_query["results"], [])

        # Parse error captures readiness once so ready and error agree.
        ready_states = iter([True, False, True])
        with patch.object(self.index, "_ready", side_effect=lambda: next(ready_states)):
            raced = self.index.query_metadata('owner="unclosed')
        self.assertFalse(raced["ready"])
        self.assertIsNone(raced["error"])

        # Candidate selection and hydration reuse one SQLite connection.
        connect_calls = 0
        real_connect = self.index._connect

        def counting_connect() -> sqlite3.Connection:
            nonlocal connect_calls
            connect_calls += 1
            return real_connect()

        with patch.object(self.index, "_connect", side_effect=counting_connect):
            single_conn = self.index.query_metadata("status=pending owner=me #work")
        self.assertEqual(connect_calls, 1)
        self.assertEqual(
            [item["path"] for item in single_conn["results"]], ["task_a.md"]
        )

        # Body tags survive malformed frontmatter.
        recovered = self.index.query_metadata("#recovered")
        self.assertEqual(
            [item["path"] for item in recovered["results"]], ["broken.md"]
        )

        # Facets exclude hidden notes and count distinct notes per key/tag.
        facets = self.index.metadata_facets()
        self.assertTrue(facets["ready"])
        self.assertEqual(
            facets["property_keys"],
            [
                {"key": "code", "count": 2},
                {"key": "owner", "count": 2},
                {"key": "status", "count": 2},
                {"key": "tags", "count": 2},
            ],
        )
        self.assertEqual(
            facets["tags"],
            [
                {"tag": "proj_x/backend", "count": 1},
                {"tag": "projax/backend", "count": 1},
                {"tag": "recovered", "count": 1},
                {"tag": "team/core", "count": 1},
                {"tag": "Work", "count": 1},
                {"tag": "work/ops", "count": 1},
            ],
        )
        self.assertEqual(
            [item["path"] for item in facets["malformed_notes"]], ["broken.md"]
        )

        # Deleted file is filtered out even before index recheck.
        (self.root / "task_b.md").unlink()
        after_delete = self.index.query_metadata("has:owner")
        self.assertEqual(
            [item["path"] for item in after_delete["results"]], ["task_a.md"]
        )
        facets_after_delete = self.index.metadata_facets()
        self.assertEqual(
            facets_after_delete["property_keys"],
            [
                {"key": "code", "count": 1},
                {"key": "owner", "count": 1},
                {"key": "status", "count": 1},
                {"key": "tags", "count": 1},
            ],
        )

    def test_metadata_queries_stay_empty_while_scanning(self) -> None:
        (self.root / "note.md").write_text("---\nk: v\n---\n#t\n", encoding="utf-8")
        entered = threading.Event()
        resume = threading.Event()

        def pause(relative: str, _is_directory: bool) -> bool:
            if relative == "note.md":
                entered.set()
                resume.wait(timeout=5)
            return False

        index = WorkspaceIndex(self.root, self.database_path, pause)
        self.addCleanup(index.close)
        self.addCleanup(resume.set)
        index.start()
        self.assertTrue(entered.wait(timeout=5))
        self.assertFalse(index.query_metadata("k=v")["ready"])
        self.assertFalse(index.metadata_facets()["ready"])
        resume.set()
        self.assertTrue(index.wait_until_ready())
        self.assertTrue(index.query_metadata("k=v")["ready"])
        self.assertTrue(index.metadata_facets()["ready"])

    def test_bridge_metadata_methods(self) -> None:
        (self.root / "alpha.md").write_text(
            "---\nstatus: active\npriority: 1\n---\n#focus\n",
            encoding="utf-8",
        )
        bridge = Bridge(
            index_directory=Path(self.database_directory.name) / "bridge-index",
            recovery_directory=Path(self.database_directory.name) / "recovery",
        )
        self.addCleanup(bridge._close)
        snapshot = bridge.open_workspace(str(self.root))
        workspace_id = snapshot["workspace_id"]
        self.assertIsNotNone(bridge._index)
        assert bridge._index is not None
        self.assertTrue(bridge._index.wait_until_ready())

        queried = bridge.query_note_metadata(workspace_id, "status=active #focus")
        self.assertTrue(queried["ready"])
        self.assertEqual([item["path"] for item in queried["results"]], ["alpha.md"])
        self.assertEqual(
            queried["results"][0]["properties"],
            [
                {"key": "status", "value": "active", "type": "string"},
                {"key": "priority", "value": "1", "type": "number"},
            ],
        )

        facets = bridge.list_metadata_facets(workspace_id)
        self.assertTrue(facets["ready"])
        self.assertEqual(
            facets["property_keys"],
            [
                {"key": "priority", "count": 1},
                {"key": "status", "count": 1},
            ],
        )
        self.assertEqual(facets["tags"], [{"tag": "focus", "count": 1}])

    def test_link_excerpts_unicode_bom_crlf_multilink_yaml_and_v3_rebuild(self) -> None:
        (self.root / "kume.md").write_text("# Kümeler\n", encoding="utf-8")
        (self.root / "diger.md").write_text("# Diğer\n", encoding="utf-8")
        long_prefix = "Çok uzun giriş metni " * 5
        long_suffix = " devam eden açıklama metni" * 5
        content = (
            "---\r\n"
            "topics:\r\n"
            '  - "[Kümeler](kume.md)"\r\n'
            "---\r\n"
            "\r\n"
            "😀 Giriş [Kümeler](kume.md) ve [Diğer](diger.md) sonu.\r\n"
            f"{long_prefix}[Kümeler](kume.md){long_suffix}\r\n"
        )
        (self.root / "source.md").write_bytes(UTF8_BOM + content.encode("utf-8"))

        # Seed a legacy v3 database without excerpt columns to verify clean rebuild.
        self.database_path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(self.database_path)
        conn.execute("CREATE TABLE links (source_key TEXT, source TEXT)")
        conn.execute("PRAGMA user_version = 3")
        conn.commit()
        conn.close()

        self._start()
        outgoing = self.index.outgoing("source.md")
        self.assertEqual(len(outgoing), 4)

        # Verify v3 schema was upgraded cleanly.
        conn = sqlite3.connect(self.database_path)
        try:
            ver = conn.execute("PRAGMA user_version").fetchone()[0]
        finally:
            conn.close()
        self.assertEqual(ver, INDEX_SCHEMA_VERSION)

        # YAML list item link.
        yaml_hit = outgoing[0]
        self.assertEqual(yaml_hit["target"], "kume.md")
        self.assertIn("Kümeler", yaml_hit["excerpt"])
        utf16 = yaml_hit["excerpt"].encode("utf-16-le")
        self.assertEqual(
            utf16[yaml_hit["highlight_start"] * 2 : yaml_hit["highlight_end"] * 2].decode("utf-16-le"),
            "Kümeler",
        )

        # Emoji + multi-link line: UTF-16 offsets point to exact label, second link flattened.
        first_body = outgoing[1]
        self.assertIn("😀", first_body["excerpt"])
        self.assertIn("Diğer", first_body["excerpt"])
        self.assertNotIn("(diger.md)", first_body["excerpt"])
        utf16 = first_body["excerpt"].encode("utf-16-le")
        self.assertEqual(
            utf16[first_body["highlight_start"] * 2 : first_body["highlight_end"] * 2].decode("utf-16-le"),
            "Kümeler",
        )

        # Long line truncation adds ellipsis on both sides while keeping highlight exact.
        long_hit = outgoing[3]
        self.assertTrue(long_hit["excerpt"].startswith("…"))
        self.assertTrue(long_hit["excerpt"].endswith("…"))
        utf16 = long_hit["excerpt"].encode("utf-16-le")
        self.assertEqual(
            utf16[long_hit["highlight_start"] * 2 : long_hit["highlight_end"] * 2].decode("utf-16-le"),
            "Kümeler",
        )


class IndexSchemaAndQueryTests(unittest.TestCase):
    def _memory_connection(self) -> sqlite3.Connection:
        connection = sqlite3.connect(":memory:")
        connection.row_factory = sqlite3.Row
        create_schema(connection)
        self.addCleanup(connection.close)
        return connection

    def test_escape_like_and_empty_metadata_query(self) -> None:
        self.assertEqual(escape_like(r"100%_a\b"), r"100\%\_a\\b")
        self.assertEqual(
            empty_metadata_query(ready=False),
            {
                "ready": False,
                "results": [],
                "total": 0,
                "truncated": False,
                "error": None,
                "malformed_notes": [],
            },
        )

    def test_build_link_excerpt_handles_edge_cases(self) -> None:
        self.assertEqual(build_link_excerpt(b"", [], 0, 0, "a.md"), ("", 0, 0))
        line = b"> - ![img](pic.png) see [outer [nested](x.md)](dest.md) and [ok](a(b).md) 'quoted'\n"
        start = line.index(b"[outer")
        end = line.index(b" and")
        excerpt, hi_start, hi_end = build_link_excerpt(
            line, [0], start, end, "dest.md"
        )
        self.assertEqual(excerpt[hi_start:hi_end], "outer [nested](x.md)")
        self.assertNotIn("(a(b).md)", excerpt)
        self.assertIn("![img](pic.png)", excerpt)

        # Plain quoted scalar strips matching quotes without shifting highlight.
        plain_quoted = b'  - "target.md"\n'
        pstart = plain_quoted.index(b'"')
        pend = plain_quoted.rindex(b'"') + 1
        pexcerpt, phi_start, phi_end = build_link_excerpt(
            plain_quoted, [0], pstart, pend, "target.md"
        )
        self.assertEqual(pexcerpt[phi_start:phi_end], "target.md")

        # Quoted inline link flattens link syntax and keeps surrounding quotes.
        yaml_line = b'  - "[Label](target.md)"\n'
        ystart = yaml_line.index(b'"')
        yend = yaml_line.rindex(b'"') + 1
        yexcerpt, yhi_start, yhi_end = build_link_excerpt(
            yaml_line, [0], ystart, yend, "target.md"
        )
        self.assertEqual(yexcerpt[yhi_start:yhi_end], '"Label"')

    def test_query_metadata_validates_arguments_and_readiness(self) -> None:
        connection = self._memory_connection()
        with self.assertRaises(TypeError):
            query_metadata(
                connection,
                42,  # type: ignore[arg-type]
                is_ready=lambda: True,
                is_hidden=lambda _p, _d: False,
                note_exists=lambda _p: True,
            )
        for bad_limit in (-1, True, "5"):
            with self.subTest(limit=bad_limit), self.assertRaises(ValueError):
                query_metadata(
                    connection,
                    "",
                    limit=bad_limit,  # type: ignore[arg-type]
                    is_ready=lambda: True,
                    is_hidden=lambda _p, _d: False,
                    note_exists=lambda _p: True,
                )
        not_ready = query_metadata(
            connection,
            "status=open",
            is_ready=lambda: False,
            is_hidden=lambda _p, _d: False,
            note_exists=lambda _p: True,
        )
        self.assertFalse(not_ready["ready"])
        self.assertEqual(not_ready["results"], [])

    def test_direct_query_functions_filter_visibility_and_sort_facets(self) -> None:
        connection = self._memory_connection()
        connection.executemany(
            "INSERT INTO notes (path_key, path, version, size_bytes, modified_ns, frontmatter_error) VALUES (?, ?, ?, ?, ?, ?)",
            [
                ("a.md", "a.md", "v1", 10, 1, None),
                ("b.md", "b.md", "v1", 10, 1, None),
                ("hidden.md", "hidden.md", "v1", 10, 1, "bad yaml"),
                ("deleted.md", "deleted.md", "v1", 10, 1, None),
            ],
        )
        connection.executemany(
            "INSERT INTO links VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            [
                ("a.md", "a.md", "b.md", "b.md", "", "b.md", 1, 1, 0, 8, "b", 0, 1),
                ("a.md", "a.md", "missing.md", "missing.md", "", "missing.md", 2, 1, 9, 20, "m", 0, 1),
                ("hidden.md", "hidden.md", "b.md", "b.md", "", "b.md", 1, 1, 0, 8, "b", 0, 1),
                ("deleted.md", "deleted.md", "b.md", "b.md", "", "b.md", 1, 1, 0, 8, "b", 0, 1),
            ],
        )
        connection.executemany(
            "INSERT INTO note_properties VALUES (?, ?, ?, ?, ?, ?, ?)",
            [
                ("a.md", "a.md", "Status", "status", "open", "open", "string"),
                ("a.md", "a.md", "status", "status", "active", "active", "string"),
                ("b.md", "b.md", "status", "status", "done", "done", "string"),
                ("b.md", "b.md", "Owner", "owner", "ada", "ada", "string"),
                ("hidden.md", "hidden.md", "Secret", "secret", "1", "1", "string"),
            ],
        )
        connection.executemany(
            "INSERT INTO note_tags VALUES (?, ?, ?, ?)",
            [
                ("a.md", "a.md", "Work", "work"),
                ("b.md", "b.md", "work", "work"),
                ("b.md", "b.md", "alpha", "alpha"),
                ("hidden.md", "hidden.md", "hidden_tag", "hidden_tag"),
            ],
        )
        connection.commit()

        existing = {"a.md", "b.md", "hidden.md"}
        is_hidden = lambda p, _d: p == "hidden.md"
        note_exists = lambda p: p in existing

        self.assertEqual(
            [
                item["target"]
                for item in query_outgoing(
                    connection,
                    "a.md",
                    path_key=str.lower,
                    is_ready=lambda: True,
                    is_hidden=is_hidden,
                    note_exists=note_exists,
                )
            ],
            ["b.md", "missing.md"],
        )
        self.assertEqual(
            [
                item["source"]
                for item in query_backlinks(
                    connection,
                    "b.md",
                    path_key=str.lower,
                    is_ready=lambda: True,
                    is_hidden=is_hidden,
                    note_exists=note_exists,
                    existing_note_sources=lambda s: s & existing,
                )
            ],
            ["a.md"],
        )
        self.assertEqual(
            query_backlinks(
                connection,
                "hidden.md",
                path_key=str.lower,
                is_ready=lambda: True,
                is_hidden=is_hidden,
                note_exists=note_exists,
                existing_note_sources=lambda s: s & existing,
            ),
            [],
        )
        self.assertEqual(
            [
                item["target"]
                for item in query_unresolved(
                    connection,
                    "a.md",
                    path_key=str.lower,
                    is_ready=lambda: True,
                    is_hidden=is_hidden,
                    note_exists=note_exists,
                )
            ],
            ["missing.md"],
        )
        facets = query_metadata_facets(
            connection,
            is_ready=lambda: True,
            is_hidden=is_hidden,
            note_exists=note_exists,
        )
        # "Status" appears twice in a.md + once in b.md => distinct note count is 2.
        self.assertEqual(
            facets["property_keys"],
            [{"key": "Status", "count": 2}, {"key": "Owner", "count": 1}],
        )
        self.assertEqual(
            facets["tags"],
            [{"tag": "Work", "count": 2}, {"tag": "alpha", "count": 1}],
        )
        self.assertEqual(facets["malformed_notes"], [])

    def test_collect_notes_with_ignore_skips_child_resolve(self) -> None:
        from backend.services.workspace_ignore import WorkspaceIgnore

        with tempfile.TemporaryDirectory() as tmp, tempfile.TemporaryDirectory() as db_tmp:
            root = Path(tmp).resolve()
            (root / ".pynepadignore").write_text("*.md\n!keep.md\nignored/\n", encoding="utf-8")
            (root / "keep.md").write_text("ok", encoding="utf-8")
            (root / "skip.md").write_text("no", encoding="utf-8")
            (root / "ignored").mkdir()
            (root / "ignored" / "keep.md").write_text("no", encoding="utf-8")
            (root / "notes").mkdir()
            (root / "notes" / ".pynepadignore").write_text("!local.md\n", encoding="utf-8")
            (root / "notes" / "local.md").write_text("ok", encoding="utf-8")
            (root / "notes" / "hidden.md").write_text("no", encoding="utf-8")
            ignore = WorkspaceIgnore(root)
            index = WorkspaceIndex(
                root,
                Path(db_tmp) / "idx.sqlite3",
                lambda rel, is_dir: ignore.is_hidden(rel, is_directory=is_dir),
                ignore=ignore,
            )
            self.addCleanup(index.close)
            collected_dirs: set[str] = {""}
            with patch.object(
                Path, "resolve", side_effect=AssertionError("unexpected resolve()")
            ):
                paths = index._collect_notes(root, collected_dirs=collected_dirs)
            self.assertEqual([rel for rel, _ in paths], ["keep.md", "notes/local.md"])
            self.assertEqual(collected_dirs, {"", "notes"})

    def test_catalog_parity_unicode_and_revision_invalidation(self) -> None:
        from backend.services.workspace_ignore import WorkspaceIgnore

        with tempfile.TemporaryDirectory() as tmp, tempfile.TemporaryDirectory() as db_tmp:
            root = Path(tmp).resolve()
            (root / ".pynepadignore").write_text("hidden/\n*.tmp\n", encoding="utf-8")
            (root / "hidden").mkdir()
            (root / "hidden" / "Match.md").write_text("secret", encoding="utf-8")
            (root / "skip.tmp").write_text("tmp", encoding="utf-8")
            (root / "docs").mkdir()
            (root / "docs" / "Match.md").write_text("ok", encoding="utf-8")
            (root / "docs" / "Çalışma Notu.md").write_text("tr", encoding="utf-8")
            (root / "match-folder").mkdir()
            (root / "match-folder" / "asset.png").write_bytes(b"png")
            (root / "match-folder" / "NestedMatch.txt").write_text("ok", encoding="utf-8")
            for i in range(6):
                (root / f"item-{i}.md").write_text("x", encoding="utf-8")

            ignore = WorkspaceIgnore(root)
            index = WorkspaceIndex(
                root,
                Path(db_tmp) / "catalog.sqlite3",
                lambda rel, is_dir: ignore.is_hidden(rel, is_directory=is_dir),
                ignore=ignore,
            )
            self.addCleanup(index.close)

            # Before first scan completes, catalog returns None (caller falls back).
            self.assertIsNone(
                index.search_catalog("match", ignore.revision, lambda: True, 50)
            )

            index.start()
            self.assertTrue(index.wait_until_ready())

            # Compare exact order, items, and truncation against walk_visible scan.
            for query, limit in (("MATCH", 50), ("match", 2), ("çalışma", 50), ("item-", 3)):
                expected: list[dict[str, object]] = []
                truncated = False
                needle = query.casefold()
                for dir_rel, _dp, vis_dirs, vis_files in ignore.walk_visible(root):
                    prefix = f"{dir_rel}/" if dir_rel else ""
                    for entries, is_dir in ((vis_dirs, True), (vis_files, False)):
                        for entry in entries:
                            if needle in entry.name.casefold():
                                expected.append({"path": f"{prefix}{entry.name}", "is_directory": is_dir})
                                if len(expected) == limit:
                                    truncated = True
                                    break
                        if truncated:
                            break
                    if truncated:
                        break
                actual = index.search_catalog(query, ignore.revision, lambda: True, limit)
                self.assertEqual(
                    actual,
                    {"items": expected, "truncated": truncated, "error": None},
                )

            # Hidden and ignored entries are absent.
            hidden_res = index.search_catalog("skip", ignore.revision, lambda: True, 50)
            self.assertEqual(hidden_res, {"items": [], "truncated": False, "error": None})

            # Revision mismatch invalidates catalog immediately until reconciled.
            (root / ".pynepadignore").write_text("hidden/\n", encoding="utf-8")
            new_rev = ignore.invalidate()
            self.assertIsNone(index.search_catalog("skip", new_rev, lambda: True, 50))
            self.assertTrue(index.wait_until_ready())
            after_reconcile = index.search_catalog("skip", ignore.revision, lambda: True, 50)
            self.assertEqual(
                after_reconcile,
                {"items": [{"path": "skip.tmp", "is_directory": False}], "truncated": False, "error": None},
            )

            # Cooperative cancellation stops catalog search cleanly.
            self.assertEqual(
                index.search_catalog("match", ignore.revision, lambda: False, 50),
                {"items": [], "truncated": False, "error": None},
            )

    def test_catalog_incremental_create_delete_move_and_hidden_updates(self) -> None:
        from backend.services.workspace_ignore import WorkspaceIgnore

        with tempfile.TemporaryDirectory() as tmp, tempfile.TemporaryDirectory() as db_tmp:
            root = Path(tmp).resolve()
            (root / ".pynepadignore").write_text("secret/\n*.log\n", encoding="utf-8")
            (root / "base.txt").write_text("base", encoding="utf-8")
            (root / "folder").mkdir()
            (root / "folder" / "inside.md").write_text("inside", encoding="utf-8")
            (root / "CaseNote.md").write_text("case", encoding="utf-8")

            ignore = WorkspaceIgnore(root)
            index = WorkspaceIndex(
                root,
                Path(db_tmp) / "inc.sqlite3",
                lambda rel, is_dir: ignore.is_hidden(rel, is_directory=is_dir),
                ignore=ignore,
            )
            self.addCleanup(index.close)
            index.start()
            self.assertTrue(index.wait_until_ready())

            # Create visible file + ignored file.
            (root / "brand_new.txt").write_text("new", encoding="utf-8")
            (root / "ignored.log").write_text("log", encoding="utf-8")
            index.update_catalog_path("brand_new.txt")
            index.update_catalog_path("ignored.log")
            self.assertEqual(
                index.search_catalog("brand_new", ignore.revision, lambda: True, 50)["items"],  # type: ignore[index]
                [{"path": "brand_new.txt", "is_directory": False}],
            )
            self.assertEqual(
                index.search_catalog("ignored.log", ignore.revision, lambda: True, 50)["items"],  # type: ignore[index]
                [],
            )

            # Create nested file whose parent dir wasn't added separately.
            (root / "fresh_dir").mkdir()
            (root / "fresh_dir" / "deep.txt").write_text("deep", encoding="utf-8")
            index.update_catalog_path("fresh_dir/deep.txt")
            deep_items = index.search_catalog("fresh_dir", ignore.revision, lambda: True, 50)["items"]  # type: ignore[index]
            self.assertIn({"path": "fresh_dir", "is_directory": True}, deep_items)

            # Delete directory subtree and verify both base and nested entries vanish.
            index.remove_catalog_path("folder", is_directory=True)
            self.assertEqual(
                index.search_catalog("inside", ignore.revision, lambda: True, 50)["items"],  # type: ignore[index]
                [],
            )

            # Move/rename with case-only change updates canonical casing.
            (root / "CaseNote.md").rename(root / "casenote.md")
            index.remove_catalog_path("CaseNote.md", is_directory=False)
            index.update_catalog_path("casenote.md", is_directory=False)
            self.assertEqual(
                index.search_catalog("casenote", ignore.revision, lambda: True, 50)["items"],  # type: ignore[index]
                [{"path": "casenote.md", "is_directory": False}],
            )

            # Delete newly added directory and ensure recreate only exposes new children.
            index.remove_catalog_path("fresh_dir", is_directory=True)
            self.assertEqual(
                index.search_catalog("deep", ignore.revision, lambda: True, 50)["items"],  # type: ignore[index]
                [],
            )
            (root / "fresh_dir" / "deep.txt").unlink()
            (root / "fresh_dir" / "reborn.txt").write_text("ok", encoding="utf-8")
            index.update_catalog_path("fresh_dir", is_directory=True)
            self.assertEqual(
                index.search_catalog("deep", ignore.revision, lambda: True, 50)["items"],  # type: ignore[index]
                [],
            )
            self.assertEqual(
                index.search_catalog("reborn", ignore.revision, lambda: True, 50)["items"],  # type: ignore[index]
                [{"path": "fresh_dir/reborn.txt", "is_directory": False}],
            )

    def test_bridge_open_workspace_wires_ignore_and_catalog_search(self) -> None:
        with tempfile.TemporaryDirectory() as tmp, tempfile.TemporaryDirectory() as meta_tmp:
            root = Path(tmp).resolve()
            meta = Path(meta_tmp).resolve()
            (root / ".pynepadignore").write_text("secret/\n", encoding="utf-8")
            (root / "secret").mkdir()
            (root / "secret" / "hidden_doc.md").write_text("no", encoding="utf-8")
            (root / "visible_doc.txt").write_text("yes", encoding="utf-8")

            bridge = Bridge(
                index_directory=meta / "bridge-index",
                recovery_directory=meta / "recovery",
            )
            try:
                snapshot = bridge.open_workspace(str(root))
                workspace_id = snapshot["workspace_id"]
                assert bridge._index is not None
                assert bridge._tree is not None
                self.assertIs(bridge._index._ignore, bridge._tree.ignore)
                self.assertTrue(bridge._index.wait_until_ready())

                # Search hits catalog (no walk_visible call).
                with patch.object(
                    bridge._tree.ignore,
                    "walk_visible",
                    side_effect=AssertionError("expected catalog hit"),
                ):
                    res = bridge.search_workspace(workspace_id, "visible_doc")
                self.assertEqual(
                    res,
                    {
                        "items": [{"path": "visible_doc.txt", "is_directory": False}],
                        "truncated": False,
                        "error": None,
                    },
                )

                # Create, rename, and delete via bridge update catalog immediately.
                note_rel = bridge.create_note(workspace_id, "", "created_note")
                dir_rel = bridge.create_directory(workspace_id, "", "created_dir")
                with patch.object(
                    bridge._tree.ignore,
                    "walk_visible",
                    side_effect=AssertionError("expected catalog hit"),
                ):
                    self.assertEqual(
                        bridge.search_workspace(workspace_id, "created_note")["items"],
                        [{"path": note_rel, "is_directory": False}],
                    )
                    self.assertEqual(
                        bridge.search_workspace(workspace_id, "created_dir")["items"],
                        [{"path": dir_rel, "is_directory": True}],
                    )
                bridge.commit_move(workspace_id, note_rel, "renamed_note.md", None, [])
                with patch.object(
                    bridge._tree.ignore,
                    "walk_visible",
                    side_effect=AssertionError("expected catalog hit"),
                ):
                    self.assertEqual(
                        bridge.search_workspace(workspace_id, "created_note")["items"],
                        [],
                    )
                    self.assertEqual(
                        bridge.search_workspace(workspace_id, "renamed_note")["items"],
                        [{"path": "renamed_note.md", "is_directory": False}],
                    )
                bridge.set_deletion_mode(workspace_id, "permanent")
                bridge.delete_entry(workspace_id, "renamed_note.md", "permanent")
                with patch.object(
                    bridge._tree.ignore,
                    "walk_visible",
                    side_effect=AssertionError("expected catalog hit"),
                ):
                    self.assertEqual(
                        bridge.search_workspace(workspace_id, "renamed_note")["items"],
                        [],
                    )
            finally:
                bridge._close()


if __name__ == "__main__":
    unittest.main()
