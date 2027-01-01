const assert = require('node:assert/strict');
const { withLivePreviewPage } = require('./helpers/livePreviewFixture.cjs');

(async () => {
  await withLivePreviewPage(async ({ page, panel, pageErrors }) => {
    // 9. Table checks on live.md: rounded content-fit grid, cell editing, hover-only + add row/col, wide scroll, Read parity
    await page.getByRole('button', { name: 'live.md', exact: true }).click();
    await panel.evaluate((root) => {
      const content = root.querySelector('.cm-content');
      let tile = content?.cmTile || null;
      while (tile && tile.parent) tile = tile.parent;
      const view = tile?.view;
      if (!view) throw new Error('CodeMirror view unavailable');
      const pos = view.state.doc.toString().indexOf('| Name | Role |');
      if (pos < 0) throw new Error('Table fixture missing');
      root.querySelector('.cm-scroller').scrollTop = view.lineBlockAt(pos).top;
    });
    await page.waitForTimeout(100);
    await panel.locator('.cm-lp-table').waitFor();
    const tableMetrics = await panel.evaluate((root) => {
      const tbl = root.querySelector('.cm-lp-table');
      const editor = root.querySelector('.cm-content');
      const addCol = root.querySelector('.cm-lp-table-add-col');
      const addRow = root.querySelector('.cm-lp-table-add-row');
      return {
        borderRadius: getComputedStyle(tbl).borderRadius,
        tableWidth: tbl.getBoundingClientRect().width,
        editorWidth: editor.getBoundingClientRect().width,
        addColOpacity: getComputedStyle(addCol).opacity,
        addRowOpacity: getComputedStyle(addRow).opacity,
      };
    });
    assert.equal(tableMetrics.borderRadius, '8px');
    assert.ok(tableMetrics.tableWidth < tableMetrics.editorWidth, 'Short table should be content-fit, narrower than editor');
    assert.equal(tableMetrics.addColOpacity, '0');
    assert.equal(tableMetrics.addRowOpacity, '0');

    // Edit first body cell and verify Save becomes enabled WHILE focus stays in cell
    const saveBtn = panel.locator('.note-more-menu button[aria-label="Save"]');
    if (!(await saveBtn.isDisabled())) {
      await panel.locator('.note-more-menu > summary').click();
      await saveBtn.click();
      await page.waitForFunction(() => {
        const btn = document.querySelector('.note-panel[data-note-path="live.md"] button[aria-label="Save"]');
        return btn && btn.disabled;
      });
    }
    assert.equal(await saveBtn.isDisabled(), true, 'Save should start disabled before table edit');
    const firstTableCell = panel.locator('.cm-lp-table tbody td').first();
    const firstCellTextBox = await firstTableCell.evaluate((cell) => {
      const range = document.createRange();
      range.selectNodeContents(cell);
      const rect = range.getBoundingClientRect();
      return { left: rect.left, right: rect.right, y: rect.top + rect.height / 2 };
    });
    await page.mouse.move(firstCellTextBox.left + 1, firstCellTextBox.y);
    await page.mouse.down();
    await page.mouse.move(firstCellTextBox.right - 1, firstCellTextBox.y, { steps: 5 });
    await page.mouse.up();
    const selectedByDrag = await firstTableCell.evaluate((cell) => {
      const content = cell.querySelector('.cm-editor .cm-content');
      let tile = content?.cmTile ?? null;
      while (tile?.parent) tile = tile.parent;
      const editor = tile?.view;
      return editor
        ? editor.state.doc.sliceString(editor.state.selection.main.from, editor.state.selection.main.to)
        : window.getSelection()?.toString() ?? '';
    });
    assert.equal(selectedByDrag, 'Alpha', `Dragging from the first cell click selects its text; selected ${JSON.stringify(selectedByDrag)}`);
    const secondCellTextBox = await firstTableCell.evaluate((cell) => {
      const rect = cell.getBoundingClientRect();
      return { x: rect.left + 28, y: rect.top + rect.height / 2 };
    });
    await page.mouse.dblclick(secondCellTextBox.x, secondCellTextBox.y);
    const selectedByDoubleClick = await firstTableCell.evaluate((cell) => {
      const content = cell.querySelector('.cm-editor .cm-content');
      let tile = content?.cmTile ?? null;
      while (tile?.parent) tile = tile.parent;
      const editor = tile?.view;
      return editor
        ? editor.state.doc.sliceString(editor.state.selection.main.from, editor.state.selection.main.to)
        : window.getSelection()?.toString() ?? '';
    });
    assert.equal(selectedByDoubleClick, 'Alpha', `Double-clicking a cell word selects it; selected ${JSON.stringify(selectedByDoubleClick)}`);
    await page.keyboard.press('Control+a');
    await page.keyboard.type('EditedCell');
    await page.waitForTimeout(80);
    assert.equal(await saveBtn.isDisabled(), false, 'Save must become enabled immediately on cell input before blur');
    assert.equal(
      await firstTableCell.evaluate((el) => el.querySelector('.cm-editor')?.contains(document.activeElement) ?? false),
      true,
      'The table cell subview must keep focus during live CM sync',
    );

    await page.waitForTimeout(600);
    await page.keyboard.press('End');
    await page.keyboard.type('!');
    await page.waitForFunction(() => document.querySelector('.note-panel[data-note-path="live.md"] .cm-lp-table tbody td')?.textContent === 'EditedCell!');
    await page.keyboard.press('Control+z');
    await page.waitForFunction(() => document.querySelector('.note-panel[data-note-path="live.md"] .cm-lp-table tbody td')?.textContent === 'EditedCell');
    assert.equal(
      await firstTableCell.evaluate((el) => el.querySelector('.cm-editor')?.contains(document.activeElement) ?? false),
      true,
      'Undo from a table subview must keep the cell editor focused and synchronized',
    );
    await page.keyboard.press('Control+y');
    await page.waitForFunction(() => document.querySelector('.note-panel[data-note-path="live.md"] .cm-lp-table tbody td')?.textContent === 'EditedCell!');

    await page.evaluate(() => {
      window.__tableCopiedText = null;
      document.addEventListener('copy', (event) => {
        window.__tableCopiedText = event.clipboardData?.getData('text/plain') ?? null;
      }, { once: true });
    });
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Control+c');
    await page.waitForFunction(() => window.__tableCopiedText === 'EditedCell!');
    const pasteHandled = await page.evaluate(() => {
      const target = document.activeElement;
      const clipboardData = new DataTransfer();
      clipboardData.setData('text/plain', 'Clipboard\nProbe');
      const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData });
      target?.dispatchEvent(event);
      return event.defaultPrevented;
    });
    assert.equal(pasteHandled, true, 'The CodeMirror cell subview handles clipboard paste');
    await page.waitForFunction(() => document.querySelector('.note-panel[data-note-path="live.md"] .cm-lp-table tbody td')?.textContent === 'Clipboard Probe');
    assert.equal(
      await panel.evaluate((root) => {
        let tile = root.querySelector('.cm-content')?.cmTile ?? null;
        while (tile && tile.parent) tile = tile.parent;
        return tile?.view.state.doc.toString().includes('| Clipboard Probe |') ?? false;
      }),
      true,
      'Pasting multiple lines into a cell is flattened before it reaches the main Markdown document',
    );
    await page.keyboard.press('Control+a');
    await page.keyboard.type('EditedCell');
    await page.waitForFunction(() => document.querySelector('.note-panel[data-note-path="live.md"] .cm-lp-table tbody td')?.textContent === 'EditedCell');

    await page.keyboard.press('Tab');
    assert.equal(
      await panel.locator('.cm-lp-table tbody tr').first().locator('td').nth(1).evaluate((el) => el.querySelector('.cm-editor')?.contains(document.activeElement) ?? false),
      true,
      'Tab moves focus to the next table cell',
    );
    assert.equal(await firstTableCell.textContent(), 'EditedCell', 'Leaving a cell restores its text after destroying the subview');
    await page.keyboard.press('Shift+Tab');
    assert.equal(
      await firstTableCell.evaluate((el) => el.querySelector('.cm-editor')?.contains(document.activeElement) ?? false),
      true,
      'Shift+Tab moves focus back to the previous table cell',
    );

    const blankTableCell = panel.locator('.cm-lp-table tbody tr').first().locator('td').nth(1);
    await blankTableCell.click();
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Backspace');
    await page.waitForTimeout(80);
    assert.equal(await saveBtn.isDisabled(), false, 'Clearing a table cell should mark the note dirty');
    await panel.locator('.cm-line').last().click();
    await page.waitForTimeout(120);

    // Clicking the empty gutter to the right of a short table must not jump the caret below the table.
    await panel.evaluate((root) => {
      const content = root.querySelector('.cm-content');
      let tile = content?.cmTile || null;
      while (tile && tile.parent) tile = tile.parent;
      tile?.view.dispatch({ selection: { anchor: 0 } });
      root.querySelector('.cm-lp-table-block').scrollIntoView({ block: 'center' });
    });
    await page.waitForTimeout(80);
    const liveRightClick = await panel.evaluate((root) => {
      const content = root.querySelector('.cm-content');
      const fit = root.querySelector('.cm-lp-table-fit');
      const cr = content.getBoundingClientRect();
      const fr = fit.getBoundingClientRect();
      return { x: Math.min(cr.right - 20, fr.right + 120), y: fr.top + 20 };
    });
    await page.mouse.click(liveRightClick.x, liveRightClick.y);
    await page.waitForTimeout(80);
    const liveAfterRightClick = await panel.evaluate((root) => {
      const content = root.querySelector('.cm-content');
      let tile = content?.cmTile || null;
      while (tile && tile.parent) tile = tile.parent;
      const view = tile?.view;
      return {
        head: view.state.selection.main.head,
        lineNumber: view.state.doc.lineAt(view.state.selection.main.head).number,
      };
    });
    assert.equal(liveAfterRightClick.head, 0, 'Clicking right of the table must not jump the caret below the table');
    assert.equal(liveAfterRightClick.lineNumber, 1);

    // Clicking directly below the table still places the caret after the table.
    const liveBelowClick = await panel.evaluate((root) => {
      const block = root.querySelector('.cm-lp-table-block');
      const br = block.getBoundingClientRect();
      return { x: br.left + 20, y: br.bottom + 14 };
    });
    await page.mouse.click(liveBelowClick.x, liveBelowClick.y);
    await page.waitForTimeout(80);
    const liveAfterBelowClick = await panel.evaluate((root) => {
      const content = root.querySelector('.cm-content');
      let tile = content?.cmTile || null;
      while (tile && tile.parent) tile = tile.parent;
      const view = tile?.view;
      return view.state.doc.lineAt(view.state.selection.main.head).number;
    });
    assert.ok(liveAfterBelowClick > 1, 'Clicking below the table must still place the caret below the table');

    // Hover add-col zone to add columns until wide, then hover add-row zone
    const addColZone = panel.locator('.cm-lp-table-add-col-zone');
    for (let i = 0; i < 6; i++) {
      await addColZone.hover();
      await panel.locator('.cm-lp-table-add-col').click();
      await page.waitForTimeout(60);
    }
    assert.equal(await panel.locator('.cm-lp-table thead th').count(), 8);
    const wideMetrics = await panel.evaluate((root) => {
      const scroll = root.querySelector('.cm-lp-table-scroll');
      const tbl = root.querySelector('.cm-lp-table');
      const addColBtn = root.querySelector('.cm-lp-table-add-col');
      const block = root.querySelector('.cm-lp-table-block');
      return {
        scrollClientW: scroll.clientWidth,
        tableW: tbl.getBoundingClientRect().width,
        addColRight: addColBtn.getBoundingClientRect().right,
        blockRight: block.getBoundingClientRect().right,
      };
    });
    assert.ok(wideMetrics.tableW > wideMetrics.scrollClientW, 'Wide table should overflow horizontally inside .cm-lp-table-scroll');
    assert.ok(wideMetrics.addColRight <= wideMetrics.blockRight + 2, 'Add-column button must stay inside table block bounds');

    await panel.locator('.cm-lp-table-add-row-zone').hover();
    await panel.locator('.cm-lp-table-add-row').click();
    await page.waitForTimeout(80);
    assert.equal(await panel.locator('.cm-lp-table tbody tr').count(), 3);
    assert.deepEqual(
      await panel.locator('.cm-lp-table tbody tr').last().locator('td').allTextContents(),
      ['', '', '', '', '', '', '', ''],
      'The added row starts with all cells empty',
    );

    // Save the empty cell and row through the editor's Save action, then verify the persisted Markdown.
    await panel.locator('.note-more-menu > summary').click();
    await saveBtn.click();
    await page.waitForFunction(() => {
      const btn = document.querySelector('.note-panel[data-note-path="live.md"] button[aria-label="Save"]');
      return btn?.disabled && window.disk('live.md')?.includes('| Column 8 |');
    });
    const persistedTable = await page.evaluate(() => window.disk('live.md'));
    assert.ok(persistedTable.includes('| EditedCell |  |  |  |  |  |  |  |'), 'Empty body cell is saved as an empty Markdown cell');
    assert.ok(persistedTable.includes('|  |  |  |  |  |  |  |  |'), 'Added empty row is saved with all table columns');

    // Verify Read mode renders the updated table on the unified read-only surface
    await panel.getByRole('button', { name: 'Read', exact: true }).click();
    await panel.locator('.note-content.read-mode .cm-lp-table').waitFor();
    assert.equal(await panel.locator('.note-content.read-mode .cm-lp-table tbody td').first().textContent(), 'EditedCell');
    assert.equal(await panel.locator('.note-content.read-mode .cm-lp-table thead th').count(), 8);
    assert.equal(
      await panel.locator('.note-content.read-mode .cm-lp-table').evaluate((el) => getComputedStyle(el).borderRadius),
      '8px',
    );
    // Clicking a cell in Read mode must not open the cell subview editor
    await panel.locator('.note-content.read-mode .cm-lp-table tbody td').first().click();
    assert.equal(await panel.locator('.cm-lp-table-cell-editing').count(), 0);

    // 10. Malformed table with extra body cells stays raw Markdown (no silent data loss)
    await page.getByRole('button', { name: 'extra_table.md', exact: true }).click();
    const extraPanel = page.locator('.note-panel[data-note-path="extra_table.md"]');
    await extraPanel.locator('.note-content.live-preview .cm-content').waitFor();
    assert.equal(await extraPanel.locator('.cm-lp-table').count(), 0);
    const extraText = await extraPanel.locator('.cm-content').textContent();
    assert.ok(extraText.includes('KeepThirdCell'), `Expected extra 3rd cell preserved, got: ${extraText}`);

    // 11. Table row & column deletion via right-click context menu + undo + 1-column disable
    await page.getByRole('button', { name: 'table_delete.md', exact: true }).click();
    const delPanel = page.locator('.note-panel[data-note-path="table_delete.md"]');
    await delPanel.locator('.cm-lp-table').waitFor();

    // Right-click body cell -> verify keyboard focus & navigation -> Escape
    await delPanel.locator('.cm-lp-table tbody tr').first().locator('td').first().click({ button: 'right' });
    const tableMenu = page.locator('.cm-lp-table-menu');
    await tableMenu.waitFor();
    assert.equal(await tableMenu.getByRole('menuitem', { name: 'Delete row' }).isDisabled(), false);
    assert.equal(await tableMenu.getByRole('menuitem', { name: 'Delete column' }).isDisabled(), false);
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Delete row');
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Delete column');
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Delete row');
    await page.keyboard.press('ArrowUp');
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Delete column');
    await page.keyboard.press('Home');
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Delete row');
    await page.keyboard.press('End');
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Delete column');
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.cm-lp-table-menu').count(), 0);

    // Right-click body cell -> Delete row -> Delete last remaining body row -> undo both
    await delPanel.locator('.cm-lp-table tbody tr').first().locator('td').first().click({ button: 'right' });
    await tableMenu.waitFor();
    await tableMenu.getByRole('menuitem', { name: 'Delete row' }).click();
    await page.waitForTimeout(550);
    assert.equal(await delPanel.locator('.cm-lp-table tbody tr').count(), 1);
    assert.equal(await delPanel.locator('.cm-lp-table tbody td').first().textContent(), 'A2');
    const afterDeleteFocus = await delPanel.evaluate((root) => {
      return {
        cellFocused: Boolean(document.activeElement?.closest('.cm-lp-table tbody td')),
        focusedCellText: document.activeElement?.textContent ?? null,
      };
    });
    assert.equal(afterDeleteFocus.cellFocused, true, 'Deleting a row returns focus to the surviving table cell');
    assert.equal(afterDeleteFocus.focusedCellText, 'A2', 'The same row position receives focus after deleting the first row');

    await delPanel.locator('.cm-lp-table tbody tr').first().locator('td').first().click({ button: 'right' });
    await tableMenu.waitFor();
    await tableMenu.getByRole('menuitem', { name: 'Delete row' }).click();
    await page.waitForTimeout(80);
    assert.equal(await delPanel.locator('.cm-lp-table tbody tr').count(), 0);
    assert.deepEqual(await delPanel.locator('.cm-lp-table thead th').allTextContents(), ['Col1', 'Col2', 'Col3']);
    const emptyTableCaret = await delPanel.evaluate((root) => {
      const content = root.querySelector('.cm-content');
      let tile = content?.cmTile || null;
      while (tile && tile.parent) tile = tile.parent;
      const view = tile?.view;
      return { focused: document.activeElement === content, atDocumentEnd: Boolean(view && view.state.selection.main.head === view.state.doc.length) };
    });
    assert.equal(emptyTableCaret.focused, true, 'Deleting the last body row returns focus to the source editor');
    assert.equal(emptyTableCaret.atDocumentEnd, true, 'With no body row left, the caret sits at the safe end of the table');

    await page.keyboard.press('Control+z');
    await page.waitForTimeout(80);
    assert.equal(await delPanel.locator('.cm-lp-table tbody tr').count(), 1);
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(80);
    assert.equal(await delPanel.locator('.cm-lp-table tbody tr').count(), 2);
    assert.equal(await delPanel.locator('.cm-lp-table tbody td').first().textContent(), 'A1');

    // Right-click header cell -> only Delete column -> verify thead & tbody -> undo
    await delPanel.locator('.cm-lp-table thead th').nth(1).click({ button: 'right' });
    await tableMenu.waitFor();
    assert.equal(await tableMenu.getByRole('menuitem', { name: 'Delete row' }).count(), 0);
    await tableMenu.getByRole('menuitem', { name: 'Delete column' }).click();
    await page.waitForTimeout(80);
    assert.deepEqual(await delPanel.locator('.cm-lp-table thead th').allTextContents(), ['Col1', 'Col3']);
    assert.deepEqual(await delPanel.locator('.cm-lp-table tbody tr').nth(0).locator('td').allTextContents(), ['A1', 'C1']);
    assert.deepEqual(await delPanel.locator('.cm-lp-table tbody tr').nth(1).locator('td').allTextContents(), ['A2', 'C2']);

    await page.keyboard.press('Control+z');
    await page.waitForTimeout(80);
    assert.deepEqual(await delPanel.locator('.cm-lp-table thead th').allTextContents(), ['Col1', 'Col2', 'Col3']);

    // Delete columns from body and header down to 1 column -> verify tbody cells & 1-column disable
    await delPanel.locator('.cm-lp-table tbody tr').first().locator('td').first().click({ button: 'right' });
    await tableMenu.waitFor();
    await tableMenu.getByRole('menuitem', { name: 'Delete column' }).click();
    await page.waitForTimeout(80);
    assert.deepEqual(await delPanel.locator('.cm-lp-table thead th').allTextContents(), ['Col2', 'Col3']);
    assert.deepEqual(await delPanel.locator('.cm-lp-table tbody tr').nth(0).locator('td').allTextContents(), ['B1', 'C1']);
    assert.deepEqual(await delPanel.locator('.cm-lp-table tbody tr').nth(1).locator('td').allTextContents(), ['B2', 'C2']);

    await delPanel.locator('.cm-lp-table thead th').first().click({ button: 'right' });
    await tableMenu.waitFor();
    await tableMenu.getByRole('menuitem', { name: 'Delete column' }).click();
    await page.waitForTimeout(80);
    assert.deepEqual(await delPanel.locator('.cm-lp-table thead th').allTextContents(), ['Col3']);
    assert.deepEqual(await delPanel.locator('.cm-lp-table tbody tr').nth(0).locator('td').allTextContents(), ['C1']);
    assert.deepEqual(await delPanel.locator('.cm-lp-table tbody tr').nth(1).locator('td').allTextContents(), ['C2']);

    await delPanel.locator('.cm-lp-table thead th').first().click({ button: 'right' });
    await tableMenu.waitFor();
    assert.equal(await tableMenu.getByRole('menuitem', { name: 'Delete column' }).isDisabled(), true);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.cm-lp-table-menu').count(), 0);

    // Clicking outside also dismisses the menu
    await delPanel.locator('.cm-lp-table tbody td').first().click({ button: 'right' });
    await tableMenu.waitFor();
    await page.locator('.status-bar').click();
    await page.waitForTimeout(50);
    assert.equal(await page.locator('.cm-lp-table-menu').count(), 0);

    // After row deletion, the surviving cell gets the text caret and remains editable.
    await delPanel.locator('.cm-lp-table tbody tr').first().locator('td').first().click({ button: 'right' });
    await tableMenu.waitFor();
    await tableMenu.getByRole('menuitem', { name: 'Delete row' }).click();
    await page.waitForFunction(() => {
      const rows = document.querySelectorAll('.note-panel[data-note-path="table_delete.md"] .cm-lp-table tbody tr');
      return rows.length === 1 && rows[0].textContent?.includes('C2');
    });
    await page.waitForFunction(() => document.activeElement?.matches('.cm-lp-table-cell-editing .cm-content') && document.activeElement.textContent === 'C2');
    await page.keyboard.type('Caret');
    assert.equal(await delPanel.locator('.cm-lp-table tbody tr').first().locator('td').first().textContent(), 'CaretC2');
    await delPanel.locator('.note-more-menu > summary').click();
    await delPanel.locator('.note-more-menu button[aria-label="Save"]').click();
    await page.waitForFunction(() => window.disk('table_delete.md')?.includes('| CaretC2 |'));


    // On a table-only document, clicking the empty gutter to the right must not produce a giant block-height caret.
    await page.waitForTimeout(80);
    await delPanel.evaluate((root) => {
      const content = root.querySelector('.cm-content');
      let tile = content?.cmTile || null;
      while (tile && tile.parent) tile = tile.parent;
      tile?.view.dispatch({ selection: { anchor: 0 } });
      content.blur();
    });
    const delRightClick = await delPanel.evaluate((root) => {
      const content = root.querySelector('.cm-content');
      const fit = root.querySelector('.cm-lp-table-fit');
      const cr = content.getBoundingClientRect();
      const fr = fit.getBoundingClientRect();
      return { x: Math.min(cr.right - 20, fr.right + 120), y: fr.top + 30 };
    });
    await page.mouse.click(delRightClick.x, delRightClick.y);
    await page.waitForTimeout(80);
    const delCursorHeight = await delPanel.evaluate((root) => {
      const cursor = root.querySelector('.cm-cursor-primary');
      if (!cursor) return 0;
      return cursor.getBoundingClientRect().height;
    });
    assert.ok(delCursorHeight <= 40, `Expected no giant block-height caret when clicking right of table, got ${delCursorHeight}px`);

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.map((e) => e.message).join('; ')}`);
    console.log('Live Preview tables Playwright checks passed');
  });
})().catch((error) => { console.error(error); process.exit(1); });
