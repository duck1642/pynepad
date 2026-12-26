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
      const savedNotes = sessionStorage.getItem('__sr_notes');
      const savedSessions = sessionStorage.getItem('__sr_sessions');
      const savedDrafts = sessionStorage.getItem('__sr_drafts');
      const notes = new Map(savedNotes ? JSON.parse(savedNotes) : [
        ['alpha.md', { content: '# Alpha\n', version: '1', has_bom: false }],
        ['beta.md', { content: '# Beta\n', version: '1', has_bom: false }],
        ['gamma.md', { content: '# Gamma\n', version: '1', has_bom: false }],
      ]);
      const textFiles = new Map([
        ['helper.py', { ok: true, content: 'print("helper")\n', version: '1', has_bom: false, size_bytes: 16 }],
      ]);
      const sessions = new Map(savedSessions ? JSON.parse(savedSessions) : [
        ['w-test', {
          panes: {
            left: { paths: ['alpha.md', 'helper.py', 'missing.md', 'beta.md'], activePath: 'beta.md' },
            right: { paths: ['alpha.md', 'gamma.md'], activePath: 'alpha.md' },
          },
          splitOpen: true,
          focusedPane: 'right',
          splitRatio: 0.67,
        }],
      ]);
      const drafts = new Map(savedDrafts ? JSON.parse(savedDrafts) : [
        ['orphan.md', { path: 'orphan.md', text: 'unsaved orphan', version: '1', revision: 'orphan', savedAt: Date.now() }],
      ]);
      window.persistStateForReload = () => {
        sessionStorage.setItem('__sr_notes', JSON.stringify([...notes.entries()]));
        sessionStorage.setItem('__sr_sessions', JSON.stringify([...sessions.entries()]));
        sessionStorage.setItem('__sr_drafts', JSON.stringify([...drafts.entries()]));
      };
      window.clearPersistedReloadState = () => {
        sessionStorage.removeItem('__sr_notes');
        sessionStorage.removeItem('__sr_sessions');
        sessionStorage.removeItem('__sr_drafts');
      };
      const directories = [
        { name: 'alpha.md', is_directory: false, modified_time: null },
        { name: 'beta.md', is_directory: false, modified_time: null },
        { name: 'gamma.md', is_directory: false, modified_time: null },
        { name: 'helper.py', is_directory: false, modified_time: null },
      ];
      let revision = 0;
      window.sessionSaveCalls = [];
      window.helperReadCount = 0;
      window.alphaReadCount = 0;
      window.didFinishClose = false;
      window.failDraftDiscard = false;
      window.draftWrites = [];
      window.draftTexts = {};
      window.saveNoteCalls = [];
      window.setMockDiskNote = (notePath, content, version) => {
        notes.set(notePath, { content, version, has_bom: false });
      };
      window.getMockDiskNote = (notePath) => notes.get(notePath) ?? null;
      const snap = (id) => ({
        workspace_id: id,
        revision: ++revision,
        watcher_error: null,
        directories: [{
          workspace_id: id,
          path: '',
          items: [...directories],
          loading: false,
          stale: false,
          error: null,
        }],
      });
      const appearance = {
        theme: 'warm-charcoal',
        surface_mode: 'seamless',
        page_width: '96ch',
        fonts: { ui: ['system-ui'], body: ['serif'], monospace: ['monospace'] },
        font_sizes: { ui: 14, body: 16, monospace: 14 },
        font_weights: { ui: 400, body: 400, monospace: 400 },
        file_icons: { set: 'minimal', extensions: {} },
      };
      window.pywebview = {
        state,
        api: {
          get_settings: async () => ({
            workspaces: ['test', 'other'],
            blocked_extensions: [],
            editor: { autosave: false, auto_reload: true, reload_notice: true },
          }),
          get_workspace_settings: async (workspace) => ({
            automatic_link_update: true,
            new_notes_folder: '.',
            default_note_mode: workspace === 'test' ? 'source' : 'live',
            deletion_mode: 'recycle_bin',
            appearance,
          }),
          open_workspace: async (path) => snap(`w-${path}`),
          get_tree: async (id) => snap(id),
          refresh_tree: async (id) => snap(id),
          set_open_files: async () => {},
          check_session_paths: async (_id, paths) => paths.filter((p) => notes.has(p) || textFiles.has(p)),
          get_session: async (id) => sessions.get(id) ?? null,
          save_session: async (id, session) => {
            const saved = JSON.parse(JSON.stringify(session));
            window.sessionSaveCalls.push({ id, session: saved });
            sessions.set(id, saved);
          },
          get_drafts: async (_id, notePath) => [...drafts.values()].filter(draft => draft.path === notePath),
          get_draft: async (id, notePath) => id === 'w-test' ? drafts.get(notePath) ?? null : null,
          list_draft_paths: async (id) => id === 'w-test' ? [...drafts.keys()] : [],
          save_draft: async (_id, notePath, text, version) => {
            const revision = crypto.randomUUID();
            drafts.set(notePath, { path: notePath, text, version, revision, savedAt: Date.now() });
            window.draftWrites.push(notePath);
            window.draftTexts[notePath] = text;
            return revision;
          },
          discard_draft: async (_id, notePath, revision) => {
            if (window.failDraftDiscard && notePath === 'alpha.md') throw Error('Draft could not be removed');
            if (drafts.get(notePath)?.revision === revision) drafts.delete(notePath);
          },
          finish_close: async () => { window.didFinishClose = true; },
          read_note: async (_id, notePath) => {
            if (notePath === 'alpha.md') window.alphaReadCount += 1;
            const entry = notes.get(notePath);
            if (!entry) throw Error(`Missing: ${notePath}`);
            return { path: notePath, ...entry };
          },
          read_text_file: async (_id, notePath) => {
            window.helperReadCount += notePath === 'helper.py' ? 1 : 0;
            return { path: notePath, ...textFiles.get(notePath) };
          },
          save_note: async (_id, notePath, content) => {
            window.saveNoteCalls.push({ notePath, content });
            const nextVersion = String(Number(notes.get(notePath)?.version ?? '1') + 1);
            notes.set(notePath, { content, version: nextVersion, has_bom: false });
            return { path: notePath, content, version: nextVersion, has_bom: false };
          },
          save_text_file: async (_id, notePath, content) => ({ path: notePath, content, version: '2', has_bom: false }),
        },
      };
    });

    await page.goto(baseUrl);
    await page.locator('.workspace-picker > summary').click();
    await page.getByRole('button', { name: 'test', exact: true }).click();

    const leftTabs = page.locator('.document-tabs[data-pane="left"] .document-tab-select');
    const rightTabs = page.locator('.document-tabs[data-pane="right"] .document-tab-select');
    await leftTabs.filter({ hasText: 'beta.md' }).waitFor();
    await rightTabs.filter({ hasText: 'gamma.md' }).waitFor();
    // Left pane is wide (inline Source button visible); right pane at 0.67 splitRatio is compact (~232px, Source moves into More menu).
    const betaPanel = page.locator('.note-panel[data-note-path="beta.md"]');
    const gammaPanel = page.locator('.note-panel[data-note-path="gamma.md"]');
    await betaPanel.locator('.note-content:not(.live-preview) .cm-content').waitFor();
    await gammaPanel.locator('.note-content:not(.live-preview) .cm-content').waitFor();
    await betaPanel.locator('.note-mode-group').getByRole('button', { name: 'Source', pressed: true }).waitFor();
    assert.equal(await gammaPanel.locator('.note-mode-group button[aria-label="Source"]').isVisible(), false, 'Narrow right pane should hide inline Source button.');
    assert.equal(await gammaPanel.locator('.note-mode-group button[aria-label="Source"]').getAttribute('aria-pressed'), 'true', 'gamma.md Source mode must remain selected in DOM.');
    await gammaPanel.locator('.note-more-menu > summary').click();
    const gammaCompactSource = gammaPanel.locator('.note-more-content button.note-more-compact-only', { hasText: 'Source' });
    await gammaCompactSource.waitFor();
    assert.equal(await gammaCompactSource.getAttribute('aria-pressed'), 'true', 'Compact More menu must show Source pressed for gamma.md.');
    await gammaPanel.locator('.note-more-menu > summary').click();
    assert.equal(await betaPanel.locator('.note-content.live-preview').count(), 0);
    assert.equal(await gammaPanel.locator('.note-content.live-preview').count(), 0);
    assert.deepEqual((await leftTabs.allTextContents()).map((text) => text.trim()), ['alpha.md', 'helper.py', 'beta.md']);
    assert.deepEqual((await rightTabs.allTextContents()).map((text) => text.trim()), ['gamma.md']);
    assert.equal(await leftTabs.filter({ hasText: 'beta.md' }).getAttribute('aria-selected'), 'true');
    assert.equal(await rightTabs.filter({ hasText: 'gamma.md' }).getAttribute('aria-selected'), 'true');
    assert.equal(await page.getByRole('separator', { name: 'Resize split view' }).getAttribute('aria-valuenow'), '67');
    // Lazy-mount check: inactive tabs must NOT be mounted or read from disk at session restore.
    assert.equal(await page.locator('.note-panel[data-note-path="alpha.md"]').count(), 0, 'Inactive tab alpha.md should not mount on restore.');
    assert.equal(await page.locator('.text-editor-panel[data-note-path="helper.py"]').count(), 0, 'Inactive tab helper.py should not mount on restore.');
    assert.equal(await page.evaluate(() => window.alphaReadCount), 0, 'Inactive tab alpha.md should not be read on restore.');
    assert.equal(await page.evaluate(() => window.helperReadCount), 0, 'Inactive tab helper.py should not be read on restore.');

    await page.getByRole('button', { name: 'Review drafts (1)' }).click();
    const recoveryDialog = page.locator('.recovery-dialog');
    await recoveryDialog.getByRole('button', { name: 'orphan.md' }).click();
    assert.equal(await recoveryDialog.locator('#recovery-text').inputValue(), 'unsaved orphan', 'Orphan draft text must be readable without recreating the file.');
    assert.equal(await page.evaluate(() => window.getMockDiskNote('orphan.md')), null, 'Orphan note must stay absent on disk.');
    page.once('dialog', (dialog) => dialog.accept());
    await recoveryDialog.getByRole('button', { name: 'Discard draft' }).click();
    await recoveryDialog.waitFor({ state: 'hidden' });

    await page.locator('.status-bar').getByText('gamma.md', { exact: true }).waitFor();
    await leftTabs.filter({ hasText: 'alpha.md' }).click();
    await page.locator('.note-panel[data-note-path="alpha.md"]').waitFor();
    assert.equal(await page.evaluate(() => window.alphaReadCount), 1, 'Clicking inactive tab alpha.md should read it once.');
    await leftTabs.filter({ hasText: 'helper.py' }).click();
    await page.locator('.text-editor-panel[data-note-path="helper.py"]').waitFor();
    assert.equal(await page.evaluate(() => window.helperReadCount), 1, 'Clicking inactive tab helper.py should read it once.');
    await leftTabs.filter({ hasText: 'alpha.md' }).click();
    await page.waitForFunction(() => window.sessionSaveCalls.some((call) => call.id === 'w-test'));
    await page.waitForFunction(() => window.sessionSaveCalls.some((call) => call.id === 'w-test' && call.session.panes.left.activePath === 'alpha.md'));
    const saved = await page.evaluate(() => window.sessionSaveCalls.filter((call) => call.id === 'w-test').at(-1));
    assert.deepEqual(saved.session.panes.left.paths, ['alpha.md', 'helper.py', 'beta.md']);
    assert.deepEqual(saved.session.panes.right.paths, ['gamma.md']);
    assert.equal(saved.session.splitOpen, true);
    assert.equal(saved.session.focusedPane, 'left');
    assert.equal(saved.session.splitRatio, 0.67);
    assert.ok(!JSON.stringify(saved.session).includes('tab-'), 'Persisted session paths must not contain runtime tab keys.');

    await page.locator('.workspace-picker > summary').click();
    await page.getByRole('button', { name: 'other', exact: true }).click();
    await page.locator('.workspace-picker > summary').click();
    await page.getByRole('button', { name: 'test', exact: true }).click();
    await leftTabs.filter({ hasText: 'alpha.md' }).waitFor();
    assert.deepEqual((await leftTabs.allTextContents()).map((text) => text.trim()), ['alpha.md', 'helper.py', 'beta.md']);
    assert.deepEqual((await rightTabs.allTextContents()).map((text) => text.trim()), ['gamma.md']);
    assert.equal(await leftTabs.filter({ hasText: 'alpha.md' }).getAttribute('aria-selected'), 'true');
    assert.equal(await page.getByRole('separator', { name: 'Resize split view' }).getAttribute('aria-valuenow'), '67');

    const alphaEditor = page.locator('.pane-editor-slot[data-pane="left"] .note-panel[data-note-path="alpha.md"] .cm-content');
    await alphaEditor.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('unsaved');
    await page.waitForFunction(() => window.draftWrites.includes('alpha.md'));
    const gammaEditor = page.locator('.pane-editor-slot[data-pane="right"] .note-panel[data-note-path="gamma.md"] .cm-content');
    await gammaEditor.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('also unsaved');
    await page.waitForFunction(() => window.draftWrites.includes('gamma.md'));
    const savesBeforeCancel = await page.evaluate(() => window.sessionSaveCalls.length);
    await page.evaluate(() => window.pywebview.state.dispatchEvent(new CustomEvent('change', { detail: { key: 'close_request' } })));
    const closeDialog = page.locator('.bulk-close-dialog').filter({ hasText: 'Close open tabs?' });
    await closeDialog.waitFor();
    await closeDialog.getByRole('button', { name: 'Cancel' }).click();
    await closeDialog.waitFor({ state: 'detached' });
    await page.waitForFunction((previousCount) => window.sessionSaveCalls.length > previousCount, savesBeforeCancel);
    const afterCancel = await page.evaluate(() => window.sessionSaveCalls.filter((call) => call.id === 'w-test').at(-1));
    assert.deepEqual(afterCancel.session.panes.left.paths, ['alpha.md', 'helper.py', 'beta.md']);
    assert.deepEqual(afterCancel.session.panes.right.paths, ['gamma.md']);
    assert.equal(await page.evaluate(() => window.didFinishClose), false, 'Cancel must keep the app open.');

    await page.evaluate(() => window.pywebview.state.dispatchEvent(new CustomEvent('change', { detail: { key: 'close_request' } })));
    await closeDialog.waitFor();
    await page.evaluate(() => { window.failDraftDiscard = true; });
    await closeDialog.getByRole('button', { name: 'Discard all' }).click();
    await closeDialog.getByText('Some recovery drafts could not be discarded. Open tabs were kept.').waitFor();
    assert.equal(await page.evaluate(() => window.didFinishClose), false);
    assert.equal(await leftTabs.filter({ hasText: 'alpha.md' }).count(), 1);
    assert.equal(await rightTabs.filter({ hasText: 'gamma.md' }).count(), 1);
    const gammaDraft = await page.evaluate(() => window.pywebview.api.get_draft('w-test', 'gamma.md'));
    assert.match(gammaDraft?.text ?? '', /also unsaved/);

    await page.evaluate(() => { window.failDraftDiscard = false; });
    await closeDialog.getByRole('button', { name: 'Discard all' }).click();
    await page.waitForFunction(() => window.didFinishClose === true);
    const beforeTeardown = await page.evaluate(() => window.sessionSaveCalls.filter((call) => call.id === 'w-test').at(-1));
    assert.deepEqual(beforeTeardown.session.panes.left.paths, ['alpha.md', 'helper.py', 'beta.md']);
    assert.deepEqual(beforeTeardown.session.panes.right.paths, ['gamma.md']);

    // Reopen fresh page (simulating restart after unexpected exit) for pane-transfer & version-mismatch draft recovery
    await page.evaluate(() => window.clearPersistedReloadState());
    await page.goto(baseUrl);
    await page.locator('.workspace-picker > summary').click();
    await page.getByRole('button', { name: 'test', exact: true }).click();
    await leftTabs.filter({ hasText: 'beta.md' }).waitFor();
    await leftTabs.filter({ hasText: 'beta.md' }).click();
    const betaLeftEditor = page.locator('.pane-editor-slot[data-pane="left"] .note-panel[data-note-path="beta.md"] .cm-content');
    await betaLeftEditor.click();
    await page.keyboard.press('Control+End');
    await page.keyboard.type('moved-draft');
    await page.waitForFunction(() => (window.draftTexts['beta.md'] || '').includes('moved-draft'));
    const persistedBeta = await page.evaluate(() => window.pywebview.api.get_draft('w-test', 'beta.md'));
    assert.match(persistedBeta?.text ?? '', /moved-draft/);

    await leftTabs.filter({ hasText: 'beta.md' }).click({ button: 'right' });
    await page.locator('.context-menu').getByRole('menuitem', { name: 'Move to right pane', exact: true }).click();
    await rightTabs.filter({ hasText: 'beta.md' }).waitFor();
    await page.waitForFunction(() => window.sessionSaveCalls.some((call) => call.id === 'w-test' && call.session.panes.right.paths.includes('beta.md')));

    // Persist mock backend state and hard-reload (simulating unexpected exit without clean close/save)
    await page.evaluate(() => window.persistStateForReload());
    await page.reload();
    await page.locator('.workspace-picker > summary').click();
    await page.getByRole('button', { name: 'test', exact: true }).click();
    await rightTabs.filter({ hasText: 'beta.md' }).waitFor();
    const betaRightPanel = page.locator('.pane-editor-slot[data-pane="right"] .note-panel[data-note-path="beta.md"]');
    await betaRightPanel.locator('.cm-content').waitFor();
    assert.equal((await betaRightPanel.locator('.cm-content').innerText()).trim(), persistedBeta.text.trim(), 'Recovered draft must match last persisted text in target pane.');
    assert.equal(await page.evaluate(() => window.saveNoteCalls.length), 0, 'Recovering a matching draft must never write to disk automatically.');
    assert.equal(await page.evaluate(() => window.getMockDiskNote('beta.md')?.content), '# Beta\n', 'Original disk file must stay unchanged.');

    // Version-mismatched draft recovery stays behind explicit Open draft prompt and keeps disk untouched
    await page.evaluate(() => {
      window.setMockDiskNote('beta.md', '# Beta on disk\n', '2');
      window.persistStateForReload();
    });
    await page.reload();
    await page.locator('.workspace-picker > summary').click();
    await page.getByRole('button', { name: 'test', exact: true }).click();
    await rightTabs.filter({ hasText: 'beta.md' }).waitFor();
    await betaRightPanel.getByText('A recovery draft is available. The note on disk has changed.').waitFor();
    assert.equal((await betaRightPanel.locator('.cm-content').innerText()).trim(), '# Beta on disk', 'Disk version shows before user opens mismatched draft.');
    await betaRightPanel.getByRole('button', { name: 'Open draft', exact: true }).click();
    assert.equal((await betaRightPanel.locator('.cm-content').innerText()).trim(), persistedBeta.text.trim(), 'Opening mismatched draft restores draft text.');
    await betaRightPanel.getByRole('button', { name: 'Overwrite with editor version', exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.saveNoteCalls.length), 0, 'Opening mismatched draft must not save to disk automatically.');
    assert.equal(await page.evaluate(() => window.getMockDiskNote('beta.md')?.content), '# Beta on disk\n', 'Disk file must remain unchanged until explicit save.');
    // Two distinct snapshots of a single open file must be selectable.
    await page.evaluate(() => {
      window.persistStateForReload();
      const drafts = JSON.parse(sessionStorage.getItem('__sr_drafts'));
      drafts.push(['other-beta', { path: 'beta.md', text: 'another process', version: '2', revision: 'independent', savedAt: Date.now() }]);
      sessionStorage.setItem('__sr_drafts', JSON.stringify(drafts));
    });
    await page.reload();
    await page.locator('.workspace-picker > summary').click();
    await page.getByRole('button', { name: 'test', exact: true }).click();
    await betaRightPanel.getByRole('button', { name: 'Review versions (2)' }).click();
    const versions = page.getByRole('dialog', { name: 'Recovery versions' });
    await versions.getByLabel('Draft version').selectOption({ index: 1 });
    assert.equal(await versions.getByLabel('Draft preview').inputValue(), 'another process');
    await versions.getByRole('button', { name: 'Open draft' }).click();
    assert.equal((await betaRightPanel.locator('.cm-content').innerText()).trim(), 'another process');
    assert.equal(await page.evaluate(() => window.saveNoteCalls.length), 0);
    await betaRightPanel.getByRole('button', { name: 'Review versions (2)' }).click();
    assert.equal(await versions.getByLabel('Draft preview').inputValue(), persistedBeta.text);
    page.once('dialog', dialog => dialog.accept());
    await versions.getByRole('button', { name: 'Discard draft' }).click();
    await page.waitForFunction(async () => (await window.pywebview.api.get_drafts('w-test', 'beta.md')).length === 1);
    assert.equal(await versions.getByLabel('Draft preview').inputValue(), 'another process');
    await page.evaluate(() => window.clearPersistedReloadState());

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.map((error) => error.message).join('; ')}`);
    console.log('headless session recovery checks passed');
  } finally {
    if (browser) await browser.close();
    vite.kill();
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
