"""Exercise frontmatter splitting and YAML string scalar extraction."""

import time
import unittest

import yaml

from backend.modules.frontmatter import (
    extract_frontmatter_string_scalars,
    split_frontmatter,
)


class SplitFrontmatterTests(unittest.TestCase):
    def test_splits_lf_and_crlf_with_trailing_horizontal_whitespace(self) -> None:
        lf_text = "--- \t\ntitle: Note\n---\t \nBody\n"
        lf_split = split_frontmatter(lf_text)
        self.assertIsNotNone(lf_split)
        assert lf_split is not None
        self.assertEqual(lf_split.inner_yaml, "title: Note")
        self.assertEqual(lf_split.inner_start_char, 6)
        self.assertEqual(lf_text[lf_split.body_start_char :], "Body\n")

        crlf_text = "---  \r\ntitle: Note\r\n---\t\r\nBody\r\n"
        crlf_split = split_frontmatter(crlf_text)
        self.assertIsNotNone(crlf_split)
        assert crlf_split is not None
        self.assertEqual(crlf_split.inner_yaml, "title: Note")
        self.assertEqual(crlf_split.inner_start_char, 7)
        self.assertEqual(crlf_text[crlf_split.body_start_char :], "Body\r\n")

    def test_leading_bom_is_skipped(self) -> None:
        text = "\ufeff---\ntitle: Bom\n---\nBody"
        split = split_frontmatter(text)
        self.assertIsNotNone(split)
        assert split is not None
        self.assertEqual(split.inner_yaml, "title: Bom")
        self.assertEqual(split.inner_start_char, 5)
        self.assertEqual(text[split.body_start_char :], "Body")

    def test_empty_frontmatter_and_eof_closing_line(self) -> None:
        for text, expected_body in (
            ("---\n---\n", ""),
            ("---\n---", ""),
            ("---\r\n---\r\nBody", "Body"),
            ("---\n\n---\nBody", "Body"),
        ):
            with self.subTest(text=text):
                split = split_frontmatter(text)
                self.assertIsNotNone(split)
                assert split is not None
                self.assertEqual(split.inner_yaml, "")
                self.assertEqual(text[split.body_start_char :], expected_body)

    def test_strips_only_one_trailing_newline_from_inner_yaml(self) -> None:
        text = "---\na: 1\n\n---\nBody"
        split = split_frontmatter(text)
        self.assertIsNotNone(split)
        assert split is not None
        self.assertEqual(split.inner_yaml, "a: 1\n")

    def test_indented_dashes_do_not_close_frontmatter(self) -> None:
        text = (
            "---\n"
            "summary: |\n"
            "  first line\n"
            "  ---\n"
            "  [inside](Inside.md)\n"
            "---\n"
            "[body](Body.md)\n"
        )
        split = split_frontmatter(text)
        self.assertIsNotNone(split)
        assert split is not None
        self.assertIn("  ---\n  [inside](Inside.md)", split.inner_yaml)
        self.assertEqual(text[split.body_start_char :], "[body](Body.md)\n")

    def test_returns_none_when_opening_or_closing_invalid(self) -> None:
        cases = (
            "",
            "---",
            "\ufeff---",
            "---\n",
            "---\na: 1\n",
            "---\na: 1\n---x\nbody",
            "---x\na: 1\n---\nbody",
            "\n---\na: 1\n---\nbody",
            "body\n---\na: 1\n---\n",
        )
        for text in cases:
            with self.subTest(text=text):
                self.assertIsNone(split_frontmatter(text))


class ExtractFrontmatterScalarsTests(unittest.TestCase):
    def test_extracts_string_values_only_and_ignores_keys_comments_non_strings(
        self,
    ) -> None:
        inner_yaml = (
            "# [comment](Comment.md)\n"
            '"[key](Key.md)": "value [val](Val.md)"\n'
            "plain: see [plain](Plain.md)\n"
            "single: '[single](Single.md)'\n"
            "literal: |\n"
            "  [block](Block.md)\n"
            "list:\n"
            "  - '[item1](Item1.md)'\n"
            "  - nested:\n"
            "      deep: ['[item2](Item2.md)', 42, true, null, 2026-01-01]\n"
            "num: 123\n"
            "flt: 1.5\n"
            "flag: false\n"
            "empty_null:\n"
            "explicit_str: !!str 99\n"
        )
        scalars = extract_frontmatter_string_scalars(inner_yaml)
        self.assertIsNotNone(scalars)
        assert scalars is not None
        self.assertEqual(
            [(s.value, s.style) for s in scalars],
            [
                ("value [val](Val.md)", '"'),
                ("see [plain](Plain.md)", ""),
                ("[single](Single.md)", "'"),
                ("[block](Block.md)\n", "|"),
                ("[item1](Item1.md)", "'"),
                ("[item2](Item2.md)", "'"),
                ("99", ""),
            ],
        )

    def test_anchors_and_aliases_visited_once_and_alias_bomb_is_bounded(self) -> None:
        anchored = (
            'first: &link "[a](A.md)"\n'
            "second: *link\n"
            "group: &grp\n"
            '  inner: "[b](B.md)"\n'
            "copy: *grp\n"
        )
        scalars = extract_frontmatter_string_scalars(anchored)
        self.assertIsNotNone(scalars)
        assert scalars is not None
        self.assertEqual([s.value for s in scalars], ["[a](A.md)", "[b](B.md)"])

        lines = ['a0: &a0 ["[bomb](Bomb.md)"]']
        for i in range(1, 31):
            lines.append(f"a{i}: &a{i} [*a{i - 1}, *a{i - 1}]")
        bomb_yaml = "\n".join(lines)
        start = time.monotonic()
        bomb_scalars = extract_frontmatter_string_scalars(bomb_yaml)
        elapsed = time.monotonic() - start
        self.assertLess(elapsed, 1.0)
        self.assertIsNotNone(bomb_scalars)
        assert bomb_scalars is not None
        self.assertEqual([s.value for s in bomb_scalars], ["[bomb](Bomb.md)"])

    def test_cyclic_aliases_terminate_and_collect_once(self) -> None:
        cyclic_map = '&root\nnext: *root\nlink: "[a](A.md)"\n'
        map_scalars = extract_frontmatter_string_scalars(cyclic_map)
        self.assertIsNotNone(map_scalars)
        assert map_scalars is not None
        self.assertEqual([s.value for s in map_scalars], ["[a](A.md)"])

        cyclic_seq = 'items: &seq\n  - *seq\n  - "[b](B.md)"\n'
        seq_scalars = extract_frontmatter_string_scalars(cyclic_seq)
        self.assertIsNotNone(seq_scalars)
        assert seq_scalars is not None
        self.assertEqual([s.value for s in seq_scalars], ["[b](B.md)"])

    def test_key_anchor_referenced_as_value_is_ignored(self) -> None:
        inner = '&k "[k](K.md)": "v"\nref: *k\n'
        scalars = extract_frontmatter_string_scalars(inner)
        self.assertIsNotNone(scalars)
        assert scalars is not None
        self.assertEqual([s.value for s in scalars], ["v"])

        complex_inner = '? [&item "[k](K.md)"]\n: "v"\nref: *item\n'
        complex_scalars = extract_frontmatter_string_scalars(complex_inner)
        self.assertIsNotNone(complex_scalars)
        assert complex_scalars is not None
        self.assertEqual([s.value for s in complex_scalars], ["v"])

        value_first = 'first: &k "[k](K.md)"\n*k: "v"\n'
        value_first_scalars = extract_frontmatter_string_scalars(value_first)
        self.assertIsNotNone(value_first_scalars)
        assert value_first_scalars is not None
        self.assertEqual([s.value for s in value_first_scalars], ["[k](K.md)", "v"])

    def test_rejects_empty_non_mapping_invalid_and_duplicate_keys(self) -> None:
        cases = (
            "",
            "   \n# just comment\n",
            "just a scalar",
            "- a\n- b\n",
            "a: [unclosed",
            "a: 1\n...\n---\nb: 2\n",
            "a: 1\na: 2\n",
            '"a": 1\na: 2\n',
            "nested:\n  x: 1\n  x: 2\n",
            "items:\n  - x: 1\n    x: 2\n",
            "? [1, 2]\n: first\n? [1, 2]\n: second\n",
            "? &cyc [*cyc]\n: val\n",
            "16: a\n0x10: b\n",
            "1.0: a\n1.00: b\n",
            ".nan: a\n.NaN: b\n",
            "true: a\nTrue: b\n",
            "~: a\nnull: b\n",
            "!!int abc: a\n",
            '!!int "": a\n',
            "!!bool maybe: a\n",
            "a: " + "[" * 500 + "1" + "]" * 500,
            "\ufeffa: " + "[" * 500 + "1" + "]" * 500,
            "a: " + "{a: " * 70 + "1" + "}" * 70,
        )
        for inner in cases:
            with self.subTest(inner=inner):
                self.assertIsNone(extract_frontmatter_string_scalars(inner))

    def test_rejects_non_scalar_key_alias_bomb(self) -> None:
        lines = ["k0: &k0 [1, 1]"]
        for i in range(1, 20):
            lines.append(f"k{i}: &k{i} [*k{i - 1}, *k{i - 1}]")
        lines.append("? *k19\n: val\n")
        start = time.monotonic()
        result = extract_frontmatter_string_scalars("\n".join(lines))
        elapsed = time.monotonic() - start
        self.assertLess(elapsed, 1.0)
        self.assertIsNone(result)

    def test_distinct_scalar_key_tags_are_allowed(self) -> None:
        inner = '"1": "str"\n1: "int"\ntrue: "bool"\n1.0: "float"\n'
        scalars = extract_frontmatter_string_scalars(inner)
        self.assertIsNotNone(scalars)
        assert scalars is not None
        self.assertEqual(
            [s.value for s in scalars], ["str", "int", "bool", "float"]
        )

    def test_leading_bom_in_inner_yaml_preserves_mark_indices(self) -> None:
        inner = '\ufeffa: "[x](X.md)"\nb: "[y](Y.md)"\n'
        scalars = extract_frontmatter_string_scalars(inner)
        self.assertIsNotNone(scalars)
        assert scalars is not None
        self.assertEqual(
            [inner[s.start_char : s.end_char] for s in scalars],
            ['"[x](X.md)"', '"[y](Y.md)"'],
        )

    def test_mark_indices_match_python_code_points_on_unicode_and_crlf(self) -> None:
        inner = (
            "# emoji comment \U0001f680\r\n"
            "latin: caf\u00e9\r\n"
            'snowman: "\u2603 [a](A.md)"\r\n'
            "emoji: '\U0001f389 [b](B.md)'\r\n"
            "multi: |\r\n"
            "  line1 \u00e9\r\n"
            "  [c](C.md)\r\n"
            "folded: >\r\n"
            "  first \U0001f600\r\n"
            "  [d](D.md)\r\n"
            'flow: {k: "\u00e9 [e](E.md)"}\r\n'
        )
        scalars = extract_frontmatter_string_scalars(inner)
        self.assertIsNotNone(scalars)
        assert scalars is not None
        expected_slices = [
            "caf\u00e9",
            '"\u2603 [a](A.md)"',
            "'\U0001f389 [b](B.md)'",
            "|\r\n  line1 \u00e9\r\n  [c](C.md)\r\n",
            ">\r\n  first \U0001f600\r\n  [d](D.md)\r\n",
            '"\u00e9 [e](E.md)"',
        ]
        self.assertEqual(
            [inner[s.start_char : s.end_char] for s in scalars],
            expected_slices,
        )

        # Verify CSafeLoader and SafeLoader produce identical char indices.
        if hasattr(yaml, "CSafeLoader"):
            c_root = yaml.compose(inner, Loader=yaml.CSafeLoader)
            py_root = yaml.compose(inner, Loader=yaml.SafeLoader)
            assert isinstance(c_root, yaml.MappingNode)
            assert isinstance(py_root, yaml.MappingNode)
            self.assertEqual(
                [(v.start_mark.index, v.end_mark.index) for _, v in c_root.value],
                [(v.start_mark.index, v.end_mark.index) for _, v in py_root.value],
            )


if __name__ == "__main__":
    unittest.main()
