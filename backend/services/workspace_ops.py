"""Workspace delete, name search, and move-with-rewrite operations."""

import os
import stat
from collections.abc import Callable
from pathlib import Path
from typing import TypedDict

from backend.app.local_history import HistoryMoveFailure, LocalHistoryStore
from backend.app.workspace import load_workspace_settings, save_workspace_settings
from backend.modules.link_paths import path_after_move
from backend.modules.notes import (
    NoteConflictError,
    NoteSnapshot,
    NoteVersion,
    note_path,
    save_note,
)
from backend.services.file_kinds import file_open_kind
from backend.services.filesystem import FileTree


class MoveFailure(TypedDict):
    path: str
    error: str


class MoveResult(TypedDict):
    destination: str
    updated: list[str]
    failures: list[MoveFailure]
    history_failures: list[HistoryMoveFailure]


class DeleteResult(TypedDict):
    path: str
    is_directory: bool
    mode: str
    warning: str | None


def delete_workspace_entry(
    tree: FileTree,
    path: str,
    expected_mode: str,
    *,
    active_note: str | None,
    open_notes: set[str],
    open_notes_registered: bool,
    recheck_index: Callable[[str, bool], None],
) -> tuple[DeleteResult, str | None, set[str]]:
    """Delete a workspace file or folder using the confirmed deletion mode."""
    if expected_mode not in ("recycle_bin", "permanent"):
        raise ValueError("Unsupported deletion mode")
    settings = load_workspace_settings(tree.root)
    mode = settings["deletion_mode"]
    if mode not in ("recycle_bin", "permanent"):
        raise ValueError(
            "Unsupported deletion mode. Choose System recycle bin or Permanently delete in Settings."
        )
    if mode != expected_mode:
        raise ValueError(
            "Deletion mode changed before deleting. Review Settings and try again."
        )

    is_directory = tree.delete_entry(path, mode)
    recheck_index(path, is_directory)

    def matches_deleted(candidate: str) -> bool:
        norm_candidate = os.path.normcase(candidate).replace("\\", "/")
        norm_deleted = os.path.normcase(path).replace("\\", "/")
        if norm_candidate == norm_deleted:
            return True
        return is_directory and norm_candidate.startswith(norm_deleted + "/")

    next_active_note = active_note
    if active_note is not None:
        try:
            active_rel = Path(active_note).relative_to(tree.root).as_posix()
        except ValueError:
            active_rel = ""
        if active_rel and matches_deleted(active_rel):
            next_active_note = None

    next_open_notes = open_notes
    if open_notes_registered:
        remaining_open: set[str] = set()
        for watched in open_notes:
            try:
                watched_rel = Path(watched).relative_to(tree.root).as_posix()
            except ValueError:
                remaining_open.add(watched)
                continue
            if not matches_deleted(watched_rel):
                remaining_open.add(watched)
        next_open_notes = remaining_open

    warning: str | None = None
    raw_new_notes = settings.get("new_notes_folder")
    if isinstance(raw_new_notes, str):
        normalized_new_notes = Path(raw_new_notes.strip()).as_posix()
        if normalized_new_notes != "." and matches_deleted(normalized_new_notes):
            try:
                settings["new_notes_folder"] = "."
                save_workspace_settings(tree.root, settings)
            except Exception:
                warning = (
                    "Deleted, but the default new notes folder setting could not be updated."
                )

    result: DeleteResult = {
        "path": path,
        "is_directory": is_directory,
        "mode": mode,
        "warning": warning,
    }
    return result, next_active_note, next_open_notes


def search_workspace_names(
    tree: FileTree,
    query: str,
    *,
    is_current: Callable[[], bool],
    limit: int = 500,
    catalog_search: (
        Callable[[str, int, Callable[[], bool], int], dict[str, object] | None] | None
    ) = None,
) -> dict[str, object]:
    """Search workspace entry names with cooperative cancellation and truncation."""
    if not isinstance(query, str) or not query.strip():
        raise ValueError("A search term is required")
    if catalog_search is not None:
        if not is_current():
            return {"items": [], "truncated": False, "error": None}
        cached = catalog_search(query, tree.ignore.revision, is_current, limit)
        if not is_current():
            return {"items": [], "truncated": False, "error": None}
        if cached is not None:
            return cached
    needle = query.casefold()
    results: list[dict[str, object]] = []
    errors: list[str] = []

    def on_error(error: OSError) -> None:
        errors.append(str(error))

    def response(*, truncated: bool = False) -> dict[str, object]:
        if not is_current():
            return {"items": [], "truncated": False, "error": None}
        return {
            "items": results,
            "truncated": truncated,
            "error": errors[0] if errors else None,
        }

    for dir_rel, _dir_path, visible_dirs, visible_files in tree.ignore.walk_visible(
        tree.root, on_error=on_error
    ):
        if not is_current():
            return response()
        dir_prefix = f"{dir_rel}/" if dir_rel else ""
        for entries, is_directory in ((visible_dirs, True), (visible_files, False)):
            for entry in entries:
                name = entry.name
                if needle not in name.casefold():
                    continue
                results.append(
                    {
                        "path": f"{dir_prefix}{name}",
                        "is_directory": is_directory,
                    }
                )
                if len(results) == limit:
                    return response(truncated=True)
    return response()


def editable_regular_files_under_move(
    root: Path,
    source_path: Path,
    destination: str,
    is_directory: bool,
) -> list[tuple[str, str]]:
    """List moved text files without following symlinks or junctions."""
    candidates: list[Path] = []
    if not is_directory:
        mode = source_path.lstat().st_mode
        if stat.S_ISREG(mode) and file_open_kind(source_path.name) != "external":
            candidates.append(source_path)
    else:
        pending = [source_path]
        while pending:
            directory = pending.pop()
            with os.scandir(directory) as entries:
                for entry in sorted(entries, key=lambda item: item.name):
                    path = Path(entry.path)
                    try:
                        mode = entry.stat(follow_symlinks=False).st_mode
                    except FileNotFoundError:
                        continue
                    is_junction = getattr(path, "is_junction", lambda: False)()
                    if stat.S_ISLNK(mode) or is_junction:
                        continue
                    if stat.S_ISDIR(mode):
                        pending.append(path)
                    elif (
                        stat.S_ISREG(mode)
                        and file_open_kind(path.name) != "external"
                    ):
                        candidates.append(path)

    paths: list[tuple[str, str]] = []
    source_relative = source_path.relative_to(root).as_posix()
    for path in candidates:
        relative = path.relative_to(root).as_posix()
        paths.append(
            (relative, path_after_move(relative, source_relative, destination))
        )
    return paths


def commit_workspace_move(
    tree: FileTree,
    history: LocalHistoryStore,
    source: str,
    destination: str,
    snapshots: list[NoteVersion] | None,
    rewrites: list[NoteSnapshot],
    *,
    active_note: str | None,
    open_notes: set[str],
    open_notes_registered: bool,
    validate_link_plan: Callable[[list[NoteVersion], list[NoteSnapshot]], None],
    on_paths_moved: Callable[[str | None, set[str]], None],
    recheck_index: Callable[[str, bool], None],
    note_changed: Callable[[Path], None],
) -> MoveResult:
    """Move one entry, rekey history, and save planned link rewrites at new paths."""
    source_path, destination_path, is_directory = tree.validate_move_entry(
        source, destination
    )
    if source == destination:
        raise ValueError("Choose a different destination")
    if not is_directory:
        source_kind = file_open_kind(source_path.name)
        dest_kind = file_open_kind(destination_path.name)
        if source_kind != dest_kind:
            if source_kind == "markdown":
                raise ValueError("A Markdown note must keep its .md extension")
            if dest_kind == "markdown":
                raise ValueError("A non-Markdown file cannot be renamed to .md")
            raise ValueError("Cannot change between text and external file types")
    if snapshots is None:
        if rewrites != []:
            raise ValueError("Note rewrites require a complete scan")
    else:
        validate_link_plan(snapshots, rewrites)

    history_paths = editable_regular_files_under_move(
        tree.root, source_path, destination, is_directory
    )
    history_plan = history.plan_path_moves(tree.root, history_paths)

    moved_rewrites = [
        (path_after_move(note["path"], source, destination), note)
        for note in rewrites
    ]
    moved_active_note = None
    if active_note is not None:
        active = Path(active_note).relative_to(tree.root).as_posix()
        moved_active = path_after_move(active, source, destination)
        if moved_active != active:
            moved_active_note = tree.root / moved_active
    moved_open_files: list[Path] = []
    rebased_open_files: set[str] = set()
    for watched in open_notes:
        try:
            watched_rel = Path(watched).relative_to(tree.root).as_posix()
        except ValueError:
            rebased_open_files.add(watched)
            continue
        moved_rel = path_after_move(watched_rel, source, destination)
        if moved_rel != watched_rel:
            moved_path = tree.root / moved_rel
            rebased_open_files.add(os.path.normcase(os.path.abspath(moved_path)))
            moved_open_files.append(moved_path)
        else:
            rebased_open_files.add(watched)

    # The caller's lock serializes app operations. External writers can still
    # change files between checks, the rename, and individual note saves.
    tree.move_entry(source, destination)
    history_failures = history.apply_path_moves(history_plan)
    next_active_note = (
        os.path.normcase(os.path.abspath(moved_active_note))
        if moved_active_note is not None
        else active_note
    )
    next_open_notes = rebased_open_files if open_notes_registered else open_notes
    on_paths_moved(next_active_note, next_open_notes)

    result: MoveResult = {
        "destination": destination,
        "updated": [],
        "failures": [],
        "history_failures": history_failures,
    }
    for path, note in moved_rewrites:
        try:
            if note_path(tree.root, path) != tree.root / path:
                raise NoteConflictError("Note path changed to a link or junction")
            save_note(
                tree.root,
                path,
                note["content"],
                note["version"],
                note.get("has_bom", False),
                history=history,
                history_reason="link-rewrite",
            )
        except (OSError, NoteConflictError, ValueError) as error:
            result["failures"].append({"path": path, "error": str(error)})
        else:
            result["updated"].append(path)
            recheck_index(path, False)
    recheck_index(source, is_directory)
    recheck_index(destination, is_directory)
    if moved_active_note is not None:
        note_changed(moved_active_note)
    for moved_path in moved_open_files:
        note_changed(moved_path)
    return result
