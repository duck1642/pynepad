"""Build a separate opt-in Windows save-diagnostic ZIP under tmp/."""

from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import platform
import re
import shutil
import subprocess
import sys
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_OUTPUT = ROOT / "tmp" / "dec29-save-diagnostic-v3"
APP_NAME = "Pynepad-Save-Diagnostic"
APP_VERSION = "0.1.0"
RG_VERSION = "16.0.0"
DEFAULT_BUILD_LABEL = "local-save-diagnostic-2026-12-29-v3"
PACKAGED_RUST_EXTENSION_SHA256 = (
    "5a57ad841b58da5b90b1da17e6c9cd87e3fad3f73892e56efe081dd27ebcf231"
)
README = """Pynepad save diagnostic build

This is a separate diagnostic package. It does not replace the normal Pynepad
distribution. Save diagnostics are off unless run-save-diagnostics.bat is used.

1. Extract this ZIP to a local folder.
2. Run run-save-diagnostics.bat. The window title will say that save diagnostics
   are enabled.
3. Reproduce the same manual Save or autosave failure in the affected workspace.
4. Close Pynepad. The local log is:
   %LOCALAPPDATA%\\Pynepad\\save-diagnostics.jsonl

The log is capped at 64 KB. It contains the app build, Python and Windows
versions, architecture, save trigger, failure stage, exception class and numeric
OS error codes, plus selected internal function names and line numbers. It never
records note text, filenames, workspace paths, exception messages, environment
variables, or user/profile names. Nothing is sent automatically.

Review the log before sharing it. Run the executable without the flag, or use the
ordinary Pynepad distribution, to keep diagnostics disabled. If a save failure
does not add a record, the call may not have reached the Python bridge or the
per-user log location may not be writable. Report that fact separately.

This diagnostic build does not change Windows trust settings. If Windows or the
WebView runtime blocks startup, stop and report the exact displayed error; do not
disable Windows security settings.

Build identification is printed below. The git revision identifies the checkout
used to build this ZIP; the source fingerprint identifies the exact tracked
diagnostic source files used for this ZIP.
"""

SOURCE_FILES = (
    "backend/app/bridge.py",
    "backend/app/local_history.py",
    "backend/app/save_diagnostics.py",
    "backend/modules/notes.py",
    "backend/services/workspace_ignore.py",
    "frontend/src/app/bridgeTypes.ts",
    "frontend/src/app/fileSession.svelte.ts",
    "frontend/src/editor/NoteEditor.svelte",
    "frontend/src/editor/TextEditor.svelte",
    "start.py",
    "start_diagnostic.py",
    "scripts/package_save_diagnostic.py",
)


def run_checked(args: list[str], *, cwd: Path) -> str:
    result = subprocess.run(
        args,
        cwd=cwd,
        check=True,
        capture_output=True,
        text=True,
    )
    return result.stdout.strip()


def verify_inputs() -> tuple[Path, Path, Path, str]:
    if sys.platform != "win32" or platform.machine().lower() not in ("amd64", "x86_64"):
        raise RuntimeError("Use native 64-bit Python on Windows x64 for this package.")
    if sys.version_info[:2] != (3, 13):
        raise RuntimeError("The available packaged Rust extension requires Python 3.13.")

    package_root = ROOT / "tmp" / "windows-package" / "dist" / "pynepad" / "_internal"
    rg_candidates = list(package_root.rglob("rg.exe"))
    if len(rg_candidates) != 1:
        raise FileNotFoundError("Expected one existing packaged rg.exe input.")
    rg = rg_candidates[0]
    rg_version = run_checked([str(rg), "--version"], cwd=ROOT)
    if not re.match(rf"ripgrep {re.escape(RG_VERSION)}(?:\s|$)", rg_version):
        raise RuntimeError("The existing packaged rg.exe has an unexpected version.")

    extension_candidates = list(
        package_root.rglob("_markdown_links.cp313-win_amd64.pyd")
    )
    if len(extension_candidates) != 1:
        raise FileNotFoundError("Expected one existing CPython 3.13 x64 Rust extension.")
    extension = extension_candidates[0]
    digest = hashlib.sha256(extension.read_bytes()).hexdigest()
    if digest != PACKAGED_RUST_EXTENSION_SHA256:
        raise RuntimeError("The existing packaged Rust extension fingerprint changed.")
    spec = importlib.util.spec_from_file_location("_markdown_links", extension)
    if spec is None or spec.loader is None:
        raise RuntimeError("Could not load the existing packaged Rust extension.")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    if not callable(getattr(module, "extract_links", None)):
        raise RuntimeError("The packaged Rust extension lacks the expected API.")

    license_root = package_root / "licenses" / "ripgrep"
    license_files = [license_root / name for name in ("COPYING", "LICENSE-MIT", "UNLICENSE")]
    if not all(path.is_file() for path in license_files):
        raise FileNotFoundError("Expected ripgrep license inputs in the existing package.")
    revision = run_checked(["git", "rev-parse", "--short", "HEAD"], cwd=ROOT)
    return rg, extension, license_root, revision


def source_fingerprint() -> str:
    digest = hashlib.sha256()
    for relative_path in SOURCE_FILES:
        path = ROOT / relative_path
        digest.update(relative_path.encode("utf-8"))
        digest.update(b"\0")
        content = path.read_bytes()
        digest.update(len(content).to_bytes(8, "big"))
        digest.update(content)
    return digest.hexdigest()


def write_readme(path: Path, revision: str, build_label: str, fingerprint: str) -> None:
    build_info = (
        f"\nGit revision: {revision}\n"
        f"Build label: {build_label}\n"
        f"Source fingerprint (SHA-256): {fingerprint}\n"
    )
    path.write_text(README + build_info, encoding="utf-8", newline="\n")


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Build an isolated opt-in Windows save-diagnostic ZIP."
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=DEFAULT_OUTPUT,
        help="Output directory (must not already exist).",
    )
    parser.add_argument(
        "--build-label",
        default=DEFAULT_BUILD_LABEL,
        help="Build label recorded in save-diagnostic-build.json and README.",
    )
    cli_args = parser.parse_args()
    output = cli_args.output.resolve()
    build_label = cli_args.build_label.strip()
    if not build_label:
        raise ValueError("Build label must be non-empty.")
    if output.exists():
        raise FileExistsError(
            f"Refusing to reuse existing diagnostic output: {output}"
        )
    rg, extension, license_root, revision = verify_inputs()
    fingerprint = source_fingerprint()
    staging = output / "staging"
    frontend_dist = staging / "frontend"
    frontend_dist.mkdir(parents=True)
    node = shutil.which("node.exe") or shutil.which("node")
    vite = ROOT / "frontend" / "node_modules" / "vite" / "bin" / "vite.js"
    if node is None or not vite.is_file():
        raise FileNotFoundError("The existing Node.js and Vite installation is required.")
    subprocess.run(
        [node, str(vite), "build", "--outDir", str(frontend_dist)],
        cwd=ROOT / "frontend",
        check=True,
    )
    if not (frontend_dist / "index.html").is_file():
        raise FileNotFoundError("The isolated Vite build did not create index.html.")

    build_metadata = staging / "save-diagnostic-build.json"
    build_metadata.write_text(
        json.dumps(
            {
                "app_version": APP_VERSION,
                "revision": revision,
                "build_label": build_label,
                "source_fingerprint": fingerprint,
            }
        ),
        encoding="utf-8",
    )
    dist = output / "dist"
    build = output / "build"
    spec_dir = output / "spec"
    for directory in (dist, build, spec_dir):
        directory.mkdir(parents=True)

    icon = ROOT / "frontend" / "logo_ideas" / "pynepad.ico"
    png = ROOT / "frontend" / "logo_ideas" / "pynepad-256.png"
    args = [
        sys.executable,
        "-m",
        "PyInstaller",
        "--noconfirm",
        "--clean",
        "--windowed",
        "--noupx",
        "--exclude-module",
        "cryptography",
        "--icon",
        str(icon),
        "--name",
        APP_NAME,
        "--distpath",
        str(dist),
        "--workpath",
        str(build),
        "--specpath",
        str(spec_dir),
        "--paths",
        str(ROOT),
        "--add-binary",
        f"{extension};backend/services",
        "--add-binary",
        f"{rg};.",
        "--add-data",
        f"{frontend_dist};frontend",
        "--add-data",
        f"{icon};frontend/logo_ideas",
        "--add-data",
        f"{png};frontend/logo_ideas",
        "--add-data",
        f"{build_metadata};.",
    ]
    license_dir = ROOT / "licenses" / "cosmos-gl"
    if not license_dir.is_dir():
        raise FileNotFoundError("The graph runtime license directory is missing.")
    for license_file in sorted(license_dir.iterdir()):
        if license_file.is_file():
            args.extend(("--add-data", f"{license_file};licenses/cosmos-gl"))
    for license_name in ("COPYING", "LICENSE-MIT", "UNLICENSE"):
        license_file = license_root / license_name
        args.extend(("--add-data", f"{license_file};licenses/ripgrep"))
    subprocess.run([*args, str(ROOT / "start_diagnostic.py")], cwd=ROOT, check=True)

    app_dir = dist / APP_NAME
    executable = app_dir / f"{APP_NAME}.exe"
    if not executable.is_file():
        raise FileNotFoundError("PyInstaller did not create the diagnostic executable.")
    if (app_dir / f"{APP_NAME}.exe.config").exists():
        raise RuntimeError("Unexpected runtime config found in diagnostic package.")

    launch = output / "run-save-diagnostics.bat"
    launch.write_text(
        "@echo off\r\n"
        "setlocal\r\n"
        f'start "" "%~dp0{APP_NAME}\\{APP_NAME}.exe" --save-diagnostics\r\n',
        encoding="ascii",
    )
    readme = output / "README-save-diagnostics.txt"
    write_readme(readme, revision, build_label, fingerprint)
    zip_path = output / "Pynepad-Save-Diagnostic-Windows-x64.zip"
    with ZipFile(zip_path, "w", ZIP_DEFLATED, compresslevel=6) as archive:
        archive.write(readme, readme.name)
        archive.write(launch, launch.name)
        for path in sorted(app_dir.rglob("*")):
            if path.is_file():
                archive.write(path, Path(APP_NAME) / path.relative_to(app_dir))
    with ZipFile(zip_path) as archive:
        bad_member = archive.testzip()
        if bad_member is not None:
            raise RuntimeError(f"ZIP integrity check failed at {bad_member}.")

    digest = hashlib.sha256(zip_path.read_bytes()).hexdigest()
    (output / f"{zip_path.name}.sha256").write_text(
        f"{digest}  {zip_path.name}\n", encoding="ascii"
    )
    print(f"revision={revision}")
    print(f"build_label={build_label}")
    print(f"source_fingerprint={fingerprint}")
    print(f"ripgrep={RG_VERSION}")
    print(f"rust_extension_sha256={hashlib.sha256(extension.read_bytes()).hexdigest()}")
    print(f"zip={zip_path}")
    print(f"zip_sha256={digest}")
    print(f"zip_bytes={zip_path.stat().st_size}")


if __name__ == "__main__":
    main()
