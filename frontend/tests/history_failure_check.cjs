const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { withVitePage } = require('./helpers/playwrightHarness.cjs');

const screenshotDir = path.resolve(__dirname, '../../tmp/dec30-history-ux');
fs.mkdirSync(screenshotDir, { recursive: true });

(async () => {
  await withVitePage(async ({ page, baseUrl }) => {
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error));

    await page.addInitScript(() => {
      const state = new EventTarget();
      const note = { path: 'note.md', content: 'Initial text', version: 'v1', has_bom: false };
      const autosaveEnabled = sessionStorage.getItem('histUxAutosave') === '1';
      const settings = {
        workspaces: ['test'],
        blocked_extensions: [],
        editor: { autosave: autosaveEnabled, auto_reload: true, reload_notice: true },
      };
      const wsSettings = {
        automatic_link_update: true,
        link_update_scope: 'skip_hidden',
        new_notes_folder: '.',
        default_note_mode: 'source',
        deletion_mode: 'recycle_bin',
        appearance: {
          theme: 'warm-charcoal',
          surface_mode: 'seamless',
          page_width: '96ch',
          fonts: { ui: ['system-ui'], body: ['serif'], monospace: ['monospace'] },
          font_sizes: { ui: 13, body: 15, monospace: 13 },
          font_weights: { ui: 400, body: 400, monospace: 400 },
          file_icons: { set: 'minimal', extensions: {} },
        },
      };
      const treeSnapshot = {
        workspace_id: 'ws-hist',
        revision: 1,
        watcher_error: null,
        directories: [{
          workspace_id: 'ws-hist',
          path: '',
          items: [{ name: 'note.md', is_directory: false, modified_time: null }],
          loading: false,
          stale: false,
          error: null,
        }],
      };
      window.histUx = {
        note,
        settings,
        wsSettings,
        saveCalls: [],
        draftCalls: [],
        failMode: 'none', // 'none' | 'history_disk_full' | 'history_path_long' | 'workspace_write' | 'conflict'
        setTheme(theme) {
          wsSettings.appearance.theme = theme;
          document.documentElement.dataset.theme = theme;
        },
      };
      window.pywebview = {
        state,
        api: {
          get_settings: async () => structuredClone(settings),
          set_editor_preference: async (name, value) => {
            settings.editor[name] = value;
          },
          get_workspace_settings: async () => structuredClone(wsSettings),
          open_workspace: async () => treeSnapshot,
          get_tree: async () => treeSnapshot,
          refresh_tree: async () => treeSnapshot,
          set_directory_visible: async () => treeSnapshot,
          set_tree_sort: async () => treeSnapshot,
          set_open_files: async () => {},
          set_open_notes: async () => {},
          check_session_paths: async (_id, paths) => paths,
          get_session: async () => null,
          save_session: async () => {},
          get_drafts: async () => [],
          list_draft_paths: async () => [],
          save_draft: async (_id, filePath, text, version) => {
            const rev = `draft-${window.histUx.draftCalls.length + 1}`;
            window.histUx.draftCalls.push({ filePath, text, version, rev });
            return rev;
          },
          discard_draft: async () => {},
          read_note: async () => ({ ...note }),
          save_note: async (_id, filePath, content, version, hasBom, source, skipHistory) => {
            window.histUx.saveCalls.push({ filePath, content, version, source, skipHistory: Boolean(skipHistory) });
            if (window.histUx.failMode === 'history_disk_full') {
              const payload = JSON.stringify({
                category: 'disk_full',
                operation: 'stage_snapshot',
                error_code: 'winerror=112',
                path: 'C:\\Users\\alice\\pynepad\\history\\abcd1234\\ef567890',
                message: 'There is not enough space on the disk.',
              });
              throw new Error(`Could not save local history for ${filePath}: the disk is full [pynepad-history-error:${payload}]`);
            }
            if (window.histUx.failMode === 'history_path_long') {
              const payload = JSON.stringify({
                category: 'path_too_long',
                operation: 'create_directory',
                error_code: 'winerror=206',
                path: 'C:\\Users\\very-long-profile\\pynepad\\history\\abcd1234\\ef567890',
                message: 'The filename or extension is too long.',
              });
              throw new Error(`Could not save local history for ${filePath}: path is too long [pynepad-history-error:${payload}]`);
            }
            if (window.histUx.failMode === 'workspace_write') {
              throw new Error('Permission denied writing note');
            }
            if (window.histUx.failMode === 'conflict') {
              note.content = 'External disk update';
              note.version = 'v-ext';
              throw new Error('Note changed on disk');
            }
            note.content = content;
            note.version = `v-${window.histUx.saveCalls.length + 1}`;
            return { path: filePath, content, version: note.version, has_bom: Boolean(hasBom) };
          },
          get_index_status: async () => ({ state: 'ready', total: 1, indexed: 1, updated_at: 0, error: null }),
          get_backlinks: async () => [],
          get_outgoing_links: async () => [],
          get_unresolved_links: async () => [],
          media_url: async () => '',
          file_read_url: async () => '',
          get_graph_url: async () => '',
          get_graph_layout_url: async () => '',
          finish_close: async () => {},
        },
      };
    });

    page.setDefaultTimeout(10000);
    await page.setViewportSize({ width: 1200, height: 760 });
    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await page.locator('.workspace-picker > summary').click();
    await page.getByRole('button', { name: 'test', exact: true }).click();
    await page.getByRole('button', { name: 'note.md', exact: true }).waitFor();
    await page.getByRole('button', { name: 'note.md', exact: true }).click();
    await page.locator('.cm-content').waitFor({ state: 'visible' });

    // 1. Manual save history failure shows Retry, Save without history, Cancel, and Show details.
    await page.evaluate(() => { window.histUx.failMode = 'history_disk_full'; });
    await page.locator('.cm-content').click();
    await page.keyboard.type(' + edit1');
    await page.getByRole('button', { name: 'Save', exact: true }).click();

    const alert = page.locator('.note-history-error');
    await alert.waitFor({ state: 'visible' });
    assert.equal(await alert.getAttribute('data-history-source'), 'manual');
    assert.equal(await alert.getAttribute('data-history-category'), 'disk_full');
    assert.equal(await alert.getByRole('button', { name: 'Retry' }).count(), 1);
    assert.equal(await alert.getByRole('button', { name: 'Save without history' }).count(), 1);
    assert.equal(await alert.getByRole('button', { name: 'Cancel' }).count(), 1);

    // Toggle Show details and capture screenshots at normal/narrow & dark/light.
    await alert.getByRole('button', { name: 'Show details' }).click();
    await alert.locator('.note-history-details').waitFor({ state: 'visible' });
    const detailsText = await alert.locator('.note-history-details').innerText();
    assert.match(detailsText, /stage_snapshot/);
    assert.match(detailsText, /winerror=112/);
    assert.match(detailsText, /history\\abcd1234\\ef567890/);

    await page.screenshot({ path: path.join(screenshotDir, 'manual-history-error-dark-1200.png') });
    await page.evaluate(() => window.histUx.setTheme('warm-paper'));
    await page.screenshot({ path: path.join(screenshotDir, 'manual-history-error-light-1200.png') });
    await page.setViewportSize({ width: 520, height: 640 });
    await page.screenshot({ path: path.join(screenshotDir, 'manual-history-error-light-520.png') });
    await page.evaluate(() => window.histUx.setTheme('warm-charcoal'));
    await page.screenshot({ path: path.join(screenshotDir, 'manual-history-error-dark-520.png') });
    await page.setViewportSize({ width: 1200, height: 760 });

    // 2. Manual "Save without history" bypasses once; next save records history normally.
    await page.evaluate(() => { window.histUx.failMode = 'none'; });
    await alert.getByRole('button', { name: 'Save without history' }).click();
    await alert.waitFor({ state: 'hidden' });
    let calls = await page.evaluate(() => window.histUx.saveCalls);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].skipHistory, false);
    assert.equal(calls[1].skipHistory, true);

    await page.locator('.cm-content').click();
    await page.keyboard.type(' + edit2');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.waitForFunction(() => window.histUx.saveCalls.length === 3);
    calls = await page.evaluate(() => window.histUx.saveCalls);
    assert.equal(calls[2].skipHistory, false, 'Next save after bypass must capture history normally');

    // 3. Workspace write failure NEVER shows Save without history.
    await page.evaluate(() => { window.histUx.failMode = 'workspace_write'; });
    await page.locator('.cm-content').click();
    await page.keyboard.type(' + wsfail');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.locator('.note-error').waitFor({ state: 'visible' });
    assert.equal(await page.locator('.note-history-error').count(), 0);
    assert.equal(await page.getByRole('button', { name: 'Save without history' }).count(), 0);

    // 4. Conflict NEVER shows Save without history.
    await page.evaluate(() => { window.histUx.failMode = 'conflict'; });
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.locator('.note-conflict').first().waitFor({ state: 'visible' });
    assert.equal(await page.locator('.note-history-error').count(), 0);
    assert.equal(await page.getByRole('button', { name: 'Save without history' }).count(), 0);
    // Recover from conflict cleanly.
    await page.evaluate(() => { window.histUx.failMode = 'none'; });
    await page.getByRole('button', { name: 'Load disk version' }).click();

    // 5. Autosave history failure pauses retries, keeps editing/drafts working, and never shows bypass.
    await page.evaluate(() => {
      sessionStorage.setItem('histUxAutosave', '1');
    });
    await page.reload({ waitUntil: 'networkidle' });
    await page.evaluate(() => {
      window.histUx.failMode = 'history_path_long';
      window.histUx.saveCalls = [];
      window.histUx.draftCalls = [];
    });
    await page.locator('.workspace-picker > summary').click();
    await page.getByRole('button', { name: 'test', exact: true }).click();
    await page.getByRole('button', { name: 'note.md', exact: true }).waitFor();
    await page.getByRole('button', { name: 'note.md', exact: true }).click();
    await page.locator('.cm-content').waitFor({ state: 'visible' });
    await page.locator('.cm-content').click();
    await page.keyboard.type(' auto1');
    await alert.waitFor({ state: 'visible' });
    assert.equal(await alert.getAttribute('data-history-source'), 'autosave');
    assert.equal(await alert.getAttribute('data-history-category'), 'path_too_long');
    assert.equal(await alert.getByRole('button', { name: 'Save without history' }).count(), 0);
    assert.match(await alert.innerText(), /Autosave is paused/i);

    const savesAfterFirstFailure = await page.evaluate(() => window.histUx.saveCalls.length);
    const draftsBeforeMoreEdits = await page.evaluate(() => window.histUx.draftCalls.length);
    await page.keyboard.type(' auto2');
    await page.waitForTimeout(1400);
    const savesAfterMoreEdits = await page.evaluate(() => window.histUx.saveCalls.length);
    const draftsAfterMoreEdits = await page.evaluate(() => window.histUx.draftCalls.length);
    assert.equal(savesAfterMoreEdits, savesAfterFirstFailure, 'Repeated edits must not auto-retry while paused');
    assert.ok(draftsAfterMoreEdits > draftsBeforeMoreEdits, 'Draft recovery must continue while autosave is paused');

    // Cancel dismisses banner without saving or bypassing history; repeated edits still do not retry.
    await alert.getByRole('button', { name: 'Cancel' }).click();
    await alert.waitFor({ state: 'hidden' });
    await page.keyboard.type(' auto3');
    await page.waitForTimeout(1400);
    assert.equal(
      await page.evaluate(() => window.histUx.saveCalls.length),
      savesAfterFirstFailure,
      'Cancel must not resume autosave retries on repeated edits',
    );

    // Explicit manual save with working history succeeds and captures history normally.
    await page.evaluate(() => { window.histUx.failMode = 'none'; });
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.waitForFunction((n) => window.histUx.saveCalls.length === n, savesAfterFirstFailure + 1);
    const lastCall = await page.evaluate(() => window.histUx.saveCalls.at(-1));
    assert.equal(lastCall.skipHistory, false);
    assert.equal(lastCall.source, 'manual');

    assert.deepEqual(pageErrors, []);
    console.log('history_failure_check: OK');
  });
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
