const assert = require('node:assert/strict')
const { withLivePreviewPage } = require('./helpers/livePreviewFixture.cjs')

function parseSubpathBoxes(pathData, offsetLeft, offsetTop) {
  const subpaths = pathData.match(/M[^Z]*Z/g) || []
  return subpaths.map((sub) => {
    const nums = sub.match(/-?\d+(?:\.\d+)?/g)?.map(Number) || []
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity
    for (let i = 0; i + 1 < nums.length; i += 2) {
      const x = nums[i]
      const y = nums[i + 1]
      if (x < minX) minX = x
      if (x > maxX) maxX = x
      if (y < minY) minY = y
      if (y > maxY) maxY = y
    }
    return {
      left: offsetLeft + minX,
      top: offsetTop + minY,
      right: offsetLeft + maxX,
      bottom: offsetTop + maxY,
    }
  })
}

function intersectionArea(a, b) {
  const xOverlap = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left))
  const yOverlap = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
  return xOverlap * yOverlap
}

async function runCase(page, panel, opts) {
  const { label, embedLine, shellSelector, cardSelector, innerTextSelector, viewport, theme, anchorFn, headFn, expectCrossed, expectSourceSelected } = opts
  await page.setViewportSize(viewport)
  await page.evaluate((t) => { document.documentElement.dataset.theme = t }, theme)

  const doc = `Above text\n${embedLine}\nBelow text\nTail`
  const anchor = anchorFn(doc, embedLine)
  const head = headFn(doc, embedLine)

  const result = await panel.evaluate(async (root, payload) => {
    const content = root.querySelector('.cm-content')
    let tile = content?.cmTile ?? null
    while (tile?.parent) tile = tile.parent
    const view = tile?.view
    if (!view) throw new Error('CodeMirror view unavailable')

    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: payload.doc } })
    const deadline = Date.now() + 2500
    while (Date.now() < deadline) {
      const card = root.querySelector(payload.cardSelector)
      if (card) break
      await new Promise((r) => setTimeout(r, 40))
    }
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))

    view.dispatch({ selection: { anchor: payload.anchor, head: payload.head } })
    view.focus()
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))

    const shell = root.querySelector(payload.shellSelector)
    const card = root.querySelector(payload.cardSelector)
    const innerText = root.querySelector(payload.innerTextSelector)
    const shape = root.querySelector('.cm-merged-selection-shape')
    const scrollRect = view.scrollDOM.getBoundingClientRect()
    const shapeRect = shape ? shape.getBoundingClientRect() : null
    const cardRect = card ? card.getBoundingClientRect() : null
    const sel = view.state.selection.main
    const sourceLine = view.state.doc.line(2)
    const sourceLineEl = Array.from(root.querySelectorAll('.cm-line')).find((el) => el.textContent === payload.embedLine)
    const sourceLineRect = sourceLineEl ? sourceLineEl.getBoundingClientRect() : null

    return {
      selectedText: view.state.doc.sliceString(sel.from, sel.to),
      sourceLineFrom: sourceLine.from,
      sourceLineTo: sourceLine.to,
      sourceLineRect: sourceLineRect ? {
        left: sourceLineRect.left,
        top: sourceLineRect.top,
        right: sourceLineRect.right,
        bottom: sourceLineRect.bottom,
      } : null,
      cardFound: Boolean(card),
      cardRect: cardRect ? {
        left: cardRect.left,
        top: cardRect.top,
        right: cardRect.right,
        bottom: cardRect.bottom,
      } : null,
      shapeFound: Boolean(shape),
      shapeRect: shapeRect ? {
        left: shapeRect.left,
        top: shapeRect.top,
        right: shapeRect.right,
        bottom: shapeRect.bottom,
      } : null,
      selectionPath: shape?.dataset.selectionPath ?? '',
      scrollRect: { left: scrollRect.left, top: scrollRect.top },
      outerAttr: shell?.getAttribute('data-cm-outer-selection') ?? null,
      innerSelectionBg: innerText ? getComputedStyle(innerText, '::selection').backgroundColor : null,
    }
  }, { doc, embedLine, shellSelector, cardSelector, innerTextSelector, anchor, head })

  assert.equal(result.cardFound, true, `${label}: embed card should render`)
  assert.equal(result.shapeFound, true, `${label}: merged selection shape should render`)
  assert.ok(result.selectionPath.length > 0, `${label}: selection path should be present`)

  const boxes = parseSubpathBoxes(result.selectionPath, result.shapeRect.left, result.shapeRect.top)
  assert.ok(boxes.length > 0, `${label}: selection path should contain subpaths`)

  for (let i = 0; i < boxes.length; i++) {
    const area = intersectionArea(boxes[i], result.cardRect)
    assert.equal(area, 0, `${label}: subpath ${i} (${JSON.stringify(boxes[i])}) must not intersect embed card (${JSON.stringify(result.cardRect)})`)
  }

  if (expectSourceSelected && result.sourceLineRect) {
    const hitsSource = boxes.some((b) => intersectionArea(b, result.sourceLineRect) > 0)
    assert.equal(hitsSource, true, `${label}: embed source line must remain visually selectable`)
  }

  if (expectCrossed) {
    assert.equal(result.outerAttr, 'true', `${label}: outer selection marker should be set when crossing embed`)
    assert.equal(result.innerSelectionBg, 'rgba(0, 0, 0, 0)', `${label}: native ::selection inside embed card should be suppressed when outer CM selection crosses it`)
  } else {
    assert.equal(result.outerAttr, null, `${label}: outer selection marker must not be set when not crossing embed`)
    assert.notEqual(result.innerSelectionBg, 'rgba(0, 0, 0, 0)', `${label}: native ::selection inside embed card should remain active for local copy`)
  }
}

async function run() {
  await withLivePreviewPage(async ({ page, panel, pageErrors }) => {
    const embeds = [
      {
        name: 'text-code',
        embedLine: '![Python source](src/example.py)',
        shellSelector: '.cm-lp-text-embed-shell',
        cardSelector: '.cm-lp-text-embed',
        innerTextSelector: '.cm-lp-text-embed-code',
      },
      {
        name: 'markdown-note',
        embedLine: '![Embedded note](folder/child.md)',
        shellSelector: '.cm-lp-note-embed-shell',
        cardSelector: '.cm-lp-note-embed',
        innerTextSelector: '.cm-lp-note-embed-body',
      },
    ]

    const viewports = [
      { name: 'wide', width: 1280, height: 820 },
      { name: 'narrow', width: 640, height: 820 },
    ]
    const themes = ['warm-charcoal', 'warm-paper']

    for (const embed of embeds) {
      for (const viewport of viewports) {
        for (const theme of themes) {
          const base = `${embed.name} ${viewport.name} ${theme}`
          // Forward full multi-line selection across embed
          await runCase(page, panel, {
            label: `${base} forward-full`,
            ...embed,
            viewport,
            theme,
            anchorFn: () => 0,
            headFn: (doc) => doc.length,
            expectCrossed: true,
            expectSourceSelected: true,
          })

          // Backward full multi-line selection across embed
          await runCase(page, panel, {
            label: `${base} backward-full`,
            ...embed,
            viewport,
            theme,
            anchorFn: (doc) => doc.length,
            headFn: () => 0,
            expectCrossed: true,
            expectSourceSelected: true,
          })

          // Partial selection crossing embed (mid source line -> mid Below text)
          await runCase(page, panel, {
            label: `${base} partial-cross`,
            ...embed,
            viewport,
            theme,
            anchorFn: (doc, line) => doc.indexOf(line) + 5,
            headFn: (doc) => doc.indexOf('Below text') + 5,
            expectCrossed: true,
            expectSourceSelected: true,
          })
        }
      }

      // Source-line-only partial selection (does NOT cross embed widget)
      await runCase(page, panel, {
        label: `${embed.name} source-line-only`,
        ...embed,
        viewport: { width: 1280, height: 820 },
        theme: 'warm-charcoal',
        anchorFn: (doc, line) => doc.indexOf(line),
        headFn: (doc, line) => doc.indexOf(line) + line.length,
        expectCrossed: false,
        expectSourceSelected: true,
      })

      // Local selection inside embed card (outer CM selection empty)
      const localCheck = await panel.evaluate(async (root, payload) => {
        const content = root.querySelector('.cm-content')
        let tile = content?.cmTile ?? null
        while (tile?.parent) tile = tile.parent
        const view = tile?.view
        if (!view) throw new Error('CodeMirror view unavailable')
        const doc = `Above text\n${payload.embedLine}\nBelow text\nTail`
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: doc } })
        view.dispatch({ selection: { anchor: 0, head: 0 } })
        const deadline = Date.now() + 2500
        while (Date.now() < deadline) {
          if (root.querySelector(payload.innerTextSelector)) break
          await new Promise((r) => setTimeout(r, 40))
        }
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
        const shell = root.querySelector(payload.shellSelector)
        const inner = root.querySelector(payload.innerTextSelector)
        const range = document.createRange()
        range.selectNodeContents(inner)
        const sel = window.getSelection()
        sel.removeAllRanges()
        sel.addRange(range)
        const selectedText = sel.toString()
        const bg = getComputedStyle(inner, '::selection').backgroundColor
        const outerAttr = shell?.getAttribute('data-cm-outer-selection') ?? null
        sel.removeAllRanges()
        return { selectedText, bg, outerAttr }
      }, embed)

      assert.ok(localCheck.selectedText.trim().length > 0, `${embed.name}: local selection inside embed card should select text`)
      assert.equal(localCheck.outerAttr, null, `${embed.name}: local selection must not suppress embed ::selection`)
      assert.notEqual(localCheck.bg, 'rgba(0, 0, 0, 0)', `${embed.name}: local selection highlight inside embed card must remain visible`)
    }

    assert.deepEqual(pageErrors, [], 'no uncaught page errors')
  })

  console.log('embed_selection_check passed')
}

run().catch((err) => {
  console.error(err)
  process.exit(1)
})
