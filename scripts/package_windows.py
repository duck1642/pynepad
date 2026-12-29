"""Build the Windows desktop distribution from existing frontend build output."""

import hashlib
import io
import platform
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.request import urlopen
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
RG_VERSION = "16.0.0"
RG_TARGETS = {
    "amd64": (
        "x86_64-pc-windows-msvc",
        "f418ae83e63046a94a7b5f3a44bf3a169f66e689164856ecee02547131c73931",
    ),
    "arm64": (
        "aarch64-pc-windows-msvc",
        "3302ede09745d33ca2b287bf3c6434c54cb35c3b408a7d3a265939961add5a1a",
    ),
}


def download_ripgrep(destination: Path, target: str, digest: str) -> Path:
    name = f"ripgrep-{RG_VERSION}-{target}"
    url = f"https://github.com/BurntSushi/ripgrep/releases/download/{RG_VERSION}/{name}.zip"
    with urlopen(url, timeout=60) as response:
        payload = response.read()
    if hashlib.sha256(payload).hexdigest() != digest:
        raise ValueError("The downloaded ripgrep archive has the wrong SHA-256 digest")
    with ZipFile(io.BytesIO(payload)) as archive:
        for filename in ("rg.exe", "COPYING", "LICENSE-MIT", "UNLICENSE"):
            (destination / filename).write_bytes(archive.read(f"{name}/{filename}"))
    return destination / "rg.exe"


def build_markdown_extension(destination: Path) -> Path:
    subprocess.run(
        [
            "maturin",
            "build",
            "--release",
            "--locked",
            "--interpreter",
            sys.executable,
            "--out",
            str(destination),
        ],
        cwd=ROOT / "rust" / "markdown_links",
        check=True,
    )
    (wheel,) = destination.glob("*.whl")
    with ZipFile(wheel) as archive:
        (extension,) = (
            name
            for name in archive.namelist()
            if name.startswith("backend/services/_markdown_links")
            and name.endswith(".pyd")
        )
        path = destination / Path(extension).name
        path.write_bytes(archive.read(extension))
    return path


def main() -> None:
    machine = platform.machine().lower()
    if sys.platform != "win32" or machine not in RG_TARGETS:
        raise RuntimeError("Build with native 64-bit Python on Windows x64 or ARM64")
    frontend = ROOT / "frontend" / "dist"
    if not (frontend / "index.html").is_file():
        raise FileNotFoundError("Run npm run build in frontend before packaging")
    output = ROOT / "tmp" / "windows-package"
    output.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=output) as directory:
        staging = Path(directory)
        ripgrep = download_ripgrep(staging, *RG_TARGETS[machine])
        extension = build_markdown_extension(staging)
        args = [
            sys.executable,
            "-m",
            "PyInstaller",
            "--noconfirm",
            "--windowed",
            "--noupx",
            "--exclude-module",
            "cryptography",
            "--icon",
            str(ROOT / "frontend" / "logo_ideas" / "pynepad.ico"),
            "--name",
            "pynepad",
            "--distpath",
            str(output / "dist"),
            "--workpath",
            str(output / "build"),
            "--specpath",
            str(output),
            "--add-binary",
            f"{extension};backend/services",
            "--add-binary",
            f"{ripgrep};.",
            "--add-data",
            f"{frontend};frontend",
            "--add-data",
            f"{ROOT / 'frontend' / 'logo_ideas' / 'pynepad.ico'};frontend/logo_ideas",
            "--add-data",
            f"{ROOT / 'frontend' / 'logo_ideas' / 'pynepad-256.png'};frontend/logo_ideas",
        ]
        for name in ("COPYING", "LICENSE-MIT", "UNLICENSE"):
            args.extend(("--add-data", f"{staging / name};licenses/ripgrep"))
        cosmos_licenses = ROOT / "licenses" / "cosmos-gl"
        if not cosmos_licenses.is_dir():
            raise FileNotFoundError(f"Missing license directory: {cosmos_licenses}")
        for license_file in sorted(cosmos_licenses.iterdir()):
            if license_file.is_file():
                args.extend(("--add-data", f"{license_file};licenses/cosmos-gl"))
        subprocess.run([*args, str(ROOT / "start.py")], cwd=ROOT, check=True)
    # Allow .NET Framework (pythonnet/WebView2) to load bundled DLLs even when a
    # downloaded .zip propagates Mark of the Web (Zone.Identifier) onto them.
    exe_config = output / "dist" / "pynepad" / "pynepad.exe.config"
    exe_config.write_text(
        '<?xml version="1.0" encoding="utf-8"?>\n'
        "<configuration>\n"
        "  <runtime>\n"
        '    <loadFromRemoteSources enabled="true" />\n'
        "  </runtime>\n"
        "</configuration>\n",
        encoding="utf-8",
    )


if __name__ == "__main__":
    main()
