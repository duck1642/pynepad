const assert = require('node:assert/strict');
const { withVitePage } = require('./helpers/playwrightHarness.cjs');

(async () => {
  await withVitePage(async ({ page, baseUrl }) => {
    const pageErrors = [];
    page.on('pageerror', (error) => pageErrors.push(error));

    await page.addInitScript(() => {
      const state = new EventTarget();
      const files = new Map([
        ['sample.md', { content: '# Heading\n\nBody text', version: 'v1', has_bom: false }],
      ]);
      const calls = { saveNote: [], saveText: [], moves: [], drafts: [] };
      const settings = {
        workspaces: ['test'],
        blocked_extensions: [],
        editor: { autosave: false, auto_reload: true, reload_notice: true },
      };
      const wsSettings = {
        automatic_link_update: false,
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
      const makeSnapshot = () => ({
        workspace_id: 'ws-ext',
        revision: calls.moves.length + 1,
        watcher_error: null,
        directories: [{
          workspace_id: 'ws-ext',
          path: '',
          items: Array.from(files.keys()).map((name) => ({ name, is_directory: false, modified_time: null })),
          loading: false,
          stale: false,
          error: null,
        }],
      });
      window.extTest = { calls, files };
      window.pywebview = {
        state,
        api: {
          get_settings: async () => structuredClone(settings),
          get_workspace_settings: async () => structuredClone(wsSettings),
          open_workspace: async () => makeSnapshot(),
          get_tree: async () => makeSnapshot(),
          refresh_tree: async () => makeSnapshot(),
          set_directory_visible: async () => makeSnapshot(),
          set_tree_sort: async () => makeSnapshot(),
          set_open_files: async () => {},
          set_open_notes: async () => {},
          check_session_paths: async (_id, paths) => paths.filter((p) => files.has(p)),
          get_session: async () => null,
          save_session: async () => {},
          get_drafts: async () => [],
          list_draft_paths: async () => [],
          save_draft: async (_id, path, text, version) => {
            calls.drafts.push({ op: 'save', path, text, version });
            return `d-${calls.drafts.length}`;
          },
          discard_draft: async (_id, path, revision) => {
            calls.drafts.push({ op: 'discard', path, revision });
          },
          read_note: async (_id, filePath) => {
            if (!filePath.toLowerCase().endsWith('.md')) throw new Error('Note must be markdown');
            const f = files.get(filePath);
            if (!f) throw new Error(`Missing note: ${filePath}`);
            return { path: filePath, ...f };
          },
          save_note: async (_id, filePath, content, version, hasBom) => {
            if (!filePath.toLowerCase().endsWith('.md')) throw new Error('Note must be markdown');
            calls.saveNote.push({ filePath, content, version });
            const next = { content, version: `n-${calls.saveNote.length + 1}`, has_bom: Boolean(hasBom) };
            files.set(filePath, next);
            return { path: filePath, ...next };
          },
          read_text_file: async (_id, filePath) => {
            const f = files.get(filePath);
            if (!f) throw new Error(`Missing text file: ${filePath}`);
            return { ok: true, path: filePath, size_bytes: f.content.length, ...f };
          },
          save_text_file: async (_id, filePath, content, version, hasBom) => {
            calls.saveText.push({ filePath, content, version });
            const next = { content, version: `t-${calls.saveText.length + 1}`, has_bom: Boolean(hasBom) };
            files.set(filePath, next);
            return { path: filePath, ...next };
          },
          list_plan_notes: async () => [],
          read_plan_notes: async () => ({ notes: [], next_index: 0 }),
          plan_link_targets_batch: async () => [],
          commit_move: async (_id, source, destination) => {
            if (window.failNextMove) {
              window.failNextMove = false;
              throw new Error('injected move failure');
            }
            calls.moves.push({ source, destination });
            const data = files.get(source);
            files.delete(source);
            files.set(destination, data);
            return { destination, updated: [], failures: [], history_failures: [] };
          },
          get_index_status: async () => ({ state: 'ready', total: files.size, indexed: files.size, updated_at: 0, error: null }),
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
    await page.setViewportSize({ width: 1100, height: 700 });
    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await page.locator('.workspace-picker > summary').click();
    await page.getByRole('button', { name: 'test', exact: true }).click();
    await page.getByRole('button', { name: 'sample.md', exact: true }).waitFor();
    await page.getByRole('button', { name: 'sample.md', exact: true }).click();
    await page.locator('.note-panel[data-editor-kind="markdown"][data-note-path="sample.md"]').waitFor();

    const submitRename = async (value) => {
      const dialog = page.locator('.input-prompt-dialog[role="dialog"]');
      await dialog.waitFor();
      await dialog.locator('.input-prompt-field').fill(value);
      await dialog.locator('.input-prompt-field').press('Enter');
      await dialog.waitFor({ state: 'detached' });
    };

    // Rename sample.md -> sample.txt via tree context menu.
    await page.getByRole('button', { name: 'sample.md', exact: true }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Rename' }).click();
    await submitRename('sample.txt');

    try {
      await page.locator('.note-panel[data-editor-kind="text"][data-note-path="sample.txt"]').waitFor();
    } catch (e) {
      const diag = await page.evaluate(() => ({
        calls: window.extTest.calls,
        files: Array.from(window.extTest.files.keys()),
        panels: Array.from(document.querySelectorAll('.note-panel')).map((el) => ({
          kind: el.getAttribute('data-editor-kind'),
          path: el.getAttribute('data-note-path'),
        })),
        status: document.body.innerText.slice(0, 600),
      }));
      console.error('DIAG:', JSON.stringify(diag, null, 2), 'pageErrors:', pageErrors);
      throw e;
    }
    await page.locator('.cm-content').click();
    await page.keyboard.type(' + txt');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.waitForFunction(() => window.extTest.calls.saveText.length === 1);
    assert.equal(await page.evaluate(() => window.extTest.calls.saveText[0].filePath), 'sample.txt');
    assert.equal(await page.evaluate(() => window.extTest.calls.saveNote.length), 0);

    // Rename sample.txt -> sample.md via tree context menu.
    await page.getByRole('button', { name: 'sample.txt', exact: true }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Rename' }).click();
    await submitRename('sample.md');

    await page.locator('.note-panel[data-editor-kind="markdown"][data-note-path="sample.md"]').waitFor();
    await page.locator('.cm-content').click();
    await page.keyboard.type(' + md');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.waitForFunction(() => window.extTest.calls.saveNote.length === 1);
    assert.equal(await page.evaluate(() => window.extTest.calls.saveNote[0].filePath), 'sample.md');

    // Dirty .md -> .txt rename WITHOUT saving first: no movePrompt, buffer/draft/dirty/undo preserved!
    await page.locator('.cm-content').click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type(' UNSAVED_MD');
    await page.waitForTimeout(80);
    assert.equal(await page.getByRole('button', { name: 'Save', exact: true }).isDisabled(), false);
    const prevSaveNoteCount = await page.evaluate(() => window.extTest.calls.saveNote.length);

    // Failed move keeps buffer, dirty state, and original tab untouched.
    await page.evaluate(() => { window.failNextMove = true; });
    await page.getByRole('button', { name: 'sample.md', exact: true }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Rename' }).click();
    await submitRename('sample.txt');
    await page.locator('.workspace-message[role="alert"]').waitFor();
    await page.locator('.note-panel[data-editor-kind="markdown"][data-note-path="sample.md"]').waitFor();
    assert.ok((await page.locator('.cm-content').innerText()).includes('UNSAVED_MD'));

    // Successful dirty .md -> .txt rename skips movePrompt and transfers buffer + draft + undo.
    await page.getByRole('button', { name: 'sample.md', exact: true }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Rename' }).click();
    await submitRename('sample.txt');
    assert.equal(await page.locator('.move-prompt-dialog').count(), 0, 'Dirty extension rename must not force Save via movePrompt');
    await page.locator('.note-panel[data-editor-kind="text"][data-note-path="sample.txt"]').waitFor();
    assert.equal(await page.evaluate(() => window.extTest.calls.saveNote.length), prevSaveNoteCount, 'Must not save before rename');
    assert.ok((await page.locator('.cm-content').innerText()).includes('UNSAVED_MD'), 'Unsaved text must survive extension swap');
    assert.equal(await page.getByRole('button', { name: 'Save', exact: true }).isDisabled(), false, 'Dirty state must survive extension swap');
    await page.waitForFunction(() => window.extTest.calls.drafts.some((d) => d.op === 'save' && d.path === 'sample.txt' && d.text.includes('UNSAVED_MD')));
    // Undo works across the component swap!
    await page.locator('.cm-content').click();
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(80);
    assert.equal((await page.locator('.cm-content').innerText()).includes('UNSAVED_MD'), false, 'Undo history must transfer across swap');
    await page.keyboard.press('Control+y');
    await page.waitForTimeout(80);
    assert.ok((await page.locator('.cm-content').innerText()).includes('UNSAVED_MD'), 'Redo history must transfer across swap');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.waitForFunction(() => window.extTest.calls.saveText.some((c) => c.filePath === 'sample.txt' && c.content.includes('UNSAVED_MD')));

    // Dirty .txt -> .md rename WITHOUT saving first preserves buffer & undo too.
    await page.locator('.cm-content').click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type(' UNSAVED_TXT');
    const prevSaveTextCount = await page.evaluate(() => window.extTest.calls.saveText.length);
    await page.getByRole('button', { name: 'sample.txt', exact: true }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Rename' }).click();
    await submitRename('sample.md');
    assert.equal(await page.locator('.move-prompt-dialog').count(), 0);
    await page.locator('.note-panel[data-editor-kind="markdown"][data-note-path="sample.md"]').waitFor();
    assert.equal(await page.evaluate(() => window.extTest.calls.saveText.length), prevSaveTextCount);
    assert.ok((await page.locator('.cm-content').innerText()).includes('UNSAVED_TXT'));
    await page.locator('.cm-content').click();
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(80);
    assert.equal((await page.locator('.cm-content').innerText()).includes('UNSAVED_TXT'), false);

    assert.deepEqual(pageErrors, []);
    console.log('rename_extension_check: OK');
  });
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
