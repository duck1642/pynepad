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
            self.root / relative / ".pynepadignore"
            if relative
            else self.root / ".pynepadignore"
        )
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf-8")
        self.ignore.invalidate(relative or None)

    def test_git_ignore_patterns_and_parent_pruning(self) -> None:
        self.write_rules("", "# comment\n*.md\n!keep.md\narchive/\n")
        (self.root / "archive").mkdir()
        (self.root / "archive" / ".pynepadignore").write_text(
            "!public.md\n", encoding="utf-8"
        )

        self.assertTrue(self.ignore.is_hidden("draft.md"))
        self.assertFalse(self.ignore.is_hidden("keep.md"))
        self.assertFalse(self.ignore.is_hidden("notes/keep.md"))
        self.assertTrue(self.ignore.is_hidden("archive", is_directory=True))
        self.assertTrue(self.ignore.is_hidden("archive/public.md"))
        self.assertFalse(self.ignore.is_hidden(".pynepadignore"))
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
        self.assertTrue(self.ignore.is_internal_path("nested/.pynepad/state"))
        self.assertTrue(self.ignore.is_excluded(".git/config"))
        self.assertFalse(self.ignore.is_internal_path(".gitignore"))
        self.assertFalse(self.ignore.is_internal_path(".pynepadignore"))
        self.assertFalse(self.ignore.is_hidden(""))
        for relative in ("../outside", "C:/outside", "/outside"):
            with self.subTest(relative=relative), self.assertRaises(ValueError):
                self.ignore.is_hidden(relative)

    def test_invalidate_reloads_cached_missing_rules(self) -> None:
        self.assertFalse(self.ignore.is_hidden("secret.md"))
        revision = self.ignore.revision
        (self.root / ".pynepadignore").write_text("secret.md\n", encoding="utf-8")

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
            (root / ".pynepad").mkdir()
            (root / "visible.md").touch()
            (root / ".pynepadignore").write_text("hidden/\n", encoding="utf-8")
            ignore = WorkspaceIgnore(root)

            names = {item["name"] for item in scan_dir(root, ignore=ignore)}

            self.assertEqual(names, {".pynepadignore", "visible.md"})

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

            (root / ".pynepadignore").write_text("hidden.md\n", encoding="utf-8")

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
            ignore_path = root / ".pynepadignore"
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
            handler.on_any_event(FileModifiedEvent(str(root / ".pynepadignore")))

            self.assertEqual(callback_revisions, [tree.ignore.revision])
            self.assertGreater(tree.ignore.revision, 0)


class WalkVisibleParityTests(unittest.TestCase):
    def setUp(self) -> None:
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()

    def _collect_walk_visible(
        self, ignore: WorkspaceIgnore, start: Path | None = None
    ) -> tuple[set[str], set[str]]:
        dirs: set[str] = set()
        files: set[str] = set()
        for dir_rel, _dir_path, visible_dirs, visible_files in ignore.walk_visible(start):
            prefix = f"{dir_rel}/" if dir_rel else ""
            for entry in visible_dirs:
                dirs.add(f"{prefix}{entry.name}")
            for entry in visible_files:
                files.add(f"{prefix}{entry.name}")
        return dirs, files

    def _collect_reference(self, ignore: WorkspaceIgnore) -> tuple[set[str], set[str]]:
        import os

        dirs: set[str] = set()
        files: set[str] = set()
        for folder, subdirs, filenames in os.walk(self.root, followlinks=False):
            parent = Path(folder)
            rel_parent = parent.relative_to(self.root).as_posix()
            prefix = "" if rel_parent == "." else f"{rel_parent}/"
            kept: list[str] = []
            for name in subdirs:
                rel = f"{prefix}{name}"
                if not ignore.is_hidden(rel, is_directory=True):
                    dirs.add(rel)
                    kept.append(name)
            subdirs[:] = kept
            for name in filenames:
                rel = f"{prefix}{name}"
                if not ignore.is_hidden(rel, is_directory=False):
                    files.add(rel)
        return dirs, files

    def test_walk_visible_matches_is_hidden_with_nested_negation_and_rules(self) -> None:
        (self.root / ".pynepadignore").write_text(
            "*.md\n!keep.md\narchive/\nbuild/\n", encoding="utf-8"
        )
        (self.root / ".gitignore").write_text("*.md\n", encoding="utf-8")
        (self.root / "keep.md").touch()
        (self.root / "drop.md").touch()
        (self.root / "archive" / "sub").mkdir(parents=True)
        (self.root / "archive" / ".pynepadignore").write_text("!public.md\n", encoding="utf-8")
        (self.root / "archive" / "public.md").touch()
        (self.root / "notes" / "local" / "a").mkdir(parents=True)
        (self.root / "notes" / ".pynepadignore").write_text(
            "!draft.md\nlocal/**/*.tmp\n", encoding="utf-8"
        )
        (self.root / "notes" / "draft.md").touch()
        (self.root / "notes" / "other.md").touch()
        (self.root / "notes" / "local" / "a" / "b.tmp").touch()
        (self.root / "notes" / "local" / "a" / "b.txt").touch()
        (self.root / ".git").mkdir()
        (self.root / ".git" / "config").touch()
        (self.root / ".pynepad").mkdir()
        (self.root / ".pynepad" / "state").touch()
        internal = self.root / "internal_data"
        internal.mkdir()
        (internal / "secret.md").touch()

        ignore = WorkspaceIgnore(self.root, internal_directories=(internal,))
        walk_dirs, walk_files = self._collect_walk_visible(ignore)
        ref_dirs, ref_files = self._collect_reference(ignore)

        self.assertEqual(walk_dirs, ref_dirs)
        self.assertEqual(walk_files, ref_files)
        self.assertIn(".pynepadignore", walk_files)
        self.assertIn("notes/.pynepadignore", walk_files)
        self.assertIn(".gitignore", walk_files)
        self.assertNotIn("archive/public.md", walk_files)
        self.assertNotIn("internal_data", walk_dirs)
        self.assertTrue(ignore.has_nested_ignore_files())
        self.assertEqual(ignore.nested_ignore_dirs(), ("notes",))
        self.assertEqual(
            ignore.root_rules_text(), "*.md\n!keep.md\narchive/\nbuild/\n"
        )

    def test_walk_visible_handles_malformed_rules_and_non_root_start(self) -> None:
        (self.root / "sub" / "deep").mkdir(parents=True)
        (self.root / ".pynepadignore").write_text("*.log\n[invalid\n", encoding="utf-8")
        (self.root / "sub" / "a.log").touch()
        (self.root / "sub" / "deep" / "b.md").touch()
        original = GitIgnoreSpec.from_lines

        def reject_bad_line(lines: Iterable[str]) -> GitIgnoreSpec:
            values = list(lines)
            if "[invalid" in values:
                raise GitIgnorePatternError("invalid pattern in test")
            return original(values)

        ignore = WorkspaceIgnore(self.root)
        with patch.object(GitIgnoreSpec, "from_lines", side_effect=reject_bad_line):
            walk_dirs, walk_files = self._collect_walk_visible(ignore, self.root / "sub")
        self.assertEqual(walk_dirs, {"sub/deep"})
        self.assertEqual(walk_files, {"sub/deep/b.md"})

    def test_walk_visible_skips_absent_ignore_stat_and_rejects_junctions(self) -> None:
        import os
        import stat
        from types import SimpleNamespace

        (self.root / "plain").mkdir()
        (self.root / "plain" / "ok.md").touch()
        (self.root / "linked").mkdir()
        (self.root / "linked" / "escape.md").touch()
        (self.root / "denied").mkdir()

        ignore = WorkspaceIgnore(self.root)
        original_scandir = os.scandir

        class _FakeEntry:
            def __init__(self, real: os.DirEntry[str]) -> None:
                self._real = real
                self.name = real.name
                self.path = real.path

            def is_dir(self, *, follow_symlinks: bool = True) -> bool:
                return self._real.is_dir(follow_symlinks=follow_symlinks)

            def stat(self, *, follow_symlinks: bool = True) -> object:
                assert not follow_symlinks
                if self.name == "linked":
                    return SimpleNamespace(
                        st_mode=stat.S_IFDIR,
                        st_reparse_tag=getattr(stat, "IO_REPARSE_TAG_MOUNT_POINT", 0),
                    )
                if self.name == "denied":
                    raise PermissionError(5, "Access is denied", self.path)
                return self._real.stat(follow_symlinks=False)

        class _FakeScan:
            def __init__(self, inner: object) -> None:
                self._inner = inner

            def __enter__(self) -> list[_FakeEntry]:
                with self._inner as entries:  # type: ignore[attr-defined]
                    return [_FakeEntry(entry) for entry in entries]

            def __exit__(self, *args: object) -> None:
                return None

        def fake_scandir(path: str | os.PathLike[str] = ".") -> object:
            inner = original_scandir(path)
            if Path(path) == self.root:
                return _FakeScan(inner)
            return inner

        errors: list[OSError] = []
        with (
            patch("sys.platform", "win32"),
            patch.object(stat, "IO_REPARSE_TAG_MOUNT_POINT", 0xA0000003, create=True),
            patch.object(Path, "resolve", side_effect=AssertionError("unexpected resolve()")),
        ):
            dirs: set[str] = set()
            files: set[str] = set()
            for dir_rel, _dir_path, visible_dirs, visible_files in ignore.walk_visible(
                self.root, on_error=errors.append, scandir=fake_scandir
            ):
                prefix = f"{dir_rel}/" if dir_rel else ""
                dirs.update(f"{prefix}{e.name}" for e in visible_dirs)
                files.update(f"{prefix}{e.name}" for e in visible_files)

        self.assertEqual(dirs, {"plain"})
        self.assertEqual(files, {"plain/ok.md"})
        self.assertEqual(len(errors), 1)
        self.assertIsInstance(errors[0], PermissionError)

    def test_selective_directory_invalidation(self) -> None:
        from watchdog.events import DirCreatedEvent, DirDeletedEvent

        with ExitStack() as cleanup:
            root = Path(cleanup.enter_context(tempfile.TemporaryDirectory())).resolve()
            (root / "notes").mkdir()
            (root / "notes" / "visible.md").touch()
            (root / "with_ignore").mkdir()
            (root / "with_ignore" / ".pynepadignore").write_text("secret.md\n", encoding="utf-8")
            (root / "with_ignore" / "secret.md").touch()

            tree = FileTree(root, lambda: None)
            cleanup.callback(tree.close)
            handler = ChangeHandler(tree)

            # Warm cache for root, notes, and with_ignore.
            self.assertFalse(tree.ignore.is_hidden("notes/visible.md"))
            self.assertTrue(tree.ignore.is_hidden("with_ignore/secret.md"))
            rev_before = tree.ignore.revision

            # Unrelated new directory must not wipe the cache or bump revision.
            (root / "brand_new").mkdir()
            handler.on_any_event(DirCreatedEvent(str(root / "brand_new")))
            self.assertEqual(tree.ignore.revision, rev_before)
            self.assertIn(("with_ignore",), tree.ignore._cache)

            # Recreating a previously cached dir that now has .pynepadignore evicts that subtree only.
            (root / "notes" / ".pynepadignore").write_text("visible.md\n", encoding="utf-8")
            handler.on_any_event(DirCreatedEvent(str(root / "notes")))
            self.assertGreater(tree.ignore.revision, rev_before)
            self.assertIn(("with_ignore",), tree.ignore._cache)
            self.assertTrue(tree.ignore.is_hidden("notes/visible.md"))

            # Deleting a directory containing a known ignore file bumps revision and drops it.
            rev_before_delete = tree.ignore.revision
            handler.on_any_event(DirDeletedEvent(str(root / "with_ignore")))
            self.assertGreater(tree.ignore.revision, rev_before_delete)
            self.assertNotIn(("with_ignore",), tree.ignore._ignore_dirs)

    def test_fast_basename_matcher_matches_pathspec_and_falls_back_safely(self) -> None:
        from backend.services.workspace_ignore import _compile_fast_matcher

        simple_rules = "__pycache__/\n*.pyc\n*.egg-info/\nsync.ffs_db\n# comment\n\n"
        fast = _compile_fast_matcher(simple_rules)
        self.assertIsNotNone(fast)
        assert fast is not None
        spec = GitIgnoreSpec.from_lines(simple_rules.splitlines())
        for name in (
            "__pycache__",
            "foo.pyc",
            ".pyc",
            "pkg.egg-info",
            ".egg-info",
            "sync.ffs_db",
            "notes.md",
            ".pynepadignore",
            "Sync.ffs_db",
        ):
            for is_dir in (False, True):
                candidate = f"{name}/" if is_dir else name
                expected = spec.check_file(candidate).include is True
                self.assertEqual(fast.matches(name, is_dir), expected, candidate)

        # Complex rules must fall back cleanly to pathspec.
        for complex_rules in (
            "*.md\n!keep.md\n",
            "/root-only.log\n",
            "dir/file.txt\n",
            "foo?.txt\n",
            "[ab].txt\n",
            "foo*bar.txt\n",
            "\\#literal\n",
            "trailing \n",
            "café.txt\n",
        ):
            self.assertIsNone(_compile_fast_matcher(complex_rules), complex_rules)

        # Verify nested positive-only rules override nothing from parent negation.
        (self.root / ".pynepadignore").write_text("*.md\n!keep.md\n", encoding="utf-8")
        (self.root / "sub").mkdir()
        (self.root / "sub" / ".pynepadignore").write_text("*.tmp\nkeep.md\n", encoding="utf-8")
        (self.root / "sub" / "keep.md").touch()
        (self.root / "sub" / "a.tmp").touch()
        (self.root / "sub" / "b.txt").touch()
        ignore = WorkspaceIgnore(self.root)
        walk_dirs, walk_files = self._collect_walk_visible(ignore)
        ref_dirs, ref_files = self._collect_reference(ignore)
        self.assertEqual(walk_dirs, ref_dirs)
        self.assertEqual(walk_files, ref_files)
        self.assertNotIn("sub/keep.md", walk_files)
        self.assertNotIn("sub/a.tmp", walk_files)
        self.assertIn("sub/b.txt", walk_files)
