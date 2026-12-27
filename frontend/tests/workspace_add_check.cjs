const assert = require('node:assert/strict');
const { withNoteCheckPage } = require('./helpers/noteCheckFixture.cjs');

withNoteCheckPage(async ({ page }) => {
  page.setDefaultTimeout(6000);
  await page.evaluate(() => {
    const api = window.pywebview.api;
    const open = api.open_workspace;
    window.opened = [];
    api.choose_workspace_directory = async () => window.choice;
    api.add_workspace = async path => ['test', 'resolved/' + path];
    api.open_workspace = async path => {
      window.opened.push(path);
      return open(path);
    };
  });
  const menu = async () => {
    await page.locator('.workspace-picker > summary').click();
    await page.locator('.workspace-picker').getByText('Add workspace...').click();
  };
  await menu();
  assert.deepEqual(await page.evaluate(() => window.opened), []);
  const editor = page.locator('.cm-content').first();
  await editor.click();
  await page.keyboard.type('unsaved');
  await page.evaluate(() => window.choice = 'cancelled');
  await menu();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel', exact: true }).click();
  assert.deepEqual(await page.evaluate(() => window.opened), []);
  assert.match(await editor.innerText(), /unsaved/);
  await editor.focus();
  await page.keyboard.press('Control+z');
  await page.evaluate(() => window.choice = 'first');
  await menu();
  await page.locator('.workspace-picker > summary[title="resolved/first"]').waitFor();
  await page.evaluate(() => window.choice = 'second');
  await page.keyboard.press('Control+Shift+p');
  await page.keyboard.type('add workspace');
  await page.locator('.cmd-search-dropdown').getByText('Add workspace...').click();
  await page.locator('.workspace-picker > summary[title="resolved/second"]').waitFor();
  assert.deepEqual(await page.evaluate(() => window.opened), ['resolved/first', 'resolved/second']);
  console.log('Workspace menu, cancel and command palette passed');
}).catch(error => { console.error(error); process.exitCode = 1; });
