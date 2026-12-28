const assert = require('node:assert/strict');
const { withNoteCheckPage } = require('./helpers/noteCheckFixture.cjs');

withNoteCheckPage(async ({ page, notePanel }) => {
  page.setDefaultTimeout(5000);
  await page.evaluate(() => {
    window.preferenceCalls = [];
    window.pywebview.api.set_editor_preference = async (key, value) => {
      window.preferenceCalls.push([key, value]);
    };
  });
  const panel = notePanel('note.md');
  const toggle = panel.locator('.pyne-find-replace-toggle');
  const changePreference = async enabled => {
    await page.keyboard.press('Control+,');
    await page.getByRole('tab', { name: 'Application', exact: true }).click();
    const field = page.getByRole('checkbox', { name: 'Replace in Find', exact: true });
    assert.equal(await field.isChecked(), !enabled);
    await field.setChecked(enabled);
    await page.getByRole('button', { name: 'Close Settings', exact: true }).click();
  };
  await panel.locator('.cm-content').focus();
  await page.keyboard.press('Control+f');
  await toggle.click();
  const row = panel.locator('.pyne-find-replace-row');
  await row.waitFor();
  await changePreference(false);
  await row.waitFor({ state: 'hidden' });
  await panel.locator('.cm-content').focus();
  await page.keyboard.press('Control+f');
  await panel.locator('.cm-search input[name="search"]').fill('Initial');
  await toggle.waitFor({ state: 'hidden' });
  assert.equal(await row.isVisible(), false);
  await page.setViewportSize({ width: 320, height: 700 });
  await panel.locator('.pyne-find-more-toggle').click();
  await panel.locator('.pyne-find-more-menu').waitFor();
  assert.equal(await panel.locator('.pyne-find-menu-replace-toggle').isVisible(), false);
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1280, height: 760 });
  await changePreference(true);
  await panel.locator('.cm-content').focus();
  await page.keyboard.press('Control+f');
  await toggle.waitFor();
  assert.equal(await toggle.getAttribute('aria-label'), 'Show replace');
  await toggle.click();
  await row.waitFor();
  assert.deepEqual(await page.evaluate(() => window.preferenceCalls), [['find_replace', false], ['find_replace', true]]);
  console.log('Application Replace preference updates a live editor');
}).catch(error => { console.error(error); process.exitCode = 1; });
