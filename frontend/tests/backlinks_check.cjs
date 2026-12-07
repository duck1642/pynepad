const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const net = require('node:net');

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
        ['target.md', { content: '# Target Note\n\nReferenced here.\n', version: '1', has_bom: false }],
        ['source.md', { content: '# Source Note\n\nSee [Target](target.md) for details.\n', version: '1', has_bom: false }],
        ['lonely.md', { content: '# Lonely Note\n\nNo incoming links.\n', version: '1', has_bom: false }],
      ]);
      const treeSnapshot = {
        workspace_id: 'w',
        revision: 1,
        watcher_error: null,
        directories: [{
          workspace_id: 'w',
          path: '',
          items: [
            { name: 'lonely.md', is_directory: false, modified_time: null },
            { name: 'source.md', is_directory: false, modified_time: null },
            { name: 'target.md', is_directory: false, modified_time: null },
          ],
          loading: false,
          stale: false,
          error: null,
        }],
      };

      let indexStatus = { state: 'scanning', processed: 1, total: 3, error: null };
      window.rebuildCount = 0;
      window.setIndexState = (next) => {
        indexStatus = next;
        state.dispatchEvent(new CustomEvent('change', { detail: { key: 'index_revision' } }));
      };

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
          get_index_status: async () => indexStatus,
          get_backlinks: async (_id, p) => {
            if (p === 'target.md') {
              return [{
                source: 'source.md',
                target: 'target.md',
                fragment: '',
                destination: 'target.md',
                line: 3,
                column: 5,
                byte_start: 19,
                byte_end: 38,
                resolved: true,
              }];
            }
            return [];
          },
          rebuild_backlink_index: async () => {
            window.rebuildCount += 1;
            window.setIndexState({ state: 'ready', processed: 3, total: 3, error: null });
          },
        },
      };
    });

    await page.goto(baseUrl);
    await page.locator('.workspace-picker > summary').click();
    await page.getByRole('button', { name: 'test', exact: true }).click();
    await page.getByRole('button', { name: 'target.md', exact: true }).click();
    await page.locator('.note-panel[data-note-path="target.md"]:not(.inactive)').waitFor();

    // Switch right sidebar to Backlinks tab.
    await page.getByRole('tab', { name: 'Backlinks' }).click();

    // 1. Scanning progress updates live on index_revision.
    await page.getByText('Indexing notes (1 / 3)...').waitFor();
    await page.evaluate(() => window.setIndexState({ state: 'scanning', processed: 2, total: 3, error: null }));
    await page.getByText('Indexing notes (2 / 3)...').waitFor();
    await page.screenshot({ path: 'C:/Users/Bilgisayar/.gemini/antigravity/brain/db26dcd9-e147-47e1-a6e7-689fc6845e5b/backlinks_scanning.png' });

    // 2. Ready state with backlink -> click opens source.md at exact line and column.
    await page.evaluate(() => window.setIndexState({ state: 'ready', processed: 3, total: 3, error: null }));
    await page.locator('.backlink-item', { hasText: 'source.md' }).waitFor();
    await page.screenshot({ path: 'C:/Users/Bilgisayar/.gemini/antigravity/brain/db26dcd9-e147-47e1-a6e7-689fc6845e5b/backlinks_ready.png' });
    await page.locator('.backlink-item', { hasText: 'source.md' }).click();
    await page.locator('.note-panel[data-note-path="source.md"]:not(.inactive)').waitFor();
    await page.locator('.status-details').getByText('Ln 3, Col 5').waitFor();

    // 3. Empty state on lonely.md.
    await page.getByRole('button', { name: 'lonely.md', exact: true }).click();
    await page.locator('.note-panel[data-note-path="lonely.md"]:not(.inactive)').waitFor();
    await page.getByText('No backlinks to this note.').waitFor();

    // 4. Error state and Rebuild index recovery.
    await page.evaluate(() => window.setIndexState({ state: 'error', processed: 0, total: null, error: 'SQLite index is corrupt' }));
    await page.locator('.backlinks-error').getByText('SQLite index is corrupt').waitFor();
    await page.getByRole('button', { name: 'Rebuild index', exact: true }).click();
    assert.equal(await page.evaluate(() => window.rebuildCount), 1);
    await page.getByText('No backlinks to this note.').waitFor();

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.map((e) => e.message).join('; ')}`);
    console.log('headless backlinks checks passed');
  } finally {
    if (browser) await browser.close();
    vite.kill();
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
