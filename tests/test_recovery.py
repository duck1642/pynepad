"""Tests for persistent workspace sessions and editor drafts."""

import json
import multiprocessing
import os
import tempfile
import unittest
from multiprocessing.connection import Connection
from pathlib import Path
from unittest.mock import patch

from backend.app.recovery import (
    RecoveryDraft,
    WorkspaceSession,
    discard_draft,
    list_drafts,
    load_draft,
    load_session,
    save_draft,
    save_session,
)


def _draft_process(root: Path, data: Path, pipe: Connection) -> None:
    from backend.app.bridge import Bridge

    with patch("backend.app.bridge.SETTINGS_PATH", data / "settings.json"):
        bridge = Bridge(index_directory=data / "indexes", recovery_directory=data)
        try:
            workspace = bridge.open_workspace(str(root))["workspace_id"]
            pipe.send(True)
            while command := pipe.recv():
                action, *args = command
                pipe.send(getattr(bridge, action)(workspace, "shared.md", *args))
        finally:
            bridge._close()


def _contents(draft: RecoveryDraft | None) -> RecoveryDraft | None:
    if not draft:
        return None
    return {"path": draft["path"], "text": draft["text"], "version": draft["version"]}


class RecoveryStorageTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temporary = self.enterContext(tempfile.TemporaryDirectory())
        base = Path(self.temporary)
        self.workspace = base / "workspace"
        self.workspace.mkdir()
        self.other_workspace = base / "other-workspace"
        self.other_workspace.mkdir()
        self.data_dir = base / "app-data"

    @staticmethod
    def session() -> WorkspaceSession:
        return {
            "panes": {
                "left": {
                    "paths": ["Notes/first.md", "Notes/not-created-yet.md"],
                    "activePath": "Notes/not-created-yet.md",
                },
                "right": {"paths": [], "activePath": None},
            },
            "splitOpen": True,
            "focusedPane": "left",
        }

    def test_session_round_trip_stores_workspace_identity(self) -> None:
        session = self.session()
        session["splitRatio"] = 0.63

        save_session(self.data_dir, self.workspace, session)

        self.assertEqual(load_session(self.data_dir, self.workspace), session)
        self.assertIsNone(load_session(self.data_dir, self.other_workspace))
        session_file = next((self.data_dir / "sessions").glob("*.json"))
        stored = session_file.read_text(encoding="utf-8")
        self.assertIn('"workspaceIdentity":', stored)
        self.assertIn('"panes":', stored)
        loaded = load_session(self.data_dir, self.workspace)
        self.assertIsNotNone(loaded)
        if loaded is not None:
            self.assertNotIn("workspaceIdentity", loaded)

    def test_session_without_split_ratio_remains_supported(self) -> None:
        session = self.session()
        save_session(self.data_dir, self.workspace, session)

        self.assertEqual(load_session(self.data_dir, self.workspace), session)

    def test_session_split_ratio_rejects_invalid_values(self) -> None:
        for ratio in (-0.1, 1.1, float("nan"), float("inf"), True, "0.5"):
            with self.subTest(ratio=ratio):
                session = self.session()
                session["splitRatio"] = ratio  # type: ignore[typeddict-item]
                with self.assertRaises((TypeError, ValueError)):
                    save_session(self.data_dir, self.workspace, session)

    def test_session_rejects_noncanonical_paths(self) -> None:
        session = self.session()
        session["panes"]["left"]["paths"] = ["../outside.md"]
        session["panes"]["left"]["activePath"] = "../outside.md"

        with self.assertRaisesRegex(ValueError, "workspace-relative"):
            save_session(self.data_dir, self.workspace, session)

    def test_corrupt_session_is_ignored(self) -> None:
        save_session(self.data_dir, self.workspace, self.session())
        session_file = next((self.data_dir / "sessions").glob("*.json"))
        session_file.write_text("{broken", encoding="utf-8")

        self.assertIsNone(load_session(self.data_dir, self.workspace))

    def test_session_rejects_paths_shared_between_panes(self) -> None:
        original = self.session()
        save_session(self.data_dir, self.workspace, original)
        session_file = next((self.data_dir / "sessions").glob("*.json"))
        paths = ["Notes/first.md"]
        if os.name == "nt":
            paths.append("notes/FIRST.md")

        original_content = session_file.read_text(encoding="utf-8")
        for path in paths:
            with self.subTest(path=path):
                duplicate = self.session()
                duplicate["panes"]["right"] = {"paths": [path], "activePath": path}
                session_file.write_text(original_content, encoding="utf-8")
                with self.assertRaisesRegex(ValueError, "must not share paths"):
                    save_session(self.data_dir, self.workspace, duplicate)
                self.assertEqual(load_session(self.data_dir, self.workspace), original)

                stored: dict[str, object] = json.loads(original_content)
                stored["panes"] = duplicate["panes"]
                session_file.write_text(json.dumps(stored), encoding="utf-8")
                self.assertIsNone(load_session(self.data_dir, self.workspace))

    def test_failed_session_replacement_preserves_previous_file(self) -> None:
        original = self.session()
        save_session(self.data_dir, self.workspace, original)
        session_file = next((self.data_dir / "sessions").glob("*.json"))
        original_content = session_file.read_text(encoding="utf-8")
        changed = self.session()
        changed["splitOpen"] = False

        with patch("backend.app.recovery.os.replace", side_effect=OSError("denied")):
            with self.assertRaisesRegex(
                OSError, "Could not save session recovery data"
            ):
                save_session(self.data_dir, self.workspace, changed)

        self.assertEqual(session_file.read_text(encoding="utf-8"), original_content)
        self.assertEqual(load_session(self.data_dir, self.workspace), original)
        self.assertEqual(list(session_file.parent.iterdir()), [session_file])

    def test_drafts_round_trip_list_per_workspace_and_discard(self) -> None:
        revision = save_draft(
            self.data_dir,
            self.workspace,
            "Notes/first.md",
            "unsaved text",
            "disk-version-1",
        )
        save_draft(
            self.data_dir,
            self.workspace,
            "missing/future.md",
            "also unsaved",
            "",
        )
        save_draft(
            self.data_dir,
            self.other_workspace,
            "Notes/first.md",
            "another workspace",
            "other-version",
        )

        first: RecoveryDraft = {
            "path": "Notes/first.md",
            "text": "unsaved text",
            "version": "disk-version-1",
        }
        second: RecoveryDraft = {
            "path": "missing/future.md",
            "text": "also unsaved",
            "version": "",
        }
        other: RecoveryDraft = {
            "path": "Notes/first.md",
            "text": "another workspace",
            "version": "other-version",
        }

        self.assertEqual(
            _contents(load_draft(self.data_dir, self.workspace, first["path"])), first
        )
        self.assertEqual(
            _contents(load_draft(self.data_dir, self.other_workspace, other["path"])),
            other,
        )
        self.assertEqual(
            set(draft["path"] for draft in list_drafts(self.data_dir, self.workspace)),
            {first["path"], second["path"]},
        )
        self.assertEqual(
            [_contents(d) for d in list_drafts(self.data_dir, self.other_workspace)],
            [other],
        )
        draft_files = list((self.data_dir / "drafts").iterdir())
        self.assertTrue(all(path.is_file() for path in draft_files))

        discard_draft(self.data_dir, self.workspace, first["path"], revision)
        discard_draft(self.data_dir, self.workspace, first["path"], revision)
        self.assertIsNone(load_draft(self.data_dir, self.workspace, first["path"]))
        self.assertEqual(
            [draft["path"] for draft in list_drafts(self.data_dir, self.workspace)],
            [second["path"]],
        )

    def test_draft_path_and_text_are_validated_at_runtime(self) -> None:
        invalid_paths = [
            "../outside.md",
            "/absolute.md",
            "a//b.md",
            "a\\b.md",
        ]
        if os.name == "nt":
            invalid_paths.append("C:/drive.md")
        else:
            save_draft(self.data_dir, self.workspace, "C:/drive.md", "text", "v1")
            self.assertEqual(
                _contents(load_draft(self.data_dir, self.workspace, "C:/drive.md")),
                {"path": "C:/drive.md", "text": "text", "version": "v1"},
            )
        for path in invalid_paths:
            with self.subTest(path=path):
                with self.assertRaises(ValueError):
                    save_draft(self.data_dir, self.workspace, path, "text", "v1")

        with self.assertRaisesRegex(TypeError, "text must be a string"):
            save_draft(self.data_dir, self.workspace, "note.md", 5, "v1")  # type: ignore[arg-type]
        with self.assertRaisesRegex(TypeError, "version must be a string"):
            save_draft(self.data_dir, self.workspace, "note.md", "text", 2)  # type: ignore[arg-type]

    def test_corrupt_draft_does_not_hide_other_drafts(self) -> None:
        save_draft(self.data_dir, self.workspace, "Notes/broken.md", "draft", "v1")
        save_draft(self.data_dir, self.workspace, "Notes/good.md", "good", "v2")
        broken_file = next(
            candidate
            for candidate in (self.data_dir / "drafts").glob("*.json")
            if '"path": "Notes/broken.md"' in candidate.read_text(encoding="utf-8")
        )
        broken_file.write_text("{broken", encoding="utf-8")

        self.assertIsNone(load_draft(self.data_dir, self.workspace, "Notes/broken.md"))
        self.assertEqual(
            [_contents(d) for d in list_drafts(self.data_dir, self.workspace)],
            [{"path": "Notes/good.md", "text": "good", "version": "v2"}],
        )

    def test_unreadable_or_directory_draft_does_not_hide_other_drafts(self) -> None:
        from backend.app import recovery

        good_rev = save_draft(
            self.data_dir, self.workspace, "Notes/good.md", "good", "v1"
        )
        identity = recovery._workspace_identity(self.workspace)
        bad_dir = recovery._draft_path(
            self.data_dir, identity, "Notes/dir.md"
        ).with_suffix(f".{'a' * 32}.json")
        bad_dir.mkdir(parents=True)
        locked = recovery._draft_path(
            self.data_dir, identity, "Notes/locked.md"
        ).with_suffix(f".{'b' * 32}.json")
        locked.write_text("{}", encoding="utf-8")

        original_open = Path.open

        def fail_locked(candidate: Path, *args: object, **kwargs: object) -> object:
            if candidate == locked:
                raise PermissionError(13, "Access is denied", str(candidate))
            return original_open(candidate, *args, **kwargs)  # type: ignore[arg-type]

        with patch.object(Path, "open", fail_locked):
            drafts = list_drafts(self.data_dir, self.workspace)

        self.assertEqual([d["revision"] for d in drafts], [good_rev])
        self.assertIsNone(
            load_draft(self.data_dir, self.workspace, "Notes/dir.md", "a" * 32)
        )

    def test_list_and_load_draft_skip_linked_directories(self) -> None:
        revision = save_draft(
            self.data_dir, self.workspace, "note.md", "secret", "v1"
        )
        drafts_dir = self.data_dir / "drafts"
        path_type = type(self.data_dir)
        original_is_junction = path_type.is_junction

        for target in (self.data_dir, drafts_dir):
            with self.subTest(target=target.name):

                def fake_junction(candidate: Path, blocked: Path = target) -> bool:
                    return candidate == blocked or original_is_junction(candidate)

                with patch.object(path_type, "is_junction", fake_junction):
                    self.assertEqual(list_drafts(self.data_dir, self.workspace), [])
                    self.assertIsNone(
                        load_draft(self.data_dir, self.workspace, "note.md", revision)
                    )

    def test_list_drafts_sorts_sub_millisecond_mtimes_chronologically(self) -> None:
        drafts_dir = self.data_dir / "drafts"
        base_ns = 1_700_000_000_000_000_000
        created: list[tuple[str, str]] = []
        for idx in range(5):
            rev = save_draft(
                self.data_dir, self.workspace, "same.md", f"edit-{idx}", "v1"
            )
            created.append((rev, f"edit-{idx}"))
            candidate = next(drafts_dir.glob(f"*.{rev}.json"))
            stamp_ns = base_ns + (idx + 1) * 100_000
            os.utime(candidate, ns=(stamp_ns, stamp_ns))

        listed = list_drafts(self.data_dir, self.workspace, "same.md")
        self.assertEqual(len({d["savedAt"] for d in listed}), 1)
        self.assertEqual([d["text"] for d in listed], [t for _, t in reversed(created)])

    def test_failed_draft_replacement_preserves_previous_file(self) -> None:
        save_draft(self.data_dir, self.workspace, "note.md", "original", "v1")
        draft_file = next((self.data_dir / "drafts").glob("*.json"))
        original_content = draft_file.read_text(encoding="utf-8")

        with patch("backend.app.recovery.os.replace", side_effect=OSError("denied")):
            with self.assertRaisesRegex(OSError, "Could not save draft for note.md"):
                save_draft(self.data_dir, self.workspace, "note.md", "changed", "v2")

        self.assertEqual(draft_file.read_text(encoding="utf-8"), original_content)
        self.assertEqual(
            _contents(load_draft(self.data_dir, self.workspace, "note.md")),
            {"path": "note.md", "text": "original", "version": "v1"},
        )
        self.assertEqual(list(draft_file.parent.iterdir()), [draft_file])

    def test_independent_bridges_restart_and_stale_discard(self) -> None:
        (self.workspace / "shared.md").write_text("disk", encoding="utf-8")
        context = multiprocessing.get_context("spawn")

        processes = []

        def start() -> Connection:
            parent, child = context.Pipe()
            process = context.Process(
                target=_draft_process, args=(self.workspace, self.data_dir, child)
            )
            process.start()
            processes.append(process)
            child.close()
            self.addCleanup(parent.close)
            self.addCleanup(process.join, 10)
            self.addCleanup(process.terminate)
            self.assertTrue(parent.poll(15))
            self.assertTrue(parent.recv())
            return parent

        left, right = start(), start()
        left.send(("save_draft", "left", "v1"))
        right.send(("save_draft", "right", "v1"))
        first, second = left.recv(), right.recv()
        self.assertNotEqual(first, second)
        right.send(("save_draft", "newer", "v1"))
        latest = right.recv()
        for pipe, revision in [(left, first), (right, second), (left, first)]:
            pipe.send(("discard_draft", revision))
            self.assertIsNone(pipe.recv())
        # No normal shutdown or cleanup, as after a crash.
        left.send(("save_draft", "also unsaved", "v1"))
        retained = left.recv()
        for process in processes:
            process.terminate()
            process.join(10)
            self.assertFalse(process.is_alive())
        recovered = start()
        recovered.send(("get_drafts",))
        self.assertEqual(
            {d["revision"]: d["text"] for d in recovered.recv()},
            {latest: "newer", retained: "also unsaved"},
        )
        self.assertEqual((self.workspace / "shared.md").read_text(), "disk")

    def test_legacy_discard_does_not_remove_concurrent_legacy_write(self) -> None:
        from backend.app import recovery

        identity = recovery._workspace_identity(self.workspace)
        target = recovery._draft_path(self.data_dir, identity, "legacy.md")
        target.parent.mkdir(parents=True)
        data = {
            "workspaceIdentity": identity,
            "path": "legacy.md",
            "text": "old",
            "version": "v",
        }
        target.write_text(json.dumps(data))
        draft = list_drafts(self.data_dir, self.workspace)[0]
        discard_draft(self.data_dir, self.workspace, "legacy.md", draft["revision"])
        self.assertTrue(target.is_file())
        self.assertEqual(list_drafts(self.data_dir, self.workspace), [])
        target.write_text(json.dumps({**data, "text": "new"}))
        discard_draft(self.data_dir, self.workspace, "legacy.md", draft["revision"])
        self.assertEqual(list_drafts(self.data_dir, self.workspace)[0]["text"], "new")

    def test_revision_scope_validation_and_failed_retirement(self) -> None:
        args = self.data_dir, self.workspace, "only.md"
        revision = save_draft(*args, "first", "v1")
        for bad in ["../evil", "", "/", "x" * 32, None]:
            with self.assertRaises(ValueError):
                discard_draft(*args, bad)  # type: ignore[arg-type]
        discard_draft(self.data_dir, self.other_workspace, "only.md", revision)
        discard_draft(self.data_dir, self.workspace, "else.md", revision)
        save_draft(*args, "second", "v1")
        with patch.object(Path, "unlink", side_effect=PermissionError("denied")):
            with self.assertRaisesRegex(OSError, "Could not discard"):
                discard_draft(*args, revision)
        self.assertEqual({d["text"] for d in list_drafts(*args)}, {"first", "second"})

    def test_bridge_check_session_paths(self) -> None:
        from backend.app.bridge import Bridge
        from backend.modules.notes import TEXT_FILE_MAX_BYTES

        (self.workspace / "present.md").write_text("# Present\n", encoding="utf-8")
        (self.workspace / "good.txt").write_text("hello\n", encoding="utf-8")
        (self.workspace / "bin.txt").write_bytes(b"abc\x00def")
        (self.workspace / "huge.txt").write_bytes(b"x" * (TEXT_FILE_MAX_BYTES + 1))
        (self.workspace / "folder").mkdir()
        bridge = Bridge(
            index_directory=self.data_dir / "indexes",
            recovery_directory=self.data_dir,
        )
        ws_id = ""
        try:
            snap = bridge.open_workspace(str(self.workspace))
            ws_id = snap["workspace_id"]
            result = bridge.check_session_paths(
                ws_id,
                [
                    "present.md",
                    "good.txt",
                    "bin.txt",
                    "huge.txt",
                    "missing.md",
                    "folder",
                    "../outside.md",
                ],
            )
            self.assertEqual(result, ["present.md", "good.txt"])
        finally:
            if ws_id:
                bridge.close_workspace(ws_id)


if __name__ == "__main__":
    unittest.main()
