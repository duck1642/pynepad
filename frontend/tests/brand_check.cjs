const assert = require('node:assert/strict');
const fs = require('node:fs');
const { withNoteCheckPage } = require('./helpers/noteCheckFixture.cjs');

(async () => {
  assert.equal(fs.readFileSync('public/favicon.svg', 'utf8'), fs.readFileSync('logo_ideas/icon-green.svg', 'utf8'));
  await withNoteCheckPage(async ({ page }) => {
    const empty = page.locator('.document-host > .empty-state .empty-editor');
    assert.equal(await page.locator('.top-bar-brand, .top-bar [aria-label="pynepad"]').count(), 0);
    assert.equal(await empty.count(), 0);
    await page.getByRole('button', { name: 'Close note.md', exact: true }).click();
    await empty.waitFor();
    const logo = fs.readFileSync('logo_ideas/pynepad-logo.svg', 'utf8');
    assert.equal(await empty.locator('path').getAttribute('d'), logo.match(/<path d="([^"]+)"/)[1]);
    assert.deepEqual(await empty.locator('dt').allTextContents(), ['Quick search', 'Command palette', 'Search in files']);
    assert.deepEqual(await empty.locator('dd').allTextContents(), ['CtrlP', 'CtrlShiftP', 'CtrlShiftF']);
    await page.mouse.move(400, 680);
    for (const [width, theme] of [[1280, 'warm-charcoal'], [600, 'warm-paper']]) {
      await page.setViewportSize({ width, height: 720 });
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      await page.waitForTimeout(250);
      const boxes = await page.evaluate(() => {
        const left = document.querySelector('.menu-sidebar-toggle').getBoundingClientRect();
        const center = document.querySelector('.top-bar-center').getBoundingClientRect();
        const content = document.querySelector('.empty-editor');
        return { left: [left.right, left.bottom], center: [center.left, center.top], overflow: content.scrollWidth > content.clientWidth };
      });
      assert.ok(boxes.left[0] <= boxes.center[0] || boxes.left[1] <= boxes.center[1], JSON.stringify(boxes));
      assert.equal(boxes.overflow, false);
      await page.screenshot({ path: '../tmp/empty-editor-' + width + '.png' });
    }
    await page.getByRole('button', { name: 'note.md', exact: true }).click();
    await empty.waitFor({ state: 'detached' });
  });
  console.log('empty editor and responsive branding checks passed');
})().catch(error => { console.error(error); process.exit(1); });
