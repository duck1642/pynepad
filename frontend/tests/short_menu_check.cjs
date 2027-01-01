const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { withNoteCheckPage } = require('./helpers/noteCheckFixture.cjs');

const output = path.resolve(__dirname, '../../tmp/short-menu');
fs.mkdirSync(output, { recursive: true });

async function menuMetrics(menu) {
  return menu.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return {
      top: Math.round(rect.top),
      bottom: Math.round(rect.bottom),
      height: Math.round(rect.height),
      clientHeight: element.clientHeight,
      scrollHeight: element.scrollHeight,
      scrollTop: element.scrollTop,
      maxHeight: getComputedStyle(element).maxHeight,
      overflowY: getComputedStyle(element).overflowY,
    };
  });
}

async function scrollToBottom(page, menu) {
  const rect = await menu.boundingBox();
  assert.ok(rect, 'menu should have visible geometry');
  await page.mouse.move(rect.x + Math.min(24, rect.width / 2), rect.y + Math.min(24, rect.height / 2));
  await page.mouse.wheel(0, 2000);
  const handle = await menu.elementHandle();
  await page.waitForFunction((element) => element.scrollTop + element.clientHeight >= element.scrollHeight - 1, handle);
}

(async () => {
  await withNoteCheckPage(async ({ page, notePanel }) => {
    const markdown = notePanel('note.md');
    await page.setViewportSize({ width: 360, height: 260 });
    const noteSummary = markdown.locator('.note-more-menu > summary');
    await noteSummary.click();
    const noteMenu = markdown.locator('.note-more-content');
    await noteMenu.waitFor();
    await page.waitForTimeout(120);
    const initialNoteMenu = await menuMetrics(noteMenu);
    assert.ok(initialNoteMenu.scrollHeight > initialNoteMenu.clientHeight, `short markdown menu should scroll: ${JSON.stringify(initialNoteMenu)}`);
    assert.equal(initialNoteMenu.overflowY, 'auto');
    const noteBounds = await noteMenu.evaluate((element) => {
      const host = element.closest('.document-host').getBoundingClientRect();
      const anchor = element.closest('details').getBoundingClientRect();
      return { available: Math.min(host.bottom, innerHeight) - anchor.bottom - 8, paneBottom: Math.min(host.bottom, innerHeight), bottom: element.getBoundingClientRect().bottom };
    });
    assert.ok(noteBounds.bottom <= noteBounds.paneBottom + 1, `markdown menu should fit in the editor clipping pane: ${JSON.stringify({ initialNoteMenu, noteBounds })}`);
    await page.screenshot({ path: path.join(output, 'note-more-short-before-wheel.png') });

    await scrollToBottom(page, noteMenu);
    const full = noteMenu.getByRole('button', { name: 'Full', exact: true });
    const fullVisible = await full.evaluate((element) => {
      const row = element.getBoundingClientRect();
      const menu = element.closest('.note-more-content').getBoundingClientRect();
      return row.top >= menu.top - 1 && row.bottom <= menu.bottom + 1;
    });
    assert.equal(fullVisible, true, 'mouse wheel should reveal the final Page width row');
    await page.screenshot({ path: path.join(output, 'note-more-wheel-to-full.png') });

    const beforeResize = await menuMetrics(noteMenu);
    await page.setViewportSize({ width: 360, height: 360 });
    await page.waitForFunction(() => innerHeight === 360);
    await page.waitForTimeout(120);
    const afterResize = await menuMetrics(noteMenu);
    assert.ok(afterResize.clientHeight > beforeResize.clientHeight, `open note menu should use the new remaining height after resize: ${JSON.stringify({ beforeResize, afterResize })}`);
    await noteMenu.evaluate((element) => { element.scrollTop = 0; });
    await noteSummary.focus();
    let reachedFull = false;
    for (let index = 0; index < 24; index += 1) {
      await page.keyboard.press('Tab');
      if (await full.evaluate((element) => element === document.activeElement)) {
        reachedFull = true;
        break;
      }
    }
    assert.equal(reachedFull, true, 'keyboard Tab should reach the final Page width row after resizing');
    const focusedFullVisible = await full.evaluate((element) => {
      const row = element.getBoundingClientRect();
      const menu = element.closest('.note-more-content').getBoundingClientRect();
      return row.top >= menu.top - 1 && row.bottom <= menu.bottom + 1;
    });
    assert.equal(focusedFullVisible, true, 'keyboard focus should scroll the final row into the menu viewport');
    await page.screenshot({ path: path.join(output, 'note-more-keyboard-full.png') });
    await page.keyboard.press('Escape');

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.getByRole('button', { name: 'sample.txt', exact: true }).click();
    const textPanel = page.locator('.note-panel[data-editor-kind="text"]');
    await textPanel.waitFor();
    await page.setViewportSize({ width: 280, height: 260 });
    const textSummary = textPanel.locator('.note-more-menu > summary');
    await textSummary.click();
    const textMenu = textPanel.locator('.note-more-content');
    await textMenu.waitFor();
    await page.waitForTimeout(100);
    const textMetrics = await menuMetrics(textMenu);
    assert.ok(textMetrics.scrollHeight > textMetrics.clientHeight, `short text menu should scroll: ${JSON.stringify(textMetrics)}`);
    await scrollToBottom(page, textMenu);
    const copy = textMenu.getByRole('button', { name: 'Copy', exact: true });
    assert.equal(await copy.evaluate((element) => {
      const row = element.getBoundingClientRect();
      const menu = element.closest('.note-more-content').getBoundingClientRect();
      return row.top >= menu.top - 1 && row.bottom <= menu.bottom + 1;
    }), true, 'mouse wheel should reveal the final Text editor row');
    await page.screenshot({ path: path.join(output, 'text-more-wheel-to-copy.png') });
    await page.keyboard.press('Escape');

    await page.setViewportSize({ width: 460, height: 300 });
    const compactSummary = page.locator('.compact-menu > summary');
    await compactSummary.click();
    const compactMenu = page.locator('.compact-menu-content');
    await compactMenu.waitFor();
    await compactMenu.locator('.view-menu > summary').click();
    const nestedView = compactMenu.locator('.view-menu-content');
    await nestedView.waitFor();
    await page.waitForTimeout(100);
    assert.equal(await nestedView.evaluate((element) => getComputedStyle(element).position), 'absolute');
    const nestedViewMetrics = await nestedView.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return {
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
        maxHeight: element.style.maxHeight || getComputedStyle(element).maxHeight,
        overflowY: getComputedStyle(element).overflowY,
        scrollHeight: element.scrollHeight,
        clientHeight: element.clientHeight,
      };
    });
    assert.ok(
      nestedViewMetrics.left >= -1 && nestedViewMetrics.right <= 461 && nestedViewMetrics.top >= -1 && nestedViewMetrics.bottom <= 301,
      `compact View side flyout should fit in the 460x300 viewport: ${JSON.stringify(nestedViewMetrics)}`,
    );
    assert.ok(
      nestedViewMetrics.maxHeight && nestedViewMetrics.maxHeight !== 'none',
      `compact View side flyout should have a bounded maxHeight: ${JSON.stringify(nestedViewMetrics)}`,
    );
    assert.ok(
      nestedViewMetrics.scrollHeight > nestedViewMetrics.clientHeight,
      `compact View side flyout should scroll in 460x300 viewport: ${JSON.stringify(nestedViewMetrics)}`,
    );
    await scrollToBottom(page, nestedView);
    assert.ok((await menuMetrics(nestedView)).scrollTop > 0, 'compact View side flyout should scroll to reveal its bottom items on wheel');
    await page.screenshot({ path: path.join(output, 'compact-view-wheel.png') });
    await page.keyboard.press('Escape');

    await page.setViewportSize({ width: 600, height: 240 });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const fileTree = page.locator('.file-tree');
    const toggleFiles = page.getByRole('button', { name: 'Toggle left sidebar', exact: true });
    if (await toggleFiles.getAttribute('aria-pressed') === 'false') await toggleFiles.click();
    await fileTree.waitFor({ state: 'visible' });
    await fileTree.locator('.sort-control > summary').click();
    const sortMenu = fileTree.locator('.sort-menu');
    await sortMenu.waitFor();
    const sortMetrics = await menuMetrics(sortMenu);
    assert.ok(sortMetrics.scrollHeight > sortMetrics.clientHeight, `short sort menu should scroll: ${JSON.stringify(sortMetrics)}`);
    await scrollToBottom(page, sortMenu);
    await page.screenshot({ path: path.join(output, 'sort-menu-wheel.png') });
    await page.keyboard.press('Escape');

    await page.setViewportSize({ width: 600, height: 220 });
    await page.getByRole('button', { name: 'note.md', exact: true }).click({ button: 'right' });
    const contextMenu = page.locator('.context-menu[role="menu"]');
    await contextMenu.waitFor();
    await page.waitForTimeout(120);
    const contextMetrics = await menuMetrics(contextMenu);
    assert.ok(contextMetrics.scrollHeight > contextMetrics.clientHeight, `short context menu should scroll: ${JSON.stringify(contextMetrics)}`);
    await scrollToBottom(page, contextMenu);
    assert.equal(await contextMenu.isVisible(), true, 'wheel over an overflowing context menu should not close it');
    await page.keyboard.press('End');
    const deleteItem = contextMenu.getByRole('menuitem', { name: 'Delete', exact: true });
    assert.equal(await deleteItem.evaluate((element) => element === document.activeElement), true, 'End should focus the last context menu action');
    assert.equal(await contextMenu.isVisible(), true);
    await page.screenshot({ path: path.join(output, 'context-menu-wheel-keyboard.png') });

    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'note.md', exact: true }).click({ button: 'right' });
    await contextMenu.waitFor();
    await page.mouse.move(8, 180);
    await page.mouse.wheel(0, 120);
    await contextMenu.waitFor({ state: 'detached' });
  }, { textFile: true });
  console.log(`short menu checks passed; screenshots: ${output}`);
})().catch((error) => { console.error(error); process.exit(1); });
