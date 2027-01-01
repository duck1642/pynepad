const assert = require('node:assert/strict')
const { withLivePreviewPage } = require('./helpers/livePreviewFixture.cjs')

const TEST_DOC = [
  '---',
  'title: Test heading',
  'author: Alice',
  'tags:',
  '  - alpha',
  '  - beta',
  '---',
  '',
  'Intro paragraph before code.',
  '',
  '```python',
  'apple = 5',
  'banana = 10',
  '```',
  '',
  'Final paragraph below widgets.',
  ...Array.from({ length: 12 }, (_, i) => `Filler line ${i + 1} for scrolling tests.`),
].join('\n')

async function getViewState(panel) {
  return panel.evaluate((root) => {
    const content = root.querySelector('.cm-content')
    let tile = content?.cmTile ?? null
    while (tile?.parent) tile = tile.parent
    const view = tile?.view
    if (!view) throw new Error('CodeMirror view unavailable')
    const main = view.state.selection.main
    const nativeSel = window.getSelection()
    const nativeText = nativeSel ? nativeSel.toString() : ''
    const nativeInWidget = Boolean(
      nativeSel
      && nativeSel.rangeCount > 0
      && nativeText.length > 0
      && (
        root.querySelector('.cm-lp-fm-frame')?.contains(nativeSel.anchorNode)
        || root.querySelector('.cm-lp-codeblock-frame')?.contains(nativeSel.anchorNode)
      ),
    )
    return {
      doc: view.state.doc.toString(),
      anchor: main.anchor,
      head: main.head,
      from: main.from,
      to: main.to,
      selectedText: view.state.doc.sliceString(main.from, main.to),
      nativeText,
      nativeInWidget,
      hasFmFrame: Boolean(root.querySelector('.cm-lp-fm-frame')),
      hasCodeFrame: Boolean(root.querySelector('.cm-lp-codeblock-frame')),
      scrollTop: view.scrollDOM.scrollTop,
      scrollHeight: view.scrollDOM.scrollHeight,
      clientHeight: view.scrollDOM.clientHeight,
    }
  })
}

async function setDocAndMode(page, panel, mode, doc = TEST_DOC) {
  await panel.getByRole('button', { name: 'Live', exact: true }).click()
  await panel.evaluate((root, text) => {
    const content = root.querySelector('.cm-content')
    let tile = content?.cmTile ?? null
    while (tile?.parent) tile = tile.parent
    const view = tile?.view
    if (!view) throw new Error('CodeMirror view unavailable')
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: text },
      selection: { anchor: text.length },
      scrollIntoView: false,
    })
    view.scrollDOM.scrollTop = 0
  }, doc)
  await page.waitForTimeout(80)
  if (mode === 'Read') {
    await panel.getByRole('button', { name: 'Read', exact: true }).click()
  }
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  await page.waitForTimeout(60)
}

async function findTextPoint(panel, containerSelector, targetText, charIndex = 0) {
  return panel.evaluate((root, args) => {
    const container = root.querySelector(args.containerSelector)
    if (!container) return null
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT)
    let node
    while ((node = walker.nextNode())) {
      const idx = node.textContent.indexOf(args.targetText)
      if (idx === -1) continue
      const pos = idx + args.charIndex
      const range = document.createRange()
      range.setStart(node, pos)
      range.setEnd(node, Math.min(node.textContent.length, pos + 1))
      const rect = range.getBoundingClientRect()
      if (rect.width === 0 && rect.height === 0) continue
      return {
        x: rect.left + Math.min(2, rect.width / 2),
        y: rect.top + rect.height / 2,
      }
    }
    return null
  }, { containerSelector, targetText, charIndex })
}

async function dragBetween(page, start, end, steps = 14) {
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move(end.x, end.y, { steps })
  await page.mouse.up()
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
}

async function dragToLiveText(page, panel, start, containerSelector, targetText, charIndex = 0, steps = 14) {
  const initialEnd = await findTextPoint(panel, containerSelector, targetText, charIndex)
  assert.ok(initialEnd, `could not find '${targetText}' before drag`)
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  const midX = (start.x + initialEnd.x) / 2
  const midY = (start.y + initialEnd.y) / 2
  await page.mouse.move(midX, midY, { steps: Math.max(4, Math.floor(steps / 2)) })
  // Re-sample target coordinate in case Live syntax reveal shifted vertical layout during handoff.
  const liveEnd = (await findTextPoint(panel, containerSelector, targetText, charIndex)) || initialEnd
  await page.mouse.move(liveEnd.x, liveEnd.y, { steps: Math.max(4, Math.floor(steps / 2)) })
  await page.mouse.up()
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
}

async function runModeTests(page, panel, mode) {
  const prefix = `[${mode}]`

  // 1. Forward drag from frontmatter ("Test heading") into final paragraph below
  await setDocAndMode(page, panel, mode)
  const fmStart = await findTextPoint(panel, '.cm-lp-fm-scroll', 'Test heading', 0)
  assert.ok(fmStart, `${prefix} could not find 'Test heading' in frontmatter`)
  await dragToLiveText(page, panel, fmStart, '.cm-content', 'Final paragraph below widgets.', 20)
  const fmDrag = await getViewState(panel)
  const expectedFmAnchor = TEST_DOC.indexOf('Test heading')
  assert.ok(
    fmDrag.anchor >= expectedFmAnchor - 2 && fmDrag.anchor <= expectedFmAnchor + 2,
    `${prefix} FM drag anchor ${fmDrag.anchor} should be near ${expectedFmAnchor} (selected: ${JSON.stringify(fmDrag.selectedText)})`,
  )
  assert.ok(fmDrag.head > fmDrag.anchor, `${prefix} FM drag should be forward (anchor=${fmDrag.anchor}, head=${fmDrag.head})`)
  assert.ok(
    fmDrag.selectedText.includes('Test heading') && fmDrag.selectedText.includes('Final paragraph'),
    `${prefix} FM drag should span from frontmatter to final paragraph, got: ${JSON.stringify(fmDrag.selectedText)}`,
  )
  assert.equal(fmDrag.nativeInWidget, false, `${prefix} FM drag should leave no competing native selection inside widget, got: ${JSON.stringify(fmDrag.nativeText)}`)
  assert.equal(fmDrag.doc, TEST_DOC, `${prefix} FM drag must not modify document`)
  if (mode === 'Read') {
    assert.equal(fmDrag.hasFmFrame, true, `${prefix} Read mode must keep frontmatter passive frame (no editing opened)`)
  }

  // 2. Forward drag from codeblock ("apple") into final paragraph below
  await setDocAndMode(page, panel, mode)
  const codeStart = await findTextPoint(panel, '.cm-lp-codeblock', 'apple', 0)
  assert.ok(codeStart, `${prefix} could not find 'apple' in codeblock`)
  await dragToLiveText(page, panel, codeStart, '.cm-content', 'Final paragraph below widgets.', 20)
  const codeDrag = await getViewState(panel)
  const expectedCodeAnchor = TEST_DOC.indexOf('apple = 5')
  assert.ok(
    codeDrag.anchor >= expectedCodeAnchor - 2 && codeDrag.anchor <= expectedCodeAnchor + 2,
    `${prefix} code drag anchor ${codeDrag.anchor} should be near ${expectedCodeAnchor} (selected: ${JSON.stringify(codeDrag.selectedText)})`,
  )
  assert.ok(codeDrag.head > codeDrag.anchor, `${prefix} code drag should be forward (anchor=${codeDrag.anchor}, head=${codeDrag.head})`)
  assert.ok(
    codeDrag.selectedText.includes('apple = 5') && codeDrag.selectedText.includes('Final paragraph'),
    `${prefix} code drag should span from codeblock to final paragraph, got: ${JSON.stringify(codeDrag.selectedText)}`,
  )
  assert.equal(codeDrag.nativeInWidget, false, `${prefix} code drag should leave no competing native selection inside widget, got: ${JSON.stringify(codeDrag.nativeText)}`)
  assert.equal(codeDrag.doc, TEST_DOC, `${prefix} code drag must not modify document`)
  if (mode === 'Read') {
    assert.equal(codeDrag.hasCodeFrame, true, `${prefix} Read mode must keep codeblock passive frame (no editing opened)`)
  }

  // 3. Backward drag from paragraph below into codeblock
  await setDocAndMode(page, panel, mode)
  const paraStart = await findTextPoint(panel, '.cm-content', 'Final paragraph below widgets.', 15)
  const codeEnd = await findTextPoint(panel, '.cm-lp-codeblock', 'apple', 2)
  assert.ok(paraStart && codeEnd, `${prefix} could not locate points for backward drag into codeblock`)
  await dragBetween(page, paraStart, codeEnd)
  const backCode = await getViewState(panel)
  assert.ok(backCode.anchor > backCode.head, `${prefix} backward drag into codeblock should have anchor > head (${backCode.anchor} > ${backCode.head})`)
  assert.ok(
    backCode.selectedText.includes('Final paragraph') || backCode.selectedText.length > 0,
    `${prefix} backward drag into codeblock should select text, got: ${JSON.stringify(backCode.selectedText)}`,
  )
  assert.equal(backCode.doc, TEST_DOC, `${prefix} backward drag into codeblock must not modify document`)

  // 4. Backward drag from paragraph below into frontmatter
  await setDocAndMode(page, panel, mode)
  const paraStartFm = await findTextPoint(panel, '.cm-content', 'Final paragraph below widgets.', 15)
  const fmEnd = await findTextPoint(panel, '.cm-lp-fm-scroll', 'Test heading', 4)
  assert.ok(paraStartFm && fmEnd, `${prefix} could not locate points for backward drag into frontmatter`)
  await dragBetween(page, paraStartFm, fmEnd)
  const backFm = await getViewState(panel)
  assert.ok(backFm.anchor > backFm.head, `${prefix} backward drag into frontmatter should have anchor > head (${backFm.anchor} > ${backFm.head})`)
  assert.ok(backFm.to > backFm.from, `${prefix} backward drag into frontmatter should produce non-empty selection`)
  assert.equal(backFm.doc, TEST_DOC, `${prefix} backward drag into frontmatter must not modify document`)

  // 5. Purely local in-widget drag / selection stays local inside the widget (frontmatter)
  await setDocAndMode(page, panel, mode)
  const fmLocalA = await findTextPoint(panel, '.cm-lp-fm-scroll', 'Test heading', 0)
  const fmLocalB = await findTextPoint(panel, '.cm-lp-fm-scroll', 'Test heading', 11)
  assert.ok(fmLocalA && fmLocalB, `${prefix} could not locate local frontmatter drag points`)
  await dragBetween(page, fmLocalA, fmLocalB, 8)
  const fmLocal = await getViewState(panel)
  assert.ok(fmLocal.nativeText.length > 0, `${prefix} local FM drag should keep native selection, got empty`)
  assert.equal(fmLocal.nativeInWidget, true, `${prefix} local FM drag native selection should stay inside widget`)
  assert.equal(fmLocal.hasFmFrame, true, `${prefix} local FM drag must not reveal syntax / destroy frame`)
  assert.equal(fmLocal.from, fmLocal.to, `${prefix} local FM drag must not create outer CM range selection`)

  // 6. Purely local in-widget drag / selection stays local inside the widget (codeblock)
  await setDocAndMode(page, panel, mode)
  const codeLocalA = await findTextPoint(panel, '.cm-lp-codeblock', 'apple', 0)
  const codeLocalB = await findTextPoint(panel, '.cm-lp-codeblock', 'banana', 5)
  assert.ok(codeLocalA && codeLocalB, `${prefix} could not locate local codeblock drag points`)
  await dragBetween(page, codeLocalA, codeLocalB, 8)
  const codeLocal = await getViewState(panel)
  assert.ok(codeLocal.nativeText.length > 0, `${prefix} local code drag should keep native selection, got empty`)
  assert.equal(codeLocal.nativeInWidget, true, `${prefix} local code drag native selection should stay inside widget`)
  assert.equal(codeLocal.hasCodeFrame, true, `${prefix} local code drag must not reveal syntax / destroy frame`)
  assert.equal(codeLocal.from, codeLocal.to, `${prefix} local code drag must not create outer CM range selection`)

  // 7. Wrap, Copy, and Fold buttons still work
  await setDocAndMode(page, panel, mode)
  // Frontmatter wrap toggle
  const fmWrapBtn = panel.locator('.cm-lp-fm-wrap')
  const fmWrapBefore = await fmWrapBtn.getAttribute('aria-pressed')
  await fmWrapBtn.click()
  const fmWrapAfter = await fmWrapBtn.getAttribute('aria-pressed')
  assert.notEqual(fmWrapAfter, fmWrapBefore, `${prefix} frontmatter wrap toggle should flip aria-pressed`)
  // Codeblock wrap toggle
  const codeWrapBtn = panel.locator('.cm-lp-codeblock-frame .cm-lp-code-wrap')
  const codeWrapBefore = await codeWrapBtn.getAttribute('aria-pressed')
  await codeWrapBtn.click()
  const codeWrapAfter = await codeWrapBtn.getAttribute('aria-pressed')
  assert.notEqual(codeWrapAfter, codeWrapBefore, `${prefix} codeblock wrap toggle should flip aria-pressed`)
  // Copy buttons respond without error (stub clipboard)
  await page.evaluate(() => {
    window.__copied = []
    if (navigator.clipboard) {
      navigator.clipboard.writeText = async (t) => { window.__copied.push(t) }
    }
  })
  await panel.locator('.cm-lp-fm-copy').click()
  await panel.locator('.cm-lp-codeblock-frame .cm-lp-code-copy').click()
  await page.waitForTimeout(80)
  const copied = await page.evaluate(() => window.__copied)
  assert.equal(copied.length, 2, `${prefix} both Copy buttons should invoke clipboard.writeText`)
  assert.ok(copied[0].includes('Test heading'), `${prefix} frontmatter Copy should copy YAML`)
  assert.ok(copied[1].includes('apple = 5'), `${prefix} codeblock Copy should copy code`)
  // Frontmatter fold toggle
  const foldBtn = panel.locator('.cm-lp-fm-fold-btn')
  assert.equal(await foldBtn.getAttribute('aria-expanded'), 'true', `${prefix} frontmatter should start expanded`)
  await foldBtn.click()
  await page.waitForTimeout(60)
  assert.equal(await foldBtn.getAttribute('aria-expanded'), 'false', `${prefix} frontmatter fold button should collapse`)
  await foldBtn.click()
  await page.waitForTimeout(60)
  assert.equal(await foldBtn.getAttribute('aria-expanded'), 'true', `${prefix} frontmatter fold button should expand again`)
}

;(async () => {
  await withLivePreviewPage(async ({ page, panel }) => {
    await page.setViewportSize({ width: 1280, height: 820 })
    await runModeTests(page, panel, 'Live')
    await runModeTests(page, panel, 'Read')
  })
  console.log('Widget drag selection checks passed (Live + Read)')
})().catch((error) => {
  console.error(error)
  process.exit(1)
})
