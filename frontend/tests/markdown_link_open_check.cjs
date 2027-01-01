const assert = require('node:assert/strict');
const { withNoteCheckPage } = require('./helpers/noteCheckFixture.cjs');

(async () => {
  await withNoteCheckPage(async ({ page }) => {
    await page.evaluate(() => {
      const api = window.pywebview.api;
      const readNote = api.read_note;
      window.linkResolveCalls = [];
      window.linkReadCalls = [];
      api.resolve_note_link = async (_id, _note, href) => {
        const [rawPath, rawFragment = ''] = href.split('#', 2);
        const path = decodeURIComponent(rawPath);
        const fragment = decodeURIComponent(rawFragment);
        window.linkResolveCalls.push({ path, fragment });
        if (path.split('/').includes('..')) throw new Error('Link must stay inside the workspace');
        return {
          path,
          fragment,
          is_file: path === 'nested/Guide Note.md',
        };
      };
      api.read_note = async (id, path) => {
        window.linkReadCalls.push(path);
        if (path === 'nested/Guide Note.md') {
          return { path, content: '# Section Two\n\nValid linked note.', version: 'guide-v1' };
        }
        return readNote(id, path);
      };
    });

    await page.evaluate(() => window.external(
      '# Source\n\n[Missing](missing.md#intro)\n\n[Outside](../outside.md)\n\n[Good](nested/Guide%20Note.md#Section%20Two)',
    ));
    const source = page.locator('.note-panel[data-note-path="note.md"]');
    const missingLink = source.locator('.cm-lp-link', { hasText: 'Missing' });
    await missingLink.waitFor();
    await missingLink.click({ modifiers: ['Control'] });
    const sourceAlert = source.getByRole('alert');
    await sourceAlert.getByText('Linked target is missing or is not a file: missing.md. Check the link target.', { exact: true }).waitFor();
    assert.equal(await page.locator('.document-tab-select').count(), 1);
    assert.equal(await page.locator('.note-panel[data-note-path="note.md"]:not(.inactive)').count(), 1);
    assert.ok(!(await page.evaluate(() => window.linkReadCalls)).includes('missing.md'));

    const outsideLink = source.locator('.cm-lp-link', { hasText: 'Outside' });
    await outsideLink.click({ modifiers: ['Control'] });
    await sourceAlert.getByText('Could not open the link.', { exact: true }).waitFor();
    assert.equal(await page.locator('.document-tab-select').count(), 1);
    assert.ok(!(await page.evaluate(() => window.linkReadCalls)).includes('outside.md'));

    await source.getByRole('button', { name: 'Read', exact: true }).click();
    await source.locator('.note-content.read-mode .cm-lp-link', { hasText: 'Good' }).click();
    const linkedNote = page.locator('.note-panel[data-note-path="nested/Guide Note.md"]:not(.inactive)');
    await linkedNote.locator('.note-content.live-preview').getByText('Valid linked note.', { exact: true }).waitFor();
    assert.ok((await page.locator('.document-tab-select').allTextContents()).some((text) => text.includes('Guide Note.md')));
    assert.deepEqual(await page.evaluate(() => window.linkResolveCalls.at(-1)), {
      path: 'nested/Guide Note.md',
      fragment: 'Section Two',
    });
    assert.ok(
      (await page.evaluate(() => window.linkReadCalls)).filter((path) => path === 'nested/Guide Note.md').length,
    );
  });
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
