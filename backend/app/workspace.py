"""Manage workspace folders and their settings."""

import json
import logging
import os
import re
import tempfile
from pathlib import Path
from typing import cast

LOGGER = logging.getLogger(__name__)
DEFAULT_ATTACHMENT_FOLDER = ".attachments"
TEMPLATE_DATE_FORMAT_HELP = (
    "Use only YYYY, YY, MM, M, DD, D, HH, H, mm, m, ss, s, plus punctuation "
    "or spaces. Month names, ordinal tokens, and bracketed Moment literals "
    "are not supported."
)


def validate_template_date_format(value: object) -> None:
    """Accept only the built-in numeric date/time token subset."""
    if (
        not isinstance(value, str)
        or not value
        or not value.strip()
        or len(value) > 100
        or any(char in value for char in ("\n", "\r", "\x00"))
    ):
        raise ValueError(
            "Template date/time formats must be 1 to 100 characters on one line"
        )

    allowed_run_lengths = {
        "Y": (2, 4),
        "M": (1, 2),
        "D": (1, 2),
        "H": (1, 2),
        "m": (1, 2),
        "s": (1, 2),
    }
    index = 0
    while index < len(value):
        character = value[index]
        if character in "[]":
            raise ValueError(
                f"Unsupported template date/time format. {TEMPLATE_DATE_FORMAT_HELP}"
            )
        if not character.isalpha():
            index += 1
            continue

        end = index + 1
        while end < len(value) and value[end] == character:
            end += 1
        if end - index not in allowed_run_lengths.get(character, ()):
            word_start = index
            while word_start > 0 and value[word_start - 1].isalpha():
                word_start -= 1
            word_end = end
            while word_end < len(value) and value[word_end].isalpha():
                word_end += 1
            token = value[word_start:word_end]
            raise ValueError(
                f"Unsupported template date/time format near {token!r}. "
                f"{TEMPLATE_DATE_FORMAT_HELP}"
            )
        index = end


def validate_workspace_homepage(homepage: object) -> str:
    """Validate an optional workspace-relative homepage path string."""
    if not isinstance(homepage, str):
        raise ValueError("homepage must be a workspace-relative path string")
    value = homepage.strip()
    if not value:
        return ""
    if any(char in value for char in ("\n", "\r", "\x00")):
        raise ValueError("homepage must be a single-line path string")
    path = Path(value)
    if path.anchor or ".." in path.parts:
        raise ValueError("homepage must be workspace-relative")
    return path.as_posix()


def default_workspace_settings() -> dict[str, object]:
    """Return a new set of default workspace settings."""
    return {
        "appearance": default_workspace_appearance(),
        "attachment_folder": DEFAULT_ATTACHMENT_FOLDER,
        "new_notes_folder": ".",
        "templates_folder": None,
        "template_date_format": "YYYY-MM-DD",
        "template_time_format": "HH:mm",
        "default_note_mode": "live",
        "deletion_mode": "recycle_bin",
        "trash_bin_folder": None,
        "automatic_link_update": True,
        "link_update_scope": "skip_hidden",
        # Retired exclusion settings. Workspace hiding will use .pynepadignore.
        # "separate_excluded_from_index": True,
        # "excluded_files": None,
        # "excluded_folders": None,
        # "not_indexed_files": None,
        # "not_indexed_folders": None,
        "homepage": "",
        "last_opened": None,
        "startup_view": "empty",
    }


def default_workspace_appearance() -> dict[str, object]:
    """Return a new set of default workspace appearance settings."""
    return {
        "theme": "warm-charcoal",
        "page_width": "96ch",
        "fonts": {
            "ui": ["system-ui"],
            "body": ["serif"],
            "monospace": ["monospace"],
        },
        "font_sizes": {"ui": 13, "body": 16, "monospace": 14},
        "font_weights": {"ui": 400, "body": 400, "monospace": 400},
        "markdown": {
            "heading_font": None,
            "heading_weight": None,
            "heading_italic": False,
            "blockquote_weight": None,
            "blockquote_italic": False,
            "strike_completed": True,
            "link_underline": True,
            "table_striped": False,
            "frontmatter_font": "mono",
        },
        "theme_overrides": {},
        "custom_themes": {},
        "file_icons": {"set": "minimal", "extensions": {}},
    }


def _object_with_string_keys(value: object) -> dict[str, object] | None:
    """Return a string-keyed dictionary, or None for non-object input."""
    if not isinstance(value, dict):
        return None
    result: dict[str, object] = {}
    # Validate keys while treating all dictionary values as ordinary objects.
    for key, item in cast(dict[object, object], value).items():
        if not isinstance(key, str):
            return None
        result[key] = item
    return result


def _object_list(value: object) -> list[object] | None:
    """Return a list of objects, or None for non-list input."""
    if not isinstance(value, list):
        return None
    # Every Python list item is an object and its type is checked by the caller.
    return cast(list[object], value)


def workspace_settings_path(workspace_root: Path) -> Path:
    """Return the settings path for an existing workspace directory."""
    root = workspace_root.resolve(strict=True)
    if not root.exists():
        raise FileNotFoundError(f"Workspace does not exist: {root}")
    if not root.is_dir():
        raise NotADirectoryError(f"Workspace is not a directory: {root}")
    settings_file = root / ".pynepad" / "settings.json"
    if not settings_file.resolve().is_relative_to(root):
        raise ValueError("Workspace settings must stay inside the workspace")
    return settings_file


def validate_workspace_settings(settings: dict[str, object]) -> None:
    """Check settings before accepting them from or writing them to a file."""
    expected_keys = default_workspace_settings().keys()
    if settings.keys() != expected_keys:
        missing = sorted(expected_keys - settings.keys())
        unknown = sorted(settings.keys() - expected_keys)
        details: list[str] = []
        if missing:
            details.append(f"missing: {', '.join(missing)}")
        if unknown:
            details.append(f"unknown: {', '.join(unknown)}")
        raise ValueError(
            f"Workspace settings contain missing or unknown fields ({'; '.join(details)})"
        )

    appearance = _object_with_string_keys(settings["appearance"])
    if appearance is None:
        raise ValueError("appearance must be an object")
    validate_workspace_appearance(appearance)

    for key in ("deletion_mode", "startup_view"):
        if not isinstance(settings[key], str):
            raise ValueError(f"{key} must be a string")

    for key in (
        "attachment_folder",
        "new_notes_folder",
        "trash_bin_folder",
    ):
        value = settings[key]
        if value is None and key == "trash_bin_folder":
            continue
        if not isinstance(value, str) or not value:
            raise ValueError(f"{key} must be a path string")
        path = Path(value)
        if key in ("attachment_folder", "new_notes_folder") and (
            path.anchor or ".." in path.parts
        ):
            raise ValueError(f"{key} must be workspace-relative")

    homepage = settings["homepage"]
    if not isinstance(homepage, str):
        raise ValueError("homepage must be a workspace-relative path string")
    if homepage:
        validate_workspace_homepage(homepage)

    templates_folder = settings["templates_folder"]
    if templates_folder is not None:
        if not isinstance(templates_folder, str) or not templates_folder:
            raise ValueError("templates_folder must be a workspace-relative path or null")
        templates_path = Path(templates_folder)
        if templates_path.anchor or ".." in templates_path.parts:
            raise ValueError("templates_folder must be workspace-relative")
    for key in ("template_date_format", "template_time_format"):
        value = settings[key]
        if (
            not isinstance(value, str)
            or not value
            or len(value) > 100
            or any(char in value for char in ("\n", "\r", "\x00"))
        ):
            raise ValueError(f"{key} must be a non-empty format string of at most 100 characters")

    if settings["deletion_mode"] not in ("recycle_bin", "permanent", "custom_folder"):
        raise ValueError("Unknown deletion mode")
    if (
        settings["deletion_mode"] == "custom_folder"
        and settings["trash_bin_folder"] is None
    ):
        raise ValueError("A custom trash folder is required")
    if settings["startup_view"] not in ("empty", "homepage", "last_opened"):
        raise ValueError("Unknown startup view")
    if settings["default_note_mode"] not in ("live", "source", "read"):
        raise ValueError("default_note_mode must be live, source, or read")

    if not isinstance(settings["automatic_link_update"], bool):
        raise ValueError("automatic_link_update must be a boolean")
    if settings["link_update_scope"] not in ("skip_hidden", "include_hidden"):
        raise ValueError("Unknown link update scope")

    last_opened = settings["last_opened"]
    if last_opened is not None:
        path_items = _object_list(last_opened)
        if path_items is None or any(
            not isinstance(path, str) or not path for path in path_items
        ):
            raise ValueError("last_opened must be a list of paths or null")


def validate_workspace_appearance(appearance: dict[str, object]) -> None:
    """Check appearance settings loaded from a workspace file."""
    if appearance.keys() != default_workspace_appearance().keys():
        raise ValueError("appearance contains missing or unknown fields")

    theme = appearance["theme"]
    if not isinstance(theme, str) or not theme:
        raise ValueError("appearance.theme must be a non-empty string")

    page_width = appearance["page_width"]
    if not isinstance(page_width, str):
        raise ValueError("appearance.page_width must be a CSS width")
    width_match = re.fullmatch(r"(\d+(?:\.\d+)?)(ch|rem|px|vw|%)", page_width)
    if width_match is None or float(width_match.group(1)) <= 0:
        raise ValueError("appearance.page_width must be a positive CSS width")

    fonts = _object_with_string_keys(appearance["fonts"])
    if fonts is None or fonts.keys() != {"ui", "body", "monospace"}:
        raise ValueError("appearance.fonts must contain ui, body, and monospace")
    for name, raw_stack in fonts.items():
        stack = _object_list(raw_stack)
        if stack is None or any(not isinstance(font, str) for font in stack):
            raise ValueError(f"appearance.fonts.{name} must be a list of strings")

    font_sizes = _object_with_string_keys(appearance["font_sizes"])
    if font_sizes is None or font_sizes.keys() != {"ui", "body", "monospace"}:
        raise ValueError("appearance.font_sizes must contain ui, body, and monospace")
    for name, size in font_sizes.items():
        if isinstance(size, bool) or not isinstance(size, int) or size <= 0:
            raise ValueError(f"appearance.font_sizes.{name} must be a positive integer")

    font_weights = _object_with_string_keys(appearance["font_weights"])
    if font_weights is None or font_weights.keys() != {"ui", "body", "monospace"}:
        raise ValueError("appearance.font_weights must contain ui, body, and monospace")
    for name, weight in font_weights.items():
        if isinstance(weight, bool) or not isinstance(weight, int) or not (100 <= weight <= 900):
            raise ValueError(f"appearance.font_weights.{name} must be an integer between 100 and 900")

    markdown = _object_with_string_keys(appearance["markdown"])
    if markdown is None or markdown.keys() != {
        "heading_font",
        "heading_weight",
        "heading_italic",
        "blockquote_weight",
        "blockquote_italic",
        "strike_completed",
        "link_underline",
        "table_striped",
        "frontmatter_font",
    }:
        raise ValueError(
            "Invalid appearance.markdown fields"
        )
    heading_font = markdown["heading_font"]
    if heading_font is not None:
        heading_stack = _object_list(heading_font)
        if (
            heading_stack is None
            or not heading_stack
            or any(not isinstance(font, str) or not font.strip() for font in heading_stack)
        ):
            raise ValueError(
                "appearance.markdown.heading_font must be null or a non-empty list of strings"
            )
    for weight_key in ("heading_weight", "blockquote_weight"):
        weight_value = markdown[weight_key]
        if weight_value is not None and (
            isinstance(weight_value, bool)
            or not isinstance(weight_value, int)
            or not (300 <= weight_value <= 800)
        ):
            raise ValueError(
                f"appearance.markdown.{weight_key} must be null or an integer between 300 and 800"
            )
    for bool_key in (
        "strike_completed", "link_underline", "heading_italic", "blockquote_italic", "table_striped"
    ):
        if not isinstance(markdown[bool_key], bool):
            raise ValueError(f"appearance.markdown.{bool_key} must be a boolean")
    if markdown["frontmatter_font"] not in ("ui", "body", "mono"):
        raise ValueError(
            "appearance.markdown.frontmatter_font must be one of 'ui', 'body', or 'mono'"
        )

    overrides = _object_with_string_keys(appearance["theme_overrides"])
    if overrides is None:
        raise ValueError("appearance.theme_overrides must be an object")
    for name, raw_colors in overrides.items():
        colors = _object_with_string_keys(raw_colors)
        if colors is None:
            raise ValueError("appearance.theme_overrides must map themes to colors")
        if any(
            not isinstance(token, str)
            or not isinstance(color, str)
            or re.fullmatch(r"#[0-9a-fA-F]{6}", color) is None
            for token, color in colors.items()
        ):
            raise ValueError(
                "appearance theme overrides must contain hex color strings (#rrggbb)"
            )

    custom_themes = _object_with_string_keys(appearance["custom_themes"])
    if custom_themes is None:
        raise ValueError("appearance.custom_themes must be an object")
    if any(
        _object_with_string_keys(theme_data) is None
        for theme_data in custom_themes.values()
    ):
        raise ValueError("appearance.custom_themes must map theme names to objects")

    file_icons = _object_with_string_keys(appearance["file_icons"])
    if (
        file_icons is None
        or file_icons.keys() != {"set", "extensions"}
        or not isinstance(file_icons["set"], str)
        or not file_icons["set"]
    ):
        raise ValueError(
            "appearance.file_icons must contain an icon set and extensions"
        )
    extensions = _object_with_string_keys(file_icons["extensions"])
    if extensions is None:
        raise ValueError(
            "appearance.file_icons must contain an icon set and extensions"
        )
    if any(
        not isinstance(extension, str) or not isinstance(icon, str)
        for extension, icon in extensions.items()
    ):
        raise ValueError("appearance file icon overrides must map extensions to icons")


def update_workspace_appearance(workspace_root: Path, patch: object) -> None:
    """Merge a partial appearance update and save the workspace settings."""
    defaults = default_workspace_appearance()
    appearance_patch = _object_with_string_keys(patch)
    if appearance_patch is None or not appearance_patch:
        raise ValueError("appearance must be a non-empty object")
    if any(name not in defaults for name in appearance_patch):
        raise ValueError("appearance contains unknown fields")

    settings = load_workspace_settings(workspace_root)
    appearance = _object_with_string_keys(settings["appearance"])
    if appearance is None:
        raise ValueError("Invalid workspace appearance")
    appearance.update(appearance_patch)
    settings["appearance"] = appearance
    save_workspace_settings(workspace_root, settings)


def create_workspace_settings(workspace_root: Path) -> None:
    """Create default settings without replacing an existing file."""
    settings_file = workspace_settings_path(workspace_root)
    settings_file.parent.mkdir(parents=True, exist_ok=True)
    # Exclusive creation avoids replacing settings created by another call.
    try:
        with settings_file.open("x", encoding="utf-8") as file:
            json.dump(default_workspace_settings(), file, ensure_ascii=False, indent=4)
            file.write("\n")
    except FileExistsError:
        return


def load_workspace_settings(workspace_root: Path) -> dict[str, object]:
    """Load workspace settings, or return defaults if the file is absent."""
    settings_file = workspace_settings_path(workspace_root)
    try:
        content = settings_file.read_text(encoding="utf-8-sig")
    except FileNotFoundError:
        return default_workspace_settings()
    except UnicodeDecodeError as error:
        LOGGER.warning("Failed to decode workspace settings file %s: %s", settings_file, error)
        raise ValueError(
            f"Could not read workspace settings file '{settings_file}': invalid UTF-8 ({error}). "
            "The file was left unchanged."
        ) from error

    try:
        raw_settings: object = json.loads(content)
    except json.JSONDecodeError as error:
        LOGGER.warning("Failed to parse workspace settings file %s: %s", settings_file, error)
        raise ValueError(
            f"Could not parse workspace settings file '{settings_file}': {error}. "
            "The file was left unchanged."
        ) from error

    settings = _object_with_string_keys(raw_settings)
    if settings is None:
        LOGGER.warning("Workspace settings file %s is not a JSON object", settings_file)
        raise ValueError(
            f"Workspace settings file '{settings_file}' must be a JSON object. "
            "The file was left unchanged."
        )
    # Accept earlier settings files without carrying forward unused exclusions.
    for key in (
        "separate_excluded_from_index",
        "excluded_files",
        "excluded_folders",
        "not_indexed_files",
        "not_indexed_folders",
    ):
        settings.pop(key, None)

    defaults = default_workspace_settings()
    recovered: list[str] = []
    for key, value in defaults.items():
        if key not in settings:
            settings[key] = value
            recovered.append(key)
    if settings.get("homepage") is None:
        settings["homepage"] = ""

    appearance = _object_with_string_keys(settings.get("appearance"))
    if appearance is not None:
        # Silently ignore retired surface_mode from older settings files.
        appearance.pop("surface_mode", None)
        default_appearance = default_workspace_appearance()
        for key, value in default_appearance.items():
            if key not in appearance:
                appearance[key] = value
                recovered.append(f"appearance.{key}")
        for section in ("fonts", "font_sizes", "font_weights", "file_icons"):
            existing = appearance.get(section)
            default = default_appearance[section]
            if isinstance(existing, dict) and isinstance(default, dict):
                for key, value in default.items():
                    if key not in existing:
                        existing[key] = value
                        recovered.append(f"appearance.{section}.{key}")
        default_markdown = cast(dict[str, object], default_appearance["markdown"])
        existing_markdown = _object_with_string_keys(appearance.get("markdown"))
        if existing_markdown is not None:
            existing_markdown.pop("heading_underlines", None)
            for key, value in default_markdown.items():
                if key not in existing_markdown:
                    existing_markdown[key] = value
                    recovered.append(f"appearance.markdown.{key}")
            appearance["markdown"] = existing_markdown
        settings["appearance"] = appearance

    if recovered:
        LOGGER.warning(
            "Backfilled missing workspace settings fields from defaults for %s: %s",
            settings_file,
            ", ".join(recovered),
        )
    try:
        validate_workspace_settings(settings)
    except ValueError as error:
        raise ValueError(f"Invalid workspace settings file '{settings_file}': {error}. The file was left unchanged.") from error
    return settings


def save_workspace_settings(workspace_root: Path, settings: dict[str, object]) -> None:
    """Validate and save workspace settings as JSON."""
    settings_file = workspace_settings_path(workspace_root)
    validate_workspace_settings(settings)
    # Preserve retired settings for review or use by older versions.
    persisted = dict(settings)
    if settings_file.exists():
        load_workspace_settings(workspace_root)
        old = json.loads(settings_file.read_text(encoding="utf-8-sig"))
        for key in ("separate_excluded_from_index", "excluded_files", "excluded_folders", "not_indexed_files", "not_indexed_folders"):
            if key in old:
                persisted[key] = old[key]
        old_appearance = old.get("appearance")
        old_markdown = old_appearance.get("markdown") if isinstance(old_appearance, dict) else None
        if isinstance(old_markdown, dict) and "heading_underlines" in old_markdown:
            appearance = dict(cast(dict[str, object], persisted["appearance"]))
            markdown = dict(cast(dict[str, object], appearance["markdown"]))
            markdown["heading_underlines"] = old_markdown["heading_underlines"]
            appearance["markdown"] = markdown
            persisted["appearance"] = appearance
    content = json.dumps(persisted, ensure_ascii=False, indent=4)
    settings_file.parent.mkdir(parents=True, exist_ok=True)
    temporary: str | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w", encoding="utf-8", dir=settings_file.parent, delete=False
        ) as file:
            temporary = file.name
            file.write(content + "\n")
            file.flush()
            os.fsync(file.fileno())
        os.replace(temporary, settings_file)
        temporary = None
    finally:
        if temporary is not None:
            os.unlink(temporary)
