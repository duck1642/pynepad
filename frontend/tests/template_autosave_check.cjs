const assert = require('node:assert/strict');
const { withNoteCheckPage } = require('./helpers/noteCheckFixture.cjs');

(async () => {
  await withNoteCheckPage(async ({ page, notePanel, editorFor, runPaletteCommand }) => {
    assert.equal(await page.evaluate(() => window.disk()), '# Initial');

    await runPaletteCommand('Insert template');
    await page.locator('.template-picker-dialog').waitFor();
    await page.getByRole('option', { name: /daily\.md/ }).click();
    await notePanel('note.md').getByText('Template for note', { exact: true }).waitFor();

    await page.waitForFunction(
      () => window.savedNotes.some((save) => save.path === 'note.md' && save.content.includes('Template for note')),
      undefined,
      { timeout: 5000 },
    );
    const editorMarkdown = await editorFor('note.md').evaluate((content) => {
      let tile = content.cmTile || null;
      while (tile && tile.parent) tile = tile.parent;
      return tile?.view?.state.doc.toString() ?? '';
    });
    assert.equal(await page.evaluate(() => window.disk()), editorMarkdown, 'Inserted template is persisted by autosave');
    assert.equal(
      await page.locator('.note-panel[data-note-path="note.md"] button[aria-label="Save"]').isDisabled(),
      true,
      'Save returns to the clean state after autosave',
    );
    console.log('template insertion autosave Playwright check passed');
  }, { autosave: true });
})().catch((error) => { console.error(error); process.exit(1); });
