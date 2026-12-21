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
      const longLines = Array.from({ length: 80 }, (_, index) => `Line ${index + 1} content`).join('\n');
      const notes = new Map([
        ['alpha.md', { content: '# Alpha Heading\n\nAlpha body.\n', version: '1', has_bom: false }],
        ['beta.md', { content: `# Beta Heading\n\n${longLines}\n`, version: '1', has_bom: false }],
        ['gamma.md', { content: '# Gamma Heading\n\nGamma body.\n', version: '1', has_bom: false }],
        ['very-long-document-title-check.md', { content: '# Long Title Heading\n\nLong title body.\n', version: '1', has_bom: false }],
      ]);
      const textFiles = new Map([
        ['helper.py', { ok: true, content: 'def greet():\n    return "hi"\n', version: '1', has_bom: false, size_bytes: 30 }],
      ]);
      const dirs = new Map([
        ['', [
          { name: 'alpha.md', is_directory: false, modified_time: null },
          { name: 'beta.md', is_directory: false, modified_time: null },
          { name: 'gamma.md', is_directory: false, modified_time: null },
          { name: 'very-long-document-title-check.md', is_directory: false, modified_time: null },
          { name: 'helper.py', is_directory: false, modified_time: null },
        ]],
      ]);
      let revision = 1;
      window.saveCalls = [];
      const snap = () => ({
        workspace_id: 'w',
        revision: revision++,
        watcher_error: null,
        directories: [{
          workspace_id: 'w',
          path: '',
          items: [...(dirs.get('') ?? [])],
          loading: false,
          stale: false,
          error: null,
        }],
      });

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
          open_workspace: async () => snap(),
          get_tree: async () => snap(),
          refresh_tree: async () => snap(),
          set_open_files: async () => {},
          read_note: async (_id, p) => {
            const entry = notes.get(p);
            if (!entry) throw Error(`Missing: ${p}`);
            return { path: p, ...entry };
          },
          save_note: async (_id, p, content) => {
            window.saveCalls.push({ path: p, content });
            const nextVersion = String(Number(notes.get(p)?.version ?? '1') + 1);
            notes.set(p, { content, version: nextVersion, has_bom: false });
            return { path: p, content, version: nextVersion, has_bom: false };
          },
          read_text_file: async (_id, p) => ({ path: p, ...textFiles.get(p) }),
          delete_entry: async (_id, target) => {
            dirs.set('', (dirs.get('') ?? []).filter((item) => item.name !== target));
            notes.delete(target);
            return { path: target, is_directory: false, mode: 'recycle_bin', warning: null };
          },
        },
      };
    });

    await page.goto(baseUrl);
    await page.locator('.workspace-picker > summary').click();
    await page.getByRole('button', { name: 'test', exact: true }).click();
    await page.getByRole('button', { name: 'alpha.md', exact: true }).waitFor();

    // 1. Opening from an empty workspace leaves the left pane empty.
    const menu = page.locator('.context-menu');
    await page.getByRole('button', { name: 'beta.md', exact: true }).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Open in split view', exact: true }).click();
    await page.locator('.pane-editor-slot[data-pane="right"] .note-panel[data-note-path="beta.md"]').waitFor();
    await page.locator('.pane-editor-slot[data-pane="left"]').getByText('No file open').waitFor();
    await page.locator('.pane-editor-slot[data-pane="left"]').click();
    await page.getByRole('button', { name: 'alpha.md', exact: true }).click();
    await page.locator('.note-panel[data-note-path="alpha.md"]:not(.inactive)').waitFor();

    // 2. Opening an already open file in the other pane does not duplicate it.
    await page.getByRole('button', { name: 'beta.md', exact: true }).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Open in split view', exact: true }).click();

    const separator = page.getByRole('separator', { name: 'Resize split view' });
    await separator.waitFor();
    // Both editors visible simultaneously!
    assert.equal(await page.locator('.note-panel[data-note-path="alpha.md"]:not(.inactive)').count(), 1);
    assert.equal(await page.locator('.note-panel[data-note-path="beta.md"]:not(.inactive)').count(), 1);

    // 3. Resize split view via keyboard and verify left column width changes.
    const leftBefore = (await page.locator('.document-tabs[data-pane="left"]').boundingBox()).width;
    await separator.focus();
    await page.keyboard.press('ArrowRight');
    const leftAfter = (await page.locator('.document-tabs[data-pane="left"]').boundingBox()).width;
    assert.ok(leftAfter > leftBefore + 10, `Expected left pane to widen (${leftBefore} -> ${leftAfter})`);

    // 4. Contents panel follows the focused pane, and clicking between panes updates Back/Forward history!
    await page.locator('.note-outline').getByText('Beta Heading').waitFor();
    await page.locator('.status-bar').getByText('beta.md', { exact: true }).waitFor();
    await page.locator('.status-details').getByText('Markdown', { exact: true }).waitFor();
    await page.locator('.pane-editor-slot[data-pane="left"] .cm-content').click();
    await page.locator('.note-outline').getByText('Alpha Heading').waitFor();
    await page.locator('.status-bar').getByText('alpha.md', { exact: true }).waitFor();
    // Clicking Back after focusing Alpha editor should return to Beta (right pane), and Forward back to Alpha!
    await page.locator('.pane-editor-slot[data-pane="left"] button[aria-label="Navigate back"]').click();
    await page.locator('.note-outline').getByText('Beta Heading').waitFor();
    assert.equal(await page.locator('.document-tabs[data-pane="right"].pane-unfocused').count(), 0);
    const rightForwardBtn = page.locator('.pane-editor-slot[data-pane="right"]:not(.inactive) button[aria-label="Navigate forward"]');
    if (await rightForwardBtn.isVisible()) {
      await rightForwardBtn.click();
    } else {
      await page.locator('.pane-editor-slot[data-pane="right"]:not(.inactive) .note-more-menu > summary').click();
      await page.locator('.pane-editor-slot[data-pane="right"]:not(.inactive) .note-more-content button.note-more-compact-only', { hasText: 'Forward' }).click();
    }
    await page.locator('.note-outline').getByText('Alpha Heading').waitFor();
    assert.equal(await page.locator('.document-tabs[data-pane="left"].pane-unfocused').count(), 0);

    await page.locator('.pane-editor-slot[data-pane="right"] .cm-content').click();
    await page.locator('.note-outline').getByText('Beta Heading').waitFor();

    // 4b. Narrow viewport (800px) with Files + Contents + Split open must not clip the right pane.
    await page.setViewportSize({ width: 800, height: 800 });
    const hostBox = await page.locator('.document-host').boundingBox();
    const rightSlotBox = await page.locator('.pane-editor-slot[data-pane="right"]:not(.inactive)').boundingBox();
    assert.ok(hostBox && rightSlotBox, 'Expected document-host and right pane to be visible at 800px');
    assert.ok(
      rightSlotBox.x + rightSlotBox.width <= hostBox.x + hostBox.width + 1,
      `Right pane clipped at 800px: right=${rightSlotBox.x + rightSlotBox.width}, hostRight=${hostBox.x + hostBox.width}`,
    );
    await page.setViewportSize({ width: 1280, height: 800 });

    // 5. Opening a file from the file tree opens in the focused (right) pane; clicking already-open alpha.md focuses left pane without duplicating.
    await page.getByRole('button', { name: 'helper.py', exact: true }).click({ modifiers: ['Control'] });
    await page.locator('.document-tabs[data-pane="right"] .document-tab-select', { hasText: 'helper.py' }).waitFor();
    await page.locator('.status-details').getByText('Python', { exact: true }).waitFor();
    assert.equal(await page.locator('.text-editor-lang').count(), 0);
    assert.equal(await page.locator('.document-tab-select', { hasText: 'helper.py' }).count(), 1);

    await page.getByRole('button', { name: 'alpha.md', exact: true }).click();
    await page.locator('.note-outline').getByText('Alpha Heading').waitFor();
    assert.equal(await page.locator('.document-tab-select', { hasText: 'alpha.md' }).count(), 1);

    // 5b. Closing an inactive tab in the OTHER pane keeps focus on the left pane.
    // Right pane has [beta.md (inactive), helper.py (active)]. Focus is on left pane (alpha.md).
    // Close beta.md? Wait: we need beta.md for step 6, so open gamma.md in right pane, focus left, close gamma.md in right pane!
    await page.locator('.document-tabs[data-pane="right"] .document-tab-select', { hasText: 'beta.md' }).click();
    await page.locator('.note-outline').getByText('Beta Heading').waitFor();
    await page.locator('.pane-editor-slot[data-pane="left"] .cm-content').click();
    await page.locator('.note-outline').getByText('Alpha Heading').waitFor();
    // Now left pane is focused (alpha.md), right pane has [beta.md (active), helper.py (inactive)].
    await page.locator('.document-tabs[data-pane="right"] button[aria-label="Close helper.py"]').click();
    await page.locator('.document-tabs[data-pane="right"] .document-tab-select', { hasText: 'helper.py' }).waitFor({ state: 'detached' });
    // Left pane must STILL be focused, so opening gamma.md (Ctrl+Click) must open in the LEFT pane, leaving right pane on beta.md!
    assert.equal(await page.locator('.document-tabs[data-pane="left"].pane-unfocused').count(), 0);
    await page.getByRole('button', { name: 'gamma.md', exact: true }).click({ modifiers: ['Control'] });
    await page.locator('.document-tabs[data-pane="left"] .document-tab-select', { hasText: 'gamma.md' }).waitFor();
    assert.equal(await page.locator('.document-tabs[data-pane="right"] .document-tab-select', { hasText: 'gamma.md' }).count(), 0);
    assert.equal(await page.locator('.note-panel[data-note-path="beta.md"]:not(.inactive)').count(), 1);
    // Re-open helper.py in right pane for step 7 and close gamma.md in left pane so step 8 can test deleting gamma.md cleanly.
    await page.locator('.document-tabs[data-pane="left"] button[aria-label="Close gamma.md"]').click();
    await page.locator('.pane-editor-slot[data-pane="right"] .cm-content').click();
    await page.getByRole('button', { name: 'helper.py', exact: true }).click({ modifiers: ['Control'] });
    await page.locator('.document-tabs[data-pane="right"] .document-tab-select', { hasText: 'helper.py' }).waitFor();

    // 6. Manual-save dirty tab transfer preserves unsaved content, cursor, scroll, and undo history without autosaving!
    const readCmState = async (selector) => page.evaluate((sel) => {
      const content = document.querySelector(sel);
      if (!content) throw new Error(`Missing editor content: ${sel}`);
      let tile = content.cmTile || null;
      while (tile && tile.parent) tile = tile.parent;
      const view = (tile && tile.view) || (content.cmView && content.cmView.view) || null;
      if (!view || !view.state) throw new Error(`Missing CodeMirror EditorView state: ${sel}`);
      return {
        doc: view.state.doc.toString(),
        anchor: view.state.selection.main.anchor,
        head: view.state.selection.main.head,
      };
    }, selector);

    await page.locator('.document-tabs[data-pane="right"] .document-tab-select', { hasText: 'beta.md' }).click();
    const betaSelector = '.note-panel[data-note-path="beta.md"] .cm-content';
    const betaEditor = page.locator(betaSelector);
    const betaScroller = page.locator('.note-panel[data-note-path="beta.md"] .cm-scroller');
    await betaEditor.click();
    await page.keyboard.press('Control+Home');
    await page.keyboard.type('DRAFT ');
    const betaAfterDraft = await readCmState(betaSelector);
    assert.ok(betaAfterDraft.doc.startsWith('DRAFT # Beta Heading'), `Expected CM doc to start with "DRAFT # Beta Heading", got ${JSON.stringify(betaAfterDraft.doc.slice(0, 40))}`);
    assert.equal(betaAfterDraft.head, 6, 'Expected caret right after "DRAFT "');
    await page.waitForFunction(
      (sel) => (document.querySelector(sel)?.innerText || '').includes('DRAFT # Beta Heading'),
      betaSelector,
    );
    assert.equal((await page.evaluate(() => window.saveCalls)).length, 0);
    // Scroll down and verify scrollTop survives pane transfer.
    await betaScroller.evaluate((el) => { el.scrollTop = 240; });
    const scrollBefore = await betaScroller.evaluate((el) => el.scrollTop);
    assert.ok(scrollBefore > 100, `Expected beta.md to scroll (${scrollBefore})`);

    await page.locator('.document-tabs[data-pane="right"] .document-tab-select', { hasText: 'beta.md' }).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Move to left pane', exact: true }).click();
    await page.locator('.document-tabs[data-pane="left"] .document-tab-select', { hasText: 'beta.md' }).waitFor();
    assert.equal(await page.locator('.document-tabs[data-pane="right"] .document-tab-select', { hasText: 'beta.md' }).count(), 0);
    // Unsaved edits preserved, zero save calls!
    assert.ok((await readCmState(betaSelector)).doc.startsWith('DRAFT # Beta Heading'));
    assert.equal((await page.evaluate(() => window.saveCalls)).length, 0);
    // Scroll position preserved (not reset to 0)!
    const scrollAfter = await betaScroller.evaluate((el) => el.scrollTop);
    assert.ok(scrollAfter > 100, `Expected scrollTop to survive pane transfer (${scrollBefore} -> ${scrollAfter})`);
    // Cursor position preserved (typing inserts right after "DRAFT ") and undo history preserved!
    await page.evaluate(() => {
      const content = document.querySelector('.note-panel[data-note-path="beta.md"] .cm-content');
      if (content instanceof HTMLElement) content.focus();
    });
    await page.keyboard.type('!');
    assert.ok((await readCmState(betaSelector)).doc.startsWith('DRAFT !# Beta Heading'), 'Expected cursor to remain right after "DRAFT " after pane transfer');
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');
    assert.ok(!(await readCmState(betaSelector)).doc.includes('DRAFT '), 'Expected Ctrl+Z to undo edits after pane transfer');

    // 6b. Forward selection in Live mode survives Left -> Right transfer without autosaving.
    await page.keyboard.press('Control+Home');
    await page.keyboard.press('ArrowRight'); // after '#'
    await page.keyboard.press('ArrowRight'); // after ' '
    for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowRight'); // select "Beta"
    await page.locator('.document-tabs[data-pane="left"] .document-tab-select', { hasText: 'beta.md' }).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Move to right pane', exact: true }).click();
    await page.locator('.document-tabs[data-pane="right"] .document-tab-select', { hasText: 'beta.md' }).waitFor();
    await page.evaluate(() => {
      const content = document.querySelector('.note-panel[data-note-path="beta.md"] .cm-content');
      if (content instanceof HTMLElement) content.focus();
    });
    await page.keyboard.type('FWD');
    assert.ok((await readCmState(betaSelector)).doc.startsWith('# FWD Heading'), 'Expected forward selection replaced cleanly after transfer');
    await page.keyboard.press('Control+z');
    assert.ok((await readCmState(betaSelector)).doc.startsWith('# Beta Heading'), 'Expected undo after forward selection replace');

    // 6c. Backward selection in Source mode survives Right -> Left transfer.
    const betaPanel = page.locator('.note-panel[data-note-path="beta.md"]');
    const betaSourceBtn = betaPanel.locator('.note-mode-group button[aria-label="Source"]');
    if (await betaSourceBtn.isVisible()) {
      await betaSourceBtn.click();
    } else {
      await betaPanel.locator('.note-more-menu > summary').click();
      await betaPanel.locator('.note-more-content button.note-more-compact-only', { hasText: 'Source' }).click();
    }
    await page.evaluate(() => {
      const content = document.querySelector('.note-panel[data-note-path="beta.md"] .cm-content');
      if (content instanceof HTMLElement) content.focus();
    });
    await page.keyboard.press('Control+Home');
    for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowRight'); // after "# Beta"
    for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowLeft'); // backward select "Beta"
    const betaRightTab = page.locator('.document-tabs[data-pane="right"] .document-tab-select', { hasText: 'beta.md' });
    await betaRightTab.focus();
    await betaRightTab.press('Shift+F10');
    await menu.getByRole('menuitem', { name: 'Move to left pane', exact: true }).click();
    await page.locator('.document-tabs[data-pane="left"] .document-tab-select', { hasText: 'beta.md' }).waitFor();
    await page.evaluate(() => {
      const content = document.querySelector('.note-panel[data-note-path="beta.md"] .cm-content');
      if (content instanceof HTMLElement) content.focus();
    });
    await page.keyboard.type('BWD');
    assert.ok((await readCmState(betaSelector)).doc.startsWith('# BWD Heading'), 'Expected backward selection replaced cleanly in Source mode after transfer');
    await page.keyboard.press('Control+z');
    assert.ok((await readCmState(betaSelector)).doc.startsWith('# Beta Heading'), 'Expected undo after backward selection replace');
    const betaLiveBtn = page.locator('.note-panel[data-note-path="beta.md"] .note-mode-group button[aria-label="Live"]');
    if (await betaLiveBtn.isVisible()) {
      await betaLiveBtn.click();
    } else {
      await page.locator('.note-panel[data-note-path="beta.md"] .note-more-menu > summary').click();
      await page.locator('.note-panel[data-note-path="beta.md"] .note-more-content button.note-more-compact-only', { hasText: 'Live' }).click();
    }

    // 6d. Conscious mouse click after pane transfer places caret at clicked position (does not snap back).
    await page.locator('.document-tabs[data-pane="left"] .document-tab-select', { hasText: 'beta.md' }).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Move to right pane', exact: true }).click();
    await page.locator('.document-tabs[data-pane="right"] .document-tab-select', { hasText: 'beta.md' }).waitFor();
    const headingLine = page.locator('.note-panel[data-note-path="beta.md"] .cm-line').first();
    const headingBox = await headingLine.boundingBox();
    assert.ok(headingBox, 'Expected heading line visible');
    await page.mouse.click(headingBox.x + headingBox.width - 10, headingBox.y + headingBox.height / 2);
    await page.keyboard.type('Z');
    assert.ok((await readCmState(betaSelector)).doc.startsWith('# Beta HeadingZ'), 'Expected conscious mouse click to move caret to end of line');
    await page.keyboard.press('Control+z');
    assert.equal((await page.evaluate(() => window.saveCalls)).length, 0);

    // 6e. TextEditor (helper.py) dirty edit & caret survive Right -> Left transfer without saving.
    await page.locator('.document-tabs[data-pane="right"] .document-tab-select', { hasText: 'helper.py' }).click();
    const helperSelector = '.text-editor-panel[data-note-path="helper.py"] .cm-content';
    const helperEditor = page.locator(helperSelector);
    await helperEditor.click();
    await page.keyboard.press('Control+Home');
    await page.keyboard.type('# ');
    await page.locator('.document-tabs[data-pane="right"] .document-tab-select', { hasText: 'helper.py' }).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Move to left pane', exact: true }).click();
    await page.locator('.document-tabs[data-pane="left"] .document-tab-select', { hasText: 'helper.py' }).waitFor();
    await page.evaluate(() => {
      const content = document.querySelector('.text-editor-panel[data-note-path="helper.py"] .cm-content');
      if (content instanceof HTMLElement) content.focus();
    });
    await page.keyboard.type('ok');
    assert.ok((await readCmState(helperSelector)).doc.startsWith('# okdef greet'), 'Expected TextEditor cursor preserved across pane transfer');
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+z');
    assert.equal((await page.evaluate(() => window.saveCalls)).length, 0);
    // Move helper.py back to right pane so step 7 finds it there.
    await page.locator('.document-tabs[data-pane="left"] .document-tab-select', { hasText: 'helper.py' }).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Move to right pane', exact: true }).click();
    await page.locator('.document-tabs[data-pane="right"] .document-tab-select', { hasText: 'helper.py' }).waitFor();

    // 7. Close split view merges tabs into single pane.
    await page.locator('.document-tabs[data-pane="right"] .document-tab-select', { hasText: 'helper.py' }).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Close split view', exact: true }).click();
    await separator.waitFor({ state: 'detached' });
    assert.equal(await page.locator('.document-tab-select', { hasText: 'alpha.md' }).count(), 1);
    assert.equal(await page.locator('.document-tab-select', { hasText: 'beta.md' }).count(), 1);
    assert.equal(await page.locator('.document-tab-select', { hasText: 'helper.py' }).count(), 1);

    // 8. Re-open split with gamma.md, then delete gamma.md -> right pane empties and auto-collapses split view.
    await page.getByRole('button', { name: 'gamma.md', exact: true }).click({ modifiers: ['Control'] });
    await page.locator('.document-tab-select', { hasText: 'gamma.md' }).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Open in split view', exact: true }).click();
    await separator.waitFor();
    await page.getByRole('button', { name: 'gamma.md', exact: true }).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Delete', exact: true }).click();
    await page.locator('.delete-prompt-dialog').getByRole('button', { name: 'Move to Recycle Bin' }).click();
    await separator.waitFor({ state: 'detached' });
    assert.equal(await page.locator('.document-tab-select', { hasText: 'gamma.md' }).count(), 0);

    // 9. Narrow split-pane tab accessibility regression (Task 04):
    //    active tab stays visible, readable, clickable (real elementFromPoint), close button works,
    //    and compact More menu provides Back/Forward/Mode/Save without clipping tabs under the toolbar.
    const checkActiveTabHitTest = async (pane, label) => {
      const info = await page.evaluate((p) => {
        const bar = document.querySelector(`.document-tabs[data-pane="${p}"]`);
        const list = bar ? bar.querySelector('.document-tabs-list') : null;
        const tab = bar ? bar.querySelector('.document-tab.active') : null;
        const sel = tab ? tab.querySelector('.document-tab-select') : null;
        const titleEl = tab ? (tab.querySelector('.document-tab-title') || sel) : null;
        const closeBtn = tab ? tab.querySelector('.document-tab-close') : null;
        const paneEl = document.querySelector(`.pane-editor-slot[data-pane="${p}"]:not(.inactive)`);
        if (!bar || !list || !tab || !sel || !titleEl || !paneEl) return { ok: false, reason: 'missing elements' };
        const lr = list.getBoundingClientRect();
        const pr = paneEl.getBoundingClientRect();
        const tr = titleEl.getBoundingClientRect();
        const visLeft = Math.max(tr.left, lr.left, pr.left);
        const visRight = Math.min(tr.right, lr.right, pr.right);
        const midY = Math.min(window.innerHeight - 1, Math.max(0, tr.top + tr.height / 2));
        let accessiblePx = 0;
        let clickX = null;
        for (let x = Math.floor(Math.max(0, visLeft)); x < Math.ceil(Math.min(window.innerWidth - 1, visRight)); x += 2) {
          const sx = x + 0.5;
          const hit = document.elementFromPoint(sx, midY);
          if (hit && sel.contains(hit)) {
            accessiblePx += 2;
            if (clickX === null) clickX = sx;
          }
        }
        const cr = closeBtn ? closeBtn.getBoundingClientRect() : null;
        let closeHitOk = false;
        if (cr && cr.width > 0 && cr.left >= lr.left && cr.right <= lr.right) {
          const chit = document.elementFromPoint(cr.left + cr.width / 2, cr.top + cr.height / 2);
          closeHitOk = Boolean(chit && closeBtn && closeBtn.contains(chit));
        }
        return {
          ok: true,
          paneWidthPx: +pr.width.toFixed(2),
          listWidthPx: +lr.width.toFixed(2),
          title: sel.getAttribute('title'),
          accessiblePx,
          clickX,
          clickY: midY,
          closeHitOk,
        };
      }, pane);
      assert.ok(info.ok, `${label}: failed to measure (${info.reason})`);
      assert.ok(info.accessiblePx >= 24, `${label}: active tab "${info.title}" accessible width too small (${info.accessiblePx}px in ${info.paneWidthPx}px pane)`);
      assert.ok(info.closeHitOk, `${label}: active tab "${info.title}" close button is not clickable`);
      return info;
    };

    const dragSplitTo = async (targetPane, desiredWidth) => {
      for (let i = 0; i < 4; i++) {
        const hb = await separator.boundingBox();
        const curW = await page.evaluate((p) => {
          const el = document.querySelector(`.pane-editor-slot[data-pane="${p}"]:not(.inactive)`);
          return el ? el.getBoundingClientRect().width : 0;
        }, targetPane);
        const delta = targetPane === 'left' ? (desiredWidth - curW) : (curW - desiredWidth);
        if (Math.abs(delta) <= 5) break;
        await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
        await page.mouse.down();
        await page.mouse.move(hb.x + hb.width / 2 + delta, hb.y + hb.height / 2, { steps: 5 });
        await page.mouse.up();
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      }
    };

    await page.setViewportSize({ width: 1360, height: 860 });
    await page.locator('.document-tab-select', { hasText: 'alpha.md' }).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Open in split view', exact: true }).click();
    await separator.waitFor();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

    // Narrow right Markdown pane (~385px) with 2 tabs (alpha.md + beta.md) -> must NOT hit Source button
    await page.locator('.document-tabs[data-pane="left"] .document-tab-select', { hasText: 'beta.md' }).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Move to right pane', exact: true }).click();
    await page.locator('.document-tabs[data-pane="right"] .document-tab-select', { hasText: 'beta.md' }).waitFor();
    await dragSplitTo('right', 385);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const right385 = await checkActiveTabHitTest('right', 'narrow right ~385px markdown');
    assert.equal(right385.title, 'beta.md');

    // Narrow left pane (~220-260px) with Contents open -> compact More menu exposes mode buttons & switches mode
    await dragSplitTo('left', 240);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const leftNarrow = await checkActiveTabHitTest('left', 'narrow left ~240px');
    await page.mouse.click(leftNarrow.clickX, leftNarrow.clickY);
    const leftMore = page.locator('.pane-editor-slot[data-pane="left"]:not(.inactive) .note-more-menu > summary');
    await leftMore.click();
    const compactSource = page.locator('.pane-editor-slot[data-pane="left"]:not(.inactive) .note-more-content button.note-more-compact-only', { hasText: 'Source' });
    if (await compactSource.isVisible()) {
      await compactSource.click();
      await page.waitForTimeout(80);
      assert.equal(await page.locator('.pane-editor-slot[data-pane="left"]:not(.inactive) .note-content.live-preview').count(), 0, 'compact More menu switched left pane to Source');
    } else {
      await page.keyboard.press('Escape');
    }

    // Re-expanding split restores full wide layout cleanly
    await dragSplitTo('left', 560);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await checkActiveTabHitTest('left', 're-expanded wide left');
    await checkActiveTabHitTest('right', 're-expanded right');

    // Toggle Files & Contents panels and verify active tabs remain accessible
    await page.getByRole('button', { name: 'Toggle files panel', exact: true }).click();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await checkActiveTabHitTest('left', 'files hidden left');
    await page.getByRole('button', { name: 'Toggle files panel', exact: true }).click();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await checkActiveTabHitTest('left', 'files restored left');

    // Close active tab via close button in narrow right pane
    await dragSplitTo('right', 260);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const right260 = await checkActiveTabHitTest('right', 'narrow right ~260px before close');
    await page.locator('.document-tabs[data-pane="right"] .document-tab.active .document-tab-close').click();
    await page.waitForTimeout(100);
    const rightAfterClose = await checkActiveTabHitTest('right', 'narrow right ~260px after close');
    assert.notEqual(rightAfterClose.title, right260.title, 'closing active tab activated remaining tab');

    // 10. Task 04B regression: switching from long 2nd tab back to 1st tab in narrow pane
    //     keeps active tab visible at list start across 385 -> 325 -> 231 -> 385px resizes.
    await page.locator('.pane-editor-slot[data-pane="right"]:not(.inactive)').click({ position: { x: 40, y: 80 } });
    await page.getByRole('button', { name: 'very-long-document-title-check.md', exact: true }).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Open in new tab', exact: true }).click();
    await page.locator('.document-tabs[data-pane="right"] .document-tab-select[title="very-long-document-title-check.md"]').waitFor();
    await dragSplitTo('right', 385);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const longTab385 = await checkActiveTabHitTest('right', '04B long active tab at ~385px');
    assert.equal(longTab385.title, 'very-long-document-title-check.md');

    const getRightScrollAndTabs = async () => page.evaluate(() => {
      const list = document.querySelector('.document-tabs[data-pane="right"] .document-tabs-list');
      const lr = list.getBoundingClientRect();
      return {
        scrollLeft: list.scrollLeft,
        listCenterX: lr.left + lr.width / 2,
        listCenterY: lr.top + lr.height / 2,
        tabs: Array.from(list.querySelectorAll('.document-tab')).map((el) => {
          const sel = el.querySelector('.document-tab-select');
          const r = el.getBoundingClientRect();
          return { title: sel?.getAttribute('title'), active: el.classList.contains('active'), leftRel: +(r.left - lr.left).toFixed(2), rightRel: +(r.right - lr.left).toFixed(2), width: +r.width.toFixed(2) };
        }),
      };
    });

    const beforeWheel = await getRightScrollAndTabs();
    await page.mouse.move(beforeWheel.listCenterX, beforeWheel.listCenterY);
    await page.mouse.wheel(0, -500);
    await page.waitForFunction(() => {
      const list = document.querySelector('.document-tabs[data-pane="right"] .document-tabs-list');
      return list && list.scrollLeft === 0;
    });
    const firstTabInfo = await page.evaluate(() => {
      const list = document.querySelector('.document-tabs[data-pane="right"] .document-tabs-list');
      const first = list.querySelector('.document-tab');
      const sel = first.querySelector('.document-tab-select');
      const r = sel.getBoundingClientRect();
      return { x: r.left + 16, y: r.top + r.height / 2, title: sel.getAttribute('title') };
    });
    const leftActiveBefore = await page.evaluate(() => document.querySelector('.document-tabs[data-pane="left"] .document-tab.active .document-tab-select')?.getAttribute('title'));
    await page.mouse.click(firstTabInfo.x, firstTabInfo.y);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r))))));

    for (const targetW of [385, 325, 231, 385]) {
      if (targetW !== 385 || (await page.evaluate(() => Math.abs(document.querySelector('.pane-editor-slot[data-pane="right"]').getBoundingClientRect().width - 385) > 8))) {
        await dragSplitTo('right', targetW);
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      }
      const checked = await checkActiveTabHitTest('right', `04B first tab at ~${targetW}px`);
      assert.equal(checked.title, firstTabInfo.title, `expected first tab active at ~${targetW}px`);
      const st = await getRightScrollAndTabs();
      assert.ok(st.scrollLeft <= 6, `expected scrollLeft <= 6 for first tab at ~${targetW}px, got ${st.scrollLeft}`);
    }
    const leftActiveAfter = await page.evaluate(() => document.querySelector('.document-tabs[data-pane="left"] .document-tab.active .document-tab-select')?.getAttribute('title'));
    assert.equal(leftActiveAfter, leftActiveBefore, 'left pane active tab unchanged');

    // Close the long tab via wheel + real click on its close button; first tab stays active.
    const toLong = await getRightScrollAndTabs();
    await page.mouse.move(toLong.listCenterX, toLong.listCenterY);
    await page.mouse.wheel(0, 500);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const longCloseBox = await page.locator('.document-tabs[data-pane="right"] .document-tab:has(.document-tab-select[title="very-long-document-title-check.md"]) .document-tab-close').boundingBox();
    assert.ok(longCloseBox, 'long tab close button visible after wheel right');
    await page.mouse.click(longCloseBox.x + longCloseBox.width / 2, longCloseBox.y + longCloseBox.height / 2);
    await page.locator('.document-tabs[data-pane="right"] .document-tab-select[title="very-long-document-title-check.md"]').waitFor({ state: 'detached' });
    assert.equal(await page.locator(`.document-tabs[data-pane="right"] .document-tab.active .document-tab-select[title="${firstTabInfo.title}"]`).count(), 1, 'first tab remains active after closing long tab');

    // 11. Responsive media queries (@media 900px / 720px) must clamp long tab width to container
    //     so the close button remains clickable in ~329-330px split panes.
    await page.getByRole('button', { name: 'very-long-document-title-check.md', exact: true }).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: 'Open in new tab', exact: true }).click();
    await page.locator('.document-tabs[data-pane="right"] .document-tab-select[title="very-long-document-title-check.md"]').waitFor();
    for (const vp of [{ width: 900, height: 800 }, { width: 720, height: 800 }]) {
      await page.setViewportSize(vp);
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      await dragSplitTo('right', 330);
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const check = await checkActiveTabHitTest('right', `responsive ${vp.width}px long active tab`);
      assert.equal(check.title, 'very-long-document-title-check.md');
    }
    await page.setViewportSize({ width: 1280, height: 800 });

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.map((e) => e.message).join('; ')}`);
    console.log('headless split view checks passed');
  } finally {
    if (browser) await browser.close();
    vite.kill();
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
