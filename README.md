# pynepad

The pine-cone mark appears in the interface and uses the active theme accent. The source SVG and app-icon assets are in `frontend/logo_ideas/`.

`pynepad` is a local, Markdown-first text editor and desktop workspace under active development. Windows is the current validated baseline; macOS is planned and Linux is under consideration (neither macOS nor Linux is validated yet).

## Current Features

- Watched, virtualized file tree with `.pynepadignore` rules and in-place file and folder management (create, rename, move with automatic Markdown link updates, delete).
- Markdown editor (CodeMirror 6 Source and Live Preview modes plus sanitized Marked Read mode) with inline YAML frontmatter, editable GFM tables, task lists, named highlights (`==text==`, `==name:text==`), and a floating selection formatting toolbar. Choose a default highlight color for `==text==` or archive a color to hide it from the palette while keeping existing highlights readable.
- Switch between Source, Live Preview and Read while keeping your place in paragraphs and long Markdown tables.
- Built-in text and code editor with syntax highlighting, line-ending/BOM preservation, external-change reload, and conflict handling.
- Two-pane split view, workspace session restore, unsaved draft recovery, Local History (saved version snapshots and copy/in-place restore), and read-only Unified/Side-by-Side diff comparison.
- Filename search, `ripgrep`-backed literal and regex workspace content search (including unsaved editor buffers), metadata filters, and guarded Replace All.
- Background SQLite and Rust (`pulldown-cmark`) Markdown backlink index with a sidebar Contents/Links panel.
- Workspace-scoped templates (`{{title}}`, `{{date}}`, `{{time}}`) and local attachments/embeds (images, audio, video, bounded text/code, and 1-level Markdown notes; PDF attachments open externally until inline preview is added).
- Application settings for the interface font, highlight palette, shortcuts, search prefixes and blocked file types. Each workspace has its own theme, reading and code fonts, Markdown styles and exclusions.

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

**Development note:** This project is human-directed and developed with substantial AI coding assistance. Product direction, design decisions, code review, and testing are led by me.
