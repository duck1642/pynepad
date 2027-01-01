const assert = require('node:assert/strict');
const { withVitePage } = require('./helpers/playwrightHarness.cjs');

function createMockBridgeScript(initialSession) {
  return (session) => {
    const state = new EventTarget();
    const notes = new Map([
      ['alpha.md', { content: '# Alpha\n\nAlpha body.\n', version: '1', has_bom: false }],
      ['beta.md', { content: '# Beta\n\nBeta body.\n', version: '1', has_bom: false }],
      ['gamma.md', { content: '# Gamma\n\nGamma body.\n', version: '1', has_bom: false }],
      ['delta.md', { content: '# Delta\n\nDelta body.\n', version: '1', has_bom: false }],
    ]);
    let revision = 1;
    window.savedSessions = [];

    const snap = () => ({
      workspace_id: 'w',
      revision: revision++,
      watcher_error: null,
      directories: [{
        workspace_id: 'w',
        path: '',
        items: [...notes.keys()].map((name) => ({ name, is_directory: false, modified_time: null })),
        loading: false,
        stale: false,
        error: null,
      }],
    });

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
          new_notes_folder: '.',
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
        open_workspace: async () => snap(),
        get_tree: async () => snap(),
        refresh_tree: async () => snap(),
        set_open_files: async () => {},
        check_session_paths: async (_id, paths) => paths.filter((p) => notes.has(p)),
        list_draft_paths: async () => [],
        get_session: async () => session ?? null,
        save_session: async (_id, payload) => {
          window.savedSessions.push(JSON.parse(JSON.stringify(payload)));
        },
        read_note: async (_id, p) => {
          const entry = notes.get(p);
          if (!entry) throw Error(`Missing: ${p}`);
          return { path: p, ...entry };
        },
        save_note: async (_id, p, content) => {
          const nextVersion = String(Number(notes.get(p)?.version ?? '1') + 1);
          notes.set(p, { content, version: nextVersion, has_bom: false });
          return { path: p, content, version: nextVersion, has_bom: false };
        },
      },
    };
  };
}

async function openWorkspace(page, baseUrl) {
  await page.goto(baseUrl);
  await page.locator('.workspace-picker > summary').click();
  await page.getByRole('button', { name: 'test', exact: true }).click();
  await page.getByRole('button', { name: 'alpha.md', exact: true }).waitFor();
}

async function dragTabToEdge(page, tabTitle, targetLeafId, edge) {
  await page.evaluate(({ title, leafId, edgeName }) => {
    const tabSelect = document.querySelector(`.document-tab-select[title="${title}"]`);
    if (!tabSelect) throw new Error(`Missing tab select for ${title}`);
    const tab = tabSelect.closest('.document-tab');
    if (!tab) throw new Error(`Missing .document-tab for ${title}`);

    const dataTransfer = new DataTransfer();
    tab.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer }));

    // Wait a microtask / frame is handled by caller after polling; do sync check below via separate evaluate
    window.__pendingSplitDrop = { leafId, edgeName, dataTransfer };
  }, { title: tabTitle, leafId: targetLeafId, edgeName: edge });

  const edgeSelector = `.split-edge-zone[data-target-leaf="${targetLeafId}"][data-split-edge="${edge}"]`;
  await page.locator(edgeSelector).waitFor({ state: 'attached' });

  await page.evaluate((selector) => {
    const zone = document.querySelector(selector);
    if (!zone) throw new Error(`Missing edge zone: ${selector}`);
    const { dataTransfer } = window.__pendingSplitDrop;
    zone.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer }));
    zone.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
    delete window.__pendingSplitDrop;
  }, edgeSelector);
}

async function assertUniqueTabs(page, expectedTitles) {
  const actualTitles = await page.evaluate(() =>
    Array.from(document.querySelectorAll('.document-tab-select')).map((el) => el.getAttribute('title')),
  );
  assert.equal(new Set(actualTitles).size, actualTitles.length, `Duplicate tab detected: ${JSON.stringify(actualTitles)}`);
  assert.deepEqual([...actualTitles].sort(), [...expectedTitles].sort(), `Tab set mismatch: ${JSON.stringify(actualTitles)}`);
}

(async () => {
  // Part 1: Drag-to-split into 3 nested panes, resize, collapse, and verify saved session schema
  await withVitePage(async ({ page, baseUrl }) => {
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err));
    await page.addInitScript(createMockBridgeScript(), null);
    await openWorkspace(page, baseUrl);

    // Open 3 tabs in the single root leaf
    await page.getByRole('button', { name: 'alpha.md', exact: true }).click();
    await page.locator('.note-panel[data-note-path="alpha.md"]:not(.inactive)').waitFor();
    await page.getByRole('button', { name: 'beta.md', exact: true }).click({ modifiers: ['Control'] });
    await page.locator('.document-tab-select[title="beta.md"]').waitFor();
    await page.getByRole('button', { name: 'gamma.md', exact: true }).click({ modifiers: ['Control'] });
    await page.locator('.document-tab-select[title="gamma.md"]').waitFor();
    await assertUniqueTabs(page, ['alpha.md', 'beta.md', 'gamma.md']);

    const initialLeaves = await page.locator('.split-leaf').all();
    assert.equal(initialLeaves.length, 1);
    const leaf1Id = await initialLeaves[0].getAttribute('data-leaf-id');

    // Drag beta.md to right edge of leaf1 -> 2 horizontal panes
    await dragTabToEdge(page, 'beta.md', leaf1Id, 'right');
    await page.waitForFunction(() => document.querySelectorAll('.split-leaf').length === 2);
    await assertUniqueTabs(page, ['alpha.md', 'beta.md', 'gamma.md']);
    assert.equal(await page.locator('.split-branch[data-direction="horizontal"]').count(), 1);
    assert.equal(await page.locator(`.split-edge-overlay`).count(), 0, 'Dropzone overlay should disappear after drop');

    // Drag gamma.md to down edge of the right leaf -> 3 nested panes (horizontal > [leaf1, vertical > [leaf2, leaf3]])
    const betaLeafId = await page.locator(`.document-tabs:has(.document-tab-select[title="beta.md"])`).getAttribute('data-pane');
    await dragTabToEdge(page, 'gamma.md', betaLeafId, 'down');
    await page.waitForFunction(() => document.querySelectorAll('.split-leaf').length === 3);
    await assertUniqueTabs(page, ['alpha.md', 'beta.md', 'gamma.md']);
    assert.equal(await page.locator('.split-branch[data-direction="horizontal"]').count(), 1);
    assert.equal(await page.locator('.split-branch[data-direction="vertical"]').count(), 1);

    // Resize the horizontal divider via keyboard ArrowRight -> aria-valuenow increases
    const hDivider = page.locator('.split-divider.horizontal').first();
    const beforeVal = Number(await hDivider.getAttribute('aria-valuenow'));
    await hDivider.focus();
    await page.keyboard.press('ArrowRight');
    const afterVal = Number(await hDivider.getAttribute('aria-valuenow'));
    assert.ok(afterVal > beforeVal, `Expected horizontal divider value to increase (${beforeVal} -> ${afterVal})`);

    // Wait for debounced session save (350ms + buffer) and verify EXACT backend schema
    await page.waitForFunction(() => window.savedSessions.length > 0);
    await page.waitForTimeout(450);
    const saved = await page.evaluate(() => window.savedSessions[window.savedSessions.length - 1]);
    assert.deepEqual(Object.keys(saved).sort(), ['focusedPane', 'root'], `Unexpected session keys: ${JSON.stringify(Object.keys(saved))}`);
    assert.equal('version' in saved, false, 'Session must NOT have version key');
    assert.equal('focusedLeafId' in saved, false, 'Session must NOT have focusedLeafId key');
    assert.equal(saved.root.type, 'branch');
    assert.equal(saved.root.direction, 'horizontal');
    assert.equal(saved.root.nodes.length, 2);
    assert.equal(saved.root.nodes[1].type, 'branch');
    assert.equal(saved.root.nodes[1].direction, 'vertical');

    // Close the only tab in the bottom-right leaf (gamma.md) -> leaf & vertical branch auto-collapse
    await page.locator('.document-tabs button[aria-label="Close gamma.md"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.split-leaf').length === 2);
    assert.equal(await page.locator('.split-branch[data-direction="vertical"]').count(), 0);
    await assertUniqueTabs(page, ['alpha.md', 'beta.md']);

    // Close beta.md -> collapses back to a single leaf with alpha.md
    await page.locator('.document-tabs button[aria-label="Close beta.md"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.split-leaf').length === 1);
    assert.equal(await page.locator('.split-branch').count(), 0);
    await assertUniqueTabs(page, ['alpha.md']);

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.map((e) => e.message).join('; ')}`);
  });

  // Part 2: Legacy v1 session restores cleanly into the recursive split tree
  await withVitePage(async ({ page, baseUrl }) => {
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err));
    const legacyV1Session = {
      splitOpen: true,
      focusedPane: 'right',
      splitRatio: 0.4,
      panes: {
        left: { paths: ['alpha.md'], activePath: 'alpha.md' },
        right: { paths: ['beta.md', 'gamma.md'], activePath: 'gamma.md' },
      },
    };
    await page.addInitScript(createMockBridgeScript(), legacyV1Session);
    await openWorkspace(page, baseUrl);

    await page.waitForFunction(() => document.querySelectorAll('.split-leaf').length === 2);
    await assertUniqueTabs(page, ['alpha.md', 'beta.md', 'gamma.md']);
    assert.equal(await page.locator('.split-branch[data-direction="horizontal"]').count(), 1);
    const valNow = Number(await page.locator('.split-divider.horizontal').first().getAttribute('aria-valuenow'));
    assert.ok(Math.abs(valNow - 40) <= 2, `Expected legacy splitRatio 0.4 -> ~40, got ${valNow}`);
    // Right leaf should be focused (gamma.md active)
    const focusedLeaf = page.locator('.split-leaf.is-focused');
    assert.equal(await focusedLeaf.locator('.document-tab.active .document-tab-select[title="gamma.md"]').count(), 1);

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.map((e) => e.message).join('; ')}`);
  });

  console.log('headless split tree UI checks passed');
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
