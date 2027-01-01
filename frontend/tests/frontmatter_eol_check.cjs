const assert = require('node:assert/strict');
const { withVitePage } = require('./helpers/playwrightHarness.cjs');

(async () => {
  await withVitePage(async ({ page, baseUrl }) => {
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err));

    const INITIAL = [
      '---',
      'title: "Hello world"',
      'subtitle: "Second line"',
      'flow_tags: ["[Alpha](alpha.md)", "[Beta](beta.md)"]',
      '---',
      '',
      '# Heading',
      '',
      'Body text.',
    ].join('\n');

    await page.addInitScript(({ initial }) => {
      const notes = new Map([
        ['eol.md', { content: initial, version: '1', has_bom: false }],
        ['alpha.md', { content: '# Alpha\n', version: '1', has_bom: false }],
        ['beta.md', { content: '# Beta\n', version: '1', has_bom: false }],
      ]);

      const treeSnapshot = {
        workspace_id: 'w',
        revision: 1,
        watcher_error: null,
        directories: [{
          workspace_id: 'w',
          path: '',
          items: [
            { name: 'eol.md', is_directory: false, modified_time: null },
          ],
          loading: false,
          stale: false,
          error: null,
        }],
      };

      window.__lastSaved = null;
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
          save_note: async (_id, p, content) => {
            const nextVer = String(Number(notes.get(p)?.version ?? '1') + 1);
            notes.set(p, { content, version: nextVer, has_bom: false });
            window.__lastSaved = { path: p, content };
            return { ok: true, version: nextVer };
          },
          resolve_note_link: async (_id, _from, href) => ({ path: href, fragment: '' }),
          media_url: async () => 'http://127.0.0.1:12345/mock-media',
          get_index_status: async () => ({ state: 'ready', processed: 1, total: 1, error: null }),
          get_backlinks: async () => [],
        },
      };
    }, { initial: INITIAL });

    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await page.locator('.workspace-picker > summary').click();
    await page.getByRole('button', { name: 'test', exact: true }).click();
    await page.getByRole('button', { name: 'eol.md', exact: true }).click();

    const panel = page.locator('.note-panel[data-note-path="eol.md"]');
    await panel.locator('.cm-lp-fm-frame').first().waitFor();

    // Passive frame hides quotes on title: "Hello world"
    const passiveTitleText = (await panel.locator('.cm-lp-fm-scroll-line', { hasText: /^title:/ }).innerText()).trim();
    assert.equal(passiveTitleText, 'title: Hello world', `Expected passive quotes hidden, got: ${passiveTitleText}`);

    // Click title line to activate frontmatter, then Home to move caret onto `title:` (outside scalar)
    await panel.locator('.cm-lp-fm-scroll-line', { hasText: /^title:/ }).click();
    await panel.locator('.cm-lp-fm-line').first().waitFor();
    await page.keyboard.press('Home');
    await page.waitForTimeout(80);

    // 1. Active line ending in quoted scalar shows closing quote (and opening quote)
    const activeTitleInfo = await panel.locator('.cm-lp-fm-line.cm-activeLine').evaluate((el) => {
      const syntaxNodes = Array.from(el.querySelectorAll('.cm-lp-fm-syntax')).map((n) => n.textContent);
      return {
        text: el.textContent,
        syntaxNodes,
      };
    });
    assert.equal(activeTitleInfo.text, 'title: "Hello world"', `Expected visible quotes on active title line, got: ${activeTitleInfo.text}`);
    assert.ok(activeTitleInfo.syntaxNodes.includes('"'), 'Expected quote rendered with .cm-lp-fm-syntax');

    // Single End press lands at real line.to (after closing quote)
    await page.keyboard.press('End');
    await page.waitForTimeout(50);
    await page.keyboard.type('X');
    await page.waitForTimeout(50);
    await page.keyboard.press('Control+s');
    await page.waitForTimeout(100);
    const afterEndType = await page.evaluate(() => window.__lastSaved?.content ?? '');
    assert.ok(
      afterEndType.includes('title: "Hello world"X\n'),
      `Expected single End to land after closing quote, got:\n${afterEndType}`,
    );

    // Undo marker edit
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(80);

    // 2. Leaving the line to another frontmatter line hides title quotes again
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(80);
    const titleAfterLeave = (await panel.locator('.cm-lp-fm-line', { hasText: /^title:/ }).innerText()).trim();
    assert.equal(titleAfterLeave, 'title: Hello world', `Expected title quotes hidden after leaving line, got: ${titleAfterLeave}`);
    // Meanwhile active subtitle line shows its quotes
    const activeSubtitle = (await panel.locator('.cm-lp-fm-line.cm-activeLine').innerText()).trim();
    assert.equal(activeSubtitle, 'subtitle: "Second line"', `Expected subtitle quotes visible on active line, got: ${activeSubtitle}`);

    // 3. Flow-list line: caret on key keeps quotes and links collapsed
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Home');
    await page.waitForTimeout(80);
    const flowLineInfo = await panel.locator('.cm-lp-fm-line.cm-activeLine').evaluate((el) => ({
      destCount: el.querySelectorAll('.cm-lp-fm-dest').length,
      links: Array.from(el.querySelectorAll('.cm-lp-fm-link')).map((n) => n.textContent),
      syntaxTexts: Array.from(el.querySelectorAll('.cm-lp-fm-syntax')).map((n) => n.textContent),
    }));
    assert.equal(flowLineInfo.destCount, 0, 'Flow-list links must stay collapsed when caret is on key');
    assert.deepEqual(flowLineInfo.links, ['Alpha', 'Beta']);
    assert.equal(flowLineInfo.syntaxTexts.length, 0, 'Flow-list quotes must stay hidden when caret is on key');

    // Clicking inside Alpha expands only Alpha, leaving Beta collapsed
    const alphaLink = panel.locator('.cm-lp-fm-link', { hasText: 'Alpha' });
    await alphaLink.click();
    await page.waitForTimeout(80);
    const activeDests = await panel.locator('.cm-lp-fm-dest').allInnerTexts();
    assert.deepEqual(activeDests, ['alpha.md']);

    // Leaving frontmatter hides all quotes again
    await panel.locator('.cm-line', { hasText: 'Heading' }).click();
    await panel.locator('.cm-lp-fm-frame').first().waitFor();
    const passiveTitleAgain = (await panel.locator('.cm-lp-fm-scroll-line', { hasText: /^title:/ }).innerText()).trim();
    assert.equal(passiveTitleAgain, 'title: Hello world');

    // 4. Read-mode frontmatter remains intact (Unified Read renders passive frame widget)
    await panel.getByRole('button', { name: 'Read', exact: true }).click();
    await panel.locator('.read-mode .cm-lp-fm-frame').waitFor();
    assert.equal(await panel.locator('.cm-lp-fm-header .cm-lp-code-lang').textContent(), 'Frontmatter');
    const readTitleText = (await panel.locator('.cm-lp-fm-scroll-line', { hasText: /^title:/ }).innerText()).trim();
    assert.equal(readTitleText, 'title: Hello world', `Expected Read-mode quotes hidden, got: ${readTitleText}`);
    const readLinks = await panel.locator('.cm-lp-fm-link').allInnerTexts();
    assert.deepEqual(readLinks, ['Alpha', 'Beta']);

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.map((e) => e.message).join('; ')}`);
    console.log('Frontmatter EOL closing-quote Playwright check passed');
  }, {
    contextOptions: {
      viewport: { width: 1280, height: 820 },
    },
  });
})().catch((error) => { console.error(error); process.exit(1); });
