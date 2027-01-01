const assert = require('node:assert/strict');
const { withVitePage } = require('./helpers/playwrightHarness.cjs');

function buildLongNote() {
  const parts = [];
  for (let i = 0; i < 140; i++) {
    parts.push(`# Lab ${i}\n\nSome **words** here for anchor stability testing at section ${i}.\n`);
  }
  return parts.join('\n');
}

function buildTableNote() {
  return '# Table\n\n| Label | Item |\n| --- | --- |\n' +
    Array.from({ length: 180 }, (_, i) => `| Row-${String(i).padStart(3, '0')} | Value |`).join('\n');
}

async function runChecks() {
  await withVitePage(async ({ page, baseUrl }) => {
    const longNote = buildLongNote();
    const tableNote = buildTableNote();

    await page.addInitScript(({ notesObj }) => {
      const notes = new Map(Object.entries(notesObj).map(([k, v]) => [k, { content: v, version: '1', has_bom: false }]));
      const treeSnapshot = {
        workspace_id: 'w',
        revision: 1,
        watcher_error: null,
        directories: [{
          workspace_id: 'w',
          path: '',
          items: Array.from(notes.keys()).map((name) => ({ name, is_directory: false, modified_time: null })),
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
              page_width: '72ch',
              link_underline: true,
              frontmatter_font: 'mono',
              fonts: { ui: ['system-ui'], body: ['Georgia', 'serif'], monospace: ['Consolas', 'monospace'] },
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
          save_note: async () => ({ ok: true, version: '2' }),
          resolve_note_link: async (_id, _from, href) => ({ path: href, fragment: '' }),
          media_url: async () => '',
          get_index_status: async () => ({ state: 'ready', processed: 2, total: 2, error: null }),
          get_backlinks: async () => [],
        },
      };
    }, { notesObj: { 'Long.md': longNote, 'Table.md': tableNote } });

    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await page.locator('.workspace-picker > summary').click();
    await page.getByRole('button', { name: 'test', exact: true }).click();

    await page.getByRole('button', { name: 'Long.md', exact: true }).click();
    const panel = page.locator('.note-panel[data-note-path="Long.md"]');
    await panel.locator('.cm-content').waitFor();

    const switchMode = (targetPanel, name) => targetPanel.locator('.note-mode-group').getByRole('button', { name, exact: true }).click();
    const waitFrames = (n = 3) => page.evaluate((count) => new Promise((resolve) => {
      let left = count;
      const step = () => {
        if (--left <= 0) resolve();
        else requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    }), n);

    async function scrollToAnchor(targetPanel, needle, topOffset = 0) {
      await targetPanel.evaluate((root, args) => {
        const read = root.querySelector('.note-read-scroll:not(.mode-kept-hidden) .note-read');
        const isRead = Boolean(read);
        const scroller = isRead ? root.querySelector('.note-scroll') : root.querySelector('.cm-scroller');
        if (!scroller) return;
        const sr = scroller.getBoundingClientRect();
        const blocks = [...root.querySelectorAll('.note-content:not([hidden]):not(.mode-kept-hidden) :is(.cm-line, p, h1, tbody tr)')];
        const el = blocks.find((b) => (b.textContent || '').includes(args.needle));
        if (el) {
          scroller.scrollTop += (el.getBoundingClientRect().top - sr.top) - args.topOffset;
        }
      }, { needle, topOffset });
    }

    async function measureTransition(targetPanel, from, to, needle, topOffset = 0) {
      await switchMode(targetPanel, from);
      await waitFrames(3);
      // Scroll Lab 97 / Row-090 so it is near the top edge (matching anchor selection).
      await scrollToAnchor(targetPanel, needle, topOffset);
      await waitFrames(3);
      if (needle === 'Lab 97' && from === 'Live') {
        await scrollToAnchor(targetPanel, needle, topOffset);
        await waitFrames(2);
      }

      // Check mode button transitions are instant (no background fade lag).
      const btnTransition = await targetPanel.locator('.note-mode-group > button').first().evaluate((el) =>
        getComputedStyle(el).transitionDuration
      );
      assert.ok(btnTransition === '0s', `mode button transition should be 0s, got ${btnTransition}`);

      // Sample frames starting before the click so any scrollTop=0 flash is caught.
      await targetPanel.evaluate((root, args) => {
        const activeScroller = () => {
          const read = root.querySelector('.note-read-scroll:not(.mode-kept-hidden) .note-read');
          const isRead = Boolean(read);
          return {
            isRead,
            el: isRead ? root.querySelector('.note-scroll') : root.querySelector('.cm-scroller'),
          };
        };
        const findAnchor = (scroller) => {
          if (!scroller) return { top: null, height: 0, viewportHeight: 0, isCaret: false };
          const sr = scroller.getBoundingClientRect();
          const blocks = [...root.querySelectorAll('.note-content:not([hidden]):not(.mode-kept-hidden) :is(.cm-line, p, h1, tbody tr)')];
          const el = blocks.find((b) => (b.textContent || '').includes(args.needle));
          if (!el) return { top: null, height: 0, viewportHeight: scroller.clientHeight, isCaret: false };
          const rect = el.getBoundingClientRect();
          let isCaret = false;
          let tile = root.querySelector('.cm-content')?.cmTile;
          while (tile?.parent) tile = tile.parent;
          const view = tile?.view;
          if (view) {
            const caretText = view.state.doc.lineAt(view.state.selection.main.head).text;
            isCaret = caretText.includes(args.needle);
          }
          return { top: rect.top - sr.top, height: rect.height, viewportHeight: scroller.clientHeight, isCaret };
        };
        const { el: s0, isRead: r0 } = activeScroller();
        const a0 = findAnchor(s0);
        window.__flickerSamples = [{
          t: performance.now(),
          isRead: r0,
          scrollTop: s0 ? s0.scrollTop : null,
          anchorTop: a0.top,
          anchorHeight: a0.height,
          viewportHeight: a0.viewportHeight,
          anchorIsCaret: a0.isCaret,
        }];
        const sample = () => {
          const { el: s, isRead } = activeScroller();
          const a = findAnchor(s);
          window.__flickerSamples.push({
            t: performance.now(),
            isRead,
            scrollTop: s ? s.scrollTop : null,
            anchorTop: a.top,
            anchorHeight: a.height,
            viewportHeight: a.viewportHeight,
            anchorIsCaret: a.isCaret,
          });
          window.__flickerRaf = requestAnimationFrame(sample);
        };
        window.__flickerRaf = requestAnimationFrame(sample);
      }, { needle });

      const t0 = Date.now();
      await targetPanel.locator('.note-mode-group').getByRole('button', { name: to, exact: true }).click();
      await waitFrames(5);
      const elapsedMs = Date.now() - t0;
      const samples = await page.evaluate(() => {
        cancelAnimationFrame(window.__flickerRaf);
        return window.__flickerSamples;
      });

      const zeroScrollFrames = samples.filter((s) => s.scrollTop === 0);
      assert.equal(zeroScrollFrames.length, 0, `${from}->${to} had scrollTop===0 frame: ${JSON.stringify(samples)}`);

      const first = samples[0];
      const last = samples[samples.length - 1];
      assert.ok(first.anchorTop !== null && last.anchorTop !== null, `${from}->${to} missing anchor: ${JSON.stringify({ first, last })}`);
      const delta = Math.abs(last.anchorTop - first.anchorTop);
      if (first.anchorIsCaret) {
        const expectedTop = Math.max(0, (last.viewportHeight - last.anchorHeight) / 2);
        const centerDelta = Math.abs(last.anchorTop - expectedTop);
        assert.ok(centerDelta < 4, `${from}->${to} visible caret did not center: got ${last.anchorTop.toFixed(2)}px, expected ${expectedTop.toFixed(2)}px`);
      } else {
        assert.ok(delta < 3, `${from}->${to} anchor delta ${delta.toFixed(2)}px >= 3px (${first.anchorTop.toFixed(2)} -> ${last.anchorTop.toFixed(2)})`);
      }

      const maxFrameGap = samples.slice(1).reduce((m, s, i) => Math.max(m, s.t - samples[i].t), 0);
      console.log(`${needle} ${from}->${to}: ${first.anchorIsCaret ? 'centered' : 'anchored'} top=${last.anchorTop.toFixed(2)}px (delta=${(last.anchorTop - first.anchorTop).toFixed(2)}px), maxFrameGap=${maxFrameGap.toFixed(1)}ms, elapsed=${elapsedMs}ms, zeroFrames=0`);
      return { delta, maxFrameGap, elapsedMs };
    }

    // Jump to Lab 97 via outline first so virtualized CM renders it.
    await page.locator('.outline-list button, .note-outline a, [role="treeitem"]', { hasText: 'Lab 97' }).first().click().catch(async () => {
      await panel.locator('.cm-scroller').evaluate((el) => { el.scrollTop = el.scrollHeight * 0.69; });
    });
    await waitFrames(4);

    // Ensure Lab 97 is in DOM in Live mode before running pairs.
    const found = await panel.locator('.cm-line', { hasText: 'Lab 97' }).count();
    if (!found) {
      await panel.locator('.cm-scroller').evaluate((el) => { el.scrollTop = el.scrollHeight * 0.695; });
      await waitFrames(4);
    }

    const pairs = [
      ['Source', 'Read'],
      ['Live', 'Read'],
      ['Read', 'Live'],
      ['Read', 'Source'],
      ['Source', 'Live'],
      ['Live', 'Source'],
    ];

    for (const [from, to] of pairs) {
      await measureTransition(panel, from, to, 'Lab 97', 2);
    }

    // Check table note Row-090 across transitions too.
    await page.getByRole('button', { name: 'Table.md', exact: true }).click();
    const tablePanel = page.locator('.note-panel[data-note-path="Table.md"]');
    await tablePanel.locator('.cm-lp-table-block tbody tr').nth(90).waitFor();
    await measureTransition(tablePanel, 'Read', 'Live', 'Row-090', 15);
    await measureTransition(tablePanel, 'Live', 'Read', 'Row-090', 15);
    await measureTransition(tablePanel, 'Read', 'Source', 'Row-090', 15);
    await measureTransition(tablePanel, 'Source', 'Read', 'Row-090', 15);
  });
}

(async () => {
  await runChecks();
  console.log('read flicker checks passed');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
