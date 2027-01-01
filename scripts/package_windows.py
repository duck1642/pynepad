"""Build the Windows desktop distribution from existing frontend build output."""

import argparse
import hashlib
import io
import platform
import shutil
import subprocess
import sys
import tomllib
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


def read_app_version() -> tuple[int, int, int, int]:
    """Read the project version from pyproject.toml as a 4-part Windows tuple."""
    pyproject = ROOT / "pyproject.toml"
    raw = "0.1.0"
    if pyproject.is_file():
        data = tomllib.loads(pyproject.read_text(encoding="utf-8"))
        project = data.get("project")
        if isinstance(project, dict) and isinstance(project.get("version"), str):
            raw = project["version"]
    parts: list[int] = []
    for piece in raw.split("."):
        digits = "".join(ch for ch in piece if ch.isdigit())
        parts.append(int(digits) if digits else 0)
        if len(parts) == 4:
            break
    while len(parts) < 4:
        parts.append(0)
    return (parts[0], parts[1], parts[2], parts[3])


def write_version_file(destination: Path, version: tuple[int, int, int, int]) -> Path:
    """Write a PyInstaller Windows VERSIONINFO resource file."""
    version_str = ".".join(str(part) for part in version)
    version_file = destination / "pynepad-version-info.txt"
    version_file.write_text(
        f"""VSVersionInfo(
  ffi=FixedFileInfo(
    filevers={version},
    prodvers={version},
    mask=0x3f,
    flags=0x0,
    OS=0x40004,
    fileType=0x1,
    subtype=0x0,
    date=(0, 0),
  ),
  kids=[
    StringFileInfo([
      StringTable(
        '040904B0',
        [
          StringStruct('CompanyName', 'pynepad'),
          StringStruct('FileDescription', 'pynepad'),
          StringStruct('FileVersion', '{version_str}'),
          StringStruct('InternalName', 'pynepad'),
          StringStruct('OriginalFilename', 'pynepad.exe'),
          StringStruct('ProductName', 'pynepad'),
          StringStruct('ProductVersion', '{version_str}'),
        ],
      ),
    ]),
    VarFileInfo([VarStruct('Translation', [1033, 1200])]),
  ],
)
""",
        encoding="utf-8",
    )
    return version_file


def check_frontend_freshness(frontend_dist: Path) -> None:
    index_html = frontend_dist / "index.html"
    if not index_html.is_file():
        raise FileNotFoundError("Run npm run build in frontend before packaging")
    dist_mtime = index_html.stat().st_mtime
    sources = [ROOT / "frontend" / "index.html", ROOT / "frontend" / "package.json"]
    src_dir = ROOT / "frontend" / "src"
    if src_dir.is_dir():
        sources.extend(p for p in src_dir.rglob("*") if p.is_file())
    newest_src = max((p for p in sources if p.is_file()), key=lambda p: p.stat().st_mtime, default=None)
    if newest_src is not None and newest_src.stat().st_mtime > dist_mtime:
        raise RuntimeError(
            f"frontend/dist is older than {newest_src.relative_to(ROOT)}; "
            "run npm --prefix frontend run build before packaging "
            "(or pass --allow-stale-frontend to override)"
        )


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="Build the Windows desktop distribution.")
    parser.add_argument(
        "--allow-stale-frontend",
        action="store_true",
        help="Skip checking whether frontend/dist is newer than frontend/src.",
    )
    parser.add_argument(
        "--allow-remote-sources",
        action="store_true",
        help=(
            "Opt-in only: write pynepad.exe.config with loadFromRemoteSources=true "
            "beside pynepad.exe (weakens .NET Framework CAS/MOTW blocking for the "
            "entire process; do not use for normal releases)."
        ),
    )
    cli_args = parser.parse_args(argv)

    machine = platform.machine().lower()
    if sys.platform != "win32" or machine not in RG_TARGETS:
        raise RuntimeError("Build with native 64-bit Python on Windows x64 or ARM64")
    frontend = ROOT / "frontend" / "dist"
    if not cli_args.allow_stale_frontend:
        check_frontend_freshness(frontend)
    elif not (frontend / "index.html").is_file():
        raise FileNotFoundError("Run npm run build in frontend before packaging")
    output = ROOT / "tmp" / "windows-package"
    output.mkdir(parents=True, exist_ok=True)
    build_dir = output / "build"
    if build_dir.exists():
        shutil.rmtree(build_dir)
    with TemporaryDirectory(dir=output) as directory:
        staging = Path(directory)
        ripgrep = download_ripgrep(staging, *RG_TARGETS[machine])
        extension = build_markdown_extension(staging)
        version_file = write_version_file(staging, read_app_version())
        args = [
            sys.executable,
            "-m",
            "PyInstaller",
            "--clean",
            "--noconfirm",
            "--windowed",
            "--noupx",
            "--exclude-module",
            "cryptography",
            "--icon",
            str(ROOT / "frontend" / "logo_ideas" / "pynepad.ico"),
            "--version-file",
            str(version_file),
            "--name",
            "pynepad",
            "--distpath",
            str(output / "dist"),
            "--workpath",
            str(build_dir),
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
    exe_config = output / "dist" / "pynepad" / "pynepad.exe.config"
    if cli_args.allow_remote_sources:
        # Opt-in only: disables .NET Framework MOTW/remote assembly blocking for
        # this process. Prefer a code-signed installer or user Unblock-File.
        exe_config.write_text(
            '<?xml version="1.0" encoding="utf-8"?>\n'
            "<configuration>\n"
            "  <runtime>\n"
            '    <loadFromRemoteSources enabled="true" />\n'
            "  </runtime>\n"
            "</configuration>\n",
            encoding="utf-8",
        )
    elif exe_config.exists():
        exe_config.unlink()


if __name__ == "__main__":
    main()
