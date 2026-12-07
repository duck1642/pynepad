# acornwiki

`acornwiki` is a planned Windows desktop workspace for organizing personal information as a flexible database, with linked pages and backlinks.

## Current Direction

- Frontend: TypeScript, Svelte, and Vite.
- Backend: Python 3.13+ with PyWebView as the frontend bridge.

## Development Setup

For manual testing on Windows, run `start-test.bat` or `python start_test.py` from the repository root. This uses a separate test workspace and application settings under `tmp/interface-iteration`; existing test files are preserved. For the normal application settings, run `python start.py`.

From the repository root in PowerShell:

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements-dev.txt

cd frontend
npm ci
cd ..
python start.py
```

Development content search uses `rg` on `PATH`. To build the backlink parser locally,
install the Rust toolchain, activate `.venv`, and run the following from the project root:

```powershell
Push-Location rust/markdown_links
maturin develop --release --locked
Pop-Location
```

## Windows Package

Use native 64-bit Python and the corresponding Rust toolchain on Windows. Build the
frontend assets, then package the app and its backend binaries:

```powershell
python -m pip install maturin pyinstaller
Push-Location frontend
npm run build
Pop-Location
python scripts/package_windows.py
```

The portable package is written to `tmp/windows-package/dist/acornwiki`. It includes
the Rust extension and a checksum-verified ripgrep release.
