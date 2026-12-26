const assert = require('node:assert/strict');
const { withNoteCheckPage } = require('./helpers/noteCheckFixture.cjs');

(async () => {
  await withNoteCheckPage(async ({ page, notePanel, editorFor }) => {
    await notePanel('note.md').locator('.note-mode-group').getByRole('button', {name: 'Source'}).click();
    await editorFor('note.md').focus();
    await page.keyboard.press('Control+a');
    await page.keyboard.insertText('==blue:Blue== and ==Default== and `==code==`');
    await notePanel('note.md').locator('.note-mode-group').getByRole('button', {name: 'Live'}).click();
    await notePanel('note.md').locator('.cm-lp-highlight').first().waitFor();
    assert.equal(await notePanel('note.md').locator('.cm-lp-highlight').count(), 2);
    await notePanel('note.md').locator('.note-mode-group').getByRole('button', {name: 'Read'}).click();
    assert.equal(await notePanel('note.md').locator('.note-read mark[data-highlight="blue"]').innerText(), 'Blue');
    assert.equal(await notePanel('note.md').locator('.note-read mark').count(), 2);
    console.log('headless Live and Read highlight checks passed');
  });

  await withNoteCheckPage(async ({ page, notePanel, editorFor }) => {
    await notePanel('note.md').locator('.note-mode-group').getByRole('button', {name: 'Source'}).click();
    await editorFor('note.md').focus();
    await page.keyboard.press('Control+End');
    await page.keyboard.press('Control+Shift+ArrowLeft');
    await page.locator('.selection-format-toolbar').waitFor({state:'visible'});
    await page.keyboard.press('Escape');
    await page.locator('.selection-format-toolbar').waitFor({state:'detached'});
    await page.keyboard.press('Control+End');
    await page.keyboard.press('Control+Shift+ArrowLeft');
    await page.locator('.selection-format-toolbar').waitFor({state:'visible'});
    await page.locator('.selection-format-toolbar').getByRole('button', {name:'Bold'}).click();
    assert.equal(await editorFor('note.md').innerText(), '# **Initial**');
    await editorFor('note.md').press('Control+z');
    assert.equal(await editorFor('note.md').innerText(), '# Initial');
    await editorFor('note.md').focus();
    await page.keyboard.press('Control+End');
    await page.keyboard.press('Control+Shift+ArrowLeft');
    await page.locator('.selection-format-toolbar').waitFor({state:'visible'});
    await page.locator('.selection-format-toolbar').getByRole('button', {name:'Highlight color'}).click();
    assert.equal(await page.locator('.selection-format-toolbar').getByRole('button', {name:'Highlight color'}).getAttribute('aria-expanded'), 'true');
    await page.locator('.selection-format-toolbar').getByRole('button', {name:'blue highlight'}).click();
    assert.equal(await editorFor('note.md').innerText(), '# ==blue:Initial==');
    // Switch color while inner text stays selected
    await page.locator('.selection-format-toolbar').waitFor({state:'visible'});
    await page.locator('.selection-format-toolbar').getByRole('button', {name:'Highlight color'}).click();
    await page.locator('.selection-format-toolbar').getByRole('button', {name:'green highlight'}).click();
    assert.equal(await editorFor('note.md').innerText(), '# ==green:Initial==');
    // Clicking the same color toggles highlight off
    await page.locator('.selection-format-toolbar').waitFor({state:'visible'});
    await page.locator('.selection-format-toolbar').getByRole('button', {name:'Highlight color'}).click();
    await page.locator('.selection-format-toolbar').getByRole('button', {name:'green highlight'}).click();
    assert.equal(await editorFor('note.md').innerText(), '# Initial');
    // Re-apply and remove using Clear highlight button
    await page.locator('.selection-format-toolbar').waitFor({state:'visible'});
    await page.locator('.selection-format-toolbar').getByRole('button', {name:'Highlight color'}).click();
    await page.locator('.selection-format-toolbar').getByRole('button', {name:'purple highlight'}).click();
    assert.equal(await editorFor('note.md').innerText(), '# ==purple:Initial==');
    await page.locator('.selection-format-toolbar').waitFor({state:'visible'});
    await page.locator('.selection-format-toolbar').getByRole('button', {name:'Highlight color'}).click();
    await page.locator('.selection-format-toolbar').getByRole('button', {name:'Clear highlight'}).click();
    assert.equal(await editorFor('note.md').innerText(), '# Initial');
    // Verify single undo restores previous highlight state
    await editorFor('note.md').press('Control+z');
    assert.equal(await editorFor('note.md').innerText(), '# ==purple:Initial==');
    // Default highlight has no name prefix
    await editorFor('note.md').focus();
    await page.locator('.selection-format-toolbar').waitFor({state:'visible'});
    await page.locator('.selection-format-toolbar').getByRole('button', {name:'Highlight color'}).click();
    await page.locator('.selection-format-toolbar').getByRole('button', {name:'Default highlight'}).click();
    assert.equal(await editorFor('note.md').innerText(), '# ==Initial==');
    // Escape closes the color popover before dismissing the toolbar
    await editorFor('note.md').focus();
    await page.locator('.selection-format-toolbar').waitFor({state:'visible'});
    await page.locator('.selection-format-toolbar').getByRole('button', {name:'Highlight color'}).click();
    assert.equal(await page.locator('.selection-format-toolbar').getByRole('button', {name:'Highlight color'}).getAttribute('aria-expanded'), 'true');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.selection-format-toolbar').isVisible(), true);
    assert.equal(await page.locator('.selection-format-toolbar').getByRole('button', {name:'Highlight color'}).getAttribute('aria-expanded'), 'false');
    await page.keyboard.press('Escape');
    await page.locator('.selection-format-toolbar').waitFor({state:'detached'});
    // Partial and overlapping highlight selections do not nest or corrupt delimiters
    const setAndSelect = async (text, start, end) => {
      await editorFor('note.md').focus();
      await page.keyboard.press('Control+a');
      await page.keyboard.insertText(text);
      await page.keyboard.press('Home');
      for (let i = 0; i < start; i++) await page.keyboard.press('ArrowRight');
      for (let i = start; i < end; i++) await page.keyboard.press('Shift+ArrowRight');
      await page.locator('.selection-format-toolbar').waitFor({state:'visible'});
    };
    await setAndSelect('==blue:text==', 2, 11);
    await page.locator('.selection-format-toolbar').getByRole('button', {name:'Highlight color'}).click();
    await page.locator('.selection-format-toolbar').getByRole('button', {name:'green highlight'}).click();
    assert.equal(await editorFor('note.md').innerText(), '==green:text==');
    await setAndSelect('==blue:text==', 0, 4);
    await page.locator('.selection-format-toolbar').getByRole('button', {name:'Highlight color'}).click();
    await page.locator('.selection-format-toolbar').getByRole('button', {name:'green highlight'}).click();
    assert.equal(await editorFor('note.md').innerText(), '==blue:text==');
    await page.locator('.selection-format-toolbar').waitFor({state:'detached'});
    await setAndSelect('foo ==bar==', 0, 11);
    await page.locator('.selection-format-toolbar').getByRole('button', {name:'Highlight color'}).click();
    await page.locator('.selection-format-toolbar').getByRole('button', {name:'green highlight'}).click();
    assert.equal(await editorFor('note.md').innerText(), 'foo ==bar==');
    await setAndSelect('==one== text ==two==', 0, 20);
    await page.locator('.selection-format-toolbar').getByRole('button', {name:'Highlight color'}).click();
    await page.locator('.selection-format-toolbar').getByRole('button', {name:'Clear highlight'}).click();
    assert.equal(await editorFor('note.md').innerText(), '==one== text ==two==');
    // Blur hides visible toolbar (e.g., opening Settings via keyboard)
    await setAndSelect('hello world', 0, 5);
    await page.keyboard.press('Control+,');
    await page.locator('.selection-format-toolbar').waitFor({state:'detached'});
    console.log('headless selection toolbar formatting, color, clear and undo passed');
  }, { selectionToolbar: true });
})().catch((error) => { console.error(error); process.exit(1); });
