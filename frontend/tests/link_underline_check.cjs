const assert = require('node:assert/strict');
const { withNoteCheckPage } = require('./helpers/noteCheckFixture.cjs');

withNoteCheckPage(async ({ page, notePanel }) => {
  page.setDefaultTimeout(5000);
  const panel = notePanel('note.md');
  const modeBtn = (name) => panel.locator('.note-mode-group').getByRole('button', { name, exact: true });
  const doc = '---\nrelated: "[[other.md]]"\n---\n\nSee [Other](other.md) and [Missing](missing.md) here.';

  await page.evaluate((text) => window.external(text), doc);
  await page.waitForTimeout(200);

  // Default ON -> underline in Live & Read
  await modeBtn('Live').click();
  await page.waitForTimeout(150);
  assert.equal(
    await page.locator('.cm-lp-link').first().evaluate((el) => getComputedStyle(el).textDecorationLine),
    'underline',
    'Default Live link should be underlined',
  );
  await modeBtn('Read').click();
  await page.waitForTimeout(150);
  assert.equal(
    await page.locator('.note-content.read-mode .cm-lp-link').first().evaluate((el) => getComputedStyle(el).textDecorationLine),
    'underline',
    'Default Read link should be underlined',
  );

  // Toggle OFF in Settings -> Workspace -> Appearance -> Show link underline
  await page.keyboard.press('Control+,');
  await page.locator('.settings-modal').waitFor({ state: 'visible' });
  const toggle = page.getByLabel('Show link underline');
  assert.equal(await toggle.isChecked(), true);
  await toggle.uncheck();
  await page.waitForTimeout(150);
  await page.keyboard.press('Escape');
  await page.locator('.settings-modal').waitFor({ state: 'detached' });

  for (const theme of ['warm-charcoal', 'warm-paper']) {
    await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
    await page.waitForTimeout(80);
    await modeBtn('Read').click();
    await page.waitForTimeout(100);
    const readDeco = await page.locator('.note-content.read-mode .cm-lp-link').first().evaluate((el) => getComputedStyle(el).textDecorationLine);
    const readFm = await page.locator('.note-content.read-mode .cm-lp-fm-link').first().evaluate((el) => getComputedStyle(el).textDecorationLine).catch(() => null);
    assert.equal(readDeco, 'none', `Read link underline should be none when OFF (${theme})`);
    if (readFm !== null) assert.equal(readFm, 'none', `Read frontmatter link underline should be none (${theme})`);

    await modeBtn('Live').click();
    await page.waitForTimeout(100);
    assert.equal(
      await page.locator('.cm-lp-link').first().evaluate((el) => getComputedStyle(el).textDecorationLine),
      'none',
      `Live link underline should be none when OFF (${theme})`,
    );
  }

  console.log('link_underline_check: PASS');
}).catch((err) => {
  console.error(err);
  process.exit(1);
});
