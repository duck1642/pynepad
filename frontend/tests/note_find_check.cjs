const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { withNoteCheckPage } = require('./helpers/noteCheckFixture.cjs');

(async () => {
  const screenshotDir = path.resolve(__dirname, '../../tmp/editor-find-final');
  fs.mkdirSync(screenshotDir, { recursive: true });
  await withNoteCheckPage(async ({ page, notePanel }) => {
    await page.evaluate(() => window.external('# Apple\n\napple pear ap**ple**'));
    await page.waitForFunction(() => document.querySelector('.cm-content')?.textContent.includes('pear'));
    const panel = notePanel('note.md');
    for (const mode of ['Source', 'Live', 'Read']) {
      await panel.locator('.note-mode-group').getByRole('button', { name: mode, exact: true }).click();
      const surface = mode === 'Read' ? panel.locator('.note-content.read-mode .cm-content') : panel.locator('.cm-content');
      if (mode !== 'Read') await surface.focus();
      else await surface.evaluate(el => {
        const heading = el.querySelector('.cm-lp-h1') || el.querySelector('h1');
        const walker = document.createTreeWalker(heading, NodeFilter.SHOW_TEXT);
        const text = walker.nextNode();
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
        for (const label of ['Previous match', 'Next match', 'Close find']) {
          const button = panel.getByRole('button', { name: label, exact: true });
          assert.equal(await button.locator('svg[aria-hidden="true"]').count(), 1, `${label} should use the shared SVG icon style`);
        }
        for (const label of ['Match case', 'Whole word', 'Use regular expression']) {
          const option = panel.locator('.pyne-find-option').filter({ has: page.getByRole('checkbox', { name: label, exact: true }) });
          assert.equal(await option.getAttribute('title'), label);
          assert.equal(await option.locator('span').innerText(), { 'Match case': 'Aa', 'Whole word': 'ab', 'Use regular expression': '.*' }[label]);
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
      await input.fill('');
      await page.waitForFunction(el => el.textContent === 'No results', await counter.elementHandle());
      await input.fill('apple');
      await page.waitForFunction(([el, count]) => el?.textContent?.includes('/ ' + count), [await counter.elementHandle(), mode === 'Read' ? 3 : 2]);
      await page.keyboard.press('Enter');
      await page.waitForTimeout(100);
      assert.match(await counter.innerText(), mode === 'Read' ? /[123] \/ 3/ : /[12] \/ 2/);
      await input.fill('missing');
      await page.waitForFunction(el => el?.textContent === 'No results', await counter.elementHandle());
      await page.keyboard.press('Escape');
      assert.equal(await input.count(), 0);
      if (mode === 'Read') assert.equal(await surface.evaluate(el => getComputedStyle(el).outlineStyle), 'none');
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
    const toggle = findPanel.locator('.pyne-find-replace-toggle')
    const originalQuery = await sourceFind.inputValue()
    for (const width of [1280, 480, 460, 320]) {
      await page.setViewportSize({ width, height: 760 })
      await sourceFind.fill('apple')
      const query = await sourceFind.boundingBox()
      const arrow = await toggle.boundingBox()
      for (const [value, status] of [['missing', 'No results'], ['', 'No results'], ['apple', '/ 2']]) {
        await sourceFind.fill(value)
        await page.waitForFunction(([el, value]) => el.textContent.endsWith(value), [await findPanel.locator('.cm-search-count').elementHandle(), status])
        assert.deepEqual(await sourceFind.boundingBox(), query)
      }
      await toggle.click()
      assert.deepEqual(await toggle.boundingBox(), arrow)
      assert.deepEqual(await sourceFind.boundingBox(), query)
      const replace = await findPanel.locator('[name=replace]').boundingBox()
      assert.equal(replace.x, query.x)
      assert.ok(replace.width >= 80 && replace.y > query.y)
      if (width === 1280) assert.equal(replace.width, query.width)
      const layout = await findPanel.evaluate(root => {
        const editor = root.closest('.cm-editor')
        const box = root.getBoundingClientRect()
        const controls = [...root.querySelectorAll('button, label, .field')]
        return {
          fullWidth: Math.abs(box.width - editor.clientWidth) < 2,
          above: box.bottom <= editor.querySelector('.cm-scroller').getBoundingClientRect().top + 1,
          paper: getComputedStyle(root).backgroundColor === getComputedStyle(root.closest('.note-panel')).backgroundColor,
          fits: root.scrollWidth <= root.clientWidth + 1 && controls.every(el => {
            const r = el.getBoundingClientRect()
            return r.width > 0 && r.left >= box.left && r.right <= box.right
          })
        }
      })
      assert.deepEqual(layout, { fullWidth: true, above: true, paper: true, fits: true }, JSON.stringify({width, layout}))
      for (const theme of ['warm-paper', 'warm-charcoal']) {
        await page.evaluate(theme => { document.documentElement.dataset.theme = theme }, theme)
        await page.mouse.move(0, 0)
        await findPanel.screenshot({ path: path.join(screenshotDir, `find-${width}-${theme}.png`) })
      }
      if (width === 1280) {
        await page.keyboard.press('Control+p')
        const dropdown = page.locator('.cmd-search-dropdown')
        await dropdown.waitFor()
        const y = query.y + query.height / 2
        assert.ok(await dropdown.evaluate((menu, y) => {
          const box = menu.getBoundingClientRect()
          return menu.contains(document.elementFromPoint(box.left + box.width / 2, y))
        }, y), 'Global search must receive clicks above Find')
        await page.keyboard.press('Escape')
        await dropdown.waitFor({ state: 'detached' })
      }
      await toggle.click()
    }
    await page.setViewportSize({ width: 1280, height: 760 })
    await sourceFind.fill(originalQuery)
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
    const scroll = panel.locator('.cm-scroller')
    for (const close of ['Escape', 'button']) {
      await scroll.evaluate(el => { el.scrollTop = 2500 })
      await page.keyboard.press('Control+f')
      await panel.getByRole('textbox', { name: 'Find in note' }).fill('word')
      await page.waitForFunction(el => el.scrollTop < 200, await scroll.elementHandle())
      const navigatedTop = await scroll.evaluate(el => el.scrollTop)
      if (close === 'Escape') await page.keyboard.press('Escape')
      else await panel.getByRole('button', { name: 'Close find' }).click()
      await page.waitForTimeout(100)
      assert.ok(Math.abs(await scroll.evaluate(el => el.scrollTop) - navigatedTop) <= 20, `Read Find close (${close}) should preserve the navigated scroll position`)
    }
    await page.evaluate(() => window.external(Array.from({ length: 120 }, (_, i) => `Paragraph ${i + 1}: filler text for reading scroll stability.`).join('\n\n') + '\n\nTarget marker deep in the note.\n\n' + Array.from({ length: 120 }, (_, i) => `Trailing paragraph ${i + 1}: keeps the target away from the bottom edge.`).join('\n\n')))
    await page.waitForFunction(() => document.querySelector('.note-content.read-mode .cm-content')?.textContent?.includes('Target marker deep in the note.'))
    await scroll.evaluate(el => { el.scrollTop = 0 })
    await page.keyboard.press('Control+f')
    await panel.getByRole('textbox', { name: 'Find in note' }).fill('Target marker')
    await page.waitForFunction(el => el.scrollTop > 100, await scroll.elementHandle())
    const farMatchTop = await scroll.evaluate(el => el.scrollTop)
    await page.keyboard.press('Escape')
    await page.waitForTimeout(100)
    const afterEscapeTop = await scroll.evaluate(el => el.scrollTop)
    assert.ok(afterEscapeTop > 100 && Math.abs(afterEscapeTop - farMatchTop) <= 20, `Closing Read Find with Escape must keep scroll near navigated match (before=${farMatchTop}, after=${afterEscapeTop})`)
    await page.evaluate(() => window.external('word '.repeat(5000)))
    await page.waitForFunction(() => document.querySelector('.note-content.read-mode .cm-content')?.textContent?.includes('word word'))
    await page.keyboard.press('Control+f');
    await panel.getByRole('textbox', { name: 'Find in note' }).fill('word');
    await page.waitForFunction(() => document.querySelector('.read-search [role=status]')?.textContent?.includes('/ 5000'));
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
    await page.waitForFunction(root => root.scrollWidth <= root.clientWidth + 1, await readSearch.elementHandle())
    const narrowReadSearch = await readSearchCentered()
    assert.ok(narrowReadSearch.offset < 2)
    assert.equal(narrowReadSearch.fits, true)
    await page.setViewportSize({ width: 320, height: 760 })
    await page.waitForFunction(root => root.scrollWidth <= root.clientWidth + 1, await readSearch.elementHandle())
    assert.equal((await readSearchCentered()).fits, true)
    await readSearch.getByRole('button', { name: 'Next match' }).click()
    assert.equal(await readSearch.evaluate(root => root.getBoundingClientRect().bottom <= root.nextElementSibling.getBoundingClientRect().top + 1), true)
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
    await replaceTrigger.click()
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
    await panel.locator('.note-content.read-mode .cm-content').waitFor();
    await panel.locator('.note-content.read-mode .cm-content').focus();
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
    assert.match(readLayout.count, /\/ 90/);
    for (const label of ['Previous match', 'Next match']) {
      await panel.getByRole('button', { name: label, exact: true }).click({ trial: true })
    }
    await panel.getByRole('button', { name: 'Close find', exact: true }).click({ trial: true })
  });
  console.log('note find checks passed');
})().catch(error => { console.error(error); process.exit(1); });
