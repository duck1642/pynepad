const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')
const { chromium } = require('playwright-core')
const { startViteServer, freePort } = require('./helpers/playwrightHarness.cjs')

const OUT_DIR = path.resolve(__dirname, '../../tmp/graph-test')

function buildFixturePyng() {
  const paths = [
    'Overview.md',
    'Projects/Pynepad.md',
    'Projects/Graph View.md',
    'Projects/Editor.md',
    'Projects/Search.md',
    'Notes/CosmosGL.md',
    'Notes/WebGL2.md',
    'Notes/Layout Cache.md',
    'Notes/Performance.md',
    'Notes/Typography.md',
    'Notes/Warm Charcoal.md',
    'Notes/Warm Paper.md',
    'Daily/2026-12-26.md',
    'Daily/2026-12-27.md',
    'Daily/2026-12-28.md',
    'Ideas/Local Graph.md',
    'Ideas/Backlinks.md',
    'Ideas/Unresolved Topic.md',
    'Archive/Old Draft.md',
  ]
  const edges = [
    0, 1, 0, 2, 0, 3, 0, 4,
    1, 2, 1, 3, 1, 4, 1, 9,
    2, 5, 2, 6, 2, 7, 2, 8, 2, 15,
    3, 9, 3, 10, 3, 11,
    4, 16,
    5, 6, 5, 8,
    7, 8,
    10, 11,
    12, 13, 13, 14, 14, 2, 14, 0,
    15, 16, 15, 17,
    2, 17,
  ]
  const N = paths.length
  const E = edges.length / 2
  const degrees = new Array(N).fill(0)
  for (let i = 0; i < edges.length; i++) degrees[edges[i]] += 1
  const existing = paths.map((p) => (p.includes('Unresolved') ? 0 : 1))

  const metaBuf = Buffer.from(JSON.stringify(paths), 'utf8')
  const edgesOffset = 20
  const degreesOffset = edgesOffset + E * 8
  const existingOffset = degreesOffset + N * 4
  const metaOffset = (existingOffset + N + 3) & ~3
  const buf = Buffer.alloc(metaOffset + metaBuf.length)

  buf.write('PYNG', 0, 'ascii')
  buf.writeUInt32LE(1, 4)
  buf.writeUInt32LE(N, 8)
  buf.writeUInt32LE(E, 12)
  buf.writeUInt32LE(metaBuf.length, 16)
  for (let i = 0; i < edges.length; i++) {
    buf.writeUInt32LE(edges[i], edgesOffset + i * 4)
  }
  for (let i = 0; i < N; i++) {
    buf.writeUInt32LE(degrees[i], degreesOffset + i * 4)
    buf.writeUInt8(existing[i], existingOffset + i)
  }
  metaBuf.copy(buf, metaOffset)
  return { buf, paths, edgeCount: E }
}

async function startFixtureServer() {
  const fixture = buildFixturePyng()
  let graphFetches = 0
  let layoutGets = 0
  let layoutPosts = 0
  let savedLayoutBuf = null

  const port = await freePort()
  const server = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
    res.setHeader('Access-Control-Expose-Headers', 'X-Pyne-Ready')

    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }

    const url = new URL(req.url || '/', `http://127.0.0.1:${port}`)
    if (url.pathname === '/graph') {
      graphFetches += 1
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'X-Pyne-Ready': '1',
      })
      res.end(fixture.buf)
      return
    }

    if (url.pathname === '/graph-layout') {
      if (req.method === 'GET') {
        layoutGets += 1
        if (!savedLayoutBuf) {
          res.writeHead(204)
          res.end()
        } else {
          res.writeHead(200, { 'Content-Type': 'application/octet-stream' })
          res.end(savedLayoutBuf)
        }
        return
      }
      if (req.method === 'POST') {
        const chunks = []
        req.on('data', (c) => chunks.push(c))
        req.on('end', () => {
          const body = Buffer.concat(chunks)
          assert.ok(body.length >= 16, 'PYNL payload too short')
          assert.equal(body.subarray(0, 4).toString('ascii'), 'PYNL', 'Invalid PYNL magic')
          assert.equal(body.readUInt32LE(4), 1, 'Invalid PYNL version')
          savedLayoutBuf = body
          layoutPosts += 1
          res.writeHead(204)
          res.end()
        })
        return
      }
    }

    res.writeHead(404)
    res.end('Not found')
  })

  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve))
  return {
    port,
    graphUrl: `http://127.0.0.1:${port}/graph`,
    layoutUrl: `http://127.0.0.1:${port}/graph-layout`,
    stats: () => ({ graphFetches, layoutGets, layoutPosts, hasLayout: Boolean(savedLayoutBuf) }),
    fixture,
    close: () => new Promise((resolve) => server.close(resolve)),
  }
}

;(async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const fixtureServer = await startFixtureServer()
  const vite = await startViteServer()
  let browser

  try {
    browser = await chromium.launch({
      headless: true,
      channel: 'msedge',
      args: [
        '--use-gl=angle',
        '--use-angle=d3d11',
        '--enable-webgl',
        '--ignore-gpu-blocklist',
      ],
    })

    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
    const pageErrors = []
    const consoleErrors = []
    const loadedScripts = []

    page.on('pageerror', (err) => {
      pageErrors.push(err.message)
      console.error('[pageerror]', err.message)
    })
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text())
        console.error('[console.error]', msg.text())
      }
    })
    page.on('request', (req) => {
      if (req.url().includes('/src/') || req.url().includes('cosmos') || req.url().includes('GraphView')) {
        loadedScripts.push(req.url())
      }
    })

    await page.addInitScript(({ graphUrl, layoutUrl, paths }) => {
      const notes = new Map(paths.map((p) => [p, { content: `# ${p.replace(/\.md$/, '')}\n\nFixture note content.`, version: '1' }]))
      const rootItems = [
        { name: 'Overview.md', is_directory: false, modified_time: null },
        { name: 'Projects', is_directory: true, modified_time: null },
      ]
      let savedGraphFps = 60
      window.graphFpsCalls = []
      window.appearance = {
        theme: 'warm-charcoal',
        custom_themes: {},
        surface_mode: 'framed',
        page_width: '74ch',
        fonts: { ui: ['Segoe UI'], body: ['Georgia'], monospace: ['Consolas'] },
        font_sizes: { ui: 13, body: 16, monospace: 14 },
        font_weights: { ui: 400, body: 400, monospace: 400 },
        theme_overrides: {},
        markdown: {
          heading_font: null,
          heading_weight: null,
          heading_italic: false,
          blockquote_weight: null,
          blockquote_italic: false,
          strike_completed: true,
          link_underline: true,
          table_striped: false,
          frontmatter_font: 'mono',
        },
        file_icons: { set: 'default', extensions: {} },
      }

      const snap = {
        workspace_id: 'fixture-ws',
        revision: 1,
        watcher_error: null,
        directories: [{ workspace_id: 'fixture-ws', path: '', items: rootItems, loading: false, stale: false, error: null }],
      }

      window.pywebview = {
        state: new EventTarget(),
        api: {
          ping: async () => 'pong',
          get_settings: async () => ({
            workspaces: ['fixture-vault'],
            blocked_extensions: ['.exe'],
            debug: false,
            zoom: 100,
            tab_size: 4,
            graph_fps: savedGraphFps,
            editor: { autosave: true, auto_reload: true, reload_notice: true, find_replace: true },
          }),
          set_graph_fps: async (fps) => {
            savedGraphFps = fps
            window.graphFpsCalls.push(fps)
            return fps
          },
          get_graph_url: async () => graphUrl,
          get_graph_layout_url: async () => layoutUrl,
          set_debug: async () => {},
          set_tab_size: async (s) => s,
          set_editor_preference: async () => {},
          set_blocked_extensions: async () => {},
          choose_workspace_directory: async () => null,
          add_workspace: async () => ['fixture-vault'],
          remove_workspace: async () => [],
          relocate_workspace: async () => ['fixture-vault'],
          list_previous_drafts: async () => [],
          list_previous_history: async () => [],
          read_previous_history: async () => '',
          get_workspace_settings: async () => ({
            automatic_link_update: true,
            link_update_scope: 'skip_hidden',
            appearance: window.appearance,
            attachment_folder: '.attachments',
            new_notes_folder: '',
            templates_folder: null,
            template_date_format: 'YYYY-MM-DD',
            template_time_format: 'HH:mm',
            default_note_mode: 'live',
            deletion_mode: 'recycle_bin',
          }),
          set_workspace_appearance: async (_id, patch) => {
            window.appearance = { ...window.appearance, ...patch }
          },
          set_new_items_folder: async () => {},
          set_attachment_folder: async () => '.attachments',
          set_default_note_mode: async () => {},
          set_deletion_mode: async () => {},
          set_automatic_link_update: async () => {},
          set_link_update_scope: async () => {},
          open_workspace: async () => snap,
          get_tree: async () => snap,
          set_directory_visible: async () => snap,
          set_tree_sort: async () => snap,
          refresh_tree: async () => snap,
          read_note: async (_id, p) => {
            const note = notes.get(p) || { content: `# ${p}`, version: '1' }
            return { path: p, content: note.content, version: note.version }
          },
          save_note: async (_id, p, content, version) => ({ path: p, content, version: String(Number(version) + 1) }),
          list_plan_notes: async () => [],
          read_plan_notes: async () => ({ notes: [], next_index: 0 }),
          plan_link_targets_batch: async () => [],
          commit_move: async () => ({ destination: '', updated: [], failures: [], history_failures: [] }),
          create_note: async () => '',
          create_directory: async () => '',
          resolve_note_link: async () => ({ path: '', fragment: '' }),
          open_workspace_file: async () => true,
          reveal_workspace_file: async () => {},
          media_url: async () => '',
          save_image_attachment: async () => ({ path: '', relative_href: '', name: '' }),
          open_external_link: async () => {},
          get_index_status: async () => ({ state: 'ready', processed: paths.length, total: paths.length, error: null }),
          get_backlinks: async () => [],
          get_outgoing_links: async () => [],
          get_unresolved_links: async () => [],
          list_draft_paths: async () => [],
          get_drafts: async () => [],
          set_open_files: async () => {},
          set_open_notes: async () => {},
          check_session_paths: async () => [],
          get_session: async () => null,
          save_session: async () => {},
          finish_close: async () => {},
        },
      }
    }, {
      graphUrl: fixtureServer.graphUrl,
      layoutUrl: fixtureServer.layoutUrl,
      paths: fixtureServer.fixture.paths,
    })

    await page.goto(vite.url, { waitUntil: 'networkidle' })
    await page.waitForSelector('.activity-button[aria-label="Graph view"]')
    await page.evaluate(() => window.dispatchEvent(new Event('pywebviewready')))
    await page.waitForSelector('.file-tree', { timeout: 10000 })

    // 1. Verify Graph View is NOT loaded eagerly before clicking
    const loadedBeforeClick = loadedScripts.some((u) => u.includes('GraphView') || u.includes('cosmos'))
    assert.equal(loadedBeforeClick, false, 'GraphView/cosmos should not load before opening Graph View')

    // Select fixture workspace from picker
    await page.locator('.workspace-picker > summary').click()
    await page.locator('.workspace-picker-menu').getByRole('button', { name: /fixture-vault/ }).click()
    await page.locator('.file-tree').getByText('Overview.md').waitFor({ state: 'visible', timeout: 10000 })

    // Open a note so Local Graph has an active note
    await page.locator('.file-tree').getByText('Overview.md').click()
    await page.waitForTimeout(350)

    // 2. Test Settings -> Application -> Graph FPS slider
    await page.locator('details.settings-menu > summary').click()
    await page.getByRole('button', { name: 'Open Settings' }).click()
    await page.waitForSelector('.settings-modal')
    await page.getByRole('tab', { name: 'Application' }).click()

    const fpsSlider = page.locator('#settings-graph-fps')
    await fpsSlider.waitFor({ state: 'visible' })
    assert.equal(await fpsSlider.getAttribute('min'), '30')
    assert.equal(await fpsSlider.getAttribute('max'), '144')
    assert.equal(await fpsSlider.inputValue(), '60')
    assert.ok((await page.locator('.setting-slider-value').textContent()).includes('60 FPS'))

    // Adjust slider to 90 FPS
    await fpsSlider.evaluate((el) => {
      el.value = '90'
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await page.waitForTimeout(200)
    assert.ok((await page.locator('.setting-slider-value').textContent()).includes('90 FPS'))
    const calls = await page.evaluate(() => window.graphFpsCalls)
    assert.deepEqual(calls, [90], 'Expected set_graph_fps(90) call')

    // Check Settings search finds Graph FPS
    const settingsSearch = page.locator('.settings-search')
    await settingsSearch.fill('fps')
    await page.waitForTimeout(150)
    assert.equal(await page.locator('[data-settings-group="graph"]').isVisible(), true)
    await page.screenshot({ path: path.join(OUT_DIR, 'settings-fps.png') })
    await settingsSearch.fill('')
    await page.locator('.settings-modal-close').click()
    await page.waitForSelector('.settings-modal', { state: 'hidden' })

    // 3. Open Graph View tab (triggers lazy load + WebGL2 init)
    await page.locator('.activity-button[aria-label="Graph view"]').click()
    const graphTab = page.locator('.document-tab', { hasText: 'Graph' })
    await graphTab.waitFor({ state: 'visible', timeout: 10000 })
    // Verify switching to Overview.md tab hides Graph pane while keeping Graph tab open
    await page.locator('.document-tab', { hasText: 'Overview.md' }).locator('.document-tab-select').click()
    await page.waitForTimeout(200)
    assert.equal(await graphTab.isVisible(), true, 'Graph tab should stay open when switching to a note tab')
    assert.equal(await page.locator('.graph-view:not(.is-local)').count(), 0, 'Global Graph pane should unmount/hide when another tab is active')
    await graphTab.locator('.document-tab-select').click()
    try {
      await page.waitForSelector('.graph-view:not(.is-local)', { timeout: 10000 })
    } catch (e) {
      const text = await page.locator('.document-host').innerText().catch(() => '<missing>')
      console.error('document-host text:', text)
      await page.screenshot({ path: path.join(OUT_DIR, 'debug-open-failed.png') })
      throw e
    }
    await page.waitForSelector('.graph-canvas-host canvas')
    // Wait for simulation to settle a bit
    await page.waitForTimeout(1400)

    const loadedAfterClick = loadedScripts.some((u) => u.includes('GraphView') || u.includes('cosmos'))
    assert.equal(loadedAfterClick, true, 'GraphView/cosmos should lazy-load on click')

    // Verify no WebGL fallback error
    const errorCount = await page.locator('.graph-overlay-message[role="alert"]').count()
    if (errorCount > 0) {
      const errText = await page.locator('.graph-overlay-message[role="alert"]').textContent()
      throw new Error(`Graph view showed error overlay: ${errText}`)
    }

    const statusText = await page.locator('.graph-status-pill').textContent()
    assert.ok(statusText.includes('19 notes'), `Expected 19 notes in status pill, got: ${statusText}`)
    assert.ok(statusText.includes('FPS cap 90'), `Expected FPS cap 90 in status bar, got: ${statusText}`)

    // Screenshot: Global dark
    await page.screenshot({ path: path.join(OUT_DIR, 'global-dark.png') })

    // Verify canvas bounding box is non-zero
    const box = await page.locator('.graph-canvas-host canvas').first().boundingBox()
    assert.ok(box && box.width > 300 && box.height > 200, `Unexpected canvas box: ${JSON.stringify(box)}`)

    // 4. Test single unified settings panel (Filters, Groups, Display, Forces)
    const panelOutDir = path.resolve(__dirname, '../../tmp/qa-final/graph')
    fs.mkdirSync(panelOutDir, { recursive: true })
    assert.equal(await page.locator('.graph-view:not(.is-local) button[aria-label="Graph color groups"]').count(), 0, 'Separate Groups button should be removed')
    assert.equal(await page.locator('.graph-view:not(.is-local) .graph-toolbar').count(), 0, 'Standalone Global Graph toolbar should be removed')
    assert.equal(await page.getByRole('button', { name: 'Fit graph to view', exact: true }).locator('svg').isVisible(), true, 'Fit must stay directly accessible outside the panel')
    await page.screenshot({ path: path.join(panelOutDir, 'collapsed-dark-1280.png') })

    await page.locator('button[aria-label="Graph display settings"]').click()
    await page.waitForSelector('.graph-popover')
    const panel = page.locator('.graph-popover')
    const choose = name => panel.getByRole('button', { name, exact: true }).click()
    assert.deepEqual(await panel.locator('.graph-panel-nav button').allInnerTexts(), ['Filters', 'Display', 'Forces'])
    await page.waitForFunction(() => {
      const graph = document.querySelector('.graph-canvas-host').getBoundingClientRect()
      return graph.right <= document.querySelector('.graph-popover').getBoundingClientRect().left
    })
    await page.waitForTimeout(350)
    await page.screenshot({ path: path.join(panelOutDir, 'default.png') })
    await panel.screenshot({ path: path.join(panelOutDir, 'detail.png') })
    const orphans = panel.getByRole('checkbox', { name: /Orphans/ })
    await orphans.uncheck()
    await page.locator('.graph-filter-input').fill('+orphans')
    await page.waitForFunction(() => document.querySelector('.graph-status-pill').textContent.includes('1 note'))
    assert.ok(await orphans.isDisabled() && await orphans.isChecked())
    await page.locator('.graph-filter-input').fill('')
    assert.ok(await orphans.isEnabled() && !(await orphans.isChecked()))
    await orphans.check()
    await page.locator('.graph-group-add-btn').click()
    await page.locator('.graph-group-query').fill('path:Daily/')
    await page.locator('.graph-filter-input').fill('+path:Projects/ -orphans')
    await page.waitForTimeout(250)
    assert.equal(await page.locator('.graph-query-token').count(), 2)
    assert.ok(await orphans.isDisabled() && !(await orphans.isChecked()))
    await page.screenshot({ path: path.join(panelOutDir, 'query.png') })
    await choose('Forces')
    await panel.screenshot({ path: path.join(panelOutDir, 'forces.png') })
    await page.waitForTimeout(150)
    await page.screenshot({ path: path.join(OUT_DIR, 'popover-dark.png') })
    await page.screenshot({ path: path.join(panelOutDir, 'expanded-dark-1280.png') })

    await choose('Filters')
    // Clearing a query restores shared preferences.
    await page.locator('.graph-filter-input').fill('')
    await page.waitForTimeout(200)
    await page.locator('.graph-group-remove').click()

    // Check narrow width (520x640) expanded + collapsed + light theme
    await page.evaluate(() => { document.documentElement.dataset.theme = 'warm-paper' })
    await page.screenshot({ path: path.join(panelOutDir, 'expanded-light-1280.png') })
    await page.setViewportSize({ width: 520, height: 640 })
    await page.waitForTimeout(200)
    await page.screenshot({ path: path.join(panelOutDir, 'expanded-light-520.png') })
    await page.evaluate(() => { document.documentElement.dataset.theme = 'warm-charcoal' })
    await page.waitForTimeout(350)
    await page.screenshot({ path: path.join(panelOutDir, 'expanded-dark-520.png') })
    await page.keyboard.press('Escape')
    await page.waitForSelector('.graph-popover', { state: 'hidden' })
    await page.screenshot({ path: path.join(panelOutDir, 'collapsed-dark-520.png') })
    await page.setViewportSize({ width: 1280, height: 720 })
    await page.waitForTimeout(200)
    await page.locator('button[aria-label="Graph display settings"]').click()
    await page.waitForSelector('.graph-popover')

    // Uncheck Orphans (Archive/Old Draft.md has 0 edges) -> 18 notes
    await page.locator('.graph-toggle-row', { hasText: 'Orphans' }).locator('input').uncheck()
    await page.waitForTimeout(250)
    assert.ok((await page.locator('.graph-status-pill').textContent()).includes('18 notes'))

    // Uncheck Unresolved links (Ideas/Unresolved Topic.md) -> 17 notes
    await page.locator('.graph-toggle-row', { hasText: 'Unresolved links' }).locator('input').uncheck()
    await page.waitForTimeout(250)
    assert.ok((await page.locator('.graph-status-pill').textContent()).includes('17 notes'))

    await choose('Display')
    await panel.screenshot({ path: path.join(panelOutDir, 'display.png') })
    // Toggle Arrows on
    await page.locator('.graph-toggle-row', { hasText: 'Arrows' }).locator('input').check()
    await page.waitForTimeout(150)

    // Verify Text fade threshold slider exists, hides normal labels at +3.0, restores at 0.0
    const fadeSlider = page.locator('input[aria-label="Text fade threshold"]')
    await fadeSlider.waitFor({ state: 'visible' })
    assert.equal(await fadeSlider.getAttribute('min'), '-3')
    assert.equal(await fadeSlider.getAttribute('max'), '3')
    assert.equal(await fadeSlider.inputValue(), '0')

    await fadeSlider.evaluate((el) => {
      el.value = '3'
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await page.waitForTimeout(200)
    await page.screenshot({ path: path.join(OUT_DIR, 'text-fade-high.png') })

    await fadeSlider.evaluate((el) => {
      el.value = '0'
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await page.waitForTimeout(200)

    await choose('Filters')
    // Restore Orphans & Unresolved links
    await page.locator('.graph-toggle-row', { hasText: 'Orphans' }).locator('input').check()
    await page.locator('.graph-toggle-row', { hasText: 'Unresolved links' }).locator('input').check()
    await page.keyboard.press('Escape') // should close popover first, NOT Graph View
    await page.waitForSelector('.graph-popover', { state: 'hidden' })
    assert.equal(await page.locator('.graph-view').isVisible(), true, 'First Escape should close popover only')

    // Capture a zoomed-in clip around the center of the graph canvas to inspect active pill alignment
    const stageBox = await page.locator('.graph-stage').boundingBox()
    if (stageBox) {
      await page.screenshot({
        path: path.join(OUT_DIR, 'active-pill-closeup.png'),
        clip: {
          x: stageBox.x + stageBox.width * 0.36,
          y: stageBox.y + stageBox.height * 0.35,
          width: Math.min(240, stageBox.width * 0.28),
          height: Math.min(200, stageBox.height * 0.3),
        },
      })
    }

    // 5. Verify Global Graph has NO Local button, then test Local Graph in the right sidebar (3 tabs)
    assert.equal(
      await page.locator('.graph-view:not(.is-local)').getByRole('button', { name: 'Local', exact: true }).count(),
      0,
      'Global GraphView must not have a Local scope button',
    )
    const rightTabs = page.locator('.note-outline .outline-seg-btn')
    assert.equal(await rightTabs.count(), 3, 'Expected 3 tabs in right sidebar (Contents, Links, Graph)')

    await page.locator('.note-outline .outline-seg-btn', { hasText: 'Graph' }).click()
    const localPanel = page.locator('.note-outline .graph-view.is-local')
    await localPanel.waitFor({ state: 'visible', timeout: 10000 })
    await page.waitForTimeout(900)
    assert.equal(
      await localPanel.locator('button[aria-label="Graph display settings"]').count(),
      0,
      'Local Graph panel must inherit Global settings without its own settings button',
    )
    const localD2Text = await localPanel.locator('.graph-status-pill').textContent()
    const inspector = page.locator('.note-outline')
    const fitLocal = inspector.getByRole('button', { name: 'Fit local graph to view' })
    const depthMenu = inspector.getByRole('group', { name: 'Local graph depth' })
    assert.equal(await localPanel.locator('.graph-toolbar').count(), 0)
    await fitLocal.click({ timeout: 3000 })
    await inspector.getByRole('button', { name: 'Pane options' }).click()
    await depthMenu.getByRole('button', { name: '1', exact: true }).click({ timeout: 3000 })
    assert.equal(await depthMenu.locator('[aria-pressed=true]').innerText(), '1')
    await page.waitForTimeout(450)
    const localD1Text = await localPanel.locator('.graph-status-pill').textContent()
    assert.notEqual(localD1Text, localD2Text, `Expected depth 1 vs depth 2 count change: ${localD1Text} vs ${localD2Text}`)
    await page.screenshot({ path: path.join(OUT_DIR, 'local-sidebar-dark.png') })

    // Verify Global setting change propagates to Local Graph at Depth 2 (where Unresolved Topic lives)
    await depthMenu.getByRole('button', { name: '2', exact: true }).click()
    assert.equal(await fitLocal.count(), 1, 'Show Fit only once while the menu is open')
    await inspector.screenshot({ path: path.join(OUT_DIR, 'depth-menu.png') })
    await page.keyboard.press('Escape')
    await inspector.screenshot({ path: path.join(OUT_DIR, 'fit-header.png') })
    const resizeInspector = page.getByRole('separator', { name: 'Resize contents panel' })
    const originalHandle = await resizeInspector.boundingBox()
    const moveHandle = async x => {
      const handle = await resizeInspector.boundingBox()
      await page.mouse.move(handle.x + handle.width / 2, handle.y + 40)
      await page.mouse.down()
      await page.mouse.move(x + handle.width / 2, handle.y + 40, { steps: 5 })
      await page.mouse.up()
      await page.waitForTimeout(220)
    }
    await moveHandle(originalHandle.x + 80)
    assert.equal(await fitLocal.count(), 0)
    await inspector.getByRole('button', { name: 'Pane options' }).click()
    await fitLocal.click({ timeout: 3000 })
    assert.equal(await depthMenu.isVisible(), false)
    await moveHandle(originalHandle.x)
    await page.waitForTimeout(350)
    const localD2BeforeFilter = await localPanel.locator('.graph-status-pill').textContent()
    await page.locator('.graph-view:not(.is-local) button[aria-label="Graph display settings"]').click()
    await page.waitForSelector('.graph-popover')
    await page.locator('.graph-toggle-row', { hasText: 'Unresolved links' }).locator('input').uncheck()
    await page.waitForTimeout(250)
    const localAfterGlobalFilter = await localPanel.locator('.graph-status-pill').textContent()
    assert.notEqual(localAfterGlobalFilter, localD2BeforeFilter, `Expected Global filter to update Local Graph: ${localD2BeforeFilter} -> ${localAfterGlobalFilter}`)
    await page.locator('.graph-toggle-row', { hasText: 'Unresolved links' }).locator('input').check()
    await page.keyboard.press('Escape')
    await page.waitForSelector('.graph-popover', { state: 'hidden' })

    // Split the active Graph tab by dragging it to the bottom edge.
    const dock = page.locator('.note-outline')
    const panes = dock.locator('.inspector-slot')
    const fullPane = await panes.first().boundingBox()
    await dock.locator('[data-dock-tab="graph"]').dragTo(panes.first(), {
      targetPosition: { x: 60, y: fullPane.height - 24 },
    })
    await page.waitForTimeout(500)
    assert.equal(await page.locator('.note-outline .inspector-slot').count(), 2, 'Expected 2 stacked right-sidebar slots')
    assert.equal(await page.locator('.note-outline .inspector-slot').nth(0).locator('.outline-seg-btn').count(), 2, 'Top slot should hold Contents + Links')
    assert.equal(await page.locator('.note-outline .inspector-slot').nth(1).locator('.graph-view.is-local').count(), 1, 'Bottom slot should mount Local Graph')
    await page.screenshot({ path: path.join(OUT_DIR, 'dock-split-dark.png') })

    // Preview one destination at a time, without obscuring the other pane.
    const preview = dock.locator('.inspector-drop-overlay')
    const tabBox = await panes.first().locator('.dock-tab').last().boundingBox()
    const paneBox = await panes.first().boundingBox()
    await page.mouse.move(tabBox.x + tabBox.width / 2, tabBox.y + tabBox.height / 2)
    await page.mouse.down()
    await page.mouse.move(paneBox.x + 60, paneBox.y + paneBox.height * 0.85, { steps: 10 })
    await preview.waitFor()
    assert.equal(await preview.getAttribute('data-position'), 'bottom')
    await page.waitForTimeout(230)
    assert.equal((await page.locator('.inspector-drag-tab').boundingBox()).height, 30)
    await dock.screenshot({ path: path.join(OUT_DIR, 'dock-drag-split.png') })
    await page.mouse.move(paneBox.x + 60, paneBox.y + paneBox.height * 0.5, { steps: 4 })
    await preview.waitFor({ state: 'detached' })
    const graphBox = await panes.last().boundingBox()
    await page.mouse.move(graphBox.x + 60, graphBox.y + graphBox.height * 0.5, { steps: 8 })
    await preview.waitFor()
    assert.equal(await preview.getAttribute('data-position'), 'center')
    await dock.screenshot({ path: path.join(OUT_DIR, 'dock-drag-merge.png') })
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await preview.waitFor({ state: 'detached' })
    assert.equal(await panes.count(), 2)
    await page.locator('.inspector-drag-tab').waitFor({ state: 'detached' })

    // A solo Graph still has room for Fit in the header.
    const rightHandle = page.getByRole('separator', { name: 'Resize contents panel' })
    const rhBox = await rightHandle.boundingBox()
    if (rhBox) {
      await page.mouse.move(rhBox.x + rhBox.width / 2, rhBox.y + 40)
      await page.mouse.down()
      await page.mouse.move(rhBox.x + rhBox.width / 2 + 80, rhBox.y + 40, { steps: 4 })
      await page.mouse.up()
      await page.waitForTimeout(250)
      const narrowCheck = await page.evaluate(() => {
        const fit = document.querySelector('.outline-header-btn[aria-label="Fit local graph to view"]')
        const bar = fit?.closest('.outline-header')
        const barRect = bar ? bar.getBoundingClientRect() : null
        const fitRect = fit ? fit.getBoundingClientRect() : null
        const topStrip = document.querySelector('.note-outline .inspector-slot .dock-tab-strip')
        const topTabsFit = topStrip ? topStrip.scrollWidth <= topStrip.clientWidth + 1 : false
        return {
          sidebarWidth: Math.round(document.querySelector('.note-outline').getBoundingClientRect().width),
          fitFits: Boolean(barRect && fitRect && fitRect.right <= barRect.right + 1),
          topTabsFit,
          topStripScroll: topStrip ? topStrip.scrollWidth : 0,
          topStripClient: topStrip ? topStrip.clientWidth : 0,
        }
      })
      assert.equal(narrowCheck.fitFits, true, `Fit button clipped in narrow sidebar: ${JSON.stringify(narrowCheck)}`)
      assert.equal(narrowCheck.topTabsFit, true, `Top slot tabs clipped in narrow sidebar: ${JSON.stringify(narrowCheck)}`)
      await page.screenshot({ path: path.join(OUT_DIR, 'narrow-sidebar-dark.png') })
      // Verify overflowed actions are reachable inside Pane options when narrow
      await page.locator('.note-outline .inspector-slot').nth(0).locator('button[aria-label="Pane options"]').click()
      await page.waitForSelector('.inspector-slot-menu')
      const overflowVisible = await page.locator('.inspector-slot-menu button', { hasText: 'Filter headings' }).isVisible()
      assert.equal(overflowVisible, true, 'Expected Filter headings action inside Pane options when narrow')
      await page.keyboard.press('Escape')
      await page.waitForSelector('.inspector-slot-menu', { state: 'hidden' })
      await panes.last().getByRole('button', { name: 'Pane options' }).click()
      assert.equal(await depthMenu.isVisible(), true)
      await page.keyboard.press('Escape')
      const rhAfter = await rightHandle.boundingBox()
      await page.mouse.move(rhAfter.x + rhAfter.width / 2, rhAfter.y + 40)
      await page.mouse.down()
      await page.mouse.move(rhAfter.x + rhAfter.width / 2 - 80, rhAfter.y + 40, { steps: 4 })
      await page.mouse.up()
      await page.waitForTimeout(250)
    }

    // Resize horizontal sash between the two slots
    const topBefore = await page.locator('.note-outline .inspector-slot').nth(0).boundingBox()
    const sashBox = await page.locator('.note-outline .inspector-sash').boundingBox()
    if (sashBox) {
      await page.mouse.move(sashBox.x + sashBox.width / 2, sashBox.y + sashBox.height / 2)
      await page.mouse.down()
      await page.mouse.move(sashBox.x + sashBox.width / 2, sashBox.y + sashBox.height / 2 - 70, { steps: 4 })
      await page.mouse.up()
      await page.waitForTimeout(250)
    }
    const topAfter = await page.locator('.note-outline .inspector-slot').nth(0).boundingBox()
    assert.ok(topAfter.height < topBefore.height - 20, `Expected sash drag to shrink top slot: ${topBefore.height} -> ${topAfter.height}`)

    // Collapse Graph slot -> must unmount WebGL canvas completely
    await page.locator('.note-outline .inspector-slot').nth(1).locator('button[aria-label="Pane options"]').click()
    await page.getByRole('button', { name: 'Collapse pane' }).click()
    await page.waitForTimeout(200)
    assert.equal(await page.locator('.note-outline .graph-view.is-local').count(), 0, 'Collapsed Graph slot must unmount Local Graph')
    await page.locator('.note-outline .inspector-slot').nth(1).locator('button[aria-label="Pane options"]').click()
    await page.getByRole('button', { name: 'Expand pane' }).click()
    await page.waitForTimeout(450)
    assert.equal(await page.locator('.note-outline .graph-view.is-local').count(), 1, 'Expanding Graph slot must remount Local Graph')

    // Merge back to 1 slot
    await panes.last().locator('.dock-title').dragTo(panes.first())
    await page.waitForTimeout(300)
    assert.equal(await page.locator('.note-outline .inspector-slot').count(), 1, 'Merge should restore 1 slot')
    assert.equal(await page.locator('.note-outline .outline-seg-btn').count(), 3, 'Merged slot should contain all 3 tabs')

    // 6. Switch theme to Warm Paper (light)
    await page.evaluate(() => {
      document.documentElement.dataset.theme = 'warm-paper'
    })
    await page.waitForTimeout(450)
    await page.screenshot({ path: path.join(OUT_DIR, 'global-light.png') })

    // Verify popover stays inside the graph view and remains scrollable in a short window
    await page.setViewportSize({ width: 900, height: 480 })
    await page.waitForTimeout(200)
    await page.locator('button[aria-label="Graph display settings"]').click()
    await page.waitForSelector('.graph-popover')
    await page.setViewportSize({ width: 480, height: 360 })
    await choose('Filters')
    await page.screenshot({ path: path.join(panelOutDir, 'small.png') })
    await choose('Forces')
    const shortCheck = await page.evaluate(() => {
      const pop = document.querySelector('.graph-popover')
      const view = document.querySelector('.graph-view:not(.is-local) .graph-stage')
      const popRect = pop.getBoundingClientRect()
      const viewRect = view.getBoundingClientRect()
      pop.scrollTop = pop.scrollHeight
      const resetBtn = Array.from(pop.querySelectorAll('button')).find((b) => b.textContent.includes('Reset forces'))
      const resetRect = resetBtn ? resetBtn.getBoundingClientRect() : null
      return {
        fitsVerticallyInsideView: popRect.bottom <= viewRect.bottom - 5 && popRect.left >= viewRect.left && pop.scrollWidth <= pop.clientWidth,
        scrollableWhenOverflowing: pop.scrollHeight > pop.clientHeight,
        resetVisibleAfterScroll: Boolean(resetRect && resetRect.bottom <= popRect.bottom + 1 && resetRect.top >= popRect.top - 1),
      }
    })
    assert.equal(shortCheck.fitsVerticallyInsideView, true, `Popover clipped past graph-view: ${JSON.stringify(shortCheck)}`)
    assert.equal(shortCheck.resetVisibleAfterScroll, true, `Reset forces button not reachable: ${JSON.stringify(shortCheck)}`)
    await page.screenshot({ path: path.join(panelOutDir, 'small-end.png') })
    await page.screenshot({ path: path.join(OUT_DIR, 'popover-short.png') })
    await page.keyboard.press('Escape')
    await page.waitForSelector('.graph-popover', { state: 'hidden' })
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.waitForTimeout(200)

    // 7. Close Graph View with Escape and confirm PYNL cache POST happened (Local stays in right sidebar)
    await page.keyboard.press('Escape')
    await page.waitForSelector('.graph-view:not(.is-local)', { state: 'hidden' })
    assert.equal(await localPanel.isVisible(), true, 'Local graph in right sidebar should remain visible after closing Global')
    await page.waitForTimeout(400)
    const finalStats = fixtureServer.stats()
    assert.equal(finalStats.graphFetches, 1, `Expected shared snapshot cache to fetch PYNG once, got ${finalStats.graphFetches}`)
    assert.ok(finalStats.layoutPosts >= 1, `Expected at least 1 PYNL POST, got ${finalStats.layoutPosts}`)

    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('\n')}`)
    assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join('\n')}`)

    console.log('graph_view_check.cjs: PASS', {
      statusText,
      localD1Text,
      localD2Text,
      localAfterGlobalFilter,
      serverStats: finalStats,
      screenshots: ['global-dark.png', 'global-light.png', 'local-sidebar-dark.png', 'dock-split-dark.png', 'narrow-sidebar-dark.png', 'popover-dark.png', 'popover-short.png', 'settings-fps.png'],
    })
  } finally {
    if (browser) await browser.close()
    vite.close()
    await fixtureServer.close()
  }
})().catch((err) => {
  console.error(err)
  process.exit(1)
})
