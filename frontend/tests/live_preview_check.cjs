const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');

async function maybeScreenshot(page, filename) {
  const dir = process.env.SCREENSHOT_DIR;
  if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, filename) });
}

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
    page.on('pageerror', (err) => { console.error('PAGEERROR:', err.message); pageErrors.push(err); });
    page.on('console', (msg) => { if (msg.type() === 'error') console.error('CONSOLE_ERR:', msg.text()); });

    await page.route('**/mock-media*', async (route) => {
      const pngBytes = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mNk+M9Qz0AEYBxVSF+FAP5FDvcfRYWgAAAAAElFTkSuQmCC',
        'base64',
      );
      await route.fulfill({ status: 200, contentType: 'image/png', body: pngBytes });
    });

    await page.addInitScript((mediaEndpoint) => {
      window.__copiedText = null;
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async (text) => {
            window.__copiedText = text;
          },
        },
        configurable: true,
      });

      const state = new EventTarget();
      const notes = new Map([
        [
          'live.md',
          {
            content: [
              '# Heading One',
              '',
              '## Section Two',
              '',
              'Line with **bold text**, *italic text*, `inline code`, and [Target Note](target.md) here.',
              '',
              '- Bullet item',
              '- [ ] Task one',
              '- [x] Task done',
              '',
              '> Quoted wisdom',
              '',
              '---',
              '',
              '```ts',
              "const mode = 'live';",
              '```',
              '',
              '![Sample](sample.png)',
              '',
              'Tail line',
            ].join('\n'),
            version: '1',
            has_bom: false,
          },
        ],
        [
          'target.md',
          {
            content: '# Target Note\n\nOpened via Ctrl+Click.\n',
            version: '1',
            has_bom: false,
          },
        ],
        [
          'edge.md',
          {
            content: [
              '**one** middle **two**',
              '',
              '`a * b * c`',
              '',
              '```js',
              'const a = 1',
              'const b = 2',
            ].join('\n'),
            version: '1',
            has_bom: false,
          },
        ],
      ]);

      const treeSnapshot = {
        workspace_id: 'w',
        revision: 1,
        watcher_error: null,
        directories: [{
          workspace_id: 'w',
          path: '',
          items: [
            { name: 'live.md', is_directory: false, modified_time: null },
            { name: 'target.md', is_directory: false, modified_time: null },
            { name: 'edge.md', is_directory: false, modified_time: null },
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
            return { ok: true, version: nextVer };
          },
          resolve_note_link: async (_id, _from, href) => ({ path: href, fragment: '' }),
          media_url: async () => mediaEndpoint,
          get_index_status: async () => ({ state: 'ready', processed: 2, total: 2, error: null }),
          get_backlinks: async () => [],
        },
      };
    }, `${baseUrl}/mock-media`);

    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await page.locator('.workspace-picker > summary').click();
    await page.getByRole('button', { name: 'test', exact: true }).click();
    await page.getByRole('button', { name: 'live.md', exact: true }).click();
    const panel = page.locator('.note-panel[data-note-path="live.md"]');
    await panel.locator('.note-content.live-preview .cm-content').waitFor();

    // 1. Default mode is Live
    assert.equal(await panel.getByRole('button', { name: 'Live', exact: true }).getAttribute('aria-pressed'), 'true');

    // Move cursor to "Tail line" at the end so Heading One is idle
    await panel.locator('.cm-content').click();
    await page.keyboard.press('Control+End');
    await page.waitForTimeout(150);

    // 2. Idle Live Preview checks
    assert.equal(await panel.locator('.cm-lp-h1').textContent(), 'Heading One');
    assert.equal(await panel.locator('.cm-lp-bullet').count(), 1);
    assert.equal(await panel.locator('.cm-lp-checkbox').count(), 2);
    assert.equal(await panel.locator('.cm-lp-code-header .cm-lp-code-lang').textContent(), 'ts');
    assert.equal((await panel.locator('.cm-lp-code-header .cm-lp-code-copy').textContent()).trim(), '');
    assert.equal(await panel.locator('.cm-lp-image-block img').count(), 1);

    await maybeScreenshot(page, 'live_preview_idle.png');

    // 3. Node-level reveal: click inside "bold text"
    await panel.locator('.cm-lp-strong', { hasText: 'bold text' }).click();
    await page.waitForTimeout(180);
    const lineText = await panel.locator('.cm-line', { hasText: 'bold text' }).textContent();
    assert.ok(lineText.includes('**bold text**'), `Expected **bold text** revealed, got: ${lineText}`);
    assert.ok(!lineText.includes('*italic text*'), `Expected *italic text* markers hidden on same line, got: ${lineText}`);
    assert.ok(!lineText.includes('`inline code`'), `Expected inline code backticks hidden on same line, got: ${lineText}`);
    assert.ok(!lineText.includes('(target.md)'), `Expected link URL hidden on same line, got: ${lineText}`);

    await maybeScreenshot(page, 'live_preview_node_reveal.png');

    // 4. Task checkbox click toggles "[ ]" -> "[x]"
    const firstCheckbox = panel.locator('.cm-lp-checkbox').first();
    assert.equal(await firstCheckbox.isChecked(), false);
    await firstCheckbox.click();
    await page.waitForTimeout(100);
    assert.equal(await firstCheckbox.isChecked(), true);

    // 5. Pointerdown freeze check on Heading One
    const h1Line = panel.locator('.cm-lp-h1');
    const h1Box = await h1Line.boundingBox();
    await page.mouse.move(h1Box.x + 12, h1Box.y + h1Box.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(40);
    // While held down, "# " must still be hidden
    assert.equal(await h1Line.textContent(), 'Heading One');
    await page.mouse.up();
    await page.waitForTimeout(180);
    // After release, "# " reveals
    assert.equal(await h1Line.textContent(), '# Heading One');

    // 6. Plain click on link edits (stays on live.md), Ctrl+Click opens target.md
    const linkEl = panel.locator('.cm-lp-link', { hasText: 'Target Note' });
    await linkEl.click();
    await page.waitForTimeout(180);
    assert.equal(await page.locator('.note-panel:not(.inactive)').getAttribute('data-note-path'), 'live.md');
    assert.ok((await panel.locator('.cm-line', { hasText: 'Target Note' }).textContent()).includes('(target.md)'));

    await panel.locator('.cm-lp-link', { hasText: 'Target Note' }).click({ modifiers: ['Control'] });
    await page.locator('.note-panel[data-note-path="target.md"]:not(.inactive)').waitFor();

    // 7. Switch back to live.md, test Read mode icon-only copy button and Source mode preservation
    await page.getByRole('button', { name: 'live.md', exact: true }).click();
    await panel.getByRole('button', { name: 'Read', exact: true }).click();
    await panel.locator('.note-read .read-code-copy').waitFor();
    assert.equal((await panel.locator('.note-read .read-code-copy').textContent()).trim(), '');

    await panel.getByRole('button', { name: 'Source', exact: true }).click();
    await panel.locator('.cm-content').waitFor();
    assert.equal(await panel.locator('.cm-lp-h1').count(), 0);
    assert.equal(await panel.getByRole('button', { name: 'Source', exact: true }).getAttribute('aria-pressed'), 'true');

    await panel.getByRole('button', { name: 'Live', exact: true }).click();
    await panel.locator('.note-content.live-preview .cm-content').waitFor();

    // 8. Regression checks on edge.md: unclosed fenced code block & mid-typing emphasis
    await page.getByRole('button', { name: 'edge.md', exact: true }).click();
    const edgePanel = page.locator('.note-panel[data-note-path="edge.md"]');
    await edgePanel.locator('.note-content.live-preview .cm-content').waitFor();

    // Place cursor at start of line 1 ("**one** middle **two**"), outside the code block
    const firstLine = edgePanel.locator('.cm-line').first();
    await firstLine.click();
    await page.keyboard.press('Home');
    await page.waitForTimeout(150);

    // 8a. Unclosed fenced code block at EOF keeps last line visible and copies full body
    assert.equal(await edgePanel.locator('.cm-lp-codeblock-end-hidden').count(), 0);
    const codeLinesText = await edgePanel.locator('.cm-lp-codeblock').allTextContents();
    assert.ok(
      codeLinesText.some((t) => t.includes('const b = 2')),
      `Expected last line "const b = 2" to remain visible, got: ${JSON.stringify(codeLinesText)}`,
    );
    await edgePanel.locator('.cm-lp-code-copy').click();
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => window.__copiedText), 'const a = 1\nconst b = 2');

    // 8b. Cursor inside "middle" of "**one** middle **two**" must NOT bold "middle"
    await firstLine.click();
    await page.keyboard.press('Home');
    for (let i = 0; i < 11; i++) await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(150);
    const strongTexts = await firstLine.locator('.cm-lp-strong').allTextContents();
    assert.ok(
      !strongTexts.some((t) => t.includes('middle')),
      `Expected "middle" not to be bolded, got strong spans: ${JSON.stringify(strongTexts)}`,
    );

    // 8c. Cursor on "b" inside "`a * b * c`" must NOT italicize "b"
    const codeLine = edgePanel.locator('.cm-line', { hasText: 'a * b * c' });
    await codeLine.click();
    await page.keyboard.press('Home');
    for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(150);
    assert.equal(await codeLine.locator('.cm-lp-em').count(), 0);

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.map((e) => e.message).join('; ')}`);
    console.log('Live Preview V1 Playwright checks passed');
  } finally {
    if (browser) await browser.close();
    vite.kill();
  }
})();
