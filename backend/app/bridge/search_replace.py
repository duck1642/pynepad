"""Workspace search, replace, backlink index, and metadata query methods."""

import os
import threading
from typing import Literal

from backend.app.bridge._base import _BridgeBase
from backend.services.content_replace import (
    ReplaceApplyResponse,
    ReplacePreviewResponse,
    ReplaceTarget,
    apply_replace,
    preview_replace,
)
from backend.services.content_search import (
    SearchResponse,
    SearchSnapshot,
    search_content,
)
from backend.services.index_schema import (
    IndexStatus,
    LinkResult,
    MetadataFacetsResult,
    MetadataQueryResult,
)
from backend.services.workspace_ops import search_workspace_names


class SearchReplaceMixin(_BridgeBase):
    """Bridge methods for name/content search, replace, and index queries."""

    def search_workspace(self, workspace_id: str, query: str) -> dict[str, object]:
        """Search names without blocking other bridge calls; stop older searches."""
        if not isinstance(query, str) or not query.strip():
            raise ValueError("A search term is required")
        with self._lock:
            tree = self._require_tree(workspace_id)
            index = self._index
            self._search_generation += 1
            generation = self._search_generation
            ignore_revision = tree.ignore.revision

        def is_current() -> bool:
            return (
                generation == self._search_generation
                and tree is self._tree
                and tree.ignore.revision == ignore_revision
            )

        return search_workspace_names(
            tree,
            query,
            is_current=is_current,
            catalog_search=index.search_catalog if index is not None else None,
        )

    def search_workspace_content(
        self,
        workspace_id: str,
        query: str,
        case_mode: Literal["ignore_case", "match_case"] = "ignore_case",
        path_filter: str | None = None,
        extensions: list[str] | None = None,
        limit: int = 500,
        snapshots: list[SearchSnapshot] | None = None,
        regex: bool = False,
    ) -> SearchResponse:
        """Search disk text and optional in-memory editor snapshots."""
        with self._lock:
            tree = self._require_tree(workspace_id)
            self._content_search_generation += 1
            generation = self._content_search_generation
        cancelled = threading.Event()

        def activate_search() -> None:
            with self._lock:
                if (
                    tree is not self._tree
                    or generation <= self._active_content_search_generation
                ):
                    cancelled.set()
                else:
                    self._content_search_cancel.set()
                    self._content_search_cancel = cancelled
                    self._active_content_search_generation = generation

        return search_content(
            tree.root,
            query,
            case_mode=case_mode,
            path_filter=path_filter,
            extensions=extensions,
            limit=limit,
            cancelled=cancelled,
            snapshots=() if snapshots is None else snapshots,
            ignore=tree.ignore,
            on_validated=activate_search,
            regex=regex,
        )

    def cancel_workspace_content_search(self, workspace_id: str) -> None:
        with self._lock:
            self._require_tree(workspace_id)
            self._content_search_cancel.set()
            self._active_content_search_generation = self._content_search_generation

    def preview_workspace_replace(
        self,
        workspace_id: str,
        query: str,
        replacement: str,
        case_mode: Literal["ignore_case", "match_case"] = "ignore_case",
        path_filter: str | None = None,
        extensions: list[str] | None = None,
        regex: bool = False,
        dirty_paths: list[str] | None = None,
    ) -> ReplacePreviewResponse:
        """Preview workspace-wide find-and-replace without modifying files."""
        with self._lock:
            tree = self._require_tree(workspace_id)
        return preview_replace(
            tree.root,
            query,
            replacement,
            case_mode=case_mode,
            path_filter=path_filter,
            extensions=extensions,
            regex=regex,
            dirty_paths=() if dirty_paths is None else dirty_paths,
            ignore=tree.ignore,
        )

    def apply_workspace_replace(
        self,
        workspace_id: str,
        query: str,
        replacement: str,
        targets: list[ReplaceTarget],
        case_mode: Literal["ignore_case", "match_case"] = "ignore_case",
        regex: bool = False,
    ) -> ReplaceApplyResponse:
        """Apply find-and-replace only to files matching their preview version."""
        with self._lock:
            tree = self._require_tree(workspace_id)
            result = apply_replace(
                tree.root,
                query,
                replacement,
                targets,
                case_mode=case_mode,
                regex=regex,
                ignore=tree.ignore,
                history=self._history,
            )
            for path in result["updated"]:
                self._recheck_index(path)
                target_path = tree.root / path
                normalized = os.path.normcase(os.path.abspath(target_path))
                if normalized in self._open_notes or normalized == self._active_note:
                    self._note_changed(target_path)
            return result

    def get_index_status(self, workspace_id: str) -> IndexStatus:
        with self._lock:
            return self._require_index(workspace_id).status()

    def rebuild_backlink_index(self, workspace_id: str) -> None:
        with self._lock:
            self._require_index(workspace_id).reconcile(rebuild=True)

    def get_backlinks(self, workspace_id: str, path: str) -> list[LinkResult]:
        with self._lock:
            index = self._require_index(workspace_id)
        return index.backlinks(path)

    def get_outgoing_links(self, workspace_id: str, path: str) -> list[LinkResult]:
        with self._lock:
            index = self._require_index(workspace_id)
        return index.outgoing(path)

    def get_unresolved_links(
        self, workspace_id: str, path: str | None = None
    ) -> list[LinkResult]:
        with self._lock:
            index = self._require_index(workspace_id)
        return index.unresolved(path)

    def query_note_metadata(
        self, workspace_id: str, query: str
    ) -> MetadataQueryResult:
        with self._lock:
            index = self._require_index(workspace_id)
        return index.query_metadata(query)

    def list_metadata_facets(self, workspace_id: str) -> MetadataFacetsResult:
        with self._lock:
            index = self._require_index(workspace_id)
        return index.metadata_facets()
