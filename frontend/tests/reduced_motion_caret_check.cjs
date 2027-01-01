const assert = require('node:assert/strict');
const { withLivePreviewPage } = require('./helpers/livePreviewFixture.cjs');

async function measureCaretVsRange(page) {
  return page.evaluate(() => {
    const editor = document.querySelector('.note-panel:not(.inactive) .cm-editor');
    if (!editor) return { error: 'no editor' };
    const cursor = editor.querySelector('.cm-cursor-primary, .cm-cursor');
    if (!cursor) return { error: 'no cursor' };
    const activeLine = editor.querySelector('.cm-line.cm-activeLine');
    if (!activeLine) return { error: 'no activeLine' };

    const cursorRect = cursor.getBoundingClientRect();
    const walker = document.createTreeWalker(activeLine, NodeFilter.SHOW_TEXT);
    let lastText = null;
    while (walker.nextNode()) lastText = walker.currentNode;
    if (!lastText) return { error: 'no text node in activeLine' };

    const range = document.createRange();
    range.setStart(lastText, lastText.length);
    range.setEnd(lastText, lastText.length);
    const rects = range.getClientRects();
    const refRect = rects.length > 0 ? rects[rects.length - 1] : range.getBoundingClientRect();
    return {
      lineText: activeLine.textContent || '',
      dx: +(cursorRect.left - refRect.right).toFixed(3),
      dtop: +(cursorRect.top - refRect.top).toFixed(3),
      cursorLeft: +cursorRect.left.toFixed(3),
      cursorTop: +cursorRect.top.toFixed(3),
      refRight: +refRect.right.toFixed(3),
      refTop: +refRect.top.toFixed(3),
      lineClass: activeLine.className,
    };
  });
}

async function waitFrames(page, count) {
  await page.evaluate(
    (n) => new Promise((resolve) => {
      let left = n;
      const tick = () => {
        if (--left <= 0) resolve();
        else requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }),
    count,
  );
}

async function runMode(reducedMotion) {
  const failures = [];
  const log = [];
  await withLivePreviewPage(async ({ page }) => {
    await page.emulateMedia({ reducedMotion });
    const panel = page.locator('.note-panel[data-note-path="live.md"]');
    const content = panel.locator('.cm-content');
    await content.waitFor();

    // Clear doc and focus editor via keyboard
    await content.click();
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Backspace');
    await waitFrames(page, 3);

    const cases = [
      {
        name: 'setext-dash-3',
        setup: 'Paragraph',
        newline: true,
        type: '---',
      },
      {
        name: 'setext-eq-3',
        setup: 'Paragraph',
        newline: true,
        type: '===',
      },
      {
        name: 'atx-h1',
        setup: '',
        newline: false,
        type: '# ',
      },
      {
        name: 'atx-h2',
        setup: '',
        newline: false,
        type: '## ',
      },
      {
        name: 'atx-h3',
        setup: '',
        newline: false,
        type: '### ',
      },
      {
        name: 'fenced-backticks-3',
        setup: '',
        newline: false,
        type: '```',
      },
    ];

    for (const c of cases) {
      await page.keyboard.press('Control+a');
      await page.keyboard.press('Backspace');
      await waitFrames(page, 2);
      if (c.setup) await page.keyboard.type(c.setup);
      if (c.newline) await page.keyboard.press('Enter');
      await waitFrames(page, 2);
      await page.keyboard.type(c.type);

      // Measure at 3rd animation frame and after 500ms without moving selection
      await waitFrames(page, 3);
      const at3 = await measureCaretVsRange(page);
      await page.waitForTimeout(500);
      const at500 = await measureCaretVsRange(page);

      log.push({ case: c.name, at3, at500 });
      for (const [label, m] of [['3f', at3], ['500ms', at500]]) {
        if (m.error) {
          failures.push(`${reducedMotion} ${c.name} @${label}: measure error: ${m.error}`);
          continue;
        }
        if (Math.abs(m.dx) > 2 || Math.abs(m.dtop) > 2) {
          failures.push(`${reducedMotion} ${c.name} @${label}: dx=${m.dx} dtop=${m.dtop} (cursor=${m.cursorLeft},${m.cursorTop} ref=${m.refRight},${m.refTop})`);
        }
      }
    }

    // Also test Backspace back out of H1 and Enter
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Backspace');
    await page.keyboard.type('# Hello');
    await waitFrames(page, 2);
    await page.keyboard.press('Enter');
    await waitFrames(page, 3);
    const afterEnter = await measureCaretVsRange(page);
    await page.waitForTimeout(500);
    const afterEnter500 = await measureCaretVsRange(page);
    for (const [label, m] of [['3f', afterEnter], ['500ms', afterEnter500]]) {
      if (m.error === 'no text node in activeLine') continue; // empty line after Enter has no text node
      if (m.error) {
        failures.push(`${reducedMotion} enter-after-h1 @${label}: ${m.error}`);
        continue;
      }
      if (Math.abs(m.dx) > 2 || Math.abs(m.dtop) > 2) {
        failures.push(`${reducedMotion} enter-after-h1 @${label}: dx=${m.dx} dtop=${m.dtop}`);
      }
    }

    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
    await waitFrames(page, 3);
    const afterBs = await measureCaretVsRange(page);
    await page.waitForTimeout(500);
    const afterBs500 = await measureCaretVsRange(page);
    for (const [label, m] of [['3f', afterBs], ['500ms', afterBs500]]) {
      if (m.error) {
        failures.push(`${reducedMotion} backspace-h1 @${label}: measure error: ${m.error}`);
        continue;
      }
      if (Math.abs(m.dx) > 2 || Math.abs(m.dtop) > 2) {
        failures.push(`${reducedMotion} backspace-h1 @${label}: dx=${m.dx} dtop=${m.dtop}`);
      }
    }
  });
  return { reducedMotion, failures, log };
}

(async () => {
  const results = [];
  for (const mode of ['reduce', 'no-preference']) {
    results.push(await runMode(mode));
  }
  for (const r of results) {
    console.log(`=== reducedMotion: ${r.reducedMotion} ===`);
    for (const entry of r.log) {
      console.log(`  ${entry.case}: 3f(dx=${entry.at3.dx}, dtop=${entry.at3.dtop}) 500ms(dx=${entry.at500.dx}, dtop=${entry.at500.dtop})`);
    }
    if (r.failures.length) {
      console.log('  FAILURES:');
      for (const f of r.failures) console.log(`    ${f}`);
    }
  }
  const allFailures = results.flatMap((r) => r.failures);
  assert.equal(allFailures.length, 0, `Caret drift detected:\n${allFailures.join('\n')}`);
  console.log('reduced_motion_caret_check passed (reduce + no-preference)');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
