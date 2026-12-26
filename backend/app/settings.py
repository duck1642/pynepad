"""Manage application settings and the persistent list of workspace paths."""

import json
import os
import re
import tempfile
import unicodedata
from pathlib import Path

SETTINGS_PATH: Path = Path.home() / "acornwiki" / "settings.json"
ZOOM_MIN = 80
ZOOM_MAX = 200
ZOOM_STEP = 10
ZOOM_DEFAULT = 100
TAB_SIZE_MIN = 2
TAB_SIZE_MAX = 8
TAB_SIZE_DEFAULT = 4
DEFAULT_HIGHLIGHT_COLORS: list[dict[str, str]] = [
    {"id": "default", "hex": "#e2c968"},
    {"id": "red", "hex": "#e78981"},
    {"id": "orange", "hex": "#e5aa75"},
    {"id": "yellow", "hex": "#dfc761"},
    {"id": "green", "hex": "#a3cd8a"},
    {"id": "blue", "hex": "#89bce5"},
    {"id": "purple", "hex": "#c49cdb"},
]
_HIGHLIGHT_ID_RE = re.compile(r"^[a-z0-9_-]{1,32}$")
_HIGHLIGHT_HEX_RE = re.compile(r"^#[0-9a-f]{6}$")


def validate_highlight_colors(colors: object) -> list[dict[str, str]]:
    """Validate custom highlight colors and reject duplicate names or hex values."""
    if not isinstance(colors, list) or not colors:
        raise ValueError("highlight_colors must be a non-empty list")
    normalized: list[dict[str, str]] = []
    seen_ids: set[str] = set()
    seen_hex: set[str] = set()
    for item in colors:
        if not isinstance(item, dict) or set(item) != {"id", "hex"}:
            raise ValueError("Each highlight color must contain id and hex")
        raw_id = item["id"]
        raw_hex = item["hex"]
        if not isinstance(raw_id, str) or not isinstance(raw_hex, str):
            raise ValueError("Highlight color id and hex must be strings")
        color_id = raw_id.strip().lower()
        color_hex = raw_hex.strip().lower()
        if not _HIGHLIGHT_ID_RE.match(color_id):
            raise ValueError(f"Invalid highlight color name: {raw_id}")
        if not _HIGHLIGHT_HEX_RE.match(color_hex):
            raise ValueError(f"Invalid highlight color hex: {raw_hex}")
        if color_id in seen_ids:
            raise ValueError(f"Duplicate highlight color name: {color_id}")
        if color_hex in seen_hex:
            raise ValueError(f"Duplicate highlight color value: {color_hex}")
        seen_ids.add(color_id)
        seen_hex.add(color_hex)
        normalized.append({"id": color_id, "hex": color_hex})
    if "default" not in seen_ids:
        raise ValueError("highlight_colors must include the default color")
    return normalized
DEFAULT_BLOCKED_EXTENSIONS = (
    ".exe", ".com", ".bat", ".cmd", ".ps1", ".vbs", ".vbe", ".js", ".jse",
    ".wsf", ".wsh", ".msc", ".msi", ".msp", ".scr", ".hta", ".cpl",
    ".jar", ".lnk", ".url", ".app", ".sh", ".command", ".desktop", ".pyw",
)
SHORTCUT_ACTION_IDS: tuple[str, ...] = (
    "search",
    "command_palette",
    "content_search",
    "content_replace",
    "save",
    "toggle_read_mode",
    "toggle_source_live",
    "toggle_files_panel",
    "toggle_outline_panel",
    "open_settings",
    "new_note",
    "insert_template",
    "insert_current_date",
    "insert_current_time",
    "close_tab",
    "navigate_back",
    "navigate_forward",
)
PALETTE_PREFIX_MODES: tuple[str, ...] = (
    "command",
    "content",
    "metadata",
    "heading",
    "line",
)
DEFAULT_PALETTE_PREFIXES: dict[str, str] = {
    "command": ">",
    "content": "?",
    "metadata": "@",
    "heading": "#",
    "line": ":",
}


def validate_palette_prefixes(prefixes: object) -> None:
    """Validate command palette prefix overrides."""
    if not isinstance(prefixes, dict):
        raise ValueError("palette_prefixes must be an object mapping mode ids to single symbols")
    effective = dict(DEFAULT_PALETTE_PREFIXES)
    for mode, value in prefixes.items():
        if not isinstance(mode, str) or mode not in PALETTE_PREFIX_MODES:
            raise ValueError(f"Unknown palette prefix mode: {mode}")
        if not isinstance(value, str) or len(value) != 1:
            raise ValueError(f"Prefix for {mode} must be a single punctuation or symbol character")
        if (
            value == "\\"
            or value == "\u2800"
            or ord(value) > 0xFFFF
            or value.isspace()
            or value.isalnum()
            or unicodedata.category(value)[0] not in ("P", "S")
        ):
            raise ValueError(f"Prefix for {mode} must be a visible BMP punctuation or symbol character (not '\\')")
        effective[mode] = value
    seen: dict[str, str] = {}
    for mode, char in effective.items():
        if char in seen:
            raise ValueError(f"Prefix '{char}' cannot be assigned to both {seen[char]} and {mode}")
        seen[char] = mode


def default_settings() -> dict[str, object]:
    """Return a new set of default application settings."""
    return {
        "language": "en",
        "workspaces": [],
        "editor": default_editor_settings(),
        "debug": False,
        "blocked_extensions": list(DEFAULT_BLOCKED_EXTENSIONS),
        "shortcuts": {},
        "palette_prefixes": {},
        "zoom": ZOOM_DEFAULT,
        "tab_size": TAB_SIZE_DEFAULT,
        "selection_toolbar": {"mode": "off", "delay": 500},
        "highlight_colors": [dict(item) for item in DEFAULT_HIGHLIGHT_COLORS],
    }


def default_editor_settings() -> dict[str, bool]:
    """Return the default saving and external-change preferences."""
    return {"autosave": False, "auto_reload": True, "reload_notice": True}


def validate_settings(settings: dict[str, object]) -> None:
    """Check application settings before reading or writing them."""
    if settings.keys() != default_settings().keys():
        raise ValueError("Settings must contain language and workspaces")

    if not isinstance(settings["language"], str):
        raise ValueError("language must be a string")

    workspaces = settings["workspaces"]
    if not isinstance(workspaces, list):
        raise ValueError("workspaces must be a list of strings")
    for workspace in workspaces:
        if not isinstance(workspace, str):
            raise ValueError("workspaces must be a list of strings")

    editor = settings["editor"]
    if not isinstance(editor, dict) or editor.keys() != default_editor_settings().keys():
        raise ValueError("editor must contain the known editor preferences")
    if any(not isinstance(value, bool) for value in editor.values()):
        raise ValueError("editor preferences must be booleans")

    if not isinstance(settings["debug"], bool):
        raise ValueError("debug must be a boolean")

    extensions = settings["blocked_extensions"]
    if not isinstance(extensions, list):
        raise ValueError("blocked_extensions must contain extensions such as .exe")
    extension_items: list[object] = extensions
    if any(
        not isinstance(ext, str) or not ext.startswith(".") or not ext[1:].isalnum()
        for ext in extension_items
    ):
        raise ValueError("blocked_extensions must contain extensions such as .exe")

    shortcuts = settings["shortcuts"]
    if not isinstance(shortcuts, dict):
        raise ValueError("shortcuts must be an object mapping action ids to bindings")
    for action_id, binding in shortcuts.items():
        if not isinstance(action_id, str) or action_id not in SHORTCUT_ACTION_IDS:
            raise ValueError(f"Unknown shortcut action: {action_id}")
        if (
            not isinstance(binding, str)
            or len(binding) > 64
            or any(char in binding for char in ("\n", "\r", "\x00"))
        ):
            raise ValueError(f"Invalid shortcut binding for {action_id}")

    validate_palette_prefixes(settings["palette_prefixes"])

    zoom = settings["zoom"]
    if type(zoom) is not int or not ZOOM_MIN <= zoom <= ZOOM_MAX:
        raise ValueError(f"zoom must be an integer between {ZOOM_MIN} and {ZOOM_MAX}")

    tab_size = settings["tab_size"]
    if type(tab_size) is not int or not TAB_SIZE_MIN <= tab_size <= TAB_SIZE_MAX:
        raise ValueError(f"tab_size must be an integer between {TAB_SIZE_MIN} and {TAB_SIZE_MAX}")

    toolbar = settings["selection_toolbar"]
    if not isinstance(toolbar, dict) or set(toolbar) != {"mode", "delay"}:
        raise ValueError("selection_toolbar must contain mode and delay")
    if toolbar["mode"] not in ("off", "auto", "context") or type(toolbar["delay"]) is not int or toolbar["delay"] not in (0, 250, 500, 900):
        raise ValueError("Invalid selection toolbar mode or delay")

    validate_highlight_colors(settings["highlight_colors"])


def create_settings(path: Path) -> None:
    """Create default settings if the file does not already exist."""
    path.parent.mkdir(parents=True, exist_ok=True)
    # Exclusive creation preserves an existing settings file, even if it appears between creating the parent directory and opening the file.
    try:
        with path.open("x", encoding="utf-8") as file:
            json.dump(default_settings(), file, indent=4)
            file.write("\n")
    except FileExistsError:
        return


def save_settings(path: Path, settings: dict[str, object]) -> None:
    """Save application settings as JSON."""
    validate_settings(settings)
    content = json.dumps(settings, ensure_ascii=False, indent=4)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary: str | None = None
    try:
        # Keep the old settings file intact if serialization or writing fails.
        with tempfile.NamedTemporaryFile(
            mode="w", encoding="utf-8", dir=path.parent, delete=False
        ) as file:
            temporary = file.name
            file.write(content + "\n")
            file.flush()
            os.fsync(file.fileno())
        os.replace(temporary, path)
        temporary = None
    finally:
        if temporary is not None:
            os.unlink(temporary)


def load_settings(path: Path) -> dict[str, object]:
    """Load application settings, or return defaults if the file is absent."""
    try:
        content = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return default_settings()

    data: object = json.loads(content)
    if not isinstance(data, dict):
        raise ValueError("Settings must be a JSON object")
    # Existing settings predate the editor field; keep all other fields intact.
    if "editor" not in data:
        data["editor"] = default_editor_settings()
    if "blocked_extensions" not in data:
        data["blocked_extensions"] = list(DEFAULT_BLOCKED_EXTENSIONS)
    if "debug" not in data:
        data["debug"] = False
    if "shortcuts" not in data:
        data["shortcuts"] = {}
    if "palette_prefixes" not in data:
        data["palette_prefixes"] = {}
    if "zoom" not in data:
        data["zoom"] = ZOOM_DEFAULT
    if "tab_size" not in data:
        data["tab_size"] = TAB_SIZE_DEFAULT
    if "selection_toolbar" not in data:
        data["selection_toolbar"] = {"mode": "off", "delay": 500}
    if "highlight_colors" not in data:
        data["highlight_colors"] = [dict(item) for item in DEFAULT_HIGHLIGHT_COLORS]
    validate_settings(data)
    data["highlight_colors"] = validate_highlight_colors(data["highlight_colors"])
    return data
