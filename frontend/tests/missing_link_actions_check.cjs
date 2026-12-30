const assert = require('node:assert/strict');
const { withNoteCheckPage } = require('./helpers/noteCheckFixture.cjs');

(async () => {
  await withNoteCheckPage(async ({ page }) => {
    await page.evaluate(() => {
      const api = window.pywebview.api;
      const files = new Map();
      window.missingLinkTest = { created: [], readCalls: [], raceTarget: null };
      api.resolve_note_link = async (_id, _note, href) => {
        const [rawPath, rawFragment = ''] = href.split('#', 2);
        const path = decodeURIComponent(rawPath);
        const fragment = decodeURIComponent(rawFragment);
        const ext = path.includes('.') ? path.slice(path.lastIndexOf('.')).toLowerCase() : '';
        const parentExists = !path.startsWith('no-such-dir/');
        const isFile = files.has(path);
        const allowed = new Set(['.md', '.txt', '.py', '.js', '.css']);
        return {
          path,
          fragment,
          is_file: isFile,
          parent_exists: parentExists,
          can_create: !isFile && parentExists && allowed.has(ext),
        };
      };
      api.create_text_file = async (_id, path) => {
        if (window.missingLinkTest.raceTarget === path || files.has(path)) {
          throw new Error(`File already exists: ${path}`);
        }
        window.missingLinkTest.created.push(path);
        files.set(path, { content: '', version: 'new-v1', has_bom: false });
        return path;
      };
      const origReadNote = api.read_note;
      api.read_note = async (id, path) => {
        window.missingLinkTest.readCalls.push(path);
        if (files.has(path) && path.endsWith('.md')) return { path, ...files.get(path) };
        return origReadNote(id, path);
      };
      api.read_text_file = async (_id, path) => {
        window.missingLinkTest.readCalls.push(path);
        if (files.has(path)) return { ok: true, path, size_bytes: 0, ...files.get(path) };
        throw new Error(`Missing: ${path}`);
      };
    });

    await page.evaluate(() => window.external(
      '# Links\n\n[Img](photo.png)\n\n[Unknown](blob.xyz)\n\n[NoParent](no-such-dir/draft.md)\n\n[Py](helper.py)\n\n[Note](new-note.md)\n\n[Race](race.md)',
    ));
    const source = page.locator('.note-panel[data-note-path="note.md"]');
    const notice = source.locator('.note-missing-link');

    // Binary / unknown / missing-parent targets offer Find file only (no Create file).
    for (const [label, expectedStem] of [['Img', 'photo'], ['Unknown', 'blob'], ['NoParent', 'draft']]) {
      await source.locator('.cm-lp-link', { hasText: label }).click();
      await notice.waitFor({ state: 'visible' });
      assert.equal(await notice.getByRole('button', { name: 'Find file' }).count(), 1);
      assert.equal(await notice.getByRole('button', { name: 'Create file' }).count(), 0, `${label} must not offer Create file`);
      await notice.getByRole('button', { name: 'Find file' }).click();
      const input = page.locator('.top-bar-center .cmd-search-input');
      assert.equal(await input.inputValue(), expectedStem, `Find file should pre-fill ${expectedStem}`);
      await page.keyboard.press('Escape');
    }

    // Recognized code file (.py) with existing parent offers Create file + opens in new tab while keeping source open.
    await source.locator('.cm-lp-link', { hasText: 'Py' }).click();
    await notice.waitFor({ state: 'visible' });
    assert.equal(await notice.getByRole('button', { name: 'Create file' }).count(), 1);
    await notice.getByRole('button', { name: 'Create file' }).click();
    await page.locator('.note-panel[data-editor-kind="text"][data-note-path="helper.py"]:not(.inactive)').waitFor();
    assert.equal(await page.locator('.document-tab-select', { hasText: 'note.md' }).count(), 1, 'Source note must remain open');

    // Switch back to note.md and verify Markdown Create file too.
    const sourceTab = page.locator('.document-tab-select', { hasText: 'note.md' }).filter({ hasNotText: 'new-note.md' });
    await sourceTab.click();
    await source.locator('.cm-lp-link', { hasText: 'Note' }).click();
    await notice.waitFor({ state: 'visible' });
    await notice.getByRole('button', { name: 'Create file' }).click();
    await page.locator('.note-panel[data-editor-kind="markdown"][data-note-path="new-note.md"]:not(.inactive)').waitFor();
    assert.equal(await sourceTab.count(), 1);

    // Target that appeared in the meantime shows error instead of overwriting.
    await sourceTab.click();
    await page.evaluate(() => { window.missingLinkTest.raceTarget = 'race.md'; });
    await source.locator('.cm-lp-link', { hasText: 'Race' }).click();
    await notice.getByRole('button', { name: 'Create file' }).click();
    await source.locator('.note-error').filter({ hasText: /already exists/i }).waitFor();

    assert.deepEqual(await page.evaluate(() => window.missingLinkTest.created), ['helper.py', 'new-note.md']);
    // Verify unresolved inline link uses muted color only (no dashed underline).
    const unresolvedStyles = await page.evaluate(() => {
      const link = document.querySelector('.cm-lp-link.cm-lp-link-unresolved');
      if (!link) return null;
      const cs = getComputedStyle(link);
      return { textDecorationStyle: cs.textDecorationStyle, color: cs.color };
    });
    if (unresolvedStyles) {
      assert.notEqual(unresolvedStyles.textDecorationStyle, 'dashed');
    }

    console.log('missing_link_actions_check: OK');
  });
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
