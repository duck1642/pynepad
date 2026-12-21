const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');

const SCREENSHOT_DIR = process.env.SCREENSHOT_DIR
  ? path.resolve(process.env.SCREENSHOT_DIR)
  : path.resolve(__dirname, '../../tmp/frontmatter-live-review');

(async () => {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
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
    const context = await browser.newContext({
      viewport: { width: 1280, height: 820 },
      permissions: ['clipboard-read', 'clipboard-write'],
    });
    const page = await context.newPage();
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err));

    const INITIAL_FM_CONTENT = [
      '---',
      'type: ["[Note](types/note.md)"]',
      'topics:',
      '  - "[matematik](../tags_as_notes/topics/matematik.md)"',
      '  - "[kumeler](../tags_as_notes/topics/kumeler.md)"',
      'flow_tags: ["[Alpha](alpha.md)", "[Beta](beta.md)"]',
      'creation_date: 2026-04-12 # keep comment',
      'update_date: 2026-12-08',
      'notes: |',
      '  line one',
      '  line two',
      '---',
      '',
      '# Heading One',
      '',
      'Paragraph below heading with Türkçe karakterler.',
    ].join('\n');

    await page.addInitScript(({ initialFm }) => {
      const notes = new Map([
        ['fm.md', { content: initialFm, version: '1', has_bom: false }],
        ['types/note.md', { content: '# Note Type\n\nTarget opened.\n', version: '1', has_bom: false }],
        ['../tags_as_notes/topics/matematik.md', { content: '# Matematik\n', version: '1', has_bom: false }],
        ['alpha.md', { content: '# Alpha\n', version: '1', has_bom: false }],
        ['unicode.md', {
          content: '---\r\ntitle: "Türkçe Başlık 🌰"\r\ntopics: ["[Kümeler](kumeler.md)"]\r\n---\r\n\r\n# Merhaba\r\n',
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
        ['comments.md', {
          content: [
            '---',
            '# Full-line comment',
            'title: "Quoted Title"',
            '  # Indented comment',
            'notes: |',
            '  # Not a comment inside block scalar',
            '---',
            '',
            '# After Comments',
          ].join('\n'),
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
            { name: 'unicode.md', is_directory: false, modified_time: null },
            { name: 'invalid.md', is_directory: false, modified_time: null },
            { name: 'unclosed.md', is_directory: false, modified_time: null },
            { name: 'comments.md', is_directory: false, modified_time: null },
          ],
          loading: false,
          stale: false,
          error: null,
        }],
      };

      window.__savedNotes = [];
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
            window.__savedNotes.push({ path: p, content });
            return { ok: true, version: nextVer };
          },
          resolve_note_link: async (_id, _from, href) => ({ path: href, fragment: '' }),
          media_url: async () => 'http://127.0.0.1:12345/mock-media',
          get_index_status: async () => ({ state: 'ready', processed: 4, total: 4, error: null }),
          get_backlinks: async () => [],
        },
      };
    }, { initialFm: INITIAL_FM_CONTENT });

    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await page.locator('.workspace-picker > summary').click();
    await page.getByRole('button', { name: 'test', exact: true }).click();
    await page.getByRole('button', { name: 'fm.md', exact: true }).click();

    const fmPanel = page.locator('.note-panel[data-note-path="fm.md"]');
    await fmPanel.locator('.cm-lp-fm-line').first().waitFor();

    // No old form card or controls should exist in Live Preview
    assert.equal(await fmPanel.locator('.cm-lp-fm-card').count(), 0);
    assert.equal(await fmPanel.locator('.cm-lp-fm-add-prop').count(), 0);
    assert.equal(await fmPanel.locator('.cm-lp-fm-item-add').count(), 0);
    assert.equal(await fmPanel.locator('.cm-lp-fm-item-remove').count(), 0);
    assert.equal(await fmPanel.locator('.cm-lp-fm-toggle').count(), 0);

    // 0. Initial selection in Live Preview starts below frontmatter
    const initialCaret = await fmPanel.evaluate((panel) => {
      const active = panel.querySelector('.cm-activeLine');
      const fmLines = panel.querySelectorAll('.cm-lp-fm-line');
      const lastFm = fmLines[fmLines.length - 1];
      const fmRect = lastFm ? lastFm.getBoundingClientRect() : null;
      const activeRect = active ? active.getBoundingClientRect() : null;
      return {
        notInFm: Boolean(active && !active.classList.contains('cm-lp-fm-line')),
        belowFm: Boolean(fmRect && activeRect && activeRect.top >= fmRect.bottom - 2),
      };
    });
    assert.ok(initialCaret.notInFm, 'Initial active line should be outside frontmatter');
    assert.ok(initialCaret.belowFm, 'Initial active line should be below frontmatter');

    // Capture passive Live YAML screenshot
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'passive.png') });

    // The closing fence and the following blank line must not jump on reveal.
    await page.setViewportSize({ width: 864, height: 800 });
    const fence = fmPanel.locator('.cm-lp-fm-bottom');
    const checkCaret = async (onFence) => {
      await fmPanel.locator('.cm-activeLine' + (onFence ? '.cm-lp-fm-bottom' : ':not(.cm-lp-fm-line)')).waitFor();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const line = await fmPanel.locator('.cm-activeLine').boundingBox();
      const caret = await fmPanel.locator('.cm-cursor-primary').boundingBox();
      assert.ok(caret && line && Math.abs(caret.y + caret.height / 2 - line.y - line.height / 2) < 3,
        'Caret should be centered on the active line');
    };
    await fence.click();
    await page.keyboard.press('End');
    await checkCaret(true);
    const activeFence = await fence.boundingBox();
    await page.keyboard.press('ArrowDown');
    await checkCaret(false);
    assert.ok(Math.abs((await fence.boundingBox()).height - activeFence.height) < 1);
    await page.keyboard.press('ArrowUp');
    await checkCaret(true);
    for (const modeLabel of ['Source', 'Live']) {
      const inlineBtn = fmPanel.locator(`.note-mode-group button[aria-label="${modeLabel}"]`);
      if (await inlineBtn.isVisible()) {
        await inlineBtn.click();
      } else {
        await fmPanel.locator('.note-more-menu > summary').click();
        await fmPanel.locator('.note-more-content button.note-more-compact-only', { hasText: modeLabel }).click();
      }
    }
    assert.equal(await fmPanel.locator('.cm-activeLine.cm-lp-fm-bottom').count(), 1);
    await page.setViewportSize({ width: 1280, height: 820 });

    // Save button starts disabled and stays disabled during passive navigation
    const saveBtn = fmPanel.getByRole('button', { name: 'Save', exact: true });
    assert.equal(await saveBtn.isDisabled(), true);

    // 1. Link color uses theme --link token
    const linkColorMatches = await fmPanel.evaluate(() => {
      const link = document.querySelector('.note-panel[data-note-path="fm.md"] .cm-lp-fm-link');
      if (!link) return false;
      const probe = document.createElement('span');
      probe.style.color = 'var(--link)';
      document.body.appendChild(probe);
      const expected = getComputedStyle(probe).color;
      probe.remove();
      return getComputedStyle(link).color === expected;
    });
    assert.equal(linkColorMatches, true, 'Expected .cm-lp-fm-link color to match var(--link)');

    // 2. Block list: plain left-click in middle of "matematik" edits (does NOT navigate), expands syntax & outer quotes, leaves kumeler collapsed
    const mathLink = fmPanel.locator('.cm-lp-fm-link', { hasText: 'matematik' });
    const mathBox = await mathLink.boundingBox();
    assert.ok(mathBox);
    await page.mouse.click(mathBox.x + mathBox.width / 2, mathBox.y + mathBox.height / 2);
    await page.waitForTimeout(80);
    // Still on fm.md (plain click edits)
    assert.equal(await page.locator('.note-panel[data-note-path="fm.md"]:not(.inactive)').count(), 1);
    // Active line shows destination for matematik but NOT for kumeler
    const activeDests = await fmPanel.locator('.cm-lp-fm-dest').allInnerTexts();
    assert.deepEqual(activeDests, ['../tags_as_notes/topics/matematik.md']);
    // Save still disabled after click only
    assert.equal(await saveBtn.isDisabled(), true);

    // Capture active link screenshot
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'active-link.png') });

    // Type one character in middle of matematik label, verify exact position on save and single undo restores original
    await page.keyboard.type('X');
    await page.waitForTimeout(80);
    assert.equal(await saveBtn.isDisabled(), false);
    await page.keyboard.press('Control+s');
    await page.waitForTimeout(100);
    const afterBlockType = await page.evaluate(() => window.__lastSaved?.content ?? '');
    assert.ok(
      /  - "\[m?a?t?e?m?a?t?i?k?X[a-z]*\]\(\.\.\/tags_as_notes\/topics\/matematik\.md\)"/.test(afterBlockType)
      && afterBlockType.includes('  - "[kumeler](../tags_as_notes/topics/kumeler.md)"')
      && !afterBlockType.includes('"[matematik]'),
      `Unexpected block edit saved content:\n${afterBlockType}`,
    );
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(80);
    await page.keyboard.press('Control+s');
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => window.__lastSaved?.content), INITIAL_FM_CONTENT);

    // 3. Flow list: single click in middle of "Alpha", type X, verify Beta unaffected, undo restores
    const alphaLink = fmPanel.locator('.cm-lp-fm-link', { hasText: 'Alpha' });
    const alphaBox = await alphaLink.boundingBox();
    assert.ok(alphaBox);
    await page.mouse.click(alphaBox.x + alphaBox.width / 2, alphaBox.y + alphaBox.height / 2);
    await page.waitForTimeout(80);
    assert.deepEqual(await fmPanel.locator('.cm-lp-fm-dest').allInnerTexts(), ['alpha.md']);
    await page.keyboard.type('X');
    await page.waitForTimeout(80);
    await page.keyboard.press('Control+s');
    await page.waitForTimeout(100);
    const afterFlowType = await page.evaluate(() => window.__lastSaved?.content ?? '');
    assert.ok(
      /flow_tags: \["\[[A-Za-z]*X[A-Za-z]*\]\(alpha\.md\)", "\[Beta\]\(beta\.md\)"\]/.test(afterFlowType)
      && !afterFlowType.includes('"[Alpha]'),
      `Unexpected flow edit saved content:\n${afterFlowType}`,
    );
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(80);
    await page.keyboard.press('Control+s');
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => window.__lastSaved?.content), INITIAL_FM_CONTENT);
    // Redo restores the X edit, then undo returns to original
    await page.keyboard.press('Control+y');
    await page.waitForTimeout(60);
    await page.keyboard.press('Control+s');
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => window.__lastSaved?.content), afterFlowType);
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(60);
    await page.keyboard.press('Control+s');
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => window.__lastSaved?.content), INITIAL_FM_CONTENT);

    // 4. Arrow navigation in/out and cross-line copy preserves raw YAML text
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(60);
    assert.equal(await saveBtn.isDisabled(), true, 'Arrow navigation must not mark note dirty');
    // Select first two lines of frontmatter via Home + Shift+ArrowDown and copy
    await fmPanel.locator('.cm-lp-fm-line', { hasText: 'creation_date' }).click();
    await page.keyboard.press('Home');
    await page.keyboard.press('Shift+End');
    await page.keyboard.press('Control+c');
    await page.waitForTimeout(60);
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    assert.ok(copied.includes('creation_date: 2026-04-12 # keep comment'), `Unexpected copied text: ${copied}`);

    // 5. Add new YAML line before closing ---, trigger temporary invalid YAML, verify recovery
    await fmPanel.locator('.cm-lp-fm-line', { hasText: 'update_date' }).click();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.type('status: a: b');
    await page.waitForTimeout(100);
    await fmPanel.locator('.cm-lp-fm-invalid-banner').waitFor();
    // Finish fixing YAML and verify automatic return to Live YAML
    for (let i = 0; i < 3; i++) await page.keyboard.press('Backspace');
    await page.keyboard.type('_ok');
    await page.waitForTimeout(100);
    assert.equal(await fmPanel.locator('.cm-lp-fm-invalid-banner').count(), 0);
    assert.ok(await fmPanel.locator('.cm-lp-fm-key', { hasText: 'status' }).isVisible());
    // Save, verify comment preservation & new line, then undo back to clean
    await page.keyboard.press('Control+s');
    await page.waitForTimeout(100);
    const savedWithStatus = await page.evaluate(() => window.__lastSaved?.content ?? '');
    assert.ok(savedWithStatus.includes('status: a_ok'));
    assert.ok(savedWithStatus.includes('creation_date: 2026-04-12 # keep comment'));

    // 6. Ctrl+Click opens target note in new tab (both collapsed and expanded)
    await fmPanel.locator('.cm-line', { hasText: 'Heading One' }).click();
    await page.waitForTimeout(60);
    const noteLink = fmPanel.locator('.cm-lp-fm-link', { hasText: 'Note' });
    await noteLink.click({ modifiers: ['Control'] });
    await page.locator('.note-panel[data-note-path="types/note.md"]:not(.inactive)').waitFor();
    await page.getByRole('button', { name: 'fm.md', exact: true }).click();
    await fmPanel.locator('.cm-lp-fm-line').first().waitFor();

    // Expanded link: plain click puts caret inside, then Ctrl+Click navigates
    await fmPanel.locator('.cm-lp-fm-link', { hasText: 'Note' }).click();
    await page.waitForTimeout(60);
    assert.equal(await fmPanel.locator('.cm-lp-fm-dest').count(), 1);
    await fmPanel.locator('.cm-lp-fm-link', { hasText: 'Note' }).click({ modifiers: ['Control'] });
    await page.locator('.note-panel[data-note-path="types/note.md"]:not(.inactive)').waitFor();
    await page.getByRole('button', { name: 'fm.md', exact: true }).click();
    await fmPanel.locator('.cm-lp-fm-line').first().waitFor();

    // Middle-click opens target note in new tab
    await fmPanel.locator('.cm-lp-fm-link', { hasText: 'Note' }).click({ button: 'middle' });
    await page.locator('.note-panel[data-note-path="types/note.md"]:not(.inactive)').waitFor();
    await page.getByRole('button', { name: 'fm.md', exact: true }).click();
    await fmPanel.locator('.cm-lp-fm-line').first().waitFor();

    // 7. Contents outline excludes frontmatter keys, jumpToHeading works, and body Live Preview is active
    assert.deepEqual(await page.locator('.note-outline a').allInnerTexts(), ['Heading One']);
    await page.locator('.note-outline a', { hasText: 'Heading One' }).click();
    await page.waitForTimeout(80);
    assert.ok((await fmPanel.locator('.cm-activeLine').textContent()).includes('Heading One'));
    assert.equal(await fmPanel.locator('.cm-lp-heading.cm-lp-h1', { hasText: 'Heading One' }).count(), 1);

    // 8. Narrow viewport (360px) keeps frontmatter readable without horizontal overflow
    const originalViewport = page.viewportSize();
    await page.setViewportSize({ width: 380, height: 700 });
    await page.waitForTimeout(100);
    const narrowOverflow = await fmPanel.evaluate((panel) => {
      const scroller = panel.querySelector('.cm-scroller');
      return scroller ? scroller.scrollWidth - scroller.clientWidth : 0;
    });
    assert.ok(narrowOverflow <= 4, `Expected no significant horizontal overflow at 380px, got ${narrowOverflow}px`);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'narrow.png') });
    if (originalViewport) {
      await page.setViewportSize(originalViewport);
      await page.waitForTimeout(80);
    }

    // 9. Read mode keeps compact card + plain left-click navigation
    await fmPanel.getByRole('button', { name: 'Read', exact: true }).click();
    await fmPanel.locator('.read-fm-card').waitFor();
    assert.equal(await fmPanel.locator('.read-fm-label').textContent(), 'frontmatter');
    await fmPanel.locator('.read-fm-link', { hasText: 'Note' }).click();
    await page.locator('.note-panel[data-note-path="types/note.md"]:not(.inactive)').waitFor();

    // 10. Source mode shows raw YAML untouched
    await page.getByRole('button', { name: 'fm.md', exact: true }).click();
    await fmPanel.getByRole('button', { name: 'Source', exact: true }).click();
    await fmPanel.locator('.cm-content').waitFor();
    assert.equal(await fmPanel.locator('.cm-lp-fm-line').count(), 0);
    assert.ok((await fmPanel.locator('.cm-content').textContent()).includes('status: a_ok'));

    // 11. Unicode / CRLF note renders cleanly and does not inherit SetextHeading2 bold styles
    await page.getByRole('button', { name: 'unicode.md', exact: true }).click();
    const uniPanel = page.locator('.note-panel[data-note-path="unicode.md"]');
    await uniPanel.locator('.cm-lp-fm-line').first().waitFor();
    assert.ok((await uniPanel.locator('.cm-lp-fm-link', { hasText: 'Kümeler' }).count()) === 1);
    const uniKeyStyle = await uniPanel.locator('.cm-lp-fm-key', { hasText: 'title' }).first().evaluate((el) => {
      const target = el.querySelector('span') ?? el;
      const style = getComputedStyle(target);
      const probe = document.createElement('span');
      probe.style.color = 'var(--ink-muted)';
      document.body.appendChild(probe);
      const expectedColor = getComputedStyle(probe).color;
      probe.remove();
      return { fontWeight: style.fontWeight, fontSize: parseFloat(style.fontSize), color: style.color, expectedColor };
    });
    assert.equal(uniKeyStyle.fontWeight, '400', `Expected normal font weight (400) inside Live YAML, got ${uniKeyStyle.fontWeight}`);
    assert.equal(uniKeyStyle.fontSize, 16, 'Live YAML should match the configured body size');
    assert.equal(uniKeyStyle.color, uniKeyStyle.expectedColor, `Expected key inner color to match var(--ink-muted), got ${uniKeyStyle.color}`);

    const uniLinkColor = await uniPanel.locator('.cm-lp-fm-link', { hasText: 'Kümeler' }).first().evaluate((el) => {
      const target = el.querySelector('span') ?? el;
      const probe = document.createElement('span');
      probe.style.color = 'var(--link)';
      document.body.appendChild(probe);
      const expectedColor = getComputedStyle(probe).color;
      probe.remove();
      return { actual: getComputedStyle(target).color, expected: expectedColor };
    });
    assert.equal(uniLinkColor.actual, uniLinkColor.expected, `Expected link inner color to match var(--link), got ${uniLinkColor.actual}`);

    // A short mapping followed by --- would otherwise inherit Setext heading styles.
    for (const mode of ['Source', 'Read', 'Live']) {
      await uniPanel.getByRole('button', { name: mode, exact: true }).click();
      const yaml = uniPanel.locator(mode === 'Read'
        ? '.read-fm-key, .read-fm-val, .read-fm-val *'
        : '.cm-yaml-line, .cm-yaml-line span');
      await yaml.first().waitFor();
      const sizes = await yaml.evaluateAll(nodes => [...new Set(nodes.map(n => getComputedStyle(n).fontSize))]);
      assert.deepEqual(sizes, [mode === 'Source' ? '14px' : '16px'], mode);
    }

    // 12. Invalid YAML note shows Invalid YAML banner in Live & Read, excluded from Contents
    await page.getByRole('button', { name: 'invalid.md', exact: true }).click();
    const invalidPanel = page.locator('.note-panel[data-note-path="invalid.md"]');
    await invalidPanel.locator('.cm-lp-fm-invalid-banner').waitFor();
    assert.equal(await invalidPanel.locator('.cm-lp-fm-invalid-banner').textContent(), 'Invalid YAML');
    assert.deepEqual(await page.locator('.note-outline a').allInnerTexts(), ['After Invalid']);
    await invalidPanel.getByRole('button', { name: 'Read', exact: true }).click();
    await invalidPanel.locator('.read-fm-invalid-banner').waitFor();
    assert.equal(await invalidPanel.locator('.read-fm-invalid-banner').textContent(), 'Invalid YAML');

    // 13. Unclosed --- renders as normal Markdown (<hr>), not frontmatter
    await page.getByRole('button', { name: 'unclosed.md', exact: true }).click();
    const unclosedPanel = page.locator('.note-panel[data-note-path="unclosed.md"]');
    await unclosedPanel.locator('.cm-content').waitFor();
    assert.equal(await unclosedPanel.locator('.cm-lp-fm-line').count(), 0);
    assert.equal(await unclosedPanel.locator('.cm-lp-fm-invalid-banner').count(), 0);
    await unclosedPanel.getByRole('button', { name: 'Read', exact: true }).click();
    await unclosedPanel.locator('.note-read hr').waitFor();

    // 14. Regression: YAML comment innermost span styling + stable font size on temporary invalid YAML (default & custom sizes)
    await page.getByRole('button', { name: 'comments.md', exact: true }).click();
    const commentsPanel = page.locator('.note-panel[data-note-path="comments.md"]');
    await commentsPanel.locator('.cm-lp-fm-line').first().waitFor();
    const inspectCommentStyles = () => commentsPanel.evaluate((root) => {
      const probe = document.createElement('span');
      probe.style.color = 'var(--ink-faint)';
      document.body.appendChild(probe);
      const faintColor = getComputedStyle(probe).color;
      probe.remove();
      const lines = Array.from(root.querySelectorAll('.cm-lp-fm-line'));
      const innermost = (line, needle) => {
        if (!line) return null;
        const w = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
        let n;
        while ((n = w.nextNode())) {
          if ((n.nodeValue || '').includes(needle) && n.parentElement) {
            const st = getComputedStyle(n.parentElement);
            return { color: st.color, fontStyle: st.fontStyle, fontSize: st.fontSize };
          }
        }
        return null;
      };
      const fullLine = lines.find((el) => (el.textContent || '').includes('Full-line comment'));
      const indentLine = lines.find((el) => (el.textContent || '').includes('Indented comment'));
      const scalarLine = lines.find((el) => (el.textContent || '').includes('Not a comment inside block scalar'));
      const titleLine = lines.find((el) => (el.textContent || '').includes('title:'));
      return {
        faintColor,
        titleFontSize: titleLine ? getComputedStyle(titleLine).fontSize : null,
        fullHash: innermost(fullLine, '#'),
        fullText: innermost(fullLine, 'Full-line comment'),
        indentHash: innermost(indentLine, '#'),
        indentText: innermost(indentLine, 'Indented comment'),
        scalarHash: innermost(scalarLine, '#'),
        scalarText: innermost(scalarLine, 'Not a comment inside'),
        bannerCount: root.querySelectorAll('.cm-lp-fm-invalid-banner').length,
      };
    });
    const commentCheck = await inspectCommentStyles();
    assert.equal(commentCheck.fullHash.fontStyle, 'italic', 'Full-line comment # must be italic');
    assert.equal(commentCheck.fullHash.color, commentCheck.faintColor, 'Full-line comment # must use --ink-faint');
    assert.equal(commentCheck.fullText.fontStyle, 'italic', 'Full-line comment text must be italic');
    assert.equal(commentCheck.fullText.color, commentCheck.faintColor, 'Full-line comment text must use --ink-faint');
    assert.equal(commentCheck.indentHash.fontStyle, 'italic', 'Indented comment # must be italic');
    assert.equal(commentCheck.indentHash.color, commentCheck.faintColor, 'Indented comment # must use --ink-faint');
    assert.equal(commentCheck.indentText.fontStyle, 'italic', 'Indented comment text must be italic');
    assert.equal(commentCheck.indentText.color, commentCheck.faintColor, 'Indented comment text must use --ink-faint');
    assert.equal(commentCheck.scalarHash.fontStyle, 'normal', 'Block scalar # must NOT be italic comment');
    assert.equal(commentCheck.scalarText.fontStyle, 'normal', 'Block scalar text must NOT be italic comment');
    assert.equal(commentCheck.titleFontSize, '16px', 'Valid Live YAML must follow body font size (16px)');

    // Break YAML temporarily, verify Live font size stays 16px, then undo
    await commentsPanel.locator('.cm-lp-fm-line').filter({ hasText: 'title:' }).first().click();
    await page.keyboard.press('End');
    await page.keyboard.type(': broken: value');
    await page.waitForTimeout(100);
    const invalidCheck = await inspectCommentStyles();
    assert.equal(invalidCheck.bannerCount, 1, 'Expected Invalid YAML banner while broken');
    assert.equal(invalidCheck.titleFontSize, '16px', 'Invalid Live YAML must stay at body font size (16px)');
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(100);
    const undoCheck = await inspectCommentStyles();
    assert.equal(undoCheck.bannerCount, 0, 'Expected Invalid YAML banner cleared after undo');
    assert.equal(undoCheck.titleFontSize, '16px', 'Valid Live YAML after undo must stay at body font size (16px)');

    // Verify custom body/mono sizes (body=18px, mono=13px) keep Live invalid YAML at 18px
    await page.evaluate(() => {
      document.documentElement.style.setProperty('--font-size-body', '18px');
      document.documentElement.style.setProperty('--font-size-mono', '13px');
    });
    const customValid = await inspectCommentStyles();
    assert.equal(customValid.titleFontSize, '18px', 'Valid Live YAML must follow custom body size (18px)');
    await commentsPanel.locator('.cm-lp-fm-line').filter({ hasText: 'title:' }).first().click();
    await page.keyboard.press('End');
    await page.keyboard.type(': broken: value');
    await page.waitForTimeout(100);
    const customInvalid = await inspectCommentStyles();
    assert.equal(customInvalid.bannerCount, 1);
    assert.equal(customInvalid.titleFontSize, '18px', 'Invalid Live YAML must follow custom body size (18px), not mono (13px)');
    await page.keyboard.press('Control+z');

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.map((e) => e.message).join('; ')}`);
    console.log('Frontmatter Live YAML Playwright checks passed');
  } finally {
    if (browser) await browser.close();
    vite.kill();
  }
})();
