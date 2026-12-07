"""Exercise saved Markdown link indexing and workspace reconciliation."""

import sqlite3
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

from backend.modules.notes import UTF8_BOM
from backend.services.indexing import IndexStatus, WorkspaceIndex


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
        self.assertEqual(len(outgoing), 3)
        self.assertEqual(
            [(item["target"], item["line"], item["resolved"]) for item in outgoing],
            [
                ("Team Plan.md", 1, True),
                ("Missing.md", 2, False),
                ("legacy&amp;name.md", 8, True),
            ],
        )
        self.assertEqual(outgoing[0]["fragment"], "Launch Notes")
        self.assertEqual(outgoing[1]["fragment"], "Part Two")
        self.assertEqual(outgoing[0]["column"], 4)
        self.assertEqual(outgoing[0]["byte_start"], 5)
        self.assertEqual(
            [item["target"] for item in self.index.unresolved()], ["Missing.md"]
        )
        self.assertEqual(self.index.backlinks("Team Plan.md")[0]["source"], "source.md")
        self.assertEqual(self.statuses[0]["state"], "scanning")
        self.assertEqual(self.statuses[-1]["state"], "ready")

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


if __name__ == "__main__":
    unittest.main()
