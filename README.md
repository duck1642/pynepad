# pynepad

`pynepad` is a local, Markdown-first text editor and desktop workspace under active development. Windows is the current validated baseline and Linux is a target platform (Linux is not validated yet).

## Current Features

- Watched, virtualized file tree with `.pynepadignore` rules and in-place file and folder management (create, rename, move with automatic Markdown link updates, delete).
- Markdown editor (CodeMirror 6 Source and Live Preview modes plus sanitized Marked Read mode) with inline YAML frontmatter, editable GFM tables, task lists, named highlights (`==text==`, `==name:text==`), and a floating selection formatting toolbar. Choose a default highlight color for `==text==` or archive a color to hide it from the palette while keeping existing highlights readable.
- Switch between Source, Live Preview and Read while keeping your place in paragraphs and long Markdown tables.
- Built-in text and code editor with syntax highlighting, line-ending/BOM preservation, external-change reload, and conflict handling.
- Two-pane split view, workspace session restore, unsaved draft recovery, Local History (saved version snapshots and copy/in-place restore), and read-only Unified/Side-by-Side diff comparison.
- Filename search, `ripgrep`-backed literal and regex workspace content search (including unsaved editor buffers), metadata filters, and guarded Replace All.
- Background SQLite and Rust (`pulldown-cmark`) Markdown backlink index, a workspace graph and a local graph for the current note.
- Workspace-scoped templates (`{{title}}`, `{{date}}`, `{{time}}`) and local attachments/embeds (images, audio, video, bounded text/code, and 1-level Markdown notes; PDF attachments open externally until inline preview is added).
- Application settings for the interface font, highlight palette, shortcuts, search prefixes and blocked file types. Each workspace has its own theme, reading and code fonts, Markdown styles and `.pynepadignore` rules.

## Right sidebar

Open a Markdown note and use the top-right sidebar button to show **Contents**, **Links** and **Graph**. The sidebar remembers the arrangement of its tabs and panes.

- Drag a tab along a header to reorder it or move it into another group. Drop it in the middle of another pane to join that group, or near the top or bottom edge of the pane body to split it. Press `Esc` to cancel.
- Drag the divider between panes to resize them. Right-click a pane tab/header to collapse or expand it, or choose **View → Reset inspector layout** to restore a single group.
- With a tab focused, use `Alt+Shift+Left/Right` to reorder it. `Alt+Shift+Up/Down` splits a grouped tab above or below its pane, or merges a single-tab pane with its neighbor.
- In **Graph**, use the toolbar **Depth** control (`1`, `2`, `3`) to show notes one, two or three links away, and use the **Fit local graph to view** icon to frame the graph.

The desktop window has a configured minimum size of 480 × 360. Expanded sidebar panes keep at least 120 px of height when space permits. In shorter windows they shrink proportionally without changing the saved arrangement.

## Stack

- Frontend: TypeScript, Svelte 5, Vite, CodeMirror 6, Marked, DOMPurify, `@cosmos.gl/graph` (WebGL2).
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

On Linux, activate the virtual environment with `source .venv/bin/activate` and use `cd` instead of `Push-Location` / `Pop-Location`.

Run `python start_test.py` (or `start-test.bat` on Windows) from the repository root for manual testing. Test settings and a scratch workspace live under `tmp/interface-iteration`. Existing test files are preserved. The workspace picker also includes `tests/example_workspace`. Edits there change the repository's example files.

Use `python start_test.py --editor-diagnostics` to record caret measurements under `tmp/editor-diagnostics/`. Use `--editor-diagnostics-overlay` to also show the DOM position in green and the drawn cursor in red.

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
