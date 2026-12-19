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
    const consoleErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err));
    page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });

    await page.addInitScript(() => {
      const dirs = new Map([
        ['', [
          { name: 'archive', is_directory: true, modified_time: null },
          { name: 'docs', is_directory: true, modified_time: null },
          { name: 'a.md', is_directory: false, modified_time: null },
          { name: 'root-note.md', is_directory: false, modified_time: null },
        ]],
        ['docs', [
          { name: 'sub', is_directory: true, modified_time: null },
          { name: 'b.md', is_directory: false, modified_time: null },
        ]],
        ['docs/sub', []],
        ['archive', [
          { name: 'nested', is_directory: true, modified_time: null },
        ]],
        ['archive/nested', []],
      ]);
      const notes = new Map([
        ['a.md', { content: '# A\n', version: '1' }],
        ['root-note.md', { content: '# Root\n', version: '1' }],
        ['docs/b.md', { content: '# B\n', version: '1' }],
      ]);
      let revision = 1;
      window.moveCalls = [];

      const parentOf = (p) => {
        const i = p.lastIndexOf('/');
        return i === -1 ? '' : p.slice(0, i);
      };
      const baseOf = (p) => {
        const i = p.lastIndexOf('/');
        return i === -1 ? p : p.slice(i + 1);
      };
      const makeSnapshot = () => ({
        workspace_id: 'w',
        revision,
        watcher_error: null,
        directories: Array.from(dirs.entries()).map(([dirPath, items]) => ({
          workspace_id: 'w',
          path: dirPath,
          items: [...items],
          loading: false,
          stale: false,
          error: null,
        })),
      });

      window.pywebview = {
        state: new EventTarget(),
        api: {
          get_settings: async () => ({
            workspaces: ['test'],
            blocked_extensions: [],
            editor: { autosave: false, auto_reload: true, reload_notice: true },
          }),
          get_workspace_settings: async () => ({
            automatic_link_update: false,
            new_notes_folder: '.',
            deletion_mode: 'recycle_bin',
            default_note_mode: 'live',
            appearance: {
              theme: 'warm-charcoal',
              surface_mode: 'framed',
              page_width: '74ch',
              fonts: { ui: ['system-ui'], body: ['serif'], monospace: ['monospace'] },
              font_sizes: { ui: 14, body: 16, monospace: 14 },
              font_weights: { ui: 400, body: 400, monospace: 400 },
              theme_overrides: {},
              custom_themes: {},
              file_icons: { set: 'minimal', extensions: {} },
            },
          }),
          open_workspace: async () => makeSnapshot(),
          get_tree: async () => makeSnapshot(),
          refresh_tree: async () => makeSnapshot(),
          set_directory_visible: async () => makeSnapshot(),
          list_directory: async (_id, dirPath) => ({
            workspace_id: 'w',
            path: dirPath,
            items: [...(dirs.get(dirPath) ?? [])],
            loading: false,
            stale: false,
            error: null,
          }),
          set_open_notes: async () => {},
          read_note: async (_id, p) => ({ path: p, ...(notes.get(p) ?? { content: '', version: '1' }) }),
          commit_move: async (_id, source, destination) => {
            window.moveCalls.push({ source, destination });
            const srcParent = parentOf(source);
            const dstParent = parentOf(destination);
            const srcName = baseOf(source);
            const dstName = baseOf(destination);
            const srcList = dirs.get(srcParent) ?? [];
            const idx = srcList.findIndex((item) => item.name === srcName);
            if (idx !== -1) {
              const [entry] = srcList.splice(idx, 1);
              const dstList = dirs.get(dstParent) ?? [];
              dstList.push({ ...entry, name: dstName });
              dirs.set(dstParent, dstList);
              if (!entry.is_directory && notes.has(source)) {
                notes.set(destination, notes.get(source));
                notes.delete(source);
              }
            }
            revision += 1;
            return { destination, updated: [], failures: [], warnings: [], tree: makeSnapshot() };
          },
        },
      };
    });

    await page.goto(baseUrl);
    await page.locator('.workspace-picker > summary').click();
    await page.getByRole('button', { name: 'test', exact: true }).click();
    await page.getByRole('button', { name: 'a.md', exact: true }).waitFor();

    const dragAndDrop = async (srcLocator, dstLocator) => {
      await srcLocator.evaluate((src) => {
        const dt = new DataTransfer();
        src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
        window.__activeDragDT = dt;
      });
      await dstLocator.evaluate((dst) => {
        const dt = window.__activeDragDT;
        dst.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
        dst.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
      });
      await srcLocator.evaluate((src) => {
        src.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: window.__activeDragDT }));
        delete window.__activeDragDT;
      });
    };

    const dragOverOnly = async (srcLocator, dstLocator) => {
      await srcLocator.evaluate((src) => {
        const dt = new DataTransfer();
        src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
        window.__activeDragDT = dt;
      });
      await dstLocator.evaluate((dst) => {
        dst.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: window.__activeDragDT }));
      });
    };

    // 1. Drag root file a.md onto folder docs -> moves to docs/a.md.
    await dragAndDrop(
      page.getByRole('button', { name: 'a.md', exact: true }),
      page.getByRole('button', { name: 'docs', exact: true }),
    );
    await page.waitForFunction(() => window.moveCalls.length === 1);
    assert.deepEqual(await page.evaluate(() => window.moveCalls[0]), { source: 'a.md', destination: 'docs/a.md' });

    // Moving a.md into docs automatically expands docs, revealing docs/a.md and docs/b.md.
    await page.getByRole('button', { name: 'b.md', exact: true }).waitFor();

    // 2. Invalid drops must NOT call commit_move:
    // 2a. docs/b.md onto its own parent folder docs.
    await dragAndDrop(
      page.getByRole('button', { name: 'b.md', exact: true }),
      page.getByRole('button', { name: 'docs', exact: true }),
    );
    // 2b. folder docs onto itself.
    await dragAndDrop(
      page.getByRole('button', { name: 'docs', exact: true }),
      page.getByRole('button', { name: 'docs', exact: true }),
    );
    // 2c. folder docs into its own child folder docs/sub.
    await dragAndDrop(
      page.getByRole('button', { name: 'docs', exact: true }),
      page.getByRole('button', { name: 'sub', exact: true }),
    );
    await page.waitForTimeout(150);
    assert.equal(await page.evaluate(() => window.moveCalls.length), 1);

    // 3. Drag nested file docs/b.md onto empty viewport -> moves to root (b.md).
    await dragAndDrop(
      page.getByRole('button', { name: 'b.md', exact: true }),
      page.locator('.tree-viewport'),
    );
    await page.waitForFunction(() => window.moveCalls.length === 2);
    assert.deepEqual(await page.evaluate(() => window.moveCalls[1]), { source: 'docs/b.md', destination: 'b.md' });

    // 3b. Drag nested file docs/a.md onto a root file (root-note.md) -> bubbles to viewport, moves to root (a.md).
    await dragAndDrop(
      page.getByRole('button', { name: 'a.md', exact: true }),
      page.getByRole('button', { name: 'root-note.md', exact: true }),
    );
    await page.waitForFunction(() => window.moveCalls.length === 3);
    assert.deepEqual(await page.evaluate(() => window.moveCalls[2]), { source: 'docs/a.md', destination: 'a.md' });

    // 4. Hovering collapsed folder archive during drag auto-expands it after ~550ms.
    const archiveBtn = page.getByRole('button', { name: 'archive', exact: true });
    assert.equal(await archiveBtn.getAttribute('aria-expanded'), 'false');
    await dragOverOnly(
      page.getByRole('button', { name: 'root-note.md', exact: true }),
      archiveBtn,
    );
    await page.waitForTimeout(700);
    assert.equal(await archiveBtn.getAttribute('aria-expanded'), 'true');
    await page.getByRole('button', { name: 'nested', exact: true }).waitFor();

    // Drop onto newly revealed nested folder.
    await page.getByRole('button', { name: 'nested', exact: true }).evaluate((dst) => {
      const dt = window.__activeDragDT;
      dst.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
      dst.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
      delete window.__activeDragDT;
    });
    await page.waitForFunction(() => window.moveCalls.length === 4);
    assert.deepEqual(await page.evaluate(() => window.moveCalls[3]), { source: 'root-note.md', destination: 'archive/nested/root-note.md' });

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.map((e) => e.message).join('; ')}`);
    assert.equal(consoleErrors.length, 0, `Unexpected console errors: ${consoleErrors.join('; ')}`);
    console.log('headless tree drag-and-drop checks passed');
  } finally {
    if (browser) await browser.close();
    vite.kill();
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
