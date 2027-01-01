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
    await notePanel('note.md').locator('.note-content.read-mode .cm-lp-highlight').first().waitFor();
    assert.equal(await notePanel('note.md').locator('.note-content.read-mode .cm-lp-highlight').first().innerText(), 'Blue');
    assert.equal(await notePanel('note.md').locator('.note-content.read-mode .cm-lp-highlight').count(), 2);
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

    // Right-click menu mode: configurable in Settings, preserves saved delay, disables auto-popup, supports mouse + keyboard
    await page.locator('.settings-modal').waitFor({ state: 'visible' });
    await page.getByRole('tab', { name: 'Application' }).click();
    await page.locator('summary[aria-label="Selection toolbar mode"]').click();
    await page.getByRole('button', { name: 'Right-click menu', exact: true }).click();
    await page.waitForFunction(() => window.selectionToolbarState.mode === 'context' && window.selectionToolbarState.delay === 500);
    assert.equal(await page.locator('summary[aria-label="Selection toolbar delay"]').getAttribute('aria-disabled'), 'true');
    await page.getByRole('button', { name: 'Close Settings', exact: true }).click();
    await page.locator('.settings-modal').waitFor({ state: 'detached' });

    await editorFor('note.md').focus();
    await page.keyboard.press('Control+a');
    await page.keyboard.insertText('alpha `beta` gamma');
    await page.keyboard.press('Home');
    for (let i = 0; i < 5; i++) await page.keyboard.press('Shift+ArrowRight');
    await page.waitForTimeout(650);
    assert.equal(await page.locator('.selection-format-toolbar').count(), 0, 'Auto-popup must stay disabled in context mode');

    // Right-click selected text opens role="menu" toolbar and focuses the first button
    const selPt = await editorFor('note.md').evaluate(() => {
      const sel = window.getSelection();
      const range = sel.getRangeAt(0);
      const r = range.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    await page.mouse.click(selPt.x, selPt.y, { button: 'right' });
    const ctxMenu = page.locator('.selection-format-toolbar[role="menu"]');
    await ctxMenu.waitFor({ state: 'visible' });
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Bold');
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Italic');
    await page.keyboard.press('ArrowLeft');
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Bold');
    await page.keyboard.press('Escape');
    await ctxMenu.waitFor({ state: 'detached' });
    const afterEsc = await editorFor('note.md').evaluate((el) => ({
      same: document.activeElement === el,
      tag: document.activeElement?.tagName,
      cls: document.activeElement?.className,
    }));
    assert.equal(afterEsc.same, true, `Escape returns focus to editor (got ${afterEsc.tag}.${afterEsc.cls})`);

    // Keyboard ContextMenu trigger (Shift+F10) opens toolbar and Bold applies + undoes cleanly
    await editorFor('note.md').focus();
    await page.keyboard.press('Shift+F10');
    await ctxMenu.waitFor({ state: 'visible' });
    await page.keyboard.press('Enter');
    assert.equal(await editorFor('note.md').innerText(), '**alpha** `beta` gamma');
    await editorFor('note.md').press('Control+z');
    assert.equal(await editorFor('note.md').innerText(), 'alpha `beta` gamma');

    // Empty selection or inline code must not open the context formatting menu
    await page.keyboard.press('Home');
    await page.keyboard.press('Shift+F10');
    await page.waitForTimeout(80);
    assert.equal(await page.locator('.selection-format-toolbar').count(), 0);
    await page.keyboard.press('Home');
    for (let i = 0; i < 7; i++) await page.keyboard.press('ArrowRight');
    for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('Shift+F10');
    await page.waitForTimeout(80);
    assert.equal(await page.locator('.selection-format-toolbar').count(), 0);

    // Capture screenshots of right-click selection toolbar in dark/light normal/narrow viewports
    const { mkdirSync } = require('node:fs');
    const { resolve } = require('node:path');
    const outDir = resolve(__dirname, '..', '..', 'tmp', 'dec30-selection-menu');
    mkdirSync(outDir, { recursive: true });
    await page.keyboard.press('Home');
    for (let i = 0; i < 5; i++) await page.keyboard.press('Shift+ArrowRight');
    for (const [label, w, h, light] of [
      ['context-dark-1200', 1200, 720, false],
      ['context-light-1200', 1200, 720, true],
      ['context-dark-520', 520, 640, false],
      ['context-light-520', 520, 640, true],
    ]) {
      await page.setViewportSize({ width: w, height: h });
      await page.evaluate((useLight) => {
        document.documentElement.dataset.theme = useLight ? 'warm-paper' : 'warm-charcoal';
      }, light);
      await page.waitForTimeout(80);
      await editorFor('note.md').focus();
      await page.keyboard.press('Home');
      for (let i = 0; i < 5; i++) await page.keyboard.press('Shift+ArrowRight');
      await page.keyboard.press('Shift+F10');
      await ctxMenu.waitFor({ state: 'visible' });
      await page.screenshot({ path: resolve(outDir, `${label}.png`) });
      await page.keyboard.press('Escape');
      await ctxMenu.waitFor({ state: 'detached' });
    }
    console.log('headless selection toolbar formatting, color, clear and undo passed');
  }, { selectionToolbar: true });
})().catch((error) => { console.error(error); process.exit(1); });
