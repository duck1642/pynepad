const assert = require('node:assert/strict');
const { withVitePage } = require('./helpers/playwrightHarness.cjs');

async function withStabilizationPage(fn, { autosave = false } = {}) {
  return withVitePage(async ({ page, baseUrl }) => {
    const pageErrors = [];
    page.on('pageerror', (err) => { console.error('PAGEERROR:', err.message); pageErrors.push(err); });

    await page.addInitScript(({ autosave }) => {
      const state = new EventTarget();
      window.__saveCount = 0;
      window.__savedHistory = [];

      const longTableRows = Array.from({ length: 95 }, (_, i) => {
        const label = `Row-${String(i).padStart(3, '0')}`;
        return `| ${label} | val${i} |`;
      }).join('\n');

      const notes = new Map([
        [
          'compact.md',
          {
            content: [
              '|H|K|',
              '|-----|-----|',
              '|abc|def|',
              '',
              'Paragraph after compact table.',
            ].join('\n'),
            version: '1',
            has_bom: false,
          },
        ],
        [
          'borderless.md',
          {
            content: [
              'Word | Num',
              '--- | ---',
              'alphabet | 45',
              '| | empty |',
              'a \\| b | tail',
              '',
              'After borderless table.',
            ].join('\n'),
            version: '1',
            has_bom: false,
          },
        ],
        [
          'long_table.md',
          {
            content: [
              '| Label | Value |',
              '| --- | --- |',
              longTableRows,
              '',
              'After long table.',
            ].join('\n'),
            version: '1',
            has_bom: false,
          },
        ],
        [
          'selection.md',
          {
            content: [
              'First paragraph line here.',
              'Second line for multi cursor.',
              '',
              '```js',
              'const inside = 42;',
              '```',
              '',
              '| ColA | ColB |',
              '| --- | --- |',
              '| alphabet | 123 |',
              '',
              'Tail paragraph.',
            ].join('\n'),
            version: '1',
            has_bom: false,
          },
        ],
      ]);

      window.disk = (notePath) => notes.get(notePath)?.content ?? null;

      const treeSnapshot = {
        workspace_id: 'w',
        revision: 1,
        watcher_error: null,
        directories: [{
          workspace_id: 'w',
          path: '',
          items: [
            { name: 'compact.md', is_directory: false, modified_time: null },
            { name: 'borderless.md', is_directory: false, modified_time: null },
            { name: 'long_table.md', is_directory: false, modified_time: null },
            { name: 'selection.md', is_directory: false, modified_time: null },
          ],
          loading: false,
          stale: false,
          error: null,
        }],
      };

      window.pywebview = {
        state,
        api: {
          get_settings: async () => ({
            workspaces: ['test'],
            blocked_extensions: [],
            editor: { autosave, auto_reload: true, reload_notice: true },
          }),
          get_workspace_settings: async () => ({
            automatic_link_update: true,
            new_notes_folder: '.',
            deletion_mode: 'recycle_bin',
            appearance: {
              theme: 'warm-charcoal',
              surface_mode: 'seamless',
              page_width: '96ch',
              fonts: { ui: ['system-ui'], body: ['Georgia', 'serif'], monospace: ['monospace'] },
              font_sizes: { ui: 14, body: 16, monospace: 14 },
              font_weights: { ui: 400, body: 400, monospace: 400 },
              file_icons: { set: 'minimal', extensions: {} },
            },
          }),
          open_workspace: async () => treeSnapshot,
          get_tree: async () => treeSnapshot,
          refresh_tree: async () => treeSnapshot,
          set_open_files: async () => {},
          read_note: async (_id, p) => ({ path: p, ...notes.get(p) }),
          save_note: async (_id, p, content) => {
            window.__saveCount += 1;
            window.__savedHistory.push({ path: p, content });
            const nextVer = String(Number(notes.get(p)?.version ?? '1') + 1);
            notes.set(p, { content, version: nextVer, has_bom: false });
            return { ok: true, version: nextVer };
          },
          get_index_status: async () => ({ state: 'ready', processed: 4, total: 4, error: null }),
          get_backlinks: async () => [],
        },
      };
    }, { autosave });

    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await page.locator('.workspace-picker > summary').click();
    await page.getByRole('button', { name: 'test', exact: true }).click();
    await page.getByRole('button', { name: 'compact.md', exact: true }).click();
    const panel = page.locator('.note-panel[data-note-path="compact.md"]');
    await panel.locator('.note-content.live-preview .cm-content').waitFor();

    return await fn({ page, baseUrl, panel, pageErrors });
  }, { viewport: { width: 1280, height: 820 } });
}

function getMainViewExpr() {
  return `(root) => {
    const content = root.querySelector('.note-content > .cm-editor > .cm-scroller > .cm-content');
    let tile = content?.cmTile ?? null;
    while (tile?.parent) tile = tile.parent;
    return tile?.view ?? null;
  }`;
}

async function readMainState(panel) {
  return panel.evaluate((root) => {
    const content = root.querySelector('.note-content > .cm-editor > .cm-scroller > .cm-content');
    let tile = content?.cmTile ?? null;
    while (tile?.parent) tile = tile.parent;
    const view = tile?.view;
    if (!view) return null;
    const main = view.state.selection.main;
    return {
      doc: view.state.doc.toString(),
      anchor: main.anchor,
      head: main.head,
      readOnly: view.state.readOnly,
      ranges: view.state.selection.ranges.map((r) => ({ anchor: r.anchor, head: r.head, empty: r.empty })),
    };
  });
}

async function readCellState(panel) {
  return panel.evaluate((root) => {
    const editing = root.querySelector('.cm-lp-table-cell-editing');
    if (!editing) return null;
    const content = editing.querySelector('.cm-editor .cm-content');
    let tile = content?.cmTile ?? null;
    while (tile?.parent) tile = tile.parent;
    const view = tile?.view;
    if (!view) return null;
    const main = view.state.selection.main;
    return {
      doc: view.state.doc.toString(),
      anchor: main.anchor,
      head: main.head,
      focused: editing.contains(document.activeElement),
    };
  });
}

async function savePanel(page, panel, notePath) {
  await panel.locator('.note-more-menu > summary').click();
  await panel.locator('.note-more-menu button[aria-label="Save"]').click();
  await page.waitForFunction((p) => {
    const btn = document.querySelector(`.note-panel[data-note-path="${p}"] button[aria-label="Save"]`);
    return btn && btn.disabled;
  }, notePath);
}

(async () => {
  // === Unit tests for markdownTable.ts span & offset helpers (#8b) ===
  await withStabilizationPage(async ({ page, baseUrl, panel, pageErrors }) => {
    const unitResult = await page.evaluate(async (url) => {
      const mod = await import(`${url}/src/editor/tables/markdownTable.ts`);
      const borderless = 'Word | Num\n--- | ---\nalphabet | 45\n| | empty |\na \\| b | tail';
      const spans = mod.computeTableCellSpans(borderless);
      const slice = (r, c) => borderless.slice(spans[r][c].from, spans[r][c].to);
      const singleAlphabet = mod.computeCellSpan(borderless, 1, 0);
      const single45 = mod.computeCellSpan(borderless, 1, 1);
      const emptyCell = mod.computeCellSpan(borderless, 2, 0);
      const escapedCell = mod.computeCellSpan(borderless, 3, 0);
      const rawEscaped = borderless.slice(escapedCell.from, escapedCell.to);

      // Plain <-> Markdown offset round-trip for escaped pipe: "a | b" <-> "a \| b"
      const mdPosAtPipe = mod.cellPlainOffsetToMarkdown(rawEscaped, 2); // before '|'
      const mdPosAfterPipe = mod.cellPlainOffsetToMarkdown(rawEscaped, 3); // after '|'
      const plainBackBefore = mod.cellMarkdownOffsetToPlain(rawEscaped, mdPosAtPipe);
      const plainBackAfter = mod.cellMarkdownOffsetToPlain(rawEscaped, mdPosAfterPipe);

      return {
        header0: slice(0, 0),
        header1: slice(0, 1),
        row1_0: slice(1, 0),
        row1_1: slice(1, 1),
        row2_0: slice(2, 0),
        row2_1: slice(2, 1),
        row3_0: slice(3, 0),
        row3_1: slice(3, 1),
        singleAlphabetText: borderless.slice(singleAlphabet.from, singleAlphabet.to),
        single45Text: borderless.slice(single45.from, single45.to),
        emptyCellLen: emptyCell.to - emptyCell.from,
        emptyInBounds: emptyCell.from >= 0 && emptyCell.to <= borderless.length && emptyCell.from === emptyCell.to,
        mdPosAtPipe,
        mdPosAfterPipe,
        plainBackBefore,
        plainBackAfter,
      };
    }, baseUrl);

    assert.equal(unitResult.header0, 'Word');
    assert.equal(unitResult.header1, 'Num');
    assert.equal(unitResult.row1_0, 'alphabet');
    assert.equal(unitResult.row1_1, '45');
    assert.equal(unitResult.row2_0, '');
    assert.equal(unitResult.row2_1, 'empty');
    assert.equal(unitResult.row3_0, 'a \\| b');
    assert.equal(unitResult.row3_1, 'tail');
    assert.equal(unitResult.singleAlphabetText, 'alphabet');
    assert.equal(unitResult.single45Text, '45');
    assert.equal(unitResult.emptyCellLen, 0);
    assert.equal(unitResult.emptyInBounds, true);
    assert.equal(unitResult.mdPosAtPipe, 2);
    assert.equal(unitResult.mdPosAfterPipe, 4); // skips the backslash before |
    assert.equal(unitResult.plainBackBefore, 2);
    assert.equal(unitResult.plainBackAfter, 3);
    console.log('PASS #8b unit: borderless/escaped/empty spans & offset conversion');

    // === #3 (P1): Plain click/selection/arrows/Tab in compact table must NOT dirty or rewrite Markdown ===
    const saveBtn = panel.locator('.note-more-menu button[aria-label="Save"]');
    const initialDoc = (await readMainState(panel)).doc;
    assert.equal(await saveBtn.isDisabled(), true, 'compact.md starts clean');

    const abcCell = panel.locator('.cm-lp-table tbody tr').first().locator('td').first();
    await abcCell.click();
    await page.waitForTimeout(40);
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('End');
    await page.keyboard.press('Shift+ArrowLeft');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    await page.waitForTimeout(80);

    const afterNavState = await readMainState(panel);
    assert.equal(afterNavState.doc, initialDoc, 'Pure navigation in compact table must not alter Markdown');
    assert.ok(afterNavState.doc.includes('|H|K|') && afterNavState.doc.includes('|-----|-----|'), 'Compact pipes must stay untouched');
    assert.equal(await saveBtn.isDisabled(), true, 'Save button must remain disabled after plain table selection');
    assert.equal(await page.evaluate(() => window.__saveCount), 0, 'No save calls during plain navigation');

    // Real edit still works and is undoable
    await page.keyboard.press('End');
    await page.keyboard.type('!');
    await page.waitForTimeout(50);
    assert.equal(await saveBtn.isDisabled(), false, 'Real edit enables Save');
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(50);
    assert.equal((await readMainState(panel)).doc, initialDoc, 'Undo restores original compact Markdown');
    console.log('PASS #3: plain click/drag/arrows/Tab do not dirty or rewrite compact table');

    // === #1 (P0): Read cell edits must NOT leak into Live save (button & shortcut) ===
    // Re-click abc cell
    await abcCell.click();
    await page.waitForTimeout(40);
    // Switch to Read via BUTTON
    await panel.getByRole('button', { name: 'Read', exact: true }).click();
    await page.waitForTimeout(40);
    assert.equal(await panel.locator('.cm-lp-table-cell-editing').count(), 0, 'Active cell subview must close on Read');
    assert.equal((await readMainState(panel)).readOnly, true, 'Main editor must be readOnly in Read mode');

    // Try typing, pasting, undo/redo in Read mode
    await page.keyboard.type('ZZ');
    await page.evaluate(() => {
      const target = document.activeElement || document.body;
      const dt = new DataTransfer();
      dt.setData('text/plain', 'PASTED');
      target.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }));
    });
    await page.keyboard.press('Control+z');
    await page.keyboard.press('Control+y');
    await page.waitForTimeout(40);
    assert.equal(await abcCell.textContent(), 'abc', 'Read DOM cell must stay abc');
    assert.ok((await readMainState(panel)).doc.includes('|abc|def|'), 'Read main doc must stay unchanged');
    assert.equal(await saveBtn.isDisabled(), true, 'Read attempts must not dirty note');
    assert.equal(await page.evaluate(() => window.__saveCount), 0, 'Read attempts must not save');

    // Return to Live via BUTTON, press End, type X -> must be abcX
    await panel.getByRole('button', { name: 'Live', exact: true }).click();
    await page.waitForTimeout(40);
    await page.keyboard.press('End');
    await page.keyboard.type('X');
    await page.waitForTimeout(50);
    assert.equal((await readCellState(panel))?.doc, 'abcX', 'Returning from Read via button must not carry ghost ZZ');
    await savePanel(page, panel, 'compact.md');
    assert.ok((await page.evaluate(() => window.disk('compact.md'))).includes('| abcX | def |'), 'Saved disk must contain abcX');

    // Now test shortcut (Ctrl+Shift+M) + legitimate unsaved edit before Read
    await abcCell.click();
    await page.waitForTimeout(30);
    await page.keyboard.press('End');
    await page.keyboard.type('1');
    await page.waitForTimeout(50);
    assert.equal(await saveBtn.isDisabled(), false, 'Unsaved edit before Read makes Save enabled');
    await page.keyboard.press('Control+Shift+m');
    await page.waitForTimeout(40);
    assert.equal(await panel.locator('.cm-lp-table-cell-editing').count(), 0, 'Shortcut Read closes cell subview');
    assert.equal(await abcCell.textContent(), 'abcX1', 'Legitimate unsaved edit preserved in Read DOM');
    await page.keyboard.type('ZZ');
    await page.waitForTimeout(40);
    assert.equal(await abcCell.textContent(), 'abcX1', 'Typing ZZ in shortcut Read must be blocked');
    assert.equal(await saveBtn.isDisabled(), false, 'Dirty state of unsaved edit preserved during Read');

    // Return to Live via shortcut, first cursor move must not carry ghost ZZ
    await page.keyboard.press('Control+Shift+m');
    await page.waitForTimeout(40);
    await page.keyboard.press('End');
    await page.keyboard.type('Y');
    await page.waitForTimeout(50);
    assert.equal((await readCellState(panel))?.doc, 'abcX1Y', 'Returning from Read via shortcut must produce abcX1Y');
    await savePanel(page, panel, 'compact.md');
    assert.ok((await page.evaluate(() => window.disk('compact.md'))).includes('| abcX1Y | def |'), 'Saved disk must contain abcX1Y');
    console.log('PASS #1: Read cell edits blocked (button & shortcut), unsaved edits preserved');

    // === #8 (P1): Caret & directional selection preserved across Live <-> Source ===
    await page.getByRole('button', { name: 'borderless.md', exact: true }).click();
    const blPanel = page.locator('.note-panel[data-note-path="borderless.md"]');
    await blPanel.locator('.cm-lp-table').waitFor();
    const blInitialDoc = (await readMainState(blPanel)).doc;
    const alphabetStart = blInitialDoc.indexOf('alphabet');

    const alphaCell = blPanel.locator('.cm-lp-table tbody tr').first().locator('td').first();
    await alphaCell.click();
    await page.keyboard.press('End');
    await page.keyboard.press('ArrowLeft');
    await page.waitForTimeout(30);
    assert.equal((await readCellState(blPanel)).head, 7, 'Caret in alphabet should be at offset 7');

    // Switch Live -> Source via button
    await blPanel.getByRole('button', { name: 'Source', exact: true }).click();
    await page.waitForTimeout(50);
    const inSource = await readMainState(blPanel);
    assert.equal(inSource.head, alphabetStart + 7, `Source caret should be ${alphabetStart + 7}, got ${inSource.head}`);
    assert.equal(inSource.doc, blInitialDoc, 'Mode switch must not alter Markdown');
    assert.equal(await blPanel.locator('.note-more-menu button[aria-label="Save"]').isDisabled(), true, 'Mode switch must not dirty');

    // Switch Source -> Live via button
    await blPanel.getByRole('button', { name: 'Live', exact: true }).click();
    await page.waitForTimeout(80);
    const backInLive = await readCellState(blPanel);
    assert.ok(backInLive && backInLive.focused, 'Cell subview should reopen and focus on Source -> Live');
    assert.equal(backInLive.head, 7, 'Caret offset 7 must be restored in Live');
    await page.keyboard.type('Z');
    await page.waitForTimeout(50);
    assert.equal((await readCellState(blPanel)).doc, 'alphabeZt', 'Typing after mode switch must edit exact caret position');

    // Escaped pipe cell: "a | b" -> click after '|' (plain offset 3 -> markdown offset 4)
    const escapedDomCell = blPanel.locator('.cm-lp-table tbody tr').nth(2).locator('td').first();
    const escStart = (await readMainState(blPanel)).doc.indexOf('a \\| b');
    await escapedDomCell.click();
    await page.keyboard.press('Home');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(30);
    assert.equal((await readCellState(blPanel)).head, 3, 'Escaped pipe cell plain offset should be 3');
    await blPanel.getByRole('button', { name: 'Source', exact: true }).click();
    await page.waitForTimeout(50);
    assert.equal((await readMainState(blPanel)).head, escStart + 4, 'Source caret must account for escaped backslash');
    await blPanel.getByRole('button', { name: 'Live', exact: true }).click();
    await page.waitForTimeout(80);
    assert.equal((await readCellState(blPanel)).head, 3, 'Plain offset 3 restored after Source -> Live on escaped pipe cell');

    // Scrolled long table Row-090
    await page.getByRole('button', { name: 'long_table.md', exact: true }).click();
    const longPanel = page.locator('.note-panel[data-note-path="long_table.md"]');
    await longPanel.locator('.cm-lp-table').waitFor();
    const row90Start = (await readMainState(longPanel)).doc.indexOf('Row-090');
    const row90Cell = longPanel.locator('.cm-lp-table tbody tr').nth(90).locator('td').first();
    await row90Cell.scrollIntoViewIfNeeded();
    await row90Cell.click();
    await page.keyboard.press('End');
    await page.keyboard.press('Shift+ArrowLeft');
    await page.keyboard.press('Shift+ArrowLeft');
    await page.keyboard.press('Shift+ArrowLeft');
    await page.waitForTimeout(30);
    const revBefore = await readCellState(longPanel);
    assert.equal(revBefore.anchor, 7, 'Reverse selection anchor at end of Row-090');
    assert.equal(revBefore.head, 4, 'Reverse selection head 3 chars left');

    await longPanel.getByRole('button', { name: 'Source', exact: true }).click();
    await page.waitForTimeout(50);
    const revSource = await readMainState(longPanel);
    assert.equal(revSource.anchor, row90Start + 7, 'Reverse selection anchor preserved in Source');
    assert.equal(revSource.head, row90Start + 4, 'Reverse selection head preserved in Source');
    await longPanel.getByRole('button', { name: 'Live', exact: true }).click();
    await page.waitForTimeout(80);
    const revAfter = await readCellState(longPanel);
    assert.equal(revAfter.anchor, 7, 'Reverse selection anchor restored in Live');
    assert.equal(revAfter.head, 4, 'Reverse selection head restored in Live');
    console.log('PASS #8a: caret & reverse selection preserved across Live <-> Source (borderless, escaped pipe, Row-090)');

    // === #16 & #17: drawRangeCursor: false & table cell selection color ===
    await page.getByRole('button', { name: 'selection.md', exact: true }).click();
    const selPanel = page.locator('.note-panel[data-note-path="selection.md"]');
    await selPanel.locator('.note-content.live-preview .cm-content').waitFor();

    // #16: Non-empty selection -> 0 carets; empty selection -> 1 caret; multi-cursor -> 1 caret per empty range
    const caretCounts = await selPanel.evaluate(async (root) => {
      const content = root.querySelector('.note-content > .cm-editor > .cm-scroller > .cm-content');
      let tile = content?.cmTile ?? null;
      while (tile?.parent) tile = tile.parent;
      const view = tile.view;
      const nextFrame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      view.focus();

      // Empty selection
      view.dispatch({ selection: { anchor: 0 } });
      await nextFrame();
      const emptyCount = root.querySelectorAll('.note-content > .cm-editor > .cm-scroller > .cm-cursorLayer .cm-cursor').length;

      // Filled selection
      view.dispatch({ selection: { anchor: 0, head: 10 } });
      await nextFrame();
      const filledCount = root.querySelectorAll('.note-content > .cm-editor > .cm-scroller > .cm-cursorLayer .cm-cursor').length;

      // Main editor uses Obsidian-style native ::selection (selectionLayer stays transparent)
      const mainSelBgEl = root.querySelector('.note-content > .cm-editor > .cm-scroller > .cm-selectionLayer .cm-selectionBackground');
      const mainSelBg = mainSelBgEl ? getComputedStyle(mainSelBgEl).backgroundColor : null;
      const lineEl = root.querySelector('.note-content > .cm-editor > .cm-scroller > .cm-content .cm-line');
      const mainNativeSelBg = lineEl ? getComputedStyle(lineEl, '::selection').backgroundColor : null;

      return { emptyCount, filledCount, mainSelBg, mainNativeSelBg };
    });
    assert.equal(caretCounts.emptyCount, 1, 'Empty selection draws 1 caret');
    assert.equal(caretCounts.filledCount, 0, 'Non-empty selection draws 0 carets (drawRangeCursor: false)');
    assert.equal(caretCounts.mainSelBg, 'rgba(0, 0, 0, 0)', 'Main editor selectionBackground stays transparent');
    assert.notEqual(caretCounts.mainNativeSelBg, 'rgba(0, 0, 0, 0)', 'Main editor native ::selection renders theme selection');

    // Multi-cursor: 1 empty + 1 filled range
    const multiCount = await selPanel.evaluate(async (root) => {
      const content = root.querySelector('.note-content > .cm-editor > .cm-scroller > .cm-content');
      let tile = content?.cmTile ?? null;
      while (tile?.parent) tile = tile.parent;
      const view = tile.view;
      const doc = view.state.doc;
      const line2 = doc.line(2);
      const EditorSelection = view.state.selection.constructor;
      view.dispatch({
        selection: EditorSelection.create([
          EditorSelection.cursor(0),
          EditorSelection.range(line2.from, line2.from + 6),
        ], 0),
      });
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return root.querySelectorAll('.note-content > .cm-editor > .cm-scroller > .cm-cursorLayer .cm-cursor').length;
    });
    assert.equal(multiCount, 1, 'Multi-cursor with 1 empty + 1 filled range draws exactly 1 caret');
    console.log('PASS #16: drawRangeCursor: false (empty/filled/multi-cursor)');

    // #17: Table cell selection uses theme green drawSelection, NOT system blue rgb(25, 103, 210)
    const selCell = selPanel.locator('.cm-lp-table tbody tr').first().locator('td').first();
    await selCell.click();
    await page.keyboard.press('End');
    for (let i = 0; i < 5; i++) await page.keyboard.press('Shift+ArrowLeft');
    await page.waitForTimeout(50);

    const cellSelStyles = await selPanel.evaluate((root) => {
      const editing = root.querySelector('.cm-lp-table-cell-editing');
      const selBg = editing?.querySelector('.cm-selectionBackground');
      const line = editing?.querySelector('.cm-line');
      const nativeSel = line ? getComputedStyle(line, '::selection').backgroundColor : null;
      const cmSelBg = selBg ? getComputedStyle(selBg).backgroundColor : null;
      return { cmSelBg, nativeSel, hasSelBg: Boolean(selBg) };
    });
    assert.equal(cellSelStyles.hasSelBg, true, 'Table cell subview renders .cm-selectionBackground');
    assert.notEqual(cellSelStyles.cmSelBg, 'rgba(0, 0, 0, 0)', 'Table cell .cm-selectionBackground must NOT be overridden transparent');
    assert.notEqual(cellSelStyles.cmSelBg, 'rgb(25, 103, 210)', 'Table cell selection must NOT be system blue');
    assert.equal(cellSelStyles.nativeSel, 'rgba(0, 0, 0, 0)', 'Native ::selection inside focused table cell must be transparent');
    console.log(`PASS #17: table cell selection color=${cellSelStyles.cmSelBg}, native=${cellSelStyles.nativeSel}`);

    // #22: Caret at cell left edge (Home, empty cell, after deleting last char) must NOT be clipped by scroller
    const measureCellCaret = () => selPanel.evaluate((root) => {
      const editing = root.querySelector('.cm-lp-table-cell-editing');
      const scroller = editing?.querySelector('.cm-scroller');
      const cursor = editing?.querySelector('.cm-cursor-primary, .cm-cursor');
      if (!scroller || !cursor) return null;
      const sr = scroller.getBoundingClientRect();
      const cr = cursor.getBoundingClientRect();
      return {
        offsetLeft: +(cr.left - sr.left).toFixed(3),
        offsetRight: +(cr.right - sr.left).toFixed(3),
        scrollerWidth: +sr.width.toFixed(3),
        height: +cr.height.toFixed(3),
        marginLeft: getComputedStyle(cursor).marginLeft,
      };
    });
    await page.keyboard.press('Home');
    await page.waitForTimeout(40);
    const homeCaret = await measureCellCaret();
    assert.ok(homeCaret && homeCaret.offsetLeft >= -0.05, `Home caret clipped left: ${JSON.stringify(homeCaret)}`);
    assert.ok(homeCaret.offsetRight > 0.5 && homeCaret.height > 10, `Home caret not visible: ${JSON.stringify(homeCaret)}`);
    // Empty the cell by typing 'a' and deleting it
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Backspace');
    await page.waitForTimeout(40);
    const emptyCaret = await measureCellCaret();
    assert.ok(emptyCaret && emptyCaret.offsetLeft >= -0.05, `Empty cell caret clipped left: ${JSON.stringify(emptyCaret)}`);
    await page.keyboard.type('a');
    await page.keyboard.press('Backspace');
    await page.waitForTimeout(40);
    const deletedCaret = await measureCellCaret();
    assert.ok(deletedCaret && deletedCaret.offsetLeft >= -0.05, `Deleted cell caret clipped left: ${JSON.stringify(deletedCaret)}`);
    console.log(`PASS #22: cell caret unclipped (home=${homeCaret.offsetLeft}px, empty=${emptyCaret.offsetLeft}px, deleted=${deletedCaret.offsetLeft}px, marginLeft=${homeCaret.marginLeft})`);

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.map((e) => e.message).join('; ')}`);
  }, { autosave: false });

  // === #3 extra: autosave enabled -> 0 save_note calls on plain click/nav ===
  await withStabilizationPage(async ({ page, panel, pageErrors }) => {
    const abcCell = panel.locator('.cm-lp-table tbody tr').first().locator('td').first();
    await abcCell.click();
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    await page.waitForTimeout(400);
    assert.equal(await page.evaluate(() => window.__saveCount), 0, 'Autosave must fire 0 times on plain table navigation');
    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.map((e) => e.message).join('; ')}`);
    console.log('PASS #3 autosave: 0 writes on plain table navigation');
  }, { autosave: true });

  console.log('Table stabilization checks passed');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
