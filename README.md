# pynepad

`pynepad` is a local desktop workspace under active development for organizing Markdown notes and project files with linked pages and backlinks. Windows is the current validated baseline; macOS is planned and Linux is under consideration (neither macOS nor Linux is validated yet).

## Current Features

- Watched, virtualized file tree with `.pynepadignore` rules and in-place file and folder management (create, rename, move with automatic Markdown link updates, delete).
- Markdown editor (CodeMirror 6 source mode + sanitized Marked read mode) and built-in text/code editor with external-change reload and conflict handling.
- Two-pane split view, workspace session restore, and unsaved draft recovery.
- Filename search and literal workspace content search via `ripgrep` (including unsaved editor buffers).
- Background SQLite and Rust (`pulldown-cmark`) Markdown backlink index with a sidebar backlinks panel.
- Application and per-workspace settings for themes, fonts, and file handling.

## Stack

- Frontend: TypeScript, Svelte 5, Vite, CodeMirror 6, Marked, DOMPurify.
- Backend: Python 3.13+, PyWebView, SQLite, `watchdog`, `pathspec`.
- Native tools: Rust `pulldown-cmark` extension (PyO3 / `maturin`) and `ripgrep` (`rg`).

## Development Setup

Prerequisites: Python 3.13+, Node.js and npm, a Rust toolchain, and `rg` (`ripgrep`) on `PATH` for workspace content search.

From the repository root in PowerShell:

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements-dev.txt

Push-Location rust/markdown_links
maturin develop --release --locked
Pop-Location

Push-Location frontend
npm ci
Pop-Location

python start.py
```

On macOS or Linux, activate the virtual environment with `source .venv/bin/activate` and use `cd` instead of `Push-Location` / `Pop-Location`.

For manual testing with an isolated test workspace and settings under `tmp/interface-iteration`, run `python start_test.py` (or `start-test.bat` on Windows) from the repository root; existing test files are preserved.

## Windows Package

Use native 64-bit Python and the corresponding Rust toolchain on Windows. Build the frontend assets, then package the app and its backend binaries (`maturin` is included in `requirements-dev.txt`):

```powershell
python -m pip install pyinstaller
Push-Location frontend
npm run build
Pop-Location
python scripts/package_windows.py
```

The portable package is written to `tmp/windows-package/dist/pynepad`. It includes the Rust extension and a checksum-verified ripgrep release.

## Testing and Contributing

See [CONTRIBUTING.md](.github/CONTRIBUTING.md) for local checks, test commands, and contribution guidelines.
