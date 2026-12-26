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
      const notes = new Map([
        ['alpha.md', { content: '# Alpha\n\nword\n', version: '1', has_bom: false }],
        ['beta.md', { content: '# Beta\n\nSecond note.\n', version: '1', has_bom: false }],
        ['diff.md', { content: '# Diff fixture\n\n' + Array.from({ length: 140 }, (_, index) => 'Stable line ' + (index + 1)).join('\n') + '\n', version: '1', has_bom: false }],
      ]);
      window.updateNoteOnDisk = (path, content) => {
        const note = notes.get(path);
        if (note) notes.set(path, { ...note, content, version: String(Number(note.version) + 1) });
      };
      const treeSnapshot = {
        workspace_id: 'w',
        revision: 1,
        watcher_error: null,
        directories: [{
          workspace_id: 'w',
          path: '',
          items: [
            { name: 'alpha.md', is_directory: false, modified_time: null },
            { name: 'beta.md', is_directory: false, modified_time: null },
            { name: 'diff.md', is_directory: false, modified_time: null },
          ],
          loading: false,
          stale: false,
          error: null,
        }],
      };
      window.shortcutSaveCalls = [];
      let shortcutOverrides = {};
      window.pywebview = {
        state: new EventTarget(),
        api: {
          get_settings: async () => ({
            workspaces: ['test'],
            blocked_extensions: [],
            shortcuts: shortcutOverrides,
            editor: { autosave: false, auto_reload: true, reload_notice: true },
          }),
          set_shortcuts: async (next) => {
            shortcutOverrides = { ...next };
            window.shortcutSaveCalls.push({ ...next });
            return { ...shortcutOverrides };
          },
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
          refresh_tree: async () => treeSnapshot,
          set_open_files: async () => {},
          read_note: async (_id, p) => ({ path: p, ...notes.get(p) }),
          save_note: async (_id, p, content, expected, hasBom = false) => {
            const note = notes.get(p);
            if (!note || note.version !== expected) throw new Error('File changed on disk since preview');
            const result = { path: p, content, version: String(Number(note.version) + 1), has_bom: hasBom };
            notes.set(p, result);
            return result;
          },
          search_workspace: async () => ({ items: [], truncated: false, error: null }),
          search_workspace_content: async () => ({ results: [], truncated: false, cancelled: false, error: null }),
          cancel_workspace_content_search: async () => {},
        },
      };
    });

    await page.goto(baseUrl);
    await page.locator('.workspace-picker > summary').click();
    await page.getByRole('button', { name: 'test', exact: true }).click();
    await page.getByRole('button', { name: 'alpha.md', exact: true }).waitFor();

    // 1. Ctrl+K outside editor does NOT open CommandSearch; Ctrl+P does.
    await page.keyboard.press('Control+k');
    await page.waitForTimeout(100);
    assert.equal(await page.locator('.cmd-search-dropdown').count(), 0);
    await page.keyboard.press('Control+p');
    const dropdown = page.locator('.cmd-search-dropdown');
    await dropdown.waitFor();
    assert.equal(await page.locator('.cmd-mode-label').innerText(), 'Files');
    await page.keyboard.press('Escape');
    await dropdown.waitFor({ state: 'detached' });

    // Open alpha.md (defaults to Live).
    await page.getByRole('button', { name: 'alpha.md', exact: true }).click();
    const alphaPanel = page.locator('.note-panel[data-note-path="alpha.md"]:not(.inactive)');
    await alphaPanel.waitFor();
    await alphaPanel.getByRole('button', { name: 'Live', exact: true, pressed: true }).waitFor();

    // 2. Ctrl+Shift+E toggles Live <-> Source; Ctrl+Shift+M toggles Read and restores previous edit mode.
    await page.keyboard.press('Control+Shift+e');
    await alphaPanel.getByRole('button', { name: 'Source', exact: true, pressed: true }).waitFor();
    await page.keyboard.press('Control+Shift+m');
    await alphaPanel.getByRole('button', { name: 'Read', exact: true, pressed: true }).waitFor();
    await page.keyboard.press('Control+Shift+m');
    await alphaPanel.getByRole('button', { name: 'Source', exact: true, pressed: true }).waitFor();
    await page.keyboard.press('Control+Shift+e');
    await alphaPanel.getByRole('button', { name: 'Live', exact: true, pressed: true }).waitFor();

    // 3. CodeMirror shortcuts Ctrl+B, Ctrl+E, and Ctrl+K inside editor still work without conflicts.
    await alphaPanel.locator('.cm-content').click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\nhello');
    await page.keyboard.press('Shift+Home');
    await page.keyboard.press('Control+b');
    await page.waitForFunction(() => document.querySelector('.note-panel:not(.inactive) .cm-content')?.textContent?.includes('**hello**'));
    await page.keyboard.press('Control+e');
    await page.waitForFunction(() => document.querySelector('.note-panel:not(.inactive) .cm-content')?.textContent?.includes('**`hello`**'));
    await page.keyboard.press('Control+End');
    await page.keyboard.type(' ');
    await page.keyboard.press('Control+k');
    await page.waitForFunction(() => document.querySelector('.note-panel:not(.inactive) .cm-content')?.textContent?.includes('[link](url)'));
    assert.equal(await dropdown.count(), 0);
    // Undo back to clean state so Ctrl+W closes without prompt.
    for (let i = 0; i < 6; i++) await page.keyboard.press('Control+z');
    await page.keyboard.press('Escape');

    // 4. Ctrl+Shift+F opens Content search ('?'); Ctrl+Shift+H opens Content search with Replace bar.
    await page.keyboard.press('Control+Shift+f');
    await dropdown.waitFor();
    await page.locator('.cmd-mode-label', { hasText: 'Content' }).waitFor();
    await page.keyboard.press('Escape');
    await dropdown.waitFor({ state: 'detached' });

    await page.keyboard.press('Control+Shift+h');
    await dropdown.waitFor();
    await page.locator('.cmd-mode-label', { hasText: 'Content' }).waitFor();
    await dropdown.getByLabel('Replace with', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    await dropdown.waitFor({ state: 'detached' });

    // 5. Ctrl+Shift+B toggles file tree; Ctrl+Shift+O toggles right sidebar.
    await page.keyboard.press('Control+Shift+b');
    await page.locator('.workspace-layout.files-hidden').waitFor();
    await page.keyboard.press('Control+Shift+b');
    await page.locator('.workspace-layout:not(.files-hidden)').waitFor();

    await page.keyboard.press('Control+Shift+o');
    await page.locator('.workspace-layout:not(.outline-open)').waitFor();
    await page.keyboard.press('Control+Shift+o');
    await page.locator('.workspace-layout.outline-open').waitFor();

    // 6. Ctrl+, toggles Settings modal.
    await page.keyboard.press('Control+,');
    await page.locator('.settings-modal[role="dialog"]').waitFor();
    await page.keyboard.press('Control+,');
    await page.locator('.settings-modal').waitFor({ state: 'detached' });

    // 7. Alt+ArrowLeft / Alt+ArrowRight navigates history between alpha.md and beta.md.
    await page.getByRole('button', { name: 'beta.md', exact: true }).click({ modifiers: ['Control'] });
    const betaPanel = page.locator('.note-panel[data-note-path="beta.md"]:not(.inactive)');
    await betaPanel.waitFor();
    await page.keyboard.press('Alt+ArrowLeft');
    await alphaPanel.waitFor();
    await page.keyboard.press('Alt+ArrowRight');
    await betaPanel.waitFor();

    // 8. Ctrl+W closes the active tab (beta.md).
    await page.keyboard.press('Control+w');
    await betaPanel.waitFor({ state: 'detached' });
    await alphaPanel.waitFor();

    // 9. Customize Quick search shortcut in Settings -> Application -> Keyboard shortcuts.
    await page.keyboard.press('Control+,');
    const settingsModal = page.locator('.settings-modal[role="dialog"]');
    await settingsModal.waitFor();
    await settingsModal.getByRole('tab', { name: 'Application' }).click();
    const editSearchBtn = settingsModal.getByRole('button', { name: 'Edit Quick search shortcut', exact: true });
    await editSearchBtn.waitFor();

    // Conflict detection when assigning Ctrl+S (used by Save file).
    await editSearchBtn.click();
    await editSearchBtn.press('Control+s');
    await settingsModal.locator('.shortcut-feedback[role="alert"]', { hasText: 'Save file' }).waitFor();

    // Rebind Quick search to Ctrl+Shift+L (since Ctrl+Shift+P is Command palette).
    await editSearchBtn.press('Control+Shift+l');
    await page.waitForFunction(() => window.shortcutSaveCalls.length === 1);
    assert.deepEqual(await page.evaluate(() => window.shortcutSaveCalls[0]), { search: 'Ctrl+Shift+L' });
    await page.keyboard.press('Escape');
    await settingsModal.waitFor({ state: 'detached' });

    await page.keyboard.press('Control+p');
    await page.waitForTimeout(100);
    assert.equal(await dropdown.count(), 0);
    await page.keyboard.press('Control+Shift+l');
    await dropdown.waitFor();
    await page.keyboard.press('Escape');
    await dropdown.waitFor({ state: 'detached' });

    // Reset Quick search back to default Ctrl+P.
    await page.keyboard.press('Control+,');
    await settingsModal.waitFor();
    await settingsModal.getByRole('tab', { name: 'Application' }).click();
    await settingsModal.getByRole('button', { name: 'Reset Quick search shortcut', exact: true }).click();
    await page.waitForFunction(() => window.shortcutSaveCalls.length === 2);
    assert.deepEqual(await page.evaluate(() => window.shortcutSaveCalls[1]), {});
    await page.keyboard.press('Escape');
    await settingsModal.waitFor({ state: 'detached' });

    // 10. Command Palette via Ctrl+Shift+P and '>' prefix.
    await page.keyboard.press('Control+Shift+p');
    await dropdown.waitFor();
    const searchInput = page.locator('.top-bar-center .cmd-search-input');
    assert.equal(await searchInput.inputValue(), '>');
    await page.keyboard.type('read');
    await dropdown.locator('.cmd-palette-item', { hasText: 'Toggle Read mode' }).waitFor();
    await page.keyboard.press('Enter');
    await dropdown.waitFor({ state: 'detached' });
    await alphaPanel.getByRole('button', { name: 'Read', exact: true, pressed: true }).waitFor();

    // Open via Ctrl+P and switch to commands by typing '>'.
    await page.keyboard.press('Control+p');
    await dropdown.waitFor();
    await searchInput.fill('>files panel');
    await dropdown.locator('.cmd-palette-item', { hasText: 'Toggle Files panel' }).waitFor();
    await page.keyboard.press('Enter');
    await dropdown.waitFor({ state: 'detached' });
    await page.locator('.workspace-layout.files-hidden').waitFor();

    // Restore file panel and test overlay command (Open Settings).
    await page.keyboard.press('Control+Shift+p');
    await dropdown.waitFor();
    await page.keyboard.type('open settings');
    await dropdown.locator('.cmd-palette-item', { hasText: 'Open Settings' }).waitFor();
    await page.keyboard.press('Enter');
    await settingsModal.waitFor();
    await page.keyboard.press('Escape');
    await settingsModal.waitFor({ state: 'detached' });

    // 11. Heading (#), Line (:), Backslash escape (\), and Backspace back to Files mode.
    await page.keyboard.press('Control+p');
    await dropdown.waitFor();
    await searchInput.fill('#');
    await page.locator('.cmd-mode-label', { hasText: 'Headings' }).waitFor();
    await dropdown.locator('.cmd-palette-item', { hasText: 'Alpha' }).waitFor();
    await searchInput.fill(':1');
    await page.locator('.cmd-mode-label', { hasText: 'Go to line' }).waitFor();
    await dropdown.locator('.cmd-palette-item', { hasText: 'Go to line 1' }).waitFor();
    await searchInput.fill('\\?foo');
    await page.locator('.cmd-mode-label', { hasText: 'Files (literal)' }).waitFor();
    await searchInput.fill('?');
    await page.locator('.cmd-mode-label', { hasText: 'Content' }).waitFor();
    await page.keyboard.press('Backspace');
    await dropdown.locator('.cmd-mode-hints').waitFor();
    await page.keyboard.press('Escape');
    await dropdown.waitFor({ state: 'detached' });

    // 12. Compare with saved version opens a read-only overlay and leaves the active editor intact.
    await alphaPanel.getByRole('button', { name: 'Live', exact: true }).click();
    await alphaPanel.getByRole('button', { name: 'Live', exact: true, pressed: true }).waitFor();
    const alphaEditor = alphaPanel.locator('.cm-content').first();
    await alphaEditor.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('\nDIFF_TEST_CURRENT');
    const editorSelectionBeforeDiff = await alphaEditor.evaluate((content) => {
      let tile = content.cmTile || null;
      while (tile && tile.parent) tile = tile.parent;
      return { anchor: tile.view.state.selection.main.anchor, head: tile.view.state.selection.main.head };
    });
    await page.keyboard.press('Control+Shift+p');
    await dropdown.waitFor();
    await searchInput.fill('>compare with saved version');
    const compareCommand = dropdown.locator('.cmd-palette-item', { hasText: 'Compare with saved version' });
    await compareCommand.waitFor();
    await page.keyboard.press('Enter');
    const diffDialog = page.getByRole('dialog', { name: 'alpha.md' });
    await diffDialog.waitFor();
    await diffDialog.getByText('Saved version', { exact: true }).waitFor();
    await diffDialog.getByText('Current edits', { exact: true }).waitFor();
    await diffDialog.getByText('DIFF_TEST_CURRENT', { exact: true }).waitFor();
    await diffDialog.getByRole('button', { name: 'Next change' }).click();
    await diffDialog.locator('[data-diff-change="0"].diff-active-change').waitFor();
    await diffDialog.screenshot({ path: path.resolve(__dirname, '../../tmp/diff-study/app-saved-unified.png') });
    await diffDialog.getByRole('button', { name: 'Side by Side' }).click();
    await diffDialog.screenshot({ path: path.resolve(__dirname, '../../tmp/diff-study/app-saved-side-by-side.png') });
    await diffDialog.getByRole('button', { name: 'Close comparison' }).focus();
    await page.keyboard.press('Tab');
    assert.equal(await diffDialog.evaluate((dialog) => dialog.contains(document.activeElement)), true, 'Tab focus should stay inside the modal');
    await page.keyboard.press('Shift+Tab');
    assert.equal(await diffDialog.evaluate((dialog) => dialog.contains(document.activeElement)), true, 'Shift+Tab focus should stay inside the modal');
    await page.keyboard.press('Escape');
    await diffDialog.waitFor({ state: 'hidden' });
    await page.waitForFunction(() => document.activeElement === document.querySelector('.top-bar-center .cmd-search-input'));
    assert.equal(await page.locator('.pane-editor-slot:not(.inactive) .cm-content').first().evaluate((content) => {
      let tile = content.cmTile || null;
      while (tile && tile.parent) tile = tile.parent;
      return tile.view.state.doc.toString().includes('DIFF_TEST_CURRENT');
    }), true, 'Diff close must preserve the edited editor document');
    assert.deepEqual(await alphaEditor.evaluate((content) => {
      let tile = content.cmTile || null;
      while (tile && tile.parent) tile = tile.parent;
      return { anchor: tile.view.state.selection.main.anchor, head: tile.view.state.selection.main.head };
    }), editorSelectionBeforeDiff, 'Diff open and close must preserve the editor selection');

    await page.keyboard.press('Control+Shift+p');
    await dropdown.waitFor();
    await searchInput.fill('>compare with saved version');
    await dropdown.locator('.cmd-palette-item', { hasText: 'Compare with saved version' }).waitFor();
    await page.keyboard.press('Enter');
    await diffDialog.waitFor({ state: 'visible' });
    assert.equal(await diffDialog.getByRole('button', { name: 'Side by Side' }).getAttribute('aria-pressed'), 'true',
      'Diff should remember the last layout after closing and reopening');
    await page.keyboard.press('Escape');
    await diffDialog.waitFor({ state: 'hidden' });
    await alphaEditor.click();
    await page.keyboard.press('Control+z');
    assert.equal(await page.locator('.pane-editor-slot:not(.inactive) .cm-content').first().evaluate((content) => {
      let tile = content.cmTile || null;
      while (tile && tile.parent) tile = tile.parent;
      return tile.view.state.doc.toString().includes('DIFF_TEST_CURRENT');
    }), false, 'Diff open and close must preserve the editor undo history');

    // 13. A real stale-save conflict compares local edits with the latest disk snapshot.
    const diffFixture = await page.evaluate(() => {
      const baseLines = Array.from({ length: 140 }, (_, index) => 'Stable line ' + (index + 1));
      const localLines = [...baseLines];
      localLines[2] = 'Local change near start';
      localLines[80] = 'Local change in middle';
      const diskLines = [...baseLines];
      diskLines[125] = 'External disk change';
      return { local: '# Diff fixture\n\n' + localLines.join('\n') + '\n', disk: '# Diff fixture\n\n' + diskLines.join('\n') + '\n' };
    });
    await alphaEditor.evaluate((content, local) => {
      let tile = content.cmTile || null;
      while (tile && tile.parent) tile = tile.parent;
      tile.view.dispatch({ changes: { from: 0, to: tile.view.state.doc.length, insert: local }, userEvent: 'input.type' });
    }, diffFixture.local);
    await page.evaluate((disk) => window.updateNoteOnDisk('alpha.md', disk), diffFixture.disk);
    await alphaEditor.click();
    await page.keyboard.press('Control+s');
    await alphaPanel.locator('[role="alert"]', { hasText: 'File changed externally' }).waitFor();
    await page.keyboard.press('Control+Shift+p');
    await dropdown.waitFor();
    await searchInput.fill('>compare with disk version');
    await dropdown.locator('.cmd-palette-item', { hasText: 'Compare with disk version' }).waitFor();
    await page.keyboard.press('Enter');
    await diffDialog.waitFor({ state: 'visible' });
    await diffDialog.getByText('Disk version', { exact: true }).waitFor();
    await diffDialog.getByText('Current edits', { exact: true }).waitFor();
    await diffDialog.getByText('External disk change', { exact: true }).waitFor();
    await diffDialog.getByText('Local change near start', { exact: true }).waitFor();
    const activeChanges = diffDialog.locator('.diff-side-panes [data-diff-change]');
    assert.equal(await diffDialog.getByText('3 changes', { exact: true }).count(), 1);
    await diffDialog.getByRole('button', { name: 'Next change' }).click();
    await diffDialog.locator('[data-diff-change="0"].diff-active-change').first().waitFor();
    await diffDialog.getByRole('button', { name: 'Next change' }).click();
    await diffDialog.locator('[data-diff-change="1"].diff-active-change').first().waitFor();
    await diffDialog.getByRole('button', { name: 'Previous change' }).click();
    await diffDialog.locator('[data-diff-change="0"].diff-active-change').first().waitFor();
    assert.ok(await activeChanges.count() >= 6, 'side-by-side should render both panes for each changed line');
    await diffDialog.screenshot({ path: path.resolve(__dirname, '../../tmp/diff-study/app-disk-conflict-changes.png') });
    await diffDialog.press('Alt+ArrowDown');
    await diffDialog.locator('[data-diff-change="1"].diff-active-change').first().waitFor();
    await diffDialog.press('Alt+ArrowUp');
    await diffDialog.locator('[data-diff-change="0"].diff-active-change').first().waitFor();
    const diffPanes = diffDialog.locator('.diff-side-panes > .diff-rows');
    await diffPanes.nth(0).evaluate((pane) => { pane.scrollTop = 1100; pane.dispatchEvent(new Event('scroll')) });
    await page.waitForFunction(() => {
      const panes = document.querySelectorAll('.diff-side-panes > .diff-rows');
      return panes.length === 2 && Math.abs(panes[0].scrollTop - panes[1].scrollTop) < 1 && panes[1].scrollTop > 1000;
    });
    await diffDialog.screenshot({ path: path.resolve(__dirname, '../../tmp/diff-study/app-disk-conflict-side-by-side.png') });
    await page.keyboard.press('Escape');
    await diffDialog.waitFor({ state: 'hidden' });

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.map((e) => e.message).join('; ')}`);
    console.log('headless keyboard shortcut checks passed');
  } finally {
    if (browser) await browser.close();
    vite.kill();
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
