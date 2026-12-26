const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const net = require('node:net');

(async () => {
  const probe = net.createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  const baseUrl = `http://127.0.0.1:${port}`;
  const frontendRoot = path.resolve(__dirname, '..');
  const vite = spawn(process.execPath, [
    path.resolve(frontendRoot, 'node_modules/vite/bin/vite.js'),
    '--host', '127.0.0.1', '--port', String(port), '--strictPort',
  ], { cwd: frontendRoot, stdio: 'ignore' });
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
    page.on('pageerror', (error) => pageErrors.push(error));
    page.on('dialog', (dialog) => void dialog.accept());

    await page.addInitScript(() => {
      const oldText = '# Older saved version\n\nOriginal text.\n';
      const currentText = '# Current saved version\n\nCurrent text.\n';
      const note = { path: 'history.md', content: currentText, version: 'history-v2', has_bom: false };
      const otherOldText = '# Older other note\n\nOther previous text.\n';
      const otherCurrentText = '# Other note\n\nOther current text.\n';
      const otherNote = { path: 'other.md', content: otherCurrentText, version: 'other-v2', has_bom: false };
      const historyEntry = {
        id: '00000000000000000001-save-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-1234abcd.snapshot',
        created_ns: Date.now() * 1000000,
        version: 'history-v1',
        reason: 'save',
        size_bytes: new TextEncoder().encode(oldText).length,
      };
      const otherEntry = { ...historyEntry, size_bytes: new TextEncoder().encode(otherOldText).length };
      const state = new EventTarget();
      const treeSnapshot = {
        workspace_id: 'history-workspace',
        revision: 1,
        watcher_error: null,
        directories: [{
          workspace_id: 'history-workspace',
          path: '',
          items: [
            { name: 'history.md', is_directory: false, modified_time: null },
            { name: 'other.md', is_directory: false, modified_time: null },
          ],
          loading: false,
          stale: false,
          error: null,
        }],
      };
      window.historyTest = {
        note,
        otherNote,
        oldText,
        currentText,
        otherOldText,
        otherCurrentText,
        historyEntry,
        otherEntry,
        restoreCalls: [],
        copyCalls: [],
        usageCalls: [],
        usageFails: false,
        treeRefreshCalls: [],
        preservedContent: null,
        holdNextRestore: false,
        restorePending: false,
        releaseRestore: null,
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
            link_update_scope: 'skip_hidden',
            new_notes_folder: '.',
            default_note_mode: 'live',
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
          refresh_tree: async (_id, requestedPath) => {
            window.historyTest.treeRefreshCalls.push(requestedPath);
            return treeSnapshot;
          },
          set_directory_visible: async () => treeSnapshot,
          set_tree_sort: async () => treeSnapshot,
          set_open_notes: async () => {},
          set_active_note: async () => {},
          read_note: async (_id, filePath) => {
            if (filePath === note.path) return { ...note };
            if (filePath === otherNote.path) return { ...otherNote };
            throw Error('Unexpected file path.');
          },
          save_note: async (_id, filePath, content, expectedVersion, hasBom = false) => {
            if (filePath !== note.path || expectedVersion !== note.version) throw Error('File changed on disk.');
            note.content = content;
            note.version = `saved-${Date.now()}`;
            note.has_bom = hasBom;
            return { ...note };
          },
          get_local_history_usage: async (id) => {
            window.historyTest.usageCalls.push(id);
            if (window.historyTest.usageFails) throw Error('Could not inspect Local History because a linked folder was found.');
            return { snapshot_count: 6, size_bytes: 4096 };
          },
          list_local_history: async (_id, filePath) => {
            if (filePath === note.path) return { path: filePath, current_version: note.version, entries: [historyEntry] };
            if (filePath === otherNote.path) return { path: filePath, current_version: otherNote.version, entries: [otherEntry] };
            throw Error('Unexpected history path.');
          },
          get_local_history_snapshot: async (_id, filePath, snapshotId) => {
            if (snapshotId !== historyEntry.id) throw Error('History version was not found.');
            if (filePath === note.path) return { ...historyEntry, content: oldText, has_bom: false };
            if (filePath === otherNote.path) return { ...otherEntry, content: otherOldText, has_bom: false };
            throw Error('Unexpected history path.');
          },
          restore_local_history_snapshot: async (_id, filePath, snapshotId, expectedVersion) => {
            const selectedNote = filePath === note.path ? note : filePath === otherNote.path ? otherNote : null;
            const selectedEntry = filePath === note.path ? historyEntry : filePath === otherNote.path ? otherEntry : null;
            if (!selectedNote || snapshotId !== selectedEntry.id || expectedVersion !== selectedNote.version) {
              throw Error('File changed on disk since the history list was opened.');
            }
            if (window.historyTest.holdNextRestore) {
              window.historyTest.holdNextRestore = false;
              window.historyTest.restorePending = true;
              await new Promise((resolve) => { window.historyTest.releaseRestore = resolve; });
            }
            window.historyTest.restoreCalls.push({ filePath, snapshotId, expectedVersion });
            window.historyTest.preservedContent = selectedNote.content;
            selectedNote.content = filePath === note.path ? oldText : otherOldText;
            selectedNote.version = filePath === note.path ? 'history-v5' : 'other-v3';
            return { ...selectedNote };
          },
          copy_local_history_snapshot: async (_id, filePath, snapshotId, targetPath) => {
            if (filePath !== note.path || snapshotId !== historyEntry.id) {
              throw Error('History version was not found.');
            }
            if (targetPath.includes('..') || targetPath.includes('\\')) {
              throw Error('File must stay inside the workspace.');
            }
            if (targetPath === 'existing.md') throw Error('A file or folder already exists at existing.md');
            window.historyTest.copyCalls.push({ filePath, snapshotId, targetPath });
            return { path: targetPath, version: 'copy-v1', size_bytes: new TextEncoder().encode(oldText).length };
          },
          search_workspace: async () => ({ items: [], truncated: false, error: null }),
          search_workspace_content: async () => ({ results: [], truncated: false, cancelled: false, error: null }),
          cancel_workspace_content_search: async () => {},
          finish_close: async () => {},
        },
      };
    });

    await page.goto(baseUrl);
    await page.locator('.workspace-picker > summary').click();
    await page.getByRole('button', { name: 'test', exact: true }).click();
    await page.getByRole('button', { name: 'history.md', exact: true }).waitFor();
    await page.getByRole('button', { name: 'history.md', exact: true }).click();
    const editor = page.locator('.note-panel[data-note-path="history.md"]:not(.inactive) .cm-content').first();
    await editor.waitFor();

    async function openHistory(filePath = 'history.md') {
      await page.keyboard.press('Control+Shift+p');
      const dropdown = page.locator('.cmd-search-dropdown');
      await dropdown.waitFor();
      await page.locator('.top-bar-center .cmd-search-input').fill('>open local history');
      await dropdown.locator('.cmd-palette-item', { hasText: 'Open Local History' }).waitFor();
      await page.keyboard.press('Enter');
      return page.getByRole('dialog', { name: `Local History for ${filePath}` });
    }

    const dialog = await openHistory();
    await dialog.getByRole('heading', { name: 'Saved versions' }).waitFor();
    await dialog.getByText(/Older saved version/).waitFor();
    assert.deepEqual(await page.evaluate(() => window.historyTest.usageCalls), [],
      'Opening a per-file history dialog must not scan workspace history usage automatically.');
    await dialog.getByRole('button', { name: 'Show workspace usage' }).click();
    await dialog.getByRole('status').getByText('6 snapshots · 4.0 KB in this workspace').waitFor();
    assert.deepEqual(await page.evaluate(() => window.historyTest.usageCalls), ['history-workspace'],
      'Workspace usage is requested only after the user asks for it.');
    await dialog.getByRole('button', { name: 'Hide workspace usage' }).click();
    await dialog.getByRole('button', { name: 'Show workspace usage' }).click();
    await dialog.getByText('6 snapshots · 4.0 KB in this workspace').waitFor();
    assert.deepEqual(await page.evaluate(() => window.historyTest.usageCalls), ['history-workspace'],
      'Reopening already loaded usage does not repeat the scan.');

    const restoreButton = dialog.getByRole('button', { name: 'Restore this version' });
    assert.equal(await restoreButton.isDisabled(), false,
      'A clean file with a matching saved version can be restored without first opening a comparison.');

    await restoreButton.click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => window.historyTest.preservedContent), await page.evaluate(() => window.historyTest.currentText),
      'The restore call must preserve the current saved content before replacing it.');
    assert.equal(await page.evaluate(() => window.historyTest.restoreCalls.length), 1);
    await page.waitForFunction(() => window.historyTest.note.content === window.historyTest.oldText);
    assert.equal(await editor.evaluate((content) => {
      let tile = content.cmTile || null;
      while (tile && tile.parent) tile = tile.parent;
      return tile.view.state.doc.toString();
    }), await page.evaluate(() => window.historyTest.oldText), 'The editor must reload the restored bytes.');

    const staleDialog = await openHistory();
    await staleDialog.getByRole('button', { name: 'Compare with current edits' }).click();
    const staleDiff = page.locator('.diff-dialog[role="dialog"]');
    await staleDiff.getByText('Original text.', { exact: true }).waitFor();
    await staleDiff.getByRole('button', { name: 'Close comparison' }).click();
    await page.evaluate(() => {
      window.historyTest.note.content = '# External update\n\nExternal text.\n';
      window.historyTest.note.version = 'history-v4';
    });
    await staleDialog.getByRole('button', { name: 'Restore this version' }).click();
    await staleDialog.getByRole('alert').waitFor();
    await page.waitForFunction(() => {
      const content = document.querySelector('.note-panel[data-note-path="history.md"]:not(.inactive) .cm-content');
      let tile = content?.cmTile || null;
      while (tile && tile.parent) tile = tile.parent;
      return tile?.view.state.doc.toString().includes('External text.') ?? false;
    });
    assert.equal(await staleDialog.getByRole('button', { name: 'Restore this version' }).isDisabled(), false,
      'After a stale restore fails, the refreshed clean editor can be restored after explicit confirmation.');
    assert.equal(await staleDialog.locator('.history-warning').count(), 0,
      'The editor should be rechecked after the version conflict rather than left stale.');
    await staleDialog.getByRole('button', { name: 'Close Local History' }).click();

    await page.getByRole('button', { name: 'other.md', exact: true }).click();
    const otherEditor = page.locator('.note-panel[data-note-path="other.md"]:not(.inactive) .cm-content').first();
    await otherEditor.waitFor();
    await page.getByRole('button', { name: 'history.md', exact: true }).click();
    const pendingDialog = await openHistory('history.md');
    await pendingDialog.getByRole('button', { name: 'Compare with current edits' }).click();
    await page.locator('.diff-dialog[role="dialog"]').waitFor();
    await page.locator('.diff-dialog[role="dialog"]').getByRole('button', { name: 'Close comparison' }).click();
    await page.evaluate(() => { window.historyTest.holdNextRestore = true; });
    await pendingDialog.getByRole('button', { name: 'Restore this version' }).click();
    await page.waitForFunction(() => window.historyTest.restorePending);
    await pendingDialog.getByRole('button', { name: 'Close Local History' }).click();
    await page.getByRole('button', { name: 'other.md', exact: true }).click();
    const reopenedDialog = await openHistory('other.md');
    await reopenedDialog.getByRole('heading', { name: 'Saved versions' }).waitFor();
    await page.evaluate(() => window.historyTest.releaseRestore?.());
    await page.waitForFunction(() => window.historyTest.note.content === window.historyTest.oldText);
    await reopenedDialog.waitFor({ state: 'visible' });
    assert.equal(await page.evaluate(() => window.historyTest.otherNote.content),
      await page.evaluate(() => window.historyTest.otherCurrentText),
      'A restore completing after another note opens must not replace that note.');
    await reopenedDialog.getByRole('button', { name: 'Close Local History' }).click();

    await page.getByRole('button', { name: 'history.md', exact: true }).click();
    await editor.evaluate((content) => {
      let tile = content.cmTile || null;
      while (tile && tile.parent) tile = tile.parent;
      const view = tile.view;
      view.dispatch({ changes: { from: view.state.doc.length, insert: 'unsaved edit' }, userEvent: 'input.type' });
    });
    const dirtyDialog = await openHistory();
    await dirtyDialog.getByText(/unsaved edits/).waitFor();
    assert.equal(await dirtyDialog.getByRole('button', { name: 'Restore this version' }).isDisabled(), true,
      'Unsaved editor changes must block a Local History restore.');
    assert.equal(await dirtyDialog.getByRole('button', { name: 'Compare with current edits' }).isDisabled(), false,
      'Compare must stay available when restore is blocked.');
    const dirtyTextBeforeCopy = await editor.evaluate((content) => {
      let tile = content.cmTile || null;
      while (tile && tile.parent) tile = tile.parent;
      return tile.view.state.doc.toString();
    });
    const fileBeforeCopy = await page.evaluate(() => window.historyTest.note.content);
    const restoreCallsBeforeCopy = await page.evaluate(() => window.historyTest.restoreCalls.length);
    await dirtyDialog.getByRole('button', { name: 'Restore as copy' }).click();
    const copyInput = dirtyDialog.getByLabel('Copy target path inside this workspace');
    await copyInput.waitFor();
    assert.match(await copyInput.inputValue(), /^history \(restored .+\)\.md$/,
      'The copy form should suggest a same-folder path with the original extension.');
    await copyInput.fill('existing.md');
    await dirtyDialog.getByRole('button', { name: 'Create copy' }).click();
    await dirtyDialog.getByRole('alert').getByText(/already exists/).waitFor();
    assert.equal(await page.evaluate(() => window.historyTest.copyCalls.length), 0,
      'A collision must be reported without recording a copy operation.');
    await copyInput.fill('history-restored.md');
    await dirtyDialog.getByRole('button', { name: 'Create copy' }).click();
    await dirtyDialog.getByRole('status').getByText(/current file and edits were not changed/).waitFor();
    const selectedHistoryId = await page.evaluate(() => window.historyTest.historyEntry.id);
    assert.deepEqual(await page.evaluate(() => window.historyTest.copyCalls), [{
      filePath: 'history.md',
      snapshotId: selectedHistoryId,
      targetPath: 'history-restored.md',
    }]);
    assert.equal(await page.evaluate(() => window.historyTest.note.content), fileBeforeCopy,
      'Restore as copy must not replace the currently saved file.');
    assert.equal(await editor.evaluate((content) => {
      let tile = content.cmTile || null;
      while (tile && tile.parent) tile = tile.parent;
      return tile.view.state.doc.toString();
    }), dirtyTextBeforeCopy, 'Restore as copy must leave the editor document and draft unchanged.');
    assert.equal(await page.evaluate(() => window.historyTest.restoreCalls.length), restoreCallsBeforeCopy,
      'Restore as copy must not invoke the in-place restore operation.');
    assert.deepEqual(await page.evaluate(() => window.historyTest.treeRefreshCalls), [null],
      'The file tree should refresh after the copy is created.');
    assert.equal(await dirtyDialog.isVisible(), true, 'Creating a copy should leave the original history dialog open.');
    await dirtyDialog.getByRole('button', { name: 'Close Local History' }).click();

    await page.evaluate(() => { window.historyTest.usageFails = true; });
    const usageErrorDialog = await openHistory();
    assert.deepEqual(await page.evaluate(() => window.historyTest.usageCalls), ['history-workspace'],
      'Opening a new history dialog still must not start a usage scan.');
    await usageErrorDialog.getByRole('button', { name: 'Show workspace usage' }).click();
    await usageErrorDialog.getByRole('alert').getByText(/linked folder was found/).waitFor();
    assert.deepEqual(await page.evaluate(() => window.historyTest.usageCalls), ['history-workspace', 'history-workspace'],
      'The user-visible error follows the single on-demand scan.');
    await page.evaluate(() => { window.historyTest.usageFails = false; });
    await usageErrorDialog.getByRole('button', { name: 'Retry workspace usage' }).click();
    await usageErrorDialog.getByRole('status').getByText('6 snapshots · 4.0 KB in this workspace').waitFor();
    assert.deepEqual(await page.evaluate(() => window.historyTest.usageCalls), [
      'history-workspace', 'history-workspace', 'history-workspace',
    ], 'An explicit retry performs one new usage request.');
    await usageErrorDialog.getByRole('button', { name: 'Close Local History' }).click();

    assert.deepEqual(pageErrors, [], 'The page should not report runtime errors.');
    console.log('headless Local History checks passed');
  } finally {
    if (browser) await browser.close();
    vite.kill();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
