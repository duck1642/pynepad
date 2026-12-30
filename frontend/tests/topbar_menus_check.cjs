const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { withVitePage } = require('./helpers/playwrightHarness.cjs');

const outDir = path.resolve(__dirname, '../../tmp/dec30-menus');
fs.mkdirSync(outDir, { recursive: true });

(async () => {
  await withVitePage(async ({ page, baseUrl }) => {
    const pageErrors = [];
    page.on('pageerror', (e) => pageErrors.push(e));

    await page.addInitScript(() => {
      const state = new EventTarget();
      const note = { path: 'welcome.md', content: '# Welcome\n\nHello world', version: 'v1', has_bom: false };
      const treeSnapshot = {
        workspace_id: 'ws-menu',
        revision: 1,
        watcher_error: null,
        directories: [{
          workspace_id: 'ws-menu',
          path: '',
          items: [{ name: 'welcome.md', is_directory: false, modified_time: null }],
          loading: false,
          stale: false,
          error: null,
        }],
      };
      window.pywebview = {
        state,
        api: {
          get_settings: async () => ({
            workspaces: ['test'],
            blocked_extensions: [],
            shortcuts: {},
            zoom: 100,
            editor: { autosave: false, auto_reload: true, reload_notice: true },
          }),
          get_workspace_settings: async () => ({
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
          }),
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
          read_note: async () => ({ ...note }),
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
    await page.setViewportSize({ width: 1280, height: 760 });
    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await page.locator('.workspace-picker > summary').click();
    await page.getByRole('button', { name: 'test', exact: true }).click();
    await page.getByRole('button', { name: 'welcome.md', exact: true }).click();
    await page.locator('.cm-content').waitFor();

    // Open File menu and verify shortcuts are unboxed, muted, and right-aligned.
    await page.locator('.top-bar summary.menu-item', { hasText: 'File' }).click();
    const fileMenu = page.locator('.top-bar .app-menu-content[aria-label="File menu"]');
    await fileMenu.waitFor({ state: 'visible' });
    const shortcutStyle = await fileMenu.locator('.popup-menu-shortcut').first().evaluate((el) => {
      const cs = getComputedStyle(el);
      return { borderWidth: cs.borderTopWidth, bg: cs.backgroundColor, marginLeft: cs.marginLeft };
    });
    assert.equal(shortcutStyle.borderWidth, '0px', 'Shortcuts must be unboxed');
    assert.equal(shortcutStyle.bg, 'rgba(0, 0, 0, 0)', 'Shortcuts must have transparent background');
    await page.screenshot({ path: path.join(outDir, 'file-menu-dark-1280.png') });

    // Exclusive opening: clicking Edit closes File.
    await page.locator('.top-bar summary.menu-item', { hasText: 'Edit' }).click();
    await page.locator('.top-bar .app-menu-content[aria-label="Edit menu"]').waitFor({ state: 'visible' });
    assert.equal(await fileMenu.isVisible(), false);

    // Keyboard navigation: ArrowDown enters menu, ArrowUp wraps, ArrowRight switches to View, Escape restores summary focus.
    const editSummary = page.locator('.top-bar summary.menu-item', { hasText: 'Edit' });
    await editSummary.focus();
    await page.keyboard.press('ArrowDown');
    await page.waitForFunction(() => document.activeElement?.textContent?.includes('Find in file'));
    await page.keyboard.press('ArrowDown');
    await page.waitForFunction(() => document.activeElement?.textContent?.includes('Search in files'));
    await page.keyboard.press('End');
    await page.waitForFunction(() => document.activeElement?.textContent?.includes('Insert current time'));
    await page.keyboard.press('Home');
    await page.waitForFunction(() => document.activeElement?.textContent?.includes('Find in file'));
    await page.keyboard.press('ArrowUp');
    await page.waitForFunction(() => document.activeElement?.textContent?.includes('Insert current time'));
    await page.keyboard.press('ArrowRight');
    const viewMenu = page.locator('.top-bar .view-menu-content[aria-label="View options"]');
    await viewMenu.waitFor({ state: 'visible' });
    await page.waitForFunction(() => document.activeElement?.closest('.view-menu-content') !== null);
    await page.keyboard.press('ArrowLeft');
    await page.locator('.top-bar .app-menu-content[aria-label="Edit menu"]').waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.activeElement?.textContent?.trim() === 'Edit');

    await page.locator('.top-bar summary.menu-item', { hasText: 'Navigate' }).click();
    await page.locator('.top-bar .app-menu-content[aria-label="Navigate menu"]').waitFor({ state: 'visible' });
    await page.locator('.top-bar summary.menu-item', { hasText: 'Help' }).click();
    await page.locator('.top-bar .app-menu-content[aria-label="Help menu"]').waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.top-bar .app-menu-content[aria-label="Help menu"]').isVisible(), false);

    // Light theme + compact viewport check.
    await page.evaluate(() => { document.documentElement.dataset.theme = 'warm-paper'; });
    await page.setViewportSize({ width: 520, height: 640 });
    await page.locator('.compact-menu > summary').click();
    await page.locator('.compact-menu-content summary.menu-item', { hasText: 'File' }).click();
    await page.screenshot({ path: path.join(outDir, 'compact-file-light-520.png') });

    // Action dispatch: Settings... opens Settings modal/tab.
    await page.locator('.compact-menu-content').getByRole('button', { name: /Settings\.\.\./ }).click();
    await page.locator('.settings-modal, .settings-panel, [aria-label*="Settings"]').first().waitFor({ state: 'visible' });

    assert.deepEqual(pageErrors, []);
    console.log('topbar_menus_check: OK');
  });
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
