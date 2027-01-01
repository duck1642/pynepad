const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { withVitePage } = require('./helpers/playwrightHarness.cjs');

const outDir = path.resolve(__dirname, '../../tmp/design-system-verify-20261231');
fs.mkdirSync(outDir, { recursive: true });

function installMockApi(page, theme) {
  return page.addInitScript((initialTheme) => {
    const state = new EventTarget();
    const note = {
      path: 'welcome.md',
      content: [
        '# Welcome',
        '',
        '| Name | Role |',
        '| --- | --- |',
        '| Alice | Editor |',
        '| Bob | Reviewer |',
        '',
        'Hello world from Pynepad.',
        '',
      ].join('\n'),
      version: 'v1',
      has_bom: false,
    };
    const treeSnapshot = {
      workspace_id: 'ws-ds',
      revision: 1,
      watcher_error: null,
      directories: [{
        workspace_id: 'ws-ds',
        path: '',
        items: [
          { name: 'notes', is_directory: true, modified_time: null },
          { name: 'welcome.md', is_directory: false, modified_time: null },
        ],
        loading: false,
        stale: false,
        error: null,
      }],
    };
    window.pywebview = {
      state,
      api: {
        get_settings: async () => ({
          workspaces: ['design-ws'],
          blocked_extensions: [],
          shortcuts: {},
          zoom: 100,
          editor: { autosave: false, auto_reload: true, reload_notice: true },
        }),
        get_workspace_settings: async () => ({
          automatic_link_update: false,
          link_update_scope: 'skip_hidden',
          new_notes_folder: '.',
          default_note_mode: 'live',
          deletion_mode: 'recycle_bin',
          appearance: {
            theme: initialTheme,
            surface_mode: 'seamless',
            page_width: '96ch',
            fonts: { ui: ['Segoe UI', 'system-ui', 'sans-serif'], body: ['Georgia', 'serif'], monospace: ['Cascadia Code', 'monospace'] },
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
  }, theme);
}

async function readMenuMetrics(page, menuSelector, itemSelector) {
  return page.evaluate(({ menuSel, itemSel }) => {
    const menu = document.querySelector(menuSel);
    if (!menu) return null;
    const item = menu.querySelector(itemSel);
    const header = menu.querySelector(':scope > strong');
    const shortcut = menu.querySelector('.popup-menu-shortcut');
    const menuCs = getComputedStyle(menu);
    const itemCs = item ? getComputedStyle(item) : null;
    const headerCs = header ? getComputedStyle(header) : null;
    const shortcutCs = shortcut ? getComputedStyle(shortcut) : null;
    return {
      menuBg: menuCs.backgroundColor,
      menuRadius: menuCs.borderRadius,
      menuPad: menuCs.padding,
      itemMinHeight: itemCs?.minHeight ?? null,
      itemRadius: itemCs?.borderRadius ?? null,
      itemFontFamily: itemCs?.fontFamily ?? null,
      headerFontSize: headerCs?.fontSize ?? null,
      headerTextTransform: headerCs?.textTransform ?? null,
      shortcutFontFamily: shortcutCs?.fontFamily ?? null,
    };
  }, { menuSel: menuSelector, itemSel: itemSelector });
}

async function runForTheme(theme) {
  await withVitePage(async ({ page, baseUrl }) => {
    const pageErrors = [];
    page.on('pageerror', (e) => pageErrors.push(e));
    await installMockApi(page, theme);
    page.setDefaultTimeout(10000);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(baseUrl, { waitUntil: 'networkidle' });

    await page.locator('.workspace-picker > summary').click();
    await page.getByRole('button', { name: 'design-ws', exact: true }).click();
    await page.getByRole('button', { name: 'welcome.md', exact: true }).click();
    await page.locator('.cm-content').waitFor();

    // 1. Verify unified 3-surface model (--bg-app, --bg-panel, --bg-paper)
    const surfaces = await page.evaluate(() => {
      const probe = (cssVar) => {
        const el = document.createElement('div');
        el.style.backgroundColor = `var(${cssVar})`;
        el.style.display = 'none';
        document.body.appendChild(el);
        const color = getComputedStyle(el).backgroundColor;
        el.remove();
        return color;
      };
      return {
        theme: document.documentElement.getAttribute('data-theme'),
        bgApp: probe('--bg-app'),
        bgPanel: probe('--bg-panel'),
        bgPaper: probe('--bg-paper'),
      };
    });
    assert.equal(surfaces.theme, theme, `Expected data-theme=${theme}`);
    assert.notEqual(surfaces.bgPanel, surfaces.bgPaper, `${theme}: --bg-panel must differ from --bg-paper`);
    assert.notEqual(surfaces.bgPanel, surfaces.bgApp, `${theme}: --bg-panel must differ from --bg-app`);

    // 2. TopBar File menu
    await page.locator('.top-bar summary.menu-item', { hasText: 'File' }).click();
    await page.locator('.top-bar .app-menu-content[aria-label="File menu"]').waitFor({ state: 'visible' });
    const fileMenu = await readMenuMetrics(page, '.top-bar .app-menu-content[aria-label="File menu"]', '.popup-menu-item');
    assert.ok(fileMenu, `${theme}: File menu metrics missing`);
    assert.ok(fileMenu.shortcutFontFamily, `${theme}: File menu shortcut missing`);
    assert.ok(
      !fileMenu.shortcutFontFamily.toLowerCase().includes('cascadia')
      && !fileMenu.shortcutFontFamily.toLowerCase().includes('consolas'),
      `${theme}: Shortcut font must be UI font, not monospace (got ${fileMenu.shortcutFontFamily})`,
    );
    await page.screenshot({ path: path.join(outDir, `file-menu-${theme}.png`) });
    await page.keyboard.press('Escape');

    // 3. Workspace Picker menu
    await page.locator('.workspace-picker > summary').click();
    await page.locator('.workspace-picker-menu').waitFor({ state: 'visible' });
    const wsMenu = await readMenuMetrics(page, '.workspace-picker-menu', '.popup-menu-item');
    assert.ok(wsMenu, `${theme}: Workspace Picker menu metrics missing`);
    await page.screenshot({ path: path.join(outDir, `workspace-picker-${theme}.png`) });
    await page.keyboard.press('Escape');

    // 4. Sort menu
    await page.locator('.sort-control > summary').click();
    await page.locator('.sort-menu').waitFor({ state: 'visible' });
    const sortMenu = await readMenuMetrics(page, '.sort-menu', '.popup-menu-item');
    assert.ok(sortMenu, `${theme}: Sort menu metrics missing`);
    await page.keyboard.press('Escape');

    // 5. Note More menu
    await page.locator('details.note-more-menu > summary').click();
    await page.locator('.note-more-content').waitFor({ state: 'visible' });
    const noteMoreMenu = await readMenuMetrics(page, '.note-more-content', '.popup-menu-item:not(.note-more-compact-only)');
    assert.ok(noteMoreMenu, `${theme}: Note More menu metrics missing`);
    await page.screenshot({ path: path.join(outDir, `note-more-${theme}.png`) });
    await page.keyboard.press('Escape');

    // 6. Live Preview Table menu + focus-visible regression guard
    await page.locator('.cm-lp-table tbody td').first().waitFor({ state: 'visible' });
    await page.locator('.cm-lp-table tbody td').first().click({ button: 'right' });
    await page.locator('.cm-lp-table-menu').waitFor({ state: 'visible' });
    const tableMenu = await readMenuMetrics(page, '.cm-lp-table-menu', '.cm-lp-table-menu-item');
    assert.ok(tableMenu, `${theme}: Table menu metrics missing`);

    // Trigger keyboard focus-visible via ArrowDown so Chromium activates :focus-visible
    await page.keyboard.press('ArrowDown');
    const tableDangerAndFocus = await page.evaluate(() => {
      const btn = document.activeElement?.classList?.contains('cm-lp-table-menu-item')
        ? document.activeElement
        : document.querySelector('.cm-lp-table-menu-item');
      const cs = btn ? getComputedStyle(btn) : null;
      return {
        hasDangerClass: btn?.classList.contains('danger') ?? false,
        outlineStyle: cs?.outlineStyle ?? 'none',
        outlineWidth: cs?.outlineWidth ?? '0px',
        isFocusVisible: btn?.matches(':focus-visible') ?? false,
      };
    });
    assert.equal(tableDangerAndFocus.hasDangerClass, true, `${theme}: Delete table menu item should have .danger class`);
    assert.equal(tableDangerAndFocus.isFocusVisible, true, `${theme}: .cm-lp-table-menu-item must match :focus-visible after ArrowDown`);
    assert.notEqual(tableDangerAndFocus.outlineStyle, 'none', `${theme}: .cm-lp-table-menu-item must have visible focus outline`);
    const outlineWidthPx = parseFloat(tableDangerAndFocus.outlineWidth);
    assert.ok(outlineWidthPx >= 1 && outlineWidthPx <= 2, `${theme}: .cm-lp-table-menu-item outline width must be 1-2px (got ${tableDangerAndFocus.outlineWidth})`);
    await page.screenshot({ path: path.join(outDir, `table-menu-${theme}.png`) });
    await page.keyboard.press('Escape');

    // Cross-menu consistency assertions
    const menus = { fileMenu, wsMenu, sortMenu, noteMoreMenu, tableMenu };
    for (const [name, m] of Object.entries(menus)) {
      assert.equal(m.menuBg, surfaces.bgPanel, `${theme} ${name}: menuBg must match --bg-panel`);
      assert.equal(m.menuRadius, '6px', `${theme} ${name}: menu borderRadius must be 6px`);
      assert.equal(m.itemMinHeight, '25px', `${theme} ${name}: item minHeight must be 25px`);
      assert.equal(m.itemRadius, '4px', `${theme} ${name}: item borderRadius must be 4px`);
    }

    // Note More retains uppercase section headers; Workspace Picker intentionally has no header (8e83ce4)
    assert.equal(noteMoreMenu.headerTextTransform, 'uppercase', `${theme}: Note More header must be uppercase`);
    assert.equal(wsMenu.headerTextTransform, null, `${theme}: Workspace Picker should not have a <strong> header`);

    assert.deepEqual(pageErrors, [], `${theme}: unexpected page errors`);
    console.log(`PASS [${theme}]: bgPanel=${surfaces.bgPanel} (app=${surfaces.bgApp}, paper=${surfaces.bgPaper}), focusVisible=${tableDangerAndFocus.isFocusVisible}, outline=${tableDangerAndFocus.outlineWidth} ${tableDangerAndFocus.outlineStyle}`);
  });
}

(async () => {
  await runForTheme('warm-charcoal');
  await runForTheme('warm-paper');
  console.log(`PASS design_system_menus_check -> ${outDir}`);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
