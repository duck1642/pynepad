"""Translate PyWebView API calls into backend operations."""

import os
import subprocess
import sys

from backend.app.bridge._base import (
    ImageAttachmentResult,
    LocalHistoryList,
    LocalHistorySnapshot,
    NoteTargets,
    SharedState,
    Window,
    _BridgeBase,
)
from backend.app.bridge.files_notes import FilesNotesMixin
from backend.app.bridge.history_recovery import HistoryRecoveryMixin
from backend.app.bridge.media_graph import MediaGraphMixin
from backend.app.bridge.search_replace import SearchReplaceMixin
from backend.app.bridge.window_zoom import WindowZoomMixin
from backend.app.bridge.workspace_settings import WorkspaceSettingsMixin
from backend.app.settings import SETTINGS_PATH
from backend.app.webview_zoom import set_window_background
from backend.services.indexing import WorkspaceIndex


class Bridge(
    WindowZoomMixin,
    WorkspaceSettingsMixin,
    FilesNotesMixin,
    SearchReplaceMixin,
    HistoryRecoveryMixin,
    MediaGraphMixin,
    _BridgeBase,
):
    """Expose backend operations to the frontend through PyWebView."""


__all__ = [
    "Bridge",
    "ImageAttachmentResult",
    "LocalHistoryList",
    "LocalHistorySnapshot",
    "NoteTargets",
    "SETTINGS_PATH",
    "SharedState",
    "Window",
    "WorkspaceIndex",
    "os",
    "set_window_background",
    "subprocess",
    "sys",
]
