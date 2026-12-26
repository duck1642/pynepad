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

    const pendingVideoRoutes = [];
    const largeTextPreview = 'long preview line '.repeat(2400);
    const embeddedChildMarkdown = [
      '---',
      'title: Hidden embedded frontmatter',
      '---',
      '',
      '# Embedded child note',
      '',
      'This is **rendered** from the child note.',
      '',
      '[Sibling note](sibling.md)',
      '',
      '![Embedded image](../images/çay%20time.png)',
      '',
      '![Embedded audio](../media/voice.wav)',
      '',
      '![Nested note](../deep/grand.md)',
      '',
      '![Embedded code](../src/example.py)',
      '',
      '<script>window.__embeddedScriptRan = true</script>',
      '',
    ].join('\n') + largeTextPreview;
    let exampleBody = 'def greet(name):\n    return f"Hello, {name}"\n';
    let exampleReadCount = 0;
    let missingTextAvailable = false;
    let missingReadCount = 0;
    await page.route('**/mock-media*', async (route) => {
      const source = new URL(route.request().url()).searchParams.get('src');
      if (source === 'clip.mp4') {
        pendingVideoRoutes.push(route);
        return;
      }
      if (source === 'missing.mp4') {
        await route.fulfill({ status: 404, body: 'missing media' });
        return;
      }
      if (source === 'voice.wav' || source.endsWith('/voice.wav')) {
        const wav = Buffer.alloc(44 + 80);
        wav.write('RIFF', 0);
        wav.writeUInt32LE(wav.length - 8, 4);
        wav.write('WAVEfmt ', 8);
        wav.writeUInt32LE(16, 16);
        wav.writeUInt16LE(1, 20);
        wav.writeUInt16LE(1, 22);
        wav.writeUInt32LE(8000, 24);
        wav.writeUInt32LE(8000, 28);
        wav.writeUInt16LE(1, 32);
        wav.writeUInt16LE(8, 34);
        wav.write('data', 36);
        wav.writeUInt32LE(80, 40);
        await route.fulfill({ status: 200, contentType: 'audio/wav', body: wav });
        return;
      }
      const pngBytes = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAAFUlEQVR42mNk+M9Qz0AEYBxVSF+FAP5FDvcfRYWgAAAAAElFTkSuQmCC',
        'base64',
      );
      await route.fulfill({ status: 200, contentType: 'image/png', body: pngBytes });
    });

    await page.route('**/mock-file*', async (route) => {
      const filePath = new URL(route.request().url()).searchParams.get('path');
      if (filePath === 'src/example.py') {
        exampleReadCount += 1;
        const body = exampleBody;
        await route.fulfill({
          status: 200,
          contentType: 'text/plain; charset=utf-8',
          headers: { 'X-Acorn-Ok': '1', 'X-Acorn-Version': '1', 'X-Acorn-Bom': '0', 'X-Acorn-Size-Bytes': String(Buffer.byteLength(body)) },
          body,
        });
      } else if (filePath === 'notes.txt') {
        const body = 'Plain text preview with <b>literal markup</b>.\n';
        await route.fulfill({
          status: 200,
          contentType: 'text/plain; charset=utf-8',
          headers: { 'X-Acorn-Ok': '1', 'X-Acorn-Version': '1', 'X-Acorn-Bom': '0', 'X-Acorn-Size-Bytes': String(Buffer.byteLength(body)) },
          body,
        });
      } else if (filePath === 'large.txt') {
        await route.fulfill({
          status: 200,
          contentType: 'text/plain; charset=utf-8',
          headers: { 'X-Acorn-Ok': '1', 'X-Acorn-Version': '1', 'X-Acorn-Bom': '0', 'X-Acorn-Size-Bytes': String(Buffer.byteLength(largeTextPreview)) },
          body: largeTextPreview,
        });
      } else if (filePath === 'binary.txt') {
        await route.fulfill({
          status: 200,
          contentType: 'text/plain; charset=utf-8',
          headers: { 'X-Acorn-Ok': '0', 'X-Acorn-Reason': 'binary', 'X-Acorn-Size-Bytes': '256', 'X-Acorn-Max-Bytes': '2097152' },
          body: '',
        });
      } else if (filePath === 'oversized.txt') {
        await route.fulfill({
          status: 200,
          contentType: 'text/plain; charset=utf-8',
          headers: { 'X-Acorn-Ok': '0', 'X-Acorn-Reason': 'too_large', 'X-Acorn-Size-Bytes': '2100000', 'X-Acorn-Max-Bytes': '2097152' },
          body: '',
        });
      } else if (filePath === 'oversized.md') {
        await route.fulfill({
          status: 200,
          contentType: 'text/plain; charset=utf-8',
          headers: { 'X-Acorn-Ok': '0', 'X-Acorn-Reason': 'too_large', 'X-Acorn-Size-Bytes': '2100000', 'X-Acorn-Max-Bytes': '2097152' },
          body: '',
        });
      } else if (filePath === 'missing.py' && missingTextAvailable) {
        missingReadCount += 1;
        const body = 'def recovered():\n    return "now available"\n';
        await route.fulfill({
          status: 200,
          contentType: 'text/plain; charset=utf-8',
          headers: { 'X-Acorn-Ok': '1', 'X-Acorn-Version': '2', 'X-Acorn-Bom': '0', 'X-Acorn-Size-Bytes': String(Buffer.byteLength(body)) },
          body,
        });
      } else if (filePath === 'missing.py') {
        missingReadCount += 1;
        await route.fulfill({ status: 404, body: 'missing source' });
      } else {
        await route.fulfill({ status: 404, body: 'missing file' });
      }
    });

    await page.addInitScript(({ mediaEndpoint, embeddedChildMarkdown }) => {
      window.__copiedText = null;
      window.__clipboardShouldFail = false;
      window.__mediaPauseCount = 0;
      const originalPause = HTMLMediaElement.prototype.pause;
      HTMLMediaElement.prototype.pause = function (...args) {
        window.__mediaPauseCount += 1;
        return originalPause.apply(this, args);
      };
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async (text) => {
            if (window.__clipboardShouldFail) throw new Error('clipboard denied');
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
              '![Audio](voice.wav)',
              '',
              '![Video](clip.mp4)',
              '',
              '![Missing](missing.mp4)',
              '',
              '[Video file](clip.mp4)',
              '',
              '![Python source](src/example.py)',
              '',
              '![Plain text](notes.txt)',
              '',
              '![Long preview](large.txt)',
              '',
              '![Binary preview](binary.txt)',
              '',
              '![Oversized preview](oversized.txt)',
              '',
              '![Missing source](missing.py)',
              '',
              '![Embedded note](folder/child.md)',
              '',
              '![Self note](live.md)',
              '',
              '![Missing note](missing.md)',
              '',
              '![Outside note](../outside.md)',
              '',
              '![Oversized note](oversized.md)',
              '',
              '| Name | Role |',
              '| --- | --- |',
              '| Alpha | Editor |',
              '| Beta | Reader |',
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
          'folder/child.md',
          { content: embeddedChildMarkdown, version: '1', has_bom: false },
        ],
        [
          'folder/sibling.md',
          { content: '# Sibling Note\n\nOpened relative to the embedded note.\n', version: '1', has_bom: false },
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
        [
          'extra_table.md',
          {
            content: [
              '| ColA | ColB |',
              '| --- | --- |',
              '| One | Two | KeepThirdCell |',
            ].join('\n'),
            version: '1',
            has_bom: false,
          },
        ],
        [
          'table_delete.md',
          {
            content: [
              '| Col1 | Col2 | Col3 |',
              '| --- | --- | --- |',
              '| A1 | B1 | C1 |',
              '| A2 | B2 | C2 |',
            ].join('\n'),
            version: '1',
            has_bom: false,
          },
        ],
        [
          'list_cont.md',
          {
            content: [
              '- Root',
              '    - child',
              '      continuation',
              '    - [x] Task',
              '      task continuation',
              '    - [ ] Next',
              '      next continuation',
              '',
              'Paragraph after list.',
            ].join('\n'),
            version: '1',
            has_bom: false,
          },
        ],
        [
          'list_wrap.md',
          {
            content: [
              '- ROOTWRAP bullet item with enough prose so it reliably wraps onto multiple visual lines inside the editor pane without manual line breaks.',
              '    - SPACEWRAP nested bullet indented with four spaces that wraps onto at least two visual lines for hanging indent verification.',
              '\t- TABWRAP nested bullet indented with a real tab character that wraps onto at least two visual lines inside the editor pane.',
              '  \t- MIXEDWRAP nested bullet indented with two spaces plus a tab character that wraps onto multiple visual lines cleanly.',
              '- [ ] OPENTASK parent task item with enough descriptive text to wrap across at least two visual lines right after the checkbox.',
              '    - [x] DONETASK completed nested task item with a very long wrapping label that should span at least three visual lines while staying struck through only across the label text and never crossing the checkbox.',
              '    CONTWRAP physical continuation line indented with four spaces that also wraps onto a second visual line and preserves its own column.',
              '',
              '9. NINEWRAP ordered item number nine with enough words to wrap onto a second visual line neatly aligned under its text.',
              '10. TENWRAP ordered item number ten with enough words to wrap onto a second visual line neatly aligned under its text.',
              '11. ELEVENWRAP ordered item number eleven with enough words to wrap onto a second visual line neatly aligned under its text.',
              '',
              'After wrap list.',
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
            { name: 'folder', is_directory: true, modified_time: null },
            { name: 'edge.md', is_directory: false, modified_time: null },
            { name: 'extra_table.md', is_directory: false, modified_time: null },
            { name: 'table_delete.md', is_directory: false, modified_time: null },
            { name: 'list_cont.md', is_directory: false, modified_time: null },
            { name: 'list_wrap.md', is_directory: false, modified_time: null },
          ],
          loading: false,
          stale: false,
          error: null,
        }, {
          workspace_id: 'w',
          path: 'folder',
          items: [
            { name: 'child.md', is_directory: false, modified_time: null },
            { name: 'sibling.md', is_directory: false, modified_time: null },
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
          read_text_file: async (_id, p) => {
            if (p === 'src/example.py') return { ok: true, path: p, content: 'def greet(name):\n    return f"Hello, {name}"\n', version: '1', has_bom: false, size_bytes: 47 };
            const note = notes.get(p);
            if (note) return { ok: true, path: p, content: note.content, version: note.version, has_bom: note.has_bom, size_bytes: new TextEncoder().encode(note.content).length };
            throw new Error('fixture text file missing');
          },
          save_note: async (_id, p, content) => {
            const nextVer = String(Number(notes.get(p)?.version ?? '1') + 1);
            notes.set(p, { content, version: nextVer, has_bom: false });
            return { ok: true, version: nextVer };
          },
          resolve_note_link: async (_id, from, href) => {
            if (!href || /^(?:[a-z][a-z\d+.-]*:|\/\/|[\\/])/i.test(href)) throw new Error('invalid workspace path');
            const hash = href.indexOf('#');
            const rawPath = hash < 0 ? href : href.slice(0, hash);
            const fragment = hash < 0 ? '' : decodeURIComponent(href.slice(hash + 1));
            const decoded = decodeURIComponent(rawPath);
            if (decoded.includes('\\') || decoded.includes('?')) throw new Error('invalid workspace path');
            const segments = from.split('/').slice(0, -1);
            for (const segment of decoded.split('/')) {
              if (!segment || segment === '.') continue;
              if (segment === '..') {
                if (segments.length === 0) throw new Error('outside workspace');
                segments.pop();
              } else segments.push(segment);
            }
            return { path: segments.join('/'), fragment };
          },
          media_url: async () => mediaEndpoint,
          file_read_url: async () => mediaEndpoint.replace('/mock-media', '/mock-file'),
          get_index_status: async () => ({ state: 'ready', processed: 2, total: 2, error: null }),
          get_backlinks: async () => [],
        },
      };
    }, { mediaEndpoint: `${baseUrl}/mock-media`, embeddedChildMarkdown });

    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await page.locator('.workspace-picker > summary').click();
    await page.getByRole('button', { name: 'test', exact: true }).click();
    await page.getByRole('button', { name: 'live.md', exact: true }).click();
    const panel = page.locator('.note-panel[data-note-path="live.md"]');
    await panel.locator('.note-content.live-preview .cm-content').waitFor();

    // 1. Default mode is Live
    assert.equal(await panel.getByRole('button', { name: 'Live', exact: true }).getAttribute('aria-pressed'), 'true');

    // Move cursor to "Tail line" at the end so Heading One is idle
    await panel.evaluate((root) => {
      const content = root.querySelector('.cm-content');
      let tile = content?.cmTile || null;
      while (tile && tile.parent) tile = tile.parent;
      const view = tile?.view;
      if (!view) throw new Error('CodeMirror view unavailable');
      const end = view.state.doc.length;
      view.dispatch({ selection: { anchor: end } });
      view.focus();
    });
    await page.waitForTimeout(150);

    // 2. Idle Live Preview checks
    assert.equal(await panel.locator('.cm-lp-h1').textContent(), 'Heading One');
    assert.equal(await panel.locator('.cm-lp-bullet').count(), 1);
    assert.equal(await panel.locator('.cm-lp-checkbox').count(), 2);
    assert.equal(await panel.locator('.cm-lp-code-header .cm-lp-code-lang').textContent(), 'ts');
    assert.equal((await panel.locator('.cm-lp-code-header .cm-lp-code-copy').textContent()).trim(), '');
    const liveWrapBtn = panel.locator('.cm-lp-code-header .cm-lp-code-wrap');
    assert.equal(await liveWrapBtn.getAttribute('aria-pressed'), 'false');
    await liveWrapBtn.click();
    await page.waitForTimeout(80);
    assert.equal(await panel.locator('.cm-lp-code-header .cm-lp-code-wrap').getAttribute('aria-pressed'), 'true');
    assert.ok((await panel.locator('.cm-lp-codeblock.cm-lp-codeblock-wrapped').count()) > 0);
    await panel.locator('.cm-lp-code-header .cm-lp-code-wrap').click();
    await page.waitForTimeout(80);
    assert.equal(await panel.locator('.cm-lp-code-header .cm-lp-code-wrap').getAttribute('aria-pressed'), 'false');
    assert.equal(await panel.locator('.cm-lp-codeblock.cm-lp-codeblock-wrapped').count(), 0);
    assert.equal(await panel.locator('.cm-lp-image-block img').count(), 1);
    const liveAudio = panel.locator('.cm-lp-audio');
    const liveVideo = panel.locator('.cm-lp-video');
    await liveAudio.waitFor();
    await liveVideo.waitFor();
    await panel.locator('.cm-lp-media-fallback').waitFor();
    assert.equal(await liveAudio.evaluate((el) => el.controls), true, 'Live audio uses native controls');
    assert.equal(await liveVideo.evaluate((el) => el.controls), true, 'Live video uses native controls');
    assert.ok((await panel.locator('.cm-lp-media-fallback').textContent()).includes('missing or format unsupported'));

    await panel.evaluate((root) => {
      const content = root.querySelector('.cm-content');
      let tile = content?.cmTile || null;
      while (tile && tile.parent) tile = tile.parent;
      const view = tile?.view;
      if (!view) throw new Error('CodeMirror view unavailable');
      const pos = view.state.doc.toString().indexOf('![Python source]');
      if (pos < 0) throw new Error('Python embed fixture missing');
      root.querySelector('.cm-scroller').scrollTop = view.lineBlockAt(pos).top;
    });
    await page.waitForTimeout(120);
    const livePythonEmbed = panel.locator('.cm-lp-text-embed').filter({ hasText: 'Python source' });
    await livePythonEmbed.waitFor({ timeout: 3000 });
    await livePythonEmbed.locator('.cm-lp-text-embed-code code').waitFor();
    assert.ok((await livePythonEmbed.locator('.cm-lp-text-embed-code').textContent()).includes('def greet(name):'));
    await page.waitForFunction(() => document.querySelectorAll('.cm-lp-text-embed-code code span').length > 0);
    const plainEmbed = panel.locator('.cm-lp-text-embed').filter({ hasText: 'Plain text' });
    await plainEmbed.locator('.cm-lp-text-embed-code').waitFor();
    assert.equal(await plainEmbed.locator('.cm-lp-text-embed-code b').count(), 0, 'Embedded text is never interpreted as HTML');
    assert.ok((await plainEmbed.locator('.cm-lp-text-embed-code').textContent()).includes('<b>literal markup</b>'));
    const longEmbed = panel.locator('.cm-lp-text-embed').filter({ hasText: 'Long preview' });
    await longEmbed.locator('.cm-lp-text-embed-code').waitFor();
    assert.equal((await longEmbed.locator('.cm-lp-text-embed-code').textContent()).length, 32000, 'Preview content is capped at 32k characters');
    assert.ok((await longEmbed.locator('.cm-lp-text-embed-truncated').textContent()).includes('Open the file'));
    assert.ok((await panel.locator('.cm-lp-text-embed-status').allTextContents()).some((text) => text.includes('binary data')));
    assert.ok((await panel.locator('.cm-lp-text-embed-status').allTextContents()).some((text) => text.includes('limited to 2 MB')));
    assert.ok((await panel.locator('.cm-lp-text-embed-status').allTextContents()).some((text) => text.includes('file may be missing')));

    await page.evaluate(() => { window.__copiedText = null; });
    await livePythonEmbed.getByRole('button', { name: 'Copy preview text' }).click();
    await page.waitForFunction(() => window.__copiedText?.includes('def greet(name):'));
    await page.evaluate(() => { window.__clipboardShouldFail = true; });
    await livePythonEmbed.getByRole('button', { name: 'Copy preview text' }).click();
    await livePythonEmbed.getByText('Could not copy this preview.').waitFor();
    assert.equal(await livePythonEmbed.getByRole('button', { name: 'Copy preview text' }).textContent(), 'Copy failed');
    await page.evaluate(() => { window.__clipboardShouldFail = false; });
    await livePythonEmbed.getByRole('button', { name: 'Open src/example.py' }).click();
    await page.locator('.note-panel[data-note-path="src/example.py"][data-editor-kind="text"]').waitFor();
    await page.getByRole('button', { name: 'live.md', exact: true }).click();
    await panel.locator('.note-content.live-preview .cm-content').waitFor();

    await panel.evaluate((root) => {
      const content = root.querySelector('.cm-content');
      let tile = content?.cmTile || null;
      while (tile && tile.parent) tile = tile.parent;
      const view = tile?.view;
      if (!view) throw new Error('CodeMirror view unavailable');
      const pos = view.state.doc.toString().indexOf('![Embedded note]');
      if (pos < 0) throw new Error('Markdown note embed fixture missing');
      root.querySelector('.cm-scroller').scrollTop = view.lineBlockAt(pos).top;
    });
    const liveNoteEmbed = panel.locator('.cm-lp-note-embed').filter({ hasText: 'Embedded note' });
    await liveNoteEmbed.locator('.cm-lp-note-embed-body h1', { hasText: 'Embedded child note' }).waitFor();
    assert.ok(!(await liveNoteEmbed.locator('.cm-lp-note-embed-body').textContent()).includes('Hidden embedded frontmatter'));
    assert.ok((await liveNoteEmbed.locator('.cm-lp-note-embed-body strong').textContent()).includes('rendered'));
    assert.equal(await liveNoteEmbed.locator('.cm-lp-note-embed-body .cm-lp-note-embed').count(), 0, 'Nested note embeds remain links');
    assert.equal(await liveNoteEmbed.locator('.note-embed-nested-link').textContent(), 'Nested note');
    await liveNoteEmbed.locator('.cm-lp-note-embed-truncated').waitFor();
    await liveNoteEmbed.locator('.cm-lp-text-embed-code code').waitFor();
    const liveEmbeddedImage = liveNoteEmbed.locator('.cm-lp-note-embed-body img[alt="Embedded image"]');
    await liveEmbeddedImage.waitFor();
    assert.equal(await liveEmbeddedImage.evaluate((img) => new URL(img.src).searchParams.get('note')), 'folder/child.md');
    assert.equal(await liveEmbeddedImage.evaluate((img) => new URL(img.src).searchParams.get('src')), '../images/%C3%A7ay%20time.png');
    assert.equal(await liveEmbeddedImage.evaluate((img) => decodeURIComponent(new URL(img.src).searchParams.get('src'))), '../images/çay time.png');
    const liveEmbeddedAudio = liveNoteEmbed.locator('.read-audio[aria-label="Embedded audio"]');
    await liveEmbeddedAudio.waitFor();
    assert.equal(await liveEmbeddedAudio.evaluate((audio) => audio.controls), true);
    assert.equal(await liveEmbeddedAudio.evaluate((audio) => new URL(audio.src).searchParams.get('note')), 'folder/child.md');
    assert.equal(await page.evaluate(() => Boolean(window.__embeddedScriptRan)), false, 'Embedded HTML is sanitized');
    await panel.evaluate((root) => { root.querySelector('.cm-scroller').scrollTop = 0; });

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
    await h1Line.scrollIntoViewIfNeeded();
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

    // 6. Idle link has pointer cursor and plain left-click opens target.md; moving cursor inside reveals syntax with text cursor
    const linkEl = panel.locator('.cm-lp-link', { hasText: 'Target Note' });
    assert.equal(await linkEl.evaluate((el) => getComputedStyle(el).cursor), 'pointer');
    const pausesBeforeTabSwitch = await page.evaluate(() => window.__mediaPauseCount);
    await linkEl.click();
    await page.locator('.note-panel[data-note-path="target.md"]:not(.inactive)').waitFor();
    await page.waitForFunction((previous) => window.__mediaPauseCount > previous, pausesBeforeTabSwitch);

    await page.getByRole('button', { name: 'live.md', exact: true }).click();
    await panel.locator('.cm-content').waitFor();
    const linkLine = panel.locator('.cm-line', { hasText: 'Target Note' });
    await linkLine.click({ position: { x: 4, y: 10 } });
    await page.keyboard.press('End');
    for (let i = 0; i < 8; i++) {
      await page.keyboard.press('ArrowLeft');
    }
    await page.waitForTimeout(180);
    assert.ok((await linkLine.textContent()).includes('(target.md)'));
    assert.equal(
      await panel.locator('.cm-lp-link', { hasText: 'Target Note' }).evaluate((el) => getComputedStyle(el).cursor),
      'text',
    );

    // 7. Switch back to live.md, test Read mode icon-only copy button and Source mode preservation
    await page.getByRole('button', { name: 'live.md', exact: true }).click();
    await panel.getByRole('button', { name: 'Read', exact: true }).click();
    await panel.locator('.note-read .read-code-copy').waitFor();
    const readPythonEmbed = panel.locator('.note-read .read-text-embed').filter({ hasText: 'Python source' });
    await readPythonEmbed.locator('.read-text-embed-code code').waitFor();
    assert.ok((await readPythonEmbed.locator('.read-text-embed-code').textContent()).includes('def greet(name):'));
    const readNoteEmbed = panel.locator('.read-note-embed').filter({ hasText: 'Embedded note' });
    await readNoteEmbed.locator('.read-note-embed-body h1', { hasText: 'Embedded child note' }).waitFor();
    assert.ok(!(await readNoteEmbed.locator('.read-note-embed-body').textContent()).includes('Hidden embedded frontmatter'));
    assert.ok((await readNoteEmbed.locator('.read-note-embed-body strong').textContent()).includes('rendered'));
    assert.equal(await readNoteEmbed.locator('.read-note-embed-body .read-note-embed').count(), 0, 'Nested note embeds remain links');
    assert.equal(await readNoteEmbed.locator('.note-embed-nested-link').textContent(), 'Nested note');
    await readNoteEmbed.locator('.read-note-embed-truncated').waitFor();
    await readNoteEmbed.locator('.read-text-embed-code code').waitFor();
    const readEmbeddedImage = readNoteEmbed.locator('.read-note-embed-body img[alt="Embedded image"]');
    await readEmbeddedImage.waitFor();
    assert.equal(await readEmbeddedImage.evaluate((img) => new URL(img.src).searchParams.get('note')), 'folder/child.md');
    assert.equal(await readEmbeddedImage.evaluate((img) => new URL(img.src).searchParams.get('src')), '../images/%C3%A7ay%20time.png');
    assert.equal(await readEmbeddedImage.evaluate((img) => decodeURIComponent(new URL(img.src).searchParams.get('src'))), '../images/çay time.png');
    const readEmbeddedAudio = readNoteEmbed.locator('.read-audio[aria-label="Embedded audio"]');
    await readEmbeddedAudio.waitFor();
    assert.equal(await readEmbeddedAudio.evaluate((audio) => audio.controls), true);
    assert.equal(await readEmbeddedAudio.evaluate((audio) => new URL(audio.src).searchParams.get('note')), 'folder/child.md');
    await panel.locator('.read-note-embed').filter({ hasText: 'Self note' }).getByText('A note cannot embed itself.').waitFor();
    await panel.locator('.read-note-embed').filter({ hasText: 'Missing note' }).getByText('Could not load this note preview.', { exact: false }).waitFor();
    await panel.locator('.read-note-embed').filter({ hasText: 'Outside note' }).getByText('Could not load this note preview.', { exact: false }).waitFor();
    await panel.locator('.read-note-embed').filter({ hasText: 'Oversized note' }).getByText('Markdown preview is limited to 2 MB.').waitFor();
    assert.equal(await page.evaluate(() => Boolean(window.__embeddedScriptRan)), false, 'Embedded HTML is sanitized in Read');
    assert.ok((await panel.locator('.note-read .read-text-embed-status').allTextContents()).some((text) => text.includes('binary data')));
    assert.ok((await panel.locator('.note-read .read-text-embed-status').allTextContents()).some((text) => text.includes('limited to 2 MB')));
    assert.ok((await panel.locator('.note-read .read-text-embed-status').allTextContents()).some((text) => text.includes('file may be missing')));
    const exampleReadsBeforeExternalChange = exampleReadCount;
    const missingReadsBeforeExternalChange = missingReadCount;
    exampleBody = 'def updated_from_disk():\n    return "fresh contents"\n';
    missingTextAvailable = true;
    await page.waitForTimeout(100);
    assert.ok((await readPythonEmbed.locator('.read-text-embed-code').textContent()).includes('def greet(name):'), 'A mounted Read preview stays unchanged until it is remounted');
    assert.ok((await panel.locator('.note-read .read-text-embed-status').allTextContents()).some((text) => text.includes('file may be missing')), 'A mounted error preview stays unchanged until it is remounted');
    const readAudio = panel.locator('.note-read audio[aria-label="Audio"]');
    const readVideo = panel.locator('.note-read video[aria-label="Video"]');
    await readAudio.waitFor();
    await readVideo.waitFor();
    await panel.locator('.note-read .read-media-fallback').waitFor();
    assert.equal(await readAudio.evaluate((el) => el.controls), true, 'Read audio uses native controls');
    assert.equal(await readVideo.evaluate((el) => el.controls), true, 'Read video uses native controls');
    assert.ok(await panel.locator('.note-read a').filter({ hasText: 'Video file' }).count() === 1, 'Ordinary Markdown video link stays a link');
    assert.equal((await panel.locator('.note-read .read-code-copy').textContent()).trim(), '');
    const readWrapBtn = panel.locator('.note-read .read-code-wrap');
    assert.equal(await readWrapBtn.getAttribute('aria-pressed'), 'false');
    await readWrapBtn.click();
    assert.equal(await readWrapBtn.getAttribute('aria-pressed'), 'true');
    assert.equal(await panel.locator('.note-read .read-code-block.wrapped').count(), 1);

    await panel.getByRole('button', { name: 'Source', exact: true }).click();
    await panel.locator('.cm-content').waitFor();
    assert.equal(await panel.locator('.cm-lp-h1').count(), 0);
    const sourceText = await panel.evaluate((root) => {
      const content = root.querySelector('.cm-content');
      let tile = content?.cmTile || null;
      while (tile && tile.parent) tile = tile.parent;
      if (!tile?.view) throw new Error('CodeMirror view unavailable');
      return tile.view.state.doc.toString();
    });
    assert.ok(sourceText.includes('![Audio](voice.wav)'));
    assert.ok(sourceText.includes('![Video](clip.mp4)'));
    assert.ok(sourceText.includes('![Missing](missing.mp4)'));
    assert.ok(sourceText.includes('![Python source](src/example.py)'));
    assert.ok(sourceText.includes('![Plain text](notes.txt)'));
    assert.ok(sourceText.includes('![Oversized preview](oversized.txt)'));
    assert.ok(sourceText.includes('![Embedded note](folder/child.md)'));
    assert.ok(sourceText.includes('![Self note](live.md)'));
    assert.ok(sourceText.includes('![Oversized note](oversized.md)'));
    assert.equal(await panel.getByRole('button', { name: 'Source', exact: true }).getAttribute('aria-pressed'), 'true');

    await panel.getByRole('button', { name: 'Read', exact: true }).click();
    const refreshedReadPython = panel.locator('.note-read .read-text-embed').filter({ hasText: 'Python source' });
    await refreshedReadPython.getByText('def updated_from_disk()', { exact: false }).waitFor();
    const recoveredReadEmbed = panel.locator('.note-read .read-text-embed').filter({ hasText: 'Missing source' });
    await recoveredReadEmbed.getByText('def recovered()', { exact: false }).waitFor();
    assert.ok(exampleReadCount > exampleReadsBeforeExternalChange, 'Remounting Read rereads a previously successful embed');
    assert.ok(missingReadCount > missingReadsBeforeExternalChange, 'Remounting Read retries a previously failed embed');

    const exampleReadsBeforeLiveRemount = exampleReadCount;
    exampleBody = 'def refreshed_in_live():\n    return "visible again"\n';
    await panel.getByRole('button', { name: 'Source', exact: true }).click();
    await panel.locator('.cm-content').waitFor();
    await panel.getByRole('button', { name: 'Live', exact: true }).click();
    await panel.locator('.note-content.live-preview .cm-content').waitFor();
    await panel.evaluate((root) => {
      const content = root.querySelector('.cm-content');
      let tile = content?.cmTile || null;
      while (tile && tile.parent) tile = tile.parent;
      const view = tile?.view;
      if (!view) throw new Error('CodeMirror view unavailable');
      const pos = view.state.doc.toString().indexOf('![Python source]');
      if (pos < 0) throw new Error('Python embed fixture missing');
      root.querySelector('.cm-scroller').scrollTop = view.lineBlockAt(pos).top;
    });
    const refreshedLivePython = panel.locator('.cm-lp-text-embed').filter({ hasText: 'Python source' });
    await refreshedLivePython.getByText('def refreshed_in_live()', { exact: false }).waitFor();
    assert.ok(exampleReadCount > exampleReadsBeforeLiveRemount, 'Remounting a visible Live embed rereads changed contents');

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

    // 9. Table checks on live.md: rounded content-fit grid, cell editing, hover-only + add row/col, wide scroll, Read parity
    await page.getByRole('button', { name: 'live.md', exact: true }).click();
    await panel.evaluate((root) => {
      const content = root.querySelector('.cm-content');
      let tile = content?.cmTile || null;
      while (tile && tile.parent) tile = tile.parent;
      const view = tile?.view;
      if (!view) throw new Error('CodeMirror view unavailable');
      const pos = view.state.doc.toString().indexOf('| Name | Role |');
      if (pos < 0) throw new Error('Table fixture missing');
      root.querySelector('.cm-scroller').scrollTop = view.lineBlockAt(pos).top;
    });
    await page.waitForTimeout(100);
    await panel.locator('.cm-lp-table').waitFor();
    const tableMetrics = await panel.evaluate((root) => {
      const tbl = root.querySelector('.cm-lp-table');
      const editor = root.querySelector('.cm-content');
      const addCol = root.querySelector('.cm-lp-table-add-col');
      const addRow = root.querySelector('.cm-lp-table-add-row');
      return {
        borderRadius: getComputedStyle(tbl).borderRadius,
        tableWidth: tbl.getBoundingClientRect().width,
        editorWidth: editor.getBoundingClientRect().width,
        addColOpacity: getComputedStyle(addCol).opacity,
        addRowOpacity: getComputedStyle(addRow).opacity,
      };
    });
    assert.equal(tableMetrics.borderRadius, '8px');
    assert.ok(tableMetrics.tableWidth < tableMetrics.editorWidth, 'Short table should be content-fit, narrower than editor');
    assert.equal(tableMetrics.addColOpacity, '0');
    assert.equal(tableMetrics.addRowOpacity, '0');

    // Edit first body cell and verify Save becomes enabled WHILE focus stays in cell
    const saveBtn = panel.getByRole('button', { name: 'Save', exact: true });
    if (!(await saveBtn.isDisabled())) {
      await saveBtn.click();
      await page.waitForFunction(() => {
        const btn = document.querySelector('.note-panel[data-note-path="live.md"] button[aria-label="Save"]');
        return btn && btn.disabled;
      });
    }
    assert.equal(await saveBtn.isDisabled(), true, 'Save should start disabled before table edit');
    const firstTableCell = panel.locator('.cm-lp-table tbody td').first();
    await firstTableCell.click();
    await page.keyboard.press('Control+a');
    await page.keyboard.type('EditedCell');
    await page.waitForTimeout(80);
    assert.equal(await saveBtn.isDisabled(), false, 'Save must become enabled immediately on cell input before blur');
    assert.equal(
      await firstTableCell.evaluate((el) => document.activeElement === el),
      true,
      'Edited table cell must keep focus during live CM sync',
    );
    await panel.locator('.cm-line').last().click();
    await page.waitForTimeout(120);

    // Hover add-col zone to add columns until wide, then hover add-row zone
    const addColZone = panel.locator('.cm-lp-table-add-col-zone');
    for (let i = 0; i < 6; i++) {
      await addColZone.hover();
      await panel.locator('.cm-lp-table-add-col').click();
      await page.waitForTimeout(60);
    }
    assert.equal(await panel.locator('.cm-lp-table thead th').count(), 8);
    const wideMetrics = await panel.evaluate((root) => {
      const scroll = root.querySelector('.cm-lp-table-scroll');
      const tbl = root.querySelector('.cm-lp-table');
      const addColBtn = root.querySelector('.cm-lp-table-add-col');
      const block = root.querySelector('.cm-lp-table-block');
      return {
        scrollClientW: scroll.clientWidth,
        tableW: tbl.getBoundingClientRect().width,
        addColRight: addColBtn.getBoundingClientRect().right,
        blockRight: block.getBoundingClientRect().right,
      };
    });
    assert.ok(wideMetrics.tableW > wideMetrics.scrollClientW, 'Wide table should overflow horizontally inside .cm-lp-table-scroll');
    assert.ok(wideMetrics.addColRight <= wideMetrics.blockRight + 2, 'Add-column button must stay inside table block bounds');

    await panel.locator('.cm-lp-table-add-row-zone').hover();
    await panel.locator('.cm-lp-table-add-row').click();
    await page.waitForTimeout(80);
    assert.equal(await panel.locator('.cm-lp-table tbody tr').count(), 3);

    // Verify Read mode renders the updated table with rounded full-grid borders and matching content-fit behavior
    await panel.getByRole('button', { name: 'Read', exact: true }).click();
    await panel.locator('.note-read .read-table-wrap table').waitFor();
    assert.equal(await panel.locator('.note-read .read-table-wrap table tbody td').first().textContent(), 'EditedCell');
    assert.equal(await panel.locator('.note-read .read-table-wrap table thead th').count(), 8);
    assert.equal(
      await panel.locator('.note-read .read-table-wrap table').evaluate((el) => getComputedStyle(el).borderRadius),
      '8px',
    );

    // 10. Malformed table with extra body cells stays raw Markdown (no silent data loss)
    await page.getByRole('button', { name: 'extra_table.md', exact: true }).click();
    const extraPanel = page.locator('.note-panel[data-note-path="extra_table.md"]');
    await extraPanel.locator('.note-content.live-preview .cm-content').waitFor();
    assert.equal(await extraPanel.locator('.cm-lp-table').count(), 0);
    const extraText = await extraPanel.locator('.cm-content').textContent();
    assert.ok(extraText.includes('KeepThirdCell'), `Expected extra 3rd cell preserved, got: ${extraText}`);

    // 11. Table row & column deletion via right-click context menu + undo + 1-column disable
    await page.getByRole('button', { name: 'table_delete.md', exact: true }).click();
    const delPanel = page.locator('.note-panel[data-note-path="table_delete.md"]');
    await delPanel.locator('.cm-lp-table').waitFor();

    // Right-click body cell -> verify keyboard focus & navigation -> Escape
    await delPanel.locator('.cm-lp-table tbody tr').first().locator('td').first().click({ button: 'right' });
    const tableMenu = page.locator('.cm-lp-table-menu');
    await tableMenu.waitFor();
    assert.equal(await tableMenu.getByRole('menuitem', { name: 'Delete row' }).isDisabled(), false);
    assert.equal(await tableMenu.getByRole('menuitem', { name: 'Delete column' }).isDisabled(), false);
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Delete row');
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Delete column');
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Delete row');
    await page.keyboard.press('ArrowUp');
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Delete column');
    await page.keyboard.press('Home');
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Delete row');
    await page.keyboard.press('End');
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Delete column');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.cm-lp-table-menu').count(), 0);

    // Right-click body cell -> Delete row -> Delete last remaining body row -> undo both
    await delPanel.locator('.cm-lp-table tbody tr').first().locator('td').first().click({ button: 'right' });
    await tableMenu.waitFor();
    await tableMenu.getByRole('menuitem', { name: 'Delete row' }).click();
    await page.waitForTimeout(550);
    assert.equal(await delPanel.locator('.cm-lp-table tbody tr').count(), 1);
    assert.equal(await delPanel.locator('.cm-lp-table tbody td').first().textContent(), 'A2');

    await delPanel.locator('.cm-lp-table tbody tr').first().locator('td').first().click({ button: 'right' });
    await tableMenu.waitFor();
    await tableMenu.getByRole('menuitem', { name: 'Delete row' }).click();
    await page.waitForTimeout(80);
    assert.equal(await delPanel.locator('.cm-lp-table tbody tr').count(), 0);
    assert.deepEqual(await delPanel.locator('.cm-lp-table thead th').allTextContents(), ['Col1', 'Col2', 'Col3']);

    await page.keyboard.press('Control+z');
    await page.waitForTimeout(80);
    assert.equal(await delPanel.locator('.cm-lp-table tbody tr').count(), 1);
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(80);
    assert.equal(await delPanel.locator('.cm-lp-table tbody tr').count(), 2);
    assert.equal(await delPanel.locator('.cm-lp-table tbody td').first().textContent(), 'A1');

    // Right-click header cell -> only Delete column -> verify thead & tbody -> undo
    await delPanel.locator('.cm-lp-table thead th').nth(1).click({ button: 'right' });
    await tableMenu.waitFor();
    assert.equal(await tableMenu.getByRole('menuitem', { name: 'Delete row' }).count(), 0);
    await tableMenu.getByRole('menuitem', { name: 'Delete column' }).click();
    await page.waitForTimeout(80);
    assert.deepEqual(await delPanel.locator('.cm-lp-table thead th').allTextContents(), ['Col1', 'Col3']);
    assert.deepEqual(await delPanel.locator('.cm-lp-table tbody tr').nth(0).locator('td').allTextContents(), ['A1', 'C1']);
    assert.deepEqual(await delPanel.locator('.cm-lp-table tbody tr').nth(1).locator('td').allTextContents(), ['A2', 'C2']);

    await page.keyboard.press('Control+z');
    await page.waitForTimeout(80);
    assert.deepEqual(await delPanel.locator('.cm-lp-table thead th').allTextContents(), ['Col1', 'Col2', 'Col3']);

    // Delete columns from body and header down to 1 column -> verify tbody cells & 1-column disable
    await delPanel.locator('.cm-lp-table tbody tr').first().locator('td').first().click({ button: 'right' });
    await tableMenu.waitFor();
    await tableMenu.getByRole('menuitem', { name: 'Delete column' }).click();
    await page.waitForTimeout(80);
    assert.deepEqual(await delPanel.locator('.cm-lp-table thead th').allTextContents(), ['Col2', 'Col3']);
    assert.deepEqual(await delPanel.locator('.cm-lp-table tbody tr').nth(0).locator('td').allTextContents(), ['B1', 'C1']);
    assert.deepEqual(await delPanel.locator('.cm-lp-table tbody tr').nth(1).locator('td').allTextContents(), ['B2', 'C2']);

    await delPanel.locator('.cm-lp-table thead th').first().click({ button: 'right' });
    await tableMenu.waitFor();
    await tableMenu.getByRole('menuitem', { name: 'Delete column' }).click();
    await page.waitForTimeout(80);
    assert.deepEqual(await delPanel.locator('.cm-lp-table thead th').allTextContents(), ['Col3']);
    assert.deepEqual(await delPanel.locator('.cm-lp-table tbody tr').nth(0).locator('td').allTextContents(), ['C1']);
    assert.deepEqual(await delPanel.locator('.cm-lp-table tbody tr').nth(1).locator('td').allTextContents(), ['C2']);

    await delPanel.locator('.cm-lp-table thead th').first().click({ button: 'right' });
    await tableMenu.waitFor();
    assert.equal(await tableMenu.getByRole('menuitem', { name: 'Delete column' }).isDisabled(), true);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.cm-lp-table-menu').count(), 0);

    // Clicking outside also dismisses the menu
    await delPanel.locator('.cm-lp-table tbody td').first().click({ button: 'right' });
    await tableMenu.waitFor();
    await page.locator('.status-bar').click();
    await page.waitForTimeout(50);
    assert.equal(await page.locator('.cm-lp-table-menu').count(), 0);

    // Regression: normal AND GFM task continuation lines keep monospace indent & ancestor guides in Live and Source
    await page.getByRole('button', { name: 'list_cont.md', exact: true }).click();
    const listPanel = page.locator('.note-panel[data-note-path="list_cont.md"]');
    await listPanel.locator('.note-content.live-preview .cm-content').waitFor();
    await page.waitForTimeout(100);
    const readListMetrics = () => listPanel.evaluate((root) => {
      const scroller = root.querySelector('.cm-scroller');
      const sr = scroller.getBoundingClientRect();
      const lines = Array.from(root.querySelectorAll('.cm-line'));
      const firstTextX = (line) => {
        const range = document.createRange();
        const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
        let node;
        while ((node = walker.nextNode())) {
          const val = node.nodeValue || '';
          const i = val.search(/\S/);
          if (i >= 0) {
            range.setStart(node, i);
            range.setEnd(node, Math.min(val.length, i + 1));
            const r = range.getBoundingClientRect();
            if (r.width > 0) return +(r.left - sr.left).toFixed(2);
          }
        }
        return null;
      };
      const pick = (needle, exact = false) => {
        const line = lines.find((el) => {
          const t = el.textContent || '';
          return exact ? t.trim() === needle : t.includes(needle);
        });
        if (!line) return null;
        const indentEl = line.querySelector('.cm-list-indent');
        return {
          indentWidth: indentEl ? +indentEl.getBoundingClientRect().width.toFixed(2) : 0,
          indentStruck: indentEl ? getComputedStyle(indentEl).textDecorationLine : null,
          textX: firstTextX(line),
          hasGuide: line.classList.contains('cm-list-guide'),
          guideVar: getComputedStyle(line).getPropertyValue('--list-guides').trim(),
          struckCount: line.querySelectorAll('.cm-lp-task-done').length,
        };
      };
      return {
        cont: pick('continuation', true),
        taskCont: pick('task continuation'),
        nextCont: pick('next continuation'),
        blank: (() => {
          const line = lines.find((el) => (el.textContent || '').trim() === '');
          return line ? { hasGuide: line.classList.contains('cm-list-guide'), hasIndent: Boolean(line.querySelector('.cm-list-indent')) } : null;
        })(),
        afterPara: pick('Paragraph after list.'),
      };
    });
    const liveList = await readListMetrics();
    await listPanel.getByRole('button', { name: 'Source', exact: true }).click();
    await page.waitForTimeout(80);
    const sourceList = await readListMetrics();
    for (const key of ['cont', 'taskCont', 'nextCont']) {
      assert.ok(liveList[key] && sourceList[key], `Missing metrics for ${key}`);
      assert.ok(liveList[key].indentWidth > 0, `Expected .cm-list-indent on Live ${key}`);
      assert.ok(liveList[key].indentWidth > sourceList[key].indentWidth, `Expected Live C·2.4em indent > Source monospace for ${key}: live=${liveList[key].indentWidth} source=${sourceList[key].indentWidth}`);
      assert.ok(Math.abs(liveList[key].indentWidth - liveList.cont.indentWidth) <= 1, `Live indent consistency mismatch for ${key}`);
      assert.ok(Math.abs(liveList[key].textX - liveList.cont.textX) <= 1, `Live text X consistency mismatch for ${key}`);
      assert.equal(liveList[key].hasGuide, true, `Expected .cm-list-guide on Live ${key}`);
      assert.equal(sourceList[key].hasGuide, true, `Expected .cm-list-guide on Source ${key}`);
      assert.ok(liveList[key].guideVar.includes('linear-gradient'), `Expected --list-guides on Live ${key}`);
      assert.equal(liveList[key].struckCount, 0, `Expected no strikethrough on ${key}`);
    }
    assert.equal(liveList.afterPara.hasGuide, false, 'Post-list paragraph must not have .cm-list-guide');
    assert.equal(liveList.afterPara.indentWidth, 0, 'Post-list paragraph must not have .cm-list-indent');
    if (liveList.blank) {
      assert.equal(liveList.blank.hasGuide, false, 'Blank line must not have .cm-list-guide');
      assert.equal(liveList.blank.hasIndent, false, 'Blank line must not have .cm-list-indent');
    }

    // Regression (Task 05): wrapped list hanging indent in Live & Source, guides, line-through, row-2 click & undo, wrap toggle
    await page.getByRole('button', { name: 'list_wrap.md', exact: true }).click();
    const wrapPanel = page.locator('.note-panel[data-note-path="list_wrap.md"]');
    await wrapPanel.locator('.note-content.live-preview .cm-content').waitFor();
    await page.setViewportSize({ width: 900, height: 900 });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r)))));
    await page.waitForTimeout(120);

    const wrapTokens = ['ROOTWRAP', 'SPACEWRAP', 'TABWRAP', 'MIXEDWRAP', 'OPENTASK', 'DONETASK', 'CONTWRAP', 'NINEWRAP', 'TENWRAP', 'ELEVENWRAP'];
    const readWrapMetrics = () => wrapPanel.evaluate((root, toks) => {
      const scroller = root.querySelector('.cm-scroller');
      const sr = scroller.getBoundingClientRect();
      const lines = Array.from(root.querySelectorAll('.cm-line'));
      const out = {};
      for (const tok of toks) {
        const line = lines.find((el) => (el.textContent || '').includes(tok));
        if (!line) { out[tok] = null; continue; }
        const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
        let node; let started = false;
        const range = document.createRange();
        const rects = [];
        while ((node = walker.nextNode())) {
          const val = node.nodeValue || '';
          if (!started) {
            const idx = val.indexOf(tok);
            if (idx < 0) continue;
            started = true;
            range.setStart(node, idx);
            range.setEnd(node, val.length);
          } else {
            range.selectNodeContents(node);
          }
          for (const r of range.getClientRects()) {
            if (r.width > 0.5 && r.height > 1) {
              rects.push({ top: +(r.top - sr.top).toFixed(2), left: +(r.left - sr.left).toFixed(2) });
            }
          }
        }
        const rows = [];
        for (const r of rects) {
          let row = rows.find((x) => Math.abs(x.top - r.top) < 6);
          if (!row) { row = { top: r.top, left: r.left }; rows.push(row); }
          else row.left = Math.min(row.left, r.left);
        }
        rows.sort((a, b) => a.top - b.top);
        const hasGuide = line.classList.contains('cm-list-guide');
        const guideHeight = hasGuide ? +parseFloat(getComputedStyle(line, '::before').height).toFixed(2) : null;
        const lineHeight = +line.getBoundingClientRect().height.toFixed(2);
        const doneEls = Array.from(line.querySelectorAll('.cm-lp-task-done'));
        const checkbox = line.querySelector('.cm-lp-checkbox');
        const indent = line.querySelector('.cm-list-indent');
        out[tok] = {
          rows: rows.length,
          row1Left: rows[0]?.left ?? null,
          maxDeltaPx: rows.length >= 2 ? +Math.max(...rows.slice(1).map((r) => Math.abs(r.left - rows[0].left))).toFixed(2) : null,
          hasGuide,
          guideHeight,
          lineHeight,
          allDoneLineThrough: doneEls.length > 0 && doneEls.every((el) => getComputedStyle(el).textDecorationLine.includes('line-through')),
          checkboxDecoration: checkbox ? getComputedStyle(checkbox).textDecorationLine : 'none',
          indentDecoration: indent ? getComputedStyle(indent).textDecorationLine : 'none',
        };
      }
      return out;
    }, wrapTokens);

    const checkWrapMode = async (modeLabel) => {
      const m = await readWrapMetrics();
      for (const tok of wrapTokens) {
        const row = m[tok];
        assert.ok(row, `${modeLabel}: missing line for ${tok}`);
        const minRows = tok === 'DONETASK' ? 3 : 2;
        assert.ok(row.rows >= minRows, `${modeLabel} ${tok}: expected >=${minRows} visual rows, got ${row.rows}`);
        assert.ok(Number.isFinite(row.row1Left) && Number.isFinite(row.maxDeltaPx), `${modeLabel} ${tok}: non-finite coordinates`);
        assert.ok(row.maxDeltaPx <= 2, `${modeLabel} ${tok}: hanging indent delta ${row.maxDeltaPx}px > 2px`);
        if (row.hasGuide) {
          assert.ok(Math.abs(row.guideHeight - row.lineHeight) <= 1.5, `${modeLabel} ${tok}: guide height ${row.guideHeight} != line height ${row.lineHeight}`);
        }
      }
      if (modeLabel === 'Live') {
        assert.equal(m.DONETASK.allDoneLineThrough, true, 'Live DONETASK must have computed line-through');
        assert.equal(m.DONETASK.checkboxDecoration.includes('line-through'), false, 'Live DONETASK checkbox must not be struck');
        assert.equal(m.DONETASK.indentDecoration.includes('line-through'), false, 'Live DONETASK indent must not be struck');
      }
    };

    await checkWrapMode('Live');
    await wrapPanel.getByRole('button', { name: 'Source', exact: true }).click();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r)))));
    await page.waitForTimeout(100);
    await checkWrapMode('Source');
    await wrapPanel.getByRole('button', { name: 'Live', exact: true }).click();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r)))));
    await page.waitForTimeout(100);

    // Click inside a word on visual row 2 of ROOTWRAP, type 'Q', verify CM6 doc & exact undo
    const readWrapDoc = () => wrapPanel.evaluate((root) => {
      const el = root.querySelector('.cm-content');
      let t = el.cmTile || null;
      while (t && t.parent) t = t.parent;
      const view = (t && t.view) || (el.cmView && el.cmView.view);
      return view.state.doc.toString();
    });
    const originalWrapDoc = await readWrapDoc();
    const clickPt = await wrapPanel.evaluate((root) => {
      const line = Array.from(root.querySelectorAll('.cm-line')).find((el) => (el.textContent || '').includes('ROOTWRAP'));
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      let n;
      while ((n = walker.nextNode())) {
        const val = n.nodeValue || '';
        const idx = val.indexOf('multiple');
        if (idx >= 0) {
          const r = document.createRange();
          r.setStart(n, idx + 3);
          r.setEnd(n, idx + 4);
          const rect = r.getBoundingClientRect();
          return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        }
      }
      return null;
    });
    assert.ok(clickPt, 'Expected target word "multiple" on ROOTWRAP');
    await page.mouse.click(clickPt.x, clickPt.y);
    await page.keyboard.type('Q');
    await page.waitForTimeout(60);
    const editedWrapDoc = await readWrapDoc();
    assert.ok(/mulQtiple|multQiple/.test(editedWrapDoc), `Expected Q inserted inside "multiple", got: ${editedWrapDoc.split('\n')[0]}`);
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(60);
    assert.equal(await readWrapDoc(), originalWrapDoc, 'Undo restored list_wrap.md exactly');

    // Wrap OFF -> ON restores hanging indent cleanly without changing doc or dirty state
    await page.locator('details.view-menu > summary').click();
    await page.getByRole('button', { name: 'Word wrap', exact: true }).click();
    await page.waitForTimeout(100);
    assert.equal(await wrapPanel.locator('.cm-content.cm-lineWrapping').count(), 0, 'Word wrap toggled OFF');
    assert.equal(await wrapPanel.locator('.cm-line[style*="--list-wrap-indent"]').count(), 0, 'No hanging indent when wrap OFF');
    await page.locator('details.view-menu > summary').click();
    await page.getByRole('button', { name: 'Word wrap', exact: true }).click();
    await page.waitForTimeout(120);
    await checkWrapMode('Live');
    assert.equal(await readWrapDoc(), originalWrapDoc, 'Wrap toggle did not change document');
    assert.equal(await page.locator('.document-tab.active.dirty').count(), 0, 'Wrap toggle did not mark tab dirty');

    // Regression: Live Preview TODO checkbox click focuses its editor without losing selection/scroll, enabling immediate Ctrl+Z / Ctrl+Y
    await page.setViewportSize({ width: 1280, height: 820 });
    await page.getByRole('button', { name: 'list_cont.md', exact: true }).click();
    const cbPanel = page.locator('.note-panel[data-note-path="list_cont.md"]');
    await cbPanel.locator('.note-content.live-preview .cm-content').waitFor();
    await page.waitForTimeout(80);

    const readEditorSnapshot = (panelLoc) => panelLoc.evaluate((root) => {
      const content = root.querySelector('.cm-content');
      let t = content?.cmTile || null;
      while (t && t.parent) t = t.parent;
      const view = (t && t.view) || (content?.cmView && content.cmView.view);
      const scrollEl = root.querySelector('.note-scroll');
      const ae = document.activeElement;
      return {
        doc: view.state.doc.toString(),
        anchor: view.state.selection.main.anchor,
        head: view.state.selection.main.head,
        hasFocus: view.hasFocus,
        activeIsContent: ae === content,
        activeTag: ae ? ae.tagName : null,
        activeClass: ae ? ae.className : null,
        noteScrollTop: scrollEl ? scrollEl.scrollTop : 0,
        cmScrollTop: view.scrollDOM.scrollTop,
      };
    });

    const setSelection = (panelLoc, anchor, head) => panelLoc.evaluate((root, range) => {
      const content = root.querySelector('.cm-content');
      let t = content?.cmTile || null;
      while (t && t.parent) t = t.parent;
      const view = (t && t.view) || (content?.cmView && content.cmView.view);
      view.dispatch({ selection: { anchor: range.anchor, head: range.head }, scrollIntoView: false });
      view.focus();
    }, { anchor, head });

    const initialCbSnap = await readEditorSnapshot(cbPanel);
    const originalCbDoc = initialCbSnap.doc;
    const expectedCheckedDoc = originalCbDoc.replace('- [ ] Next', '- [x] Next');
    assert.notEqual(expectedCheckedDoc, originalCbDoc, 'Fixture must contain an unchecked task');
    const selStart = originalCbDoc.indexOf('Paragraph');
    const selEnd = selStart + 'Paragraph'.length;
    assert.ok(selStart >= 0, 'Fixture must contain "Paragraph" for selection preservation check');

    // Case A: Editor initially focused with a non-empty selection on another line
    await setSelection(cbPanel, selStart, selEnd);
    const beforeFocused = await readEditorSnapshot(cbPanel);
    assert.equal(beforeFocused.hasFocus, true, 'Case A: editor should start focused');
    const cbInCont = cbPanel.locator('.cm-lp-checkbox').nth(1);
    assert.equal(await cbInCont.isChecked(), false, 'Case A: target checkbox starts unchecked');
    await cbInCont.click();
    await page.waitForTimeout(80);
    const afterFocused = await readEditorSnapshot(cbPanel);
    assert.equal(afterFocused.doc, expectedCheckedDoc, 'Case A: checkbox toggled to [x]');
    assert.equal(await cbInCont.isChecked(), true, 'Case A: checkbox DOM is checked');
    assert.equal(afterFocused.activeIsContent, true, 'Case A: editor content remains activeElement');
    assert.equal(afterFocused.hasFocus, true, 'Case A: CodeMirror hasFocus remains true');
    assert.equal(afterFocused.anchor, selStart, 'Case A: selection anchor preserved');
    assert.equal(afterFocused.head, selEnd, 'Case A: selection head preserved');
    assert.equal(afterFocused.noteScrollTop, beforeFocused.noteScrollTop, 'Case A: outer scroll preserved');
    assert.equal(afterFocused.cmScrollTop, beforeFocused.cmScrollTop, 'Case A: CM scroll preserved');
    assert.equal(await page.locator('.document-tab.active.dirty').count(), 1, 'Case A: tab marked dirty');

    await page.keyboard.press('Control+z');
    await page.waitForTimeout(80);
    assert.equal((await readEditorSnapshot(cbPanel)).doc, originalCbDoc, 'Case A: single Ctrl+Z reverts checkbox');
    assert.equal(await page.locator('.document-tab.active.dirty').count(), 0, 'Case A: Ctrl+Z clears dirty state');
    await page.keyboard.press('Control+y');
    await page.waitForTimeout(80);
    assert.equal((await readEditorSnapshot(cbPanel)).doc, expectedCheckedDoc, 'Case A: single Ctrl+Y reapplies checkbox');
    assert.equal(await page.locator('.document-tab.active.dirty').count(), 1, 'Case A: Ctrl+Y marks tab dirty');
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(80);
    assert.equal((await readEditorSnapshot(cbPanel)).doc, originalCbDoc, 'Case A: second Ctrl+Z restores original');
    assert.equal(await page.locator('.document-tab.active.dirty').count(), 0, 'Case A: second Ctrl+Z clears dirty state');

    // Case B: Sidebar toggle button initially focused (no click on editor text before toggling checkbox)
    const sidebarToggle = page.locator('button.menu-sidebar-toggle').first();
    await sidebarToggle.click();
    await page.waitForTimeout(60);
    const beforeBlurred = await readEditorSnapshot(cbPanel);
    assert.equal(beforeBlurred.activeTag, 'BUTTON', 'Case B: focus starts on sidebar toggle button');
    assert.ok(String(beforeBlurred.activeClass || '').includes('menu-sidebar-toggle'), 'Case B: activeElement is .menu-sidebar-toggle');
    assert.equal(beforeBlurred.hasFocus, false, 'Case B: editor starts unfocused');
    await cbInCont.click();
    await page.waitForTimeout(80);
    const afterBlurred = await readEditorSnapshot(cbPanel);
    assert.equal(afterBlurred.doc, expectedCheckedDoc, 'Case B: checkbox toggled to [x]');
    assert.equal(await cbInCont.isChecked(), true, 'Case B: checkbox DOM is checked');
    assert.equal(afterBlurred.activeIsContent, true, 'Case B: focus moved to editor content');
    assert.equal(afterBlurred.hasFocus, true, 'Case B: CodeMirror hasFocus is true');
    assert.equal(afterBlurred.anchor, selStart, 'Case B: selection anchor preserved');
    assert.equal(afterBlurred.head, selEnd, 'Case B: selection head preserved');
    assert.equal(afterBlurred.noteScrollTop, beforeBlurred.noteScrollTop, 'Case B: outer scroll preserved');
    assert.equal(afterBlurred.cmScrollTop, beforeBlurred.cmScrollTop, 'Case B: CM scroll preserved');
    assert.equal(await page.locator('.document-tab.active.dirty').count(), 1, 'Case B: tab marked dirty');

    await page.keyboard.press('Control+z');
    await page.waitForTimeout(80);
    assert.equal((await readEditorSnapshot(cbPanel)).doc, originalCbDoc, 'Case B: single Ctrl+Z reverts checkbox immediately');
    assert.equal(await page.locator('.document-tab.active.dirty').count(), 0, 'Case B: Ctrl+Z clears dirty state');
    await page.keyboard.press('Control+y');
    await page.waitForTimeout(80);
    assert.equal((await readEditorSnapshot(cbPanel)).doc, expectedCheckedDoc, 'Case B: single Ctrl+Y reapplies checkbox immediately');
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(80);
    assert.equal((await readEditorSnapshot(cbPanel)).doc, originalCbDoc, 'Case B: restored original doc');
    assert.equal(await page.locator('.document-tab.active.dirty').count(), 0, 'Case B: restored clean state');

    // Rapid double-toggle (< newGroupDelay: 500ms) must keep each checkbox toggle as its own undo/redo step
    await cbInCont.click();
    await page.waitForTimeout(80);
    assert.equal((await readEditorSnapshot(cbPanel)).doc, expectedCheckedDoc, 'Rapid toggle 1: checked');
    assert.equal(await cbInCont.isChecked(), true, 'Rapid toggle 1: checkbox DOM checked');
    await cbInCont.click();
    await page.waitForTimeout(80);
    assert.equal((await readEditorSnapshot(cbPanel)).doc, originalCbDoc, 'Rapid toggle 2: unchecked');
    assert.equal(await cbInCont.isChecked(), false, 'Rapid toggle 2: checkbox DOM unchecked');

    await page.keyboard.press('Control+z');
    await page.waitForTimeout(60);
    assert.equal((await readEditorSnapshot(cbPanel)).doc, expectedCheckedDoc, 'Rapid undo 1: returns to [x]');
    assert.equal(await cbInCont.isChecked(), true, 'Rapid undo 1: checkbox DOM checked');
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(60);
    assert.equal((await readEditorSnapshot(cbPanel)).doc, originalCbDoc, 'Rapid undo 2: returns to [ ]');
    assert.equal(await cbInCont.isChecked(), false, 'Rapid undo 2: checkbox DOM unchecked');
    assert.equal(await page.locator('.document-tab.active.dirty').count(), 0, 'Rapid undo 2: clean state');

    await page.keyboard.press('Control+y');
    await page.waitForTimeout(60);
    assert.equal((await readEditorSnapshot(cbPanel)).doc, expectedCheckedDoc, 'Rapid redo 1: returns to [x]');
    await page.keyboard.press('Control+y');
    await page.waitForTimeout(60);
    assert.equal((await readEditorSnapshot(cbPanel)).doc, originalCbDoc, 'Rapid redo 2: returns to [ ]');
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(40);
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(60);
    assert.equal((await readEditorSnapshot(cbPanel)).doc, originalCbDoc, 'Rapid toggle restored to original');
    assert.equal(await page.locator('.document-tab.active.dirty').count(), 0, 'Rapid toggle restored clean state');

    // Normal rapid typing still groups into a single undo step
    await setSelection(cbPanel, originalCbDoc.length, originalCbDoc.length);
    await page.keyboard.type('a');
    await page.waitForTimeout(50);
    await page.keyboard.type('b');
    await page.waitForTimeout(60);
    assert.equal((await readEditorSnapshot(cbPanel)).doc, `${originalCbDoc}ab`, 'Normal typing inserted ab');
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(60);
    assert.equal((await readEditorSnapshot(cbPanel)).doc, originalCbDoc, 'Normal rapid typing undoes together in one step');

    // Re-open the sidebar panel for Case C
    await sidebarToggle.click();
    await page.waitForTimeout(60);

    // Case C: Split view — clicking right pane's checkbox focuses right pane and enables undo/redo there
    await page.getByRole('button', { name: 'list_wrap.md', exact: true }).click({ button: 'right' });
    await page.locator('.context-menu').getByRole('menuitem', { name: 'Open in split view', exact: true }).click();
    const rightSlot = page.locator('.pane-editor-slot[data-pane="right"] .note-panel[data-note-path="list_wrap.md"]');
    await rightSlot.locator('.cm-lp-checkbox').first().waitFor();
    await page.waitForTimeout(80);
    const leftSlot = page.locator('.pane-editor-slot[data-pane="left"] .note-panel[data-note-path="list_cont.md"]');
    const leftDocBefore = (await readEditorSnapshot(leftSlot)).doc;
    const rightBefore = await readEditorSnapshot(rightSlot);
    const rightExpectedDoc = rightBefore.doc.replace('- [ ] OPENTASK', '- [x] OPENTASK');
    assert.notEqual(rightExpectedDoc, rightBefore.doc, 'Case C: right pane must contain unchecked OPENTASK');

    // Focus left pane first
    await leftSlot.locator('.cm-content').click();
    await page.waitForTimeout(60);
    assert.equal((await readEditorSnapshot(leftSlot)).hasFocus, true, 'Case C: left pane starts focused');
    assert.equal((await readEditorSnapshot(rightSlot)).hasFocus, false, 'Case C: right pane starts unfocused');

    // Click right pane's unchecked checkbox without clicking its text
    const rightCheckbox = rightSlot.locator('.cm-lp-checkbox').first();
    assert.equal(await rightCheckbox.isChecked(), false, 'Case C: right checkbox starts unchecked');
    await rightCheckbox.click();
    await page.waitForTimeout(80);
    const rightAfter = await readEditorSnapshot(rightSlot);
    const leftAfter = await readEditorSnapshot(leftSlot);
    assert.equal(rightAfter.doc, rightExpectedDoc, 'Case C: right pane checkbox toggled');
    assert.equal(leftAfter.doc, leftDocBefore, 'Case C: left pane doc unchanged');
    assert.equal(rightAfter.activeIsContent, true, 'Case C: right pane content is activeElement');
    assert.equal(rightAfter.hasFocus, true, 'Case C: right pane hasFocus is true');
    assert.equal(leftAfter.hasFocus, false, 'Case C: left pane lost focus');
    assert.equal(await page.locator('.document-tabs[data-pane="right"].pane-unfocused').count(), 0, 'Case C: right pane tab bar is focused');

    await page.keyboard.press('Control+z');
    await page.waitForTimeout(80);
    assert.equal((await readEditorSnapshot(rightSlot)).doc, rightBefore.doc, 'Case C: Ctrl+Z reverts right pane');
    await page.keyboard.press('Control+y');
    await page.waitForTimeout(80);
    assert.equal((await readEditorSnapshot(rightSlot)).doc, rightExpectedDoc, 'Case C: Ctrl+Y reapplies right pane');
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(80);
    assert.equal((await readEditorSnapshot(rightSlot)).doc, rightBefore.doc, 'Case C: right pane restored');

    // Close split view for clean List UX regression checks on left pane
    await page.locator('.document-tabs[data-pane="right"] .document-tab-close').click();
    await page.setViewportSize({ width: 900, height: 820 });
    await page.getByRole('button', { name: 'list_cont.md', exact: true }).click();
    const uxPanel = page.locator('.note-panel[data-note-path="list_cont.md"]');
    await uxPanel.locator('.note-content.live-preview .cm-content').waitFor();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

    // Regression (List UX): classic bullet vertical centering, 3px item gap, neutral border-left caret, 0ch guides + active ancestor highlight
    const uxMetrics = await uxPanel.evaluate(() => {
      const content = document.querySelector('.note-panel[data-note-path="list_cont.md"] .cm-content');
      let t = content.cmTile || null;
      while (t && t.parent) t = t.parent;
      const view = t.view;
      const lines = Array.from(document.querySelectorAll('.note-panel[data-note-path="list_cont.md"] .cm-line'));
      const rootLine = lines.find((el) => el.textContent.includes('Root'));
      const childLine = lines.find((el) => el.textContent.includes('child'));
      const bullet = rootLine?.querySelector('.cm-lp-bullet');
      const br = bullet?.getBoundingClientRect();
      const range = document.createRange();
      let textMid = null;
      const w = document.createTreeWalker(rootLine, NodeFilter.SHOW_TEXT);
      let n;
      while ((n = w.nextNode())) {
        const idx = n.nodeValue.indexOf('Root');
        if (idx >= 0) {
          range.setStart(n, idx);
          range.setEnd(n, idx + 4);
          const tr = range.getBoundingClientRect();
          textMid = (tr.top + tr.bottom) / 2;
          break;
        }
      }
      // Put cursor on child line so ancestor guide at col 0 is active
      const childPos = view.state.doc.toString().indexOf('child');
      view.dispatch({ selection: { anchor: childPos, head: childPos } });
      view.focus();
      return {
        bulletDiffMid: br && textMid !== null ? +Math.abs(((br.top + br.bottom) / 2) - textMid).toFixed(2) : null,
        childHasItemStart: childLine?.classList.contains('cm-list-item-start') ?? false,
        childPaddingTop: childLine ? parseFloat(getComputedStyle(childLine).paddingTop) : null,
        childGuideStyle: childLine?.getAttribute('style') ?? '',
      };
    });
    await page.waitForTimeout(60);
    const activeGuideAndCaret = await uxPanel.evaluate(() => {
      const content = document.querySelector('.note-panel[data-note-path="list_cont.md"] .cm-content');
      let t = content.cmTile || null;
      while (t && t.parent) t = t.parent;
      const view = t.view;
      const lines = Array.from(document.querySelectorAll('.note-panel[data-note-path="list_cont.md"] .cm-line'));
      const childLine = lines.find((el) => el.textContent.includes('child'));
      const lr = childLine.getBoundingClientRect();
      const lineStart = view.state.doc.lineAt(view.state.selection.main.head).from;
      const caret0 = view.coordsAtPos(lineStart, 1);
      const guideX = parseFloat(getComputedStyle(childLine, '::before').backgroundPositionX.split(',')[0]) + 2;
      const cursor = document.querySelector('.note-panel[data-note-path="list_cont.md"] .cm-cursor-primary');
      return {
        guideUsesActiveVar: (childLine.getAttribute('style') || '').includes('var(--guide-active)'),
        col0DeltaPx: caret0 ? +Math.abs(guideX - (caret0.left - lr.left)).toFixed(2) : null,
        borderLeftWidth: cursor ? getComputedStyle(cursor).borderLeftWidth : null,
        afterContent: cursor ? getComputedStyle(cursor, '::after').content : null,
      };
    });
    assert.ok(uxMetrics.bulletDiffMid !== null && uxMetrics.bulletDiffMid <= 1.2, `Bullet vertical centering diff ${uxMetrics.bulletDiffMid} > 1.2px`);
    assert.equal(uxMetrics.childHasItemStart, true, 'Expected .cm-list-item-start on second list item');
    assert.equal(uxMetrics.childPaddingTop, 4, 'Expected 3px item gap (padding-top: 4px)');
    assert.equal(activeGuideAndCaret.guideUsesActiveVar, true, 'Expected active ancestor guide to use var(--guide-active)');
    assert.ok(activeGuideAndCaret.col0DeltaPx !== null && activeGuideAndCaret.col0DeltaPx <= 1.5, `Guide/caret col 0 delta ${activeGuideAndCaret.col0DeltaPx} > 1.5px`);
    assert.equal(activeGuideAndCaret.borderLeftWidth, '1px', 'Expected 1px border-left caret');
    assert.equal(activeGuideAndCaret.afterContent, 'none', 'Expected no ::after caret pseudo-element');

    // Regression: nested ordered list hanging indent (9. -> 10. -> 11.) aligns wrapped rows under text, not marker
    const origUxDoc = await readEditorSnapshot(uxPanel).then((s) => s.doc);
    await uxPanel.evaluate(() => {
      const content = document.querySelector('.note-panel[data-note-path="list_cont.md"] .cm-content');
      let t = content.cmTile || null;
      while (t && t.parent) t = t.parent;
      const view = t.view;
      const doc = [
        '9. Dokuzuncu madde: uzun metin satir sonuna ulastiginda gorsel devam satiri kendi metin hizasinda kalmali.',
        '    10. Onuncu madde: iki basamakli numara nedeniyle hanging indent birkac piksel daha genis olmali ve devam satiri metinle hizalanmali.',
        '        11. On birinci madde: tum liste turlerinde imlec yuksekligi sabit kalmali ve metinle hizalanmali.',
        '',
        '```js',
        'const arr = [1, 2]',
        '```',
        '',
      ].join('\n');
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: doc }, selection: { anchor: doc.length, head: doc.length } });
      view.focus();
    });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r)))));
    await page.waitForTimeout(100);
    const nestedOrd = await uxPanel.evaluate(() => {
      const scroller = document.querySelector('.note-panel[data-note-path="list_cont.md"] .cm-scroller');
      const sr = scroller.getBoundingClientRect();
      const lines = Array.from(document.querySelectorAll('.note-panel[data-note-path="list_cont.md"] .cm-line'));
      const measure = (needle) => {
        const line = lines.find((el) => el.textContent.includes(needle));
        if (!line) return null;
        const w = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
        let n; let started = false;
        const range = document.createRange();
        const rects = [];
        while ((n = w.nextNode())) {
          const val = n.nodeValue || '';
          if (!started) {
            const idx = val.indexOf(needle);
            if (idx < 0) continue;
            started = true;
            range.setStart(n, idx);
            range.setEnd(n, val.length);
          } else {
            range.selectNodeContents(n);
          }
          for (const r of range.getClientRects()) {
            if (r.width > 0.5 && r.height > 1) rects.push({ top: r.top - sr.top, left: r.left - sr.left });
          }
        }
        const rows = [];
        for (const r of rects) {
          let row = rows.find((x) => Math.abs(x.top - r.top) < 6);
          if (!row) { row = { top: r.top, left: r.left }; rows.push(row); }
          else row.left = Math.min(row.left, r.left);
        }
        rows.sort((a, b) => a.top - b.top);
        const guideCount = line.classList.contains('cm-list-guide')
          ? getComputedStyle(line, '::before').backgroundPositionX.split(',').length
          : 0;
        return {
          rows: rows.length,
          maxDeltaPx: rows.length >= 2 ? +Math.max(...rows.slice(1).map((r) => Math.abs(r.left - rows[0].left))).toFixed(2) : null,
          guideCount,
        };
      };
      return {
        ten: measure('Onuncu'),
        eleven: measure('On birinci'),
      };
    });
    assert.ok(nestedOrd.ten && nestedOrd.ten.rows >= 2 && nestedOrd.ten.maxDeltaPx <= 2, `Nested 10. wrap failed: ${JSON.stringify(nestedOrd.ten)}`);
    assert.ok(nestedOrd.eleven && nestedOrd.eleven.rows >= 2 && nestedOrd.eleven.maxDeltaPx <= 2, `Nested 11. wrap failed: ${JSON.stringify(nestedOrd.eleven)}`);
    assert.equal(nestedOrd.eleven.guideCount, 2, 'Expected 2 ancestor guides on nested 11.');

    // Regression: smart list typing (Enter continue/outdent/exit, completed TODO -> unchecked, empty raw marker, active-raw TODO & code bracket matching)
    await uxPanel.evaluate(() => {
      const content = document.querySelector('.note-panel[data-note-path="list_cont.md"] .cm-content');
      let t = content.cmTile || null;
      while (t && t.parent) t = t.parent;
      const view = t.view;
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: '```js\nconst arr = [1, 2]\n```\n\n' } });
      view.dispatch({ selection: { anchor: view.state.doc.length, head: view.state.doc.length } });
      view.focus();
    });

    // Tab and Shift-Tab operate on every selected list row, while leaving the row at the selection end untouched.
    await uxPanel.evaluate(() => {
      const content = document.querySelector('.note-panel[data-note-path="list_cont.md"] .cm-content');
      let t = content.cmTile || null;
      while (t && t.parent) t = t.parent;
      const view = t.view;
      const doc = '- First\n- Second\n- Third';
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: doc },
        selection: { anchor: 0, head: doc.lastIndexOf('- Third') } });
      view.focus();
    });
    await page.keyboard.press('Tab');
    assert.equal((await readEditorSnapshot(uxPanel)).doc, '    - First\n    - Second\n- Third', 'Tab should indent each selected list row');
    await uxPanel.evaluate(() => {
      const content = document.querySelector('.note-panel[data-note-path="list_cont.md"] .cm-content');
      let t = content.cmTile || null;
      while (t && t.parent) t = t.parent;
      const view = t.view;
      view.dispatch({ selection: { anchor: 0, head: view.state.doc.line(3).from } });
      view.focus();
    });
    await page.keyboard.press('Shift+Tab');
    assert.equal((await readEditorSnapshot(uxPanel)).doc, '- First\n- Second\n- Third', 'Shift-Tab should outdent each selected list row');

    // Enter inside a fenced code block must use CodeMirror's ordinary newline behavior.
    await uxPanel.evaluate(() => {
      const content = document.querySelector('.note-panel[data-note-path="list_cont.md"] .cm-content');
      let t = content.cmTile || null;
      while (t && t.parent) t = t.parent;
      const view = t.view;
      const doc = '```text\n- sample\n```';
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: doc },
        selection: { anchor: doc.indexOf('- sample') + '- sample'.length, head: doc.indexOf('- sample') + '- sample'.length } });
      view.focus();
    });
    await page.keyboard.press('Enter');
    assert.equal((await readEditorSnapshot(uxPanel)).doc, '```text\n- sample\n\n```', 'Enter in fenced code must not insert a list marker');

    await uxPanel.evaluate(() => {
      const content = document.querySelector('.note-panel[data-note-path="list_cont.md"] .cm-content');
      let t = content.cmTile || null;
      while (t && t.parent) t = t.parent;
      const view = t.view;
      const doc = '```js\nconst arr = [1, 2]\n```\n\n';
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: doc },
        selection: { anchor: doc.length, head: doc.length } });
      view.focus();
    });
    await page.keyboard.type('- Root');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(40);
    // Empty root item shows raw marker (no bullet widget)
    assert.equal(await uxPanel.locator('.cm-line').last().locator('.cm-lp-bullet').count(), 0, 'Empty active item must show raw marker');
    await page.keyboard.press('Tab');
    await page.keyboard.type('Child');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter'); // outdent empty nested -> '- '
    await page.waitForTimeout(40);
    const afterNestedEnter = (await readEditorSnapshot(uxPanel)).doc;
    assert.ok(afterNestedEnter.endsWith('- Root\n    - Child\n- '), 'Empty nested Enter must outdent');
    await page.keyboard.press('Enter'); // exit root -> ''
    await page.waitForTimeout(40);
    assert.ok((await readEditorSnapshot(uxPanel)).doc.endsWith('- Root\n    - Child\n'), 'Empty root Enter must exit list');

    // Active-raw TODO typing suppresses bullet & bracket highlight box; code block retains bracket matching
    await page.keyboard.type('- [');
    await page.waitForTimeout(50);
    assert.equal(await uxPanel.locator('.cm-line').last().locator('.cm-lp-bullet').count(), 0, 'No bullet while typing - [');
    assert.equal(await uxPanel.locator('.cm-line').last().evaluate((el) => el.classList.contains('cm-lp-task-typing')), true, 'Task typing class applied');
    await page.keyboard.type(' ]');
    await page.waitForTimeout(50);
    assert.equal(await uxPanel.locator('.cm-line').last().locator('.cm-lp-bullet').count(), 0, 'No bullet while typing - [ ]');
    await page.keyboard.type(' DoneItem');
    await page.waitForTimeout(50);
    assert.equal(await uxPanel.locator('.cm-line').last().locator('.cm-lp-checkbox').count(), 1, 'Checkbox renders after text');

    // Check completed TODO Enter spawns unchecked [ ]
    await uxPanel.evaluate(() => {
      const content = document.querySelector('.note-panel[data-note-path="list_cont.md"] .cm-content');
      let t = content.cmTile || null;
      while (t && t.parent) t = t.parent;
      const view = t.view;
      const doc = view.state.doc.toString().replace('- [ ] DoneItem', '- [x] DoneItem');
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: doc }, selection: { anchor: doc.length, head: doc.length } });
      view.focus();
    });
    await page.keyboard.press('Enter');
    await page.waitForTimeout(40);
    assert.ok((await readEditorSnapshot(uxPanel)).doc.endsWith('- [x] DoneItem\n- [ ] '), 'Enter on [x] task must spawn unchecked [ ]');

    // Code block still keeps matching bracket highlight
    await uxPanel.evaluate(() => {
      const content = document.querySelector('.note-panel[data-note-path="list_cont.md"] .cm-content');
      let t = content.cmTile || null;
      while (t && t.parent) t = t.parent;
      const view = t.view;
      const pos = view.state.doc.toString().indexOf('[');
      view.dispatch({ selection: { anchor: pos, head: pos } });
      view.focus();
    });
    await page.waitForTimeout(60);
    assert.ok(await uxPanel.locator('.cm-lp-codeblock .cm-matchingBracket').count() >= 1, 'Code block must keep matchingBracket highlight');

    // Reduced-motion mode must not freeze CodeMirror's .cm-cursorLayer blink
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.waitForTimeout(40);
    const reducedMotionCaret = await uxPanel.evaluate(() => {
      const layer = document.querySelector('.note-panel[data-note-path="list_cont.md"] .cm-cursorLayer');
      const tab = document.querySelector('.document-tab.active');
      const lcs = layer ? getComputedStyle(layer) : null;
      const tcs = tab ? getComputedStyle(tab) : null;
      return {
        durationSec: lcs ? parseFloat(lcs.animationDuration) : 0,
        iterations: lcs ? lcs.animationIterationCount : null,
        uiTransitionSec: tcs ? parseFloat(tcs.transitionDuration) : null,
      };
    });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    assert.equal(reducedMotionCaret.iterations, 'infinite', 'Caret layer must keep infinite blink under reduced motion');
    assert.ok(reducedMotionCaret.durationSec >= 1, `Caret blink duration should be >= 1s, got ${reducedMotionCaret.durationSec}s`);
    assert.ok(reducedMotionCaret.uiTransitionSec !== null && reducedMotionCaret.uiTransitionSec < 0.01, `UI transitions must stay reduced, got ${reducedMotionCaret.uiTransitionSec}s`);

    // Restore list_cont.md original content
    await uxPanel.evaluate((_root, orig) => {
      const content = document.querySelector('.note-panel[data-note-path="list_cont.md"] .cm-content');
      let t = content.cmTile || null;
      while (t && t.parent) t = t.parent;
      t.view.dispatch({ changes: { from: 0, to: t.view.state.doc.length, insert: orig } });
    }, origUxDoc);

    await page.getByRole('button', { name: 'live.md', exact: true }).click();
    await panel.getByRole('button', { name: 'Read', exact: true }).click();
    const linkedReadEmbed = panel.locator('.read-note-embed').filter({ hasText: 'Embedded note' });
    const siblingLink = linkedReadEmbed.locator('a[data-note-base="folder/child.md"]', { hasText: 'Sibling note' });
    await siblingLink.waitFor();
    await siblingLink.click();
    await page.locator('.note-panel[data-note-path="folder/sibling.md"]:not(.inactive)').waitFor();
    assert.ok(await page.locator('.note-panel[data-note-path="folder/sibling.md"] .note-read').count() === 0);

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.map((e) => e.message).join('; ')}`);
    console.log('Live Preview V1 Playwright checks passed');
  } finally {
    if (browser) await browser.close();
    vite.kill();
  }
})();
