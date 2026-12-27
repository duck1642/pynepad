const assert = require('node:assert/strict');
const { withNoteCheckPage } = require('./helpers/noteCheckFixture.cjs');

(async () => {
  await withNoteCheckPage(async ({ page, notePanel }) => {
    await page.evaluate(() => window.external('# Apple\n\napple pear ap**ple**'));
    await page.waitForFunction(() => document.querySelector('.cm-content')?.textContent.includes('pear'));
    const panel = notePanel('note.md');
    for (const mode of ['Source', 'Live', 'Read']) {
      await panel.locator('.note-mode-group').getByRole('button', { name: mode, exact: true }).click();
      const surface = mode === 'Read' ? panel.locator('.note-read') : panel.locator('.cm-content');
      if (mode !== 'Read') await surface.focus();
      await page.keyboard.press('Control+f');
      const input = mode === 'Read' ? panel.getByRole('textbox', { name: 'Find in note' }) : panel.locator('.cm-search input[name="search"]');
      await input.waitFor();
      assert.equal(await input.evaluate(el => el === document.activeElement), true);
      const counter = panel.locator(mode === 'Read' ? '.read-search [role=status]' : '.cm-search-count');
      await input.fill('apple');
      await page.waitForFunction(([el, count]) => el?.textContent?.includes('of ' + count), [await counter.elementHandle(), mode === 'Read' ? 3 : 2]);
      await page.keyboard.press('Enter');
      await page.waitForTimeout(100);
      assert.match(await counter.innerText(), mode === 'Read' ? /[123] of 3/ : /[12] of 2/);
      await input.fill('missing');
      await page.waitForFunction(el => el?.textContent === '0 results', await counter.elementHandle());
      await page.keyboard.press('Escape');
      assert.equal(await input.count(), 0);
      assert.equal(await surface.evaluate(el => el === document.activeElement || el.contains(document.activeElement)), true);
      assert.equal(await page.evaluate(() => window.disk()), '# Apple\n\napple pear ap**ple**');
    }
    await panel.getByRole('button', { name: 'Read', exact: true }).focus();
    await page.keyboard.press('Control+Alt+f');
    assert.equal(await panel.locator('.read-search').count(), 0);
    await page.keyboard.press('Control+Shift+f');
    assert.equal(await panel.locator('.read-search').count(), 0);
    await page.keyboard.press('Escape');
    await panel.getByRole('button', { name: 'Read', exact: true }).focus();
    await page.keyboard.press('Control+f');
    const readFind = panel.getByRole('textbox', { name: 'Find in note' });
    await readFind.waitFor();
    await readFind.fill('apple');
    await panel.getByRole('button', { name: 'Read', exact: true }).focus();
    await page.keyboard.press('Control+f');
    assert.equal(await readFind.evaluate(el => el === document.activeElement), true);
    await panel.getByRole('button', { name: 'Source', exact: true }).click();
    assert.equal(await page.evaluate(() => CSS.highlights?.has('pynepad-read-search') ?? false), false);
    await panel.getByRole('button', { name: 'Read', exact: true }).click();
    assert.equal(await panel.locator('.read-search').count(), 0);
    const unrelated = page.locator('.cmd-search-input');
    await unrelated.focus();
    await page.evaluate(() => {
      window.findWasPrevented = null;
      window.addEventListener('keydown', event => {
        if (event.key.toLowerCase() === 'f' && event.ctrlKey) window.findWasPrevented = event.defaultPrevented;
      });
    });
    await page.keyboard.press('Control+f');
    assert.equal(await page.evaluate(() => window.findWasPrevented), false);
    assert.equal(await panel.locator('.read-search').count(), 0);
  });
  await withNoteCheckPage(async ({ page, notePanel }) => {
    const panel = notePanel('note.md');
    await page.evaluate(() => window.external('word '.repeat(5000)));
    await page.waitForFunction(() => document.querySelector('.cm-content')?.textContent?.includes('word word'));
    await panel.getByRole('button', { name: 'Read', exact: true }).click();
    await page.keyboard.press('Control+f');
    await panel.getByRole('textbox', { name: 'Find in note' }).fill('word');
    await page.waitForFunction(() => document.querySelector('.read-search [role=status]')?.textContent?.includes('of 5000'));
    assert.equal(await page.evaluate(() => CSS.highlights.get('pynepad-read-search')?.size), 5000);
    await panel.getByRole('button', { name: 'Source', exact: true }).click();
    assert.equal(await page.evaluate(() => CSS.highlights.has('pynepad-read-search')), false);
    assert.equal(await panel.locator('.read-search').count(), 0);
  });
  console.log('note find checks passed');
})().catch(error => { console.error(error); process.exit(1); });
