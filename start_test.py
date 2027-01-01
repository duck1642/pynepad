"""Start the application with a separate workspace for manual testing."""

import argparse
import os
from pathlib import Path

import backend.app.bridge as bridge
from backend.app.settings import load_settings, save_settings
import start


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Start pynepad in test workspace mode.")
    parser.add_argument(
        "--editor-diagnostics",
        action="store_true",
        help="Enable passive editor diagnostic JSONL logging under tmp/editor-diagnostics/.",
    )
    parser.add_argument(
        "--editor-diagnostics-overlay",
        action="store_true",
        help="Enable optional two-line visual overlay (green=DOM Range, red=cursor). Implies --editor-diagnostics.",
    )
    return parser.parse_args()


def _run_with_editor_diagnostics(*, overlay: bool) -> None:
    from backend.app.editor_diagnostics import (
        EditorDiagnosticRecorder,
        EditorDiagnosticServer,
    )

    repo_root = Path(__file__).resolve().parent
    recorder = EditorDiagnosticRecorder(repo_root / "tmp" / "editor-diagnostics")
    recorder.write_session_header({"build_label": "start_test-diagnostics"})
    server = EditorDiagnosticServer(recorder)
    try:
        server.start()
        print(f"Editor diagnostics output: {recorder.output_path}")
        start.main(vite_env={
            **os.environ,
            "VITE_EDITOR_DIAGNOSTICS": "1",
            "VITE_EDITOR_DIAGNOSTICS_URL": server.events_url,
            "VITE_EDITOR_DIAGNOSTICS_OVERLAY": "1" if overlay else "0",
        })
    finally:
        server.close()


def main() -> None:
    """Create the test environment once and start the development application."""
    args = _parse_args()
    test_root = Path(__file__).resolve().parent / "tmp" / "interface-iteration"
    example_workspace = (Path(__file__).resolve().parent / "tests" / "example_workspace").resolve()
    workspace = test_root / "workspace"
    settings_path = test_root / "settings.json"

    # Preserve an existing test workspace and all edits made during previous runs.
    if not workspace.exists():
        (workspace / "notes").mkdir(parents=True)
        (workspace / "Welcome.md").write_text(
            "# Welcome\n\nThis workspace is for testing the interface.\n",
            encoding="utf-8",
        )
        (workspace / "notes" / "Sample.md").write_text(
            "# Sample note\n\nEdit and save this note while testing.\n",
            encoding="utf-8",
        )
    settings = load_settings(settings_path)
    workspaces = settings["workspaces"]
    if not settings_path.exists():
        settings["workspaces"] = [str(example_workspace), str(workspace)]
        save_settings(settings_path, settings)
    elif isinstance(workspaces, list) and str(example_workspace) not in workspaces:
        workspaces.insert(0, str(example_workspace))
        save_settings(settings_path, settings)

    bridge.SETTINGS_PATH = settings_path
    if args.editor_diagnostics or args.editor_diagnostics_overlay:
        _run_with_editor_diagnostics(overlay=bool(args.editor_diagnostics_overlay))
    else:
        start.main()


if __name__ == "__main__":
    main()
