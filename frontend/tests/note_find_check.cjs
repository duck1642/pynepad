const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { withNoteCheckPage } = require('./helpers/noteCheckFixture.cjs');

(async () => {
  const screenshotDir = path.resolve(__dirname, '../../tmp');
  fs.mkdirSync(screenshotDir, { recursive: true });
  await withNoteCheckPage(async ({ page, notePanel }) => {
    await page.evaluate(() => window.external('# Apple\n\napple pear ap**ple**'));
    await page.waitForFunction(() => document.querySelector('.cm-content')?.textContent.includes('pear'));
    const panel = notePanel('note.md');
    for (const mode of ['Source', 'Live', 'Read']) {
      await panel.locator('.note-mode-group').getByRole('button', { name: mode, exact: true }).click();
      const surface = mode === 'Read' ? panel.locator('.note-read') : panel.locator('.cm-content');
      if (mode !== 'Read') await surface.focus();
      else await surface.evaluate(el => {
        const text = el.querySelector('h1').firstChild;
        window.getSelection().setBaseAndExtent(text, 0, text, 3);
      });
      await page.keyboard.press('Control+f');
      const input = mode === 'Read' ? panel.getByRole('textbox', { name: 'Find in note' }) : panel.locator('.cm-search input[name="search"]');
      await input.waitFor();
      assert.equal(await input.evaluate(el => el === document.activeElement), true);
      if (mode === 'Read') {
        assert.equal(await input.inputValue(), 'App');
        assert.equal(await panel.locator('.pyne-find-replace-toggle').count(), 0);
      } else {
        for (const label of ['Previous match', 'Next match', 'Select all matches', 'Close find']) {
          const button = panel.getByRole('button', { name: label, exact: true });
          assert.equal(await button.locator('svg[aria-hidden="true"]').count(), 1, `${label} should use the shared SVG icon style`);
        }
        for (const label of ['Match case', 'Whole word', 'Use regular expression']) {
          const option = panel.locator('.pyne-find-option').filter({ has: page.getByRole('checkbox', { name: label, exact: true }) });
          assert.equal(await option.getAttribute('title'), label);
          assert.equal(await option.locator('svg[aria-hidden="true"]').count(), 1);
        }
        const replaceToggle = panel.locator('.pyne-find-replace-toggle');
        assert.equal(await replaceToggle.getAttribute('aria-expanded'), 'false');
        assert.equal(await replaceToggle.locator('svg[aria-hidden="true"]').count(), 1);
        assert.equal(await panel.locator('.pyne-find-replace-row').isVisible(), false);
        await replaceToggle.click();
        assert.equal(await replaceToggle.getAttribute('aria-expanded'), 'true');
        assert.equal(await panel.locator('.pyne-find-replace-row').isVisible(), true);
        await replaceToggle.click();
        assert.equal(await panel.locator('.pyne-find-replace-row').isVisible(), false);
      }
      const counter = panel.locator(mode === 'Read' ? '.read-search [role=status]' : '.cm-search-count');
      await input.fill('apple');
      await page.waitForFunction(([el, count]) => el?.textContent?.includes('of ' + count), [await counter.elementHandle(), mode === 'Read' ? 3 : 2]);
      await page.keyboard.press('Enter');
      await page.waitForTimeout(100);
      assert.match(await counter.innerText(), mode === 'Read' ? /[123] of 3/ : /[12] of 2/);
      await input.fill('missing');
      await page.waitForFunction(el => el?.textContent === '0 results', await counter.elementHandle());
      await page.keyboard.press('Escape');
      assert.equal(await input.count(), 0);
      assert.equal(await surface.evaluate(el => el === document.activeElement || el.contains(document.activeElement)), true);
      assert.equal(await page.evaluate(() => window.disk()), '# Apple\n\napple pear ap**ple**');
    }
    await panel.getByRole('button', { name: 'Read', exact: true }).focus();
    await page.keyboard.press('Control+Alt+f');
    assert.equal(await panel.locator('.read-search').count(), 0);
    await page.keyboard.press('Control+Shift+f');
    assert.equal(await panel.locator('.read-search').count(), 0);
    await page.keyboard.press('Escape');
    await panel.getByRole('button', { name: 'Read', exact: true }).focus();
    await page.keyboard.press('Control+f');
    const readFind = panel.getByRole('textbox', { name: 'Find in note' });
    await readFind.waitFor();
    await readFind.fill('apple');
    await panel.getByRole('button', { name: 'Read', exact: true }).focus();
    await page.keyboard.press('Control+f');
    assert.equal(await readFind.evaluate(el => el === document.activeElement), true);
    await panel.getByRole('button', { name: 'Source', exact: true }).click();
    assert.equal(await page.evaluate(() => CSS.highlights?.has('pynepad-read-search') ?? false), false);
    await panel.getByRole('button', { name: 'Read', exact: true }).click();
    assert.equal(await panel.locator('.read-search').count(), 0);
    const unrelated = page.locator('.cmd-search-input');
    await unrelated.focus();
    await page.evaluate(() => {
      window.findWasPrevented = null;
      window.addEventListener('keydown', event => {
        if (event.key.toLowerCase() === 'f' && event.ctrlKey) window.findWasPrevented = event.defaultPrevented;
      });
    });
    await page.keyboard.press('Control+f');
    assert.equal(await page.evaluate(() => window.findWasPrevented), false);
    assert.equal(await panel.locator('.read-search').count(), 0);
    await page.keyboard.press('Escape');

    await panel.getByRole('button', { name: 'Source', exact: true }).click();
    await panel.getByRole('button', { name: 'Source', exact: true }).focus();
    await page.keyboard.press('Control+f');
    const sourceFind = panel.locator('.cm-search input[name="search"]');
    await sourceFind.waitFor();
    assert.equal(await sourceFind.evaluate(el => el === document.activeElement), true);
    await page.screenshot({ path: path.join(screenshotDir, 'find-panel-source.png') });
    const findPanel = panel.locator('.pyne-find-panel');
    await panel.locator('.pyne-find-replace-toggle').click();
    const getReplaceLayout = () => panel.locator('.pyne-find-replace-row').evaluate((row) => ({
      inputWidth: row.querySelector('input').getBoundingClientRect().width,
      fits: row.scrollWidth <= row.clientWidth + 1,
    }))
    async function getFindLayout() {
      return findPanel.evaluate((root) => {
        const editor = root.closest('.cm-editor')
        const query = root.querySelector('.pyne-find-query-controls')
        const actions = root.querySelector('.pyne-find-actions')
        const tools = root.querySelector('.pyne-find-tools')
        const optionsRow = root.querySelector('.pyne-find-options')
        const main = root.querySelector('.pyne-find-main')
        const optionLabels = [...root.querySelectorAll('.pyne-find-option')]
        const rect = (element) => element.getBoundingClientRect()
        const panelRect = rect(root), editorRect = rect(editor), queryRect = rect(query), actionRect = rect(actions)
        const optionTops = optionLabels.map((element) => Math.round(rect(element).top))
        return {
          width: panelRect.width,
          centerOffset: Math.abs((panelRect.left + panelRect.right - editorRect.left - editorRect.right) / 2),
          queryTop: queryRect.top,
          actionTop: actionRect.top,
          firstOptionTop: rect(optionLabels[0]).top,
          toolsFit: getComputedStyle(tools).display === 'contents' || tools.scrollWidth <= tools.clientWidth + 1,
          mainFits: main.scrollWidth <= main.clientWidth + 1,
          optionsFit: optionsRow.scrollWidth <= optionsRow.clientWidth + 1,
          optionsSingleRow: new Set(optionTops).size === 1,
        }
      })
    }
    const normalLayout = await getFindLayout()
    assert.ok(normalLayout.centerOffset < 2, `Find should be centered in the editor: ${JSON.stringify(normalLayout)}`)
    assert.equal(normalLayout.mainFits, true)
    assert.equal(normalLayout.optionsFit, true)
    assert.equal(normalLayout.optionsSingleRow, true)
    const normalReplace = await getReplaceLayout()
    assert.ok(normalReplace.inputWidth > 160, `Replace input should use the available row width: ${JSON.stringify(normalReplace)}`)
    assert.equal(normalReplace.fits, true)
    await page.setViewportSize({ width: 460, height: 760 })
    const narrowLayout = await getFindLayout()
    assert.ok(narrowLayout.centerOffset < 2, `Narrow Find should stay centered: ${JSON.stringify(narrowLayout)}`)
    assert.ok(narrowLayout.actionTop > narrowLayout.queryTop, `Narrow actions should use their designed second row: ${JSON.stringify(narrowLayout)}`)
    assert.ok(Math.abs(narrowLayout.actionTop - narrowLayout.firstOptionTop) < 5, `Narrow actions and options should share a row: ${JSON.stringify(narrowLayout)}`)
    assert.equal(narrowLayout.toolsFit, true)
    assert.equal(narrowLayout.mainFits, true)
    assert.equal(narrowLayout.optionsFit, true)
    assert.equal(narrowLayout.optionsSingleRow, true)
    const narrowReplace = await getReplaceLayout()
    assert.ok(narrowReplace.inputWidth > 80, `Narrow Replace input should retain a useful width: ${JSON.stringify(narrowReplace)}`)
    assert.equal(narrowReplace.fits, true)
    await page.setViewportSize({ width: 1280, height: 760 })
    await page.keyboard.press('Escape');
    assert.equal(await panel.locator('.cm-search').count(), 0);

    await panel.getByRole('button', { name: 'Live', exact: true }).click();
    const treeNote = page.locator('.file-tree .tree-file').filter({ hasText: 'note.md' });
    await treeNote.focus();
    await page.keyboard.press('Control+f');
    const treeFind = panel.locator('.cm-search input[name="search"]');
    await treeFind.waitFor();
    assert.equal(await treeFind.evaluate(el => el === document.activeElement), true);
    await page.keyboard.press('Escape');
  });
  await withNoteCheckPage(async ({ page, notePanel }) => {
    await page.evaluate(() => window.external('# Apple\n\napple pear ap**ple**'));
    await page.waitForFunction(() => document.querySelector('.cm-content')?.textContent.includes('pear'));
    const panel = notePanel('note.md');
    const surface = panel.locator('.cm-content');
    await surface.focus();
    await page.keyboard.press('Control+Home');
    await page.keyboard.press('Shift+ArrowRight');
    await page.keyboard.press('Control+f');
    const input = panel.locator('.cm-search input[name="search"]');
    await input.waitFor();
    assert.equal(await input.inputValue(), '#');
    await page.keyboard.press('Escape');

    await surface.focus();
    await page.keyboard.press('Control+Home');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Control+f');
    assert.equal(await input.inputValue(), 'Apple');
    await page.keyboard.press('Escape');

    await surface.focus();
    await page.keyboard.press('Control+Home');
    await page.keyboard.press('Shift+ArrowDown');
    await page.keyboard.press('Control+f');
    assert.equal(await input.inputValue(), 'Apple');
    await page.keyboard.press('Escape');

    await surface.focus();
    await page.keyboard.press('Control+Home');
    await page.keyboard.press('Control+f');
    assert.equal(await input.inputValue(), 'Apple');
    await input.fill('pear');
    await panel.locator('.pyne-find-replace-toggle').click();
    await panel.getByRole('textbox', { name: 'Replace in note' }).fill('plum');
    await panel.getByRole('button', { name: 'Replace all matches' }).click();
    await page.waitForFunction(() => document.querySelector('.cm-content')?.textContent.includes('plum'));
    assert.match(await surface.innerText(), /plum/);
    assert.equal(await page.evaluate(() => window.disk()), '# Apple\n\napple pear ap**ple**');
    await page.screenshot({ path: path.join(screenshotDir, 'find-panel-replace.png') });
  });
  await withNoteCheckPage(async ({ page, notePanel }) => {
    const panel = notePanel('note.md');
    await page.evaluate(() => window.external('word '.repeat(5000)));
    await page.waitForFunction(() => document.querySelector('.cm-content')?.textContent?.includes('word word'));
    await panel.getByRole('button', { name: 'Read', exact: true }).click();
    await page.keyboard.press('Control+f');
    await panel.getByRole('textbox', { name: 'Find in note' }).fill('word');
    await page.waitForFunction(() => document.querySelector('.read-search [role=status]')?.textContent?.includes('of 5000'));
    assert.equal(await page.evaluate(() => CSS.highlights.get('pynepad-read-search')?.size), 5000);
    for (const label of ['Previous match', 'Next match', 'Close find']) {
      assert.equal(await panel.getByRole('button', { name: label, exact: true }).locator('svg[aria-hidden="true"]').count(), 1);
    }
    const readSearch = panel.locator('.read-search');
    const readSearchCentered = async () => readSearch.evaluate((root) => {
      const surface = root.closest('.note-panel')
      const a = root.getBoundingClientRect(), b = surface.getBoundingClientRect()
      return { offset: Math.abs((a.left + a.right - b.left - b.right) / 2), fits: root.scrollWidth <= root.clientWidth + 1 }
    })
    assert.ok((await readSearchCentered()).offset < 2)
    await page.setViewportSize({ width: 460, height: 760 })
    const narrowReadSearch = await readSearchCentered()
    assert.ok(narrowReadSearch.offset < 2)
    assert.equal(narrowReadSearch.fits, true)
    await page.setViewportSize({ width: 1280, height: 760 })
    await page.screenshot({ path: path.join(screenshotDir, 'find-panel-read.png') });
    await panel.getByRole('button', { name: 'Source', exact: true }).click();
    assert.equal(await page.evaluate(() => CSS.highlights.has('pynepad-read-search')), false);
    assert.equal(await panel.locator('.read-search').count(), 0);
  });
  console.log('note find checks passed');
})().catch(error => { console.error(error); process.exit(1); });
