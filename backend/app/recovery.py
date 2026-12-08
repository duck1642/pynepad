"""Persist workspace sessions and unsaved editor drafts as JSON files."""

import hashlib
import json
import os
import tempfile
from pathlib import Path
from typing import Literal, NotRequired, TypedDict, cast


class _SessionPane(TypedDict):
    paths: list[str]
    activePath: str | None


class _SessionPanes(TypedDict):
    left: _SessionPane
    right: _SessionPane


class WorkspaceSession(TypedDict):
    """Open-file and pane state saved for a workspace."""

    panes: _SessionPanes
    splitOpen: bool
    focusedPane: Literal["left", "right"]
    splitRatio: NotRequired[float]


class RecoveryDraft(TypedDict):
    """Unsaved editor text and the version of the file it was based on."""

    path: str
    text: str
    version: str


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


def _string_keyed_object(
    value: object, *, name: str, required_keys: set[str]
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
    return result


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
    session = _string_keyed_object(
        value,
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
    validated: WorkspaceSession = {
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
        return _validate_session(stored)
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


def load_draft(data_dir: Path, workspace_root: Path, path: str) -> RecoveryDraft | None:
    """Load a valid unsaved draft for a workspace-relative path."""
    relative_path = _validate_relative_path(path)
    identity = _workspace_identity(workspace_root)
    draft_file = _draft_path(data_dir, identity, relative_path)
    record = _read_json(draft_file, description=f"draft for {relative_path}")
    if record is None:
        return None
    try:
        draft = _stored_draft(record, identity=identity)
        if _path_identity(draft["path"]) != _path_identity(relative_path):
            return None
        return draft
    except (TypeError, ValueError):
        return None


def save_draft(
    data_dir: Path,
    workspace_root: Path,
    path: str,
    text: str,
    version: str,
) -> None:
    """Validate and atomically save the unsaved draft for a file."""
    relative_path = _validate_relative_path(path)
    if not isinstance(text, str):
        raise TypeError("text must be a string")
    if not isinstance(version, str):
        raise TypeError("version must be a string")
    identity = _workspace_identity(workspace_root)
    payload: dict[str, object] = {
        "workspaceIdentity": identity,
        "path": relative_path,
        "text": text,
        "version": version,
    }
    _atomic_write_json(
        _draft_path(data_dir, identity, relative_path),
        payload,
        description=f"draft for {relative_path}",
    )


def discard_draft(data_dir: Path, workspace_root: Path, path: str) -> None:
    """Remove a saved draft, if present."""
    relative_path = _validate_relative_path(path)
    identity = _workspace_identity(workspace_root)
    draft_file = _draft_path(data_dir, identity, relative_path)
    try:
        draft_file.unlink(missing_ok=True)
    except OSError as error:
        raise OSError(
            f"Could not discard draft for {relative_path} at {draft_file}: {error}"
        ) from error


def list_drafts(data_dir: Path, workspace_root: Path) -> list[RecoveryDraft]:
    """Return valid drafts for one workspace, skipping damaged records."""
    identity = _workspace_identity(workspace_root)
    directory = data_dir / "drafts"
    drafts: list[RecoveryDraft] = []
    for candidate in sorted(directory.glob(f"{_hash(identity)}-*.json")):
        try:
            record = _read_json(candidate, description="recovery draft")
            draft = _stored_draft(record, identity=identity)
            if candidate != _draft_path(data_dir, identity, draft["path"]):
                continue
        except (OSError, TypeError, ValueError):
            continue
        drafts.append(draft)
    return drafts
