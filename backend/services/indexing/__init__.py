"""Index saved Markdown links for one workspace."""

import logging
import os

from backend.services.indexing.catalog import (
    _MAX_CATALOG_BUILD_EVENTS,
    _MAX_CATALOG_OVERLAY,
    _MAX_CATALOG_SUBTREE_WALK,
    _MAX_UINT32,
    _CatalogBuilder,
    _CatalogSnapshot,
    _has_removed_ancestor,
    _norm_catalog_key,
    _WorkspaceCatalog,
)
from backend.services.indexing.extraction import (
    LINK_EXTRACTOR_VERSION,
    _LEADING_WS_RE,
    _YAML_PROPERTY_PREFIX_RE,
    _load_link_extractor,
)
from backend.services.indexing.service import (
    PROGRESS_INTERVAL,
    WorkspaceIndex,
    _Task,
)
from backend.services.workspace_ignore import open_shared_binary

LOGGER = logging.getLogger(__name__)

__all__ = [
    "LINK_EXTRACTOR_VERSION",
    "LOGGER",
    "PROGRESS_INTERVAL",
    "WorkspaceIndex",
    "_CatalogBuilder",
    "_CatalogSnapshot",
    "_LEADING_WS_RE",
    "_MAX_CATALOG_BUILD_EVENTS",
    "_MAX_CATALOG_OVERLAY",
    "_MAX_CATALOG_SUBTREE_WALK",
    "_MAX_UINT32",
    "_Task",
    "_WorkspaceCatalog",
    "_YAML_PROPERTY_PREFIX_RE",
    "_has_removed_ancestor",
    "_load_link_extractor",
    "_norm_catalog_key",
    "open_shared_binary",
    "os",
]
