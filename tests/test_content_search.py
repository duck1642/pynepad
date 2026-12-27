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


if __name__ == "__main__":
    unittest.main()
