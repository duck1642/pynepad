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
    const page = await browser.newPage({ viewport: { width: 1280, height: 820 } });
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err));

    await page.addInitScript(() => {
      const notes = new Map([
        ['fm.md', {
          content: [
            '---',
            'type: ["[Note](types/note.md)"]',
            'topics:',
            '  - "[Python](topics/python.md)"',
            '  - "[Desktop Apps](topics/desktop-apps.md)"',
            'creation_date: 2026-04-12',
            'update_date: 2026-12-08',
            '---',
            '',
            '# Heading One',
            '',
            'Paragraph below heading.',
          ].join('\n'),
          version: '1',
          has_bom: false,
        }],
        ['types/note.md', {
          content: '# Note Type\n\nTarget opened.\n',
          version: '1',
          has_bom: false,
        }],
        ['invalid.md', {
          content: [
            '---',
            'type: [[Note](types/note.md)]',
            'update_date: 2026-12-08',
            '---',
            '',
            '# After Invalid',
          ].join('\n'),
          version: '1',
          has_bom: false,
        }],
        ['unclosed.md', {
          content: '---\ntitle: Not Frontmatter\n\n# Real Heading\n',
          version: '1',
          has_bom: false,
        }],
      ]);

      const treeSnapshot = {
        workspace_id: 'w',
        revision: 1,
        watcher_error: null,
        directories: [{
          workspace_id: 'w',
          path: '',
          items: [
            { name: 'fm.md', is_directory: false, modified_time: null },
            { name: 'invalid.md', is_directory: false, modified_time: null },
            { name: 'unclosed.md', is_directory: false, modified_time: null },
          ],
          loading: false,
          stale: false,
          error: null,
        }],
      };

      window.pywebview = {
        state: new EventTarget(),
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
              fonts: { ui: ['system-ui'], body: ['Georgia', 'serif'], monospace: ['monospace'] },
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
          resolve_note_link: async (_id, _from, href) => ({ path: href, fragment: '' }),
          media_url: async () => 'http://127.0.0.1:12345/mock-media',
          get_index_status: async () => ({ state: 'ready', processed: 3, total: 3, error: null }),
          get_backlinks: async () => [],
        },
      };
    });

    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await page.locator('.workspace-picker > summary').click();
    await page.getByRole('button', { name: 'test', exact: true }).click();
    await page.getByRole('button', { name: 'fm.md', exact: true }).click();

    const fmPanel = page.locator('.note-panel[data-note-path="fm.md"]');
    await fmPanel.locator('.cm-lp-fm-card').waitFor();

    // 0. Initial selection in Live Preview starts below frontmatter (normal line height, not card height)
    const initialCaret = await fmPanel.evaluate((panel) => {
      const active = panel.querySelector('.cm-activeLine');
      const card = panel.querySelector('.cm-lp-fm-card');
      const cardRect = card ? card.getBoundingClientRect() : null;
      const activeRect = active ? active.getBoundingClientRect() : null;
      return {
        hasActiveOutsideCard: Boolean(active && (!card || !card.contains(active))),
        activeBelowCard: Boolean(cardRect && activeRect && activeRect.top >= cardRect.bottom - 2),
        activeHeight: activeRect ? activeRect.height : 0,
      };
    });
    assert.ok(initialCaret.hasActiveOutsideCard, 'Initial active line should be outside frontmatter card');
    assert.ok(initialCaret.activeBelowCard, 'Initial active line should be below frontmatter card');
    assert.ok(initialCaret.activeHeight > 0 && initialCaret.activeHeight < 45, `Expected normal line height, got ${initialCaret.activeHeight}`);

    // 1. Live Preview card: top-right toggle, comma-free 15px-gap horizontal list, no pill chips, pointer cursor on link
    assert.equal(await fmPanel.locator('.cm-lp-fm-toggle').textContent(), 'frontmatter');
    assert.equal(await fmPanel.locator('.cm-lp-fm-link', { hasText: 'Note' }).evaluate((el) => getComputedStyle(el).cursor), 'pointer');
    const listLayout = await fmPanel.locator('.cm-lp-fm-list').nth(1).evaluate((el) => {
      const style = getComputedStyle(el);
      return { display: style.display, columnGap: style.columnGap, text: el.textContent };
    });
    assert.equal(listLayout.display, 'flex');
    assert.equal(listLayout.columnGap, '15px');
    assert.ok(!listLayout.text.includes(','), `Expected comma-free list, got: ${listLayout.text}`);

    // 1b. Plain left-click on Live Preview frontmatter link opens target note directly
    await fmPanel.locator('.cm-lp-fm-link', { hasText: 'Note' }).click();
    await page.locator('.note-panel[data-note-path="types/note.md"]:not(.inactive)').waitFor();
    await page.getByRole('button', { name: 'fm.md', exact: true }).click();
    await fmPanel.locator('.cm-lp-fm-card').waitFor();

    // 2. Contents outline excludes frontmatter keys (update_date must NOT become Setext H2)
    assert.deepEqual(await page.locator('.note-outline a').allInnerTexts(), ['Heading One']);

    // 3. jumpToHeading jumps to exact heading line after frontmatter (offset > 0)
    await page.locator('.note-outline a', { hasText: 'Heading One' }).click();
    await page.waitForTimeout(100);
    assert.ok((await fmPanel.locator('.cm-activeLine').textContent()).includes('Heading One'));

    // 4. Toggle raw YAML in place via top-right "frontmatter" button and back
    await fmPanel.locator('.cm-lp-fm-toggle').click();
    await fmPanel.locator('.cm-lp-fm-raw-bar').waitFor();
    assert.equal(await fmPanel.locator('.cm-lp-fm-card').count(), 0);
    assert.ok((await fmPanel.locator('.cm-content').textContent()).includes('creation_date: 2026-04-12'));
    const rawStyle = await fmPanel.locator('.cm-lp-fm-raw-line span').first().evaluate((el) => {
      const style = getComputedStyle(el);
      return { fontSize: parseFloat(style.fontSize), fontWeight: style.fontWeight };
    });
    assert.ok(rawStyle.fontSize < 16, `Expected normal mono font size (< 16px) in raw YAML, got ${rawStyle.fontSize}`);
    assert.equal(rawStyle.fontWeight, '400', `Expected normal font weight (400) in raw YAML, got ${rawStyle.fontWeight}`);
    await fmPanel.locator('.cm-lp-fm-raw-bar .cm-lp-fm-toggle').click();
    await fmPanel.locator('.cm-lp-fm-card').waitFor();

    // 4b. Narrow pane/window keeps frontmatter values readable (no 1-char collapse) and avoids toggle overlap
    const originalViewport = page.viewportSize();
    await page.setViewportSize({ width: 380, height: 700 });
    await page.waitForTimeout(80);
    const narrowMetrics = await fmPanel.evaluate((panel) => {
      const val = panel.querySelector('.cm-lp-fm-val');
      const toggle = panel.querySelector('.cm-lp-fm-toggle');
      const valRect = val ? val.getBoundingClientRect() : null;
      const toggleRect = toggle ? toggle.getBoundingClientRect() : null;
      return {
        valWidth: valRect ? valRect.width : 0,
        nonOverlapping: Boolean(valRect && toggleRect && valRect.top >= toggleRect.bottom - 2),
      };
    });
    assert.ok(narrowMetrics.valWidth > 120, `Expected readable value width (> 120px) at 380px viewport, got ${narrowMetrics.valWidth}`);
    assert.ok(narrowMetrics.nonOverlapping, 'Expected frontmatter grid to clear top-right toggle on narrow viewport');
    if (originalViewport) {
      await page.setViewportSize(originalViewport);
      await page.waitForTimeout(80);
    }

    // 5. Read mode card + single-click link opening
    await fmPanel.getByRole('button', { name: 'Read', exact: true }).click();
    await fmPanel.locator('.read-fm-card').waitFor();
    assert.equal(await fmPanel.locator('.read-fm-label').textContent(), 'frontmatter');
    await fmPanel.locator('.read-fm-link', { hasText: 'Note' }).click();
    await page.locator('.note-panel[data-note-path="types/note.md"]:not(.inactive)').waitFor();

    // 6. Source mode leaves raw YAML untouched
    await page.getByRole('button', { name: 'fm.md', exact: true }).click();
    await fmPanel.getByRole('button', { name: 'Source', exact: true }).click();
    await fmPanel.locator('.cm-content').waitFor();
    assert.equal(await fmPanel.locator('.cm-lp-fm-card').count(), 0);
    assert.ok((await fmPanel.locator('.cm-content').textContent()).includes('creation_date: 2026-04-12'));

    // 7. Invalid YAML note shows Invalid YAML warning in Live & Read, and stays out of Contents
    await page.getByRole('button', { name: 'invalid.md', exact: true }).click();
    const invalidPanel = page.locator('.note-panel[data-note-path="invalid.md"]');
    await invalidPanel.locator('.cm-lp-fm-invalid-banner').waitFor();
    assert.equal(await invalidPanel.locator('.cm-lp-fm-invalid-banner').textContent(), 'Invalid YAML');
    assert.deepEqual(await page.locator('.note-outline a').allInnerTexts(), ['After Invalid']);
    await invalidPanel.getByRole('button', { name: 'Read', exact: true }).click();
    await invalidPanel.locator('.read-fm-invalid-banner').waitFor();
    assert.equal(await invalidPanel.locator('.read-fm-invalid-banner').textContent(), 'Invalid YAML');

    // 8. Unclosed --- renders as normal Markdown (<hr>), not frontmatter
    await page.getByRole('button', { name: 'unclosed.md', exact: true }).click();
    const unclosedPanel = page.locator('.note-panel[data-note-path="unclosed.md"]');
    await unclosedPanel.locator('.cm-content').waitFor();
    assert.equal(await unclosedPanel.locator('.cm-lp-fm-card').count(), 0);
    assert.equal(await unclosedPanel.locator('.cm-lp-fm-invalid-banner').count(), 0);
    await unclosedPanel.getByRole('button', { name: 'Read', exact: true }).click();
    await unclosedPanel.locator('.note-read hr').waitFor();

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.map((e) => e.message).join('; ')}`);
    console.log('Frontmatter Playwright checks passed');
  } finally {
    if (browser) await browser.close();
    vite.kill();
  }
})();
