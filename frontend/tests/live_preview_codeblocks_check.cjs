const assert = require('node:assert/strict');
const { withNoteCheckPage } = require('./helpers/noteCheckFixture.cjs');

async function loadAndWaitWidget(page, content) {
  await page.evaluate((text) => window.external(text), content);
  await page.waitForTimeout(150);
  // Move cursor to document start (prose line outside any code fence) so the fence renders as an inactive widget.
  await page.locator('.cm-content').first().focus();
  await page.keyboard.press('Control+Home');
  await page.locator('.cm-lp-codeblock-frame pre').first().waitFor({ state: 'visible' });
  await page.waitForTimeout(150);
}

async function clickCharInCode(page, targetSubstr, offsetInSubstr) {
  const pt = await page.evaluate(({ substr, offset }) => {
    const code = document.querySelector('.cm-lp-codeblock-frame pre code');
    if (!code) throw new Error('missing code element');
    const full = code.textContent ?? '';
    const idx = full.indexOf(substr);
    if (idx < 0) throw new Error(`substring not found: ${substr}`);
    const charIndex = idx + offset;
    const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
    let seen = 0;
    let node;
    while ((node = walker.nextNode())) {
      const len = node.nodeValue?.length ?? 0;
      if (seen + len > charIndex) {
        const local = charIndex - seen;
        const range = document.createRange();
        range.setStart(node, local);
        range.setEnd(node, Math.min(len, local + 1));
        const r = range.getBoundingClientRect();
        return { x: r.left + Math.min(1, r.width * 0.2), y: r.top + r.height / 2 };
      }
      seen += len;
    }
    throw new Error(`charIndex out of range: ${charIndex}`);
  }, { substr: targetSubstr, offset: offsetInSubstr });
  await page.mouse.click(pt.x, pt.y);
}

async function isTabDirty(page) {
  return page.evaluate(() => {
    const activeTab = document.querySelector('.document-tab.active');
    return Boolean(activeTab?.classList.contains('dirty') || activeTab?.querySelector('.tab-dirty-indicator'));
  });
}

async function pasteText(page, text) {
  await page.evaluate((payload) => {
    const target = document.activeElement || document.querySelector('.cm-content');
    const data = new DataTransfer();
    data.setData('text/plain', payload);
    const event = new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true });
    target.dispatchEvent(event);
  }, text);
}

async function getEditorState(page) {
  return page.evaluate(() => {
    const content = document.querySelector('.cm-content');
    const view = content?.cmTile?.root?.view ?? content?.cmView?.view ?? content?.cmTile?.view;
    if (!view) throw new Error('CodeMirror EditorView not found');
    const sel = view.state.selection.main;
    const activeTab = document.querySelector('.document-tab.active');
    return {
      text: view.state.doc.toString(),
      head: sel.head,
      anchor: sel.anchor,
      dirty: Boolean(activeTab?.classList.contains('dirty') || activeTab?.querySelector('.tab-dirty-indicator')),
    };
  });
}

withNoteCheckPage(async ({ page, notePanel }) => {
  page.setDefaultTimeout(5000);
  const panel = notePanel('note.md');
  const modeBtn = (name) => panel.locator('.note-mode-group').getByRole('button', { name, exact: true });

  // Stub clipboard for Copy button check
  await page.evaluate(() => {
    window.__copied = null;
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: async (text) => { window.__copied = text; } },
    });
  });

  await page.setViewportSize({ width: 1200, height: 680 });
  await modeBtn('Live').click();
  await page.waitForTimeout(150);

  // 1. Mid-token click on syntax-highlighted line + undo + Source check
  const multiDoc = 'Intro\n\n```js\nconst alpha = "first row here";\nconst beta = "second row here";\n\nconst end = 1;\n```\n\nOutro';
  await loadAndWaitWidget(page, multiDoc);
  await clickCharInCode(page, 'second row here', 10); // right at ' ' after 'row'
  await page.keyboard.type('Z');
  await page.keyboard.press('Control+s');
  await page.waitForTimeout(200);
  const savedMid = await page.evaluate(() => window.savedNotes.at(-1)?.content);
  assert.equal(
    savedMid,
    'Intro\n\n```js\nconst alpha = "first row here";\nconst beta = "second rowZ here";\n\nconst end = 1;\n```\n\nOutro',
    `Expected Z after "row", got:\n${savedMid}`,
  );
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+s');
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => window.savedNotes.at(-1)?.content), multiDoc, 'Undo should restore exact original bytes');

  // 2. Scrolled long line: click near end after horizontal scroll at 480px width
  await page.setViewportSize({ width: 480, height: 540 });
  const longToken = 'TAIL_TARGET_MARKER';
  const longDoc = `Start\n\n\`\`\`js\nconst longValue = "${'x'.repeat(120)}_${longToken}";\n\`\`\`\n\nEnd`;
  await loadAndWaitWidget(page, longDoc);
  // Check local scroll keeps outer scroller & Copy button stationary
  const scrollMetrics = await page.evaluate(() => {
    const pre = document.querySelector('.cm-lp-codeblock-frame pre');
    const scroller = document.querySelector('.cm-scroller');
    const copy = document.querySelector('.cm-lp-code-copy');
    const copyBefore = copy.getBoundingClientRect().x;
    pre.scrollLeft = pre.scrollWidth;
    const copyAfter = copy.getBoundingClientRect().x;
    return {
      preScrollLeft: pre.scrollLeft,
      preOverflow: pre.scrollWidth > pre.clientWidth,
      outerScrollLeft: scroller.scrollLeft,
      copyMoved: Math.abs(copyAfter - copyBefore),
    };
  });
  assert.equal(scrollMetrics.preOverflow, true, 'Long line should overflow pre locally');
  assert.ok(scrollMetrics.preScrollLeft > 100, `Expected pre to scroll horizontally: ${JSON.stringify(scrollMetrics)}`);
  assert.equal(scrollMetrics.outerScrollLeft, 0, 'Outer scroller must not scroll horizontally');
  assert.ok(scrollMetrics.copyMoved < 0.5, 'Copy button must remain stationary while pre scrolls');

  // Copy button should copy exact code body
  await page.locator('.cm-lp-code-copy').click();
  await page.waitForTimeout(100);
  assert.equal(
    await page.evaluate(() => window.__copied),
    `const longValue = "${'x'.repeat(120)}_${longToken}";`,
    'Copy button should copy exact body text',
  );

  // Wrap toggle on/off
  await page.locator('.cm-lp-code-wrap').click();
  await page.waitForTimeout(100);
  assert.equal(await page.locator('.cm-lp-code-header .cm-lp-code-wrap').getAttribute('aria-pressed'), 'true');
  assert.ok((await page.locator('.cm-lp-codeblock.cm-lp-codeblock-wrapped').count()) > 0);
  await page.locator('.cm-lp-code-wrap').click();
  await page.waitForTimeout(100);
  await page.locator('.cm-lp-codeblock-frame pre').waitFor({ state: 'visible' });

  // Click into scrolled long line near TAIL_TARGET_MARKER
  await page.evaluate(() => {
    const pre = document.querySelector('.cm-lp-codeblock-frame pre');
    pre.scrollLeft = pre.scrollWidth;
  });
  await page.waitForTimeout(100);
  await clickCharInCode(page, longToken, 0);
  await page.keyboard.type('!');
  await page.keyboard.press('Control+s');
  await page.waitForTimeout(200);
  const savedScrolled = await page.evaluate(() => window.savedNotes.at(-1)?.content);
  assert.equal(
    savedScrolled,
    `Start\n\n\`\`\`js\nconst longValue = "${'x'.repeat(120)}_!${longToken}";\n\`\`\`\n\nEnd`,
    `Expected ! right before ${longToken}, got:\n${savedScrolled}`,
  );
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+s');
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => window.savedNotes.at(-1)?.content), longDoc);

  // 3. Blank line inside multi-line fence
  await page.setViewportSize({ width: 1200, height: 680 });
  const blankLineDoc = 'Top\n\n```js\nlineOne\n\nlineThree\n```\n\nBottom';
  await loadAndWaitWidget(page, blankLineDoc);
  const blankPt = await page.evaluate(() => {
    const code = document.querySelector('.cm-lp-codeblock-frame pre code');
    const r = code.getBoundingClientRect();
    const lh = parseFloat(getComputedStyle(code.parentElement).lineHeight) || 22;
    return { x: r.left + 8, y: r.top + lh * 1.5 };
  });
  await page.mouse.click(blankPt.x, blankPt.y);
  await page.keyboard.type('B');
  await page.keyboard.press('Control+s');
  await page.waitForTimeout(200);
  assert.equal(
    await page.evaluate(() => window.savedNotes.at(-1)?.content),
    'Top\n\n```js\nlineOne\nB\nlineThree\n```\n\nBottom',
    'Expected B on the blank line inside the fence',
  );

  // 4. Empty closed fence between paragraphs: click-only must NOT mutate, typing inserts INSIDE fence, undo restores
  const emptyMidDoc = 'Start\n\n```js\n```\n\nAfter';
  await loadAndWaitWidget(page, emptyMidDoc);
  const preEmptyMid = page.locator('.cm-lp-codeblock-frame pre');
  const savesBeforeEmptyMid = await page.evaluate(() => window.savedNotes.length);
  await preEmptyMid.click();
  await page.waitForTimeout(150);
  assert.equal(await isTabDirty(page), false, 'Clicking an empty fence without typing must not dirty the note');
  assert.equal(await page.evaluate(() => window.savedNotes.length), savesBeforeEmptyMid);
  await page.keyboard.type('abc');
  await page.keyboard.press('Control+s');
  await page.waitForTimeout(200);
  const savedEmptyMid = await page.evaluate(() => window.savedNotes.at(-1)?.content);
  assert.equal(savedEmptyMid, 'Start\n\n```js\nabc\n```\n\nAfter', `Empty mid fence saved wrong payload:\n${savedEmptyMid}`);
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+s');
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => window.savedNotes.at(-1)?.content), emptyMidDoc, 'Undo should restore empty mid fence');

  // Verify Source matches exactly
  await modeBtn('Source').click();
  await page.waitForTimeout(150);
  assert.equal(await page.evaluate(() => window.disk('note.md')), emptyMidDoc);
  await modeBtn('Live').click();
  await page.waitForTimeout(150);

  // 5. Empty closed fence at EOF
  await page.setViewportSize({ width: 1200, height: 360 });
  const emptyEofDoc = 'Start\n\n```js\n```';
  await loadAndWaitWidget(page, emptyEofDoc);
  await page.locator('.cm-lp-codeblock-frame pre').click();
  await page.waitForTimeout(150);
  assert.equal(await isTabDirty(page), false, 'Clicking an empty EOF fence without typing must not dirty the note');
  await page.keyboard.type('abc');
  await page.keyboard.press('Control+s');
  await page.waitForTimeout(200);
  const savedEmptyEof = await page.evaluate(() => window.savedNotes.at(-1)?.content);
  assert.equal(savedEmptyEof, 'Start\n\n```js\nabc\n```', `Empty EOF fence saved wrong payload:\n${savedEmptyEof}`);
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+s');
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => window.savedNotes.at(-1)?.content), emptyEofDoc, 'Undo should restore empty EOF fence');

  // 6. Empty fence click + Enter creates a body line cleanly without mutating on click
  await loadAndWaitWidget(page, emptyEofDoc);
  await page.locator('.cm-lp-codeblock-frame pre').click();
  await page.waitForTimeout(150);
  await page.keyboard.press('Enter');
  await page.keyboard.type('hi');
  await page.keyboard.press('Control+s');
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => window.savedNotes.at(-1)?.content), 'Start\n\n```js\nhi\n```');

  // 7. Empty zero-line fence: both paste variants (no LF & trailing LF) x both placements (mid & EOF)
  // Verify click-only clean, paste caret (20), continue typing 'b', Ctrl+S, undo, redo caret (20), continue typing after redo, and undo-retry.
  for (const [label, doc, payload, expectedPasted, expectedContinued, expectedRetry] of [
    ['mid-no-lf', 'Start\n\n```js\n```\n\nAfter', 'one\ntwo', 'Start\n\n```js\none\ntwo\n```\n\nAfter', 'Start\n\n```js\none\ntwob\n```\n\nAfter', 'Start\n\n```js\nc\n```\n\nAfter'],
    ['eof-no-lf', 'Start\n\n```js\n```', 'one\ntwo', 'Start\n\n```js\none\ntwo\n```', 'Start\n\n```js\none\ntwob\n```', 'Start\n\n```js\nc\n```'],
    ['mid-with-lf', 'Start\n\n```js\n```\n\nAfter', 'one\ntwo\n', 'Start\n\n```js\none\ntwo\n```\n\nAfter', 'Start\n\n```js\none\ntwob\n```\n\nAfter', 'Start\n\n```js\nc\n```\n\nAfter'],
    ['eof-with-lf', 'Start\n\n```js\n```', 'one\ntwo\n', 'Start\n\n```js\none\ntwo\n```', 'Start\n\n```js\none\ntwob\n```', 'Start\n\n```js\nc\n```'],
  ]) {
    await page.setViewportSize({ width: 1200, height: 680 });
    await loadAndWaitWidget(page, doc);
    await page.locator('.cm-lp-codeblock-frame pre').click();
    await page.waitForTimeout(150);
    const clicked = await getEditorState(page);
    assert.equal(clicked.dirty, false, `${label}: click-only must not dirty active tab`);
    assert.equal(clicked.text, doc, `${label}: click-only must preserve raw doc`);
    assert.equal(clicked.head, 13, `${label}: click should land at closeLineFrom (13)`);

    // Paste -> verify raw bytes, dirty flag, AND caret at 20 (before final LF / closing fence)
    await pasteText(page, payload);
    await page.waitForTimeout(150);
    const pasted = await getEditorState(page);
    assert.equal(pasted.text, expectedPasted, `${label}: unexpected raw doc after paste:\n${pasted.text}`);
    assert.equal(pasted.dirty, true, `${label}: paste should dirty active tab`);
    assert.equal(pasted.head, 20, `${label}: paste caret must be 20 (before final LF), got ${pasted.head}`);
    assert.equal(pasted.anchor, 20, `${label}: paste anchor must be 20, got ${pasted.anchor}`);

    // Continue typing 'b' without moving caret
    await page.keyboard.type('b');
    await page.waitForTimeout(100);
    const continued = await getEditorState(page);
    assert.equal(continued.text, expectedContinued, `${label}: typing after paste broke fence:\n${continued.text}`);
    assert.equal(continued.head, 21, `${label}: caret after typing b must be 21`);
    await page.keyboard.press('Control+s');
    await page.waitForTimeout(200);
    assert.equal(await page.evaluate(() => window.savedNotes.at(-1)?.content), expectedContinued, `${label}: Ctrl+S payload mismatch`);
    assert.equal((await getEditorState(page)).dirty, false, `${label}: save should clear dirty state`);

    // Fresh paste-only undo/redo cycle + continue typing after redo
    await loadAndWaitWidget(page, doc);
    await page.locator('.cm-lp-codeblock-frame pre').click();
    await page.waitForTimeout(150);
    await pasteText(page, payload);
    await page.waitForTimeout(150);
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(150);
    const undone = await getEditorState(page);
    assert.equal(undone.text, doc, `${label}: undo should restore original doc`);
    assert.equal(undone.head, 13, `${label}: undo should restore caret to 13`);

    await page.keyboard.press('Control+y');
    await page.waitForTimeout(150);
    const redone = await getEditorState(page);
    assert.equal(redone.text, expectedPasted, `${label}: redo should restore pasted doc`);
    assert.equal(redone.head, 20, `${label}: redo caret must be 20, got ${redone.head}`);
    await page.keyboard.type('b');
    await page.waitForTimeout(100);
    await page.keyboard.press('Control+s');
    await page.waitForTimeout(200);
    assert.equal(await page.evaluate(() => window.savedNotes.at(-1)?.content), expectedContinued, `${label}: typing after redo broke fence`);

    // Undo pasted edit then retype 'c' inside fence
    await loadAndWaitWidget(page, doc);
    await page.locator('.cm-lp-codeblock-frame pre').click();
    await page.waitForTimeout(150);
    await pasteText(page, payload);
    await page.waitForTimeout(150);
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(150);
    await page.keyboard.type('c');
    await page.waitForTimeout(100);
    await page.keyboard.press('Control+s');
    await page.waitForTimeout(200);
    assert.equal(await page.evaluate(() => window.savedNotes.at(-1)?.content), expectedRetry, `${label}: undo then type c broke fence`);
  }

  // 8. Empty zero-line fence: type a -> Ctrl+Z -> type b (4 cases including extra redo/undo)
  for (const [label, doc, extraCycle, expected] of [
    ['retry-mid', 'Start 0\n\n```js\n```\n\nAfter', false, 'Start 0\n\n```js\nb\n```\n\nAfter'],
    ['retry-eof', 'Start 1\n\n```js\n```', false, 'Start 1\n\n```js\nb\n```'],
    ['retry-mid-redo-undo', 'Start 2\n\n```js\n```\n\nAfter', true, 'Start 2\n\n```js\nb\n```\n\nAfter'],
    ['retry-eof-redo-undo', 'Start 3\n\n```js\n```', true, 'Start 3\n\n```js\nb\n```'],
  ]) {
    await page.setViewportSize({ width: 1200, height: 680 });
    await loadAndWaitWidget(page, doc);
    await page.locator('.cm-lp-codeblock-frame pre').click();
    await page.waitForTimeout(150);
    assert.equal(await isTabDirty(page), false, `${label}: click-only must not dirty active tab`);
    await page.keyboard.type('a');
    await page.waitForTimeout(100);
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(100);
    if (extraCycle) {
      await page.keyboard.press('Control+y');
      await page.waitForTimeout(100);
      await page.keyboard.press('Control+z');
      await page.waitForTimeout(100);
    }
    const undone = await getEditorState(page);
    if (undone.head !== null) {
      assert.equal(undone.text, doc, `${label}: undo should restore original text`);
      assert.equal(undone.head, 15, `${label}: undo should restore caret to closeLineFrom (15)`);
    }
    await page.keyboard.type('b');
    await page.waitForTimeout(100);
    await page.keyboard.press('Control+s');
    await page.waitForTimeout(200);
    const saved = await page.evaluate(() => window.savedNotes.at(-1)?.content);
    assert.equal(saved, expected, `${label}: retry after undo broke fence:\n${saved}`);
  }

  // 9. Empty zero-line fence: type a -> Ctrl+Z -> Ctrl+Y -> type b (check exact redo caret!)
  for (const [label, doc, expected] of [
    ['redo-mid', 'Start 0\n\n```js\n```\n\nAfter', 'Start 0\n\n```js\nab\n```\n\nAfter'],
    ['redo-eof', 'Start 1\n\n```js\n```', 'Start 1\n\n```js\nab\n```'],
  ]) {
    await page.setViewportSize({ width: 1200, height: 680 });
    await loadAndWaitWidget(page, doc);
    await page.locator('.cm-lp-codeblock-frame pre').click();
    await page.waitForTimeout(150);
    await page.keyboard.type('a');
    await page.waitForTimeout(100);
    const afterA = await getEditorState(page);
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(100);
    await page.keyboard.press('Control+y');
    await page.waitForTimeout(100);
    const afterRedo = await getEditorState(page);
    if (afterRedo.head !== null) {
      assert.equal(afterRedo.text, afterA.text, `${label}: redo should restore text`);
      assert.equal(afterRedo.head, 16, `${label}: redo caret must be 16 (before newline), got ${afterRedo.head}`);
    }
    await page.keyboard.type('b');
    await page.waitForTimeout(100);
    await page.keyboard.press('Control+s');
    await page.waitForTimeout(200);
    const saved = await page.evaluate(() => window.savedNotes.at(-1)?.content);
    assert.equal(saved, expected, `${label}: typing after redo broke fence:\n${saved}`);
  }

  // 10. Unrelated edit outside empty fence stays unaffected
  const unrelatedDoc = 'Start\n\n```js\n```';
  await loadAndWaitWidget(page, unrelatedDoc);
  await page.locator('.cm-lp-codeblock-frame pre').click();
  await page.waitForTimeout(150);
  await page.keyboard.press('Control+Home');
  await page.keyboard.type('X');
  await page.keyboard.press('Control+z');
  await page.keyboard.type('Y');
  await page.keyboard.press('Control+s');
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => window.savedNotes.at(-1)?.content), 'YStart\n\n```js\n```');

  // 11. Drag selection inside <pre> must keep widget collapsed-free and preserve selected text
  await page.setViewportSize({ width: 1200, height: 680 });
  const dragDoc = 'Lead\n\n```js\nconst dragTarget = 42;\n```\n\nTrail';
  await loadAndWaitWidget(page, dragDoc);
  const dragPts = await page.evaluate(() => {
    const code = document.querySelector('.cm-lp-codeblock-frame pre code');
    const r = code.getBoundingClientRect();
    return { x1: r.left + 4, x2: r.left + 120, y: r.top + r.height / 2 };
  });
  await page.mouse.move(dragPts.x1, dragPts.y);
  await page.mouse.down();
  await page.mouse.move(dragPts.x2, dragPts.y, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(150);
  assert.equal(await page.locator('.cm-lp-codeblock-frame pre').count(), 1, 'Dragging inside codeblock should not enter edit mode');
  const selected = await page.evaluate(() => window.getSelection()?.toString() ?? '');
  assert.ok(selected.length > 0, 'Drag selection inside codeblock should keep text selected');
  assert.equal(await isTabDirty(page), false, 'Drag selection must not dirty the note');

  console.log('live_preview_codeblocks_check: PASS');
}).catch((err) => {
  console.error(err);
  process.exit(1);
});
