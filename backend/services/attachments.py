"""Create workspace-local raster image attachments without replacing files."""

import base64
import binascii
import ntpath
import os
import re
import stat
from pathlib import Path
from typing import TypedDict


MAX_IMAGE_ATTACHMENT_BYTES = 20 * 1024 * 1024

IMAGE_FORMATS: dict[str, tuple[str, tuple[bytes, ...]]] = {
    "image/png": ("png", (b"\x89PNG\r\n\x1a\n",)),
    "image/jpeg": ("jpg", (b"\xff\xd8\xff",)),
    "image/gif": ("gif", (b"GIF87a", b"GIF89a")),
    "image/webp": ("webp", (b"RIFF",)),
    "image/bmp": ("bmp", (b"BM",)),
}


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
        info = folder.stat()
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
        raise ValueError("Image filename must be text")
    leaf = filename.replace("\\", "/").rsplit("/", 1)[-1]
    stem = leaf.rsplit(".", 1)[0] if "." in leaf else leaf
    stem = re.sub(r'[<>:"/\\|?*\x00-\x1f\x7f]', "-", stem)
    stem = re.sub(r"\s+", " ", stem).strip(" .")[:80].rstrip(" .")
    if not stem:
        stem = "pasted-image"
    if stem.upper() in {
        "CON", "PRN", "AUX", "NUL", *(f"COM{n}" for n in range(1, 10)),
        *(f"LPT{n}" for n in range(1, 10)),
    }:
        stem = f"_{stem}"
    return stem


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
    folder = _workspace_folder(root, configured_folder)
    stem = _safe_stem(filename)
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_BINARY", 0)

    for index in range(1, 10_000):
        suffix = "" if index == 1 else f"-{index}"
        candidate = folder / f"{stem}{suffix}.{extension}"
        # The checks above reject links/junctions. Recheck the resolved parent right
        # before creation so a stale path cannot silently redirect an ordinary save.
        resolved_root = root.resolve(strict=True)
        if not candidate.parent.resolve(strict=True).is_relative_to(resolved_root):
            raise ValueError("Attachment folder must stay inside the workspace")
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
