const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { withVitePage } = require('./helpers/playwrightHarness.cjs');

const outDir = path.resolve(__dirname, '../../tmp/css-fixes-20261231/layout-menus');
fs.mkdirSync(outDir, { recursive: true });

function installMockApi(page, workspaces) {
  return page.addInitScript((initialWorkspaces) => {
    const state = new EventTarget();
    const note = {
      path: 'welcome.md',
      content: '# Welcome\n\n## Section One\n\nHello world from Pynepad.\n',
      version: 'v1',
      has_bom: false,
    };
    const makeSnapshot = (wsPath) => ({
      workspace_id: `ws-${wsPath}`,
      revision: 1,
      watcher_error: null,
      directories: [{
        workspace_id: `ws-${wsPath}`,
        path: '',
        items: [
          { name: 'notes', is_directory: true, modified_time: null },
          { name: 'welcome.md', is_directory: false, modified_time: null },
        ],
        loading: false,
        stale: false,
        error: null,
      }],
    });
    window.pywebview = {
      state,
      api: {
        get_settings: async () => ({
          workspaces: [...initialWorkspaces],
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
            fonts: { ui: ['Segoe UI', 'system-ui', 'sans-serif'], body: ['Georgia', 'serif'], monospace: ['Cascadia Code', 'monospace'] },
            font_sizes: { ui: 13, body: 15, monospace: 13 },
            font_weights: { ui: 400, body: 400, monospace: 400 },
            file_icons: { set: 'minimal', extensions: {} },
          },
        }),
        open_workspace: async (wsPath) => makeSnapshot(wsPath),
        get_tree: async (wsId) => makeSnapshot(wsId.replace(/^ws-/, '')),
        refresh_tree: async (wsId) => makeSnapshot(wsId.replace(/^ws-/, '')),
        set_directory_visible: async (wsId) => makeSnapshot(wsId.replace(/^ws-/, '')),
        set_tree_sort: async (wsId) => makeSnapshot(wsId.replace(/^ws-/, '')),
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
  }, workspaces);
}

function rectsOverlap(a, b, tol = 0.5) {
  return (
    a.left < b.right - tol &&
    a.right > b.left + tol &&
    a.top < b.bottom - tol &&
    a.bottom > b.top + tol
  );
}

(async () => {
  // --- Part 1: Empty state with 0 workspaces ---
  await withVitePage(async ({ page, baseUrl }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e));
    await installMockApi(page, []);
    await page.setViewportSize({ width: 1080, height: 720 });
    await page.goto(baseUrl, { waitUntil: 'networkidle' });

    const empty = page.locator('.document-host > .empty-state');
    await empty.waitFor({ state: 'visible' });
    const h2 = empty.locator('h2');
    const desc = empty.locator('p');
    const addBtn = empty.locator('.empty-add-workspace-btn');
    assert.equal(await empty.locator('.empty-workspace-list').count(), 0, 'No saved workspace list when 0 workspaces');
    const h2Box = await h2.boundingBox();
    const pBox = await desc.boundingBox();
    const btnBox = await addBtn.boundingBox();
    assert.ok(h2Box && pBox && btnBox);
    assert.ok(pBox.y >= h2Box.y + h2Box.height + 6, 'Vertical gap between heading and description');
    assert.ok(btnBox.y >= pBox.y + pBox.height + 10, 'Vertical gap between description and Add workspace button');
    await page.screenshot({ path: path.join(outDir, 'empty-state-0-workspaces.png') });
    assert.deepEqual(errors, []);
  });

  // --- Part 2: Empty state with 2 saved workspaces + sidebar + TopBar menus ---
  await withVitePage(async ({ page, baseUrl }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e));
    const savedWorkspaces = ['C:/Notes/Journal', 'C:/Notes/Research'];
    await installMockApi(page, savedWorkspaces);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(baseUrl, { waitUntil: 'networkidle' });

    const empty = page.locator('.document-host > .empty-state');
    await empty.waitFor({ state: 'visible' });
    assert.equal(await empty.locator('.empty-workspace-list').count(), 0, 'Empty state only shows Add workspace button (picker stays in sidebar footer)');

    const pBox = await empty.locator('p').boundingBox();
    const btnBox = await empty.locator('.empty-add-workspace-btn').boundingBox();
    assert.ok(pBox && btnBox);
    assert.ok(btnBox.y >= pBox.y + pBox.height + 10, 'Add workspace button sits cleanly below description');
    await page.screenshot({ path: path.join(outDir, 'empty-state-2-workspaces.png') });

    // Select a saved workspace from the sidebar footer picker
    await page.locator('.workspace-picker > summary').click();
    await page.locator('.workspace-picker-menu .workspace-option').first().click();
    await page.getByRole('button', { name: 'welcome.md', exact: true }).waitFor({ state: 'visible' });
    await page.getByRole('button', { name: 'welcome.md', exact: true }).click();
    await page.locator('.cm-content').waitFor({ state: 'visible' });

    // Left sidebar header alignment across widths
    for (const vp of [
      { width: 1280, height: 800 },
      { width: 720, height: 680 },
      { width: 700, height: 680 },
      { width: 520, height: 500 },
    ]) {
      await page.setViewportSize(vp);
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const toggleFiles = page.getByRole('button', { name: 'Toggle files panel', exact: true });
      if ((await toggleFiles.getAttribute('aria-pressed')) === 'false') {
        await toggleFiles.click();
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      }

      const metrics = await page.evaluate(() => {
        const tree = document.querySelector('.file-tree');
        const heading = document.querySelector('.tree-heading');
        const tabs = document.querySelector('.document-tabs');
        const footer = document.querySelector('.sidebar-footer');
        const summary = document.querySelector('.workspace-picker > summary');
        const outline = document.querySelector('.note-outline');
        const outlineHead = outline ? outline.querySelector('.dock-tab-strip, .outline-header') : null;
        if (!tree || !heading || !tabs || !footer || !summary) return null;
        const tr = tree.getBoundingClientRect();
        const hr = heading.getBoundingClientRect();
        const tabr = tabs.getBoundingClientRect();
        const fr = footer.getBoundingClientRect();
        const sr = summary.getBoundingClientRect();
        const or = outlineHead ? outlineHead.getBoundingClientRect() : null;
        return {
          headingTopOffset: +(hr.top - tr.top).toFixed(1),
          headingHeight: +hr.height.toFixed(1),
          headingY: +hr.top.toFixed(1),
          tabsY: +tabr.top.toFixed(1),
          outlineY: or ? +or.top.toFixed(1) : null,
          bottomPad: +(tr.bottom - sr.bottom).toFixed(1),
          footerBottomGap: +(tr.bottom - fr.bottom).toFixed(1),
          treePadBottom: getComputedStyle(tree).paddingBottom,
        };
      });
      assert.ok(metrics, `Sidebar metrics missing at ${vp.width}x${vp.height}`);
      assert.ok(Math.abs(metrics.headingY - metrics.tabsY) <= 1.5, `FILES heading Y (${metrics.headingY}) != tabs Y (${metrics.tabsY}) at ${vp.width}`);
      if (metrics.outlineY !== null) {
        assert.ok(Math.abs(metrics.headingY - metrics.outlineY) <= 1.5, `FILES heading Y (${metrics.headingY}) != outline Y (${metrics.outlineY}) at ${vp.width}`);
      }
      assert.ok(metrics.headingTopOffset <= 2, `FILES heading pushed down (${metrics.headingTopOffset}px) at ${vp.width}`);
      assert.ok(metrics.bottomPad >= 5, `Workspace picker kisses bottom border (${metrics.bottomPad}px) at ${vp.width}`);
      if (vp.width === 1280 || vp.width === 720) {
        await page.screenshot({ path: path.join(outDir, `sidebar-align-${vp.width}x${vp.height}.png`) });
      }
    }

    // TopBar shortcut font family check (must match --font-ui, NOT monospace)
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await page.locator('.top-bar summary.menu-item', { hasText: 'File' }).click();
    const fileMenu = page.locator('.top-bar .app-menu-content[aria-label="File menu"]');
    await fileMenu.waitFor({ state: 'visible' });
    const fontCheck = await page.evaluate(() => {
      const uiFont = getComputedStyle(document.documentElement).getPropertyValue('--font-ui').trim();
      const monoFont = getComputedStyle(document.documentElement).getPropertyValue('--font-mono').trim();
      const shortcut = document.querySelector('.top-bar .popup-menu-shortcut');
      const scCs = getComputedStyle(shortcut);
      return {
        uiFont,
        monoFont,
        actualFont: scCs.fontFamily,
        fontVariantNumeric: scCs.fontVariantNumeric,
      };
    });
    assert.ok(
      fontCheck.actualFont.toLowerCase().includes('segoe ui') || fontCheck.actualFont === fontCheck.uiFont,
      `Expected shortcut fontFamily to match --font-ui (${fontCheck.uiFont}), got ${fontCheck.actualFont}`,
    );
    assert.ok(
      !fontCheck.actualFont.toLowerCase().includes('cascadia') && !fontCheck.actualFont.toLowerCase().includes('consolas'),
      `Shortcut fontFamily must not be monospace, got ${fontCheck.actualFont}`,
    );
    await page.screenshot({ path: path.join(outDir, 'menu-font-1280x800.png') });
    await page.keyboard.press('Escape');

    // TopBar trigger overlap + flyout bounds across viewports
    for (const vp of [
      { width: 1280, height: 800 },
      { width: 720, height: 680 },
      { width: 640, height: 500 },
      { width: 520, height: 480 },
      { width: 480, height: 360 },
    ]) {
      await page.setViewportSize(vp);
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const toggleFiles = page.getByRole('button', { name: 'Toggle files panel', exact: true });
      if ((await toggleFiles.getAttribute('aria-pressed')) === 'false') {
        await toggleFiles.click();
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      }

      const barCheck = await page.evaluate(() => {
        const left = document.querySelector('.top-bar-left');
        const center = document.querySelector('.top-bar-center');
        const right = document.querySelector('.top-bar-right');
        const triggers = Array.from(left.querySelectorAll(':scope > button, :scope > details > summary'));
        const cr = center.getBoundingClientRect();
        const rr = right.getBoundingClientRect();
        const overlaps = [];
        for (const t of triggers) {
          const r = t.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) continue;
          if (r.right > cr.left + 0.5 && r.left < cr.right - 0.5 && r.bottom > cr.top + 0.5 && r.top < cr.bottom - 0.5) {
            overlaps.push({ trigger: t.textContent?.trim() || t.getAttribute('aria-label'), target: 'center' });
          }
          if (r.right > rr.left + 0.5 && r.left < rr.right - 0.5 && r.bottom > rr.top + 0.5 && r.top < rr.bottom - 0.5) {
            overlaps.push({ trigger: t.textContent?.trim() || t.getAttribute('aria-label'), target: 'right' });
          }
        }
        return { overlaps, isCompact: document.querySelector('.top-bar').classList.contains('compact') };
      });
      assert.deepEqual(barCheck.overlaps, [], `TopBar trigger overlap at ${vp.width}x${vp.height}: ${JSON.stringify(barCheck.overlaps)}`);

      if (barCheck.isCompact) {
        await page.locator('.compact-menu > summary').click();
        const compactMenu = page.locator('.compact-menu-content');
        await compactMenu.waitFor({ state: 'visible' });
        await compactMenu.locator('.flyout-summary', { hasText: 'View' }).click();
        await page.waitForTimeout(150);

        const menuBounds = await page.evaluate(() => {
          const parent = document.querySelector('.compact-menu-content').getBoundingClientRect();
          const flyout = document.querySelector('.compact-menu-content .view-menu-content.flyout-panel');
          const fr = flyout.getBoundingClientRect();
          const pos = getComputedStyle(flyout).position;
          return {
            pos,
            parent: { left: parent.left, right: parent.right, top: parent.top, bottom: parent.bottom },
            flyout: { left: fr.left, right: fr.right, top: fr.top, bottom: fr.bottom },
            vw: window.innerWidth,
            vh: window.innerHeight,
          };
        });
        assert.ok(menuBounds.parent.right <= menuBounds.vw + 1, `Parent menu clips right at ${vp.width}: ${JSON.stringify(menuBounds)}`);
        assert.ok(menuBounds.flyout.right <= menuBounds.vw + 1, `Flyout menu clips right at ${vp.width}: ${JSON.stringify(menuBounds)}`);
        if (vp.width < 640) {
          assert.equal(menuBounds.pos, 'static', `Expected stacked static submenu at ${vp.width}px`);
        } else {
          assert.equal(menuBounds.pos, 'absolute', `Expected side flyout at ${vp.width}px`);
          assert.equal(rectsOverlap(menuBounds.parent, menuBounds.flyout), false, `Flyout overlaps parent at ${vp.width}px: ${JSON.stringify(menuBounds)}`);
        }
        await page.screenshot({ path: path.join(outDir, `menu-compact-${vp.width}x${vp.height}.png`) });
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
      } else {
        await page.locator('.top-bar summary.menu-item', { hasText: 'View' }).click();
        const vm = page.locator('.top-bar .view-menu-content');
        await vm.waitFor({ state: 'visible' });
        const box = await vm.boundingBox();
        assert.ok(box && box.x + box.width <= vp.width + 1, `View menu clips right at ${vp.width}`);
        await page.keyboard.press('Escape');
      }
    }

    assert.deepEqual(errors, []);
  });

  console.log(`layout_menus_check: PASS (screenshots in ${outDir})`);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
