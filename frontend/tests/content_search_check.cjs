const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');

async function maybeScreenshot(page, filename) {
  const dir = process.env.SCREENSHOT_DIR;
  if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, filename) });
}

(async () => {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  const baseUrl = `http://127.0.0.1:${port}`;
  const vite = spawn(
    process.execPath,
    [path.resolve(__dirname, '../node_modules/vite/bin/vite.js'), '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
    { cwd: path.resolve(__dirname, '..'), stdio: 'ignore' },
  );
  let browser;
  try {
    for (let attempt = 0; ; attempt++) {
      try { if ((await fetch(baseUrl)).ok) break; } catch {}
      if (attempt >= 100 || vite.exitCode !== null) throw Error('Vite did not start');
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    });
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err));

    await page.addInitScript(() => {
      const state = new EventTarget();
      const notes = new Map([
        ['alpha.md', { content: '# Alpha\n\n😀 target_marker here.\n', version: '1', has_bom: false }],
        ['beta.md', { content: '# Beta\n\nCamelCaseValue and clean note.\n', version: '1', has_bom: false }],
        ['notes/guide.md', { content: '# Guide\n\nFirst query token on disk.\n', version: '1', has_bom: false }],
      ]);
      const textFiles = new Map([
        ['helper.py', { ok: true, content: 'def helper():\n    return "CamelCaseValue"\n', version: '1', has_bom: false, size_bytes: 42 }],
      ]);
      const treeSnapshot = {
        workspace_id: 'w',
        revision: 1,
        watcher_error: null,
        directories: [{
          workspace_id: 'w',
          path: '',
          items: [
            { name: 'notes', is_directory: true, modified_time: null },
            { name: 'alpha.md', is_directory: false, modified_time: null },
            { name: 'beta.md', is_directory: false, modified_time: null },
            { name: 'helper.py', is_directory: false, modified_time: null },
          ],
          loading: false,
          stale: false,
          error: null,
        }],
      };

      window.contentSearchCalls = [];
      window.replacePreviewCalls = [];
      window.replaceApplyCalls = [];
      window.failReplace = false;
      window.cancelSearchCalls = 0;

      window.pywebview = {
        state,
        api: {
          get_settings: async () => ({
            workspaces: ['test'],
            blocked_extensions: [],
            editor: { autosave: false, auto_reload: true, reload_notice: true },
          }),
          get_workspace_settings: async () => ({
            automatic_link_update: true,
            new_notes_folder: '.',
            deletion_mode: 'recycle_bin',
            appearance: {
              theme: 'warm-charcoal',
              surface_mode: 'seamless',
              page_width: '96ch',
              fonts: { ui: ['system-ui'], body: ['serif'], monospace: ['monospace'] },
              font_sizes: { ui: 14, body: 16, monospace: 14 },
              font_weights: { ui: 400, body: 400, monospace: 400 },
              file_icons: { set: 'minimal', extensions: {} },
            },
          }),
          open_workspace: async () => treeSnapshot,
          get_tree: async () => treeSnapshot,
          refresh_tree: async () => treeSnapshot,
          set_open_files: async () => {},
          read_note: async (_id, p) => ({ path: p, ...notes.get(p) }),
          read_text_file: async (_id, p) => ({ path: p, ...textFiles.get(p) }),
          search_workspace: async (_id, query) => ({
            items: [{ path: 'alpha.md', is_directory: false }].filter((item) => item.path.includes(query.toLowerCase())),
            truncated: false,
            error: null,
          }),
          cancel_workspace_content_search: async () => {
            window.cancelSearchCalls += 1;
          },
          preview_workspace_replace: async (_id, query, replacement, caseMode, pathFilter, extensions, regex, dirtyPaths) => {
            window.replacePreviewCalls.push({ query, replacement, caseMode, pathFilter, extensions, regex, dirtyPaths });
            return {
              files: [
                {
                  path: 'alpha.md',
                  version: 'v-alpha',
                  match_count: 1,
                  previews: [{ line: 3, before: '😀 target_marker here.', after: '😀 replaced_marker here.' }],
                },
              ],
              total_matches: 1,
              truncated: false,
              skipped_dirty: dirtyPaths || [],
              error: null,
            };
          },
          apply_workspace_replace: async (_id, query, replacement, targets, caseMode, regex) => {
            window.replaceApplyCalls.push({ query, replacement, targets, caseMode, regex });
            return {
              updated: targets.map((t) => t.path),
              failures: window.failReplace
                ? [
                    { path: 'rep_a.md', error: 'File changed on disk since preview.' },
                    { path: 'rep_b.md', error: 'Permission denied.' },
                    { path: 'rep_locked.md', error: 'The file is locked by another process.' },
                  ]
                : [],
              total_replacements: window.failReplace ? 2 : 1,
            };
          },
          search_workspace_content: async (_id, query, caseMode, pathFilter, extensions, _limit, snapshots, regex) => {
            window.contentSearchCalls.push({ query, caseMode, pathFilter, extensions, snapshots, regex });
            if (query === 'slow_old') {
              await new Promise((resolve) => setTimeout(resolve, 450));
              return {
                results: [{ path: 'notes/guide.md', line: 3, column: 1, excerpt: 'STALE SLOW RESULT' }],
                truncated: false,
                cancelled: false,
                error: null,
              };
            }
            if (query === 'fast_new') {
              return {
                results: [{ path: 'alpha.md', line: 3, column: 4, excerpt: '😀 target_marker here.' }],
                truncated: false,
                cancelled: false,
                error: null,
              };
            }
            if (query === 'camelcasevalue') {
              const all = [
                { path: 'beta.md', line: 3, column: 1, excerpt: 'CamelCaseValue and clean note.' },
                { path: 'helper.py', line: 2, column: 13, excerpt: '    return "CamelCaseValue"' },
              ];
              return {
                results: caseMode === 'match_case' ? [] : all,
                truncated: false,
                cancelled: false,
                error: null,
              };
            }
            if (query === 'UNSAVED_ONLY') {
              const hit = [];
              for (const snap of snapshots) {
                const lines = snap.content.split('\n');
                const idx = lines.findIndex((l) => l.includes('UNSAVED_ONLY'));
                if (idx >= 0) {
                  hit.push({ path: snap.path, line: idx + 1, column: lines[idx].indexOf('UNSAVED_ONLY') + 1, excerpt: lines[idx] });
                }
              }
              return { results: hit, truncated: false, cancelled: false, error: null };
            }
            return { results: [], truncated: false, cancelled: false, error: null };
          },
        },
      };
    });

    await page.goto(baseUrl);
    await page.locator('.workspace-picker > summary').click();
    await page.getByRole('button', { name: 'test', exact: true }).click();
    await page.getByRole('button', { name: 'alpha.md', exact: true }).waitFor();

    // 1. Ctrl+P opens and focuses top-center CommandSearch; Ctrl+K does NOT open it; Escape dismisses it; Name search works.
    await page.keyboard.press('Control+k');
    await page.waitForTimeout(100);
    assert.equal(await page.locator('.cmd-search-dropdown').count(), 0, 'Ctrl+K should not open CommandSearch');

    await page.keyboard.press('Control+p');
    const dropdown = page.locator('.cmd-search-dropdown');
    await dropdown.waitFor();
    const searchInput = page.locator('.top-bar-center').getByLabel('Search files');
    assert.equal(await searchInput.evaluate((el) => document.activeElement === el), true, 'Ctrl+P should focus the search input');
    await searchInput.fill('alpha');
    await dropdown.locator('.search-results .search-result', { hasText: 'alpha.md' }).waitFor();
    await page.keyboard.press('Escape');
    await dropdown.waitFor({ state: 'detached' });

    await page.keyboard.press('Control+p');
    await dropdown.waitFor();
    await searchInput.fill('');
    await page.keyboard.press('Escape');
    await dropdown.waitFor({ state: 'detached' });

    // Ctrl+P also opens and focuses CommandSearch.
    await page.keyboard.press('Control+p');
    await dropdown.waitFor();
    assert.equal(await searchInput.evaluate((el) => document.activeElement === el), true, 'Ctrl+P should focus the search input');
    await page.keyboard.press('Escape');
    await dropdown.waitFor({ state: 'detached' });

    // Confirm FileTreePanel no longer contains the search input.
    assert.equal(await page.locator('.file-tree input').count(), 0);

    // 2. Open alpha.md (clean) and beta.md (make it dirty) in two tabs.
    await page.getByRole('button', { name: 'alpha.md', exact: true }).click();
    await page.locator('.note-panel[data-note-path="alpha.md"]:not(.inactive)').waitFor();
    await page.getByRole('button', { name: 'beta.md', exact: true }).click({ modifiers: ['Control'] });
    await page.locator('.note-panel[data-note-path="beta.md"]:not(.inactive) .cm-content').click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\nUNSAVED_ONLY line');

    // Open CommandSearch via Ctrl+Shift+F (Content prefix '?') from inside the editor.
    await page.keyboard.press('Control+Shift+f');
    await dropdown.waitFor();
    const contentInput = page.locator('.top-bar-center').getByLabel('Search file content');
    assert.equal(await contentInput.inputValue(), '?');

    // 3. Debounce + stale-result suppression: start ?slow_old, wait for its backend call to begin, then type ?fast_new.
    await contentInput.fill('?slow_old');
    await page.waitForFunction(() => window.contentSearchCalls.some((c) => c.query === 'slow_old'));
    await contentInput.fill('?fast_new');
    await dropdown.locator('.search-content-result', { hasText: 'alpha.md' }).waitFor();
    await page.waitForTimeout(550);
    assert.equal(await dropdown.locator('.search-content-result', { hasText: 'STALE SLOW RESULT' }).count(), 0);

    // 4. Click fast_new hit (alpha.md line 3, UTF-16 column 4 after emoji + space), verify dropdown closes and cursor lands right before "target_marker".
    // Note: status bar counts code points (Col 3), while CodeMirror offset uses UTF-16 units (column 4 -> offset 3).
    await dropdown.locator('.search-content-result', { hasText: 'alpha.md' }).click();
    await dropdown.waitFor({ state: 'detached' });
    await page.locator('.note-panel[data-note-path="alpha.md"]:not(.inactive)').waitFor();
    await page.locator('.status-details').getByText('Ln 3, Col 3').waitFor();
    const afterCaretText = await page.evaluate(() => {
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0) return '';
      return sel.focusNode?.textContent?.slice(sel.focusOffset) ?? '';
    });
    assert.ok(afterCaretText.startsWith('target_marker'), `Expected caret before target_marker, got: ${afterCaretText}`);

    // 5. Only dirty tab (beta.md) is sent in snapshots, NOT clean alpha.md!
    await contentInput.fill('?UNSAVED_ONLY');
    await dropdown.locator('.search-content-result', { hasText: 'beta.md' }).waitFor();
    const snapshotCall = await page.evaluate(() => window.contentSearchCalls.find((c) => c.query === 'UNSAVED_ONLY'));
    assert.ok(snapshotCall);
    assert.equal(snapshotCall.snapshots.length, 1);
    assert.equal(snapshotCall.snapshots[0].path, 'beta.md');

    // 6. Case sensitivity toggle updates results and passes case_mode.
    await contentInput.fill('?camelcasevalue');
    await dropdown.locator('.search-content-result', { hasText: 'helper.py' }).waitFor();
    await maybeScreenshot(page, 'content_search.png');
    await dropdown.getByRole('button', { name: 'Match case', exact: true }).click();
    await dropdown.getByText('No matches.', { exact: true }).waitFor();
    const caseCalls = await page.evaluate(() => window.contentSearchCalls.filter((c) => c.query === 'camelcasevalue').map((c) => c.caseMode));
    assert.deepEqual(caseCalls, ['ignore_case', 'match_case']);

    // 7. Leading and trailing whitespace is preserved verbatim in Content mode.
    await contentInput.fill('?  CamelCaseValue ');
    await page.waitForFunction(() => window.contentSearchCalls.some((c) => c.query === '  CamelCaseValue '));

    // 8. Regex toggle and path/extension filter inputs forward parameters to backend.
    await contentInput.fill('?foo.*bar');
    await page.waitForFunction(() => window.contentSearchCalls.some((c) => c.query === 'foo.*bar' && c.regex === false));
    await dropdown.getByRole('button', { name: 'Use regular expression', exact: true }).click();
    await page.waitForFunction(() => window.contentSearchCalls.some((c) => c.query === 'foo.*bar' && c.regex === true));
    await dropdown.getByRole('button', { name: 'Filter by path or extension', exact: true }).click();
    await dropdown.getByLabel('Filter by path', { exact: true }).fill('docs/');
    await page.waitForFunction(() => window.contentSearchCalls.some((c) => c.query === 'foo.*bar' && c.pathFilter === 'docs/'));
    await dropdown.getByLabel('Filter by extensions', { exact: true }).fill('.md, .py');
    await page.waitForFunction(() => window.contentSearchCalls.some((c) =>
      c.query === 'foo.*bar'
      && c.pathFilter === 'docs/'
      && Array.isArray(c.extensions)
      && c.extensions.length === 2
      && c.extensions[0] === '.md'
      && c.extensions[1] === '.py'
      && c.regex === true
    ));

    // 9. Workspace find-and-replace preview skips dirty beta.md and applies version-checked target.
    await dropdown.getByRole('button', { name: 'Find and replace', exact: true }).click();
    await dropdown.getByLabel('Replace with', { exact: true }).fill('replaced_marker');
    await dropdown.getByRole('button', { name: 'Preview', exact: true }).click();
    await dropdown.locator('.cmd-replace-warning', { hasText: 'beta.md' }).waitFor();
    await dropdown.locator('.cmd-replace-before', { hasText: 'target_marker' }).waitFor();
    await dropdown.locator('.cmd-replace-after', { hasText: 'replaced_marker' }).waitFor();
    const previewCall = await page.evaluate(() => window.replacePreviewCalls[0]);
    assert.deepEqual(previewCall.dirtyPaths, ['beta.md']);
    await dropdown.getByRole('button', { name: 'Replace all', exact: true }).click();
    await dropdown.getByText('Replaced 1 match(es) in 1 file(s).', { exact: true }).waitFor();
    const applyCall = await page.evaluate(() => window.replaceApplyCalls[0]);
    assert.deepEqual(applyCall.targets, [{ path: 'alpha.md', version: 'v-alpha' }]);

    // 10. Every failed path and its reason is visible after a partial Replace All failure.
    await page.evaluate(() => { window.failReplace = true; });
    await dropdown.getByRole('button', { name: 'Preview', exact: true }).click();
    await dropdown.getByRole('button', { name: 'Replace all', exact: true }).waitFor();
    await dropdown.getByRole('button', { name: 'Replace all', exact: true }).click();
    const failureRegion = dropdown.getByRole('region', { name: 'Files that failed to replace' });
    await failureRegion.waitFor();
    await dropdown.getByRole('alert').getByText('3 file(s) failed.').waitFor();
    for (const [file, reason] of [
      ['rep_a.md', 'File changed on disk since preview.'],
      ['rep_b.md', 'Permission denied.'],
      ['rep_locked.md', 'The file is locked by another process.'],
    ]) {
      await failureRegion.getByText(file, { exact: true }).waitFor();
      await failureRegion.getByText(reason, { exact: true }).waitFor();
    }

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.map((e) => e.message).join('; ')}`);
    console.log('headless content search checks passed');
  } finally {
    if (browser) await browser.close();
    vite.kill();
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
