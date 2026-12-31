const assert = require('node:assert/strict');
const { withNoteCheckPage } = require('./helpers/noteCheckFixture.cjs');

withNoteCheckPage(async ({ page }) => {
  page.setDefaultTimeout(5000);
  await page.setViewportSize({ width: 1150, height: 740 });

  // 1. Open Settings via Ctrl+, from editor -> focus lands on .settings-search
  const editor = page.locator('.cm-content').first();
  await editor.click();
  assert.equal(await editor.evaluate((el) => document.activeElement === el || el.contains(document.activeElement)), true);

  await page.keyboard.press('Control+,');
  await page.locator('.settings-modal').waitFor({ state: 'visible' });
  await page.waitForTimeout(100);
  assert.equal(
    await page.locator('.settings-search').evaluate((el) => el === document.activeElement),
    true,
    'Opening Settings with Ctrl+, should focus Filter settings input',
  );

  // 2. Tab moves forward inside the modal, Shift+Tab returns to search input
  await page.keyboard.press('Tab');
  assert.equal(
    await page.evaluate(() => Boolean(document.activeElement?.closest('.settings-modal'))),
    true,
    'Tab from search input should stay inside Settings modal',
  );
  await page.keyboard.press('Shift+Tab');
  assert.equal(
    await page.locator('.settings-search').evaluate((el) => el === document.activeElement),
    true,
    'Shift+Tab should return focus to Filter settings input',
  );

  // 3. Existing scroll guarantee remains intact
  await page.locator('.settings-scope-tab').last().click();
  await page.waitForTimeout(150);
  await page.locator('.settings-toc-item').filter({ hasText: 'Search prefixes' }).first().click();
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => document.querySelector('.settings-modal')?.scrollTop ?? -1), 0);

  // Measure the text itself, since a stretched flex item can hide a large gap.
  const footer = page.locator('.shortcuts-table-footer');
  for (const width of [1150, 480]) {
    await page.setViewportSize({ width, height: 740 });
    await footer.evaluate(el => el.scrollIntoView({ block: 'center' }));
    const gap = await footer.evaluate(el => {
      const text = document.createRange();
      text.selectNodeContents(el.querySelector('.setting-desc'));
      return el.querySelector('button').getBoundingClientRect().top - text.getBoundingClientRect().bottom;
    });
    assert.ok(gap >= 6 && gap <= 16, `Reset button gap at ${width}px: ${gap}`);
  }
  await page.setViewportSize({ width: 1150, height: 740 });

  // 4. Escape closes Settings and restores editor focus
  await page.keyboard.press('Escape');
  await page.locator('.settings-modal').waitFor({ state: 'detached' });
  await page.waitForTimeout(100);
  assert.equal(
    await editor.evaluate((el) => document.activeElement === el || el.contains(document.activeElement)),
    true,
    'Closing Settings with Escape should restore editor focus',
  );

  // 5. Keyboard reopening works cleanly
  await page.keyboard.press('Control+,');
  await page.locator('.settings-modal').waitFor({ state: 'visible' });
  await page.waitForTimeout(100);
  assert.equal(
    await page.locator('.settings-search').evaluate((el) => el === document.activeElement),
    true,
    'Reopening Settings with Ctrl+, should focus Filter settings input again',
  );
  await page.keyboard.press('Escape');
  await page.locator('.settings-modal').waitFor({ state: 'detached' });
  await page.waitForTimeout(100);
  assert.equal(
    await editor.evaluate((el) => document.activeElement === el || el.contains(document.activeElement)),
    true,
  );

  // 6. Opening from left-ribbon Settings menu restores focus to its summary trigger
  const gearSummary = page.locator('.settings-menu > summary');
  await gearSummary.click();
  await page.getByRole('button', { name: 'Open Settings', exact: true }).click();
  await page.locator('.settings-modal').waitFor({ state: 'visible' });
  await page.waitForTimeout(100);
  assert.equal(await page.locator('.settings-search').evaluate((el) => el === document.activeElement), true);
  await page.keyboard.press('Escape');
  await page.locator('.settings-modal').waitFor({ state: 'detached' });
  await page.waitForTimeout(100);
  assert.equal(
    await gearSummary.evaluate((el) => el === document.activeElement),
    true,
    'Closing Settings opened from gear menu should restore focus to gear trigger',
  );

  // 7. Opening from TopBar File menu restores focus to File summary
  const fileSummary = page.locator('.top-bar-left > details > summary').filter({ hasText: 'File' });
  await fileSummary.click();
  await page.locator('.app-menu-content').getByRole('button', { name: /^Settings\.\.\./ }).click();
  await page.locator('.settings-modal').waitFor({ state: 'visible' });
  await page.waitForTimeout(100);
  assert.equal(await page.locator('.settings-search').evaluate((el) => el === document.activeElement), true);
  await page.keyboard.press('Escape');
  await page.locator('.settings-modal').waitFor({ state: 'detached' });
  await page.waitForTimeout(100);
  assert.equal(
    await fileSummary.evaluate((el) => el === document.activeElement),
    true,
    'Closing Settings opened from File menu should restore focus to File trigger',
  );

  console.log('settings_focus_check: PASS');
}).catch((err) => {
  console.error(err);
  process.exit(1);
});
