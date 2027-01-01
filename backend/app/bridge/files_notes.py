"""Workspace lifecycle, file tree, sessions, notes, moves, and link operations."""

import hashlib
import json
import os
import stat
import subprocess
import sys
import webbrowser
from pathlib import Path
from urllib.parse import urlsplit

from backend.app import recovery
from backend.app.bridge._base import NoteTargets, _BridgeBase, _settings_path
from backend.app.local_history import LocalHistoryStorageError
from backend.app.save_diagnostics import SavePhase, safe_save_source
from backend.app.settings import load_settings
from backend.modules.link_paths import resolve_moved_targets
from backend.modules.notes import (
    TEXT_FILE_MAX_BYTES,
    UTF16_UTF32_BOMS,
    NoteBatch,
    NoteSnapshot,
    NoteVersion,
    TextFileReadResult,
    TextFileSnapshot,
    list_markdown_notes,
    markdown_name,
    note_path,
    read_note,
    read_note_batch,
    read_text_file,
    resolve_note_link,
    save_note,
    save_text_file,
    validate_note_rewrites,
    validate_note_scan,
    workspace_file_path,
)
from backend.services.attachments import TEXT_ATTACHMENT_EXTENSIONS
from backend.services.filesystem import FileTree, TreeSnapshot
from backend.services.indexing import WorkspaceIndex
from backend.services.workspace_ops import (
    DeleteResult,
    MoveResult,
    commit_workspace_move,
    delete_workspace_entry,
)


class FilesNotesMixin(_BridgeBase):
    """Bridge methods for workspace files, sessions, notes, moves, and links."""

    def open_workspace(self, workspace_root: str) -> TreeSnapshot:
        if not isinstance(workspace_root, str) or not workspace_root.strip():
            raise ValueError("workspace_root must be a non-empty path string")
        with self._lock:
            self._close_workspace()
            index: WorkspaceIndex | None = None

            def on_change(
                source: Path, destination: Path | None, is_directory: bool
            ) -> None:
                if index is None:
                    return
                is_move = destination is not None
                for path, is_move_source in ((source, is_move), (destination, False)):
                    if path is None or not path.is_relative_to(tree.root):
                        continue
                    relative = path.relative_to(tree.root).as_posix()
                    if tree.ignore.is_internal_path(relative):
                        continue
                    if relative == "." or tree.ignore.is_ignore_file(path):
                        index.invalidate_catalog()
                        index.reconcile()
                    else:
                        if is_move_source:
                            index.remove_catalog_path(
                                relative, is_directory=is_directory
                            )
                        else:
                            index.update_catalog_path(
                                relative, is_directory=is_directory
                            )
                        if is_directory or path.suffix.lower() == ".md":
                            index.recheck_path(relative)

            tree = FileTree(
                Path(workspace_root),
                self._tree_changed,
                self._note_changed,
                notify_change=on_change,
                internal_directories=(
                    self._recovery_directory / "sessions",
                    self._recovery_directory / "drafts",
                    self._recovery_directory / "history",
                ),
            )
            workspace_index: WorkspaceIndex | None = None
            try:
                directory = self._index_directory or _settings_path().parent / "indexes"
                key = hashlib.sha256(os.fsencode(os.path.normcase(tree.root))).hexdigest()
                workspace_index = WorkspaceIndex(
                    tree.root,
                    directory / f"{key}.sqlite3",
                    lambda path, is_directory: tree.ignore.is_excluded(
                        path, is_directory=is_directory
                    ),
                    self._index_changed,
                    ignore=tree.ignore,
                )
                workspace_index.start()
                index = workspace_index
                tree.set_visible("", True)
                snapshot = tree.snapshot()
            except Exception:
                try:
                    tree.close()
                finally:
                    if workspace_index is not None:
                        workspace_index.close()
                raise
            warnings: list[str] = []
            resolved_recovery = self._recovery_directory.resolve(strict=False)
            if resolved_recovery == tree.root or resolved_recovery.is_relative_to(
                tree.root
            ):
                warnings.append(
                    "Pynepad app data is inside this workspace. Local history saving is blocked until the workspace is moved outside it."
                )
            if warnings:
                snapshot["warnings"] = warnings
            self._tree = tree
            self._index = index
            self._record_last_workspace(str(tree.root))
            return snapshot

    def _record_last_workspace(self, workspace_root: str) -> None:
        """Best-effort update of last_workspace after a successful open."""
        try:
            path = _settings_path()
            settings = load_settings(path)
            paths = settings.get("workspaces")
            target_key = self._workspace_path_key(workspace_root)
            stored = workspace_root
            if isinstance(paths, list):
                for entry in paths:
                    if isinstance(entry, str):
                        try:
                            entry_resolved = self._workspace_path_key(
                                str(Path(entry).expanduser().resolve(strict=False))
                            )
                        except OSError:
                            entry_resolved = self._workspace_path_key(entry)
                        if (
                            self._workspace_path_key(entry) == target_key
                            or entry_resolved == target_key
                        ):
                            stored = entry
                            break
            if settings.get("last_workspace") != stored:
                settings["last_workspace"] = stored
                from backend.app.settings import save_settings

                save_settings(path, settings)
        except Exception:
            # Never fail opening a workspace because settings could not be updated.
            pass

    def get_tree(self, workspace_id: str) -> TreeSnapshot:
        with self._lock:
            return self._require_tree(workspace_id).snapshot()

    def set_directory_visible(
        self, workspace_id: str, path: str, visible: bool
    ) -> TreeSnapshot:
        with self._lock:
            tree = self._require_tree(workspace_id)
            tree.set_visible(path, visible)
            return tree.snapshot()

    def set_tree_sort(self, workspace_id: str, sort_mode: str) -> TreeSnapshot:
        with self._lock:
            tree = self._require_tree(workspace_id)
            tree.set_sort(sort_mode)
            return tree.snapshot()

    def refresh_tree(self, workspace_id: str, path: str | None = None) -> TreeSnapshot:
        with self._lock:
            tree = self._require_tree(workspace_id)
            tree.refresh(path)
            return tree.snapshot()

    def close_workspace(self, workspace_id: str) -> None:
        with self._lock:
            self._require_tree(workspace_id)
            self._close_workspace(workspace_id)

    def get_session(self, workspace_id: str) -> recovery.WorkspaceSession | None:
        with self._lock:
            root = self._require_tree(workspace_id).root
            return recovery.load_session(self._recovery_directory, root)

    def save_session(self, workspace_id: str, session: object) -> None:
        with self._lock:
            root = self._require_tree(workspace_id).root
            recovery.save_session(self._recovery_directory, root, session)

    def read_note(self, workspace_id: str, path: str) -> NoteSnapshot:
        with self._lock:
            return read_note(self._require_tree(workspace_id).root, path)

    def read_text_file(self, workspace_id: str, path: str) -> TextFileReadResult:
        with self._lock:
            return read_text_file(self._require_tree(workspace_id).root, path)

    def delete_entry(
        self, workspace_id: str, path: str, expected_mode: str
    ) -> DeleteResult:
        """Delete a workspace file or folder using the confirmed deletion mode."""
        with self._lock:
            tree = self._require_tree(workspace_id)

            def recheck_deleted(target: str, is_dir: bool) -> None:
                self._remove_catalog_path(target, is_directory=is_dir)
                self._recheck_index(target, is_directory=is_dir)

            result, self._active_note, self._open_notes = delete_workspace_entry(
                tree,
                path,
                expected_mode,
                active_note=self._active_note,
                open_notes=self._open_notes,
                open_notes_registered=self._open_notes_registered,
                recheck_index=recheck_deleted,
            )
            return result

    def list_plan_notes(self, workspace_id: str) -> list[str]:
        """List Markdown files to inspect while planning a move."""
        with self._lock:
            tree = self._require_tree(workspace_id)
            return list_markdown_notes(
                tree.root, is_excluded=self._link_plan_exclusion(tree)
            )

    def read_plan_notes(
        self,
        workspace_id: str,
        paths: list[str],
        start: int,
        max_bytes: int,
        max_notes: int,
    ) -> NoteBatch:
        """Read the next bounded group of note snapshots for move planning."""
        with self._lock:
            root = self._require_tree(workspace_id).root
            return read_note_batch(root, paths, start, max_bytes, max_notes)

    def create_note(self, workspace_id: str, directory: str, name: str) -> str:
        """Create an empty Markdown note in the active workspace."""
        with self._lock:
            path = self._require_tree(workspace_id).create_entry(
                directory, markdown_name(name), False
            )
            self._update_catalog_path(path)
            self._recheck_index(path)
            return path

    def create_directory(self, workspace_id: str, directory: str, name: str) -> str:
        """Create one folder in the active workspace."""
        with self._lock:
            path = self._require_tree(workspace_id).create_entry(directory, name, True)
            self._update_catalog_path(path, is_directory=True)
            return path

    def create_text_file(self, workspace_id: str, relative_path: str) -> str:
        """Create one missing recognized Markdown/text/code file without overwriting."""
        with self._lock:
            tree = self._require_tree(workspace_id)
            target = workspace_file_path(tree.root, relative_path)
            canonical = target.relative_to(tree.root.resolve(strict=True)).as_posix()
            if target.suffix.lower() not in TEXT_ATTACHMENT_EXTENSIONS:
                raise ValueError(
                    "Automatic creation is only available for Markdown and recognized text or code files"
                )
            parent = Path(canonical).parent.as_posix()
            parent_key = "" if parent in ("", ".") else parent
            created = tree.create_entry(parent_key, target.name, False)
            self._update_catalog_path(created)
            self._recheck_index(created)
            return created

    def plan_link_targets(
        self,
        workspace_id: str,
        note: str,
        source: str,
        destination: str,
        targets: list[str],
    ) -> list[str | None]:
        """Calculate replacement link targets without modifying the workspace."""
        with self._lock:
            root = self._require_tree(workspace_id).root
            return resolve_moved_targets(root, note, source, destination, targets)

    def plan_link_targets_batch(
        self, workspace_id: str, source: str, destination: str, notes: list[NoteTargets]
    ) -> list[list[str | None]]:
        """Calculate target changes for a bounded group of Markdown notes."""
        if not isinstance(notes, list) or len(notes) > 100:
            raise ValueError("Expected at most 100 notes")
        if any(
            not isinstance(note, dict)
            or not isinstance(note.get("path"), str)
            or not isinstance(note.get("targets"), list)
            or not all(isinstance(target, str) for target in note["targets"])
            for note in notes
        ):
            raise ValueError("Invalid note targets")
        with self._lock:
            root = self._require_tree(workspace_id).root
            return [
                resolve_moved_targets(
                    root, note["path"], source, destination, note["targets"]
                )
                for note in notes
            ]

    def validate_link_plan(
        self,
        workspace_id: str,
        snapshots: list[NoteVersion],
        rewrites: list[NoteSnapshot],
    ) -> None:
        """Check a plan against the workspace without moving or writing files."""
        with self._lock:
            tree = self._require_tree(workspace_id)
            versions = validate_note_scan(
                tree.root, snapshots, is_excluded=self._link_plan_exclusion(tree)
            )
            validate_note_rewrites(tree.root, rewrites, versions)

    def commit_move(
        self,
        workspace_id: str,
        source: str,
        destination: str,
        snapshots: list[NoteVersion] | None,
        rewrites: list[NoteSnapshot],
    ) -> MoveResult:
        """Move one entry, then save the planned rewrites at their new paths."""
        with self._lock:
            tree = self._require_tree(workspace_id)

            def apply_moved_state(
                next_active: str | None, next_open: set[str]
            ) -> None:
                self._active_note = next_active
                self._open_notes = next_open

            def recheck_moved(target: str, is_dir: bool) -> None:
                if target == source and target != destination:
                    self._remove_catalog_path(target, is_directory=is_dir)
                else:
                    self._update_catalog_path(target, is_directory=is_dir)
                self._recheck_index(target, is_directory=is_dir)

            return commit_workspace_move(
                tree,
                self._history,
                source,
                destination,
                snapshots,
                rewrites,
                active_note=self._active_note,
                open_notes=self._open_notes,
                open_notes_registered=self._open_notes_registered,
                validate_link_plan=lambda s, r: self.validate_link_plan(
                    workspace_id, s, r
                ),
                on_paths_moved=apply_moved_state,
                recheck_index=recheck_moved,
                note_changed=self._note_changed,
            )

    def resolve_note_link(
        self, workspace_id: str, note: str, href: str
    ) -> dict[str, str | bool]:
        """Resolve a Markdown note link without opening it or discarding edits."""
        with self._lock:
            root = self._require_tree(workspace_id).root
            path, fragment = resolve_note_link(root, note, href)
            target = root / path
            is_file = False
            is_dir = False
            try:
                mode = target.stat().st_mode
                is_file = stat.S_ISREG(mode)
                is_dir = stat.S_ISDIR(mode)
            except (FileNotFoundError, NotADirectoryError):
                pass
            parent_exists = False
            if not is_file and not is_dir:
                try:
                    checked = workspace_file_path(root, path)
                    parent_exists = checked.parent.is_dir()
                except (ValueError, OSError):
                    parent_exists = False
            can_create = (
                not is_file
                and not is_dir
                and parent_exists
                and target.suffix.lower() in TEXT_ATTACHMENT_EXTENSIONS
            )
            return {
                "path": path,
                "fragment": fragment,
                "is_file": is_file,
                "parent_exists": parent_exists,
                "can_create": can_create,
            }

    def open_workspace_file(self, workspace_id: str, path: str) -> bool:
        """Open an allowed file or report that its extension is blocked."""
        with self._lock:
            target = self._workspace_file(workspace_id, path)
            blocked = load_settings(_settings_path())["blocked_extensions"]
            if not isinstance(blocked, list):
                raise ValueError("Invalid blocked extensions")
            blocked_items: list[object] = blocked
            if target.suffix.lower() in (
                ext.lower() for ext in blocked_items if isinstance(ext, str)
            ):
                return False
            if sys.platform == "win32":
                os.startfile(target)
            elif sys.platform == "darwin":
                subprocess.Popen(["open", str(target)])
            else:
                subprocess.Popen(["xdg-open", str(target)])
            return True

    def reveal_workspace_file(self, workspace_id: str, path: str) -> None:
        """Show a workspace file or folder in the file manager without opening it."""
        with self._lock:
            target = self._workspace_file(workspace_id, path, allow_directory=True)
            if sys.platform == "win32":
                subprocess.Popen(["explorer.exe", "/select,", str(target)])
            elif sys.platform == "darwin":
                subprocess.Popen(["open", "-R", str(target)])
            else:
                subprocess.Popen(["xdg-open", str(target.parent)])

    def open_external_link(self, url: str) -> None:
        """Open an ordinary web link in the user's default browser."""
        if not isinstance(url, str) or urlsplit(url).scheme.lower() not in (
            "http",
            "https",
        ):
            raise ValueError("Only HTTP and HTTPS links are supported")
        webbrowser.open(url)

    def set_active_note(self, workspace_id: str, path: str) -> None:
        """Remember the active note for compatibility with older frontends."""
        with self._lock:
            root = self._require_tree(workspace_id).root
            self._active_note = os.path.normcase(os.path.abspath(note_path(root, path)))

    def set_open_files(self, workspace_id: str, paths: list[str]) -> None:
        """Replace the set of open workspace tabs watched for external changes."""
        if not isinstance(paths, list) or any(
            not isinstance(path, str) for path in paths
        ):
            raise ValueError("Expected a list of workspace-relative file paths")
        with self._lock:
            root = self._require_tree(workspace_id).root
            open_files = {
                os.path.normcase(os.path.abspath(workspace_file_path(root, path)))
                for path in paths
            }
            self._open_notes = open_files
            self._open_notes_registered = True
            if self._active_note not in open_files:
                self._active_note = None

    def check_session_paths(self, workspace_id: str, paths: list[str]) -> list[str]:
        """Return workspace-relative session paths that exist as openable regular files without reading full contents."""
        if not isinstance(paths, list) or any(
            not isinstance(path, str) for path in paths
        ):
            raise ValueError("Expected a list of workspace-relative file paths")
        existing: list[str] = []
        with self._lock:
            root = self._require_tree(workspace_id).root
            for rel in paths:
                try:
                    target = workspace_file_path(root, rel)
                    info = target.stat()
                    if not stat.S_ISREG(info.st_mode):
                        continue
                    if not rel.lower().endswith(".md"):
                        if info.st_size > TEXT_FILE_MAX_BYTES:
                            continue
                        with target.open("rb") as handle:
                            head = handle.read(8192)
                        if head.startswith(UTF16_UTF32_BOMS) or b"\x00" in head:
                            continue
                    existing.append(rel)
                except (ValueError, OSError):
                    continue
        return existing

    def set_open_notes(self, workspace_id: str, paths: list[str]) -> None:
        """Compatibility alias for replacing the set of watched open tabs."""
        self.set_open_files(workspace_id, paths)

    @staticmethod
    def _format_history_error(
        error: LocalHistoryStorageError,
    ) -> LocalHistoryStorageError:
        payload = json.dumps(
            error.to_payload(), ensure_ascii=False, separators=(",", ":")
        )
        return LocalHistoryStorageError(
            f"{error.message} [pynepad-history-error:{payload}]",
            category=error.category,
            operation=error.operation,
            error_code=error.error_code,
            path=error.path,
            errno_value=getattr(error, "errno", None),
            winerror_value=getattr(error, "winerror", None),
        )

    def save_note(
        self,
        workspace_id: str,
        path: str,
        content: str,
        version: str,
        has_bom: bool = False,
        diagnostic_source: object = "manual",
        skip_history: bool = False,
    ) -> NoteSnapshot:
        diagnostics = self._save_diagnostics
        source = (
            safe_save_source(diagnostic_source)
            if diagnostics is not None
            else "unknown"
        )
        phase: SavePhase = "workspace"

        def set_phase(next_phase: SavePhase) -> None:
            nonlocal phase
            phase = next_phase

        try:
            with self._lock:
                root = self._require_tree(workspace_id).root
                set_phase("validation")
                snapshot = save_note(
                    root,
                    path,
                    content,
                    version,
                    has_bom,
                    history=self._history,
                    skip_history=skip_history,
                    phase_callback=set_phase if diagnostics is not None else None,
                )
                set_phase("post_save_refresh")
                try:
                    self._recheck_index(path)
                except Exception:
                    pass
        except LocalHistoryStorageError as error:
            if diagnostics is not None:
                diagnostics.record(source, phase, error)
            raise self._format_history_error(error) from error
        except Exception as error:
            if diagnostics is not None:
                diagnostics.record(source, phase, error)
            raise
        if diagnostics is not None:
            diagnostics.record(source, "complete")
        return snapshot

    def save_text_file(
        self,
        workspace_id: str,
        path: str,
        content: str,
        version: str,
        has_bom: bool = False,
        diagnostic_source: object = "manual",
        skip_history: bool = False,
    ) -> TextFileSnapshot:
        diagnostics = self._save_diagnostics
        source = (
            safe_save_source(diagnostic_source)
            if diagnostics is not None
            else "unknown"
        )
        phase: SavePhase = "workspace"

        def set_phase(next_phase: SavePhase) -> None:
            nonlocal phase
            phase = next_phase

        try:
            with self._lock:
                tree = self._require_tree(workspace_id)
                set_phase("validation")
                snapshot = save_text_file(
                    tree.root,
                    path,
                    content,
                    version,
                    has_bom,
                    history=self._history,
                    skip_history=skip_history,
                    phase_callback=set_phase if diagnostics is not None else None,
                )
                if tree.ignore.is_ignore_file(Path(path)):
                    set_phase("post_save_refresh")
                    try:
                        tree.ignore_file_changed((tree.root / path, None))
                        self._recheck_index(path)
                    except Exception:
                        pass
        except LocalHistoryStorageError as error:
            if diagnostics is not None:
                diagnostics.record(source, phase, error)
            raise self._format_history_error(error) from error
        except Exception as error:
            if diagnostics is not None:
                diagnostics.record(source, phase, error)
            raise
        if diagnostics is not None:
            diagnostics.record(source, "complete")
        return snapshot
