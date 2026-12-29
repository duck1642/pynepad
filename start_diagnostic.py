"""Run a separate, opt-in Windows build that records sanitized save diagnostics."""

from __future__ import annotations

import json
import sys
from pathlib import Path

from backend.app.bridge import Bridge
from backend.app.save_diagnostics import SaveDiagnosticLog, diagnostic_log_path
from start import run_window


def _build_metadata() -> tuple[str, str, str, str]:
    bundle_dir = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent))
    try:
        metadata = json.loads(
            (bundle_dir / "save-diagnostic-build.json").read_text(encoding="utf-8")
        )
    except (OSError, ValueError, TypeError):
        return "0.1.0", "source", "development", "unknown"
    version = metadata.get("app_version")
    revision = metadata.get("revision")
    build_label = metadata.get("build_label")
    source_fingerprint = metadata.get("source_fingerprint")
    return (
        version if isinstance(version, str) else "0.1.0",
        revision if isinstance(revision, str) else "unknown",
        build_label if isinstance(build_label, str) else "unknown",
        source_fingerprint if isinstance(source_fingerprint, str) else "unknown",
    )


def run(*, diagnostics_enabled: bool) -> None:
    root = Path(__file__).resolve().parent
    frontend = root / "frontend"
    diagnostic_log = None
    if diagnostics_enabled:
        version, revision, build_label, source_fingerprint = _build_metadata()
        diagnostic_log = SaveDiagnosticLog(
            diagnostic_log_path(),
            app_version=version,
            revision=revision,
            build_label=build_label,
            source_fingerprint=source_fingerprint,
        )
    bridge = Bridge(save_diagnostics=diagnostic_log)
    title = "Pynepad (save diagnostics enabled)" if diagnostics_enabled else "pynepad"
    run_window(
        str(frontend / "index.html"),
        serve_files=True,
        bridge=bridge,
        window_title=title,
    )


def main() -> None:
    diagnostics_enabled = "--save-diagnostics" in sys.argv[1:]
    run(diagnostics_enabled=diagnostics_enabled)


if __name__ == "__main__":
    main()
