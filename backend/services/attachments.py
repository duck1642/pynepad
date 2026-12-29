"""Create workspace-local raster image attachments without replacing files."""

import base64
import binascii
import ntpath
import os
import re
import stat
from pathlib import Path
from typing import TypedDict

from backend.services.media import AUDIO_TYPES, VIDEO_TYPES


MAX_IMAGE_ATTACHMENT_BYTES = 20 * 1024 * 1024
MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024
MAX_TEXT_ATTACHMENT_BYTES = 2 * 1024 * 1024

IMAGE_FORMATS: dict[str, tuple[str, tuple[bytes, ...]]] = {
    "image/png": ("png", (b"\x89PNG\r\n\x1a\n",)),
    "image/jpeg": ("jpg", (b"\xff\xd8\xff",)),
    "image/gif": ("gif", (b"GIF87a", b"GIF89a")),
    "image/webp": ("webp", (b"RIFF",)),
    "image/bmp": ("bmp", (b"BM",)),
}

IMAGE_MIME_BY_EXTENSION = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".bmp": "image/bmp",
}

TEXT_ATTACHMENT_EXTENSIONS = frozenset({
    ".md", ".markdown", ".txt", ".text", ".log", ".csv", ".tsv",
    ".ini", ".conf", ".cfg", ".properties", ".py", ".pyw", ".c",
    ".h", ".cc", ".cpp", ".cxx", ".hh", ".hpp", ".hxx", ".js",
    ".mjs", ".cjs", ".jsx", ".ts", ".tsx", ".json", ".jsonc",
    ".html", ".htm", ".css", ".scss", ".sass", ".less", ".xml",
    ".yaml", ".yml", ".toml", ".rs", ".go", ".java", ".kt", ".kts",
    ".cs", ".sh", ".bash", ".zsh", ".sql", ".rb", ".php", ".swift",
    ".dart", ".lua", ".r", ".pl", ".ex", ".exs", ".erl", ".hrl",
    ".hs", ".lhs", ".clj", ".cljs", ".cljc", ".edn", ".scala",
    ".sc", ".groovy", ".gradle", ".bat", ".cmd", ".ps1", ".psm1",
    ".dockerfile", ".makefile", ".cmake", ".diff", ".patch",
})


class SavedAttachment(TypedDict):
    path: str
    name: str


def _workspace_folder(root: Path, configured: str, *, create: bool = True) -> Path:
    """Resolve an attachment folder without following links, optionally creating it."""
    if not isinstance(configured, str) or not configured:
        raise ValueError("Attachment folder must be a workspace-relative path")
    if "\x00" in configured or ntpath.splitdrive(configured)[0]:
        raise ValueError("Attachment folder must stay inside the workspace")

    portable = configured.replace("\\", "/")
    if portable == ".":
        parts: list[str] = []
    else:
        parts = portable.split("/")
        if (
            portable.startswith("/")
            or any(part in ("", ".", "..") for part in parts)
            or any(
                any(char in part for char in '<>:"|?*')
                or any(ord(char) < 32 for char in part)
                or part.endswith((" ", "."))
                or ntpath.isreserved(part)
                for part in parts
            )
        ):
            raise ValueError("Attachment folder must stay inside the workspace")

    resolved_root = root.resolve(strict=True)
    if not resolved_root.is_dir():
        raise NotADirectoryError("Workspace must be a directory")

    folder = resolved_root
    for index, part in enumerate(parts):
        folder = folder / part
        if folder.is_symlink() or getattr(folder, "is_junction", lambda: False)():
            raise ValueError("Attachment folder cannot pass through a link")
        if create:
            try:
                folder.mkdir()
            except FileExistsError:
                pass
        elif not folder.exists():
            for remainder in parts[index + 1:]:
                folder = folder / remainder
            resolved_folder = folder.resolve(strict=False)
            if not resolved_folder.is_relative_to(resolved_root):
                raise ValueError("Attachment folder must stay inside the workspace")
            return resolved_folder
        info = folder.stat(follow_symlinks=False)
        if not stat.S_ISDIR(info.st_mode):
            raise NotADirectoryError("Attachment folder path is not a directory")
        resolved_folder = folder.resolve(strict=True)
        if not resolved_folder.is_relative_to(resolved_root):
            raise ValueError("Attachment folder must stay inside the workspace")
        folder = resolved_folder
    return folder


def validate_attachment_folder(root: Path, configured: str) -> str:
    """Normalize an attachment folder without creating it or following links."""
    folder = _workspace_folder(root, configured, create=False)
    relative = folder.relative_to(root.resolve(strict=True)).as_posix()
    return relative or "."


def _safe_stem(filename: str) -> str:
    """Keep a short portable leaf name and discard any submitted path."""
    if not isinstance(filename, str):
        raise ValueError("Attachment filename must be text")
    leaf = filename.replace("\\", "/").rsplit("/", 1)[-1]
    stem = leaf.rsplit(".", 1)[0] if "." in leaf else leaf
    stem = re.sub(r'[<>:"/\\|?*\x00-\x1f\x7f]', "-", stem)
    stem = re.sub(r"\s+", " ", stem).strip(" .")[:80].rstrip(" .")
    if not stem:
        stem = "pasted-image"
    if ntpath.isreserved(stem):
        stem = f"_{stem}"
    return stem


def _attachment_leaf(filename: str, extension: str) -> tuple[str, str]:
    if not isinstance(filename, str):
        raise ValueError("Attachment filename must be text")
    leaf = filename.replace("\\", "/").rsplit("/", 1)[-1]
    suffix = Path(leaf).suffix.lower()
    if not suffix or suffix != extension:
        raise ValueError("Attachment filename extension is not supported")
    return _safe_stem(leaf), suffix


def _decode_attachment_data(
    encoded_data: str,
    *,
    max_bytes: int | None = None,
    error_message: str | None = None,
) -> bytes:
    if not isinstance(encoded_data, str):
        raise ValueError("Attachment data must be base64 text")
    effective_limit = MAX_ATTACHMENT_BYTES
    effective_error = "Attachments must be 20 MiB or smaller"
    if max_bytes is not None and max_bytes < effective_limit:
        effective_limit = max_bytes
        effective_error = error_message or effective_error
    max_encoded_length = 4 * ((effective_limit + 2) // 3)
    if len(encoded_data) > max_encoded_length:
        raise ValueError(effective_error)
    try:
        data = base64.b64decode(encoded_data, validate=True)
    except (binascii.Error, ValueError) as error:
        raise ValueError("Attachment data is not valid base64") from error
    if not data:
        raise ValueError("Attachment data is empty")
    if len(data) > effective_limit:
        raise ValueError(effective_error)
    return data


def _mime_is_compatible(mime_type: str, expected_mime: str, kind: str, extension: str) -> bool:
    normalized = mime_type.split(";", 1)[0].strip().lower()
    if not normalized or normalized == "application/octet-stream":
        return True
    if kind in ("image", "pdf"):
        return normalized == expected_mime
    if kind == "audio":
        aliases = {
            ".mp3": {"audio/mp3"},
            ".m4a": {"audio/x-m4a"},
            ".wav": {"audio/x-wav"},
            ".ogg": {"application/ogg"},
            ".oga": {"application/ogg"},
            ".opus": {"audio/opus"},
        }
        return normalized == expected_mime or normalized in aliases.get(extension, set())
    if kind == "video":
        return normalized == expected_mime
    return normalized.startswith("text/") or normalized in {
        "application/json", "application/javascript", "application/xml",
        "application/x-yaml", "application/yaml", "application/toml",
    }


def _save_attachment_bytes(
    root: Path,
    configured_folder: str,
    filename: str,
    extension: str,
    data: bytes,
) -> SavedAttachment:
    folder = _workspace_folder(root, configured_folder)
    stem, extension = _attachment_leaf(filename, extension)
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_BINARY", 0)
    resolved_root = root.resolve(strict=True)
    if not folder.resolve(strict=True).is_relative_to(resolved_root):
        raise ValueError("Attachment folder must stay inside the workspace")

    for index in range(1, 10_000):
        suffix = "" if index == 1 else f"-{index}"
        candidate = folder / f"{stem}{suffix}{extension}"
        try:
            descriptor = os.open(candidate, flags, 0o600)
        except FileExistsError:
            continue
        created_info = os.fstat(descriptor)
        try:
            output = os.fdopen(descriptor, "wb")
            descriptor = -1
            with output:
                output.write(data)
                output.flush()
        except OSError:
            if descriptor >= 0:
                os.close(descriptor)
            try:
                if os.path.samestat(created_info, candidate.lstat()):
                    candidate.unlink()
            except OSError:
                pass
            raise
        return {"path": candidate.relative_to(resolved_root).as_posix(), "name": candidate.name}

    raise FileExistsError("Could not choose a unique attachment filename")


def _decode_image(mime_type: str, encoded_data: str) -> tuple[str, bytes]:
    """Decode bounded base64 image bytes and check their declared format."""
    image_format = IMAGE_FORMATS.get(mime_type)
    if image_format is None:
        raise ValueError("This image format is not supported")
    if not isinstance(encoded_data, str):
        raise ValueError("Image data must be base64 text")
    max_encoded_length = 4 * ((MAX_IMAGE_ATTACHMENT_BYTES + 2) // 3)
    if len(encoded_data) > max_encoded_length:
        raise ValueError("Image is larger than the 20 MiB attachment limit")
    try:
        data = base64.b64decode(encoded_data, validate=True)
    except (binascii.Error, ValueError) as error:
        raise ValueError("Image data is not valid base64") from error
    if not data:
        raise ValueError("Image data is empty")
    if len(data) > MAX_IMAGE_ATTACHMENT_BYTES:
        raise ValueError("Image is larger than the 20 MiB attachment limit")
    extension, signatures = image_format
    if not any(data.startswith(signature) for signature in signatures):
        raise ValueError("Image data does not match its declared format")
    if mime_type == "image/webp" and (len(data) < 12 or data[8:12] != b"WEBP"):
        raise ValueError("Image data does not match its declared format")
    return extension, data


def save_image_attachment(
    root: Path,
    configured_folder: str,
    filename: str,
    mime_type: str,
    encoded_data: str,
) -> SavedAttachment:
    """Save one raster image with exclusive creation and a collision-safe name."""
    extension, data = _decode_image(mime_type, encoded_data)
    canonical_name = f"{_safe_stem(filename)}.{extension}"
    return _save_attachment_bytes(root, configured_folder, canonical_name, f".{extension}", data)


def save_workspace_attachment(
    root: Path,
    configured_folder: str,
    filename: str,
    mime_type: str,
    encoded_data: str,
) -> SavedAttachment:
    """Save an allowlisted image, media, PDF, Markdown, or text/code attachment."""
    if not isinstance(mime_type, str):
        raise ValueError("Attachment MIME type must be text")
    if not isinstance(filename, str):
        raise ValueError("Attachment filename must be text")
    leaf = filename.replace("\\", "/").rsplit("/", 1)[-1]
    extension = Path(leaf).suffix.lower()
    image_mime = IMAGE_MIME_BY_EXTENSION.get(extension)
    if not extension:
        normalized_mime = mime_type.split(";", 1)[0].strip().lower()
        image_extension_by_mime = {mime: ext for ext, mime in IMAGE_MIME_BY_EXTENSION.items()}
        extension = image_extension_by_mime.get(normalized_mime, "")
        image_mime = normalized_mime if extension else None
    audio_mime = AUDIO_TYPES.get(extension)
    video_mime = VIDEO_TYPES.get(extension)
    if image_mime:
        if not _mime_is_compatible(mime_type, image_mime, "image", extension):
            raise ValueError("Attachment MIME type does not match its filename")
        # Keep the raster signature checks from the existing image path.
        image_extension, data = _decode_image(image_mime, encoded_data)
        canonical_name = f"{_safe_stem(filename)}.{image_extension}"
        return _save_attachment_bytes(root, configured_folder, canonical_name, f".{image_extension}", data)

    if extension == ".pdf":
        kind, expected_mime = "pdf", "application/pdf"
    elif audio_mime:
        kind, expected_mime = "audio", audio_mime
    elif video_mime:
        kind, expected_mime = "video", video_mime
    elif extension in TEXT_ATTACHMENT_EXTENSIONS:
        kind, expected_mime = "text", "text/plain"
    else:
        raise ValueError("This attachment file type is not supported")

    if not _mime_is_compatible(mime_type, expected_mime, kind, extension):
        raise ValueError("Attachment MIME type does not match its filename")
    if kind == "text":
        data = _decode_attachment_data(
            encoded_data,
            max_bytes=MAX_TEXT_ATTACHMENT_BYTES,
            error_message="Text attachments must be 2 MiB or smaller",
        )
    else:
        data = _decode_attachment_data(encoded_data)
    if kind == "pdf" and not data.startswith(b"%PDF-"):
        raise ValueError("PDF data does not match its filename")
    if kind == "text":
        text_data = data[3:] if data.startswith(b"\xef\xbb\xbf") else data
        if b"\0" in text_data:
            raise ValueError("Text attachments cannot contain NUL bytes")
        try:
            text_data.decode("utf-8")
        except UnicodeDecodeError as error:
            raise ValueError("Text attachments must use UTF-8 encoding") from error
    return _save_attachment_bytes(root, configured_folder, filename, extension, data)
