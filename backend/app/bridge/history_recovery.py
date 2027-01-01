"""Local history, recovery drafts, and previous-location read-only inspection."""

from pathlib import Path

from backend.app import recovery
from backend.app.bridge._base import (
    LocalHistoryList,
    LocalHistorySnapshot,
    _BridgeBase,
)
from backend.app.local_history import HistoryEntry, HistoryUsage
from backend.modules.notes import (
    UTF8_BOM,
    NoteSnapshot,
    TextFileSnapshot,
    WorkspaceFileCopy,
    create_workspace_file_copy,
    note_path,
    read_note,
    read_text_file,
    restore_note_bytes,
    restore_text_file_bytes,
    workspace_file_path,
)
from backend.services.file_kinds import file_open_kind


class HistoryRecoveryMixin(_BridgeBase):
    """Bridge methods for local history snapshots and crash-recovery drafts."""

    def list_previous_drafts(self, previous_path: str) -> list[recovery.DraftRevision]:
        """Review a previous location without opening or associating a workspace."""
        root = recovery.previous_location(previous_path)
        for candidate in (
            self._recovery_directory,
            self._recovery_directory / "drafts",
        ):
            if candidate.is_symlink() or candidate.is_junction():
                raise OSError("Previous drafts cannot follow a link or junction")
        return recovery.list_drafts(self._recovery_directory, root)

    def list_previous_history(
        self, previous_path: str, path: str
    ) -> list[HistoryEntry]:
        return self._history.list_previous_entries(
            recovery.previous_location(previous_path), recovery.previous_file(path)
        )

    def read_previous_history(
        self, previous_path: str, path: str, snapshot_id: str
    ) -> str:
        """Return verified text only. No restore or write can target a previous root."""
        snapshot = self._history.read_previous_snapshot(
            recovery.previous_location(previous_path),
            recovery.previous_file(path),
            snapshot_id,
        )
        return snapshot["data"].decode("utf-8-sig")

    def list_local_history(self, workspace_id: str, path: str) -> LocalHistoryList:
        """List saved text versions and pin the disk version used for safe restore."""
        with self._lock:
            root = self._require_tree(workspace_id).root
            kind = file_open_kind(Path(path).name)
            if kind == "external":
                raise ValueError(
                    "Local history is only available for editable text files"
                )
            if kind == "markdown":
                current = read_note(root, path)
            else:
                current_result = read_text_file(root, path)
                if not current_result["ok"]:
                    raise ValueError(
                        "Current file cannot be read as editable UTF-8 text"
                    )
                current = current_result
            return {
                "path": path,
                "current_version": current["version"],
                "entries": self._history.list_entries(root, path),
            }

    def get_local_history_usage(self, workspace_id: str) -> HistoryUsage:
        """Count retained snapshots for the active workspace on demand."""
        with self._lock:
            root = self._require_tree(workspace_id).root
        return self._history.workspace_usage(root)

    def get_local_history_snapshot(
        self, workspace_id: str, path: str, snapshot_id: str
    ) -> LocalHistorySnapshot:
        """Read one retained version for preview or comparison."""
        with self._lock:
            root = self._require_tree(workspace_id).root
            kind = file_open_kind(Path(path).name)
            if kind == "external":
                raise ValueError(
                    "Local history is only available for editable text files"
                )
            if kind == "markdown":
                note_path(root, path)
            else:
                workspace_file_path(root, path)
            snapshot = self._history.read_snapshot(root, path, snapshot_id)
            body = (
                snapshot["data"][len(UTF8_BOM) :]
                if snapshot["data"].startswith(UTF8_BOM)
                else snapshot["data"]
            )
            return {
                "id": snapshot["id"],
                "created_ns": snapshot["created_ns"],
                "version": snapshot["version"],
                "reason": snapshot["reason"],
                "content": body.decode("utf-8"),
                "has_bom": snapshot["data"].startswith(UTF8_BOM),
            }

    def restore_local_history_snapshot(
        self,
        workspace_id: str,
        path: str,
        snapshot_id: str,
        expected_version: str,
    ) -> NoteSnapshot | TextFileSnapshot:
        """Restore one snapshot only while the workspace file still matches the preview."""
        with self._lock:
            root = self._require_tree(workspace_id).root
            kind = file_open_kind(Path(path).name)
            if kind == "external":
                raise ValueError(
                    "Local history is only available for editable text files"
                )
            if kind == "markdown":
                note_path(root, path)
            else:
                workspace_file_path(root, path)
            history_snapshot = self._history.read_snapshot(root, path, snapshot_id)
            if kind == "markdown":
                restored = restore_note_bytes(
                    root,
                    path,
                    history_snapshot["data"],
                    expected_version,
                    history=self._history,
                )
            else:
                restored = restore_text_file_bytes(
                    root,
                    path,
                    history_snapshot["data"],
                    expected_version,
                    history=self._history,
                )
            self._recheck_index(path)
            return restored

    def copy_local_history_snapshot(
        self,
        workspace_id: str,
        path: str,
        snapshot_id: str,
        target_path: str,
    ) -> WorkspaceFileCopy:
        """Create an exact-byte workspace copy of a saved history version."""
        with self._lock:
            tree = self._require_tree(workspace_id)
            kind = file_open_kind(Path(path).name)
            if kind == "external":
                raise ValueError(
                    "Local history is only available for editable text files"
                )
            if kind == "markdown":
                note_path(tree.root, path)
            else:
                workspace_file_path(tree.root, path)
            snapshot = self._history.read_snapshot(tree.root, path, snapshot_id)
            result = create_workspace_file_copy(
                tree.root,
                target_path,
                snapshot["data"],
                source_relative=path,
            )
            parent = Path(target_path).parent.as_posix()
            tree.refresh(None if parent in ("", ".") else parent)
            self._update_catalog_path(result["path"])
            self._recheck_index(result["path"])
            return result

    def get_draft(
        self, workspace_id: str, path: str, revision: str | None = None
    ) -> recovery.DraftRevision | None:
        with self._lock:
            root = self._require_tree(workspace_id).root
            return recovery.load_draft(self._recovery_directory, root, path, revision)

    def get_drafts(self, workspace_id: str, path: str) -> list[recovery.DraftRevision]:
        with self._lock:
            root = self._require_tree(workspace_id).root
            return recovery.list_drafts(self._recovery_directory, root, path)

    def list_draft_paths(self, workspace_id: str) -> list[str]:
        with self._lock:
            root = self._require_tree(workspace_id).root
            drafts = recovery.list_drafts(self._recovery_directory, root)
        return sorted({draft["path"] for draft in drafts})

    def save_draft(self, workspace_id: str, path: str, text: str, version: str) -> str:
        with self._lock:
            root = self._require_tree(workspace_id).root
            return recovery.save_draft(
                self._recovery_directory, root, path, text, version
            )

    def discard_draft(self, workspace_id: str, path: str, revision: str) -> None:
        with self._lock:
            root = self._require_tree(workspace_id).root
            recovery.discard_draft(self._recovery_directory, root, path, revision)
