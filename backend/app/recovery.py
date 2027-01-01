"""Persist workspace sessions and unsaved editor drafts as JSON files."""

import hashlib
import json
import math
import os
import re
import stat
import tempfile
import uuid
from pathlib import Path
from typing import Literal, NotRequired, TypedDict, cast

MAX_SPLIT_TREE_DEPTH = 16


class _SessionPane(TypedDict):
    paths: list[str]
    activePath: str | None


class _SessionPanes(TypedDict):
    left: _SessionPane
    right: _SessionPane


class LegacyWorkspaceSession(TypedDict):
    """Legacy v1 two-pane open-file and pane state saved for a workspace."""

    panes: _SessionPanes
    splitOpen: bool
    focusedPane: Literal["left", "right"]
    splitRatio: NotRequired[float]


class SplitTreeLeaf(TypedDict):
    """A single editor pane leaf in a recursive split tree."""

    type: Literal["leaf"]
    id: str
    paths: list[str]
    activePath: str | None


class SplitTreeBranch(TypedDict):
    """A horizontal or vertical split container in a recursive split tree."""

    type: Literal["branch"]
    id: str
    direction: Literal["horizontal", "vertical"]
    sizes: list[float]
    nodes: list["SplitTreeNode"]


SplitTreeNode = SplitTreeBranch | SplitTreeLeaf


class SplitTreeWorkspaceSession(TypedDict):
    """Open-file and recursive split-tree state saved for a workspace."""

    root: SplitTreeNode
    focusedPane: str


WorkspaceSession = LegacyWorkspaceSession | SplitTreeWorkspaceSession


class RecoveryDraft(TypedDict):
    """Unsaved editor text and the version of the file it was based on."""

    path: str
    text: str
    version: str


class DraftRevision(RecoveryDraft):
    """An immutable draft, addressed by workspace, relative path and revision."""

    revision: str
    savedAt: int


def _workspace_identity(workspace_root: Path) -> str:
    """Match the app's host-aware identity for a workspace path."""
    return os.path.normcase(os.path.abspath(str(workspace_root)))


def _hash(value: str) -> str:
    return hashlib.sha256(os.fsencode(value)).hexdigest()


def _path_identity(path: str) -> str:
    """Compare relative paths using the host operating system's rules."""
    return os.path.normcase(path)


def _validate_relative_path(path: object) -> str:
    """Validate a canonical workspace-relative path without checking the disk."""
    if not isinstance(path, str):
        raise TypeError("path must be a string")
    if not path or "\\" in path or "\x00" in path or Path(path).anchor:
        raise ValueError("Expected a workspace-relative path")
    parts = path.split("/")
    if any(part in ("", ".", "..") for part in parts):
        raise ValueError("Expected a canonical workspace-relative path")
    return path


def previous_location(value: str) -> Path:
    """An old path is only a storage key. Do not resolve, stat or open it."""
    if not isinstance(value, str) or not value or "\x00" in value:
        raise ValueError("Enter the full previous workspace path")
    path = Path(value)
    if not path.is_absolute() or ".." in path.parts:
        raise ValueError("Enter the full previous workspace path")
    return path


def previous_file(value: str) -> str:
    """Accept a manually entered native path, keeping the stored form canonical."""
    if isinstance(value, str) and os.name == "nt":
        value = value.replace("\\", "/")
    return _validate_relative_path(value)


def _string_keyed_object(
    value: object,
    *,
    name: str,
    required_keys: set[str],
    allowed_keys: set[str] | None = None,
) -> dict[str, object]:
    """Validate an object has required string-keyed fields and return its values."""
    if not isinstance(value, dict):
        raise TypeError(f"{name} must be an object")
    result: dict[str, object] = {}
    # A dict's runtime keys and values are objects; validate keys before returning.
    for key, item in cast(dict[object, object], value).items():
        if not isinstance(key, str):
            raise ValueError(f"{name} must use string keys")
        result[key] = item
    if not required_keys.issubset(result):
        raise ValueError(f"{name} is missing required fields")
    if allowed_keys is not None:
        unexpected = set(result) - allowed_keys
        if unexpected:
            raise ValueError(
                f"{name} contains unexpected fields: {', '.join(sorted(unexpected))}"
            )
    return result


def _validate_node_id(value: object, *, name: str, seen_ids: set[str]) -> str:
    if not isinstance(value, str):
        raise TypeError(f"{name}.id must be a string")
    if not value or not value.strip():
        raise ValueError(f"{name}.id must be a non-empty string")
    if value in seen_ids:
        raise ValueError(f"{name}.id must be unique")
    seen_ids.add(value)
    return value


def _validate_split_tree_node(
    value: object,
    *,
    name: str,
    depth: int,
    seen_ids: set[str],
    leaf_ids: set[str],
    seen_paths: set[str],
) -> SplitTreeNode:
    if depth > MAX_SPLIT_TREE_DEPTH:
        raise ValueError(
            f"{name} exceeds maximum split-tree depth of {MAX_SPLIT_TREE_DEPTH}"
        )
    node = _string_keyed_object(value, name=name, required_keys={"type", "id"})
    node_type = node["type"]
    if node_type == "leaf":
        leaf = _string_keyed_object(
            node,
            name=name,
            required_keys={"type", "id", "paths", "activePath"},
            allowed_keys={"type", "id", "paths", "activePath"},
        )
        node_id = _validate_node_id(leaf["id"], name=name, seen_ids=seen_ids)
        pane = _validate_pane(
            {"paths": leaf["paths"], "activePath": leaf["activePath"]},
            name=name,
        )
        for path in pane["paths"]:
            identity = _path_identity(path)
            if identity in seen_paths:
                raise ValueError("session.root leaves must not share paths")
            seen_paths.add(identity)
        leaf_ids.add(node_id)
        return {
            "type": "leaf",
            "id": node_id,
            "paths": pane["paths"],
            "activePath": pane["activePath"],
        }
    if node_type == "branch":
        branch = _string_keyed_object(
            node,
            name=name,
            required_keys={"type", "id", "direction", "sizes", "nodes"},
            allowed_keys={"type", "id", "direction", "sizes", "nodes"},
        )
        node_id = _validate_node_id(branch["id"], name=name, seen_ids=seen_ids)
        direction = branch["direction"]
        if direction not in ("horizontal", "vertical"):
            raise ValueError(f"{name}.direction must be horizontal or vertical")
        raw_nodes = branch["nodes"]
        if not isinstance(raw_nodes, list):
            raise TypeError(f"{name}.nodes must be a list")
        if len(raw_nodes) < 2:
            raise ValueError(f"{name}.nodes must contain at least 2 nodes")
        raw_sizes = branch["sizes"]
        if not isinstance(raw_sizes, list):
            raise TypeError(f"{name}.sizes must be a list")
        if len(raw_sizes) != len(raw_nodes):
            raise ValueError(f"{name}.sizes must match the length of {name}.nodes")
        sizes: list[float] = []
        for idx, raw_size in enumerate(cast(list[object], raw_sizes)):
            if isinstance(raw_size, bool) or not isinstance(raw_size, (int, float)):
                raise TypeError(f"{name}.sizes[{idx}] must be a finite positive number")
            size = float(raw_size)
            if not math.isfinite(size) or size <= 0:
                raise ValueError(
                    f"{name}.sizes[{idx}] must be a finite positive number"
                )
            sizes.append(size)
        nodes = [
            _validate_split_tree_node(
                child,
                name=f"{name}.nodes[{idx}]",
                depth=depth + 1,
                seen_ids=seen_ids,
                leaf_ids=leaf_ids,
                seen_paths=seen_paths,
            )
            for idx, child in enumerate(cast(list[object], raw_nodes))
        ]
        return {
            "type": "branch",
            "id": node_id,
            "direction": direction,
            "sizes": sizes,
            "nodes": nodes,
        }
    raise ValueError(f"{name}.type must be branch or leaf")


def _validate_pane(value: object, *, name: str) -> _SessionPane:
    pane = _string_keyed_object(value, name=name, required_keys={"paths", "activePath"})
    raw_paths = pane["paths"]
    if not isinstance(raw_paths, list):
        raise TypeError(f"{name}.paths must be a list")
    # A list's runtime elements are objects and are validated individually below.
    paths = [_validate_relative_path(path) for path in cast(list[object], raw_paths)]
    path_identities = [_path_identity(path) for path in paths]
    if len(set(path_identities)) != len(path_identities):
        raise ValueError(f"{name}.paths must not contain duplicates")

    raw_active_path = pane["activePath"]
    if raw_active_path is None:
        active_path = None
    else:
        active_path = _validate_relative_path(raw_active_path)
        if _path_identity(active_path) not in path_identities:
            raise ValueError(f"{name}.activePath must be one of its paths")
    return {"paths": paths, "activePath": active_path}


def _validate_session(value: object) -> WorkspaceSession:
    raw_session = _string_keyed_object(value, name="session", required_keys=set())
    if "root" in raw_session:
        session = _string_keyed_object(
            raw_session,
            name="session",
            required_keys={"root", "focusedPane"},
            allowed_keys={"root", "focusedPane"},
        )
        seen_ids: set[str] = set()
        leaf_ids: set[str] = set()
        seen_paths: set[str] = set()
        root = _validate_split_tree_node(
            session["root"],
            name="session.root",
            depth=0,
            seen_ids=seen_ids,
            leaf_ids=leaf_ids,
            seen_paths=seen_paths,
        )
        focused_pane = session["focusedPane"]
        if not isinstance(focused_pane, str):
            raise TypeError("session.focusedPane must be a string")
        if focused_pane not in leaf_ids:
            raise ValueError("session.focusedPane must reference a leaf id")
        return {
            "root": root,
            "focusedPane": focused_pane,
        }

    session = _string_keyed_object(
        raw_session,
        name="session",
        required_keys={"panes", "splitOpen", "focusedPane"},
    )
    raw_panes = _string_keyed_object(
        session["panes"], name="session.panes", required_keys={"left", "right"}
    )
    panes: _SessionPanes = {
        "left": _validate_pane(raw_panes["left"], name="session.panes.left"),
        "right": _validate_pane(raw_panes["right"], name="session.panes.right"),
    }
    left_paths = {_path_identity(path) for path in panes["left"]["paths"]}
    if any(_path_identity(path) in left_paths for path in panes["right"]["paths"]):
        raise ValueError("session.panes must not share paths")

    split_open = session["splitOpen"]
    if not isinstance(split_open, bool):
        raise TypeError("session.splitOpen must be a boolean")
    focused_pane = session["focusedPane"]
    if focused_pane not in ("left", "right"):
        raise ValueError("session.focusedPane must be left or right")
    validated: LegacyWorkspaceSession = {
        "panes": panes,
        "splitOpen": split_open,
        "focusedPane": focused_pane,
    }
    if "splitRatio" in session:
        split_ratio = session["splitRatio"]
        if isinstance(split_ratio, bool) or not isinstance(split_ratio, (int, float)):
            raise TypeError("session.splitRatio must be a finite number")
        if not 0 <= split_ratio <= 1:
            raise ValueError("session.splitRatio must be between 0 and 1")
        validated["splitRatio"] = float(split_ratio)
    return validated


def _session_path(data_dir: Path, identity: str) -> Path:
    return data_dir / "sessions" / f"{_hash(identity)}.json"


def _draft_path(data_dir: Path, identity: str, relative_path: str) -> Path:
    return (
        data_dir
        / "drafts"
        / f"{_hash(identity)}-{_hash(_path_identity(relative_path))}.json"
    )


def _stored_draft(value: object, *, identity: str) -> RecoveryDraft:
    record = _string_keyed_object(
        value,
        name="draft",
        required_keys={"workspaceIdentity", "path", "text", "version"},
    )
    if record["workspaceIdentity"] != identity:
        raise ValueError("Draft belongs to another workspace")
    path = _validate_relative_path(record["path"])
    text = record["text"]
    if not isinstance(text, str):
        raise TypeError("draft.text must be a string")
    version = record["version"]
    if not isinstance(version, str):
        raise TypeError("draft.version must be a string")
    return {"path": path, "text": text, "version": version}


def _read_json(path: Path, *, description: str) -> object | None:
    """Read a JSON record, returning None when its file or JSON is unusable."""
    try:
        if _is_link_or_junction(path.parent.parent) or _is_link_or_junction(path.parent) or _is_link_or_junction(path):
            raise OSError(f"{description} cannot follow a link or junction")
        data: object = json.loads(path.read_text(encoding="utf-8"))
    except (FileNotFoundError, UnicodeError, json.JSONDecodeError, RecursionError):
        return None
    except OSError as error:
        raise OSError(f"Could not read {description} at {path}: {error}") from error
    return data


def _atomic_write_json(
    path: Path, payload: dict[str, object], *, description: str
) -> None:
    """Write a JSON record atomically and retain the old file on failure."""
    temporary: str | None = None
    try:
        if _is_link_or_junction(path.parent.parent) or _is_link_or_junction(path.parent) or _is_link_or_junction(path):
            raise OSError(f"{description} cannot write through a link or junction")
        content = json.dumps(payload, ensure_ascii=True, indent=2)
        path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            newline="\n",
            dir=path.parent,
            prefix=f".{path.name}.",
            suffix=".tmp",
            delete=False,
        ) as file:
            temporary = file.name
            file.write(content)
            file.write("\n")
            file.flush()
            os.fsync(file.fileno())
        os.replace(temporary, path)
        temporary = None
    except OSError as error:
        raise OSError(f"Could not save {description} at {path}: {error}") from error
    finally:
        if temporary is not None:
            try:
                Path(temporary).unlink(missing_ok=True)
            except OSError:
                pass


def load_session(data_dir: Path, workspace_root: Path) -> WorkspaceSession | None:
    """Load a valid session record for a workspace, if one exists."""
    identity = _workspace_identity(workspace_root)
    path = _session_path(data_dir, identity)
    record = _read_json(path, description="session recovery data")
    if record is None:
        return None
    try:
        stored = _string_keyed_object(
            record,
            name="stored session",
            required_keys={"workspaceIdentity"},
        )
        if stored["workspaceIdentity"] != identity:
            return None
        session_payload = {
            key: item
            for key, item in stored.items()
            if key != "workspaceIdentity"
        }
        return _validate_session(session_payload)
    except (TypeError, ValueError):
        return None


def save_session(data_dir: Path, workspace_root: Path, session: object) -> None:
    """Validate and atomically save a workspace's session state."""
    identity = _workspace_identity(workspace_root)
    payload: dict[str, object] = {
        "workspaceIdentity": identity,
        **_validate_session(session),
    }
    _atomic_write_json(
        _session_path(data_dir, identity),
        payload,
        description="session recovery data",
    )


def _revision_path(base: Path, revision: str) -> Path:
    if not isinstance(revision, str) or not re.fullmatch(r"[0-9a-f]{32}", revision):
        raise ValueError("Invalid draft revision")
    return base.with_suffix(f".{revision}.json")


def _is_link_or_junction(path: Path) -> bool:
    """Return True for a symlink or Windows directory junction."""
    is_junction = getattr(path, "is_junction", None)
    return path.is_symlink() or (callable(is_junction) and bool(is_junction()))


def _read_revision(candidate: Path, identity: str) -> tuple[DraftRevision, int] | None:
    """Read one file handle so even a concurrent legacy replace has a stable ID."""
    try:
        if _is_link_or_junction(candidate):
            return None
        candidate_stat = candidate.stat(follow_symlinks=False)
        if not stat.S_ISREG(candidate_stat.st_mode):
            return None
        with candidate.open("rb") as stream:
            file_stat = os.fstat(stream.fileno())
            if not stat.S_ISREG(file_stat.st_mode):
                return None
            raw = stream.read()
        draft = _stored_draft(json.loads(raw.decode("utf-8")), identity=identity)
        base = _draft_path(candidate.parent.parent, identity, draft["path"])
        if candidate == base:
            digest = hashlib.sha256(str(file_stat.st_mtime_ns).encode() + b":" + raw)
            revision = "legacy-" + digest.hexdigest()
            if (candidate.parent / f"{revision}.dismissed").is_file():
                return None
        else:
            revision = candidate.stem.rsplit(".", 1)[-1]
            if candidate != _revision_path(base, revision):
                return None
        return (
            {**draft, "revision": revision, "savedAt": file_stat.st_mtime_ns // 10**6},
            file_stat.st_mtime_ns,
        )
    except (OSError, TypeError, ValueError, RecursionError):
        return None


def list_drafts(
    data_dir: Path, workspace_root: Path, path: str | None = None
) -> list[DraftRevision]:
    """Find every recovery choice, including interrupted rotations."""
    identity = _workspace_identity(workspace_root)
    directory = data_dir / "drafts"
    if _is_link_or_junction(data_dir) or _is_link_or_junction(directory):
        return []
    if path is None:
        prefix = f"{_hash(identity)}-"
    else:
        prefix = _draft_path(data_dir, identity, _validate_relative_path(path)).stem
    entries: list[tuple[int, DraftRevision]] = []
    # iterdir surfaces access errors which glob can silently suppress.
    try:
        candidates = list(directory.iterdir())
    except FileNotFoundError:
        return []
    for candidate in candidates:
        if not candidate.name.startswith(prefix) or candidate.suffix != ".json":
            continue
        loaded = _read_revision(candidate, identity)
        if loaded is None:
            continue
        draft, mtime_ns = loaded
        if path is None or _path_identity(path) == _path_identity(draft["path"]):
            entries.append((mtime_ns, draft))
    entries.sort(key=lambda item: (-item[0], item[1]["revision"]))
    return [draft for _, draft in entries]


def load_draft(
    data_dir: Path, workspace_root: Path, path: str, revision: str | None = None
) -> DraftRevision | None:
    """A path alone is ambiguous when several editors have unsaved changes."""
    if revision is None:
        drafts = list_drafts(data_dir, workspace_root, path)
        return drafts[0] if len(drafts) == 1 else None
    identity = _workspace_identity(workspace_root)
    base = _draft_path(data_dir, identity, _validate_relative_path(path))
    if _is_link_or_junction(data_dir) or _is_link_or_junction(base.parent):
        return None
    candidate = base if _is_legacy(revision) else _revision_path(base, revision)
    loaded = _read_revision(candidate, identity)
    if loaded is None:
        return None
    draft, _ = loaded
    return draft if draft["revision"] == revision else None


def _is_legacy(revision: str) -> bool:
    return isinstance(revision, str) and bool(
        re.fullmatch("legacy-[0-9a-f]{64}", revision)
    )


def save_draft(
    data_dir: Path, workspace_root: Path, path: str, text: str, version: str
) -> str:
    """Publish a new revision. Only the editor knows which prior ID it owns."""
    relative_path = _validate_relative_path(path)
    if not isinstance(text, str):
        raise TypeError("text must be a string")
    if not isinstance(version, str):
        raise TypeError("version must be a string")
    identity = _workspace_identity(workspace_root)
    revision = uuid.uuid4().hex
    base = _draft_path(data_dir, identity, relative_path)
    _atomic_write_json(
        _revision_path(base, revision),
        {
            "workspaceIdentity": identity,
            "path": relative_path,
            "text": text,
            "version": version,
        },
        description=f"draft for {relative_path}",
    )
    return revision


def discard_draft(
    data_dir: Path, workspace_root: Path, path: str, revision: str
) -> None:
    """Never unlink a mutable legacy slot or resolve a deletion by path alone."""
    relative_path = _validate_relative_path(path)
    identity = _workspace_identity(workspace_root)
    base = _draft_path(data_dir, identity, relative_path)
    if _is_legacy(revision):
        if load_draft(data_dir, workspace_root, path, revision):
            _atomic_write_json(
                base.parent / f"{revision}.dismissed",
                {},
                description="legacy draft dismissal",
            )
        return
    target = _revision_path(base, revision)
    try:
        if _is_link_or_junction(data_dir) or _is_link_or_junction(target.parent) or _is_link_or_junction(target):
            raise OSError(f"Cannot discard draft through a link or junction: {relative_path}")
        target.unlink(missing_ok=True)
    except OSError as error:
        raise OSError(
            f"Could not discard draft for {relative_path}: {error}"
        ) from error
