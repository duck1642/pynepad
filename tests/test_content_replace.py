"""Tests for workspace-wide find-and-replace preview and version-checked apply."""

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from backend.modules.notes import UTF8_BOM
from backend.services.content_replace import apply_replace, preview_replace
from backend.services.workspace_ignore import WorkspaceIgnore


class ContentReplaceTests(unittest.TestCase):
    def setUp(self) -> None:
        self._temp = tempfile.TemporaryDirectory()
        self.root = Path(self._temp.name)
        (self.root / "docs").mkdir()
        (self.root / ".pynepad").mkdir()

    def tearDown(self) -> None:
        self._temp.cleanup()

    def test_apply_rejects_linked_parent_before_resolved_target_is_written(self) -> None:
        original = self.root / "original"
        other = self.root / "unrelated"
        original.mkdir()
        other.mkdir()
        (original / "note.md").write_bytes(b"old bytes")
        (other / "note.md").write_bytes(b"old bytes")
        preview = preview_replace(self.root, "old", "new", path_filter="original/")
        target = preview["files"][0]
        original.rename(self.root / "relocated")

        path_type = type(self.root)
        original_resolve = path_type.resolve
        original_is_junction = path_type.is_junction

        def simulated_resolve(candidate: Path, *args: object, **kwargs: object) -> Path:
            if candidate == original / "note.md":
                return other / "note.md"
            return original_resolve(candidate, *args, **kwargs)

        def simulated_junction(candidate: Path) -> bool:
            return candidate == original or original_is_junction(candidate)

        with patch.object(path_type, "resolve", simulated_resolve), patch.object(
            path_type, "is_junction", simulated_junction
        ):
            result = apply_replace(
                self.root, "old", "new", [{"path": target["path"], "version": target["version"]}]
            )
        self.assertEqual(result["updated"], [])
        self.assertEqual(result["failures"][0]["path"], "original/note.md")
        self.assertEqual((other / "note.md").read_bytes(), b"old bytes")
        self.assertEqual((self.root / "relocated" / "note.md").read_bytes(), b"old bytes")

    def test_replace_file_path_checks_links_before_resolving_and_validates_syntax(self) -> None:
        from backend.services import content_replace

        linked = self.root / "linked"
        linked.mkdir()
        (linked / "note.md").write_text("old", encoding="utf-8")
        calls: list[str] = []
        original_wfp = content_replace.workspace_file_path
        path_type = type(self.root)
        original_is_junction = path_type.is_junction

        def track_wfp(root: Path, relative: str) -> Path:
            calls.append(f"resolve:{relative}")
            return original_wfp(root, relative)

        def fake_junction(candidate: Path) -> bool:
            if candidate == linked:
                calls.append("is_junction:linked")
                return True
            return original_is_junction(candidate)

        with (
            patch.object(content_replace, "workspace_file_path", track_wfp),
            patch.object(path_type, "is_junction", fake_junction),
        ):
            with self.assertRaisesRegex(ValueError, "linked workspace file"):
                content_replace._replace_file_path(self.root, "linked/note.md")
            with self.assertRaisesRegex(ValueError, "workspace-relative"):
                content_replace._replace_file_path(self.root, "../outside.md")

        self.assertEqual(calls, ["is_junction:linked"])

    def test_read_versioned_text_rejects_leaf_replaced_between_stat_and_open(self) -> None:
        from backend.services import content_replace

        note = self.root / "swap.md"
        note.write_text("original\n", encoding="utf-8")
        decoy = self.root / "decoy.md"
        decoy.write_text("replacement\n", encoding="utf-8")
        real_open = content_replace.open_shared_binary
        swapped = False

        def swapping_open(candidate: Path, *, pre_stat: object = None):
            nonlocal swapped
            if candidate.name == "swap.md":
                swapped = True
                # Simulate an external writer atomically replacing the leaf with a different inode.
                decoy.replace(note)
                return real_open(note)
            return real_open(candidate, pre_stat=pre_stat)  # type: ignore[arg-type]

        with patch.object(content_replace, "open_shared_binary", side_effect=swapping_open):
            result = content_replace._read_versioned_text(self.root, "swap.md")

        self.assertTrue(swapped)
        self.assertIsNone(result)

    def test_literal_preview_and_apply_preserves_bom_and_crlf(self) -> None:
        note = self.root / "note.md"
        note.write_bytes(UTF8_BOM + b"# Title\r\nhello world\r\nhello \\1\r\n")
        py_file = self.root / "helper.py"
        py_file.write_bytes(b"value = 'hello'\n")

        preview = preview_replace(self.root, "hello", r"hi \1")
        self.assertIsNone(preview["error"])
        self.assertEqual(preview["total_matches"], 3)
        self.assertEqual([f["path"] for f in preview["files"]], ["helper.py", "note.md"])
        self.assertEqual(preview["files"][1]["previews"][0]["before"], "hello world")
        self.assertEqual(preview["files"][1]["previews"][0]["after"], r"hi \1 world")

        targets = [{"path": f["path"], "version": f["version"]} for f in preview["files"]]
        result = apply_replace(self.root, "hello", r"hi \1", targets)
        self.assertEqual(result["failures"], [])
        self.assertEqual(result["updated"], ["helper.py", "note.md"])
        self.assertEqual(result["total_replacements"], 3)
        self.assertEqual(
            note.read_bytes(),
            UTF8_BOM + b"# Title\r\nhi \\1 world\r\nhi \\1 \\1\r\n",
        )
        self.assertEqual(py_file.read_bytes(), b"value = 'hi \\1'\n")

    def test_case_mode_filtering(self) -> None:
        note = self.root / "case.md"
        note.write_text("Alpha alpha ALPHA\n", encoding="utf-8")

        ignore_preview = preview_replace(self.root, "alpha", "beta", case_mode="ignore_case")
        self.assertEqual(ignore_preview["total_matches"], 3)

        match_preview = preview_replace(self.root, "alpha", "beta", case_mode="match_case")
        self.assertEqual(match_preview["total_matches"], 1)

        targets = [{"path": f["path"], "version": f["version"]} for f in match_preview["files"]]
        apply_replace(self.root, "alpha", "beta", targets, case_mode="match_case")
        self.assertEqual(note.read_text(encoding="utf-8"), "Alpha beta ALPHA\n")

    def test_regex_capture_groups_and_invalid_regex(self) -> None:
        note = self.root / "regex.md"
        note.write_text("item-123 and item-456\n", encoding="utf-8")

        bad = preview_replace(self.root, "[unclosed", "x", regex=True)
        self.assertIsNotNone(bad["error"])
        self.assertEqual(bad["files"], [])

        preview = preview_replace(self.root, r"item-(\d+)", r"id:\1", regex=True)
        self.assertIsNone(preview["error"])
        self.assertEqual(preview["total_matches"], 2)
        self.assertEqual(preview["files"][0]["previews"][0]["after"], "id:123 and id:456")

        bad_group = preview_replace(self.root, r"item-(\d+)", r"\9", regex=True)
        self.assertIsNotNone(bad_group["error"])
        self.assertEqual(bad_group["files"], [])

        targets = [{"path": f["path"], "version": f["version"]} for f in preview["files"]]
        result = apply_replace(self.root, r"item-(\d+)", r"id:\1", targets, regex=True)
        self.assertEqual(result["failures"], [])
        self.assertEqual(note.read_text(encoding="utf-8"), "id:123 and id:456\n")

    def test_path_and_extension_filters(self) -> None:
        (self.root / "docs" / "a.md").write_text("needle\n", encoding="utf-8")
        (self.root / "docs" / "b.py").write_text("needle\n", encoding="utf-8")
        (self.root / "root.md").write_text("needle\n", encoding="utf-8")

        preview = preview_replace(
            self.root,
            "needle",
            "pin",
            path_filter="docs/",
            extensions=[".md"],
        )
        self.assertEqual([f["path"] for f in preview["files"]], ["docs/a.md"])

    def test_dirty_paths_skipped(self) -> None:
        (self.root / "clean.md").write_text("token\n", encoding="utf-8")
        (self.root / "dirty.md").write_text("token\n", encoding="utf-8")

        preview = preview_replace(self.root, "token", "new", dirty_paths=["dirty.md"])
        self.assertEqual([f["path"] for f in preview["files"]], ["clean.md"])
        self.assertEqual(preview["skipped_dirty"], ["dirty.md"])

    def test_deleted_target_is_not_recreated_or_reported_as_a_version_change(self) -> None:
        target = self.root / "missing.md"
        target.write_text("old", encoding="utf-8")
        item = preview_replace(self.root, "old", "new")["files"][0]
        target.unlink()
        result = apply_replace(self.root, "old", "new", [
            {"path": item["path"], "version": item["version"]}
        ])
        self.assertFalse(target.exists())
        self.assertEqual(result["updated"], [])
        self.assertIn("Could not read", result["failures"][0]["error"])

    def test_version_conflict_fails_only_changed_file(self) -> None:
        first = self.root / "first.md"
        second = self.root / "second.md"
        first.write_text("old\n", encoding="utf-8")
        second.write_text("old\n", encoding="utf-8")

        preview = preview_replace(self.root, "old", "new")
        targets = [{"path": f["path"], "version": f["version"]} for f in preview["files"]]

        # Modify first.md externally after preview.
        first.write_text("external edit old\n", encoding="utf-8")

        result = apply_replace(self.root, "old", "new", targets)
        self.assertEqual(result["updated"], ["second.md"])
        self.assertEqual(len(result["failures"]), 1)
        self.assertEqual(result["failures"][0]["path"], "first.md")
        self.assertIn("changed on disk", result["failures"][0]["error"])
        self.assertEqual(first.read_text(encoding="utf-8"), "external edit old\n")
        self.assertEqual(second.read_text(encoding="utf-8"), "new\n")

    def test_ignore_rules_and_internal_directory_excluded(self) -> None:
        (self.root / ".pynepadignore").write_text("secret.md\n", encoding="utf-8")
        (self.root / "secret.md").write_text("token\n", encoding="utf-8")
        (self.root / ".pynepad" / "settings.json").write_text('{"k": "token"}\n', encoding="utf-8")
        (self.root / "visible.md").write_text("token\n", encoding="utf-8")

        ignore = WorkspaceIgnore(self.root)
        preview = preview_replace(self.root, "token", "done", ignore=ignore)
        self.assertEqual([f["path"] for f in preview["files"]], ["visible.md"])

    def test_regex_line_based_regressions_preserve_line_endings(self) -> None:
        cases = [
            ("anchors.md", b"foo\nfoo\nfoo", r"^foo", 3, 3, b"X\nX\nX"),
            ("crossline.md", b"a\nb", r"a\s+b", 0, 0, b"a\nb"),
            ("crlf_dotstar.md", b"foo\r\nbar\r\n", r"foo.*", 1, 1, b"X\r\nbar\r\n"),
        ]
        for name, initial_bytes, pattern, expected_matches, expected_previews, expected_bytes in cases:
            with self.subTest(name=name, pattern=pattern):
                file_path = self.root / name
                file_path.write_bytes(initial_bytes)

                preview = preview_replace(
                    self.root,
                    pattern,
                    "X",
                    regex=True,
                    path_filter=name,
                )
                self.assertIsNone(preview["error"])
                self.assertEqual(preview["total_matches"], expected_matches)
                if expected_matches == 0:
                    self.assertEqual(preview["files"], [])
                else:
                    self.assertEqual(len(preview["files"]), 1)
                    self.assertEqual(preview["files"][0]["match_count"], expected_matches)
                    self.assertEqual(len(preview["files"][0]["previews"]), expected_previews)
                    targets = [{"path": f["path"], "version": f["version"]} for f in preview["files"]]
                    result = apply_replace(self.root, pattern, "X", targets, regex=True)
                    self.assertEqual(result["failures"], [])
                    self.assertEqual(result["updated"], [name])
                    self.assertEqual(result["total_replacements"], expected_matches)

                self.assertEqual(file_path.read_bytes(), expected_bytes)

    def test_preview_line_cap_does_not_limit_count_or_apply(self) -> None:
        many = self.root / "many.md"
        many.write_bytes(b"".join(b"foo\n" for _ in range(12)))

        preview = preview_replace(self.root, r"^foo", "X", regex=True, path_filter="many.md")
        self.assertIsNone(preview["error"])
        self.assertEqual(preview["files"][0]["match_count"], 12)
        self.assertEqual(len(preview["files"][0]["previews"]), 10)
        self.assertEqual(preview["total_matches"], 12)

        targets = [{"path": f["path"], "version": f["version"]} for f in preview["files"]]
        result = apply_replace(self.root, r"^foo", "X", targets, regex=True)
        self.assertEqual(result["failures"], [])
        self.assertEqual(result["total_replacements"], 12)
        self.assertEqual(many.read_bytes(), b"".join(b"X\n" for _ in range(12)))


if __name__ == "__main__":
    unittest.main()
