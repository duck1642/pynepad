const assert = require('node:assert/strict');
const { withVitePage } = require('./helpers/playwrightHarness.cjs');

async function installMockBridge(page, config) {
  await page.addInitScript((cfg) => {
    const state = new EventTarget();
    const notes = new Map(Object.entries(cfg.notes || {}));
    const sessions = new Map(Object.entries(cfg.sessions || {}));
    const workspaceSettings = cfg.workspaceSettings || {};
    const workspaceFiles = cfg.workspaceFiles || {};
    let revision = 0;

    window.__test = {
      sessionSaveCalls: [],
      openWorkspaceCalls: [],
      readNoteCalls: [],
      setOpenFilesCalls: [],
      removeWorkspaceCalls: [],
    };

    const appearance = {
      theme: 'warm-charcoal',
      surface_mode: 'seamless',
      page_width: '96ch',
      fonts: { ui: ['system-ui'], body: ['serif'], monospace: ['monospace'] },
      font_sizes: { ui: 14, body: 16, monospace: 14 },
      font_weights: { ui: 400, body: 400, monospace: 400 },
      file_icons: { set: 'minimal', extensions: {} },
    };

    const makeSnapshot = (workspacePath) => {
      const id = `w-${workspacePath}`;
      const files = workspaceFiles[workspacePath] || [];
      return {
        workspace_id: id,
        revision: ++revision,
        watcher_error: null,
        directories: [{
          workspace_id: id,
          path: '',
          items: files.map((name) => ({ name, is_directory: false, modified_time: null })),
          loading: false,
          stale: false,
          error: null,
        }],
      };
    };

    window.pywebview = {
      state,
      api: {
        ping: async () => 'pong',
        get_settings: async () => ({
          workspaces: cfg.workspaces || [],
          blocked_extensions: [],
          editor: { autosave: false, auto_reload: true, reload_notice: true },
        }),
        get_startup_mode: async () => cfg.startupMode || 'empty',
        get_workspace_settings: async (workspacePath) => ({
          automatic_link_update: true,
          new_notes_folder: '.',
          default_note_mode: 'source',
          deletion_mode: 'recycle_bin',
          appearance,
          ...(workspaceSettings[workspacePath] || {}),
        }),
        open_workspace: async (workspacePath) => {
          window.__test.openWorkspaceCalls.push(workspacePath);
          return makeSnapshot(workspacePath);
        },
        get_tree: async (id) => makeSnapshot(id.replace(/^w-/, '')),
        refresh_tree: async (id) => makeSnapshot(id.replace(/^w-/, '')),
        set_open_files: async (id, paths) => {
          window.__test.setOpenFilesCalls.push({ id, paths: [...paths] });
        },
        check_session_paths: async (id, paths) => {
          const ws = id.replace(/^w-/, '');
          return paths.filter((p) => notes.has(`${ws}:${p}`));
        },
        get_session: async (id) => sessions.get(id) ?? null,
        save_session: async (id, session) => {
          const saved = JSON.parse(JSON.stringify(session));
          window.__test.sessionSaveCalls.push({ id, session: saved });
          sessions.set(id, saved);
        },
        list_draft_paths: async () => [],
        get_drafts: async () => [],
        get_draft: async () => null,
        read_note: async (id, path) => {
          const ws = id.replace(/^w-/, '');
          window.__test.readNoteCalls.push({ id, path });
          const note = notes.get(`${ws}:${path}`);
          if (!note) throw new Error(`Note not found: ${path}`);
          return { path, content: note.content, version: note.version, has_bom: false };
        },
        read_text_file: async (id, path) => {
          const ws = id.replace(/^w-/, '');
          const note = notes.get(`${ws}:${path}`);
          if (!note) return { ok: false, path, reason: 'missing', message: 'File not found' };
          return { ok: true, path, content: note.content, version: note.version, has_bom: false, size_bytes: note.content.length };
        },
        save_note: async (id, path, content) => {
          const ws = id.replace(/^w-/, '');
          const version = String(Date.now());
          notes.set(`${ws}:${path}`, { content, version });
          return { path, version, has_bom: false };
        },
        remove_workspace: async (path) => {
          window.__test.removeWorkspaceCalls.push(path);
          return (cfg.workspaces || []).filter((w) => w !== path);
        },
        get_workspace_index_status: async () => ({ state: 'ready', note_count: 0, edge_count: 0, error: null }),
        get_backlinks: async () => [],
        get_outgoing_links: async () => [],
        get_unresolved_links: async () => [],
        get_graph_data: async () => ({ nodes: [], edges: [] }),
        list_templates: async () => [],
        media_url: async () => '',
        file_read_url: async () => '',
      },
    };
  }, config);
}

async function selectWorkspaceFromPicker(page, workspacePath) {
  await page.locator('.workspace-picker > summary').click();
  await page.locator('.workspace-picker-menu').getByRole('button', { name: workspacePath, exact: true }).click();
}

async function testEmptySessionValidHomepageAndQueueActions() {
  await withVitePage(async ({ page, baseUrl }) => {
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err));

    await installMockBridge(page, {
      workspaces: ['ws-home', 'ws-missing', 'ws-saved', 'ws-fast-a', 'ws-fast-b'],
      workspaceSettings: {
        'ws-home': { homepage: 'home.md' },
        'ws-missing': { homepage: 'does-not-exist.md' },
        'ws-saved': { homepage: 'home.md' },
        'ws-fast-a': { homepage: 'a.md' },
        'ws-fast-b': { homepage: 'b.md' },
      },
      workspaceFiles: {
        'ws-home': ['home.md', 'second.md'],
        'ws-missing': ['valid.md'],
        'ws-saved': ['home.md', 'saved.md'],
        'ws-fast-a': ['a.md'],
        'ws-fast-b': ['b.md'],
      },
      notes: {
        'ws-home:home.md': { content: '# Home Note\n', version: '1' },
        'ws-home:second.md': { content: '# Second Note\n', version: '1' },
        'ws-missing:valid.md': { content: '# Valid Note\n', version: '1' },
        'ws-saved:home.md': { content: '# Home Should Not Overwrite\n', version: '1' },
        'ws-saved:saved.md': { content: '# Saved Tab\n', version: '1' },
        'ws-fast-a:a.md': { content: '# Fast A\n', version: '1' },
        'ws-fast-b:b.md': { content: '# Fast B\n', version: '1' },
      },
      sessions: {
        'w-ws-saved': {
          panes: {
            left: { paths: ['saved.md'], activePath: 'saved.md' },
            right: { paths: [], activePath: null },
          },
          splitOpen: false,
          focusedPane: 'left',
          splitRatio: 0.5,
        },
      },
    });

    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await page.locator('.workspace-picker > summary').waitFor({ state: 'visible' });

    // 2a. Empty session + valid homepage: opens home.md without deadlocking
    await selectWorkspaceFromPicker(page, 'ws-home');
    await page.locator('.document-tab').filter({ hasText: 'home.md' }).waitFor({ state: 'visible', timeout: 5000 });
    await page.locator('.cm-content').first().waitFor({ state: 'visible', timeout: 5000 });
    assert.ok(
      (await page.locator('.cm-content').first().innerText()).includes('Home Note'),
      'Homepage content should render in editor',
    );

    // Second file open MUST execute (proves serializeTabAction queue is not deadlocked)
    await page.locator('.file-tree').getByText('second.md', { exact: true }).click();
    await page.locator('.document-tab').filter({ hasText: 'second.md' }).waitFor({ state: 'visible', timeout: 5000 });

    // Tab close MUST execute
    await page.locator('.document-tab').filter({ hasText: 'second.md' }).locator('button[aria-label*="Close"], .document-tab-close').first().click();
    await page.locator('.document-tab').filter({ hasText: 'second.md' }).waitFor({ state: 'detached', timeout: 5000 });

    // Session save MUST run (proves sessionPersistencePaused was restored in finally)
    await page.waitForFunction(() => window.__test.sessionSaveCalls.some((c) => c.id === 'w-ws-home'), null, { timeout: 5000 });

    // 2b. Empty session + missing homepage (.md): must NOT deadlock; second file open still works
    await selectWorkspaceFromPicker(page, 'ws-missing');
    await page.waitForFunction(() => window.__test.openWorkspaceCalls.includes('ws-missing'), null, { timeout: 5000 });
    await page.locator('.file-tree').getByText('valid.md', { exact: true }).waitFor({ state: 'visible', timeout: 5000 });
    await page.locator('.file-tree').getByText('valid.md', { exact: true }).click();
    await page.locator('.document-tab').filter({ hasText: 'valid.md' }).waitFor({ state: 'visible', timeout: 5000 });
    await page.locator('.cm-content').first().waitFor({ state: 'visible', timeout: 5000 });
    assert.ok(
      (await page.locator('.cm-content').first().innerText()).includes('Valid Note'),
      'Opening a valid note after missing homepage must succeed',
    );

    // 2c. Saved session + homepage: saved tab must NOT be overwritten by homepage
    await selectWorkspaceFromPicker(page, 'ws-saved');
    await page.locator('.document-tab').filter({ hasText: 'saved.md' }).waitFor({ state: 'visible', timeout: 5000 });
    await page.waitForTimeout(250);
    assert.equal(
      await page.locator('.document-tab').filter({ hasText: 'home.md' }).count(),
      0,
      'Homepage must not overwrite saved session tabs',
    );

    // 2d. Fast workspace switch: trigger ws-fast-a then ws-fast-b rapidly
    await page.locator('.workspace-picker > summary').click();
    await page.locator('.workspace-picker-menu').getByRole('button', { name: 'ws-fast-a', exact: true }).click();
    await page.waitForTimeout(10);
    await page.evaluate(() => {
      const picker = document.querySelector('.workspace-picker');
      if (picker) picker.open = true;
    });
    const fastBBtn = page.locator('.workspace-picker-menu').getByRole('button', { name: 'ws-fast-b', exact: true });
    if (await fastBBtn.isEnabled()) {
      await fastBBtn.click();
    } else {
      await page.locator('.document-tab').filter({ hasText: 'a.md' }).waitFor({ state: 'visible', timeout: 5000 });
      await selectWorkspaceFromPicker(page, 'ws-fast-b');
    }
    await page.locator('.document-tab').filter({ hasText: 'b.md' }).waitFor({ state: 'visible', timeout: 5000 });
    await page.waitForFunction(() => window.__test.sessionSaveCalls.some((c) => c.id === 'w-ws-fast-b'), null, { timeout: 5000 });

    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.map((e) => e.message).join('; ')}`);
  });
}

async function testAboutAndConfirmModalBlocking() {
  await withVitePage(async ({ page, baseUrl }) => {
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err));

    await installMockBridge(page, {
      workspaces: ['ws-modal'],
      workspaceSettings: {
        'ws-modal': { homepage: 'one.md' },
      },
      workspaceFiles: {
        'ws-modal': ['one.md', 'two.md'],
      },
      notes: {
        'ws-modal:one.md': { content: '# One\n', version: '1' },
        'ws-modal:two.md': { content: '# Two\n', version: '1' },
      },
    });

    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await page.locator('.workspace-picker > summary').waitFor({ state: 'visible' });
    await selectWorkspaceFromPicker(page, 'ws-modal');
    await page.locator('.document-tab').filter({ hasText: 'one.md' }).waitFor({ state: 'visible', timeout: 5000 });

    // Open two.md so nav history has a back entry (for Alt+Left check)
    await page.locator('.file-tree').getByText('two.md', { exact: true }).click();
    await page.locator('.document-tab').filter({ hasText: 'two.md' }).waitFor({ state: 'visible', timeout: 5000 });

    // 6a. Standalone About dialog opened from Help menu
    const helpSummary = page.locator('.top-bar-left > details > summary').filter({ hasText: 'Help' });
    await helpSummary.click();
    await page.locator('.app-menu-content').getByRole('button', { name: 'About Pynepad' }).click();
    await page.locator('.about-dialog[open]').waitFor({ state: 'visible', timeout: 5000 });

    // Background shortcuts MUST be blocked while About is open
    await page.keyboard.press('Control+,');
    await page.waitForTimeout(100);
    assert.equal(await page.locator('.settings-modal').count(), 0, 'Ctrl+, must be blocked while About is open');

    await page.keyboard.press('Control+p');
    await page.waitForTimeout(100);
    assert.equal(await page.locator('.command-search-panel, .search-results, [role="listbox"]').count(), 0, 'Ctrl+P must be blocked while About is open');

    await page.keyboard.press('Alt+ArrowLeft');
    await page.waitForTimeout(100);
    assert.equal(await page.locator('.document-tab.active').filter({ hasText: 'two.md' }).count(), 1, 'Alt+ArrowLeft must be blocked while About is open');

    // Escape closes About and restores focus to Help trigger
    await page.keyboard.press('Escape');
    await page.locator('.about-dialog[open]').waitFor({ state: 'detached', timeout: 5000 });
    await page.waitForTimeout(100);
    assert.equal(
      await helpSummary.evaluate((el) => document.activeElement === el),
      true,
      'Closing About with Escape should restore focus to Help trigger',
    );

    // 6b. Confirm opened from inside Settings (Workspaces -> Remove)
    await page.keyboard.press('Control+,');
    await page.locator('.settings-modal').waitFor({ state: 'visible', timeout: 5000 });
    await page.locator('.settings-scope-tab').last().click();
    await page.locator('.settings-toc-item').filter({ hasText: 'Workspaces' }).first().click();
    const removeBtn = page.locator('.settings-modal').getByRole('button', { name: /Remove/i }).first();
    await removeBtn.waitFor({ state: 'visible', timeout: 5000 });
    await removeBtn.click();
    await page.locator('.confirm-dialog[open]').waitFor({ state: 'visible', timeout: 5000 });

    // Background shortcuts MUST be blocked while Confirm is open inside Settings
    await page.keyboard.press('Control+,');
    await page.waitForTimeout(100);
    assert.equal(await page.locator('.settings-modal').count(), 1, 'Ctrl+, must NOT close Settings while Confirm is open');
    assert.equal(await page.locator('.confirm-dialog[open]').count(), 1, 'Confirm must remain open after Ctrl+,');

    await page.keyboard.press('Control+p');
    await page.waitForTimeout(100);
    assert.equal(await page.locator('.command-search-panel, .search-results, [role="listbox"]').count(), 0, 'Ctrl+P must be blocked while Confirm is open');

    // Escape closes Confirm ONLY; Settings stays open; focus returns to Remove button
    await page.keyboard.press('Escape');
    await page.locator('.confirm-dialog[open]').waitFor({ state: 'detached', timeout: 5000 });
    await page.waitForTimeout(100);
    assert.equal(await page.locator('.settings-modal').count(), 1, 'Escape on Confirm must NOT close underlying Settings');
    assert.equal(
      await removeBtn.evaluate((el) => document.activeElement === el),
      true,
      'Closing Confirm with Escape should restore focus to Remove button in Settings',
    );

    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.map((e) => e.message).join('; ')}`);
  });
}

(async () => {
  await testEmptySessionValidHomepageAndQueueActions();
  console.log('PASS: #2 homepage queue deadlock + missing homepage + saved session + fast switch');
  await testAboutAndConfirmModalBlocking();
  console.log('PASS: #6 About and Confirm modal shortcut blocking + Escape + focus restoration');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
