const assert = require('node:assert/strict');
const fs = require('node:fs');
const { withNoteCheckPage } = require('./helpers/noteCheckFixture.cjs');

(async () => {
  await withNoteCheckPage(async ({ page }) => {
    const expected = fs.readFileSync('logo_ideas/pynepad-logo.svg', 'utf8');
    const paths = expected.match(/<path d="([^"]+)"/g);
    const brand = page.locator('.top-bar-brand');
    assert.equal(await brand.getAttribute('aria-label'), 'pynepad');
    assert.equal(await brand.locator('path').count(), paths.length);
    const reference = await page.evaluate((svg) => {
      const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
      return [...doc.querySelectorAll('path')].map(path => path.getAttribute('d'));
    }, expected);
    assert.deepEqual(await brand.locator('path').evaluateAll(items => items.map(item => item.getAttribute('d'))), reference);
    assert.equal(await brand.locator('svg').getAttribute('fill'), 'currentColor');
    assert.ok((await page.locator('link[rel="icon"]').getAttribute('href')).includes('favicon.svg'));
    for (const [width, theme] of [[1280, 'warm-charcoal'], [600, 'warm-paper']]) {
      await page.setViewportSize({ width, height: 720 });
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      await page.waitForTimeout(250);
      const boxes = await page.evaluate(() => {
        const brand = document.querySelector('.top-bar-brand').getBoundingClientRect();
        const left = document.querySelector('.menu-sidebar-toggle').getBoundingClientRect();
        const center = document.querySelector('.top-bar-center').getBoundingClientRect();
        return { brand: [brand.left, brand.right], left: [left.left, left.right, left.bottom], center: [center.left, center.right, center.top] };
      });
      assert.ok(boxes.brand[1] <= boxes.left[0] && (boxes.left[1] <= boxes.center[0] || boxes.left[2] <= boxes.center[2]), JSON.stringify(boxes));
      await page.screenshot({ path: '../tmp/brand-' + width + '.png' });
    }
  });
  console.log('approved brand and responsive layout checks passed');
})().catch(error => { console.error(error); process.exit(1); });
