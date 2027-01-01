"""Manage application settings and the persistent list of workspace paths."""

import json
import logging
import os
import re
import tempfile
import unicodedata
from pathlib import Path

LOGGER = logging.getLogger(__name__)
SETTINGS_PATH: Path = Path.home() / "pynepad" / "settings.json"
ZOOM_MIN = 80
ZOOM_MAX = 200
ZOOM_STEP = 10
ZOOM_DEFAULT = 100
TAB_SIZE_MIN = 2
TAB_SIZE_MAX = 8
TAB_SIZE_DEFAULT = 4
GRAPH_FPS_MIN = 30
GRAPH_FPS_MAX = 144
GRAPH_FPS_DEFAULT = 60
STARTUP_MODES: tuple[str, ...] = ("picker", "last")
STARTUP_MODE_DEFAULT = "picker"
WINDOW_MIN_WIDTH = 480
WINDOW_MIN_HEIGHT = 360
WINDOW_MAX_SIZE = 16384
WINDOW_MIN_COORD = -32768
WINDOW_MAX_COORD = 32768
_WINDOW_STATE_KEYS = frozenset({"width", "height", "x", "y", "maximized", "fullscreen"})
DEFAULT_HIGHLIGHT_COLORS: list[dict[str, object]] = [
    {"id": "red", "hex": "#e78981"},
    {"id": "orange", "hex": "#e5aa75"},
    {"id": "yellow", "hex": "#e2c968", "is_default": True},
    {"id": "green", "hex": "#a3cd8a"},
    {"id": "blue", "hex": "#89bce5"},
    {"id": "purple", "hex": "#c49cdb"},
]
_HIGHLIGHT_ID_RE = re.compile(r"^[a-z0-9_-]{1,32}$")
_HIGHLIGHT_HEX_RE = re.compile(r"^#[0-9a-f]{6}$")


def validate_highlight_colors(colors: object) -> list[dict[str, object]]:
    """Validate custom highlight colors and reject duplicate names or hex values."""
    if not isinstance(colors, list) or not colors:
        raise ValueError("highlight_colors must be a non-empty list")
    normalized: list[dict[str, object]] = []
    seen_ids: set[str] = set()
    seen_hex: set[str] = set()
    for item in colors:
        if (
            not isinstance(item, dict)
            or not {"id", "hex"} <= item.keys()
            or item.keys() - {"id", "hex", "archived", "is_default"}
        ):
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
        entry: dict[str, object] = {"id": color_id, "hex": color_hex}
        for flag in ("archived", "is_default"):
            if not isinstance(item.get(flag, False), bool):
                raise ValueError(f"{flag} must be a boolean")
            if item.get(flag):
                entry[flag] = True
        if entry.get("archived") and entry.get("is_default"):
            raise ValueError("The default highlight cannot be archived")
        normalized.append(entry)

    # Migrate the old dedicated default swatch once. Preserve custom yellows.
    legacy = next((c for c in normalized if c["id"] == "default"), None)
    if legacy:
        if any("is_default" in c or "archived" in c for c in normalized):
            raise ValueError("default is reserved for legacy palettes")
        yellow = next((c for c in normalized if c["id"] == "yellow"), None)
        if yellow and yellow["hex"] == "#dfc761":
            yellow.update(hex=legacy["hex"], is_default=True)
            normalized.remove(legacy)
        else:
            name = "yellow"
            suffix = 0
            while name in seen_ids:
                suffix += 1
                name = f"yellow-{suffix}"
            legacy.update(id=name, is_default=True)
    if sum(1 for c in normalized if c.get("is_default")) != 1:
        raise ValueError("Select exactly one default highlight color")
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
# Provisional default: content search uses '%' pending user review after testing.
DEFAULT_PALETTE_PREFIXES: dict[str, str] = {
    "command": ">",
    "content": "%",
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


def normalize_window_state(raw: object) -> dict[str, object] | None:
    """Normalize optional persisted window bounds and flags, ignoring malformed values."""
    if not isinstance(raw, dict):
        return None
    result: dict[str, object] = {}
    width = raw.get("width")
    if type(width) is int and width > 0:
        result["width"] = max(WINDOW_MIN_WIDTH, min(WINDOW_MAX_SIZE, width))
    height = raw.get("height")
    if type(height) is int and height > 0:
        result["height"] = max(WINDOW_MIN_HEIGHT, min(WINDOW_MAX_SIZE, height))
    for coord_key in ("x", "y"):
        coord = raw.get(coord_key)
        if type(coord) is int and WINDOW_MIN_COORD <= coord <= WINDOW_MAX_COORD:
            result[coord_key] = coord
    for flag_key in ("maximized", "fullscreen"):
        flag = raw.get(flag_key)
        if isinstance(flag, bool):
            result[flag_key] = flag
    return result or None


def default_interface_font() -> dict[str, object]:
    return {"family": ["system-ui"], "size": 13, "weight": 400}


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
        "interface_font": default_interface_font(),
        "tab_size": TAB_SIZE_DEFAULT,
        "graph_fps": GRAPH_FPS_DEFAULT,
        "selection_toolbar": {"mode": "off", "delay": 500},
        "highlight_colors": [dict(item) for item in DEFAULT_HIGHLIGHT_COLORS],
        "startup_mode": STARTUP_MODE_DEFAULT,
        "last_workspace": None,
        "window_state": None,
    }


def default_editor_settings() -> dict[str, bool]:
    """Return the default saving and external-change preferences."""
    return {"autosave": False, "auto_reload": True, "reload_notice": True, "find_replace": True}


def validate_settings(settings: dict[str, object]) -> None:
    """Check application settings before reading or writing them."""
    expected_keys = default_settings().keys()
    if settings.keys() != expected_keys:
        missing = sorted(expected_keys - settings.keys())
        unknown = sorted(settings.keys() - expected_keys)
        details: list[str] = []
        if missing:
            details.append(f"missing: {', '.join(missing)}")
        if unknown:
            details.append(f"unknown: {', '.join(unknown)}")
        raise ValueError(f"Settings contain missing or unknown fields ({'; '.join(details)})")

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

    font = settings["interface_font"]
    if not isinstance(font, dict) or set(font) != {"family", "size", "weight"}:
        raise ValueError("Invalid interface font")
    family, size, weight = font["family"], font["size"], font["weight"]
    if not isinstance(family, list) or not family or not all(
        isinstance(name, str) and name.strip() for name in family
    ):
        raise ValueError("Invalid interface font family")
    if type(size) is not int or not 11 <= size <= 18:
        raise ValueError("Invalid interface font size")
    if type(weight) is not int or not 300 <= weight <= 800:
        raise ValueError("Invalid interface font weight")
    tab_size = settings["tab_size"]
    if type(tab_size) is not int or not TAB_SIZE_MIN <= tab_size <= TAB_SIZE_MAX:
        raise ValueError(f"tab_size must be an integer between {TAB_SIZE_MIN} and {TAB_SIZE_MAX}")
    graph_fps = settings["graph_fps"]
    if type(graph_fps) is not int or not GRAPH_FPS_MIN <= graph_fps <= GRAPH_FPS_MAX:
        raise ValueError(f"graph_fps must be an integer between {GRAPH_FPS_MIN} and {GRAPH_FPS_MAX}")

    toolbar = settings["selection_toolbar"]
    if not isinstance(toolbar, dict) or set(toolbar) != {"mode", "delay"}:
        raise ValueError("selection_toolbar must contain mode and delay")
    if toolbar["mode"] not in ("off", "auto", "context") or type(toolbar["delay"]) is not int or toolbar["delay"] not in (0, 250, 500, 900):
        raise ValueError("Invalid selection toolbar mode or delay")

    validate_highlight_colors(settings["highlight_colors"])

    startup_mode = settings["startup_mode"]
    if not isinstance(startup_mode, str) or startup_mode not in STARTUP_MODES:
        raise ValueError("startup_mode must be 'picker' or 'last'")

    last_workspace = settings["last_workspace"]
    if last_workspace is not None and not isinstance(last_workspace, str):
        raise ValueError("last_workspace must be a string or null")

    window_state = settings["window_state"]
    if window_state is not None:
        if not isinstance(window_state, dict):
            raise ValueError("window_state must be an object or null")
        unknown_window_keys = set(window_state.keys()) - _WINDOW_STATE_KEYS
        if unknown_window_keys:
            raise ValueError(
                f"window_state contains unknown fields: {', '.join(sorted(unknown_window_keys))}"
            )
        for size_key, min_size in (
            ("width", WINDOW_MIN_WIDTH),
            ("height", WINDOW_MIN_HEIGHT),
        ):
            if size_key in window_state:
                size_value = window_state[size_key]
                if type(size_value) is not int or not min_size <= size_value <= WINDOW_MAX_SIZE:
                    raise ValueError(
                        f"window_state.{size_key} must be an integer between {min_size} and {WINDOW_MAX_SIZE}"
                    )
        for coord_key in ("x", "y"):
            if coord_key in window_state:
                coord_value = window_state[coord_key]
                if type(coord_value) is not int or not WINDOW_MIN_COORD <= coord_value <= WINDOW_MAX_COORD:
                    raise ValueError(
                        f"window_state.{coord_key} must be an integer between {WINDOW_MIN_COORD} and {WINDOW_MAX_COORD}"
                    )
        for flag_key in ("maximized", "fullscreen"):
            if flag_key in window_state and not isinstance(window_state[flag_key], bool):
                raise ValueError(f"window_state.{flag_key} must be a boolean")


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
        content = path.read_text(encoding="utf-8-sig")
    except FileNotFoundError:
        return default_settings()
    except UnicodeDecodeError as error:
        LOGGER.warning("Failed to decode settings file %s: %s", path, error)
        raise ValueError(
            f"Could not read settings file '{path}': invalid UTF-8 ({error}). "
            "The file was left unchanged."
        ) from error

    try:
        data: object = json.loads(content)
    except json.JSONDecodeError as error:
        LOGGER.warning("Failed to parse settings file %s: %s", path, error)
        raise ValueError(
            f"Could not parse settings file '{path}': {error}. "
            "The file was left unchanged."
        ) from error
    if not isinstance(data, dict):
        LOGGER.warning("Settings file %s is not a JSON object", path)
        raise ValueError(
            f"Settings file '{path}' must be a JSON object. The file was left unchanged."
        )

    defaults = default_settings()
    recovered: list[str] = []
    for key, value in defaults.items():
        if key not in data:
            data[key] = value
            recovered.append(key)
    editor = data.get("editor")
    if isinstance(editor, dict):
        for key, value in default_editor_settings().items():
            if key not in editor:
                editor[key] = value
                recovered.append(f"editor.{key}")
    for parent in ("interface_font", "selection_toolbar"):
        existing = data.get(parent)
        default = defaults[parent]
        if isinstance(existing, dict) and isinstance(default, dict):
            for key, value in default.items():
                if key not in existing:
                    existing[key] = value
                    recovered.append(f"{parent}.{key}")
    if recovered:
        LOGGER.warning(
            "Backfilled missing settings fields from defaults for %s: %s",
            path,
            ", ".join(recovered),
        )
    if "window_state" in data:
        data["window_state"] = normalize_window_state(data["window_state"])
    try:
        validate_settings(data)
        data["highlight_colors"] = validate_highlight_colors(data["highlight_colors"])
    except ValueError as error:
        raise ValueError(f"Invalid settings file '{path}': {error}. The file was left unchanged.") from error
    return data
