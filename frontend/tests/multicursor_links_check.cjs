const assert = require('node:assert/strict');
const { withNoteCheckPage } = require('./helpers/noteCheckFixture.cjs');

async function getState(page) {
  return page.evaluate(() => {
    const content = document.querySelector('.cm-content');
    const view = content?.cmTile?.root?.view;
    if (!view) throw new Error('CodeMirror EditorView not found');
    return {
      text: view.state.doc.toString(),
      ranges: view.state.selection.ranges.map((r) => [r.from, r.to]),
    };
  });
}

async function clickLineStart(page, lineIdx, modifiers = []) {
  const pt = await page.evaluate((idx) => {
    const lines = [...document.querySelectorAll('.cm-line')];
    const line = lines[idx];
    if (!line) throw new Error(`missing line ${idx}`);
    const r = line.getBoundingClientRect();
    return { x: r.left + 2, y: r.top + r.height / 2 };
  }, lineIdx);
  for (const mod of modifiers) await page.keyboard.down(mod);
  await page.mouse.click(pt.x, pt.y);
  for (const mod of [...modifiers].reverse()) await page.keyboard.up(mod);
}

withNoteCheckPage(async ({ page, notePanel }) => {
  page.setDefaultTimeout(5000);
  const panel = notePanel('note.md');
  const modeBtn = (name) => panel.locator('.note-mode-group').getByRole('button', { name, exact: true });

  await page.setViewportSize({ width: 1100, height: 680 });
  const plainDoc = 'one\ntwo\nthree';

  for (const modeName of ['Live', 'Source']) {
    await page.evaluate((text) => window.external(text), plainDoc);
    await page.waitForTimeout(200);
    await modeBtn(modeName).click();
    await page.waitForTimeout(150);

    // 1. Ctrl+click on plain text MUST NOT add multiple cursors (only 1 caret at last click)
    await clickLineStart(page, 0);
    await clickLineStart(page, 1, ['Control']);
    await clickLineStart(page, 2, ['Control']);
    const afterCtrl = await getState(page);
    assert.equal(afterCtrl.ranges.length, 1, `${modeName}: Ctrl+click must not add multiple cursors, got ${JSON.stringify(afterCtrl.ranges)}`);
    await page.keyboard.type('X');
    await page.keyboard.press('Control+s');
    await page.waitForTimeout(150);
    assert.equal(
      await page.evaluate(() => window.savedNotes.at(-1)?.content),
      'one\ntwo\nXthree',
      `${modeName}: Ctrl+click should only edit one location`,
    );
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+s');
    await page.waitForTimeout(150);

    // 2. Alt+click MUST add deliberate multiple cursors (3 carets -> Zone\nZtwo\nZthree)
    await clickLineStart(page, 0);
    await clickLineStart(page, 1, ['Alt']);
    await clickLineStart(page, 2, ['Alt']);
    const afterAlt = await getState(page);
    assert.equal(afterAlt.ranges.length, 3, `${modeName}: Alt+click should create 3 carets, got ${JSON.stringify(afterAlt.ranges)}`);
    await page.keyboard.type('Z');
    await page.keyboard.press('Control+s');
    await page.waitForTimeout(150);
    assert.equal(
      await page.evaluate(() => window.savedNotes.at(-1)?.content),
      'Zone\nZtwo\nZthree',
      `${modeName}: Alt+click multicursor should edit all 3 lines`,
    );
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+s');
    await page.waitForTimeout(150);
    assert.equal(await page.evaluate(() => window.savedNotes.at(-1)?.content), plainDoc, `${modeName}: undo should restore exact original`);
  }

  // 3. Ctrl+click on an inline link in Live opens it once and adds no extra cursor
  await modeBtn('Live').click();
  await page.evaluate(() => {
    window.__openedLinks = [];
    const orig = window.pywebview.api.resolve_note_link;
    window.pywebview.api.resolve_note_link = async (id, note, href) => {
      window.__openedLinks.push(href);
      return orig(id, note, href);
    };
  });
  await page.evaluate(() => window.external('See [Other](other.md) here'));
  await page.waitForTimeout(250);
  await page.locator('.cm-lp-link').first().click({ modifiers: ['Control'] });
  await page.waitForTimeout(200);
  const opened = await page.evaluate(() => window.__openedLinks);
  assert.equal(opened.length, 1, `Ctrl+click on Live link should open once, got ${JSON.stringify(opened)}`);
  assert.equal(opened[0], 'other.md');

  // 4. Plain text file (sample.txt) supports Alt+click multicursor and blocks Ctrl+click multicursor
  await page.getByRole('button', { name: 'sample.txt', exact: true }).click();
  await page.waitForTimeout(250);
  await page.evaluate(() => {
    const content = document.querySelector('.note-panel[data-editor-kind="text"] .cm-content');
    const view = content?.cmTile?.root?.view;
    if (!view) throw new Error('Text editor view not found');
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'alpha\nbeta\ngamma' } });
  });
  await page.waitForTimeout(150);
  const textClick = async (idx, modifiers = []) => {
    const pt = await page.evaluate((i) => {
      const line = document.querySelectorAll('.note-panel[data-editor-kind="text"] .cm-line')[i];
      const r = line.getBoundingClientRect();
      return { x: r.left + 2, y: r.top + r.height / 2 };
    }, idx);
    for (const mod of modifiers) await page.keyboard.down(mod);
    await page.mouse.click(pt.x, pt.y);
    for (const mod of [...modifiers].reverse()) await page.keyboard.up(mod);
  };
  await textClick(0);
  await textClick(1, ['Control']);
  assert.equal(
    await page.evaluate(() => document.querySelector('.note-panel[data-editor-kind="text"] .cm-content').cmTile.root.view.state.selection.ranges.length),
    1,
    'text: Ctrl+click must not add multiple cursors',
  );
  await textClick(0);
  await textClick(1, ['Alt']);
  await textClick(2, ['Alt']);
  assert.equal(
    await page.evaluate(() => document.querySelector('.note-panel[data-editor-kind="text"] .cm-content').cmTile.root.view.state.selection.ranges.length),
    3,
    'text: Alt+click should create 3 carets',
  );
  await page.keyboard.type('!');
  assert.equal(
    await page.evaluate(() => document.querySelector('.note-panel[data-editor-kind="text"] .cm-content').cmTile.root.view.state.doc.toString()),
    '!alpha\n!beta\n!gamma',
    'text: Alt+click multicursor should insert on all 3 lines',
  );

  console.log('multicursor_links_check: PASS');
}, { textFile: true }).catch((err) => {
  console.error(err);
  process.exit(1);
});
