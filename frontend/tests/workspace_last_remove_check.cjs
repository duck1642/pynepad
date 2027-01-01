const assert = require('node:assert/strict');
const { withVitePage } = require('./helpers/playwrightHarness.cjs');

async function installMockApi(page, options = {}) {
  await page.addInitScript(({ initialWorkspaces, startupMode, lastWorkspace, includeGetLast }) => {
    const state = new EventTarget();
    let rev = 0;
    const workspaces = [...initialWorkspaces];
    let currentLast = lastWorkspace;
    const notesByWs = {
      A: new Map([['note-a.md', { content: '# Workspace A', version: '1' }]]),
      B: new Map([['note-b.md', { content: '# Workspace B', version: '1' }]]),
    };
    const itemsByWs = {
      A: [{ name: 'note-a.md', is_directory: false, modified_time: null }],
      B: [{ name: 'note-b.md', is_directory: false, modified_time: null }],
    };
    const snap = (ws) => ({
      workspace_id: `ws-${ws}`,
      revision: ++rev,
      watcher_error: null,
      directories: [{
        workspace_id: `ws-${ws}`,
        path: '',
        items: itemsByWs[ws] ?? [],
        loading: false,
        stale: false,
        error: null,
      }],
    });
    const wsFromId = (id) => id.replace(/^ws-/, '');
    window.mockState = {
      opened: [],
      removed: [],
      closedSessions: [],
      failNextRemove: false,
      activeWs: null,
      workspaces,
      setLastWorkspace: (v) => { currentLast = v; },
      addMockWorkspace: (p) => { if (!workspaces.includes(p)) workspaces.push(p); },
    };
    const api = {
      ping: async () => 'pong',
      get_settings: async () => ({
        workspaces: [...workspaces],
        last_workspace: currentLast,
        blocked_extensions: [],
        editor: { autosave: false, auto_reload: true, reload_notice: true },
      }),
      get_startup_mode: async () => startupMode,
      set_startup_mode: async (m) => m,
      set_editor_preference: async () => {},
      set_new_items_folder: async () => {},
      set_template_settings: async (_id, folder, dateFormat, timeFormat) => ({
        templates_folder: folder,
        template_date_format: dateFormat,
        template_time_format: timeFormat,
      }),
      list_templates: async () => [],
      read_template: async () => { throw Error('missing'); },
      media_url: async () => 'http://127.0.0.1:12345/image',
      get_workspace_settings: async () => ({
        automatic_link_update: true,
        new_notes_folder: '.',
        templates_folder: null,
        template_date_format: 'YYYY-MM-DD',
        template_time_format: 'HH:mm',
        default_note_mode: 'live',
        appearance: {
          theme: 'warm-charcoal',
          page_width: '74ch',
          fonts: { ui: ['system-ui'], body: ['serif'], monospace: ['monospace'] },
          font_sizes: { ui: 14, body: 16, monospace: 14 },
          theme_overrides: {},
          custom_themes: {},
          file_icons: { set: 'minimal', extensions: {} },
        },
      }),
      open_workspace: async (path) => {
        window.mockState.opened.push(path);
        window.mockState.activeWs = path;
        currentLast = path;
        return snap(path);
      },
      remove_workspace: async (path) => {
        if (window.mockState.failNextRemove) {
          window.mockState.failNextRemove = false;
          throw Error('settings write failed');
        }
        const idx = workspaces.indexOf(path);
        if (idx === -1) throw Error('Workspace is not registered');
        workspaces.splice(idx, 1);
        window.mockState.removed.push(path);
        if (currentLast === path) currentLast = null;
        if (window.mockState.activeWs === path) {
          window.mockState.closedSessions.push(path);
          window.mockState.activeWs = null;
        }
        return [...workspaces];
      },
      add_workspace: async (path) => {
        if (!workspaces.includes(path)) workspaces.push(path);
        return [...workspaces];
      },
      choose_workspace_directory: async () => null,
      get_tree: async (id) => snap(wsFromId(id)),
      refresh_tree: async (id) => snap(wsFromId(id)),
      set_directory_visible: async (id) => snap(wsFromId(id)),
      search_workspace: async () => ({ items: [], truncated: false, error: null }),
      set_open_notes: async () => {},
      get_session: async () => null,
      save_session: async () => {},
      read_note: async (id, p) => {
        const ws = wsFromId(id);
        const note = notesByWs[ws]?.get(p);
        if (!note) throw Error(`missing ${p}`);
        return { path: p, content: note.content, version: note.version };
      },
      save_note: async (id, p, content) => {
        const ws = wsFromId(id);
        const note = notesByWs[ws]?.get(p);
        if (!note) throw Error(`missing ${p}`);
        note.content = content;
        note.version = String(Number(note.version) + 1);
        return { path: p, content, version: note.version };
      },
      finish_close: async () => {},
    };
    if (includeGetLast) {
      api.get_last_workspace = async () => (
        currentLast && workspaces.includes(currentLast) ? currentLast : null
      );
      api.set_last_workspace = async (p) => {
        currentLast = p;
        return p;
      };
    }
    window.pywebview = { state, api };
  }, {
    initialWorkspaces: options.workspaces ?? ['A', 'B'],
    startupMode: options.startupMode ?? 'last',
    lastWorkspace: options.lastWorkspace ?? null,
    includeGetLast: options.includeGetLast ?? true,
  });
}

async function openSettingsWorkspaces(page) {
  await page.locator('summary[aria-label="Settings"]').click();
  await page.locator('button[aria-label="Open Settings"]').click();
  await page.getByRole('tab', { name: 'Application' }).click();
  await page.locator('button[aria-label^="Remove "]').first().waitFor();
}

async function run() {
  // #4a: startup_mode='last' opens last_workspace (A), not last item in list (B).
  await withVitePage(async ({ page, baseUrl }) => {
    page.setDefaultTimeout(6000);
    await installMockApi(page, { workspaces: ['A', 'B'], startupMode: 'last', lastWorkspace: 'A' });
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await page.locator('.workspace-picker > summary[title="A"]').waitFor();
    const opened = await page.evaluate(() => window.mockState.opened);
    const list = await page.evaluate(() => window.mockState.workspaces);
    assert.deepEqual(opened, ['A'], `Expected A to auto-open on startup_mode=last, got ${JSON.stringify(opened)}`);
    assert.deepEqual(list, ['A', 'B'], 'Workspace list order must not be reordered');
    console.log('#4a passed: startup_mode=last opens A instead of B');
  });

  // #4b: missing last_workspace (null) leaves picker usable with no crash.
  await withVitePage(async ({ page, baseUrl }) => {
    page.setDefaultTimeout(6000);
    await installMockApi(page, { workspaces: ['A', 'B'], startupMode: 'last', lastWorkspace: null });
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await page.locator('.workspace-picker > summary[title="Select workspace"]').waitFor();
    await page.waitForTimeout(200);
    assert.deepEqual(await page.evaluate(() => window.mockState.opened), []);
    await page.locator('.workspace-picker > summary').click();
    await page.locator('.workspace-option[aria-label="A"]').click();
    await page.locator('.workspace-picker > summary[title="A"]').waitFor();
    console.log('#4b passed: null last_workspace leaves picker usable');
  });

  // #4c: stale/removed last_workspace leaves picker usable with no crash.
  await withVitePage(async ({ page, baseUrl }) => {
    page.setDefaultTimeout(6000);
    await installMockApi(page, { workspaces: ['A', 'B'], startupMode: 'last', lastWorkspace: 'C' });
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await page.locator('.workspace-picker > summary[title="Select workspace"]').waitFor();
    await page.waitForTimeout(200);
    assert.deepEqual(await page.evaluate(() => window.mockState.opened), []);
    await page.locator('.workspace-picker > summary').click();
    await page.locator('.workspace-option[aria-label="B"]').click();
    await page.locator('.workspace-picker > summary[title="B"]').waitFor();
    console.log('#4c passed: stale last_workspace leaves picker usable');
  });

  // #4d: missing api.get_last_workspace does NOT blindly pick workspaces[workspaces.length - 1].
  await withVitePage(async ({ page, baseUrl }) => {
    page.setDefaultTimeout(6000);
    await installMockApi(page, {
      workspaces: ['A', 'B'],
      startupMode: 'last',
      lastWorkspace: 'A',
      includeGetLast: false,
    });
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await page.locator('.workspace-picker > summary[title="Select workspace"]').waitFor();
    await page.waitForTimeout(200);
    assert.deepEqual(await page.evaluate(() => window.mockState.opened), []);
    console.log('#4d passed: missing get_last_workspace falls back safely');
  });

  // #5: cancel remove, remove inactive, fail active remove, succeed active remove & open another.
  await withVitePage(async ({ page, baseUrl }) => {
    page.setDefaultTimeout(6000);
    await installMockApi(page, { workspaces: ['A', 'B'], startupMode: 'last', lastWorkspace: 'A' });
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    await page.locator('.workspace-picker > summary[title="A"]').waitFor();

    await openSettingsWorkspaces(page);

    // 1. Cancel remove on active workspace A keeps A open.
    await page.locator('button[aria-label="Remove A"]').click();
    await page.getByRole('dialog', { name: 'Remove workspace?' }).getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.locator('.workspace-picker > summary[title="A"]').waitFor();
    assert.deepEqual(await page.evaluate(() => window.mockState.removed), []);

    // 2. Remove inactive workspace B keeps A open.
    await page.locator('button[aria-label="Remove B"]').click();
    await page.getByRole('dialog', { name: 'Remove workspace?' }).getByRole('button', { name: 'Remove', exact: true }).click();
    await page.locator('button[aria-label="Remove B"]').waitFor({ state: 'detached' });
    await page.locator('.workspace-picker > summary[title="A"]').waitFor();
    assert.deepEqual(await page.evaluate(() => window.mockState.removed), ['B']);
    assert.deepEqual(await page.evaluate(() => window.mockState.closedSessions), []);

    // 3. Fail removing active workspace A -> A stays active.
    await page.evaluate(() => {
      window.mockState.addMockWorkspace('B');
      window.mockState.failNextRemove = true;
    });
    await page.locator('button[aria-label="Remove A"]').click();
    await page.getByRole('dialog', { name: 'Remove workspace?' }).getByRole('button', { name: 'Remove', exact: true }).click();
    await page.locator('.workspace-picker > summary[title="A"]').waitFor();
    await page.getByText(/Could not update workspaces:.*settings write failed/).waitFor();
    assert.deepEqual(await page.evaluate(() => window.mockState.closedSessions), []);

    // 4. Succeed removing active workspace A -> A closes cleanly, can open B right away.
    await page.locator('button[aria-label="Remove A"]').click();
    await page.getByRole('dialog', { name: 'Remove workspace?' }).getByRole('button', { name: 'Remove', exact: true }).click();
    await page.locator('.workspace-picker > summary[title="Select workspace"]').waitFor();
    assert.deepEqual(await page.evaluate(() => window.mockState.closedSessions), ['A']);

    // Close Settings modal so the workspace picker is interactive again.
    await page.keyboard.press('Escape');
    await page.locator('.workspace-picker > summary').click();
    await page.locator('.workspace-option[aria-label="B"]').click();
    await page.locator('.workspace-picker > summary[title="B"]').waitFor();
    console.log('#5 passed: cancel, inactive remove, failed active remove, and successful active remove');
  });
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
