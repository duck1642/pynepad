"""Tests for layered workspace ignore rules and file-tree integration."""

import tempfile
import time
import unittest
from collections.abc import Iterable
from contextlib import ExitStack
from pathlib import Path
from typing import Callable
from unittest.mock import patch

from pathspec.gitignore import GitIgnoreSpec
from pathspec.patterns.gitignore import GitIgnorePatternError

from backend.services.filesystem import (
    ChangeHandler,
    DirectorySnapshot,
    FileTree,
    scan_dir,
)
from backend.services.workspace_ignore import WorkspaceIgnore


def wait_until(predicate: Callable[[], bool], timeout: float = 5) -> None:
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if predicate():
            return
        time.sleep(0.02)
    raise AssertionError("Timed out waiting for file-tree update")


def directory(tree: FileTree, path: str) -> DirectorySnapshot:
    return next(item for item in tree.snapshot()["directories"] if item["path"] == path)


class WorkspaceIgnoreTests(unittest.TestCase):
    def setUp(self) -> None:
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.ignore = WorkspaceIgnore(self.root)

    def write_rules(self, relative: str, content: str) -> None:
        path = (
            self.root / relative / ".acornwikiignore"
            if relative
            else self.root / ".acornwikiignore"
        )
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")
        self.ignore.invalidate(relative or None)

    def test_git_ignore_patterns_and_parent_pruning(self) -> None:
        self.write_rules("", "# comment\n*.md\n!keep.md\narchive/\n")
        (self.root / "archive").mkdir()
        (self.root / "archive" / ".acornwikiignore").write_text(
            "!public.md\n", encoding="utf-8"
        )

        self.assertTrue(self.ignore.is_hidden("draft.md"))
        self.assertFalse(self.ignore.is_hidden("keep.md"))
        self.assertFalse(self.ignore.is_hidden("notes/keep.md"))
        self.assertTrue(self.ignore.is_hidden("archive", is_directory=True))
        self.assertTrue(self.ignore.is_hidden("archive/public.md"))
        self.assertFalse(self.ignore.is_hidden(".acornwikiignore"))
        self.assertFalse(self.ignore.is_hidden(".gitignore"))

    def test_nested_rules_override_ancestors_and_are_directory_relative(self) -> None:
        self.write_rules("", "*.md\n")
        self.write_rules("notes", "!draft.md\nlocal/**/*.tmp\n")

        self.assertFalse(self.ignore.is_hidden("notes/draft.md"))
        self.assertTrue(self.ignore.is_hidden("notes/other.md"))
        self.assertTrue(self.ignore.is_hidden("notes/local/a/b.tmp"))
        self.assertFalse(self.ignore.is_hidden("notes/local/a/b.txt"))

    def test_anchoring_character_classes_escaping_and_trailing_space(self) -> None:
        self.write_rules(
            "",
            "\ufeff/root-only.log\n**/generated?.[ch]\n[ab]eta?.txt\n"
            "\\#literal.txt\n\\!literal.txt\ntrailing\\ \n",
        )

        self.assertTrue(self.ignore.is_hidden("root-only.log"))
        self.assertFalse(self.ignore.is_hidden("nested/root-only.log"))
        self.assertTrue(self.ignore.is_hidden("nested/generated1.c"))
        self.assertTrue(self.ignore.is_hidden("beta2.txt"))
        self.assertTrue(self.ignore.is_hidden("#literal.txt"))
        self.assertTrue(self.ignore.is_hidden("!literal.txt"))
        self.assertTrue(self.ignore.is_hidden("trailing "))

    def test_reserved_directories_and_relative_path_validation(self) -> None:
        self.assertTrue(self.ignore.is_internal_path(".git/config"))
        self.assertTrue(self.ignore.is_internal_path("nested/.acornwiki/state"))
        self.assertTrue(self.ignore.is_excluded(".git/config"))
        self.assertFalse(self.ignore.is_internal_path(".gitignore"))
        self.assertFalse(self.ignore.is_internal_path(".acornwikiignore"))
        self.assertFalse(self.ignore.is_hidden(""))
        for relative in ("../outside", "C:/outside", "/outside"):
            with self.subTest(relative=relative), self.assertRaises(ValueError):
                self.ignore.is_hidden(relative)

    def test_invalidate_reloads_cached_missing_rules(self) -> None:
        self.assertFalse(self.ignore.is_hidden("secret.md"))
        revision = self.ignore.revision
        (self.root / ".acornwikiignore").write_text("secret.md\n", encoding="utf-8")

        self.ignore.invalidate()

        self.assertGreater(self.ignore.revision, revision)
        self.assertTrue(self.ignore.is_hidden("secret.md"))

    def test_pathspec_invalid_bracket_range_does_not_drop_valid_rules(self) -> None:
        # pathspec 1.1.1 ignores invalid gitignore bracket ranges like Git.
        self.write_rules("", "*.md\n[z-a]\n")
        self.assertTrue(self.ignore.is_hidden("draft.md"))

    def test_invalid_rule_line_does_not_discard_valid_rules(self) -> None:
        original = GitIgnoreSpec.from_lines

        def reject_bad_line(lines: Iterable[str]) -> GitIgnoreSpec:
            values = list(lines)
            if "[invalid" in values:
                raise GitIgnorePatternError("invalid pattern in test")
            return original(values)

        self.write_rules("", "*.md\n[invalid\n")
        with patch.object(GitIgnoreSpec, "from_lines", side_effect=reject_bad_line):
            self.assertTrue(self.ignore.is_hidden("draft.md"))


class FileTreeIgnoreTests(unittest.TestCase):
    def test_scan_dir_omits_hidden_and_internal_entries(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "hidden").mkdir()
            (root / ".git").mkdir()
            (root / ".acornwiki").mkdir()
            (root / "visible.md").touch()
            (root / ".acornwikiignore").write_text("hidden/\n", encoding="utf-8")
            ignore = WorkspaceIgnore(root)

            names = {item["name"] for item in scan_dir(root, ignore=ignore)}

            self.assertEqual(names, {".acornwikiignore", "visible.md"})

    def test_rule_file_watcher_invalidates_cached_tree_visibility(self) -> None:
        with ExitStack() as cleanup:
            root = Path(cleanup.enter_context(tempfile.TemporaryDirectory()))
            (root / "visible.md").touch()
            (root / "hidden.md").touch()
            tree = FileTree(root, lambda: None)
            cleanup.callback(tree.close)
            tree.set_visible("", True)
            wait_until(lambda: directory(tree, "")["items"] is not None)
            self.assertIn(
                "hidden.md",
                {item["name"] for item in directory(tree, "")["items"] or []},
            )
            revision = tree.ignore.revision

            (root / ".acornwikiignore").write_text("hidden.md\n", encoding="utf-8")

            wait_until(
                lambda: (
                    directory(tree, "")["items"] is not None
                    and "hidden.md"
                    not in {item["name"] for item in directory(tree, "")["items"] or []}
                )
            )
            self.assertGreater(tree.ignore.revision, revision)


class WatcherCallbackOrderTests(unittest.TestCase):
    def test_ignore_rules_are_invalidated_before_database_callback(self) -> None:
        from watchdog.events import FileModifiedEvent

        with ExitStack() as cleanup:
            root = Path(cleanup.enter_context(tempfile.TemporaryDirectory())).resolve()
            ignore_path = root / ".acornwikiignore"
            ignore_path.write_text("secret.md\n", encoding="utf-8")
            callback_revisions: list[int] = []

            tree_reference: list[FileTree] = []

            def record_callback(
                _source: Path,
                _destination: Path | None,
                _is_directory: bool,
            ) -> None:
                callback_revisions.append(tree_reference[0].ignore.revision)

            tree = FileTree(
                root,
                lambda: None,
                notify_change=record_callback,
            )
            tree_reference.append(tree)
            cleanup.callback(tree.close)
            handler = ChangeHandler(tree)
            handler.on_any_event(FileModifiedEvent(str(root / ".acornwikiignore")))

            self.assertEqual(callback_revisions, [tree.ignore.revision])
            self.assertGreater(tree.ignore.revision, 0)
