const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { withNoteCheckPage } = require('./helpers/noteCheckFixture.cjs');

(async () => {
  const screenshotDir = path.resolve(__dirname, '../../tmp/compact-find-final');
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
    await page.evaluate(() => { document.documentElement.dataset.theme = 'warm-charcoal'; });
    await page.screenshot({ path: path.join(screenshotDir, 'normal-dark.png') });
    await page.evaluate(() => { document.documentElement.dataset.theme = 'warm-paper'; });
    await page.screenshot({ path: path.join(screenshotDir, 'normal-light.png') });
    await page.evaluate(() => { document.documentElement.dataset.theme = 'warm-charcoal'; });
    const findPanel = panel.locator('.pyne-find-panel');
    const getReplaceLayout = () => panel.locator('.pyne-find-replace-row').evaluate(row => {
      const root = row.closest('.pyne-find-panel')
      const box = root.getBoundingClientRect()
      const find = root.querySelector('[name="search"]').getBoundingClientRect()
      const replace = row.querySelector('input').getBoundingClientRect()
      const divider = row.getBoundingClientRect().top
      return {
        inputWidth: replace.width,
        fits: row.scrollWidth <= row.clientWidth + 1,
        gaps: [
          find.top - box.top - root.clientTop,
          divider - find.bottom,
          replace.top - divider - row.clientTop,
          box.bottom - replace.bottom - root.clientTop,
        ].map(Math.round),
      }
    })
    async function getFindLayout() {
      return findPanel.evaluate((root) => {
        const editor = root.closest('.cm-editor')
        const query = root.querySelector('.pyne-find-query-controls')
        const actions = root.querySelector('.pyne-find-actions')
        const optionsRow = root.querySelector('.pyne-find-options')
        const main = root.querySelector('.pyne-find-main')
        const mainControls = [
          root.querySelector('.pyne-find-query-controls input[name="search"]'),
          root.querySelector('.pyne-find-replace-toggle'),
          root.querySelector('.cm-search-count'),
          root.querySelector('.pyne-find-previous'),
          root.querySelector('.pyne-find-next'),
          root.querySelector('.pyne-find-select-all'),
          root.querySelector('.pyne-find-more-toggle'),
          root.querySelector('.pyne-find-close'),
          ...root.querySelectorAll('.pyne-find-option'),
        ]
        const rect = (element) => element.getBoundingClientRect()
        const panelRect = rect(root), editorRect = rect(editor), queryRect = rect(query), actionRect = rect(actions)
        const visibleControls = mainControls.filter((element) => element && rect(element).height > 0)
        const rowTops = visibleControls.map((element) => Math.round(rect(element).top))
        return {
          width: panelRect.width,
          centerOffset: Math.abs((panelRect.left + panelRect.right - editorRect.left - editorRect.right) / 2),
          queryTop: queryRect.top,
          actionTop: actionRect.top,
          rowTops,
          mainFits: main.scrollWidth <= main.clientWidth + 1,
          optionsVisible: rect(optionsRow).height > 0,
          moreVisible: rect(root.querySelector('.pyne-find-more-toggle')).height > 0,
          previousVisible: rect(root.querySelector('.pyne-find-previous')).height > 0,
          nextVisible: rect(root.querySelector('.pyne-find-next')).height > 0,
          replaceToggleVisible: rect(root.querySelector('.pyne-find-replace-toggle')).height > 0,
          counterVisible: rect(root.querySelector('.cm-search-count')).height > 0,
        }
      })
    }
    const normalLayout = await getFindLayout()
    assert.ok(normalLayout.centerOffset < 2, `Find should be centered in the editor: ${JSON.stringify(normalLayout)}`)
    assert.equal(normalLayout.mainFits, true)
    assert.equal(normalLayout.optionsVisible, true)
    assert.equal(normalLayout.moreVisible, false)
    assert.ok(Math.max(...normalLayout.rowTops) - Math.min(...normalLayout.rowTops) < 8, `Normal Find controls should share a row: ${JSON.stringify(normalLayout)}`)
    await panel.locator('.pyne-find-replace-toggle').click()
    assert.equal(await panel.locator('.pyne-find-replace-row').isVisible(), true)
    const normalReplace = await getReplaceLayout()
    assert.ok(normalReplace.inputWidth > 160, `Replace input should use the available row width: ${JSON.stringify(normalReplace)}`)
    assert.equal(normalReplace.fits, true)
    assert.deepEqual(normalReplace.gaps, [6, 6, 6, 6])
    for (const action of ['next', 'all']) {
      const button = panel.locator(`.pyne-find-replace-${action}`)
      await button.hover()
      const [left, right] = await button.evaluate(el => {
        const box = el.getBoundingClientRect()
        const label = el.querySelector('.pyne-find-action-label').getBoundingClientRect()
        return [label.left - box.left, box.right - label.right]
      })
      assert.ok(left >= 7 && Math.abs(left - right) < 1, `Replace ${action} hover padding: ${left}, ${right}`)
    }
    await page.setViewportSize({ width: 460, height: 760 })
    const narrowLayout = await getFindLayout()
    assert.ok(narrowLayout.centerOffset < 2, `Narrow Find should stay centered: ${JSON.stringify(narrowLayout)}`)
    assert.equal(narrowLayout.moreVisible, true)
    assert.equal(narrowLayout.optionsVisible, false)
    assert.equal(narrowLayout.replaceToggleVisible, true)
    assert.equal(narrowLayout.previousVisible, true)
    assert.equal(narrowLayout.nextVisible, true)
    assert.equal(narrowLayout.counterVisible, true)
    assert.equal(narrowLayout.mainFits, true)
    const previousQuery = await sourceFind.inputValue()
    await sourceFind.fill('')
    await findPanel.locator('.cm-search-count').waitFor({ state: 'hidden' })
    const arrowGap = await findPanel.evaluate(root =>
      root.querySelector('.pyne-find-previous').getBoundingClientRect().left -
      root.querySelector('[name="search"]').getBoundingClientRect().right)
    assert.ok(arrowGap >= 0 && arrowGap <= 5, `Unexpected gap before the previous match arrow: ${arrowGap}`)
    await sourceFind.fill(previousQuery)
    await findPanel.locator('.cm-search-count').waitFor()
    assert.ok(Math.max(...narrowLayout.rowTops) - Math.min(...narrowLayout.rowTops) < 8, `Narrow Find controls should share one row: ${JSON.stringify(narrowLayout)}`)
    const narrowReplace = await getReplaceLayout()
    assert.ok(narrowReplace.inputWidth > 80, `Narrow Replace input should retain a useful width: ${JSON.stringify(narrowReplace)}`)
    assert.equal(narrowReplace.fits, true)
    assert.deepEqual(narrowReplace.gaps, [6, 6, 6, 6])
    await page.screenshot({ path: path.join(screenshotDir, 'narrow-dark.png') })
    await page.evaluate(() => { document.documentElement.dataset.theme = 'warm-paper'; })
    await page.screenshot({ path: path.join(screenshotDir, 'narrow-light.png') })
    await page.evaluate(() => { document.documentElement.dataset.theme = 'warm-charcoal'; })
    await panel.locator('.pyne-find-more-toggle').click()
    assert.equal(await panel.locator('.pyne-find-more-menu.is-open').count(), 1)
    for (const label of ['Match case', 'Whole word', 'Use regular expression']) {
      assert.equal(await panel.locator('.pyne-find-more-menu').getByRole('checkbox', { name: label, exact: true }).isVisible(), true)
    }
    assert.equal(await panel.locator('.pyne-find-more-menu').getByRole('button', { name: 'Select all matches', exact: true }).isVisible(), true)
    assert.equal(await panel.locator('.pyne-find-menu-previous').isVisible(), false)
    assert.equal(await panel.locator('.pyne-find-menu-next').isVisible(), false)
    assert.equal(await panel.locator('.pyne-find-menu-replace-toggle').isVisible(), false)
    const menuGeometry = await panel.locator('.pyne-find-more-menu').evaluate((menu) => {
      const panel = menu.closest('.pyne-find-panel').getBoundingClientRect()
      const rect = menu.getBoundingClientRect()
      return { inside: rect.left >= panel.left - 1 && rect.right <= panel.right + 1, fits: menu.scrollWidth <= menu.clientWidth + 1, panelWidth: panel.width, menuWidth: rect.width, scrollWidth: menu.scrollWidth, clientWidth: menu.clientWidth }
    })
    assert.equal(menuGeometry.inside, true, `Find menu should stay within the panel: ${JSON.stringify(menuGeometry)}`)
    assert.equal(menuGeometry.fits, true, `Find menu contents should fit: ${JSON.stringify(menuGeometry)}`)
    await page.screenshot({ path: path.join(screenshotDir, 'narrow-menu-dark.png') })
    await page.keyboard.press('Escape')
    assert.equal(await panel.locator('.pyne-find-more-menu.is-open').count(), 0)
    await panel.locator('.pyne-find-replace-toggle').click()
    assert.equal(await panel.locator('.pyne-find-replace-row').isVisible(), false)
    await page.setViewportSize({ width: 320, height: 760 })
    const veryNarrowLayout = await getFindLayout()
    assert.ok(veryNarrowLayout.width <= 260, `The very-narrow case should use the compact menu breakpoint: ${JSON.stringify(veryNarrowLayout)}`)
    assert.equal(veryNarrowLayout.moreVisible, true)
    assert.equal(veryNarrowLayout.previousVisible, false)
    assert.equal(veryNarrowLayout.nextVisible, false)
    assert.equal(veryNarrowLayout.counterVisible, false)
    assert.equal(veryNarrowLayout.replaceToggleVisible, false)
    assert.equal(veryNarrowLayout.mainFits, true)
    await page.screenshot({ path: path.join(screenshotDir, 'very-narrow-dark.png') })
    await page.evaluate(() => { document.documentElement.dataset.theme = 'warm-paper'; })
    await page.screenshot({ path: path.join(screenshotDir, 'very-narrow-light.png') })
    await page.evaluate(() => { document.documentElement.dataset.theme = 'warm-charcoal'; })
    await panel.locator('.pyne-find-more-toggle').click()
    for (const selector of ['.pyne-find-menu-previous', '.pyne-find-menu-next', '.pyne-find-menu-replace-toggle']) {
      assert.equal(await panel.locator(selector).isVisible(), true, `${selector} should be available in very-narrow menu`)
    }
    await panel.locator('.pyne-find-menu-replace-toggle').click()
    assert.equal(await panel.locator('.pyne-find-replace-row').isVisible(), true)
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
    await page.setViewportSize({ width: 320, height: 760 })
    assert.equal(await panel.locator('.read-search-more').isVisible(), true)
    assert.equal(await panel.locator('.read-search-actions > button[aria-label="Previous match"]').isVisible(), false)
    assert.equal(await panel.locator('.read-search-actions > button[aria-label="Next match"]').isVisible(), false)
    await panel.locator('.read-search-more').click()
    assert.equal(await panel.locator('.read-search-menu.is-open').getByRole('button', { name: 'Previous match', exact: true }).isVisible(), true)
    assert.equal(await panel.locator('.read-search-menu.is-open').getByRole('button', { name: 'Next match', exact: true }).isVisible(), true)
    const readMenuFits = await panel.locator('.read-search-menu.is-open').evaluate((menu) => {
      const parent = menu.closest('.read-search').getBoundingClientRect(), box = menu.getBoundingClientRect()
      return box.left >= parent.left - 1 && box.right <= parent.right + 1 && menu.scrollWidth <= menu.clientWidth + 1
    })
    assert.equal(readMenuFits, true, 'Read Find navigation menu should stay within its panel')
    await panel.locator('.read-search-menu.is-open').getByRole('button', { name: 'Next match', exact: true }).click()
    await page.setViewportSize({ width: 1280, height: 760 })
    await page.evaluate(() => { document.documentElement.dataset.theme = 'warm-charcoal'; })
    await page.screenshot({ path: path.join(screenshotDir, 'read-dark.png') })
    await page.evaluate(() => { document.documentElement.dataset.theme = 'warm-paper'; })
    await page.screenshot({ path: path.join(screenshotDir, 'read-light.png') })
    await panel.getByRole('button', { name: 'Source', exact: true }).click();
    assert.equal(await page.evaluate(() => CSS.highlights.has('pynepad-read-search')), false);
    assert.equal(await panel.locator('.read-search').count(), 0);
  });
  await withNoteCheckPage(async ({ page }) => {
    await page.evaluate(() => {
      const text = 'needle '.repeat(90);
      window.external(text, false, 'note.md');
      window.external(text, false, 'other.md');
    });
    await page.getByRole('button', { name: 'other.md', exact: true }).click({ button: 'right' });
    await page.locator('.context-menu').getByRole('menuitem', { name: 'Open in split view', exact: true }).click();
    const panel = page.locator('.pane-editor-slot[data-pane="right"] .note-panel[data-note-path="other.md"]');
    await panel.waitFor();
    await panel.getByRole('button', { name: 'Source', exact: true }).click();
    await page.setViewportSize({ width: 460, height: 760 });
    await panel.locator('.cm-content').focus();
    await page.keyboard.press('Control+f');
    const splitFind = panel.locator('.cm-search input[name="search"]');
    await splitFind.waitFor();
    await splitFind.fill('needle');
    const replaceTrigger = panel.locator('.pyne-find-replace-toggle')
    if (await replaceTrigger.isVisible()) await replaceTrigger.click()
    else {
      await panel.locator('.pyne-find-more-toggle').click()
      await panel.locator('.pyne-find-menu-replace-toggle').click()
    }
    const replaceInput = panel.getByRole('textbox', { name: 'Replace in note' });
    await replaceInput.fill('match');
    const replaceGeometry = await panel.locator('.pyne-find-replace-row').evaluate((row) => {
      const panel = row.closest('.pyne-find-panel').getBoundingClientRect();
      const input = row.querySelector('input').getBoundingClientRect();
      const buttons = [...row.querySelectorAll('button')].map((button) => button.getBoundingClientRect());
      return {
        fits: row.scrollWidth <= row.clientWidth + 1,
        inputInside: input.left >= panel.left - 1 && input.right <= panel.right + 1,
        buttonsInside: buttons.every((button) => button.left >= panel.left - 1 && button.right <= panel.right + 1),
        inputWidth: input.width,
      };
    });
    assert.ok(replaceGeometry.inputWidth > 80, `Split Replace input should keep a usable width: ${JSON.stringify(replaceGeometry)}`);
    assert.equal(replaceGeometry.fits, true, `Split Replace row should not overflow: ${JSON.stringify(replaceGeometry)}`);
    assert.equal(replaceGeometry.inputInside, true, `Split Replace input should stay inside the panel: ${JSON.stringify(replaceGeometry)}`);
    assert.equal(replaceGeometry.buttonsInside, true, `Split Replace buttons should stay inside the panel: ${JSON.stringify(replaceGeometry)}`);
    for (const label of ['Replace next match', 'Replace all matches']) {
      await panel.getByRole('button', { name: label, exact: true }).click({ trial: true });
    }

    await page.keyboard.press('Escape');
    await panel.locator('.note-more-menu > summary').click();
    await panel.locator('.note-more-content').getByRole('button', { name: 'Read', exact: true }).click();
    await panel.locator('.note-read').waitFor();
    await panel.locator('.note-read').focus();
    await page.keyboard.press('Control+f');
    const readInput = panel.getByRole('textbox', { name: 'Find in note' });
    await readInput.waitFor();
    await readInput.fill('needle');
    const readLayout = await panel.locator('.read-search').evaluate((root) => {
      const panel = root.getBoundingClientRect();
      const controls = root.querySelector('.read-search-controls');
      const count = root.querySelector('[role="status"]').getBoundingClientRect();
      const actions = root.querySelector('.read-search-actions');
      const actionBoxes = [...actions.querySelectorAll('button')].filter((button) => button.getBoundingClientRect().height > 0).map((button) => button.getBoundingClientRect());
      const actionRect = actions.getBoundingClientRect();
      return {
        fits: root.scrollWidth <= root.clientWidth + 1 && controls.scrollWidth <= controls.clientWidth + 1,
        countClearOfActions: count.bottom <= actionRect.top + 1 || count.top >= actionRect.bottom - 1 || count.right <= actionRect.left + 1,
        actionsInside: actionBoxes.every((button) => button.left >= panel.left - 1 && button.right <= panel.right + 1),
        count: root.querySelector('[role="status"]').textContent,
      };
    });
    assert.equal(readLayout.fits, true, `Split Read find controls should fit: ${JSON.stringify(readLayout)}`);
    assert.equal(readLayout.countClearOfActions, true, `Split Read counter should not overlap actions: ${JSON.stringify(readLayout)}`);
    assert.equal(readLayout.actionsInside, true, `Split Read actions should stay inside the panel: ${JSON.stringify(readLayout)}`);
    assert.match(readLayout.count, /of 90/);
    if (await panel.locator('.read-search-more').isVisible()) {
      await panel.locator('.read-search-more').click()
      for (const label of ['Previous match', 'Next match']) {
        await panel.locator('.read-search-menu.is-open').getByRole('button', { name: label, exact: true }).click({ trial: true })
      }
      await page.keyboard.press('Escape')
    } else {
      for (const label of ['Previous match', 'Next match']) {
        await panel.getByRole('button', { name: label, exact: true }).click({ trial: true })
      }
    }
    await panel.getByRole('button', { name: 'Close find', exact: true }).click({ trial: true })
  });
  console.log('note find checks passed');
})().catch(error => { console.error(error); process.exit(1); });
