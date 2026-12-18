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
      const notes = new Map([
        ['task.md', {
          content: '---\nstatus: pending\npriority: 2\n---\n\n# Task\n\nFollow up #work.\n',
          version: '1',
          has_bom: false,
        }],
        ['done.md', {
          content: '---\nstatus: done\n---\n\n# Done\n\nWrapped up #work.\n',
          version: '1',
          has_bom: false,
        }],
        ['broken.md', {
          content: '---\nstatus: [unclosed\n---\n\n# Broken\n',
          version: '1',
          has_bom: false,
        }],
      ]);
      const malformed = [{ path: 'broken.md', error: 'Invalid YAML: expected closing bracket' }];
      const treeSnapshot = {
        workspace_id: 'w',
        revision: 1,
        watcher_error: null,
        directories: [{
          workspace_id: 'w',
          path: '',
          items: [
            { name: 'broken.md', is_directory: false, modified_time: null },
            { name: 'done.md', is_directory: false, modified_time: null },
            { name: 'task.md', is_directory: false, modified_time: null },
          ],
          loading: false,
          stale: false,
          error: null,
        }],
      };

      window.metadataFacetCalls = 0;
      window.metadataQueryCalls = [];
      window.indexStatusCalls = 0;
      window.mockState = state;
      window.mockFacetVersion = 1;
      window.mockIndexStatus = { state: 'ready', processed: 3, total: 3, error: null };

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
          open_workspace: async () => treeSnapshot,
          get_tree: async () => treeSnapshot,
          refresh_tree: async () => treeSnapshot,
          set_open_files: async () => {},
          read_note: async (_id, p) => ({ path: p, ...notes.get(p) }),
          media_url: async () => 'http://127.0.0.1:12345/mock-media',
          get_index_status: async () => {
            window.indexStatusCalls += 1;
            return { ...window.mockIndexStatus };
          },
          get_backlinks: async () => [],
          list_metadata_facets: async () => {
            window.metadataFacetCalls += 1;
            const tags = [{ tag: 'work', count: 2 }];
            if (window.mockFacetVersion >= 2) {
              tags.push({ tag: 'urgent', count: 1 });
            }
            return {
              ready: true,
              property_keys: [
                { key: 'status', count: 2 },
                { key: 'priority', count: 1 },
                { key: 'due date', count: 1 },
              ],
              tags,
              malformed_notes: malformed,
            };
          },
          query_note_metadata: async (_id, query) => {
            window.metadataQueryCalls.push(query);
            if (query === 'bad=') {
              return {
                ready: true,
                results: [],
                total: 0,
                truncated: false,
                error: 'Invalid metadata query syntax.',
                malformed_notes: malformed,
              };
            }
            if (query === '#work') {
              return {
                ready: true,
                results: [
                  {
                    path: 'task.md',
                    properties: [
                      { key: 'status', value: 'pending', type: 'string' },
                      { key: 'priority', value: '2', type: 'number' },
                    ],
                    tags: ['work'],
                  },
                  {
                    path: 'done.md',
                    properties: [{ key: 'status', value: 'done', type: 'string' }],
                    tags: ['work'],
                  },
                ],
                total: 2,
                truncated: false,
                error: null,
                malformed_notes: malformed,
              };
            }
            if (query === 'status=') {
              return {
                ready: true,
                results: [],
                total: 0,
                truncated: false,
                error: "Missing value in 'status='",
                malformed_notes: malformed,
              };
            }
            if (query === 'status=pending') {
              return {
                ready: true,
                results: [
                  {
                    path: 'task.md',
                    properties: [
                      { key: 'owners', value: 'ada', type: 'string' },
                      { key: 'owners', value: 'ada', type: 'string' },
                      { key: 'a', value: 'b=c', type: 'string' },
                      { key: 'a=b', value: 'c', type: 'string' },
                    ],
                    tags: ['work', 'work'],
                  },
                ],
                total: 1,
                truncated: false,
                error: null,
                malformed_notes: malformed,
              };
            }
            if (query === 'status=pending #work') {
              return {
                ready: true,
                results: [
                  {
                    path: 'task.md',
                    properties: [
                      { key: 'status', value: 'pending', type: 'string' },
                      { key: 'priority', value: '2', type: 'number' },
                      { key: 'owner', value: 'alice', type: 'string' },
                      { key: 'team', value: 'core', type: 'string' },
                      { key: 'phase', value: 'one', type: 'string' },
                      { key: 'sprint', value: '12', type: 'number' },
                    ],
                    tags: ['work', 'planning'],
                  },
                ],
                total: 1,
                truncated: false,
                error: null,
                malformed_notes: malformed,
              };
            }
            return {
              ready: true,
              results: [],
              total: 0,
              truncated: false,
              error: null,
              malformed_notes: malformed,
            };
          },
        },
      };
    });

    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await page.locator('.workspace-picker > summary').click();
    await page.getByRole('button', { name: 'test', exact: true }).click();
    await page.getByRole('button', { name: 'task.md', exact: true }).waitFor();

    // 1. Switch search mode to Metadata and confirm the 3-button mode group fits cleanly without wrapping or overflow.
    const modeLayout = await page.evaluate(() => {
      const group = document.querySelector('.search-mode-group');
      const controls = document.querySelector('.search-controls');
      const buttons = Array.from(group.querySelectorAll('button'));
      return {
        groupOverflow: group.scrollWidth > group.clientWidth + 1,
        controlsOverflow: controls.scrollWidth > controls.clientWidth + 1,
        groupWidth: group.getBoundingClientRect().width,
        maxButtonHeight: Math.max(...buttons.map((b) => b.getBoundingClientRect().height)),
      };
    });
    assert.equal(modeLayout.groupOverflow, false, 'search-mode-group should not overflow');
    assert.equal(modeLayout.controlsOverflow, false, 'search-controls should not overflow');
    assert.ok(modeLayout.groupWidth <= 219, `Expected mode group to fit inside a 240px sidebar, got ${modeLayout.groupWidth}`);
    assert.ok(modeLayout.maxButtonHeight <= 24, `Expected single-line mode buttons, got height ${modeLayout.maxButtonHeight}`);

    await page.getByRole('button', { name: 'Metadata', exact: true }).click();
    const metadataInput = page.getByLabel('Filter notes by metadata');
    await metadataInput.waitFor();
    assert.equal(await metadataInput.getAttribute('placeholder'), 'status=pending #tag');

    // 2. Facet chips and malformed frontmatter warning note appear.
    await page.locator('.metadata-chip', { hasText: '#work' }).waitFor();
    await page.locator('.metadata-chip', { hasText: 'status=' }).waitFor();
    const malformedItem = page.locator('.metadata-malformed-item', { hasText: 'broken.md' });
    await malformedItem.waitFor();
    assert.equal(await malformedItem.getAttribute('title'), 'Invalid YAML: expected closing bracket');

    // 3. Clicking a facet chip updates the input, focuses it, and runs query_note_metadata.
    await page.locator('.metadata-chip', { hasText: '#work' }).click();
    assert.equal(await metadataInput.inputValue(), '#work');
    assert.equal(await metadataInput.evaluate((el) => document.activeElement === el), true);
    await page.locator('.search-metadata-result', { hasText: 'task.md' }).waitFor();
    await page.locator('.search-metadata-result', { hasText: 'done.md' }).waitFor();
    assert.equal(await page.evaluate(() => window.metadataQueryCalls.includes('#work')), true);

    // Clear input to return to facets, then click status= chip without triggering a query or alert.
    await metadataInput.fill('');
    await page.locator('.metadata-chip', { hasText: 'status=' }).waitFor();
    await page.locator('.metadata-chip', { hasText: 'status=' }).click();
    assert.equal(await metadataInput.inputValue(), 'status=');
    const statusSelection = await metadataInput.evaluate((el) => ({
      focused: document.activeElement === el,
      start: el.selectionStart,
      end: el.selectionEnd,
    }));
    assert.equal(statusSelection.focused, true);
    assert.equal(statusSelection.start, 7);
    assert.equal(statusSelection.end, 7);
    await page.waitForTimeout(200);
    assert.equal(await page.evaluate(() => window.metadataQueryCalls.includes('status=')), false, 'Clicking status= must not query backend immediately');
    assert.equal(await page.locator('.search-results [role="alert"]').count(), 0, 'Clicking status= must not show an error alert');
    assert.equal(await page.locator('.search-results [role="status"]', { hasText: 'No matching notes.' }).count(), 0, 'Clicking status= must not show No matching notes.');
    await page.locator('.search-results [role="status"]', { hasText: 'Type a value to filter notes.' }).waitFor();

    // Refresh event while waiting for a value must not send incomplete status=.
    await page.evaluate(() => {
      window.mockState.dispatchEvent(new CustomEvent('change', { detail: { key: 'index_revision' } }));
    });
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => window.metadataQueryCalls.includes('status=')), false, 'index_revision while awaiting value must not query status=');
    assert.equal(await page.locator('.search-results [role="alert"]').count(), 0);

    // Typing pending runs query_note_metadata and renders duplicate/colliding badges without each_key_duplicate crash.
    await page.keyboard.type('pending');
    await page.waitForFunction(() => window.metadataQueryCalls.includes('status=pending'));
    const duplicateTaskResult = page.locator('.search-metadata-result', { hasText: 'task.md' });
    await duplicateTaskResult.waitFor();
    assert.equal(await duplicateTaskResult.locator('.metadata-badge', { hasText: 'owners=ada' }).count(), 2);
    assert.equal(await duplicateTaskResult.locator('.metadata-badge', { hasText: 'a=b=c' }).count(), 2);
    assert.equal(await duplicateTaskResult.locator('.metadata-badge-tag', { hasText: '#work' }).count(), 2);

    // Clicking a property key with whitespace quotes it and does not query immediately.
    await metadataInput.fill('');
    await page.locator('.metadata-chip', { hasText: 'due date=' }).waitFor();
    await page.locator('.metadata-chip', { hasText: 'due date=' }).click();
    assert.equal(await metadataInput.inputValue(), '"due date"=');
    const quotedSelection = await metadataInput.evaluate((el) => ({
      focused: document.activeElement === el,
      start: el.selectionStart,
      end: el.selectionEnd,
    }));
    assert.equal(quotedSelection.focused, true);
    assert.equal(quotedSelection.start, '"due date"='.length);
    assert.equal(quotedSelection.end, '"due date"='.length);
    await page.waitForTimeout(200);
    assert.equal(await page.evaluate(() => window.metadataQueryCalls.includes('"due date"=')), false);
    assert.equal(await page.locator('.search-results [role="alert"]').count(), 0);

    // Typing incomplete status= manually still surfaces backend validation error.
    await metadataInput.fill('status=');
    await page.locator('.search-results [role="alert"]', { hasText: "Missing value in 'status='" }).waitFor();

    // Syntax error renders with role="alert".
    await metadataInput.fill('bad=');
    await page.locator('.search-results [role="alert"]', { hasText: 'Invalid metadata query syntax.' }).waitFor();

    // 4. Typing combined query displays matching note with property and tag badges (capped with overflow indicator).
    await metadataInput.fill('status=pending #work');
    const taskResult = page.locator('.search-metadata-result', { hasText: 'task.md' });
    await taskResult.waitFor();
    await page.locator('.search-results [role="status"]', { hasText: '1 match' }).waitFor();
    await taskResult.locator('.metadata-badge', { hasText: 'status=pending' }).waitFor();
    await taskResult.locator('.metadata-badge-tag', { hasText: '#work' }).waitFor();
    await taskResult.locator('.metadata-badge-more', { hasText: '+2' }).waitFor();

    // 5. Clicking a matching note opens it; clicking a malformed note opens it.
    await taskResult.click();
    await page.locator('.note-panel[data-note-path="task.md"]:not(.inactive)').waitFor();

    await metadataInput.fill('');
    await page.locator('.metadata-malformed-item', { hasText: 'broken.md' }).click();
    await page.locator('.note-panel[data-note-path="broken.md"]:not(.inactive)').waitFor();

    // 6. Scanning progress ticks do not churn metadata refreshes; ready transition refreshes once.
    const statusCallsBeforeScan = await page.evaluate(() => window.indexStatusCalls);
    await page.evaluate(() => {
      window.mockIndexStatus = { state: 'scanning', processed: 1, total: 3, error: null };
      window.mockState.dispatchEvent(new CustomEvent('change', { detail: { key: 'index_revision' } }));
    });
    await page.waitForFunction((prev) => window.indexStatusCalls > prev, statusCallsBeforeScan);
    await page.waitForTimeout(50);
    await page.evaluate(() => { window.metadataFacetCalls = 0; });
    await page.evaluate(() => {
      window.mockIndexStatus = { state: 'scanning', processed: 2, total: 3, error: null };
      window.mockState.dispatchEvent(new CustomEvent('change', { detail: { key: 'index_revision' } }));
      window.mockIndexStatus = { state: 'scanning', processed: 3, total: 3, error: null };
      window.mockState.dispatchEvent(new CustomEvent('change', { detail: { key: 'index_revision' } }));
    });
    await page.waitForTimeout(150);
    assert.equal(await page.evaluate(() => window.metadataFacetCalls), 0, 'Scanning index_revision ticks should not refresh metadata facets');

    await page.evaluate(() => {
      window.mockFacetVersion = 2;
      window.mockIndexStatus = { state: 'ready', processed: 3, total: 3, error: null };
      window.mockState.dispatchEvent(new CustomEvent('change', { detail: { key: 'index_revision' } }));
    });
    await page.locator('.metadata-chip', { hasText: '#urgent' }).waitFor();
    assert.equal(await page.evaluate(() => window.metadataFacetCalls), 1, 'Transition to ready should refresh metadata facets once');

    // 7. 180px minimum-width sidebar has no horizontal overflow in facets or results view.
    const handleBox = await page.locator('.file-tree .panel-resize-handle').boundingBox();
    assert.ok(handleBox, 'panel-resize-handle should be visible');
    await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(handleBox.x - 200, handleBox.y + handleBox.height / 2);
    await page.mouse.up();
    await page.waitForFunction(() => Math.round(document.querySelector('.file-tree').getBoundingClientRect().width) <= 181);
    const checkNarrowOverflow = async (label) => {
      const layout = await page.evaluate(() => {
        const tree = document.querySelector('.file-tree');
        const treeRect = tree.getBoundingClientRect();
        const group = document.querySelector('.search-mode-group');
        const controls = document.querySelector('.search-controls');
        const results = document.querySelector('.search-results');
        const buttons = Array.from(group.querySelectorAll('button'));
        const contentItems = Array.from(
          tree.querySelectorAll('.tree-heading, .file-search, .search-controls, .search-mode-group, .search-results, .metadata-facets, .metadata-chip, .search-metadata-result, .metadata-badge, .metadata-malformed-item'),
        );
        const overflowingContent = contentItems
          .filter((el) => el.getBoundingClientRect().right > treeRect.right + 1 || el.scrollWidth > el.clientWidth + 1)
          .map((el) => `${el.tagName}.${el.className}(scroll=${el.scrollWidth}/${el.clientWidth}, right+${Math.round(el.getBoundingClientRect().right - treeRect.right)})`);
        return {
          width: Math.round(treeRect.width),
          overflowingContent,
          groupOverflow: group.scrollWidth > group.clientWidth + 1,
          controlsOverflow: controls.scrollWidth > controls.clientWidth + 1,
          resultsOverflow: results.scrollWidth > results.clientWidth + 1,
          maxButtonHeight: Math.max(...buttons.map((b) => b.getBoundingClientRect().height)),
        };
      });
      assert.ok(layout.width <= 181, `${label}: expected ~180px sidebar, got ${layout.width}`);
      assert.equal(layout.groupOverflow, false, `${label}: .search-mode-group should not overflow horizontally`);
      assert.equal(layout.controlsOverflow, false, `${label}: .search-controls should not overflow horizontally`);
      assert.equal(layout.resultsOverflow, false, `${label}: .search-results should not overflow horizontally`);
      assert.deepEqual(layout.overflowingContent, [], `${label}: sidebar content overflowed`);
      assert.ok(layout.maxButtonHeight <= 24, `${label}: expected single-line mode buttons, got height ${layout.maxButtonHeight}`);
    };
    await checkNarrowOverflow('180px facets');
    await metadataInput.fill('status=pending #work');
    await page.locator('.search-metadata-result', { hasText: 'task.md' }).waitFor();
    await checkNarrowOverflow('180px results');

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.map((e) => e.message).join('; ')}`);
    console.log('Metadata filter Playwright checks passed');
  } finally {
    if (browser) await browser.close();
    vite.kill();
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
