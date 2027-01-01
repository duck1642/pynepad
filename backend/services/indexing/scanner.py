"""Workspace scanning, path validation, and safe file existence checks."""

import logging
import os
import stat
from collections.abc import Callable
from pathlib import Path, PurePosixPath

from backend.services.indexing.catalog import _CatalogBuilder, _WorkspaceCatalog
from backend.services.workspace_ignore import (
    WorkspaceIgnore,
    _is_real_directory,
    _is_regular_non_junction,
)

LOGGER = logging.getLogger("backend.services.indexing")


def path_key(relative: str) -> str:
    """Return the normalized case-folded POSIX key for a workspace-relative path."""
    return os.path.normcase(relative).replace("\\", "/")


def is_markdown(path: str) -> bool:
    """Return whether path has a Markdown extension."""
    return path.lower().endswith(".md")


def validated_relative_path(
    relative: str,
    *,
    allow_root: bool = False,
    require_markdown: bool = True,
) -> str:
    """Validate and return a canonical workspace-relative POSIX path."""
    if not isinstance(relative, str) or not relative or "\\" in relative:
        raise ValueError("Expected a workspace-relative POSIX path")
    if relative == "." and allow_root:
        return relative
    path = PurePosixPath(relative)
    if (
        path.is_absolute()
        or not path.parts
        or any(part in ("", ".", "..") for part in path.parts)
        or path.as_posix() != relative
        or ":" in relative
    ):
        raise ValueError("Expected a canonical workspace-relative path")
    if require_markdown and not is_markdown(relative):
        raise ValueError("Expected a Markdown note path")
    return relative


def absolute_path(root: Path, relative: str) -> Path:
    """Resolve a validated relative path inside root without crossing links."""
    if relative == ".":
        return root
    current = root
    for part in relative.split("/"):
        current /= part
        if current.is_symlink() or current.is_junction():
            raise ValueError("Cannot index through a link or junction")
        if not current.resolve().is_relative_to(root):
            raise ValueError("Indexed paths must stay inside the workspace")
    return current


def validated_parent_dir(
    root: Path, parent_rel: str, validated_dirs: dict[str, Path]
) -> Path:
    """Validate and cache each ancestor directory segment under root."""
    cached = validated_dirs.get(parent_rel)
    if cached is not None:
        return cached
    current = root
    prefix = ""
    for part in parent_rel.split("/"):
        prefix = f"{prefix}/{part}" if prefix else part
        next_cached = validated_dirs.get(prefix)
        if next_cached is not None:
            current = next_cached
            continue
        current = current / part
        if current.is_symlink() or current.is_junction():
            raise ValueError("Cannot index through a link or junction")
        if not current.resolve().is_relative_to(root):
            raise ValueError("Indexed paths must stay inside the workspace")
        validated_dirs[prefix] = current
    return current


def note_exists(root: Path, relative: str) -> bool:
    """Return whether a safe relative note path exists as a regular file."""
    try:
        return absolute_path(root, relative).is_file()
    except (OSError, RuntimeError, ValueError):
        return False


def existing_note_sources(
    root: Path,
    relatives: set[str],
    *,
    resolve_path: Callable[[str], Path] | None = None,
    check_exists: Callable[[str], bool] | None = None,
) -> set[str]:
    """Check indexed source files with one safe parent validation per folder."""
    resolve = resolve_path if resolve_path is not None else lambda rel: absolute_path(root, rel)
    exists = check_exists if check_exists is not None else lambda rel: note_exists(root, rel)
    by_parent: dict[str, dict[str, set[str]]] = {}
    for relative in relatives:
        parent, _, name = relative.rpartition("/")
        if not name:
            continue
        safe_parent = parent or "."
        names = by_parent.setdefault(safe_parent, {})
        names.setdefault(os.path.normcase(name), set()).add(relative)

    existing: set[str] = set()
    reparse_flag = getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400)

    def add_directly(names: dict[str, set[str]]) -> None:
        for relatives_for_name in names.values():
            for relative in relatives_for_name:
                if exists(relative):
                    existing.add(relative)

    for parent, expected_names in by_parent.items():
        if len(expected_names) < 8:
            add_directly(expected_names)
            continue

        parent_existing: set[str] = set()
        remaining_names = set(expected_names)
        try:
            directory = resolve(parent)
            scan_limit = max(128, min(2_048, len(remaining_names) * 8))
            scanned = 0
            with os.scandir(directory) as entries:
                for entry in entries:
                    scanned += 1
                    entry_relatives = expected_names.get(os.path.normcase(entry.name))
                    if entry_relatives:
                        try:
                            info = entry.stat(follow_symlinks=False)
                        except OSError:
                            pass
                        else:
                            remaining_names.discard(os.path.normcase(entry.name))
                            attributes = getattr(info, "st_file_attributes", 0)
                            if stat.S_ISREG(info.st_mode) and not attributes & reparse_flag:
                                parent_existing.update(entry_relatives)
                    if not remaining_names or scanned >= scan_limit:
                        break
            if (
                directory.is_symlink()
                or directory.is_junction()
                or not directory.resolve(strict=True).is_relative_to(root)
            ):
                add_directly(expected_names)
                continue
            existing.update(parent_existing)
            for name in remaining_names:
                for relative in expected_names[name]:
                    if exists(relative):
                        existing.add(relative)
        except (OSError, RuntimeError, ValueError):
            add_directly(expected_names)
    return existing


def collect_notes(
    root: Path,
    start: Path,
    *,
    ignore: WorkspaceIgnore | None,
    catalog: _WorkspaceCatalog,
    is_hidden: Callable[[str, bool], bool],
    is_closed: Callable[[], bool],
    collected_dirs: set[str] | None = None,
    update_catalog: bool = False,
) -> list[tuple[str, Path]]:
    """Collect visible Markdown notes under start in deterministic order."""
    if start.is_file():
        relative = start.relative_to(root).as_posix()
        if (
            is_markdown(relative)
            and not start.is_symlink()
            and not start.is_junction()
            and not is_hidden(relative, False)
        ):
            return [(relative, start)]
        return []
    if not start.is_dir():
        return []

    catalog_builder: _CatalogBuilder | None = None
    catalog_epoch = 0

    def on_scan_error(error: OSError) -> None:
        if not isinstance(error, (FileNotFoundError, NotADirectoryError)):
            if error.filename is not None and Path(error.filename) == root:
                raise error
            LOGGER.warning("Skipping unreadable index directory: %s", error)
            if catalog_builder is not None:
                catalog_builder.record_error(error)

    paths: list[tuple[str, Path]] = []
    if ignore is not None:
        scan_revision: int | None = None
        if update_catalog and start == root:
            scan_revision = ignore.revision
            catalog_epoch = catalog.begin_build()
            catalog_builder = _CatalogBuilder(scan_revision)
        try:
            for dir_rel, _dir_path, visible_dirs, visible_files in ignore.walk_visible(
                start,
                on_error=on_scan_error,
                cancelled=is_closed,
                expected_revision=scan_revision,
            ):
                if catalog_builder is not None:
                    catalog_builder.add_directory(dir_rel, visible_dirs, visible_files)
                if collected_dirs is not None and dir_rel:
                    collected_dirs.add(path_key(dir_rel))
                dir_prefix = f"{dir_rel}/" if dir_rel else ""
                for entry in visible_files:
                    name = entry.name
                    if not is_markdown(name):
                        continue
                    try:
                        info = entry.stat(follow_symlinks=False)
                    except OSError as error:
                        on_scan_error(error)
                        continue
                    if _is_regular_non_junction(info):
                        paths.append((f"{dir_prefix}{name}", Path(entry.path)))
        except Exception:
            if catalog_builder is not None:
                catalog.abort_build(catalog_epoch)
            raise
        if catalog_builder is not None:
            if is_closed() or ignore.revision != scan_revision:
                catalog.abort_build(catalog_epoch)
            else:
                catalog.finish_build(catalog_epoch, catalog_builder.build())
        paths.sort(key=lambda item: (path_key(item[0]), item[0]))
        return paths

    # Fallback path when no WorkspaceIgnore instance was supplied.
    try:
        start_inside = (
            not start.is_symlink()
            and not start.is_junction()
            and start.resolve().is_relative_to(root)
        )
    except OSError as error:
        on_scan_error(error)
        return []
    if not start_inside:
        return []

    start_rel = "" if start == root else start.relative_to(root).as_posix()
    pending: list[tuple[str, str]] = [(str(start), start_rel)]
    while pending:
        folder, dir_rel = pending.pop()
        if collected_dirs is not None and dir_rel:
            collected_dirs.add(path_key(dir_rel))
        try:
            with os.scandir(folder) as entries:
                raw_entries = list(entries)
        except OSError as error:
            on_scan_error(error)
            continue
        dir_prefix = f"{dir_rel}/" if dir_rel else ""
        subfolders: list[tuple[str, str]] = []
        for entry in raw_entries:
            name = entry.name
            try:
                is_dir = entry.is_dir(follow_symlinks=False)
            except OSError as error:
                on_scan_error(error)
                continue
            relative = f"{dir_prefix}{name}"
            if is_dir:
                if name.casefold() in (".git", ".pynepad"):
                    continue
                try:
                    info = entry.stat(follow_symlinks=False)
                except OSError as error:
                    on_scan_error(error)
                    continue
                if not _is_real_directory(info):
                    continue
                if is_hidden(relative, True):
                    continue
                if collected_dirs is not None:
                    collected_dirs.add(path_key(relative))
                subfolders.append((entry.path, relative))
                continue
            if not is_markdown(name):
                continue
            if is_hidden(relative, False):
                continue
            try:
                info = entry.stat(follow_symlinks=False)
            except OSError as error:
                on_scan_error(error)
                continue
            if _is_regular_non_junction(info):
                paths.append((relative, Path(entry.path)))
        pending.extend(reversed(subfolders))
    paths.sort(key=lambda item: (path_key(item[0]), item[0]))
    return paths
