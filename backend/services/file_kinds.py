"""Classify workspace files by how the editor opens them."""

from pathlib import Path
from typing import Literal

EXTERNAL_EXTENSIONS: frozenset[str] = frozenset(
    {
        ".png",
        ".jpg",
        ".jpeg",
        ".gif",
        ".webp",
        ".svg",
        ".jxl",
        ".bmp",
        ".ico",
        ".tif",
        ".tiff",
        ".avif",
        ".heic",
        ".heif",
        ".psd",
        ".mp3",
        ".wav",
        ".ogg",
        ".flac",
        ".m4a",
        ".aac",
        ".opus",
        ".aiff",
        ".wma",
        ".mp4",
        ".mkv",
        ".avi",
        ".mov",
        ".webm",
        ".wmv",
        ".m4v",
        ".mpeg",
        ".mpg",
        ".pdf",
        ".doc",
        ".docx",
        ".xls",
        ".xlsx",
        ".ppt",
        ".pptx",
        ".odt",
        ".ods",
        ".odp",
        ".epub",
        ".djvu",
        ".djv",
        ".mobi",
        ".azw",
        ".azw3",
        ".zip",
        ".rar",
        ".7z",
        ".tar",
        ".gz",
        ".bz2",
        ".xz",
        ".zst",
        ".iso",
        ".dmg",
        ".exe",
        ".dll",
        ".msi",
        ".so",
        ".dylib",
        ".bin",
        ".class",
        ".jar",
        ".pyc",
        ".pyo",
        ".wasm",
        ".o",
        ".obj",
        ".lib",
        ".a",
        ".ttf",
        ".otf",
        ".woff",
        ".woff2",
        ".db",
        ".sqlite",
        ".sqlite3",
        ".lnk",
    }
)


type FileOpenKind = Literal["markdown", "external", "text"]


def file_open_kind(name: str) -> FileOpenKind:
    """Classify a workspace file the same way move validation classifies it."""
    lower = name.lower()
    if lower.endswith(".md"):
        return "markdown"
    dot = lower.rfind(".")
    if dot > 0 and lower[dot:] in EXTERNAL_EXTENSIONS:
        return "external"
    return "text"


def is_editor_text_file(name: str) -> bool:
    """Return whether the editor opens a file in Markdown or text mode."""
    return file_open_kind(Path(name).name) != "external"
