# Contributing

Contributions are welcome for focused bug fixes, documentation updates, and improvements that fit pynepad's current direction.

## Before You Start

- Check existing issues before opening a new one.
- Discuss large features or architectural changes in an issue before starting implementation.
- Keep changes focused and explain user-facing behavior clearly.
- Do not include personal notes or databases, attachments, exports, credentials, tokens, sensitive logs, unredacted local paths, or generated files.

## Development Setup

Prerequisites: Python 3.13+, Node.js and npm, a Rust toolchain, and `rg` (`ripgrep`) on `PATH`.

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
```

On Linux, activate the virtual environment with `source .venv/bin/activate` and use `cd` instead of `Push-Location` / `Pop-Location`.

## Local Checks

Run the Python checks and unit tests from the repository root:

```powershell
pyright
ruff check .
ruff format --check .
python -m unittest discover -s tests
```

Run the frontend checks and test scripts:

```powershell
Push-Location frontend
npm run check
npm run build
npm run test:editor
npm run test:text
Pop-Location
```

Additional targeted Playwright/Node checks live under `frontend/tests/` (for example `split_view_check.cjs`, `content_search_check.cjs`, `backlinks_check.cjs`, and `session_recovery_check.cjs`) and can be run directly with `node tests/<script>` from `frontend/`.

For right sidebar changes, run these checks from `frontend/`. The graph integration test uses headless Microsoft Edge with WebGL2 on Windows.

```powershell
node tests/inspector_slots_unit.mjs
node tests/inspector_drag_check.cjs
node tests/backlinks_check.cjs
node tests/graph_view_check.cjs
```

## Issues and Pull Requests

- For bugs, include reproduction steps, expected behavior, actual behavior, and relevant OS and Python version details.
- Remove personal data, credentials, tokens, and local paths from diagnostics before sharing them.
- Keep pull requests focused and describe what changed, why, and which checks were run.
- Update relevant project documentation when behavior or setup instructions change.
- Do not include unrelated formatting changes, generated builds, or dependency directories.
