"""Tests for backward-compatible recursive split-tree session persistence."""

import json
import os
import tempfile
from collections.abc import Iterator
from pathlib import Path

import pytest

from backend.app.recovery import (
    MAX_SPLIT_TREE_DEPTH,
    SplitTreeBranch,
    SplitTreeLeaf,
    SplitTreeWorkspaceSession,
    load_session,
    save_session,
)


def _nested_session() -> SplitTreeWorkspaceSession:
    return {
        "root": {
            "type": "branch",
            "id": "root-branch",
            "direction": "horizontal",
            "sizes": [0.4, 0.6],
            "nodes": [
                {
                    "type": "leaf",
                    "id": "leaf-left",
                    "paths": ["Notes/a.md", "Notes/b.md"],
                    "activePath": "Notes/a.md",
                },
                {
                    "type": "branch",
                    "id": "right-branch",
                    "direction": "vertical",
                    "sizes": [50, 50],
                    "nodes": [
                        {
                            "type": "leaf",
                            "id": "leaf-top-right",
                            "paths": ["Notes/c.md"],
                            "activePath": "Notes/c.md",
                        },
                        {
                            "type": "leaf",
                            "id": "leaf-bottom-right",
                            "paths": [],
                            "activePath": None,
                        },
                    ],
                },
            ],
        },
        "focusedPane": "leaf-top-right",
    }


@pytest.fixture
def tmp_dir() -> Iterator[Path]:
    with tempfile.TemporaryDirectory() as directory:
        yield Path(directory)


def _workspace_pair(base: Path) -> tuple[Path, Path, Path]:
    data_dir = base / "app-data"
    workspace = base / "workspace"
    other = base / "other"
    workspace.mkdir()
    other.mkdir()
    return data_dir, workspace, other


def _build_deep_tree(depth: int) -> dict[str, object]:
    node: dict[str, object] = {
        "type": "leaf",
        "id": f"leaf-{depth}",
        "paths": [],
        "activePath": None,
    }
    for level in range(depth - 1, -1, -1):
        sibling: SplitTreeLeaf = {
            "type": "leaf",
            "id": f"sibling-{level}",
            "paths": [],
            "activePath": None,
        }
        node = {
            "type": "branch",
            "id": f"branch-{level}",
            "direction": "horizontal",
            "sizes": [0.5, 0.5],
            "nodes": [node, sibling],
        }
    return node


def test_nested_split_tree_round_trip(tmp_dir: Path) -> None:
    data_dir, workspace, other = _workspace_pair(tmp_dir)
    session = _nested_session()

    save_session(data_dir, workspace, session)

    loaded = load_session(data_dir, workspace)
    assert loaded is not None
    assert "workspaceIdentity" not in loaded
    assert loaded == {
        "root": {
            "type": "branch",
            "id": "root-branch",
            "direction": "horizontal",
            "sizes": [0.4, 0.6],
            "nodes": [
                {
                    "type": "leaf",
                    "id": "leaf-left",
                    "paths": ["Notes/a.md", "Notes/b.md"],
                    "activePath": "Notes/a.md",
                },
                {
                    "type": "branch",
                    "id": "right-branch",
                    "direction": "vertical",
                    "sizes": [50.0, 50.0],
                    "nodes": [
                        {
                            "type": "leaf",
                            "id": "leaf-top-right",
                            "paths": ["Notes/c.md"],
                            "activePath": "Notes/c.md",
                        },
                        {
                            "type": "leaf",
                            "id": "leaf-bottom-right",
                            "paths": [],
                            "activePath": None,
                        },
                    ],
                },
            ],
        },
        "focusedPane": "leaf-top-right",
    }
    assert load_session(data_dir, other) is None


def test_single_leaf_root_round_trip(tmp_dir: Path) -> None:
    data_dir, workspace, _ = _workspace_pair(tmp_dir)
    session: SplitTreeWorkspaceSession = {
        "root": {
            "type": "leaf",
            "id": "only-leaf",
            "paths": [],
            "activePath": None,
        },
        "focusedPane": "only-leaf",
    }

    save_session(data_dir, workspace, session)
    assert load_session(data_dir, workspace) == session


def test_legacy_v1_session_remains_supported(tmp_dir: Path) -> None:
    data_dir, workspace, _ = _workspace_pair(tmp_dir)
    legacy = {
        "panes": {
            "left": {"paths": ["a.md"], "activePath": "a.md"},
            "right": {"paths": [], "activePath": None},
        },
        "splitOpen": True,
        "focusedPane": "left",
        "splitRatio": 0.55,
    }

    save_session(data_dir, workspace, legacy)
    assert load_session(data_dir, workspace) == legacy


def test_rejects_mixed_legacy_and_tree_fields(tmp_dir: Path) -> None:
    data_dir, workspace, _ = _workspace_pair(tmp_dir)
    mixed: dict[str, object] = {
        **_nested_session(),
        "splitOpen": True,
    }

    with pytest.raises(ValueError, match="unexpected fields"):
        save_session(data_dir, workspace, mixed)


@pytest.mark.parametrize("direction", ["diagonal", "row", "", None, 123])
def test_rejects_invalid_branch_direction(
    tmp_dir: Path, direction: object
) -> None:
    data_dir, workspace, _ = _workspace_pair(tmp_dir)
    session = _nested_session()
    branch = session["root"]
    assert branch["type"] == "branch"
    branch["direction"] = direction  # type: ignore[typeddict-item]

    with pytest.raises(ValueError, match="direction"):
        save_session(data_dir, workspace, session)


@pytest.mark.parametrize(
    "sizes",
    [
        [0.5],
        [0.3, 0.3, 0.4],
        [0.0, 1.0],
        [-0.5, 1.5],
        [float("nan"), 0.5],
        [float("inf"), 0.5],
        [float("-inf"), 0.5],
        [True, 0.5],
        ["0.5", 0.5],
        "0.5,0.5",
    ],
)
def test_rejects_invalid_branch_sizes(tmp_dir: Path, sizes: object) -> None:
    data_dir, workspace, _ = _workspace_pair(tmp_dir)
    session = _nested_session()
    branch = session["root"]
    assert branch["type"] == "branch"
    branch["sizes"] = sizes  # type: ignore[typeddict-item]

    with pytest.raises((TypeError, ValueError)):
        save_session(data_dir, workspace, session)


def test_rejects_branch_with_fewer_than_two_nodes(tmp_dir: Path) -> None:
    data_dir, workspace, _ = _workspace_pair(tmp_dir)
    empty_branch: dict[str, object] = {
        "root": {
            "type": "branch",
            "id": "b1",
            "direction": "horizontal",
            "sizes": [],
            "nodes": [],
        },
        "focusedPane": "b1",
    }
    single_node_branch: dict[str, object] = {
        "root": {
            "type": "branch",
            "id": "b1",
            "direction": "horizontal",
            "sizes": [1.0],
            "nodes": [
                {"type": "leaf", "id": "l1", "paths": [], "activePath": None}
            ],
        },
        "focusedPane": "l1",
    }

    with pytest.raises(ValueError, match="at least 2 nodes"):
        save_session(data_dir, workspace, empty_branch)
    with pytest.raises(ValueError, match="at least 2 nodes"):
        save_session(data_dir, workspace, single_node_branch)


def test_rejects_excessive_nesting_depth(tmp_dir: Path) -> None:
    data_dir, workspace, _ = _workspace_pair(tmp_dir)

    at_limit = {
        "root": _build_deep_tree(MAX_SPLIT_TREE_DEPTH),
        "focusedPane": f"leaf-{MAX_SPLIT_TREE_DEPTH}",
    }
    save_session(data_dir, workspace, at_limit)
    assert load_session(data_dir, workspace) == at_limit

    over_limit = {
        "root": _build_deep_tree(MAX_SPLIT_TREE_DEPTH + 1),
        "focusedPane": f"leaf-{MAX_SPLIT_TREE_DEPTH + 1}",
    }
    with pytest.raises(ValueError, match="maximum split-tree depth"):
        save_session(data_dir, workspace, over_limit)


@pytest.mark.parametrize(
    "bad_node",
    [
        {"type": "tab", "id": "x"},
        {"type": "leaf", "id": "x", "paths": [], "activePath": None, "extra": 1},
        {
            "type": "branch",
            "id": "x",
            "direction": "horizontal",
            "sizes": [1.0, 1.0],
            "nodes": [
                {"type": "leaf", "id": "a", "paths": [], "activePath": None},
                {"type": "leaf", "id": "b", "paths": [], "activePath": None},
            ],
            "extra": True,
        },
        "not-a-dict",
        {},
    ],
)
def test_rejects_arbitrary_or_malformed_nodes(
    tmp_dir: Path, bad_node: object
) -> None:
    data_dir, workspace, _ = _workspace_pair(tmp_dir)
    session = {"root": bad_node, "focusedPane": "x"}

    with pytest.raises((TypeError, ValueError)):
        save_session(data_dir, workspace, session)


@pytest.mark.parametrize("bad_id", ["", "   ", 42, None])
def test_rejects_invalid_node_id(tmp_dir: Path, bad_id: object) -> None:
    data_dir, workspace, _ = _workspace_pair(tmp_dir)
    session = {
        "root": {
            "type": "leaf",
            "id": bad_id,
            "paths": [],
            "activePath": None,
        },
        "focusedPane": bad_id,
    }

    with pytest.raises((TypeError, ValueError)):
        save_session(data_dir, workspace, session)


def test_rejects_duplicate_ids_and_invalid_focused_pane(tmp_dir: Path) -> None:
    data_dir, workspace, _ = _workspace_pair(tmp_dir)

    dup_leaf_id = _nested_session()
    root = dup_leaf_id["root"]
    assert root["type"] == "branch"
    right = root["nodes"][1]
    assert right["type"] == "branch"
    right["nodes"][0]["id"] = "leaf-left"
    with pytest.raises(ValueError, match="unique"):
        save_session(data_dir, workspace, dup_leaf_id)

    dup_branch_leaf_id = _nested_session()
    root2 = dup_branch_leaf_id["root"]
    assert root2["type"] == "branch"
    root2["nodes"][0]["id"] = "root-branch"
    with pytest.raises(ValueError, match="unique"):
        save_session(data_dir, workspace, dup_branch_leaf_id)

    focus_branch = _nested_session()
    focus_branch["focusedPane"] = "root-branch"
    with pytest.raises(ValueError, match="focusedPane"):
        save_session(data_dir, workspace, focus_branch)

    focus_missing = _nested_session()
    focus_missing["focusedPane"] = "does-not-exist"
    with pytest.raises(ValueError, match="focusedPane"):
        save_session(data_dir, workspace, focus_missing)


def test_missing_or_invalid_active_path_handling(tmp_dir: Path) -> None:
    data_dir, workspace, _ = _workspace_pair(tmp_dir)

    missing_key = {
        "root": {
            "type": "leaf",
            "id": "leaf-1",
            "paths": ["a.md"],
        },
        "focusedPane": "leaf-1",
    }
    with pytest.raises(ValueError, match="missing required fields"):
        save_session(data_dir, workspace, missing_key)

    active_not_in_paths = {
        "root": {
            "type": "leaf",
            "id": "leaf-1",
            "paths": ["a.md"],
            "activePath": "b.md",
        },
        "focusedPane": "leaf-1",
    }
    with pytest.raises(ValueError, match="activePath must be one of its paths"):
        save_session(data_dir, workspace, active_not_in_paths)

    none_active: SplitTreeWorkspaceSession = {
        "root": {
            "type": "leaf",
            "id": "leaf-1",
            "paths": ["a.md"],
            "activePath": None,
        },
        "focusedPane": "leaf-1",
    }
    save_session(data_dir, workspace, none_active)
    assert load_session(data_dir, workspace) == none_active


def test_rejects_shared_paths_across_leaves(tmp_dir: Path) -> None:
    data_dir, workspace, _ = _workspace_pair(tmp_dir)
    candidates = ["Notes/a.md"]
    if os.name == "nt":
        candidates.append("notes/A.md")

    for path in candidates:
        session = _nested_session()
        root: SplitTreeBranch = session["root"]  # type: ignore[assignment]
        right: SplitTreeBranch = root["nodes"][1]  # type: ignore[assignment]
        bottom_right: SplitTreeLeaf = right["nodes"][1]  # type: ignore[assignment]
        bottom_right["paths"] = [path]
        bottom_right["activePath"] = path
        with pytest.raises(ValueError, match="must not share paths"):
            save_session(data_dir, workspace, session)


def test_load_session_ignores_invalid_persisted_tree(tmp_dir: Path) -> None:
    data_dir, workspace, _ = _workspace_pair(tmp_dir)
    save_session(data_dir, workspace, _nested_session())
    session_file = next((data_dir / "sessions").glob("*.json"))
    raw = json.loads(session_file.read_text(encoding="utf-8"))
    raw["root"]["direction"] = "invalid"
    session_file.write_text(json.dumps(raw), encoding="utf-8")

    assert load_session(data_dir, workspace) is None
