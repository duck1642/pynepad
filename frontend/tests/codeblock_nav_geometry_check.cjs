const assert = require('node:assert/strict');
const { withNoteCheckPage } = require('./helpers/noteCheckFixture.cjs');

async function getViewInfo(page) {
  return page.evaluate(() => {
    const content = document.querySelector('.cm-content');
    const view = content?.cmTile?.root?.view ?? content?.cmView?.view ?? content?.cmTile?.view;
    if (!view) throw new Error('CodeMirror EditorView not found');
    const sel = view.state.selection.main;
    const headLine = view.state.doc.lineAt(sel.head);
    const cur = document.querySelector('.cm-cursor-primary')?.getBoundingClientRect() ?? null;
    const coords = view.coordsAtPos(sel.head);
    const domAt = view.domAtPos(sel.head);
    const lineEl = (domAt.node.nodeType === 1 ? domAt.node : domAt.node.parentElement)?.closest('.cm-line') ?? null;
    const cs = lineEl ? getComputedStyle(lineEl) : null;
    const beforeCs = lineEl ? getComputedStyle(lineEl, '::before') : null;
    return {
      doc: view.state.doc.toString(),
      anchor: sel.anchor,
      head: sel.head,
      lineNumber: headLine.number,
      lineText: headLine.text,
      lineFrom: headLine.from,
      lineTo: headLine.to,
      cur: cur ? { x: cur.left, y: cur.top, h: cur.height } : null,
      coords: coords ? { x: coords.left, y: coords.top, h: coords.bottom - coords.top } : null,
      cls: lineEl?.className ?? '',
      style: cs ? {
        fontFamily: cs.fontFamily,
        fontSize: cs.fontSize,
        lineHeight: cs.lineHeight,
        padding: cs.padding,
        borderTopWidth: cs.borderTopWidth,
        borderLeftWidth: cs.borderLeftWidth,
      } : null,
      beforeBorderTop: beforeCs?.borderTopWidth ?? '',
    };
  });
}

async function setDocAndCursor(page, text, pos) {
  // Ensure clean state so window.external auto-reloads immediately
  const isDirty = await page.evaluate(() => {
    const tab = document.querySelector('.document-tab.active');
    return Boolean(tab?.classList.contains('dirty') || tab?.querySelector('.tab-dirty-indicator'));
  });
  if (isDirty) {
    await page.keyboard.press('Control+s');
    await page.waitForTimeout(150);
  }
  await page.evaluate((next) => window.external(next), text);
  await page.waitForFunction(
    (expected) => {
      const content = document.querySelector('.cm-content');
      const view = content?.cmTile?.root?.view ?? content?.cmView?.view ?? content?.cmTile?.view;
      return view && view.state.doc.toString() === expected;
    },
    text,
    { timeout: 3000 },
  );
  await page.evaluate((cursorPos) => {
    const content = document.querySelector('.cm-content');
    const view = content?.cmTile?.root?.view ?? content?.cmView?.view ?? content?.cmTile?.view;
    view.focus();
    view.dispatch({ selection: { anchor: cursorPos } });
  }, pos);
  await page.waitForTimeout(120);
}

withNoteCheckPage(async ({ page, notePanel }) => {
  page.setDefaultTimeout(5000);
  await page.setViewportSize({ width: 1200, height: 680 });
  const panel = notePanel('note.md');
  await panel.locator('.note-mode-group').getByRole('button', { name: 'Live', exact: true }).click();
  await page.waitForTimeout(150);

  // =========================================================================
  // #18a: Typing the 3rd opening backtick keeps caret Y, height, and line box steady
  // =========================================================================
  for (const [label, initialDoc, cursorPos] of [
    ['after-para', 'Intro\n', 6],
    ['doc-start', '', 0],
  ]) {
    await setDocAndCursor(page, initialDoc, cursorPos);
    await page.keyboard.type('`');
    await page.waitForTimeout(60);
    await page.keyboard.type('`');
    await page.waitForTimeout(80);
    const before = await getViewInfo(page);

    await page.keyboard.type('`');
    await page.waitForTimeout(120);
    const after = await getViewInfo(page);

    assert.ok(after.cls.includes('cm-lp-codeblock-start'), `${label}: expected cm-lp-codeblock-start, got ${after.cls}`);
    assert.ok(before.cur && after.cur, `${label}: missing cursor rect`);

    const dy = after.cur.y - before.cur.y;
    const dh = after.cur.h - before.cur.h;
    const dx = after.cur.x - before.cur.x;

    console.log(`#18a ${label}: dx=${dx.toFixed(2)} dy=${dy.toFixed(2)} dh=${dh.toFixed(2)} h=${before.cur.h.toFixed(1)}->${after.cur.h.toFixed(1)} cls=${after.cls}`);

    assert.ok(Math.abs(dy) <= 0.5, `${label}: caret Y shifted on 3rd backtick: dy=${dy} (${before.cur.y} -> ${after.cur.y})`);
    assert.ok(Math.abs(dh) <= 0.5, `${label}: caret height shifted on 3rd backtick: dh=${dh} (${before.cur.h} -> ${after.cur.h})`);
    assert.ok(dx > 0 && dx < 12, `${label}: unexpected caret X jump on 3rd backtick: dx=${dx}`);
    assert.equal(after.style.fontFamily, before.style.fontFamily, `${label}: opening fence font-family changed`);
    assert.equal(after.style.fontSize, before.style.fontSize, `${label}: opening fence font-size changed`);
    assert.equal(after.style.lineHeight, before.style.lineHeight, `${label}: opening fence line-height changed`);
    assert.equal(after.style.padding, before.style.padding, `${label}: opening fence padding changed`);
    assert.equal(after.style.borderTopWidth, '0px', `${label}: opening fence layout borderTopWidth should remain 0px`);
    assert.equal(after.beforeBorderTop, '1px', `${label}: opening fence visual ::before border should be 1px`);
  }

  // =========================================================================
  // Passive card design remains intact
  // =========================================================================
  const midDoc = 'Hello\n```\na\n```\n\nTail';
  await setDocAndCursor(page, midDoc, 5); // line 1 "Hello", offset 5
  await page.locator('.cm-lp-codeblock-frame').first().waitFor({ state: 'visible' });
  const cardMetrics = await page.evaluate(() => {
    const frame = document.querySelector('.cm-lp-codeblock-frame');
    const pre = frame?.querySelector('pre.cm-lp-codeblock.cm-lp-codeblock-scroll');
    const header = frame?.querySelector('.cm-lp-code-header');
    const copyBtn = frame?.querySelector('.cm-lp-code-copy');
    const wrapBtn = frame?.querySelector('.cm-lp-code-wrap');
    const fcs = frame ? getComputedStyle(frame) : null;
    const pcs = pre ? getComputedStyle(pre) : null;
    return {
      hasHeader: Boolean(header),
      hasCopy: Boolean(copyBtn),
      hasWrap: Boolean(wrapBtn),
      frameBorderTop: fcs?.borderTopWidth,
      frameRadius: fcs?.borderTopLeftRadius,
      preFontFamily: pcs?.fontFamily,
      preFontSize: pcs?.fontSize,
    };
  });
  assert.equal(cardMetrics.hasHeader, true, 'Passive card header missing');
  assert.equal(cardMetrics.hasCopy, true, 'Passive card copy button missing');
  assert.equal(cardMetrics.hasWrap, true, 'Passive card wrap button missing');
  assert.equal(cardMetrics.frameBorderTop, '1px', 'Passive card border missing');
  assert.equal(cardMetrics.frameRadius, '8px', 'Passive card border-radius changed');
  assert.ok(/mono|consolas|cascadia|courier/i.test(cardMetrics.preFontFamily ?? ''), `Passive code font changed: ${cardMetrics.preFontFamily}`);

  // =========================================================================
  // #18b: ArrowDown / ArrowUp enter passive codeblock cleanly
  // =========================================================================
  // 1. Mid-doc single-line body: Hello\n```\na\n```\n\nTail
  await setDocAndCursor(page, midDoc, 5);
  await page.locator('.cm-lp-codeblock-frame').first().waitFor({ state: 'visible' });
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(80);
  const d1 = await getViewInfo(page);
  console.log(`#18b mid ArrowDown: line=${d1.lineNumber} text=${JSON.stringify(d1.lineText)} head=${d1.head}`);
  assert.equal(d1.lineNumber, 3, `Expected ArrowDown to enter first body line (3), got line ${d1.lineNumber}`);
  assert.equal(d1.lineText, 'a');

  // ArrowUp from line 3 -> line 2 (opening fence) -> line 1 (Hello)
  await page.keyboard.press('ArrowUp');
  await page.waitForTimeout(60);
  const u1 = await getViewInfo(page);
  assert.equal(u1.lineNumber, 2, `Expected ArrowUp from body to line 2, got ${u1.lineNumber}`);
  await page.keyboard.press('ArrowUp');
  await page.waitForTimeout(80);
  const u2 = await getViewInfo(page);
  assert.equal(u2.lineNumber, 1, `Expected ArrowUp from open fence to line 1, got ${u2.lineNumber}`);

  // ArrowDown again after widget collapsed back to passive
  await page.locator('.cm-lp-codeblock-frame').first().waitFor({ state: 'visible' });
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(80);
  const d2 = await getViewInfo(page);
  assert.equal(d2.lineNumber, 3, `Expected second ArrowDown to re-enter line 3, got ${d2.lineNumber}`);

  // 2. Multi-line codeblock: ArrowDown -> first body line, ArrowUp from below -> last body line
  const multiDoc = 'Hello\n```\nfirst\nsecond\n```\n\nTail';
  await setDocAndCursor(page, multiDoc, 5);
  await page.locator('.cm-lp-codeblock-frame').first().waitFor({ state: 'visible' });
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(80);
  const md = await getViewInfo(page);
  assert.equal(md.lineNumber, 3, `Expected ArrowDown into multi-line block to land on line 3, got ${md.lineNumber}`);
  assert.equal(md.lineText, 'first');

  const belowLineFrom = multiDoc.indexOf('\n\nTail') + 1;
  await setDocAndCursor(page, multiDoc, belowLineFrom);
  await page.locator('.cm-lp-codeblock-frame').first().waitFor({ state: 'visible' });
  await page.keyboard.press('ArrowUp');
  await page.waitForTimeout(80);
  const mu = await getViewInfo(page);
  console.log(`#18b multi ArrowUp: line=${mu.lineNumber} text=${JSON.stringify(mu.lineText)} head=${mu.head}`);
  assert.equal(mu.lineNumber, 4, `Expected ArrowUp into multi-line block to land on line 4 (last body line), got ${mu.lineNumber}`);
  assert.equal(mu.lineText, 'second');

  // 3. Shift+ArrowDown / Shift+ArrowUp selection
  await setDocAndCursor(page, multiDoc, 5);
  await page.locator('.cm-lp-codeblock-frame').first().waitFor({ state: 'visible' });
  await page.keyboard.press('Shift+ArrowDown');
  await page.waitForTimeout(80);
  const sd = await getViewInfo(page);
  console.log(`#18b Shift+ArrowDown: anchor=${sd.anchor} head=${sd.head} line=${sd.lineNumber}`);
  assert.equal(sd.anchor, 5, 'Shift+ArrowDown should preserve anchor at 5');
  assert.equal(sd.lineNumber, 3, `Shift+ArrowDown should move head to line 3, got ${sd.lineNumber}`);
  assert.ok(sd.head > sd.anchor, 'Shift+ArrowDown should create forward selection');

  await setDocAndCursor(page, multiDoc, belowLineFrom);
  await page.locator('.cm-lp-codeblock-frame').first().waitFor({ state: 'visible' });
  await page.keyboard.press('Shift+ArrowUp');
  await page.waitForTimeout(80);
  const su = await getViewInfo(page);
  console.log(`#18b Shift+ArrowUp: anchor=${su.anchor} head=${su.head} line=${su.lineNumber}`);
  assert.equal(su.anchor, belowLineFrom, 'Shift+ArrowUp should preserve anchor on line below');
  assert.equal(su.lineNumber, 4, `Shift+ArrowUp should move head to line 4, got ${su.lineNumber}`);
  assert.ok(su.head < su.anchor, 'Shift+ArrowUp should create backward selection');

  // 4. Empty codeblock: ArrowDown enters empty body & typing inserts inside fence
  const emptyDoc = 'Hello\n```\n```\n\nTail';
  await setDocAndCursor(page, emptyDoc, 5);
  await page.locator('.cm-lp-codeblock-frame').first().waitFor({ state: 'visible' });
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(80);
  const ed = await getViewInfo(page);
  console.log(`#18b empty ArrowDown: line=${ed.lineNumber} head=${ed.head}`);
  assert.equal(ed.head, 10, `Expected empty fence ArrowDown head at closeLineFrom (10), got ${ed.head}`);
  await page.keyboard.type('x');
  await page.waitForTimeout(80);
  const afterType = await getViewInfo(page);
  assert.equal(afterType.doc, 'Hello\n```\nx\n```\n\nTail', `Typing inside empty fence broke it: ${JSON.stringify(afterType.doc)}`);

  // 5. Empty codeblock: ArrowUp from line below enters empty body
  const emptyBelowFrom = emptyDoc.indexOf('\n\nTail') + 1;
  await setDocAndCursor(page, emptyDoc, emptyBelowFrom);
  await page.locator('.cm-lp-codeblock-frame').first().waitFor({ state: 'visible' });
  await page.keyboard.press('ArrowUp');
  await page.waitForTimeout(80);
  const eu = await getViewInfo(page);
  console.log(`#18b empty ArrowUp: line=${eu.lineNumber} head=${eu.head}`);
  assert.equal(eu.head, 10, `Expected empty fence ArrowUp head at closeLineFrom (10), got ${eu.head}`);

  // 6. EOF codeblock: ArrowDown from line above enters first body line (not EOF closing fence)
  const eofDoc = 'Hello\n```\na\n```';
  await setDocAndCursor(page, eofDoc, 5);
  await page.locator('.cm-lp-codeblock-frame').first().waitFor({ state: 'visible' });
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(80);
  const eofd = await getViewInfo(page);
  console.log(`#18b EOF ArrowDown: line=${eofd.lineNumber} text=${JSON.stringify(eofd.lineText)} head=${eofd.head}`);
  assert.equal(eofd.lineNumber, 3, `Expected EOF ArrowDown to enter line 3 (a), got ${eofd.lineNumber}`);
  assert.equal(eofd.lineText, 'a');

  console.log('codeblock_nav_geometry_check: PASS');
}).catch((err) => {
  console.error(err);
  process.exit(1);
});
