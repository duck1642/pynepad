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
    const page = await browser.newPage({ viewport: { width: 1280, height: 760 } });
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err));
    await page.addInitScript(() => {
      const state = new EventTarget();
      const notes = new Map([
        ['a.md', { content: '# A\n', version: '1', has_bom: false }],
        ['b.md', { content: '# B\n', version: '1', has_bom: false }],
        ['c.md', { content: '# C\n', version: '1', has_bom: false }],
      ]);
      const dirs = new Map([
        ['', [
          { name: 'docs', is_directory: true, modified_time: null },
          { name: 'a.md', is_directory: false, modified_time: null },
          { name: 'b.md', is_directory: false, modified_time: null },
          { name: 'c.md', is_directory: false, modified_time: null },
          { name: 'guide.pdf', is_directory: false, modified_time: null },
          { name: 'run.exe', is_directory: false, modified_time: null },
        ]],
        ['docs', []],
      ]);
      const visibleDirs = new Set(['']);
      let revision = 1;
      const snap = () => ({
        workspace_id: 'w',
        revision: revision++,
        watcher_error: null,
        directories: [...visibleDirs].map((dir) => ({
          workspace_id: 'w',
          path: dir,
          items: [...(dirs.get(dir) ?? [])],
          loading: false,
          stale: false,
          error: null,
        })),
      });
      window.createdNotes = [];
      window.createdDirs = [];
      window.openedExternal = [];
      window.revealedPaths = [];
      window.refreshCalls = 0;
      window.openFilesCalls = [];
      window.appearance = {
        theme: 'warm-charcoal', surface_mode: 'seamless', page_width: '96ch',
        fonts: { ui: ['system-ui'], body: ['serif'], monospace: ['monospace'] },
        font_sizes: { ui: 14, body: 16, monospace: 14 },
        font_weights: { ui: 400, body: 400, monospace: 400 },
        theme_overrides: {}, custom_themes: {},
        file_icons: { set: 'minimal', extensions: {} },
      };
      window.pywebview = {
        state,
        api: {
          get_settings: async () => ({
            workspaces: ['test'],
            blocked_extensions: ['.exe'],
            editor: { autosave: false, auto_reload: true, reload_notice: true },
          }),
          get_workspace_settings: async () => ({
            automatic_link_update: true,
            appearance: window.appearance,
            new_notes_folder: 'docs',
          }),
          open_workspace: async () => snap(),
          get_tree: async () => snap(),
          refresh_tree: async () => { window.refreshCalls += 1; return snap(); },
          set_directory_visible: async (_id, dir, visible) => {
            if (visible) visibleDirs.add(dir);
            else visibleDirs.delete(dir);
            return snap();
          },
          create_note: async (_id, dir, name) => {
            const file = name.endsWith('.md') ? name : `${name}.md`;
            const full = dir ? `${dir}/${file}` : file;
            window.createdNotes.push({ dir, name, full });
            notes.set(full, { content: '', version: '1', has_bom: false });
            const list = dirs.get(dir) ?? [];
            list.push({ name: file, is_directory: false, modified_time: null });
            dirs.set(dir, list);
            return full;
          },
          create_directory: async (_id, dir, name) => {
            const full = dir ? `${dir}/${name}` : name;
            window.createdDirs.push({ dir, name, full });
            const list = dirs.get(dir) ?? [];
            list.push({ name, is_directory: true, modified_time: null });
            dirs.set(dir, list);
            dirs.set(full, []);
            return full;
          },
          read_note: async (_id, p) => ({ path: p, ...notes.get(p) }),
          save_note: async (_id, p, content, expected) => {
            const entry = notes.get(p);
            if (!entry || entry.version !== expected) throw Error('conflict');
            entry.content = content;
            entry.version = String(Number(entry.version) + 1);
            return { path: p, ...entry };
          },
          set_open_files: async (_id, paths) => { window.openFilesCalls.push([...paths]); },
          open_workspace_file: async (_id, p) => {
            window.openedExternal.push(p);
            return !p.toLowerCase().endsWith('.exe');
          },
          reveal_workspace_file: async (_id, p) => { window.revealedPaths.push(p); },
          media_url: async () => 'http://127.0.0.1:12345/image',
        },
      };
    });

    await page.goto(baseUrl);
    const menu = page.locator('.context-menu[role="menu"]');

    // 0. Settings opens as a floating modal instead of a document tab.
    await page.locator('.settings-menu > summary').click();
    await page.getByRole('button', { name: 'Open Settings' }).click();
    await page.locator('.settings-modal[role="dialog"]').waitFor();
    assert.equal(await page.locator('.document-tab').count(), 0);
    await page.getByRole('button', { name: 'Close Settings', exact: true }).click();
    await page.locator('.settings-modal').waitFor({ state: 'detached' });

    await page.locator('.workspace-picker > summary').click();
    await page.getByRole('button', { name: 'test', exact: true }).click();
    await page.getByRole('button', { name: 'a.md', exact: true }).waitFor();

    // 1. File context menu: Open, Open in new tab, Open with default app, Reveal in Explorer.
    await page.getByRole('button', { name: 'a.md', exact: true }).click({ button: 'right' });
    await menu.waitFor();
    assert.deepEqual(
      await menu.locator('[role="menuitem"]').allInnerTexts(),
      ['Open', 'Open in new tab', 'Open in split view', 'Open with default app', 'Reveal in Explorer', 'Rename', 'Move', 'Delete'],
    );
    await menu.getByRole('menuitem', { name: 'Open', exact: true }).click();
    await page.locator('.document-tab-select', { hasText: 'a.md' }).waitFor();

    // Open in new tab keeps a.md open and opens b.md in a second tab.
    await page.getByRole('button', { name: 'b.md', exact: true }).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Open in new tab', exact: true }).click();
    await page.locator('.document-tab-select', { hasText: 'b.md' }).waitFor();
    assert.equal(await page.locator('.document-tab').count(), 2);

    // Open on c.md replaces active tab (b.md), keeping a.md.
    await page.getByRole('button', { name: 'c.md', exact: true }).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Open', exact: true }).click();
    await page.locator('.document-tab-select', { hasText: 'c.md' }).waitFor();
    assert.deepEqual(await page.locator('.document-tab-title').allInnerTexts(), ['a.md', 'c.md']);

    // Open in new tab on already-open a.md switches to its existing tab instead of duplicating.
    await page.getByRole('button', { name: 'a.md', exact: true }).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Open in new tab', exact: true }).click();
    assert.equal(await page.locator('.document-tab').count(), 2);
    assert.equal(await page.locator('.document-tab.active .document-tab-title').innerText(), 'a.md');

    // Open in new tab on external file shows warning banner instead of launching immediately.
    await page.getByRole('button', { name: 'guide.pdf', exact: true }).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Open in new tab', exact: true }).click();
    await page.locator('.workspace-notice-banner').waitFor();
    assert.equal((await page.evaluate(() => window.openedExternal)).length, 0);
    await page.locator('.workspace-notice-banner').getByRole('button', { name: 'Dismiss' }).click();

    // Blocked extension on Open with default app uses existing confirm -> reveal flow.
    page.once('dialog', (dialog) => dialog.accept());
    await page.getByRole('button', { name: 'run.exe', exact: true }).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Open with default app', exact: true }).click();
    await page.waitForFunction(() => window.revealedPaths.includes('run.exe'));

    // 2. Folder context menu: New note inside folder (ignoring default creationFolder) + Reveal in Explorer.
    await page.getByRole('button', { name: 'docs', exact: true }).click({ button: 'right' });
    await menu.waitFor();
    assert.deepEqual(
      await menu.locator('[role="menuitem"]').allInnerTexts(),
      ['New note', 'New folder', 'Reveal in Explorer', 'Rename', 'Move', 'Delete'],
    );
    const submitInputPrompt = async (value) => {
      const dialog = page.locator('.input-prompt-dialog[role="dialog"]');
      await dialog.waitFor();
      await dialog.locator('.input-prompt-field').fill(value);
      await dialog.locator('.input-prompt-field').press('Enter');
      await dialog.waitFor({ state: 'detached' });
    };
    await menu.getByRole('menuitem', { name: 'New note', exact: true }).click();
    await submitInputPrompt('Inside');
    await page.waitForFunction(() => window.createdNotes.some((n) => n.dir === 'docs' && n.full === 'docs/Inside.md'));
    await page.getByRole('button', { name: 'Inside.md', exact: true }).waitFor();

    await page.getByRole('button', { name: 'docs', exact: true }).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Reveal in Explorer', exact: true }).click();
    await page.waitForFunction(() => window.revealedPaths.includes('docs'));

    // 3. Tree empty area context menu: creates in workspace root ('') even though default creationFolder is 'docs', and Refresh works.
    await page.locator('.tree-viewport').click({ button: 'right', position: { x: 40, y: 420 } });
    await menu.waitFor();
    assert.deepEqual(
      await menu.locator('[role="menuitem"]').allInnerTexts(),
      ['New note', 'New folder', 'Refresh'],
    );
    await menu.getByRole('menuitem', { name: 'New folder', exact: true }).click();
    await submitInputPrompt('RootFolder');
    await page.waitForFunction(() => window.createdDirs.some((d) => d.dir === '' && d.full === 'RootFolder'));
    await page.locator('.tree-viewport').click({ button: 'right', position: { x: 40, y: 420 } });
    await menu.getByRole('menuitem', { name: 'Refresh', exact: true }).click();
    await page.waitForFunction(() => window.refreshCalls >= 1);

    // 4. Keyboard opening (Shift+F10), ArrowDown + Enter, Escape focus restoration, and viewport clamping.
    const aBtn = page.getByRole('button', { name: 'a.md', exact: true });
    await aBtn.focus();
    await page.keyboard.press('Shift+F10');
    await menu.waitFor();
    const box = await menu.boundingBox();
    assert.ok(box && box.x >= 8 && box.y >= 8 && box.x + box.width <= 1272 && box.y + box.height <= 752);
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached' });
    assert.equal(await aBtn.evaluate((el) => document.activeElement === el), true);

    await aBtn.focus();
    await page.keyboard.press('ContextMenu');
    await menu.waitFor();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown'); // Reveal in Explorer
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.revealedPaths.includes('a.md'));

    // 5. Tab context menu: Close others, Close to the right, Close all, Reveal in Explorer, and dirty protection.
    await page.getByRole('button', { name: 'b.md', exact: true }).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Open in new tab', exact: true }).click();
    // Tabs are now: a.md, c.md, b.md
    assert.equal(await page.locator('.document-tab').count(), 3);

    // Make b.md dirty and test Close to the right from c.md -> triggers bulkClose protection modal.
    await page.locator('.document-tab-select', { hasText: 'b.md' }).click();
    await page.locator('.note-panel[data-note-path="b.md"] .cm-content').click();
    await page.keyboard.type('unsaved edit');
    await page.locator('.document-tab-select', { hasText: 'c.md' }).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Close to the right', exact: true }).click();
    await page.locator('.bulk-close-dialog[role="alertdialog"]').waitFor();
    assert.ok((await page.locator('.bulk-close-list').innerText()).includes('b.md'));
    await page.locator('.bulk-close-dialog[role="alertdialog"]').getByRole('button', { name: 'Discard all' }).click();
    await page.locator('.bulk-close-dialog[role="alertdialog"]').waitFor({ state: 'detached' });
    // b.md was to the right of c.md and is now closed; a.md and c.md remain.
    assert.deepEqual(await page.locator('.document-tab-title').allInnerTexts(), ['a.md', 'c.md']);

    // Close others from a.md leaves only a.md.
    await page.locator('.document-tab-select', { hasText: 'a.md' }).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Close others', exact: true }).click();
    assert.deepEqual(await page.locator('.document-tab-title').allInnerTexts(), ['a.md']);

    // Close all closes everything.
    await page.locator('.document-tab-select', { hasText: 'a.md' }).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Close all', exact: true }).click();
    assert.equal(await page.locator('.document-tab').count(), 0);

    assert.deepEqual(pageErrors, []);
    console.log('headless context menu checks passed');
  } finally {
    if (browser) await browser.close();
    vite.kill();
  }
})();
