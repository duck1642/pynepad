const assert = require('node:assert/strict');
const { withLivePreviewPage } = require('./helpers/livePreviewFixture.cjs');

(async () => {
  await withLivePreviewPage(async ({ page, panel }) => {
    const state = () => panel.evaluate((root) => {
      let tile = root.querySelector('.cm-content').cmTile;
      while (tile.parent) tile = tile.parent;
      const view = tile.view;
      return { text: view.state.doc.toString(), ranges: view.state.selection.ranges.map(r => ({from: r.from, to: r.to})) };
    });
    const before = await state();
    const image = panel.locator('.cm-lp-image-block img[alt="Sample"]');
    await image.scrollIntoViewIfNeeded();
    await image.click();
    const after = await state();
    assert.equal(after.text, before.text, 'clicking an image does not change the document');
    assert.equal(after.text.slice(after.ranges[0].from, after.ranges[0].to), '![Sample](sample.png)');
    assert.equal(await panel.locator('.cm-content').evaluate(el => el.contains(document.activeElement)), true);

    // Crossing a formatted span reveals both delimiters, including at its edges.
    for (const offset of [0, 4, 13]) {
      await panel.evaluate((root, delta) => {
        let tile = root.querySelector('.cm-content').cmTile;
        while (tile.parent) tile = tile.parent;
        const view = tile.view;
        const from = view.state.doc.toString().indexOf('**bold text**');
        view.dispatch({ selection: { anchor: from + delta } });
      }, offset);
      assert.ok((await panel.locator('.cm-line', {hasText: 'bold text'}).textContent()).includes('**bold text**'));
    }
    assert.equal((await state()).text, before.text);

    // Every marker of the same blockquote is visible when its content is active.
    await panel.evaluate((root) => {
      let tile = root.querySelector('.cm-content').cmTile;
      while (tile.parent) tile = tile.parent;
      const view = tile.view;
      const from = view.state.doc.toString().indexOf('> Quoted wisdom');
      view.dispatch({ changes: {from, to: from + '> Quoted wisdom'.length, insert: '> Quoted wisdom\n> Second quote'}, selection: {anchor: from + 3} });
    });
    const secondQuote = await panel.locator('.cm-line', {hasText: 'Second quote'}).textContent();
    assert.ok(secondQuote.startsWith('> '), `block marker should be visible: ${secondQuote}`);
    await page.keyboard.press('Control+z');
    assert.equal((await state()).text, before.text);

    // Real pointer drag across formatted and unformatted text preserves a range.
    const line = panel.locator('.cm-line', {hasText: 'bold text'});
    await line.scrollIntoViewIfNeeded();
    const box = await line.boundingBox();
    await page.mouse.click(box.x + 20, box.y + box.height / 2);
    await page.keyboard.down('Alt');
    await page.mouse.click(box.x + 150, box.y + box.height / 2);
    await page.keyboard.up('Alt');
    assert.equal((await state()).ranges.length, 2, 'Alt-click preserves both cursors');
    await page.mouse.move(box.x + 15, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + Math.min(220, box.width - 5), box.y + box.height / 2, {steps: 12});
    await page.mouse.up();
    const dragged = await state();
    assert.ok(dragged.ranges[0].to > dragged.ranges[0].from, 'drag must retain a non-empty selection');
    assert.equal(dragged.text, before.text);
    await page.keyboard.press('ArrowRight');
    const caret = await state();
    assert.equal(caret.ranges[0].from, caret.ranges[0].to);
    await page.keyboard.press('Shift+ArrowLeft');
    const extended = await state();
    assert.equal(extended.ranges[0].to - extended.ranges[0].from, 1);
    await page.keyboard.type('Z');
    const typed = await state();
    assert.notEqual(typed.text, before.text);
    await page.keyboard.press('Control+z');
    assert.equal((await state()).text, before.text, 'undo restores original bytes');
    await page.keyboard.press('Control+y');
    assert.equal((await state()).text, typed.text, 'redo restores typed bytes');

    // The editor's selection remains the same across mode reconfiguration.
    const selected = await panel.evaluate(root => {
      let tile = root.querySelector('.cm-content').cmTile;
      while (tile.parent) tile = tile.parent;
      const view = tile.view;
      const start = view.state.doc.toString().indexOf('bold text');
      view.dispatch({selection: {anchor: start, head: start + 4}});
      return {from: start, to: start + 4};
    });
    const initialSurface = await page.locator('html').getAttribute('data-surface');
    for (const surface of ['framed', 'seamless']) {
      await page.evaluate(value => { document.documentElement.dataset.surface = value }, surface);
      for (const mode of ['Source', 'Live', 'Read', 'Live']) {
        await panel.getByRole('button', {name: mode, exact: true}).click();
        if (mode !== 'Read') {
          assert.deepEqual((await state()).ranges[0], selected, `${surface} ${mode} keeps the CodeMirror selection`);
        }
      }
    }
    await page.evaluate(value => { document.documentElement.dataset.surface = value }, initialSurface);

    const link = panel.locator('.cm-lp-link', {hasText: 'Target Note'});
    await link.click();
    assert.equal(await page.locator('.note-panel[data-note-path="target.md"]').count(), 0, 'plain click edits, not navigates');
    await link.click({modifiers: ['Control', 'Shift']});
    await page.locator('.note-panel[data-note-path="target.md"]:not(.inactive)').waitFor();
    assert.ok(await page.getByRole('button', {name: 'live.md', exact: true}).count(), 'new-tab open preserves source tab');
    await page.getByRole('button', {name: 'live.md', exact: true}).click();
    await link.click({button: 'middle'});
    await page.locator('.note-panel[data-note-path="target.md"]:not(.inactive)').waitFor();
  });
  await withLivePreviewPage(async ({ page, panel }) => {
    await panel.locator('.cm-lp-link', {hasText: 'Target Note'}).click({button: 'middle'});
    await page.locator('.note-panel[data-note-path="target.md"]:not(.inactive)').waitFor();
    assert.ok(await page.getByRole('button', {name: 'live.md', exact: true}).count(), 'middle click opens a new tab');
  });
  console.log('Live Preview interaction checks passed');
})().catch((error) => { console.error(error); process.exit(1); });
