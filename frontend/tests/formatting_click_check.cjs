const assert = require('node:assert/strict')
const { withLivePreviewPage } = require('./helpers/livePreviewFixture.cjs')

const TEST_DOC = [
  '# Heading One',
  '',
  '## Heading',
  '',
  '### Deep Heading',
  '',
  'Plain **banana** and ==highlight== and `sample` and normal Below text.',
  '',
  'Türkçe **çağrı** ve ==öğretmen== ile `ışık` ve [Target Note](target.md) sonunda.',
  '',
  'A longer wrapped paragraph containing **banana** repeated to ensure wrapping behavior works cleanly across multiple lines with **çağrı** inside a narrow pane.',
  '',
  'Tail',
].join('\n')

async function setDocAndReset(panel, doc = TEST_DOC) {
  await panel.evaluate(async (root, text) => {
    const content = root.querySelector('.cm-content')
    let tile = content?.cmTile ?? null
    while (tile?.parent) tile = tile.parent
    const view = tile?.view
    if (!view) throw new Error('CodeMirror view unavailable')
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: text },
      selection: { anchor: text.length },
    })
    view.focus()
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
  }, doc)
}

async function getViewInfo(panel) {
  return panel.evaluate((root) => {
    const content = root.querySelector('.cm-content')
    let tile = content?.cmTile ?? null
    while (tile?.parent) tile = tile.parent
    const view = tile?.view
    const sel = view.state.selection.main
    const doc = view.state.doc
    const line = doc.lineAt(sel.head)
    const caret = view.coordsAtPos(sel.head)
    const gutters = root.querySelector('.cm-gutters')
    const foldGutter = root.querySelector('.cm-foldGutter')
    const scroller = root.querySelector('.cm-scroller')
    const contentRect = content.getBoundingClientRect()
    const guttersRect = gutters?.getBoundingClientRect() ?? null
    const foldRect = foldGutter?.getBoundingClientRect() ?? null
    const scrollerRect = scroller?.getBoundingClientRect() ?? null
    return {
      anchor: sel.anchor,
      head: sel.head,
      from: sel.from,
      to: sel.to,
      selectedText: doc.sliceString(sel.from, sel.to),
      lineNumber: line.number,
      lineText: line.text,
      col: sel.head - line.from,
      caretLeft: caret?.left ?? null,
      caretTop: caret?.top ?? null,
      contentLeft: contentRect.left,
      guttersRight: guttersRect?.right ?? null,
      foldRight: foldRect?.right ?? null,
      scrollerLeft: scrollerRect?.left ?? null,
      availableLeftSpace: guttersRect ? contentRect.left - guttersRect.right : 0,
      fullLeftSpace: scrollerRect ? contentRect.left - scrollerRect.left : 0,
    }
  })
}

async function getCharRightCoords(panel, docOffset) {
  return panel.evaluate(async (root, pos) => {
    const content = root.querySelector('.cm-content')
    let tile = content?.cmTile ?? null
    while (tile?.parent) tile = tile.parent
    const view = tile?.view
    view.dispatch({ effects: [] })
    const line = view.state.doc.lineAt(pos)
    view.scrollDOM.scrollTop = Math.max(0, view.lineBlockAt(line.from).top - 80)
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    const rect = view.coordsAtPos(pos, 1)
    if (!rect) throw new Error(`No coords for pos ${pos}`)
    return { x: rect.left, y: (rect.top + rect.bottom) / 2, top: rect.top, bottom: rect.bottom }
  }, docOffset)
}

async function findOffset(panel, needle, add = 0) {
  return panel.evaluate((root, payload) => {
    const content = root.querySelector('.cm-content')
    let tile = content?.cmTile ?? null
    while (tile?.parent) tile = tile.parent
    const view = tile?.view
    const idx = view.state.doc.toString().indexOf(payload.needle)
    if (idx < 0) throw new Error(`Needle not found: ${payload.needle}`)
    return idx + payload.add
  }, { needle, add })
}

async function getDocText(panel) {
  return panel.evaluate((root) => {
    const content = root.querySelector('.cm-content')
    let tile = content?.cmTile ?? null
    while (tile?.parent) tile = tile.parent
    return tile?.view?.state.doc.toString() ?? ''
  })
}

async function run() {
  const results = { passed: [], failed: [], measurements: [] }
  const check = (name, fn) => {
    try {
      fn()
      results.passed.push(name)
    } catch (err) {
      results.failed.push(`${name}: ${err.message}`)
    }
  }

  await withLivePreviewPage(async ({ page, panel, pageErrors }) => {
    await page.setViewportSize({ width: 1280, height: 820 })

    // 1. Click shift measurements & second independent click (#12)
    const clickTargets = [
      { label: 'H1', needle: '# Heading One', charAfter: 5 }, // after 'Hea'
      { label: 'H2', needle: '## Heading', charAfter: 6 }, // after 'Hea'
      { label: 'bold', needle: '**banana**', charAfter: 5 }, // after 'ban'
      { label: 'highlight', needle: '==highlight==', charAfter: 5 }, // after 'hig'
      { label: 'inlineCode', needle: '`sample`', charAfter: 4 }, // after 'sam'
      { label: 'plain', needle: 'Below', charAfter: 3 }, // after 'Bel'
    ]

    for (const target of clickTargets) {
      await setDocAndReset(panel)
      const expectedOffset = await findOffset(panel, target.needle, target.charAfter)
      const pt = await getCharRightCoords(panel, expectedOffset)
      const preCaret = pt.x

      // First independent click
      await page.mouse.click(pt.x, pt.y)
      await page.waitForTimeout(80)
      const first = await getViewInfo(panel)
      const shiftX = first.caretLeft !== null ? Math.round((first.caretLeft - preCaret) * 10) / 10 : null

      // Reset to passive (Tail), wait a frame, then second independent click at the SAME coords
      await panel.evaluate(async (root) => {
        const content = root.querySelector('.cm-content')
        let tile = content?.cmTile ?? null
        while (tile?.parent) tile = tile.parent
        const view = tile?.view
        view.dispatch({ selection: { anchor: view.state.doc.length } })
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
      })
      await page.mouse.click(pt.x, pt.y)
      await page.waitForTimeout(80)
      const second = await getViewInfo(panel)

      results.measurements.push({
        label: target.label,
        expectedOffset,
        firstOffset: first.head,
        secondOffset: second.head,
        shiftX,
        contentLeft: Math.round(first.contentLeft * 10) / 10,
        guttersRight: first.guttersRight !== null ? Math.round(first.guttersRight * 10) / 10 : null,
        foldRight: first.foldRight !== null ? Math.round(first.foldRight * 10) / 10 : null,
        availableLeftSpace: Math.round(first.availableLeftSpace * 10) / 10,
        fullLeftSpace: Math.round(first.fullLeftSpace * 10) / 10,
      })

      check(`${target.label}: first click logical offset`, () => {
        assert.equal(first.head, expectedOffset, `expected ${expectedOffset}, got ${first.head}`)
      })
      check(`${target.label}: second independent click logical offset`, () => {
        assert.equal(second.head, expectedOffset, `expected ${expectedOffset}, got ${second.head}`)
      })
    }

    // 2. Real double-click (70ms wait) on passive words (#15)
    const dblTargets = [
      { label: 'Heading', needle: '## Heading', afterFirst: 4, expectedWord: 'Heading', replaceWith: 'Title' },
      { label: 'banana', needle: '**banana**', afterFirst: 3, expectedWord: 'banana', replaceWith: 'orange' },
      { label: 'sample', needle: '`sample`', afterFirst: 2, expectedWord: 'sample', replaceWith: 'token' },
      { label: 'Below', needle: 'Below', afterFirst: 1, expectedWord: 'Below', replaceWith: 'Above' },
      { label: 'Turkish bold çağrı', needle: '**çağrı**', afterFirst: 3, expectedWord: 'çağrı', replaceWith: 'ışın' },
      { label: 'Turkish highlight öğretmen', needle: '==öğretmen==', afterFirst: 3, expectedWord: 'öğretmen', replaceWith: 'öğrenci' },
      { label: 'Turkish code ışık', needle: '`ışık`', afterFirst: 2, expectedWord: 'ışık', replaceWith: 'gölge' },
    ]

    for (const target of dblTargets) {
      await setDocAndReset(panel)
      const pos = await findOffset(panel, target.needle, target.afterFirst)
      const pt = await getCharRightCoords(panel, pos)

      await page.mouse.move(pt.x, pt.y)
      await page.mouse.down()
      await page.mouse.up()
      await page.waitForTimeout(70)
      await page.mouse.down({ clickCount: 2 })
      await page.mouse.up({ clickCount: 2 })
      await page.waitForTimeout(80)
      const info = await getViewInfo(panel)

      check(`double-click ${target.label}: selects word`, () => {
        assert.equal(info.selectedText, target.expectedWord, `expected "${target.expectedWord}", got "${info.selectedText}"`)
      })

      await page.keyboard.type(target.replaceWith)
      await page.waitForTimeout(50)
      const docAfter = await getDocText(panel)
      const expectedNeedle = target.needle.replace(target.expectedWord, target.replaceWith)
      check(`double-click ${target.label}: typing replaces only word`, () => {
        assert.ok(docAfter.includes(expectedNeedle), `expected doc to contain "${expectedNeedle}"`)
      })
    }

    // 3. 12-step forward drag from right after first letter to end of word (#15)
    const dragTargets = [
      { label: 'Heading', needle: '## Heading', startAdd: 4, endAdd: 10, expected: 'eading', replaceWith: 'X' },
      { label: 'banana', needle: '**banana**', startAdd: 3, endAdd: 8, expected: 'anana', replaceWith: 'X' },
      { label: 'sample', needle: '`sample`', startAdd: 2, endAdd: 7, expected: 'ample', replaceWith: 'X' },
      { label: 'Below', needle: 'Below', startAdd: 1, endAdd: 5, expected: 'elow', replaceWith: 'X' },
    ]

    for (const target of dragTargets) {
      await setDocAndReset(panel)
      const startPos = await findOffset(panel, target.needle, target.startAdd)
      const endPos = await findOffset(panel, target.needle, target.endAdd)
      const startPt = await getCharRightCoords(panel, startPos)
      const endPt = await getCharRightCoords(panel, endPos)

      await page.mouse.move(startPt.x, startPt.y)
      await page.mouse.down()
      await page.mouse.move(endPt.x, endPt.y, { steps: 12 })
      await page.mouse.up()
      await page.waitForTimeout(80)
      const info = await getViewInfo(panel)

      check(`drag ${target.label}: selects slice`, () => {
        assert.equal(info.selectedText, target.expected, `expected "${target.expected}", got "${info.selectedText}"`)
      })

      await page.keyboard.type(target.replaceWith)
      await page.waitForTimeout(50)
      const docAfter = await getDocText(panel)
      const expectedNeedle = target.needle.replace(target.expected, target.replaceWith)
      check(`drag ${target.label}: typing replaces slice`, () => {
        assert.ok(docAfter.includes(expectedNeedle), `expected doc to contain "${expectedNeedle}"`)
      })
    }

    // 4. Backward drag on passive formatted word
    await setDocAndReset(panel)
    const bwdStart = await findOffset(panel, '**banana**', 8) // end of banana
    const bwdEnd = await findOffset(panel, '**banana**', 3) // after 'b'
    const bwdStartPt = await getCharRightCoords(panel, bwdStart)
    const bwdEndPt = await getCharRightCoords(panel, bwdEnd)
    await page.mouse.move(bwdStartPt.x, bwdStartPt.y)
    await page.mouse.down()
    await page.mouse.move(bwdEndPt.x, bwdEndPt.y, { steps: 12 })
    await page.mouse.up()
    await page.waitForTimeout(80)
    const bwdInfo = await getViewInfo(panel)
    check('backward drag banana: selects anana', () => {
      assert.equal(bwdInfo.selectedText, 'anana', `expected "anana", got "${bwdInfo.selectedText}"`)
      assert.ok(bwdInfo.anchor > bwdInfo.head, `expected backward selection (anchor > head), got ${bwdInfo.anchor}..${bwdInfo.head}`)
    })

    // 5. Shift+click extends selection
    await setDocAndReset(panel)
    const shiftStart = await findOffset(panel, 'Below', 0)
    const shiftEnd = await findOffset(panel, 'Below', 5)
    await panel.evaluate((root, pos) => {
      const content = root.querySelector('.cm-content')
      let tile = content?.cmTile ?? null
      while (tile?.parent) tile = tile.parent
      tile.view.dispatch({ selection: { anchor: pos } })
    }, shiftStart)
    const shiftEndPt = await getCharRightCoords(panel, shiftEnd)
    await page.keyboard.down('Shift')
    await page.mouse.click(shiftEndPt.x, shiftEndPt.y)
    await page.keyboard.up('Shift')
    await page.waitForTimeout(60)
    const shiftInfo = await getViewInfo(panel)
    check('Shift+click extends selection', () => {
      assert.equal(shiftInfo.selectedText, 'Below', `expected "Below", got "${shiftInfo.selectedText}"`)
    })

    // 6. Ctrl+click opens link
    await setDocAndReset(panel)
    const linkOffset = await findOffset(panel, '[Target Note](target.md)', 3)
    const linkPt = await getCharRightCoords(panel, linkOffset)
    await page.keyboard.down('Control')
    await page.mouse.click(linkPt.x, linkPt.y)
    await page.keyboard.up('Control')
    await page.waitForTimeout(150)
    const targetTabVisible = await page.locator('.note-panel[data-note-path="target.md"]').count()
    check('Ctrl+click link opens target.md', () => {
      assert.equal(targetTabVisible, 1, 'expected target.md panel to open')
    })

    // Return to live.md for wrapped line test
    await page.getByRole('button', { name: 'live.md', exact: true }).click()
    await panel.locator('.note-content.live-preview .cm-content').waitFor()

    // 7. Narrow window wrapped line double-click on Turkish bold word
    await page.setViewportSize({ width: 520, height: 820 })
    await setDocAndReset(panel)
    const wrapPos = await findOffset(panel, '**çağrı**', 3)
    const wrapPt = await getCharRightCoords(panel, wrapPos)
    await page.mouse.move(wrapPt.x, wrapPt.y)
    await page.mouse.down()
    await page.mouse.up()
    await page.waitForTimeout(70)
    await page.mouse.down({ clickCount: 2 })
    await page.mouse.up({ clickCount: 2 })
    await page.waitForTimeout(80)
    const wrapInfo = await getViewInfo(panel)
    check('narrow wrapped line double-click çağrı', () => {
      assert.equal(wrapInfo.selectedText, 'çağrı', `expected "çağrı", got "${wrapInfo.selectedText}"`)
    })

    console.log('MEASUREMENTS:')
    for (const m of results.measurements) {
      console.log(`  ${m.label}: expected=${m.expectedOffset} first=${m.firstOffset} second=${m.secondOffset} shiftX=${m.shiftX}px contentLeft=${m.contentLeft} guttersRight=${m.guttersRight} availLeft=${m.availableLeftSpace} fullLeft=${m.fullLeftSpace}`)
    }
    console.log(`PASSED (${results.passed.length}):`)
    for (const p of results.passed) console.log(`  OK: ${p}`)
    if (results.failed.length) {
      console.log(`FAILED (${results.failed.length}):`)
      for (const f of results.failed) console.log(`  FAIL: ${f}`)
    }
    if (pageErrors.length) {
      console.log(`PAGE ERRORS: ${pageErrors.map((e) => e.message).join('; ')}`)
    }
  })

  if (results.failed.length > 0) process.exit(1)
}

run().catch((err) => {
  console.error(err)
  process.exit(1)
})
