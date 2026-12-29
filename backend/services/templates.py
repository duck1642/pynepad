"""Workspace Markdown template discovery and safe reading."""

import hashlib
import os
import stat
from pathlib import Path

from backend.modules.notes import UTF8_BOM, NoteSnapshot


def validate_template_folder(root: Path, folder: str | None) -> str | None:
    """Validate an optional workspace-relative template folder and normalize it."""
    if folder is None:
        return None
    if not isinstance(folder, str) or not folder.strip():
        raise ValueError("Template folder must be a workspace-relative path or null")
    resolved_root = root.resolve(strict=True)
    candidate = resolved_root / folder.strip()
    resolved = candidate.resolve(strict=True)
    if not resolved.is_relative_to(resolved_root) or not resolved.is_dir():
        raise ValueError(
            "Template folder must be an existing folder inside the workspace"
        )
    return resolved.relative_to(resolved_root).as_posix() or "."


def list_workspace_templates(root: Path, configured_folder: object) -> list[str]:
    """List Markdown files under the configured workspace template folder."""
    if configured_folder is None:
        return []
    if not isinstance(configured_folder, str):
        raise ValueError("Workspace template folder setting is invalid")
    resolved_root = root.resolve(strict=True)
    folder = (resolved_root / configured_folder).resolve(strict=True)
    if not folder.is_relative_to(resolved_root) or not folder.is_dir():
        raise ValueError("Template folder must stay inside the workspace")

    templates: list[str] = []
    for directory, subdirectories, filenames in os.walk(
        folder, topdown=True, followlinks=False
    ):
        current = Path(directory)
        subdirectories[:] = [
            name
            for name in subdirectories
            if not (current / name).is_symlink() and not (current / name).is_junction()
        ]
        for filename in filenames:
            candidate = current / filename
            if (
                candidate.suffix.lower() != ".md"
                or candidate.is_symlink()
                or candidate.is_junction()
            ):
                continue
            try:
                resolved = candidate.resolve(strict=True)
            except OSError:
                continue
            if resolved.is_file() and resolved.is_relative_to(folder):
                templates.append(resolved.relative_to(resolved_root).as_posix())
    return sorted(templates, key=str.casefold)


def read_workspace_template(
    root: Path, configured_folder: object, path: str
) -> NoteSnapshot:
    """Read one Markdown template while enforcing its configured-folder boundary."""
    if not isinstance(configured_folder, str):
        raise ValueError("No template folder is configured")
    if not isinstance(path, str) or not path:
        raise ValueError("Template path must be a workspace-relative Markdown file")
    relative = Path(path)
    if (
        relative.anchor
        or not relative.parts
        or ".." in relative.parts
        or ":" in path
        or relative.suffix.lower() != ".md"
    ):
        raise ValueError("Template path must be a workspace-relative Markdown file")

    resolved_root = root.resolve(strict=True)
    configured_parts = Path(configured_folder).parts
    folder_cursor = resolved_root
    for part in configured_parts:
        folder_cursor = folder_cursor / part
        if folder_cursor.is_symlink() or folder_cursor.is_junction():
            raise ValueError("Template folder cannot pass through a symlink or junction")
    folder = (resolved_root / configured_folder).resolve(strict=True)
    candidate = resolved_root / relative
    resolved = candidate.resolve(strict=True)
    if (
        not folder.is_dir()
        or not folder.is_relative_to(resolved_root)
        or not resolved.is_file()
        or not resolved.is_relative_to(folder)
    ):
        raise ValueError("Template must stay inside the configured template folder")

    current = resolved_root
    for part in relative.parts:
        current = current / part
        if current.is_symlink() or current.is_junction():
            raise ValueError("Template path cannot pass through a symlink or junction")

    flags = os.O_RDONLY | getattr(os, "O_BINARY", 0) | getattr(os, "O_NOFOLLOW", 0)
    descriptor = os.open(candidate, flags)
    try:
        with os.fdopen(descriptor, "rb", closefd=False) as source:
            opened = os.fstat(source.fileno())
            if not stat.S_ISREG(opened.st_mode):
                raise ValueError("Template must be a regular file")
            data = source.read()
            after_read = os.fstat(source.fileno())
            current_path = candidate.lstat()
            after_resolve = candidate.resolve(strict=True)
            if (
                (opened.st_dev, opened.st_ino)
                != (after_read.st_dev, after_read.st_ino)
                or (opened.st_dev, opened.st_ino)
                != (current_path.st_dev, current_path.st_ino)
                or not after_resolve.is_relative_to(folder)
            ):
                raise ValueError("Template changed while it was being read")
            current = resolved_root
            for part in relative.parts:
                current = current / part
                if current.is_symlink() or current.is_junction():
                    raise ValueError(
                        "Template path cannot pass through a symlink or junction"
                    )
    finally:
        os.close(descriptor)

    has_bom = data.startswith(UTF8_BOM)
    content = data[len(UTF8_BOM) :] if has_bom else data
    return {
        "path": relative.as_posix(),
        "content": content.decode("utf-8"),
        "version": hashlib.sha256(data).hexdigest(),
        "has_bom": has_bom,
    }
