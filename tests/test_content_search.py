"""Exercise literal workspace content search and editor snapshot handling."""

import stat
import sys
import tempfile
import threading
import unittest
from collections.abc import Sequence
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from backend.modules.notes import TEXT_FILE_MAX_BYTES
from backend.services.content_search import (
    CaseMode,
    SearchResponse,
    SearchSnapshot,
    search_content,
)
from backend.services.workspace_ignore import WorkspaceIgnore


class ContentSearchTests(unittest.TestCase):
    def setUp(self) -> None:
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name).resolve()

    def search(
        self,
        query: str,
        *,
        case_mode: CaseMode = "ignore_case",
        path_filter: str | None = None,
        extensions: Sequence[str] | None = None,
        limit: int = 500,
        cancelled: threading.Event | None = None,
        snapshots: Sequence[SearchSnapshot] = (),
        ignore: WorkspaceIgnore | None = None,
    ) -> SearchResponse:
        return search_content(
            self.root,
            query,
            case_mode=case_mode,
            path_filter=path_filter,
            extensions=extensions,
            limit=limit,
            cancelled=cancelled,
            snapshots=snapshots,
            ignore=ignore,
        )

    def test_literal_case_modes_and_utf16_columns(self) -> None:
        prefix = "🙂 Café "
        (self.root / "unicode.md").write_text(
            f"{prefix}Needle and needle\n", encoding="utf-8"
        )

        insensitive = self.search("NEEDLE")
        self.assertIsNone(insensitive["error"])
        insensitive_hits = insensitive["results"]
        self.assertEqual(len(insensitive_hits), 1)
        hit = insensitive_hits[0]
        self.assertEqual(hit["path"], "unicode.md")
        self.assertEqual(hit["line"], 1)
        self.assertEqual(hit["column"], len(prefix.encode("utf-16-le")) // 2 + 1)
        self.assertIn("Needle", hit["excerpt"])

        sensitive = self.search("NEEDLE", case_mode="match_case")
        self.assertEqual(sensitive["results"], [])
        exact = self.search("needle", case_mode="match_case")
        exact_hits = exact["results"]
        self.assertEqual(len(exact_hits), 1)
        exact_hit = exact_hits[0]
        exact_prefix = f"{prefix}Needle and "
        self.assertEqual(
            exact_hit["column"], len(exact_prefix.encode("utf-16-le")) // 2 + 1
        )

    def test_snapshots_supersede_disk_and_use_same_rg_case_behavior(self) -> None:
        (self.root / "dirty.md").write_text("needle on disk\n", encoding="utf-8")
        snapshots: list[SearchSnapshot] = [
            {"path": "dirty.md", "content": "nothing in the editor\n"}
        ]
        hidden_disk_hit = self.search("needle", snapshots=snapshots)
        self.assertEqual(hidden_disk_hit["results"], [])

        snapshots[0]["content"] = "🙂 CAFÉ Straße\n"
        accented = self.search("café", snapshots=snapshots)
        accented_hits = accented["results"]
        self.assertEqual(len(accented_hits), 1)
        accented_hit = accented_hits[0]
        self.assertEqual(accented_hit["path"], "dirty.md")
        self.assertEqual(accented_hit["column"], 4)

        disk_file = self.root / "case.md"
        disk_file.write_text("Straße\n", encoding="utf-8")
        snapshots[0]["content"] = "Straße\n"
        disk_case = self.search("STRASSE")
        snapshot_case = self.search("STRASSE", snapshots=snapshots)
        # ripgrep uses the same Unicode case matching for both sources. In
        # particular, a multi-character fold cannot diverge in editor buffers.
        self.assertEqual(bool(disk_case["results"]), bool(snapshot_case["results"]))

    def test_visibility_external_types_and_filters(self) -> None:
        (self.root / ".pynepadignore").write_text("private/\n", encoding="utf-8")
        (self.root / "visible.py").write_text("needle\n", encoding="utf-8")
        (self.root / "visible.md").write_text("needle\n", encoding="utf-8")
        (self.root / "private").mkdir()
        (self.root / "private" / "hidden.md").write_text("needle\n", encoding="utf-8")
        (self.root / ".git").mkdir()
        (self.root / ".git" / "hidden.md").write_text("needle\n", encoding="utf-8")
        (self.root / ".pynepad").mkdir()
        (self.root / ".pynepad" / "hidden.md").write_text(
            "needle\n", encoding="utf-8"
        )
        (self.root / "image.png").write_text("needle\n", encoding="utf-8")

        search = self.search(
            "needle",
            ignore=WorkspaceIgnore(self.root),
            snapshots=[{"path": "private/hidden.md", "content": "needle\n"}],
        )
        paths = {hit["path"] for hit in search["results"]}
        self.assertEqual(paths, {"visible.py", "visible.md"})

        filtered = self.search("needle", path_filter="VISIBLE", extensions=["md"])
        filtered_paths = {hit["path"] for hit in filtered["results"]}
        self.assertEqual(filtered_paths, {"visible.md"})

        no_extension_filter = self.search("needle", extensions=[])
        unfiltered_paths = {hit["path"] for hit in no_extension_filter["results"]}
        self.assertEqual(unfiltered_paths, {"visible.py", "visible.md"})

    def test_only_editor_openable_text_content_is_returned(self) -> None:
        (self.root / "valid.txt").write_text("needle\n", encoding="utf-8")
        (self.root / "binary.txt").write_bytes(b"needle\x00\n")
        (self.root / "latin1.txt").write_bytes(b"needle \xff\n")
        (self.root / "too-large.txt").write_bytes(
            b"needle\n" + b"x" * TEXT_FILE_MAX_BYTES
        )
        (self.root / "large-note.md").write_bytes(
            b"needle\n" + b"x" * TEXT_FILE_MAX_BYTES
        )
        (self.root / "external.pdf").write_text("needle\n", encoding="utf-8")

        response = self.search("needle")
        paths = {hit["path"] for hit in response["results"]}
        self.assertEqual(paths, {"valid.txt", "large-note.md"})

    def test_result_limit_and_pre_cancel(self) -> None:
        for index in range(4):
            (self.root / f"note-{index}.md").write_text("needle\n", encoding="utf-8")
        limited = self.search("needle", limit=2)
        self.assertEqual(len(limited["results"]), 2)
        self.assertTrue(limited["truncated"])

        cancelled = threading.Event()
        cancelled.set()
        response = self.search("needle", cancelled=cancelled)
        self.assertTrue(response["cancelled"])
        self.assertEqual(response["results"], [])

    def test_path_arguments_handle_spaces_and_leading_dashes(self) -> None:
        spaced = self.root / "folder with spaces"
        spaced.mkdir()
        unusual = spaced / "line break.md"
        unusual.write_text("needle needle\n", encoding="utf-8")
        (self.root / "-dash.md").write_text("needle\n", encoding="utf-8")

        response = self.search("needle")
        paths = {hit["path"] for hit in response["results"]}
        self.assertEqual(paths, {"folder with spaces/line break.md", "-dash.md"})
        self.assertEqual(len(response["results"]), 2)

    def test_disk_candidates_use_one_no_follow_stat_and_skip_unsafe_files(self) -> None:
        import os

        candidates = ["plain.md", "symlink.md", "denied.md"]
        allowed = {"plain.md"}
        if sys.platform == "win32":
            candidates += ["junction.md", "cloud.md"]
            allowed.add("cloud.md")
        for name in candidates:
            (self.root / name).write_text("needle", encoding="utf-8")

        original_scandir = os.scandir
        calls: list[str] = []

        class _FakeEntry:
            def __init__(self, real: os.DirEntry[str]) -> None:
                self._real = real
                self.name = real.name
                self.path = real.path

            def is_dir(self, *, follow_symlinks: bool = True) -> bool:
                return self._real.is_dir(follow_symlinks=follow_symlinks)

            def stat(self, *, follow_symlinks: bool = True) -> object:
                assert not follow_symlinks
                calls.append(self.name)
                if self.name == "denied.md":
                    raise PermissionError("metadata unavailable")
                mode = stat.S_IFLNK if self.name == "symlink.md" else stat.S_IFREG
                tag = 0
                if self.name == "junction.md":
                    tag = stat.IO_REPARSE_TAG_MOUNT_POINT
                elif self.name == "cloud.md":
                    tag = 0x9000001A
                return SimpleNamespace(st_mode=mode, st_size=6, st_reparse_tag=tag)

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

        with (
            patch("backend.services.content_search._find_ripgrep", return_value="rg"),
            patch(
                "backend.services.content_search._try_fast_disk_search",
                return_value=None,
            ),
            patch("backend.services.content_search.os.scandir", fake_scandir),
            patch(
                "backend.services.content_search._run_rg",
                return_value=(False, False, None),
            ) as run,
        ):
            result = self.search("needle")
        self.assertCountEqual(calls, candidates)
        self.assertEqual(set(run.call_args.kwargs["paths"]), allowed)
        self.assertEqual(result["error"], "metadata unavailable")

    def test_read_searchable_content_avoids_resolve_and_rejects_links(self) -> None:
        from backend.services.content_search import _read_searchable_content

        sub = self.root / "sub"
        sub.mkdir()
        (sub / "ok.md").write_text("hello", encoding="utf-8")
        (self.root / "root.md").write_text("world", encoding="utf-8")

        with patch.object(
            Path, "resolve", side_effect=AssertionError("unexpected resolve()")
        ):
            self.assertEqual(_read_searchable_content(self.root, "root.md"), "world")
            self.assertEqual(_read_searchable_content(self.root, "sub/ok.md"), "hello")
            self.assertIsNone(_read_searchable_content(self.root, "../outside.md"))

        original_stat = Path.stat

        def fake_stat(candidate: Path, *, follow_symlinks: bool = True) -> object:
            if candidate == sub:
                self.assertFalse(follow_symlinks)
                if sys.platform == "win32":
                    return SimpleNamespace(
                        st_mode=stat.S_IFDIR,
                        st_reparse_tag=stat.IO_REPARSE_TAG_MOUNT_POINT,
                    )
                return SimpleNamespace(st_mode=stat.S_IFLNK)
            return original_stat(candidate, follow_symlinks=follow_symlinks)

        with patch.object(Path, "stat", fake_stat):
            self.assertIsNone(_read_searchable_content(self.root, "sub/ok.md"))

    def test_snapshot_path_must_remain_inside_workspace(self) -> None:
        with self.assertRaises(ValueError):
            self.search(
                "needle",
                snapshots=[{"path": "../outside.md", "content": "needle"}],
            )

    def test_argument_length_matches_list2cmdline(self) -> None:
        import subprocess

        from backend.services.content_search import _argument_length, _command_units

        samples = [
            "area-00/group-00/record-00001.md",
            "notlar/özet-dosya.md",
            "folder with spaces/file.md",
            'quote"name.md',
            "tab\there.md",
            "back\\slash.md",
            "emoji-🙂.md",
            "-leading-dash.md",
        ]
        for sample in samples:
            with self.subTest(sample=sample):
                expected = _command_units(subprocess.list2cmdline([sample])) + 1
                self.assertEqual(_argument_length(sample), expected)

    def test_fast_path_root_ignore_dotfiles_internal_and_external_types(self) -> None:
        (self.root / ".pynepadignore").write_text("private/\n*.secret\n", encoding="utf-8")
        (self.root / ".gitignore").write_text("keep.md\n", encoding="utf-8")
        (self.root / "keep.md").write_text("needle\n", encoding="utf-8")
        (self.root / "note.secret").write_text("needle\n", encoding="utf-8")
        (self.root / "private").mkdir()
        (self.root / "private" / "hidden.md").write_text("needle\n", encoding="utf-8")
        (self.root / ".git").mkdir()
        (self.root / ".git" / "config").write_text("needle\n", encoding="utf-8")
        (self.root / "sub" / ".pynepad").mkdir(parents=True)
        (self.root / "sub" / ".pynepad" / "state.md").write_text("needle\n", encoding="utf-8")
        internal = self.root / "internal_data"
        internal.mkdir()
        (internal / "secret.md").write_text("needle\n", encoding="utf-8")
        (self.root / "photo.PNG").write_text("needle\n", encoding="utf-8")
        (self.root / ".png").write_text("needle\n", encoding="utf-8")
        (self.root / "dir.png").mkdir()
        (self.root / "dir.png" / "inside.txt").write_text("needle\n", encoding="utf-8")
        # Include searchable marker in .pynepadignore and .gitignore.
        (self.root / ".pynepadignore").write_text(
            "private/\n*.secret\n# needle\n", encoding="utf-8"
        )
        (self.root / ".gitignore").write_text("keep.md\n# needle\n", encoding="utf-8")

        ignore = WorkspaceIgnore(self.root, internal_directories=(internal,))
        with patch(
            "backend.services.content_search._search_disk_walked",
            side_effect=AssertionError("expected fast path"),
        ):
            response = self.search("needle", ignore=ignore)

        self.assertIsNone(response["error"])
        paths = {hit["path"] for hit in response["results"]}
        self.assertEqual(
            paths,
            {".pynepadignore", ".gitignore", "keep.md", ".png", "dir.png/inside.txt"},
        )

    def test_fast_path_cold_nested_ignore_falls_back_with_exact_parity(self) -> None:
        (self.root / ".pynepadignore").write_text("ignored_root/\n", encoding="utf-8")
        (self.root / "ignored_root").mkdir()
        (self.root / "ignored_root" / ".pynepadignore").write_text(
            "!unignored.md\n", encoding="utf-8"
        )
        (self.root / "ignored_root" / "unignored.md").write_text(
            "needle\n", encoding="utf-8"
        )
        (self.root / "visible.md").write_text("needle\n", encoding="utf-8")
        (self.root / "sub").mkdir()
        (self.root / "sub" / "ok.md").write_text("needle\n", encoding="utf-8")
        (self.root / "sub" / "secret.md").write_text("needle\n", encoding="utf-8")
        (self.root / "sub" / ".pynepadignore").write_text(
            "secret.md\n", encoding="utf-8"
        )

        cold_ignore = WorkspaceIgnore(self.root)
        self.assertFalse(cold_ignore.has_nested_ignore_files())
        fast_or_fallback = self.search("needle", ignore=cold_ignore)
        self.assertIsNone(fast_or_fallback["error"])

        forced_walk = WorkspaceIgnore(self.root)
        with patch(
            "backend.services.content_search._try_fast_disk_search",
            return_value=None,
        ):
            baseline = self.search("needle", ignore=forced_walk)

        self.assertEqual(
            {hit["path"] for hit in fast_or_fallback["results"]},
            {hit["path"] for hit in baseline["results"]},
        )
        self.assertEqual(
            {hit["path"] for hit in fast_or_fallback["results"]},
            {"visible.md", "sub/ok.md"},
        )

    def test_fast_path_ignored_dir_nested_ignore_stays_on_fast_path(self) -> None:
        (self.root / ".pynepadignore").write_text("ignored/\n", encoding="utf-8")
        (self.root / "ignored").mkdir()
        (self.root / "ignored" / ".pynepadignore").write_text(
            "x.md\n", encoding="utf-8"
        )
        (self.root / "ignored" / "hit.md").write_text("needle\n", encoding="utf-8")
        (self.root / "visible.md").write_text("needle\n", encoding="utf-8")

        with patch(
            "backend.services.content_search._search_disk_walked",
            side_effect=AssertionError("expected fast path"),
        ):
            response = self.search("needle", ignore=WorkspaceIgnore(self.root))

        self.assertIsNone(response["error"])
        self.assertEqual({hit["path"] for hit in response["results"]}, {"visible.md"})

    def test_fast_path_extensions_do_not_bypass_ignore_rules(self) -> None:
        (self.root / ".pynepadignore").write_text("private/\n", encoding="utf-8")
        (self.root / "private").mkdir()
        (self.root / "private" / "hidden.md").write_text("needle\n", encoding="utf-8")
        (self.root / ".git").mkdir()
        (self.root / ".git" / "hidden.md").write_text("needle\n", encoding="utf-8")
        (self.root / ".md").write_text("needle\n", encoding="utf-8")
        (self.root / "visible.md").write_text("needle\n", encoding="utf-8")
        (self.root / "visible.txt").write_text("needle\n", encoding="utf-8")

        with patch(
            "backend.services.content_search._search_disk_walked",
            side_effect=AssertionError("expected fast path"),
        ):
            md_only = self.search(
                "needle", extensions=["md"], ignore=WorkspaceIgnore(self.root)
            )
            png_only = self.search(
                "needle", extensions=["png"], ignore=WorkspaceIgnore(self.root)
            )

        self.assertIsNone(md_only["error"])
        self.assertEqual({hit["path"] for hit in md_only["results"]}, {"visible.md"})
        self.assertIsNone(png_only["error"])
        self.assertEqual(png_only["results"], [])

    def test_brace_and_malformed_ignore_rules_behave_safely(self) -> None:
        from pathspec.gitignore import GitIgnoreSpec
        from pathspec.patterns.gitignore import GitIgnorePatternError

        # Brace expansion differs between rg globset and pathspec GitIgnoreSpec.
        (self.root / ".pynepadignore").write_text("*.{md,txt}\n", encoding="utf-8")
        (self.root / "a.md").write_text("needle\n", encoding="utf-8")
        (self.root / "b.txt").write_text("needle\n", encoding="utf-8")
        (self.root / "literal.{md,txt}").write_text("needle\n", encoding="utf-8")

        response = self.search("needle", ignore=WorkspaceIgnore(self.root))
        self.assertIsNone(response["error"])
        self.assertEqual(
            {hit["path"] for hit in response["results"]}, {"a.md", "b.txt"}
        )

        # Malformed lines are skipped without dropping usable rules.
        (self.root / ".pynepadignore").write_text(
            "*.log\n[z-a]\n[invalid\n", encoding="utf-8"
        )
        (self.root / "skip.log").write_text("needle\n", encoding="utf-8")
        (self.root / "keep.txt").write_text("needle\n", encoding="utf-8")
        original = GitIgnoreSpec.from_lines

        def reject_bad(lines: Sequence[str]) -> GitIgnoreSpec:
            values = list(lines)
            if "[invalid" in values:
                raise GitIgnorePatternError("invalid pattern in test")
            return original(values)

        with patch.object(GitIgnoreSpec, "from_lines", side_effect=reject_bad):
            sanitized = self.search("needle", ignore=WorkspaceIgnore(self.root))
        self.assertIsNone(sanitized["error"])
        self.assertEqual(
            {hit["path"] for hit in sanitized["results"]},
            {"a.md", "b.txt", "literal.{md,txt}", "keep.txt"},
        )

    def test_root_rule_hiding_ignore_filename_falls_back_for_nested_rules(self) -> None:
        (self.root / ".pynepadignore").write_text(".*\n", encoding="utf-8")
        (self.root / "visible.md").write_text("needle\n", encoding="utf-8")
        (self.root / "sub").mkdir()
        (self.root / "sub" / ".pynepadignore").write_text(
            "secret.md\n", encoding="utf-8"
        )
        (self.root / "sub" / "secret.md").write_text("needle\n", encoding="utf-8")
        (self.root / "sub" / "ok.md").write_text("needle\n", encoding="utf-8")

        response = self.search("needle", ignore=WorkspaceIgnore(self.root))
        self.assertIsNone(response["error"])
        self.assertEqual(
            {hit["path"] for hit in response["results"]}, {"visible.md", "sub/ok.md"}
        )

    def test_fast_path_asymmetric_size_limit_snapshots_and_path_substring(self) -> None:
        (self.root / "exact.txt").write_bytes(
            b"needle\n" + b"x" * (TEXT_FILE_MAX_BYTES - 7)
        )
        (self.root / "too-large.txt").write_bytes(
            b"needle\n" + b"x" * TEXT_FILE_MAX_BYTES
        )
        (self.root / "large.md").write_bytes(
            b"needle\n" + b"x" * TEXT_FILE_MAX_BYTES
        )
        (self.root / "dir[1]").mkdir()
        (self.root / "dir[1]" / "note.md").write_text("needle\n", encoding="utf-8")
        (self.root / "dir1").mkdir()
        (self.root / "dir1" / "note.md").write_text("needle\n", encoding="utf-8")

        with patch(
            "backend.services.content_search._search_disk_walked",
            side_effect=AssertionError("expected fast path"),
        ):
            all_hits = self.search(
                "needle",
                snapshots=[{"path": "exact.txt", "content": "replaced\n"}],
            )
            sub_hits = self.search("needle", path_filter="dir[1]")

        self.assertIsNone(all_hits["error"])
        self.assertEqual(
            {hit["path"] for hit in all_hits["results"]},
            {"large.md", "dir[1]/note.md", "dir1/note.md"},
        )
        self.assertEqual(
            {hit["path"] for hit in sub_hits["results"]}, {"dir[1]/note.md"}
        )

    def test_classify_rg_stderr_distinguishes_os_errors_from_fatal(self) -> None:
        from backend.services.content_search import _classify_rg_stderr

        with tempfile.TemporaryFile() as err_file:
            err_file.write(
                (
                    "rg: ./a\\.pytest-temp: Erişim engellendi. (os error 5)\n"
                    "rg: ./b\\.pytest-temp: Access is denied. (os error 5)\n"
                ).encode("utf-8")
            )
            fatal, io_error = _classify_rg_stderr(err_file, 2)
        self.assertIsNone(fatal)
        self.assertIsNotNone(io_error)
        self.assertIn("os error 5", io_error or "")

        with tempfile.TemporaryFile() as err_file:
            err_file.write(b"rg: regex parse error:\n    (?:[invalid)\n")
            fatal, io_error = _classify_rg_stderr(err_file, 2)
        self.assertIsNotNone(fatal)
        self.assertIsNone(io_error)

        with tempfile.TemporaryFile() as err_file:
            fatal, io_error = _classify_rg_stderr(err_file, 2)
        self.assertEqual(fatal, "Ripgrep exited with status 2")
        self.assertIsNone(io_error)

    def test_positive_only_nested_ignore_merges_on_fast_path(self) -> None:
        (self.root / "outer.log").write_text("needle\n", encoding="utf-8")
        proj = self.root / "proj"
        (proj / "sub" / "deep").mkdir(parents=True)
        (proj / "build").mkdir()
        (proj / "deep" / "build").mkdir(parents=True)
        (proj / "other").mkdir()
        (proj / ".pynepadignore").write_text(
            "*.log\nbuild/\n/anchored.txt\nsub/*.md\n",
            encoding="utf-8",
        )
        for rel in (
            "proj/a.log",
            "proj/deep/b.log",
            "proj/build/x.md",
            "proj/deep/build/y.md",
            "proj/other/build",
            "proj/anchored.txt",
            "proj/deep/anchored.txt",
            "proj/sub/hit.md",
            "proj/sub/deep/keep.md",
            "proj/ok.txt",
        ):
            (self.root / rel).write_text("needle\n", encoding="utf-8")

        expected = {
            "outer.log",
            "proj/other/build",
            "proj/deep/anchored.txt",
            "proj/sub/deep/keep.md",
            "proj/ok.txt",
        }
        cold_ignore = WorkspaceIgnore(self.root)
        with patch(
            "backend.services.content_search._search_disk_walked",
            side_effect=AssertionError("expected fast merged path"),
        ):
            cold = self.search("needle", ignore=cold_ignore)
        self.assertIsNone(cold["error"])
        self.assertEqual({hit["path"] for hit in cold["results"]}, expected)

        # Warm ignore already knows about nested ignore files and still stays fast.
        self.assertTrue(cold_ignore.has_nested_ignore_files())
        with patch(
            "backend.services.content_search._search_disk_walked",
            side_effect=AssertionError("expected fast merged path (warm)"),
        ):
            warm = self.search("needle", ignore=cold_ignore)
        self.assertIsNone(warm["error"])
        self.assertEqual({hit["path"] for hit in warm["results"]}, expected)

        with patch(
            "backend.services.content_search._try_fast_disk_search",
            return_value=None,
        ):
            walked = self.search("needle", ignore=WorkspaceIgnore(self.root))
        self.assertEqual({hit["path"] for hit in walked["results"]}, expected)

    def test_nested_ignore_with_negation_falls_back_zero_false_negatives(self) -> None:
        from backend.services.content_search import _search_disk_walked as real_walk

        (self.root / ".pynepadignore").write_text("*.md\n", encoding="utf-8")
        (self.root / "root_hidden.md").write_text("needle\n", encoding="utf-8")
        (self.root / "sub" / "deep").mkdir(parents=True)
        (self.root / "sub" / ".pynepadignore").write_text(
            "!keep.md\n", encoding="utf-8"
        )
        (self.root / "sub" / "keep.md").write_text("needle\n", encoding="utf-8")
        (self.root / "sub" / "drop.md").write_text("needle\n", encoding="utf-8")
        (self.root / "sub" / "deep" / ".pynepadignore").write_text(
            "!deep_keep.md\n", encoding="utf-8"
        )
        (self.root / "sub" / "deep" / "deep_keep.md").write_text(
            "needle\n", encoding="utf-8"
        )

        with patch(
            "backend.services.content_search._search_disk_walked",
            wraps=real_walk,
        ) as spy:
            response = self.search("needle", ignore=WorkspaceIgnore(self.root))

        self.assertEqual(spy.call_count, 1)
        self.assertIsNone(response["error"])
        self.assertEqual(
            {hit["path"] for hit in response["results"]},
            {"sub/keep.md", "sub/deep/deep_keep.md"},
        )

    def test_nested_ignore_brace_and_glob_meta_dir_fall_back(self) -> None:
        from backend.services.content_search import _search_disk_walked as real_walk

        brace_dir = self.root / "brace"
        brace_dir.mkdir()
        (brace_dir / ".pynepadignore").write_text("*.{md,txt}\n", encoding="utf-8")
        (brace_dir / "a.md").write_text("needle\n", encoding="utf-8")
        (brace_dir / "b.txt").write_text("needle\n", encoding="utf-8")
        (brace_dir / "c.{md,txt}").write_text("needle\n", encoding="utf-8")

        with patch(
            "backend.services.content_search._search_disk_walked",
            wraps=real_walk,
        ) as spy:
            brace_resp = self.search("needle", ignore=WorkspaceIgnore(self.root))

        self.assertEqual(spy.call_count, 1)
        self.assertIsNone(brace_resp["error"])
        self.assertEqual(
            {hit["path"] for hit in brace_resp["results"]},
            {"brace/a.md", "brace/b.txt"},
        )

        meta_dir = self.root / "dir[1]"
        meta_dir.mkdir()
        (meta_dir / ".pynepadignore").write_text("skip.md\n", encoding="utf-8")
        (meta_dir / "skip.md").write_text("needle\n", encoding="utf-8")
        (meta_dir / "keep.md").write_text("needle\n", encoding="utf-8")
        (brace_dir / ".pynepadignore").unlink()

        with patch(
            "backend.services.content_search._search_disk_walked",
            wraps=real_walk,
        ) as spy:
            meta_resp = self.search("needle", ignore=WorkspaceIgnore(self.root))

        self.assertEqual(spy.call_count, 1)
        self.assertIsNone(meta_resp["error"])
        self.assertEqual(
            {hit["path"] for hit in meta_resp["results"]},
            {
                "brace/a.md",
                "brace/b.txt",
                "brace/c.{md,txt}",
                "dir[1]/keep.md",
            },
        )

    def test_nested_ignore_escaped_syntax_and_self_hide_fall_back(self) -> None:
        from backend.services.content_search import _search_disk_walked as real_walk

        sub = self.root / "sub"
        sub.mkdir()
        (sub / "ok.md").write_text("needle\n", encoding="utf-8")
        (sub / "!bang.md").write_text("needle\n", encoding="utf-8")

        for rule_text in ("\\!bang.md\n", ".*\n", "x/*\n"):
            with self.subTest(rule_text=rule_text):
                (sub / ".pynepadignore").write_text(rule_text, encoding="utf-8")
                with patch(
                    "backend.services.content_search._search_disk_walked",
                    wraps=real_walk,
                ) as spy:
                    resp = self.search("needle", ignore=WorkspaceIgnore(self.root))
                self.assertEqual(spy.call_count, 1)
                self.assertIsNone(resp["error"])
                with patch(
                    "backend.services.content_search._try_fast_disk_search",
                    return_value=None,
                ):
                    walked = self.search("needle", ignore=WorkspaceIgnore(self.root))
                self.assertEqual(
                    {hit["path"] for hit in resp["results"]},
                    {hit["path"] for hit in walked["results"]},
                )

    def test_shallower_nested_ignore_hides_deeper_nested_ignore(self) -> None:
        outer = self.root / "outer"
        inner = outer / "inner"
        inner.mkdir(parents=True)
        (outer / ".pynepadignore").write_text("inner/\n", encoding="utf-8")
        (outer / "visible.md").write_text("needle\n", encoding="utf-8")
        (inner / ".pynepadignore").write_text("!unignored.md\n", encoding="utf-8")
        (inner / "unignored.md").write_text("needle\n", encoding="utf-8")

        with patch(
            "backend.services.content_search._search_disk_walked",
            side_effect=AssertionError("expected fast merged path"),
        ):
            resp = self.search("needle", ignore=WorkspaceIgnore(self.root))

        self.assertIsNone(resp["error"])
        self.assertEqual({hit["path"] for hit in resp["results"]}, {"outer/visible.md"})

        with patch(
            "backend.services.content_search._try_fast_disk_search",
            return_value=None,
        ):
            walked = self.search("needle", ignore=WorkspaceIgnore(self.root))
        self.assertEqual(
            {hit["path"] for hit in resp["results"]},
            {hit["path"] for hit in walked["results"]},
        )

    def test_nested_ignore_cap_overflow_falls_back(self) -> None:
        from backend.services.content_search import _search_disk_walked as real_walk

        for name in ("a", "b"):
            d = self.root / name
            d.mkdir()
            (d / ".pynepadignore").write_text("drop.md\n", encoding="utf-8")
            (d / "drop.md").write_text("needle\n", encoding="utf-8")
            (d / "keep.md").write_text("needle\n", encoding="utf-8")

        with (
            patch("backend.services.content_search.MAX_MERGED_NESTED_IGNORES", 1),
            patch(
                "backend.services.content_search._search_disk_walked",
                wraps=real_walk,
            ) as spy,
        ):
            resp = self.search("needle", ignore=WorkspaceIgnore(self.root))

        self.assertEqual(spy.call_count, 1)
        self.assertIsNone(resp["error"])
        self.assertEqual(
            {hit["path"] for hit in resp["results"]},
            {"a/keep.md", "b/keep.md"},
        )

    def test_nested_ignore_discovery_is_cached_until_invalidated(self) -> None:
        from backend.services.content_search import (
            _collect_visible_nested_ignores as real_collect,
        )

        sub = self.root / "sub"
        sub.mkdir()
        (sub / ".pynepadignore").write_text("hidden.md\n", encoding="utf-8")
        (sub / "hidden.md").write_text("needle\n", encoding="utf-8")
        (sub / "shown.md").write_text("needle\n", encoding="utf-8")
        ignore = WorkspaceIgnore(self.root)

        with patch(
            "backend.services.content_search._collect_visible_nested_ignores",
            wraps=real_collect,
        ) as spy:
            first = self.search("needle", ignore=ignore)
            second = self.search("needle", ignore=ignore)
            self.assertEqual(spy.call_count, 1)
            self.assertEqual({h["path"] for h in first["results"]}, {"sub/shown.md"})
            self.assertEqual({h["path"] for h in second["results"]}, {"sub/shown.md"})

            # Adding a new nested ignore file and invalidating subtree forces rescan.
            other = self.root / "other"
            other.mkdir()
            (other / ".pynepadignore").write_text("drop.md\n", encoding="utf-8")
            (other / "drop.md").write_text("needle\n", encoding="utf-8")
            (other / "keep.md").write_text("needle\n", encoding="utf-8")
            ignore.invalidate_subtree("other", bump_on_cached=False)
            third = self.search("needle", ignore=ignore)
            self.assertEqual(spy.call_count, 2)
            self.assertEqual(
                {h["path"] for h in third["results"]},
                {"sub/shown.md", "other/keep.md"},
            )


if __name__ == "__main__":
    unittest.main()
