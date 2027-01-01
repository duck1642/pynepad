const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { execSync } = require('node:child_process');
const { withVitePage, FRONTEND_DIR } = require('./helpers/playwrightHarness.cjs');

const SENTINEL_TEXT = 'SENTINEL_SECRET_TEXT_947261';
const SENTINEL_COMP = 'COMPOSITION_SECRET_839201';
const SENTINEL_FILE = 'PRIVATE_PATH_SENTINEL_88123.md';

function startMockReceiver() {
  const received = [];
  const server = http.createServer((req, res) => {
    const origin = req.headers.origin || '';
    if (origin.startsWith('http://127.0.0.1:') || origin.startsWith('http://localhost:')) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    if (req.method === 'POST' && req.url && req.url.startsWith('/events')) {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        try {
          const parsed = JSON.parse(body);
          const records = Array.isArray(parsed.records) ? parsed.records : parsed;
          if (Array.isArray(records)) received.push(...records);
        } catch {}
        res.writeHead(204);
        res.end();
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        url: `http://127.0.0.1:${addr.port}/events?token=test`,
        received,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

function buildInitScript(notesObj, diagConfig) {
  return ({ notesObj: notesMap, diag }) => {
    if (diag) {
      window.__PYNEPAD_EDITOR_DIAGNOSTICS__ = diag;
    }
    const notes = new Map(Object.entries(notesMap).map(([k, v]) => [k, { content: v, version: '1', has_bom: false }]));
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
        get_index_status: async () => ({ state: 'ready', processed: 1, total: 1, error: null }),
        get_backlinks: async () => [],
        get_unresolved_links: async () => [],
      },
    };
  };
}

async function openTestNote(page, baseUrl, fileName) {
  await page.goto(baseUrl, { waitUntil: 'networkidle' });
  await page.locator('.workspace-picker > summary').click();
  await page.getByRole('button', { name: 'test', exact: true }).click();
  await page.getByRole('button', { name: fileName, exact: true }).click();
  const panel = page.locator(`.note-panel[data-note-path="${fileName}"]`);
  await panel.locator('.cm-content').waitFor();
  return panel;
}

async function runDisabledCheck() {
  const receiver = await startMockReceiver();
  try {
    await withVitePage(async ({ page, baseUrl }) => {
      await page.addInitScript(buildInitScript(), {
        notesObj: { [SENTINEL_FILE]: 'Plain text line\n' },
        diag: null,
      });
      const panel = await openTestNote(page, baseUrl, SENTINEL_FILE);
      await panel.locator('.cm-content').click();
      await page.keyboard.type('abc');
      await page.waitForTimeout(300);
      const overlayCount = await page.locator('[data-editor-diagnostics-overlay]').count();
      assert.equal(overlayCount, 0, 'overlay must not exist when disabled');
      assert.equal(receiver.received.length, 0, 'no diagnostic records when disabled');
    });
  } finally {
    await receiver.close();
  }
  console.log('PASS: disabled mode emits zero records and no overlay');
}

async function runPhase1AndPrivacyCheck() {
  const receiver = await startMockReceiver();
  try {
    await withVitePage(async ({ page, baseUrl }) => {
      await page.addInitScript(buildInitScript(), {
        notesObj: { [SENTINEL_FILE]: 'Alpha beta gamma\n' },
        diag: {
          enabled: true,
          endpoint: receiver.url,
          overlay: false,
          flushIntervalMs: 120,
          buildLabel: 'playwright-check',
        },
      });
      const panel = await openTestNote(page, baseUrl, SENTINEL_FILE);
      await panel.locator('.cm-content').click();
      await page.keyboard.press('End');
      await page.keyboard.type(` ${SENTINEL_TEXT}`, { delay: 10 });
      await page.keyboard.press('Backspace');
      await page.keyboard.press('ArrowLeft');
      await page.keyboard.press('ArrowRight');
      // Fast burst typing.
      await page.keyboard.insertText('FASTBURST');
      // Synthetic CDP composition.
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Input.imeSetComposition', { text: SENTINEL_COMP, selectionStart: 1, selectionEnd: 1 });
      await cdp.send('Input.insertText', { text: SENTINEL_COMP });
      await page.waitForTimeout(700);

      // Verify overlay is OFF in Phase 1.
      assert.equal(await page.locator('[data-editor-diagnostics-overlay]').count(), 0, 'overlay must be OFF in Phase 1');

      // Close tab and verify session summary flush.
      const closeBtn = page.locator('.tab-close, .workspace-tab button[aria-label*="Close"], .tab button[aria-label*="Close"]').first();
      if (await closeBtn.count()) {
        await closeBtn.click();
        await page.waitForTimeout(250);
      }
      // Close via discarding unsaved prompt if shown.
      const discardBtn = page.getByRole('button', { name: 'Discard', exact: true });
      if (await discardBtn.count()) {
        await discardBtn.click();
        await page.waitForTimeout(250);
      }
      await page.waitForTimeout(300);
    });
  } finally {
    await receiver.close();
  }

  const records = receiver.received;
  assert.ok(records.length > 10, `expected >10 diagnostic records, got ${records.length}`);
  assert.ok(records.some((r) => r.type === 'session_start'), 'missing session_start record');
  assert.ok(records.some((r) => r.type === 'event' && r.event === 'beforeinput'), 'missing beforeinput event');
  assert.ok(records.some((r) => r.type === 'event' && r.event === 'input'), 'missing input event');
  assert.ok(records.some((r) => r.type === 'event' && r.event === 'compositionstart'), 'missing compositionstart event');
  assert.ok(records.some((r) => r.type === 'event' && r.event === 'cm_doc_change'), 'missing cm_doc_change event');
  assert.ok(records.some((r) => r.type === 'sample' && r.phase === 'settled_500ms'), 'missing settled_500ms sample');
  assert.ok(records.some((r) => r.type === 'sample' && r.reliable === true), 'expected at least one reliable sample');

  const jsonl = records.map((r) => JSON.stringify(r)).join('\n');
  assert.ok(!jsonl.includes(SENTINEL_TEXT), 'PRIVACY LEAK: sentinel document text appeared in JSONL');
  assert.ok(!jsonl.includes(SENTINEL_COMP), 'PRIVACY LEAK: sentinel composition text appeared in JSONL');
  assert.ok(!jsonl.includes(SENTINEL_FILE), 'PRIVACY LEAK: sentinel filename appeared in JSONL');
  assert.ok(!jsonl.includes('Alpha beta gamma'), 'PRIVACY LEAK: note content appeared in JSONL');

  console.log(`PASS: Phase 1 passive JSONL recorded ${records.length} records; privacy sentinels absent`);
}

async function runSyntheticCaretShiftAndOverlayCheck() {
  const receiver = await startMockReceiver();
  try {
    await withVitePage(async ({ page, baseUrl }) => {
      await page.addInitScript(buildInitScript(), {
        notesObj: { 'Synthetic.md': 'Plain reliable line here\n' },
        diag: {
          enabled: true,
          endpoint: receiver.url,
          overlay: true,
          flushIntervalMs: 120,
          buildLabel: 'playwright-synthetic-7px',
        },
      });
      const panel = await openTestNote(page, baseUrl, 'Synthetic.md');
      await panel.locator('.cm-content').click();
      await page.keyboard.press('End');
      await page.waitForTimeout(200);

      // Verify Phase 2 visual overlay is mounted outside .cm-editor with pointer-events: none.
      const overlayInfo = await page.evaluate(() => {
        const el = document.querySelector('[data-editor-diagnostics-overlay="true"]');
        if (!el) return null;
        return {
          inEditor: Boolean(el.closest('.cm-editor')),
          pointerEvents: getComputedStyle(el).pointerEvents,
          lineCount: el.children.length,
        };
      });
      assert.ok(overlayInfo, 'Phase 2 overlay should exist when overlay=true');
      assert.equal(overlayInfo.inEditor, false, 'overlay must be outside .cm-editor');
      assert.equal(overlayInfo.pointerEvents, 'none', 'overlay must have pointer-events: none');
      assert.equal(overlayInfo.lineCount, 2, 'overlay must render exactly 2 lines (ref + cursor)');

      // SYNTHETIC TEST ONLY (NOT a repro of #19): shift .cm-cursor left by 7 CSS px.
      await page.addStyleTag({ content: '.cm-cursor { transform: translateX(-7px) !important; }' });
      await page.keyboard.type('x');
      await page.waitForTimeout(700);
      // Emit additional post-anomaly activity so ring-buffer after-window has records.
      await page.keyboard.press('ArrowLeft');
      await page.waitForTimeout(300);

      // Remove synthetic style and close tab to verify cleanup.
      const closeBtn = page.locator('.tab-close, .workspace-tab button[aria-label*="Close"], .tab button[aria-label*="Close"]').first();
      if (await closeBtn.count()) {
        await closeBtn.click();
        await page.waitForTimeout(150);
      }
      const discardBtn = page.getByRole('button', { name: 'Discard', exact: true });
      if (await discardBtn.count()) {
        await discardBtn.click();
        await page.waitForTimeout(200);
      }
      await page.waitForTimeout(200);
    });
  } finally {
    await receiver.close();
  }

  const records = receiver.received;
  const anomalies = records.filter((r) => r.type === 'anomaly');
  assert.ok(anomalies.length > 0, 'SYNTHETIC 7px shift did not trigger anomaly alarm');
  const persisted = anomalies.find((a) => a.anomaly_kind === 'persisting_500ms');
  assert.ok(persisted, 'SYNTHETIC 7px shift did not fire persisting_500ms anomaly');
  assert.ok(persisted.deltas && persisted.deltas.dx <= -5.5 && persisted.deltas.dx >= -8.5, `expected dx near -7, got ${JSON.stringify(persisted.deltas)}`);
  assert.ok((persisted.ring_before_count || 0) > 0, 'expected ring_before_count > 0 around anomaly');
  const afterRecords = records.filter((r) => r.seq > persisted.seq && r.t_ms <= persisted.t_ms + 2000);
  assert.ok(afterRecords.length > 0, 'expected post-anomaly ring buffer records within 2s');

  console.log(
    `PASS [SYNTHETIC TEST, NOT #19 REPRO]: 7px caret shift triggered persisting_500ms alarm (dx=${persisted.deltas.dx}px, ring_before=${persisted.ring_before_count}, after_2s=${afterRecords.length}) and Phase 2 overlay verified`,
  );
}

function runProductionBuildExclusionCheck() {
  execSync('npm run build', { cwd: FRONTEND_DIR, stdio: 'pipe' });
  const distDir = path.join(FRONTEND_DIR, 'dist');
  const needles = [
    '__PYNEPAD_EDITOR_DIAGNOSTICS__',
    'VITE_EDITOR_DIAGNOSTICS',
    'data-editor-diagnostics-overlay',
    'editorDiagnostics',
  ];
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(js|mjs|css|html)$/.test(entry.name)) files.push(full);
    }
  };
  walk(distDir);
  assert.ok(files.length > 0, 'expected built assets in frontend/dist');
  for (const file of files) {
    const content = fs.readFileSync(file, 'utf8');
    for (const needle of needles) {
      assert.ok(!content.includes(needle), `Production build leaked diagnostic marker "${needle}" in ${path.basename(file)}`);
    }
  }
  console.log(`PASS: production build (${files.length} assets) excludes all diagnostic code and bridge markers`);
}

async function main() {
  await runDisabledCheck();
  await runPhase1AndPrivacyCheck();
  await runSyntheticCaretShiftAndOverlayCheck();
  runProductionBuildExclusionCheck();
  console.log('ALL EDITOR DIAGNOSTICS CHECKS PASSED');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
