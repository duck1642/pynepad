const assert = require('node:assert/strict');
const { withLivePreviewPage } = require('./helpers/livePreviewFixture.cjs');

async function getViewMetrics(panel) {
  return panel.evaluate((root) => {
    const content = root.querySelector('.cm-content');
    let tile = content.cmTile;
    while (tile.parent) tile = tile.parent;
    const view = tile.view;
    const head = view.state.selection.main.head;
    const anchor = view.state.selection.main.anchor;
    const line = view.state.doc.lineAt(head);
    const coords = view.coordsAtPos(head);
    const lineDom = view.domAtPos(line.from).node;
    const lineEl = (lineDom.nodeType === 1 ? lineDom : lineDom.parentElement)?.closest('.cm-line');
    const prevLine = line.number > 1 ? view.state.doc.line(line.number - 1) : null;
    const prevDom = prevLine ? view.domAtPos(prevLine.from).node : null;
    const prevEl = prevDom ? (prevDom.nodeType === 1 ? prevDom : prevDom.parentElement)?.closest('.cm-line') : null;
    const cursorEl = root.querySelector('.cm-cursor-primary');
    const cursorRect = cursorEl ? cursorEl.getBoundingClientRect() : null;
    return {
      doc: view.state.doc.toString(),
      anchor,
      head,
      lineNumber: line.number,
      lineText: line.text,
      lineClasses: lineEl ? lineEl.className : '',
      prevLineClasses: prevEl ? prevEl.className : '',
      coordsHeight: coords ? Math.round(coords.bottom - coords.top) : null,
      coordsTop: coords ? Math.round(coords.top) : null,
      cursorHeight: cursorRect ? Math.round(cursorRect.height) : null,
      cursorTop: cursorRect ? Math.round(cursorRect.top) : null,
      prevFontSize: prevEl ? getComputedStyle(prevEl).fontSize : null,
      lineFontSize: lineEl ? getComputedStyle(lineEl).fontSize : null,
    };
  });
}

async function setDoc(panel, doc, anchor, head = anchor) {
  await panel.evaluate((root, { text, a, h }) => {
    const content = root.querySelector('.cm-content');
    let tile = content.cmTile;
    while (tile.parent) tile = tile.parent;
    const view = tile.view;
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: text },
      selection: { anchor: a, head: h },
    });
    view.focus();
  }, { text: doc, a: anchor, h: head });
}

async function waitRafs(page, count = 3) {
  await page.evaluate((n) => new Promise((resolve) => {
    let left = n;
    const tick = () => {
      if (--left <= 0) resolve();
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }), count);
}

(async () => {
  await withLivePreviewPage(async ({ page, panel }) => {
    // ------------------------------------------------------------------
    // #14: Setext vertical jump while typing
    // ------------------------------------------------------------------
    const baseText = 'First line here\n\nTail';
    await setDoc(panel, baseText, 'First line here\n'.length);
    await waitRafs(page, 4);

    const baseline = await getViewMetrics(panel);
    assert.ok(baseline.coordsHeight > 0, 'baseline coordsHeight must be positive');

    const assertNoJump = (label, metrics) => {
      assert.equal(metrics.coordsHeight, baseline.coordsHeight, `#14 ${label}: caret height jumped (${baseline.coordsHeight} -> ${metrics.coordsHeight})`);
      assert.equal(metrics.coordsTop, baseline.coordsTop, `#14 ${label}: caret Y jumped (${baseline.coordsTop} -> ${metrics.coordsTop})`);
      assert.equal(metrics.lineClasses.includes('cm-lp-heading'), false, `#14 ${label}: underline line should not have cm-lp-heading`);
      assert.equal(metrics.prevLineClasses.includes('cm-lp-heading'), false, `#14 ${label}: paragraph line should not have cm-lp-heading`);
    };

    // Type '-', ' ', verify no jump
    await page.keyboard.type('-');
    await waitRafs(page, 3);
    assertNoJump('after -', await getViewMetrics(panel));

    await page.keyboard.type(' ');
    await waitRafs(page, 3);
    assertNoJump('after "- "', await getViewMetrics(panel));

    // Type 'a' -> "- a" (no longer Setext)
    await page.keyboard.type('a');
    await waitRafs(page, 3);
    assertNoJump('after "- a"', await getViewMetrics(panel));

    // Reset to empty line under paragraph, test '=', '==', '==word=='
    await setDoc(panel, baseText, 'First line here\n'.length);
    await waitRafs(page, 3);

    await page.keyboard.type('=');
    await waitRafs(page, 3);
    assertNoJump('after =', await getViewMetrics(panel));

    await page.keyboard.type('=');
    await waitRafs(page, 3);
    assertNoJump('after ==', await getViewMetrics(panel));

    await page.keyboard.type('word==');
    await waitRafs(page, 3);
    assertNoJump('after ==word==', await getViewMetrics(panel));

    // 3+ marks apply heading immediately
    await setDoc(panel, baseText, 'First line here\n'.length);
    await waitRafs(page, 3);
    await page.keyboard.type('===');
    await waitRafs(page, 3);
    const threeEq = await getViewMetrics(panel);
    assert.ok(threeEq.lineClasses.includes('cm-lp-h1'), '#14 === should apply cm-lp-h1');
    assert.ok(threeEq.prevLineClasses.includes('cm-lp-h1'), '#14 paragraph above === should have cm-lp-h1');

    // Leaving line with ambiguous '==' applies heading
    await setDoc(panel, baseText, 'First line here\n'.length);
    await waitRafs(page, 3);
    await page.keyboard.type('==');
    await waitRafs(page, 3);
    assertNoJump('before leaving ==', await getViewMetrics(panel));
    await page.keyboard.press('ArrowDown');
    await waitRafs(page, 3);
    const afterLeave = await panel.evaluate((root) => {
      const lines = [...root.querySelectorAll('.cm-line')];
      return { l1: lines[0]?.className || '', l2: lines[1]?.className || '' };
    });
    assert.ok(afterLeave.l1.includes('cm-lp-h1'), '#14 leaving == should apply cm-lp-h1 to line 1');
    assert.ok(afterLeave.l2.includes('cm-lp-h1'), '#14 leaving == should apply cm-lp-h1 to line 2');

    // Existing short Setext heading keeps heading size when clicked into
    const existingSetext = 'Existing Title\n==\n\nBody';
    await setDoc(panel, existingSetext, existingSetext.indexOf('Body'));
    await waitRafs(page, 4);
    const beforeClickExisting = await panel.evaluate((root) => {
      const lines = [...root.querySelectorAll('.cm-line')];
      return { l1: lines[0]?.className || '', l2: lines[1]?.className || '' };
    });
    assert.ok(beforeClickExisting.l1.includes('cm-lp-h1') && beforeClickExisting.l2.includes('cm-lp-h1'), '#14 existing == should start as h1');
    await panel.locator('.cm-line', { hasText: '==' }).click();
    await waitRafs(page, 3);
    const afterClickExisting = await getViewMetrics(panel);
    assert.ok(afterClickExisting.lineClasses.includes('cm-lp-h1'), '#14 clicking existing short Setext heading must keep cm-lp-h1');
    assert.ok(afterClickExisting.prevLineClasses.includes('cm-lp-h1'), '#14 clicking existing short Setext heading must keep cm-lp-h1 on title');

    // ATX heading unchanged
    await setDoc(panel, '# ATX Title\n\nBody', 4);
    await waitRafs(page, 3);
    const atxMetrics = await getViewMetrics(panel);
    assert.ok(atxMetrics.lineClasses.includes('cm-lp-h1'), '#14 ATX heading must keep cm-lp-h1');

    // Read mode unchanged for short Setext heading
    await setDoc(panel, existingSetext, existingSetext.indexOf('==') + 1);
    await waitRafs(page, 3);
    await panel.getByRole('button', { name: 'Read', exact: true }).click();
    await waitRafs(page, 4);
    const readClasses = await panel.evaluate((root) => {
      const lines = [...root.querySelectorAll('.cm-line')];
      return { l1: lines[0]?.className || '', l2: lines[1]?.className || '' };
    });
    assert.ok(readClasses.l1.includes('cm-lp-h1') && readClasses.l2.includes('cm-lp-h1'), '#14 Read mode must keep Setext heading classes');
    await panel.getByRole('button', { name: 'Live', exact: true }).click();
    await waitRafs(page, 4);

    // ------------------------------------------------------------------
    // #20: IME compositionend leaves Live formatting stale
    // ------------------------------------------------------------------
    const cdp = await page.context().newCDPSession(page);
    const typeImeChars = async (chars) => {
      for (const ch of chars) {
        await cdp.send('Input.imeSetComposition', {
          text: ch,
          selectionStart: 1,
          selectionEnd: 1,
        });
        await waitRafs(page, 2);
        await cdp.send('Input.insertText', { text: ch });
        await waitRafs(page, 3);
      }
    };

    // Test 1: ``` via IME
    await setDoc(panel, '\n\n', 0);
    await waitRafs(page, 3);
    await typeImeChars('```');
    const fenceState = await getViewMetrics(panel);
    assert.equal(fenceState.doc, '```\n\n', '#20 ``` doc matches');
    assert.equal(fenceState.head, 3, '#20 ``` selection stays at 3');
    assert.equal(fenceState.anchor, 3, '#20 ``` anchor stays at 3');
    assert.ok(fenceState.lineClasses.includes('cm-lp-codeblock-start'), `#20 expected cm-lp-codeblock-start after IME \`\`\`, got: ${fenceState.lineClasses}`);

    // Test 2: --- under paragraph via IME
    await setDoc(panel, 'Heading\n\nTail', 'Heading\n'.length);
    await waitRafs(page, 3);
    await typeImeChars('---');
    const dashState = await getViewMetrics(panel);
    assert.equal(dashState.head, 'Heading\n---'.length, '#20 --- selection stays at end');
    assert.ok(dashState.lineClasses.includes('cm-lp-h2'), `#20 expected cm-lp-h2 after IME ---, got: ${dashState.lineClasses}`);

    // Test 3: === under paragraph via IME
    await setDoc(panel, 'Heading\n\nTail', 'Heading\n'.length);
    await waitRafs(page, 3);
    await typeImeChars('===');
    const eqState = await getViewMetrics(panel);
    assert.equal(eqState.head, 'Heading\n==='.length, '#20 === selection stays at end');
    assert.ok(eqState.lineClasses.includes('cm-lp-h1'), `#20 expected cm-lp-h1 after IME ===, got: ${eqState.lineClasses}`);

    // Undo should still undo IME text cleanly (refresh effect must not pollute history)
    await page.keyboard.press('Control+z');
    await waitRafs(page, 3);
    const afterUndo = await getViewMetrics(panel);
    assert.notEqual(afterUndo.doc, eqState.doc, '#20 undo must modify document directly without extra history entry from refresh effect');

    // ------------------------------------------------------------------
    // #11: Stale embed card when '!' is deleted
    // ------------------------------------------------------------------
    const embedDoc = 'Above\n\n![Python source](src/example.py)\n\nBelow';
    await setDoc(panel, embedDoc, embedDoc.indexOf('![Python source]'));
    await waitRafs(page, 5);
    await panel.locator('.cm-lp-text-embed').waitFor({ state: 'visible', timeout: 5000 });
    assert.equal(await panel.locator('.cm-lp-text-embed-shell').count(), 1, '#11 initial embed card count is 1');
    // Separate Delete from the programmatic setDoc in CodeMirror's undo history (newGroupDelay is 500ms).
    await page.waitForTimeout(600);

    // Delete '!' at start of line
    await page.keyboard.press('Delete');
    await waitRafs(page, 4);
    assert.equal(await panel.locator('.cm-lp-text-embed-shell, .cm-lp-text-embed').count(), 0, '#11 deleting ! must remove embed card immediately');
    assert.ok((await getViewMetrics(panel)).doc.includes('\n[Python source](src/example.py)\n'), '#11 doc has plain link');

    // Undo brings it back to 1
    await page.keyboard.press('Control+z');
    await waitRafs(page, 5);
    await panel.locator('.cm-lp-text-embed').waitFor({ state: 'visible', timeout: 5000 });
    assert.equal(await panel.locator('.cm-lp-text-embed-shell').count(), 1, '#11 undo must restore embed card');

    // Redo drops it back to 0
    await page.keyboard.press('Control+y');
    await waitRafs(page, 4);
    assert.equal(await panel.locator('.cm-lp-text-embed-shell, .cm-lp-text-embed').count(), 0, '#11 redo must remove embed card again');
  });

  console.log('Live Preview fixes check (#14, #20, #11) passed');
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
