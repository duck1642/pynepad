const assert = require('node:assert/strict');
const { withVitePage } = require('./helpers/playwrightHarness.cjs');

(async () => {
  for (const scope of ['application', 'workspace']) {
    await withVitePage(async ({ page, baseUrl }) => {
      await page.addInitScript((scope) => {
        window.pywebview = {
          state: new EventTarget(),
          api: {
            ping: async () => 'ok',
            get_settings: async () => {
              if (scope === 'application') throw Error('Invalid settings file /test/settings.json. The file was left unchanged.');
              return { workspaces: ['test'] };
            },
            get_workspace_settings: async () => {
              throw Error('Invalid workspace settings file /test/.pynepad/settings.json. The file was left unchanged.');
            },
          },
        };
      }, scope);
      await page.goto(baseUrl);
      if (scope === 'workspace') {
        await page.locator('.workspace-picker > summary').click();
        await page.getByRole('button', { name: 'test', exact: true }).click();
      }
      const alert = page.getByRole('alert');
      await alert.waitFor();
      assert.match(await alert.innerText(), /settings\.json/);
      assert.match(await alert.innerText(), /backup/i);
      assert.match(await alert.innerText(), /left unchanged/);
      await alert.getByRole('button', { name: 'Dismiss notification' }).click();
      assert.equal(await alert.count(), 0);
    });
  }
  console.log('settings recovery notices passed');
})().catch(error => { console.error(error); process.exit(1); });
