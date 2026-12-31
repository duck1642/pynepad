const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { withNoteCheckPage } = require('./helpers/noteCheckFixture.cjs');

const OUT = path.resolve(__dirname, '../../tmp/qa-20261231-round2');
fs.mkdirSync(OUT, { recursive: true });

withNoteCheckPage(async ({ page, notePanel }) => {
  page.setDefaultTimeout(5000);
  const panel = notePanel('note.md');
  const modeBtn = (name) => panel.locator('.note-mode-group').getByRole('button', { name, exact: true });
  const doc = [
    '# Wrap Check',
    '',
    'Short prose before `multi word inline code token` and a long token `' + 'a'.repeat(90) + '` right here.',
    '',
    'Here is ==a long highlighted phrase that wraps cleanly across narrow viewport widths without losing rounded ends on each visual fragment== in prose.',
    '',
    '```js',
    'const keepFencedSlice = "' + 'z'.repeat(80) + '";',
    '```',
  ].join('\n');

  await page.evaluate((text) => window.external(text), doc);
  await page.waitForTimeout(200);

  for (const modeName of ['Live', 'Read']) {
    await modeBtn(modeName).click();
    await page.waitForTimeout(200);
    for (const width of [1200, 480]) {
      await page.setViewportSize({ width, height: 640 });
      await page.waitForTimeout(150);
      const info = await page.evaluate((isRead) => {
        const inlineCode = document.querySelector(isRead ? '.note-read p code' : '.cm-lp-inline-code');
        const highlight = document.querySelector(isRead ? '.note-read mark.note-highlight' : '.cm-lp-highlight');
        const fenced = document.querySelector(isRead ? '.note-read pre code' : '.cm-lp-codeblock-scroll code');
        const root = document.querySelector(isRead ? '.note-read' : '.cm-scroller');
        const bdb = (el) => el ? (getComputedStyle(el).boxDecorationBreak || getComputedStyle(el).webkitBoxDecorationBreak) : null;
        return {
          codeBdb: bdb(inlineCode),
          hlBdb: bdb(highlight),
          fencedBdb: bdb(fenced),
          codeRects: inlineCode ? inlineCode.getClientRects().length : 0,
          hlRects: highlight ? highlight.getClientRects().length : 0,
          pageOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
          paneOverflow: root ? root.scrollWidth > root.clientWidth + 1 : false,
        };
      }, modeName === 'Read');
      assert.equal(info.codeBdb, 'clone', `${modeName}@${width}: inline code should clone box decoration`);
      assert.equal(info.hlBdb, 'clone', `${modeName}@${width}: highlight should clone box decoration`);
      assert.notEqual(info.fencedBdb, 'clone', `${modeName}@${width}: fenced code must NOT clone box decoration`);
      assert.equal(info.pageOverflow, false, `${modeName}@${width}: page must not overflow horizontally`);
      if (modeName === 'Read') {
        assert.equal(info.paneOverflow, false, `Read@${width}: note-read must not overflow horizontally`);
      }
      if (width === 480) {
        await page.screenshot({ path: path.join(OUT, `21-28-${modeName.toLowerCase()}-480-dark.png`) });
      }
    }
  }
  await page.evaluate(() => { document.documentElement.dataset.theme = 'warm-paper'; });
  await page.waitForTimeout(120);
  await page.screenshot({ path: path.join(OUT, '21-28-read-480-light.png') });
  console.log('inline_wrap_check: PASS');
}).catch((err) => {
  console.error(err);
  process.exit(1);
});
