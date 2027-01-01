"""Regression tests for backend stabilization issues #4, #5, and #7."""

import json
import tempfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest

from backend.app import bridge as bridge_mod
from backend.app.settings import default_settings, load_settings


@pytest.fixture
def tmp_path():
    with tempfile.TemporaryDirectory() as tmp:
        yield Path(tmp)


@pytest.fixture
def isolated_bridge(tmp_path: Path):
    settings_path = tmp_path / "settings.json"
    with patch.object(bridge_mod, "SETTINGS_PATH", settings_path):
        b = bridge_mod.Bridge(
            index_directory=tmp_path / "indexes",
            recovery_directory=tmp_path,
        )
        try:
            yield b, settings_path
        finally:
            b._close()


# --- Issue #4: last workspace tracking ---


def test_last_workspace_tracks_opened_without_reordering(isolated_bridge, tmp_path: Path) -> None:
    b, settings_path = isolated_bridge
    ws_a = (tmp_path / "ws_a").resolve()
    ws_b = (tmp_path / "ws_b").resolve()
    ws_a.mkdir()
    ws_b.mkdir()

    b.add_workspace(str(ws_a))
    b.add_workspace(str(ws_b))
    assert b.get_last_workspace() is None
    assert b.get_settings()["last_workspace"] is None

    snap_a = b.open_workspace(str(ws_a))
    assert snap_a["workspace_id"]
    assert b.get_last_workspace() == str(ws_a)
    assert b.get_settings()["last_workspace"] == str(ws_a)
    # List order must not change.
    assert load_settings(settings_path)["workspaces"] == [str(ws_a), str(ws_b)]

    # Simulate restart by reading persisted settings with a new Bridge instance.
    b2 = bridge_mod.Bridge(
        index_directory=tmp_path / "indexes",
        recovery_directory=tmp_path,
    )
    try:
        assert b2.get_last_workspace() == str(ws_a)
        assert b2.get_settings()["workspaces"] == [str(ws_a), str(ws_b)]
    finally:
        b2._close()


def test_last_workspace_relocate_remove_and_legacy_file(isolated_bridge, tmp_path: Path) -> None:
    b, settings_path = isolated_bridge
    ws_a = (tmp_path / "ws_a").resolve()
    ws_b = (tmp_path / "ws_b").resolve()
    ws_c = (tmp_path / "ws_c").resolve()
    for p in (ws_a, ws_b, ws_c):
        p.mkdir()

    # Legacy settings file without last_workspace loads cleanly.
    legacy = default_settings()
    del legacy["last_workspace"]
    legacy["workspaces"] = [str(ws_a), str(ws_b)]
    settings_path.write_text(json.dumps(legacy), encoding="utf-8")
    assert b.get_last_workspace() is None
    assert b.get_settings()["last_workspace"] is None

    # Set last_workspace explicitly without reordering.
    assert b.set_last_workspace(str(ws_a)) == str(ws_a)
    assert load_settings(settings_path)["workspaces"] == [str(ws_a), str(ws_b)]

    # Relocating the last workspace updates last_workspace to the new path.
    b.relocate_workspace(str(ws_a), str(ws_c))
    assert b.get_last_workspace() == str(ws_c)
    assert load_settings(settings_path)["workspaces"] == [str(ws_c), str(ws_b)]

    # Removing the last workspace clears it.
    b.remove_workspace(str(ws_c))
    assert b.get_last_workspace() is None
    assert b.get_settings()["last_workspace"] is None

    # If last_workspace points to an unregistered path, get_last_workspace returns None.
    b.set_last_workspace(str(ws_a))
    assert b.get_last_workspace() is None


def test_last_workspace_failed_open_does_not_overwrite(isolated_bridge, tmp_path: Path) -> None:
    b, _settings_path = isolated_bridge
    ws_a = (tmp_path / "ws_a").resolve()
    ws_a.mkdir()
    missing = tmp_path / "does_not_exist"

    b.add_workspace(str(ws_a))
    b.open_workspace(str(ws_a))
    assert b.get_last_workspace() == str(ws_a)

    with pytest.raises((FileNotFoundError, NotADirectoryError, ValueError, OSError)):
        b.open_workspace(str(missing))
    # Opening a missing workspace failed, so last_workspace must remain ws_a.
    assert b.get_last_workspace() == str(ws_a)


# --- Issue #5: active workspace removal cleanup ---


def test_remove_active_workspace_closes_watcher_index_and_search(isolated_bridge, tmp_path: Path) -> None:
    b, _settings_path = isolated_bridge
    ws_a = (tmp_path / "ws_a").resolve()
    ws_b = (tmp_path / "ws_b").resolve()
    ws_a.mkdir()
    ws_b.mkdir()
    (ws_a / "note.md").write_text("hello", encoding="utf-8")
    (ws_b / "other.md").write_text("world", encoding="utf-8")

    b.add_workspace(str(ws_a))
    b.add_workspace(str(ws_b))
    snap_a = b.open_workspace(str(ws_a))
    tree_a = b._tree
    index_a = b._index
    assert tree_a is not None
    assert index_a is not None

    tree_close_spy = MagicMock(wraps=tree_a.close)
    index_close_spy = MagicMock(wraps=index_a.close)
    tree_a.close = tree_close_spy  # type: ignore[method-assign]
    index_a.close = index_close_spy  # type: ignore[method-assign]

    b._content_search_cancel.clear()
    remaining = b.remove_workspace(str(ws_a))
    assert remaining == [str(ws_b)]
    assert tree_close_spy.call_count == 1
    assert index_close_spy.call_count == 1
    assert b._content_search_cancel.is_set()
    assert b._tree is None
    assert b._index is None

    with pytest.raises(ValueError, match="no longer active"):
        b.get_tree(snap_a["workspace_id"])

    # Opening another workspace works cleanly afterward.
    snap_b = b.open_workspace(str(ws_b))
    assert snap_b["workspace_id"] != snap_a["workspace_id"]
    assert b.get_tree(snap_b["workspace_id"])["workspace_id"] == snap_b["workspace_id"]


def test_remove_inactive_workspace_preserves_active_session(isolated_bridge, tmp_path: Path) -> None:
    b, _settings_path = isolated_bridge
    ws_a = (tmp_path / "ws_a").resolve()
    ws_b = (tmp_path / "ws_b").resolve()
    ws_a.mkdir()
    ws_b.mkdir()

    b.add_workspace(str(ws_a))
    b.add_workspace(str(ws_b))
    snap_a = b.open_workspace(str(ws_a))
    tree_a = b._tree
    index_a = b._index
    assert tree_a is not None and index_a is not None

    tree_close_spy = MagicMock(wraps=tree_a.close)
    index_close_spy = MagicMock(wraps=index_a.close)
    tree_a.close = tree_close_spy  # type: ignore[method-assign]
    index_a.close = index_close_spy  # type: ignore[method-assign]

    remaining = b.remove_workspace(str(ws_b))
    assert remaining == [str(ws_a)]
    assert tree_close_spy.call_count == 0
    assert index_close_spy.call_count == 0
    assert b._tree is tree_a
    assert b._index is index_a
    assert b.get_tree(snap_a["workspace_id"])["workspace_id"] == snap_a["workspace_id"]


def test_remove_active_workspace_save_failure_keeps_session_open(isolated_bridge, tmp_path: Path) -> None:
    b, _settings_path = isolated_bridge
    ws_a = (tmp_path / "ws_a").resolve()
    ws_a.mkdir()

    b.add_workspace(str(ws_a))
    snap_a = b.open_workspace(str(ws_a))
    tree_a = b._tree
    index_a = b._index
    assert tree_a is not None and index_a is not None

    tree_close_spy = MagicMock(wraps=tree_a.close)
    index_close_spy = MagicMock(wraps=index_a.close)
    tree_a.close = tree_close_spy  # type: ignore[method-assign]
    index_a.close = index_close_spy  # type: ignore[method-assign]

    with patch("backend.app.bridge.workspace_settings.save_settings", side_effect=OSError("disk full")):
        with pytest.raises(OSError, match="disk full"):
            b.remove_workspace(str(ws_a))

    assert tree_close_spy.call_count == 0
    assert index_close_spy.call_count == 0
    assert b._tree is tree_a
    assert b._index is index_a
    assert b.get_tree(snap_a["workspace_id"])["workspace_id"] == snap_a["workspace_id"]


def test_close_workspace_helper_ignores_mismatched_workspace_id(isolated_bridge, tmp_path: Path) -> None:
    b, _settings_path = isolated_bridge
    ws_a = (tmp_path / "ws_a").resolve()
    ws_a.mkdir()
    snap_a = b.open_workspace(str(ws_a))
    assert b._close_workspace("different-id") is False
    assert b._tree is not None
    assert b._close_workspace(snap_a["workspace_id"]) is True
    assert b._tree is None


# --- Issue #7: Windows maximize restore ---


def test_persist_window_state_normal_to_maximized_uses_restore_bounds(isolated_bridge) -> None:
    b, _settings_path = isolated_bridge
    window = SimpleNamespace(
        # Initial flag was False (started Normal), now maximized via WinForms.
        maximized=False,
        minimized=False,
        fullscreen=False,
        width=1920,
        height=1080,
        x=-8,
        y=-8,
        native=SimpleNamespace(
            WindowState="FormWindowState.Maximized",
            RestoreBounds=SimpleNamespace(Width=1200, Height=800, X=100, Y=60, IsEmpty=False),
        ),
    )
    b._attach_window(window)  # type: ignore[arg-type]
    b._persist_window_state()
    assert b.get_window_state() == {
        "width": 1200,
        "height": 800,
        "x": 100,
        "y": 60,
        "maximized": True,
        "fullscreen": False,
    }


def test_persist_window_state_maximized_to_normal_prefers_native_state(isolated_bridge) -> None:
    b, _settings_path = isolated_bridge
    window = SimpleNamespace(
        # Initial flag was True (started Maximized), now restored to Normal.
        maximized=True,
        minimized=False,
        fullscreen=False,
        width=1100,
        height=720,
        x=150,
        y=90,
        native=SimpleNamespace(
            WindowState="FormWindowState.Normal",
            RestoreBounds=SimpleNamespace(Width=900, Height=600, X=10, Y=10, IsEmpty=False),
        ),
    )
    b._attach_window(window)  # type: ignore[arg-type]
    b._persist_window_state()
    assert b.get_window_state() == {
        "width": 1100,
        "height": 720,
        "x": 150,
        "y": 90,
        "maximized": False,
        "fullscreen": False,
    }


def test_persist_window_state_skips_minimized(isolated_bridge) -> None:
    b, _settings_path = isolated_bridge
    b.set_window_state({"width": 1000, "height": 700, "maximized": False})
    window = SimpleNamespace(
        maximized=False,
        minimized=False,
        fullscreen=False,
        width=160,
        height=28,
        x=-32000,
        y=-32000,
        native=SimpleNamespace(WindowState="FormWindowState.Minimized"),
    )
    b._attach_window(window)  # type: ignore[arg-type]
    b._persist_window_state()
    assert b.get_window_state() == {"width": 1000, "height": 700, "maximized": False}


def test_persist_window_state_fallback_without_native_state(isolated_bridge) -> None:
    b, _settings_path = isolated_bridge
    window = SimpleNamespace(
        maximized=True,
        minimized=False,
        fullscreen=False,
        width=1280,
        height=760,
        x=40,
        y=30,
    )
    b._attach_window(window)  # type: ignore[arg-type]
    b._persist_window_state()
    assert b.get_window_state() == {
        "width": 1280,
        "height": 760,
        "x": 40,
        "y": 30,
        "maximized": True,
        "fullscreen": False,
    }
