import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { buildSelectionClipShape, styleSelectionRects } from '../src/editor/mergedSelection.ts'

const require = createRequire(import.meta.url)
const { withLivePreviewPage } = require('./helpers/livePreviewFixture.cjs')

const corners = rect => [rect.topLeft, rect.topRight, rect.bottomRight, rect.bottomLeft]

const straight = styleSelectionRects([
  { left: 10, top: 0, right: 110, bottom: 20 },
  { left: 10, top: 20, right: 110, bottom: 40 },
  { left: 10, top: 40, right: 110, bottom: 60 },
])
assert.deepEqual(corners(straight[0]), ['external', 'external', 'flat', 'flat'])
assert.deepEqual(corners(straight[1]), ['flat', 'flat', 'flat', 'flat'])
assert.deepEqual(corners(straight[2]), ['flat', 'flat', 'external', 'external'])

const inwardStep = styleSelectionRects([
  { left: 10, top: 0, right: 110, bottom: 20 },
  { left: 30, top: 20, right: 130, bottom: 40 },
])
assert.equal(inwardStep[0].bottomRight, 'internal', 'a lower row that extends farther right creates an inward corner above')
assert.equal(inwardStep[1].topLeft, 'internal', 'a lower row inset on the left creates an inward corner')
assert.match(buildSelectionClipShape(inwardStep)?.path ?? '', /Q/, 'continuous rows use a rounded compound clip path')

const oppositeStep = styleSelectionRects([
  { left: 30, top: 0, right: 130, bottom: 20 },
  { left: 10, top: 20, right: 110, bottom: 40 },
])
assert.equal(oppositeStep[0].bottomLeft, 'internal')
assert.equal(oppositeStep[1].topRight, 'internal')

const disjointVisualRow = styleSelectionRects([
  { left: 10, top: 0, right: 50, bottom: 20 },
  { left: 70, top: 0, right: 110, bottom: 20 },
  { left: 10, top: 20, right: 90, bottom: 40 },
])
assert.deepEqual(disjointVisualRow.map(rect => corners(rect)), [
  ['flat', 'flat', 'flat', 'flat'],
  ['flat', 'flat', 'flat', 'flat'],
  ['flat', 'flat', 'flat', 'flat'],
], 'disjoint pieces stay square instead of visually bridging a gap')
assert.doesNotMatch(buildSelectionClipShape(disjointVisualRow)?.path ?? '', /Q/, 'complex disjoint rows keep square path corners')

const separatedRows = styleSelectionRects([
  { left: 10, top: 0, right: 100, bottom: 20 },
  { left: 10, top: 24, right: 100, bottom: 44 },
])
assert.deepEqual(corners(separatedRows[0]), ['external', 'external', 'external', 'external'])
assert.deepEqual(corners(separatedRows[1]), ['external', 'external', 'external', 'external'])

await withLivePreviewPage(async ({ page, panel, pageErrors }) => {
  await page.setViewportSize({ width: 760, height: 820 })
  const initial = await panel.evaluate(async root => {
    const content = root.querySelector('.cm-content')
    let tile = content?.cmTile ?? null
    while (tile?.parent) tile = tile.parent
    const view = tile?.view
    if (!view) throw new Error('CodeMirror view unavailable')

    const doc = `start of selected range\n${'wrapped selection segment '.repeat(18)}\nshort ending`
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: doc } })
    view.dispatch({ selection: { anchor: 0, head: doc.length } })
    view.focus()
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))

    const mergedLayer = root.querySelector('.cm-merged-selection-layer')
    const nativeLayer = root.querySelector('.cm-selectionLayer')
    const nativeBackground = nativeLayer?.querySelector('.cm-selectionBackground')
    const shapes = Array.from(mergedLayer?.querySelectorAll('.cm-merged-selection-shape') ?? [])
    const shape = shapes[0]
    const inlineSelection = view.state.selection.main
    return {
      layerInsideView: Boolean(view.dom.querySelector('.cm-merged-selection-layer')),
      hasSvg: Boolean(mergedLayer?.querySelector('svg')),
      hasSelectionBackground: Boolean(nativeBackground),
      nativeBackgroundColor: nativeBackground ? getComputedStyle(nativeBackground).backgroundColor : null,
      shapeCount: shapes.length,
      clipPath: shape?.style.clipPath ?? '',
      hasOpaqueCutout: Boolean(mergedLayer?.querySelector('.cm-merged-selection-inner-cutout')),
      selectedTextLength: view.state.doc.sliceString(inlineSelection.from, inlineSelection.to).length,
      shapeBounds: shape ? {
        left: Number.parseFloat(shape.style.left),
        top: Number.parseFloat(shape.style.top),
        width: Number.parseFloat(shape.style.width),
        height: Number.parseFloat(shape.style.height),
      } : null,
      contentWidth: view.contentDOM.clientWidth,
    }
  })

  assert.equal(initial.layerInsideView, true, 'CodeMirror owns the custom selection layer')
  assert.equal(initial.hasSvg, false, 'selection paint no longer uses an SVG overlay')
  assert.equal(initial.hasSelectionBackground, true, 'CodeMirror selection state remains the source of selected ranges')
  assert.equal(initial.nativeBackgroundColor, 'rgba(0, 0, 0, 0)', 'native CM rectangles are transparent behind custom paint')
  assert.equal(initial.hasOpaqueCutout, false, 'concave corners do not paint over the editor surface')
  assert.ok(initial.selectedTextLength > 200)
  assert.equal(initial.shapeCount, 1, 'one selection range is painted as one measured compound shape')
  assert.match(initial.clipPath, /^path\(/, 'selection geometry is clipped with a CSS path')
  assert.ok(initial.shapeBounds.width > 0 && initial.shapeBounds.height > 0)

  const screenshotDir = process.env.SCREENSHOT_DIR
  if (screenshotDir) {
    fs.mkdirSync(screenshotDir, { recursive: true })
    await page.screenshot({ path: path.join(screenshotDir, 'merged-selection-full.png'), fullPage: true })
    await panel.locator('.cm-scroller').screenshot({ path: path.join(screenshotDir, 'merged-selection-editor.png') })
  }

  const inlineProbe = await panel.evaluate(async root => {
    const content = root.querySelector('.cm-content')
    let tile = content?.cmTile ?? null
    while (tile?.parent) tile = tile.parent
    const view = tile?.view
    if (!view) throw new Error('CodeMirror view unavailable')

    const doc = 'prefix selected text ==highlighted== and `inline code` at the end\nshort ending'
    const from = doc.indexOf('selected')
    const to = doc.indexOf('short ending') + 'short ending'.length
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: doc } })
    view.dispatch({ selection: { anchor: from, head: to } })
    view.focus()
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))

    const highlight = root.querySelector('.cm-lp-highlight')
    const inlineCode = root.querySelector('.cm-lp-inline-code')
    const shape = root.querySelector('.cm-merged-selection-shape')
    return {
      clipPath: shape?.style.clipPath ?? '',
      hasOpaqueCutout: Boolean(root.querySelector('.cm-merged-selection-inner-cutout')),
      highlightCount: root.querySelectorAll('.cm-lp-highlight').length,
      inlineCodeCount: root.querySelectorAll('.cm-lp-inline-code').length,
      highlightBackground: highlight ? getComputedStyle(highlight).backgroundColor : null,
      inlineCodeBackground: inlineCode ? getComputedStyle(inlineCode).backgroundColor : null,
    }
  })
  assert.match(inlineProbe.clipPath, /^path\(/, 'partial adjacent lines produce a clipped concave shape')
  assert.match(inlineProbe.clipPath, /Q/, 'concave corners use a transparent rounded path edge')
  assert.equal(inlineProbe.hasOpaqueCutout, false, 'the transparent clip leaves active-line and other backgrounds uncovered')
  assert.ok(inlineProbe.highlightCount > 0, 'selection does not remove Live Preview highlight decoration')
  assert.ok(inlineProbe.inlineCodeCount > 0, 'selection does not remove inline code decoration')
  assert.ok(!/transparent|rgba\(0, 0, 0, 0\)/.test(inlineProbe.highlightBackground), 'highlight background remains painted above the selection layer')
  assert.match(inlineProbe.inlineCodeBackground, /transparent|rgba\(0, 0, 0, 0\)/, 'selected inline code uses flat selection fill')
  if (screenshotDir) {
    await page.screenshot({ path: path.join(screenshotDir, 'merged-selection-inline-full.png'), fullPage: true })
    await panel.locator('.cm-scroller').screenshot({ path: path.join(screenshotDir, 'merged-selection-inline-editor.png') })
  }

  await page.evaluate(() => { document.documentElement.dataset.theme = 'warm-paper' })
  const light = await panel.locator('.cm-merged-selection-shape').evaluate(el => ({
    color: getComputedStyle(el).backgroundColor,
    clip: getComputedStyle(el).clipPath,
  }))
  assert.notEqual(light.color, 'rgba(0, 0, 0, 0)', 'selection remains visible in the light theme')
  assert.match(light.clip, /^path\(/, 'light theme retains selection geometry')
  if (screenshotDir) {
    await page.screenshot({ path: path.join(screenshotDir, 'merged-selection-light-full.png'), fullPage: true })
    await panel.locator('.cm-scroller').screenshot({ path: path.join(screenshotDir, 'merged-selection-light-editor.png') })
  }

  const frontmatterProbe = await panel.evaluate(async root => {
    const content = root.querySelector('.cm-content')
    let tile = content?.cmTile ?? null
    while (tile?.parent) tile = tile.parent
    const view = tile?.view
    if (!view) throw new Error('CodeMirror view unavailable')

    const doc = '---\ntitle: Sample Note\ntags: [alpha, beta]\n---\n\n# Heading\nBody paragraph text'
    const from = doc.indexOf('title: Sample Note')
    const to = doc.indexOf('Body paragraph text') + 'Body paragraph text'.length
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: doc } })
    view.dispatch({ selection: { anchor: from, head: from } })
    view.focus()
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))

    view.dispatch({ selection: { anchor: from, head: to } })
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))

    const scrollRect = view.scrollDOM.getBoundingClientRect()
    const baseLeft = scrollRect.left - view.scrollDOM.scrollLeft * view.scaleX
    const contentRect = view.contentDOM.getBoundingClientRect()
    const fmLine = root.querySelector('.cm-lp-fm-line')
    const proseLine = root.querySelector('.cm-line:not(.cm-lp-fm-line):not(.cm-lp-codeblock)')
    const proseStyle = proseLine ? getComputedStyle(proseLine) : null
    const fmStyle = fmLine ? getComputedStyle(fmLine) : null
    const proseLeft = proseStyle
      ? contentRect.left + (Number.parseFloat(proseStyle.paddingLeft) || 0) - baseLeft
      : contentRect.left + 1 - baseLeft
    const proseRight = proseStyle
      ? contentRect.right - (Number.parseFloat(proseStyle.paddingRight) || 0) - baseLeft
      : contentRect.right - 1 - baseLeft
    const fmPaddingLeft = fmStyle ? Number.parseFloat(fmStyle.paddingLeft) || 0 : 0
    const shape = root.querySelector('.cm-merged-selection-shape')
    const shapeLeft = shape ? Number.parseFloat(shape.style.left) : NaN
    const shapeWidth = shape ? Number.parseFloat(shape.style.width) : NaN
    const shapeRight = shapeLeft + shapeWidth

    return {
      fmLineCount: root.querySelectorAll('.cm-lp-fm-line').length,
      fmPaddingLeft,
      hasProseLine: Boolean(proseLine),
      proseLeft,
      proseRight,
      shapeLeft,
      shapeRight,
      clipPath: shape?.style.clipPath ?? '',
      datasetPath: shape?.dataset.selectionPath ?? '',
    }
  })
  assert.ok(frontmatterProbe.fmLineCount > 0, 'frontmatter lines are rendered in editable mode')
  assert.ok(frontmatterProbe.fmPaddingLeft >= 10, 'frontmatter lines have horizontal box padding')
  assert.equal(frontmatterProbe.hasProseLine, true, 'prose line exists below frontmatter')
  assert.ok(
    Math.abs(frontmatterProbe.shapeLeft - frontmatterProbe.proseLeft) <= 1.5,
    `frontmatter-to-body selection left (${frontmatterProbe.shapeLeft}) should align with prose left (${frontmatterProbe.proseLeft})`,
  )
  assert.ok(
    Math.abs(frontmatterProbe.shapeRight - frontmatterProbe.proseRight) <= 1.5,
    `frontmatter-to-body selection right (${frontmatterProbe.shapeRight}) should align with prose right (${frontmatterProbe.proseRight})`,
  )
  assert.match(frontmatterProbe.clipPath, /^path\(/, 'frontmatter-to-body selection uses a merged CSS clip path')

  const cleared = await panel.evaluate(async root => {
    const content = root.querySelector('.cm-content')
    let tile = content?.cmTile ?? null
    while (tile?.parent) tile = tile.parent
    const view = tile?.view
    if (!view) throw new Error('CodeMirror view unavailable')
    view.dispatch({ selection: { anchor: 0, head: 0 } })
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    return root.querySelectorAll('.cm-merged-selection-layer .cm-merged-selection-shape').length
  })
  assert.equal(cleared, 0, 'empty selection removes the custom paint through the CM layer update')
  assert.deepEqual(pageErrors, [], 'headless selection fixture has no page errors')
})

console.log('merged selection checks passed')
