const assert = require('node:assert/strict')
const { withNoteCheckPage } = require('./helpers/noteCheckFixture.cjs')

withNoteCheckPage(async ({ page, notePanel, editorFor }) => {
  page.setDefaultTimeout(6000)
  const key = k => page.keyboard.press(k)
  const mode = name => notePanel('note.md').locator('.note-mode-group').getByRole('button', { name }).click()
  const button = name => page.getByRole('button', { name, exact: true })
  const snap = async name => {
    if (!process.env.PYNEPAD_UI_SHOTS) return
    await page.waitForTimeout(320)
    await page.screenshot({ path: process.env.PYNEPAD_UI_SHOTS + '/' + name + '.png' })
  }
  await page.evaluate(() => {
    window.pywebview.api.set_highlight_colors = async colors => colors
    window.external('# Field notes\n\n## Winter morning\n\n==blue:Ocean== and ==Plain==\n\n> Return before sunset.\n\n- [x] Prepare the map\n- [ ] Pack the camera\n\nBring a notebook')
  })
  await mode('Live')
  const marks = page.locator('.cm-lp-highlight')
  await marks.first().waitFor()
  const checkSizes = async (width, files, contents) => {
    await page.setViewportSize({ width, height: 720 })
    await page.waitForFunction(([left, right]) => Boolean(document.querySelector('.file-tree')) === left &&
      Boolean(document.querySelector('.note-outline')) === right, [files, contents])
    await page.waitForFunction(() => {
      const search = document.querySelector('.top-bar-center').getBoundingClientRect()
      const menu = (document.querySelector('.compact-menu') ?? [...document.querySelectorAll('summary.menu-item, button.menu-item')].at(-1)).getBoundingClientRect()
      return search.top >= menu.bottom || search.left >= menu.right
    })
  }
  await checkSizes(940, true, true)
  await page.locator('.compact-menu > summary').click()
  await page.locator('.view-menu > summary').click()
  await page.getByRole('button', { name: /^Zoom in/ }).waitFor()
  await snap('compact')
  await key('Escape')
  await key('Escape')
  await checkSizes(650, true, false)
  await checkSizes(480, false, false)
  await button('Toggle left sidebar').click()
  await page.locator('.file-tree').waitFor()
  await checkSizes(1280, true, true)
  await page.locator('.compact-menu').waitFor({ state: 'detached' })
  assert.equal((await page.locator('.file-tree').boundingBox()).x, 41)
  assert.equal(await page.locator('.cm-lp-blockquote').evaluate(el =>
    getComputedStyle(el.querySelector('span:last-child') ?? el).fontStyle), 'normal')
  const gaps = await page.evaluate(() => {
    const rect = selector => document.querySelector(selector).getBoundingClientRect()
    const editor = rect('.document-host')
    const left = rect('.file-tree .panel-resize-handle')
    const right = rect('.note-outline .panel-resize-handle')
    return [
      left.left + left.right - rect('.file-tree').right - editor.left,
      right.left + right.right - rect('.note-outline').left - editor.right,
    ]
  })
  assert.deepEqual(gaps, [0, 0])
  await snap('live')
  await editorFor('note.md').focus()
  await key('Control+End')
  await key('Control+Shift+ArrowLeft')
  await button('Highlight color').click()
  const centers = await page.locator('.selection-format-toolbar').evaluate(el => {
    const center = b => b.getBoundingClientRect().left + b.offsetWidth / 2
    return [Array.from(el.querySelectorAll(':scope > button'), center),
      Array.from(el.querySelectorAll('.selection-highlight-colors button'), center)]
  })
  assert.deepEqual(centers[0], centers[1])
  await snap('palette')
  await key('Escape')
  await key('Escape')
  await key('Control+,')
  const chooseTheme = async label => {
    await page.locator('summary[aria-label="Theme"]').click()
    await page.locator('.setting-select-menu[aria-label="Theme"]').getByRole('button', { name: label, exact: true }).click()
  }
  assert.equal(await page.locator('html').evaluate(el => getComputedStyle(el).fontSize), '13px')
  await snap('theme')
  assert.equal(await page.getByLabel('Interface font', {exact:true}).count(), 0)
  await page.getByRole('tab', { name: 'Application' }).click()
  await snap('interface')
  await page.locator('[aria-label="Interface font"] summary, summary[aria-label="Interface font"]').first().click()
  const menu = page.locator('.setting-select-menu[aria-label="Interface font"]')
  await menu.waitFor()
  const bounds = await page.locator('.settings-tab-scroll').boundingBox()
  const box = await menu.boundingBox()
  assert.ok(box.y >= bounds.y && box.y + box.height <= bounds.y + bounds.height)
  await key('Escape')
  await page.getByRole('tab', { name: 'Workspace' }).click()
  await chooseTheme('Forest')
  await page.waitForFunction(() => document.documentElement.style.getPropertyValue('--accent') === '#89be87')
  await chooseTheme('Warm Charcoal')
  await page.waitForFunction(() => !document.documentElement.style.getPropertyValue('--accent'))
  const preview = page.locator('.markdown-preview summary')
  await preview.click()
  await page.locator('.markdown-sample').waitFor({state:'hidden'})
  await preview.click()
  await page.getByLabel('Strike through completed tasks').uncheck()
  await page.locator('.markdown-sample').scrollIntoViewIfNeeded()
  const previewFonts = await page.locator('.markdown-sample code').evaluate(el => {
    const root = getComputedStyle(document.documentElement)
    const norm = s => s.trim().replace(/'/g, '"')
    return { code: norm(getComputedStyle(el).fontFamily), mono: norm(root.getPropertyValue('--font-mono')), ui: norm(root.getPropertyValue('--font-ui')) }
  })
  assert.equal(previewFonts.code, previewFonts.mono)
  assert.notEqual(previewFonts.code, previewFonts.ui)
  await snap('preview')
  await page.getByRole('tab', { name: 'Application' }).click()
  await page.evaluate(() => { window.pywebview.api.set_interface_font = async font => { window.savedFont = font } })
  await button('Increase interface font size').click()
  await page.waitForFunction(() => window.savedFont?.size === 14 && getComputedStyle(document.documentElement).fontSize === '14px')
  await page.locator('summary[aria-label="Default highlight color"]').click()
  await page.locator('.setting-select-menu[aria-label="Default highlight color"]').getByRole('button', { name: 'green', exact: true }).click()
  await button('Archive blue highlight color').click()
  await page.locator('.archived-colors summary').click()
  await button('Restore').waitFor()
  await snap('archive')
  await key('Escape')
  const colors = els => els.map(el => getComputedStyle(el).getPropertyValue('--hl-color').trim())
  assert.deepEqual(await marks.evaluateAll(colors), ['#89bce5', '#a3cd8a'])
  const style = el => {
    const s = getComputedStyle(el)
    return [s.fontFamily, s.fontSize, s.boxShadow]
  }
  const heading = await page.locator('.cm-lp-h1').evaluate(style)
  assert.equal(heading[1], '28px')
  assert.equal(heading[2], 'none')
  assert.equal(await page.locator('.cm-lp-task-done').first().evaluate(el => getComputedStyle(el).textDecorationLine), 'none')
  await mode('Read')
  assert.deepEqual(await page.locator('.note-content.read-mode .cm-lp-h1').evaluate(style), heading)
  assert.deepEqual(await page.locator('.note-content.read-mode .cm-lp-highlight').evaluateAll(colors), ['#89bce5', '#a3cd8a'])
  for (const theme of ['Warm Paper', 'Sage Light']) {
    await key('Control+,')
    await page.getByRole('tab', { name: 'Workspace' }).click()
    await chooseTheme(theme)
    await key('Escape')
    await page.waitForTimeout(350)
    const checked = page.locator('.note-content.read-mode .cm-lp-task-done')
    assert.deepEqual(await checked.evaluate(el => {
      const s = getComputedStyle(el)
      return [s.textDecorationLine, s.color !== getComputedStyle(el.parentElement).color]
    }), ['none', true])
    await snap(theme)
  }
  await key('Control+,')
  await page.getByRole('tab', { name: 'Workspace' }).click()
  await chooseTheme('Warm Charcoal')
  await key('Escape')
  await mode('Source')
  const editor = editorFor('note.md')
  assert.match(await editor.innerText(), /==blue:Ocean== and ==Plain==/)
  await editor.focus()
  await key('Control+End')
  await key('Control+Shift+ArrowLeft')
  await button('Highlight color').click()
  assert.equal(await button('blue highlight').count(), 0)
  await snap('toolbar')
  await button('Default highlight').click()
  assert.match(await editor.innerText(), /==notebook==/)
  await key('Escape')
  await key('Control+,')
  await page.getByRole('tab', { name: 'Application' }).click()
  await page.locator('.archived-colors summary').click()
  await button('Restore').click()
  await button('Archive blue highlight color').waitFor()
  console.log('Responsive layout, Markdown styles, theme and palette checks passed')
}, { selectionToolbar: true, customThemes: { Forest: { base: 'sage-dark', colors: { accent: '#89be87' } } } })
