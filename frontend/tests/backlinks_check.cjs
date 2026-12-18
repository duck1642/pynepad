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
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err));

    await page.addInitScript(() => {
      const state = new EventTarget();
      const notes = new Map([
        ['target.md', { content: `# Target Note\n\nReferenced here.\n\n${Array.from({ length: 40 }, (_, i) => `Filler paragraph ${i + 1}.\n`).join('\n')}\n## Section Two\n\n${Array.from({ length: 40 }, (_, i) => `Section two paragraph ${i + 1}.\n`).join('\n')}\n`, version: '1', has_bom: false }],
        ['source.md', { content: '# Source Note\n\nSee [Target](target.md) for details.\nAlso see [Missing](missing.md#heading).\n', version: '1', has_bom: false }],
        ['lonely.md', { content: '# Lonely Note\n\nSee [Section Two](target.md#section-two).\n\nBroken [Ghost](ghost.md).\n', version: '1', has_bom: false }],
      ]);
      const treeSnapshot = {
        workspace_id: 'w',
        revision: 1,
        watcher_error: null,
        directories: [{
          workspace_id: 'w',
          path: '',
          items: [
            { name: 'lonely.md', is_directory: false, modified_time: null },
            { name: 'source.md', is_directory: false, modified_time: null },
            { name: 'target.md', is_directory: false, modified_time: null },
          ],
          loading: false,
          stale: false,
          error: null,
        }],
      };

      let indexStatus = { state: 'scanning', processed: 1, total: 3, error: null };
      let failStatusNext = false;
      let failBacklinks = false;
      let failOutgoing = false;
      let failUnresolved = false;
      let unresolvedEmpty = false;
      let backlinkDelayMs = 0;
      window.rebuildCount = 0;
      window.backlinkCallPaths = [];
      window.unresolvedCallCount = 0;
      window.failNextStatusRequest = () => { failStatusNext = true; };
      window.setFailBacklinks = (val) => { failBacklinks = val; };
      window.setFailOutgoing = (val) => { failOutgoing = val; };
      window.setFailUnresolved = (val) => { failUnresolved = val; };
      window.setUnresolvedEmpty = (val) => { unresolvedEmpty = val; };
      window.setBacklinkDelay = (ms) => { backlinkDelayMs = ms; };
      window.setIndexState = (next) => {
        indexStatus = next;
        state.dispatchEvent(new CustomEvent('change', { detail: { key: 'index_revision' } }));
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
          get_index_status: async () => {
            if (failStatusNext) {
              failStatusNext = false;
              throw new Error('status RPC failed');
            }
            return indexStatus;
          },
          get_backlinks: async (_id, p) => {
            window.backlinkCallPaths.push(p);
            if (backlinkDelayMs > 0) {
              await new Promise((resolve) => setTimeout(resolve, backlinkDelayMs));
            }
            if (failBacklinks) {
              throw new Error('backlinks RPC failed');
            }
            if (p === 'target.md') {
              return [{
                source: 'source.md',
                target: 'target.md',
                fragment: '',
                destination: 'target.md',
                line: 3,
                column: 5,
                byte_start: 19,
                byte_end: 38,
                resolved: true,
              }];
            }
            return [];
          },
          get_outgoing_links: async (_id, p) => {
            if (failOutgoing) {
              throw new Error('outgoing RPC failed');
            }
            if (p === 'source.md') {
              return [
                {
                  source: 'source.md',
                  target: 'target.md',
                  fragment: '',
                  destination: 'target.md',
                  line: 3,
                  column: 5,
                  byte_start: 19,
                  byte_end: 38,
                  resolved: true,
                },
                {
                  source: 'source.md',
                  target: 'missing.md',
                  fragment: 'heading',
                  destination: 'missing.md#heading',
                  line: 4,
                  column: 10,
                  byte_start: 61,
                  byte_end: 90,
                  resolved: false,
                },
              ];
            }
            if (p === 'lonely.md') {
              return [
                {
                  source: 'lonely.md',
                  target: 'target.md',
                  fragment: 'section-two',
                  destination: 'target.md#section-two',
                  line: 3,
                  column: 5,
                  byte_start: 19,
                  byte_end: 55,
                  resolved: true,
                },
                {
                  source: 'lonely.md',
                  target: 'ghost.md',
                  fragment: '',
                  destination: 'ghost.md',
                  line: 5,
                  column: 8,
                  byte_start: 64,
                  byte_end: 81,
                  resolved: false,
                },
              ];
            }
            return [];
          },
          get_unresolved_links: async (_id, p = null) => {
            window.unresolvedCallCount += 1;
            if (failUnresolved) {
              throw new Error('unresolved RPC failed');
            }
            if (unresolvedEmpty) {
              return [];
            }
            const all = [
              {
                source: 'source.md',
                target: 'missing.md',
                fragment: 'heading',
                destination: 'missing.md#heading',
                line: 4,
                column: 10,
                byte_start: 61,
                byte_end: 90,
                resolved: false,
              },
              {
                source: 'lonely.md',
                target: 'ghost.md',
                fragment: '',
                destination: 'ghost.md',
                line: 5,
                column: 8,
                byte_start: 44,
                byte_end: 61,
                resolved: false,
              },
            ];
            return p ? all.filter((item) => item.source === p) : all;
          },
          rebuild_backlink_index: async () => {
            window.rebuildCount += 1;
            window.setIndexState({ state: 'ready', processed: 3, total: 3, error: null });
          },
        },
      };
    });

    await page.goto(baseUrl);
    await page.locator('.workspace-picker > summary').click();
    await page.getByRole('button', { name: 'test', exact: true }).click();
    await page.getByRole('button', { name: 'target.md', exact: true }).click();
    await page.locator('.note-panel[data-note-path="target.md"]:not(.inactive)').waitFor();

    // Switch right sidebar to Backlinks tab.
    await page.getByRole('tab', { name: 'Backlinks' }).click();

    // 1. Scanning progress updates live on index_revision.
    await page.getByText('Indexing notes (1 / 3)...').waitFor();
    await page.evaluate(() => window.setIndexState({ state: 'scanning', processed: 2, total: 3, error: null }));
    await page.getByText('Indexing notes (2 / 3)...').waitFor();
    await maybeScreenshot(page, 'backlinks_scanning.png');

    // 1b. If get_index_status fails while status is still 'scanning', error state wins over scanning!
    await page.evaluate(() => {
      window.failNextStatusRequest();
      window.setIndexState({ state: 'scanning', processed: 2, total: 3, error: null });
    });
    await page.locator('.backlinks-error').getByText('Could not load backlinks.').waitFor();
    await page.getByRole('button', { name: 'Rebuild index', exact: true }).waitFor();

    // 2. Ready state with backlink -> switching to lonely.md with delayed response clears stale backlinks immediately!
    await page.evaluate(() => {
      window.backlinkCallPaths = [];
      window.setIndexState({ state: 'ready', processed: 3, total: 3, error: null });
    });
    await page.locator('.backlink-item', { hasText: 'source.md' }).waitFor();
    await page.waitForTimeout(100);
    assert.deepEqual(await page.evaluate(() => window.backlinkCallPaths), ['target.md']);
    await maybeScreenshot(page, 'backlinks_ready.png');

    await page.evaluate(() => window.setBacklinkDelay(350));
    await page.getByRole('button', { name: 'lonely.md', exact: true }).click();
    await page.locator('.note-panel[data-note-path="lonely.md"]:not(.inactive)').waitFor();
    assert.equal(await page.locator('.backlink-item', { hasText: 'source.md' }).count(), 0);
    await page.getByText('Loading backlinks...').waitFor();
    await page.getByText('No backlinks to this note.').waitFor();
    await page.evaluate(() => window.setBacklinkDelay(0));

    // 2b. Click backlink on target.md -> opens source.md at exact line and column.
    await page.getByRole('button', { name: 'target.md', exact: true }).click();
    await page.locator('.backlink-item', { hasText: 'source.md' }).waitFor();
    await page.locator('.backlink-item', { hasText: 'source.md' }).click();
    await page.locator('.note-panel[data-note-path="source.md"]:not(.inactive)').waitFor();
    await page.locator('.status-details').getByText('Ln 3, Col 5').waitFor();

    // 3. Error state and Rebuild index recovery.
    await page.evaluate(() => window.setIndexState({ state: 'error', processed: 0, total: null, error: 'SQLite index is corrupt' }));
    await page.locator('.backlinks-error').getByText('SQLite index is corrupt').waitFor();
    await page.getByRole('button', { name: 'Rebuild index', exact: true }).click();
    assert.equal(await page.evaluate(() => window.rebuildCount), 1);
    await page.getByText('No backlinks to this note.').waitFor();

    // 4. Verify sub-tab counts on source.md, Outgoing view, and Unresolved view.
    const incomingSubtab = page.locator('.links-subtab', { hasText: 'Incoming' });
    const outgoingSubtab = page.locator('.links-subtab', { hasText: 'Outgoing' });
    const unresolvedSubtab = page.locator('.links-subtab', { hasText: 'Unresolved' });
    await incomingSubtab.locator('.links-subtab-count').getByText('0', { exact: true }).waitFor();
    await outgoingSubtab.locator('.links-subtab-count').getByText('2', { exact: true }).waitFor();
    await unresolvedSubtab.locator('.links-subtab-count').getByText('2', { exact: true }).waitFor();

    // 4a. Outgoing view: resolved link opens target.md; unresolved link shows badge and jumps to source line.
    await outgoingSubtab.click();
    assert.equal(await outgoingSubtab.getAttribute('aria-pressed'), 'true');
    const resolvedOutgoing = page.locator('.backlink-item', { hasText: 'target.md' });
    const unresolvedOutgoing = page.locator('.backlink-item', { hasText: 'missing.md#heading' });
    await resolvedOutgoing.waitFor();
    await unresolvedOutgoing.locator('.backlink-unresolved-badge').getByText('Unresolved', { exact: true }).waitFor();
    await maybeScreenshot(page, 'links_outgoing.png');

    await resolvedOutgoing.click();
    await page.locator('.note-panel[data-note-path="target.md"]:not(.inactive)').waitFor();
    await incomingSubtab.locator('.links-subtab-count').getByText('1', { exact: true }).waitFor();
    await outgoingSubtab.locator('.links-subtab-count').getByText('0', { exact: true }).waitFor();
    await page.getByText('No outgoing links in this note.').waitFor();

    await page.getByRole('button', { name: 'source.md', exact: true }).click();
    await page.locator('.note-panel[data-note-path="source.md"]:not(.inactive)').waitFor();
    await unresolvedOutgoing.click();
    await page.locator('.status-details').getByText('Ln 4, Col 10').waitFor();

    // 4b. Unresolved view: workspace-wide list opens source note at broken link line.
    await unresolvedSubtab.click();
    assert.equal(await unresolvedSubtab.getAttribute('aria-pressed'), 'true');
    await page.locator('.backlink-item', { hasText: '-> missing.md#heading' }).waitFor();
    const lonelyUnresolved = page.locator('.backlink-item', { hasText: '-> ghost.md' });
    await lonelyUnresolved.waitFor();
    await maybeScreenshot(page, 'links_unresolved.png');

    await lonelyUnresolved.click();
    await page.locator('.note-panel[data-note-path="lonely.md"]:not(.inactive)').waitFor();
    await page.locator('.status-details').getByText('Ln 5, Col 8').waitFor();

    // 5. Switching tabs does NOT re-call get_unresolved_links.
    const unresolvedCallsBefore = await page.evaluate(() => window.unresolvedCallCount);
    assert.ok(unresolvedCallsBefore >= 1, 'Expected at least one get_unresolved_links call');
    await page.getByRole('button', { name: 'source.md', exact: true }).click();
    await page.locator('.note-panel[data-note-path="source.md"]:not(.inactive)').waitFor();
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => window.unresolvedCallCount), unresolvedCallsBefore);

    // 6. Delayed get_backlinks on tab switch does NOT blank Unresolved view or hide its count.
    await page.evaluate(() => window.setBacklinkDelay(400));
    await page.getByRole('button', { name: 'lonely.md', exact: true }).click();
    await page.locator('.note-panel[data-note-path="lonely.md"]:not(.inactive)').waitFor();
    await page.waitForTimeout(50);
    assert.equal(await unresolvedSubtab.locator('.links-subtab-count').textContent(), '2');
    assert.equal(await page.locator('.backlink-item', { hasText: '-> missing.md#heading' }).count(), 1);
    assert.equal(await page.locator('.backlink-item', { hasText: '-> ghost.md' }).count(), 1);
    await page.waitForTimeout(450);
    await page.evaluate(() => window.setBacklinkDelay(0));
    assert.equal(await page.evaluate(() => window.unresolvedCallCount), unresolvedCallsBefore);

    // 7. Outgoing link with heading fragment opens target note and navigates to heading.
    await outgoingSubtab.click();
    const fragmentOutgoing = page.locator('.backlink-item', { hasText: 'target.md#section-two' });
    await fragmentOutgoing.waitFor();
    await fragmentOutgoing.click();
    const targetPanel = page.locator('.note-panel[data-note-path="target.md"]:not(.inactive)');
    await targetPanel.waitFor();
    const targetHeading = targetPanel.locator('.note-read:not([hidden]) #section-two');
    await targetHeading.waitFor();
    await page.waitForFunction(() => {
      const panel = document.querySelector('.note-panel[data-note-path="target.md"]:not(.inactive)');
      const scroll = panel?.querySelector('.note-scroll');
      const heading = panel?.querySelector('.note-read:not([hidden]) #section-two');
      if (!scroll || !heading) return false;
      const delta = Math.abs(heading.getBoundingClientRect().top - scroll.getBoundingClientRect().top);
      return scroll.scrollTop > 0 && delta < 120;
    });

    // 8. Partial RPC failure (get_outgoing_links throws) does NOT wipe Incoming/Unresolved and shows error only on Outgoing.
    await page.evaluate(() => {
      window.setFailOutgoing(true);
      window.setIndexState({ state: 'ready', processed: 3, total: 3, error: null });
    });
    await page.locator('.links-subtabs').waitFor();
    await incomingSubtab.locator('.links-subtab-count').getByText('1', { exact: true }).waitFor();
    await unresolvedSubtab.locator('.links-subtab-count').getByText('2', { exact: true }).waitFor();
    assert.equal(await outgoingSubtab.locator('.links-subtab-count').count(), 0);
    await outgoingSubtab.click();
    await page.locator('.backlinks-error').getByText('Could not load outgoing links.').waitFor();
    await incomingSubtab.click();
    await page.locator('.backlink-item', { hasText: 'source.md' }).waitFor();
    await unresolvedSubtab.click();
    await page.locator('.backlink-item', { hasText: '-> missing.md#heading' }).waitFor();
    await page.locator('.backlink-item', { hasText: '-> ghost.md' }).waitFor();
    await page.evaluate(() => window.setFailOutgoing(false));

    // 8b. Partial RPC failure (get_backlinks throws) keeps sub-tabs usable and preserves Outgoing/Unresolved.
    await page.evaluate(() => window.setFailBacklinks(true));
    await page.getByRole('button', { name: 'source.md', exact: true }).click();
    await page.locator('.note-panel[data-note-path="source.md"]:not(.inactive)').waitFor();
    await page.locator('.links-subtabs').waitFor();
    await outgoingSubtab.locator('.links-subtab-count').getByText('2', { exact: true }).waitFor();
    await unresolvedSubtab.locator('.links-subtab-count').getByText('2', { exact: true }).waitFor();
    assert.equal(await incomingSubtab.locator('.links-subtab-count').count(), 0);
    await incomingSubtab.click();
    await page.locator('.backlinks-error').getByText('Could not load backlinks.').waitFor();
    await outgoingSubtab.click();
    await page.locator('.backlink-item', { hasText: 'missing.md#heading' }).waitFor();
    await page.evaluate(() => window.setFailBacklinks(false));

    // 9. Unresolved empty state.
    await unresolvedSubtab.click();
    await page.evaluate(() => {
      window.setUnresolvedEmpty(true);
      window.setIndexState({ state: 'ready', processed: 3, total: 3, error: null });
    });
    await unresolvedSubtab.locator('.links-subtab-count').getByText('0', { exact: true }).waitFor();
    await page.getByText('No unresolved links in this workspace.').waitFor();
    await page.evaluate(() => window.setUnresolvedEmpty(false));

    // 10. Direct BacklinksPanel check: Outgoing !notePath state and unresolved outgoing fallback to onOpenBacklink.
    const fallbackResult = await page.evaluate(async () => {
      const { mount, unmount } = await import('/node_modules/.vite/deps/svelte.js');
      const { default: BacklinksPanel } = await import('/src/BacklinksPanel.svelte');
      const host = document.createElement('div');
      document.body.appendChild(host);
      const calls = [];
      const app1 = mount(BacklinksPanel, {
        target: host,
        props: {
          notePath: null,
          status: { state: 'ready', processed: 0, total: 0, error: null },
          links: [],
          outgoingLinks: [],
          unresolvedLinks: [],
          error: '',
          onOpenBacklink: (link, newTab) => calls.push({ source: link.source, line: link.line, newTab }),
          onRebuildIndex: () => {},
        },
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      const buttons1 = Array.from(host.querySelectorAll('.links-subtab'));
      buttons1.find((el) => el.textContent?.includes('Outgoing'))?.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
      const emptyOutgoingText = host.textContent || '';
      unmount(app1);

      const app2 = mount(BacklinksPanel, {
        target: host,
        props: {
          notePath: 'source.md',
          status: { state: 'ready', processed: 1, total: 1, error: null },
          links: [],
          outgoingLinks: [{
            source: 'source.md',
            target: 'missing.md',
            fragment: 'heading',
            destination: 'missing.md#heading',
            line: 4,
            column: 10,
            byte_start: 61,
            byte_end: 90,
            resolved: false,
          }],
          unresolvedLinks: [],
          error: '',
          onOpenBacklink: (link, newTab) => calls.push({ source: link.source, line: link.line, newTab }),
          onRebuildIndex: () => {},
        },
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      const buttons2 = Array.from(host.querySelectorAll('.links-subtab'));
      buttons2.find((el) => el.textContent?.includes('Outgoing'))?.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
      host.querySelector('.backlink-item')?.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
      unmount(app2);
      host.remove();
      return { emptyOutgoingText, calls };
    });
    assert.ok(fallbackResult.emptyOutgoingText.includes('Open a Markdown note to see outgoing links.'));
    assert.deepEqual(fallbackResult.calls, [{ source: 'source.md', line: 4, newTab: false }]);

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.map((e) => e.message).join('; ')}`);
    console.log('headless backlinks checks passed');
  } finally {
    if (browser) await browser.close();
    vite.kill();
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
