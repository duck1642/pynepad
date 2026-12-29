const fs = require('node:fs');
const path = require('node:path');
const { withVitePage } = require('./playwrightHarness.cjs');

async function maybeScreenshot(page, filename) {
  const dir = process.env.SCREENSHOT_DIR;
  if (!dir) return;
  fs.mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, filename) });
}

async function withLivePreviewPage(fn) {
  return withVitePage(async ({ page, baseUrl }) => {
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

    const fixture = {
      pendingVideoRoutes,
      largeTextPreview,
      embeddedChildMarkdown,
      exampleBody: 'def greet(name):\n    return f"Hello, {name}"\n',
      exampleReadCount: 0,
      missingTextAvailable: false,
      missingReadCount: 0,
    };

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
        fixture.exampleReadCount += 1;
        const body = fixture.exampleBody;
        await route.fulfill({
          status: 200,
          contentType: 'text/plain; charset=utf-8',
          headers: { 'X-Pyne-Ok': '1', 'X-Pyne-Version': '1', 'X-Pyne-Bom': '0', 'X-Pyne-Size-Bytes': String(Buffer.byteLength(body)) },
          body,
        });
      } else if (filePath === 'notes.txt') {
        const body = 'Plain text preview with <b>literal markup</b>.\n';
        await route.fulfill({
          status: 200,
          contentType: 'text/plain; charset=utf-8',
          headers: { 'X-Pyne-Ok': '1', 'X-Pyne-Version': '1', 'X-Pyne-Bom': '0', 'X-Pyne-Size-Bytes': String(Buffer.byteLength(body)) },
          body,
        });
      } else if (filePath === 'large.txt') {
        await route.fulfill({
          status: 200,
          contentType: 'text/plain; charset=utf-8',
          headers: { 'X-Pyne-Ok': '1', 'X-Pyne-Version': '1', 'X-Pyne-Bom': '0', 'X-Pyne-Size-Bytes': String(Buffer.byteLength(largeTextPreview)) },
          body: largeTextPreview,
        });
      } else if (filePath === 'binary.txt') {
        await route.fulfill({
          status: 200,
          contentType: 'text/plain; charset=utf-8',
          headers: { 'X-Pyne-Ok': '0', 'X-Pyne-Reason': 'binary', 'X-Pyne-Size-Bytes': '256', 'X-Pyne-Max-Bytes': '2097152' },
          body: '',
        });
      } else if (filePath === 'oversized.txt' || filePath === 'oversized.md') {
        await route.fulfill({
          status: 200,
          contentType: 'text/plain; charset=utf-8',
          headers: { 'X-Pyne-Ok': '0', 'X-Pyne-Reason': 'too_large', 'X-Pyne-Size-Bytes': '2100000', 'X-Pyne-Max-Bytes': '2097152' },
          body: '',
        });
      } else if (filePath === 'missing.py' && fixture.missingTextAvailable) {
        fixture.missingReadCount += 1;
        const body = 'def recovered():\n    return "now available"\n';
        await route.fulfill({
          status: 200,
          contentType: 'text/plain; charset=utf-8',
          headers: { 'X-Pyne-Ok': '1', 'X-Pyne-Version': '2', 'X-Pyne-Bom': '0', 'X-Pyne-Size-Bytes': String(Buffer.byteLength(body)) },
          body,
        });
      } else if (filePath === 'missing.py') {
        fixture.missingReadCount += 1;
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
      window.disk = (notePath) => notes.get(notePath)?.content ?? null;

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

    return await fn({ page, baseUrl, panel, pageErrors, fixture });
  }, { viewport: { width: 1280, height: 820 } });
}

module.exports = {
  maybeScreenshot,
  withLivePreviewPage,
};
