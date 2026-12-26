const assert = require('node:assert/strict');
const { withLivePreviewPage } = require('./helpers/livePreviewFixture.cjs');

(async () => {
  await withLivePreviewPage(async ({ page, panel, pageErrors }) => {
    // Regression: normal AND GFM task continuation lines keep monospace indent & ancestor guides in Live and Source
    await page.getByRole('button', { name: 'list_cont.md', exact: true }).click();
    const listPanel = page.locator('.note-panel[data-note-path="list_cont.md"]');
    await listPanel.locator('.note-content.live-preview .cm-content').waitFor();
    await page.waitForTimeout(100);
    const readListMetrics = () => listPanel.evaluate((root) => {
      const scroller = root.querySelector('.cm-scroller');
      const sr = scroller.getBoundingClientRect();
      const lines = Array.from(root.querySelectorAll('.cm-line'));
      const firstTextX = (line) => {
        const range = document.createRange();
        const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
        let node;
        while ((node = walker.nextNode())) {
          const val = node.nodeValue || '';
          const i = val.search(/\S/);
          if (i >= 0) {
            range.setStart(node, i);
            range.setEnd(node, Math.min(val.length, i + 1));
            const r = range.getBoundingClientRect();
            if (r.width > 0) return +(r.left - sr.left).toFixed(2);
          }
        }
        return null;
      };
      const pick = (needle, exact = false) => {
        const line = lines.find((el) => {
          const t = el.textContent || '';
          return exact ? t.trim() === needle : t.includes(needle);
        });
        if (!line) return null;
        const indentEl = line.querySelector('.cm-list-indent');
        return {
          indentWidth: indentEl ? +indentEl.getBoundingClientRect().width.toFixed(2) : 0,
          indentStruck: indentEl ? getComputedStyle(indentEl).textDecorationLine : null,
          textX: firstTextX(line),
          hasGuide: line.classList.contains('cm-list-guide'),
          guideVar: getComputedStyle(line).getPropertyValue('--list-guides').trim(),
          struckCount: line.querySelectorAll('.cm-lp-task-done').length,
        };
      };
      return {
        cont: pick('continuation', true),
        taskCont: pick('task continuation'),
        nextCont: pick('next continuation'),
        blank: (() => {
          const line = lines.find((el) => (el.textContent || '').trim() === '');
          return line ? { hasGuide: line.classList.contains('cm-list-guide'), hasIndent: Boolean(line.querySelector('.cm-list-indent')) } : null;
        })(),
        afterPara: pick('Paragraph after list.'),
      };
    });
    const liveList = await readListMetrics();
    await listPanel.getByRole('button', { name: 'Source', exact: true }).click();
    await page.waitForTimeout(80);
    const sourceList = await readListMetrics();
    for (const key of ['cont', 'taskCont', 'nextCont']) {
      assert.ok(liveList[key] && sourceList[key], `Missing metrics for ${key}`);
      assert.ok(liveList[key].indentWidth > 0, `Expected .cm-list-indent on Live ${key}`);
      assert.ok(liveList[key].indentWidth > sourceList[key].indentWidth, `Expected Live C·2.4em indent > Source monospace for ${key}: live=${liveList[key].indentWidth} source=${sourceList[key].indentWidth}`);
      assert.ok(Math.abs(liveList[key].indentWidth - liveList.cont.indentWidth) <= 1, `Live indent consistency mismatch for ${key}`);
      assert.ok(Math.abs(liveList[key].textX - liveList.cont.textX) <= 1, `Live text X consistency mismatch for ${key}`);
      assert.equal(liveList[key].hasGuide, true, `Expected .cm-list-guide on Live ${key}`);
      assert.equal(sourceList[key].hasGuide, true, `Expected .cm-list-guide on Source ${key}`);
      assert.ok(liveList[key].guideVar.includes('linear-gradient'), `Expected --list-guides on Live ${key}`);
      assert.equal(liveList[key].struckCount, 0, `Expected no strikethrough on ${key}`);
    }
    assert.equal(liveList.afterPara.hasGuide, false, 'Post-list paragraph must not have .cm-list-guide');
    assert.equal(liveList.afterPara.indentWidth, 0, 'Post-list paragraph must not have .cm-list-indent');
    if (liveList.blank) {
      assert.equal(liveList.blank.hasGuide, false, 'Blank line must not have .cm-list-guide');
      assert.equal(liveList.blank.hasIndent, false, 'Blank line must not have .cm-list-indent');
    }

    // Regression (Task 05): wrapped list hanging indent in Live & Source, guides, line-through, row-2 click & undo, wrap toggle
    await page.getByRole('button', { name: 'list_wrap.md', exact: true }).click();
    const wrapPanel = page.locator('.note-panel[data-note-path="list_wrap.md"]');
    await wrapPanel.locator('.note-content.live-preview .cm-content').waitFor();
    await page.setViewportSize({ width: 900, height: 900 });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r)))));
    await page.waitForTimeout(120);

    const wrapTokens = ['ROOTWRAP', 'SPACEWRAP', 'TABWRAP', 'MIXEDWRAP', 'OPENTASK', 'DONETASK', 'CONTWRAP', 'NINEWRAP', 'TENWRAP', 'ELEVENWRAP'];
    const readWrapMetrics = () => wrapPanel.evaluate((root, toks) => {
      const scroller = root.querySelector('.cm-scroller');
      const sr = scroller.getBoundingClientRect();
      const lines = Array.from(root.querySelectorAll('.cm-line'));
      const out = {};
      for (const tok of toks) {
        const line = lines.find((el) => (el.textContent || '').includes(tok));
        if (!line) { out[tok] = null; continue; }
        const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
        let node; let started = false;
        const range = document.createRange();
        const rects = [];
        while ((node = walker.nextNode())) {
          const val = node.nodeValue || '';
          if (!started) {
            const idx = val.indexOf(tok);
            if (idx < 0) continue;
            started = true;
            range.setStart(node, idx);
            range.setEnd(node, val.length);
          } else {
            range.selectNodeContents(node);
          }
          for (const r of range.getClientRects()) {
            if (r.width > 0.5 && r.height > 1) {
              rects.push({ top: +(r.top - sr.top).toFixed(2), left: +(r.left - sr.left).toFixed(2) });
            }
          }
        }
        const rows = [];
        for (const r of rects) {
          let row = rows.find((x) => Math.abs(x.top - r.top) < 6);
          if (!row) { row = { top: r.top, left: r.left }; rows.push(row); }
          else row.left = Math.min(row.left, r.left);
        }
        rows.sort((a, b) => a.top - b.top);
        const hasGuide = line.classList.contains('cm-list-guide');
        const guideHeight = hasGuide ? +parseFloat(getComputedStyle(line, '::before').height).toFixed(2) : null;
        const lineHeight = +line.getBoundingClientRect().height.toFixed(2);
        const doneEls = Array.from(line.querySelectorAll('.cm-lp-task-done'));
        const checkbox = line.querySelector('.cm-lp-checkbox');
        const indent = line.querySelector('.cm-list-indent');
        out[tok] = {
          rows: rows.length,
          row1Left: rows[0]?.left ?? null,
          maxDeltaPx: rows.length >= 2 ? +Math.max(...rows.slice(1).map((r) => Math.abs(r.left - rows[0].left))).toFixed(2) : null,
          hasGuide,
          guideHeight,
          lineHeight,
          allDoneLineThrough: doneEls.length > 0 && doneEls.every((el) => getComputedStyle(el).textDecorationLine.includes('line-through')),
          checkboxDecoration: checkbox ? getComputedStyle(checkbox).textDecorationLine : 'none',
          indentDecoration: indent ? getComputedStyle(indent).textDecorationLine : 'none',
        };
      }
      return out;
    }, wrapTokens);

    const checkWrapMode = async (modeLabel) => {
      const m = await readWrapMetrics();
      for (const tok of wrapTokens) {
        const row = m[tok];
        assert.ok(row, `${modeLabel}: missing line for ${tok}`);
        const minRows = tok === 'DONETASK' ? 3 : 2;
        assert.ok(row.rows >= minRows, `${modeLabel} ${tok}: expected >=${minRows} visual rows, got ${row.rows}`);
        assert.ok(Number.isFinite(row.row1Left) && Number.isFinite(row.maxDeltaPx), `${modeLabel} ${tok}: non-finite coordinates`);
        assert.ok(row.maxDeltaPx <= 2, `${modeLabel} ${tok}: hanging indent delta ${row.maxDeltaPx}px > 2px`);
        if (row.hasGuide) {
          assert.ok(Math.abs(row.guideHeight - row.lineHeight) <= 1.5, `${modeLabel} ${tok}: guide height ${row.guideHeight} != line height ${row.lineHeight}`);
        }
      }
      if (modeLabel === 'Live') {
        assert.equal(m.DONETASK.allDoneLineThrough, true, 'Live DONETASK must have computed line-through');
        assert.equal(m.DONETASK.checkboxDecoration.includes('line-through'), false, 'Live DONETASK checkbox must not be struck');
        assert.equal(m.DONETASK.indentDecoration.includes('line-through'), false, 'Live DONETASK indent must not be struck');
      }
    };

    await checkWrapMode('Live');
    await wrapPanel.getByRole('button', { name: 'Source', exact: true }).click();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r)))));
    await page.waitForTimeout(100);
    await checkWrapMode('Source');
    await wrapPanel.getByRole('button', { name: 'Live', exact: true }).click();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r)))));
    await page.waitForTimeout(100);

    // Click inside a word on visual row 2 of ROOTWRAP, type 'Q', verify CM6 doc & exact undo
    const readWrapDoc = () => wrapPanel.evaluate((root) => {
      const el = root.querySelector('.cm-content');
      let t = el.cmTile || null;
      while (t && t.parent) t = t.parent;
      const view = (t && t.view) || (el.cmView && el.cmView.view);
      return view.state.doc.toString();
    });
    const originalWrapDoc = await readWrapDoc();
    const clickPt = await wrapPanel.evaluate((root) => {
      const line = Array.from(root.querySelectorAll('.cm-line')).find((el) => (el.textContent || '').includes('ROOTWRAP'));
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
      let n;
      while ((n = walker.nextNode())) {
        const val = n.nodeValue || '';
        const idx = val.indexOf('multiple');
        if (idx >= 0) {
          const r = document.createRange();
          r.setStart(n, idx + 3);
          r.setEnd(n, idx + 4);
          const rect = r.getBoundingClientRect();
          return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
        }
      }
      return null;
    });
    assert.ok(clickPt, 'Expected target word "multiple" on ROOTWRAP');
    await page.mouse.click(clickPt.x, clickPt.y);
    await page.keyboard.type('Q');
    await page.waitForTimeout(60);
    const editedWrapDoc = await readWrapDoc();
    assert.ok(/mulQtiple|multQiple/.test(editedWrapDoc), `Expected Q inserted inside "multiple", got: ${editedWrapDoc.split('\n')[0]}`);
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(60);
    assert.equal(await readWrapDoc(), originalWrapDoc, 'Undo restored list_wrap.md exactly');

    // Wrap OFF -> ON restores hanging indent cleanly without changing doc or dirty state
    await page.locator('.compact-menu > summary').click();
    await page.locator('details.view-menu > summary').click();
    await page.getByRole('button', { name: 'Word wrap', exact: true }).click();
    await page.waitForTimeout(100);
    assert.equal(await wrapPanel.locator('.cm-content.cm-lineWrapping').count(), 0, 'Word wrap toggled OFF');
    assert.equal(await wrapPanel.locator('.cm-line[style*="--list-wrap-indent"]').count(), 0, 'No hanging indent when wrap OFF');
    await page.locator('.compact-menu > summary').click();
    await page.locator('details.view-menu > summary').click();
    await page.getByRole('button', { name: 'Word wrap', exact: true }).click();
    await page.waitForTimeout(120);
    await checkWrapMode('Live');
    assert.equal(await readWrapDoc(), originalWrapDoc, 'Wrap toggle did not change document');
    assert.equal(await page.locator('.document-tab.active.dirty').count(), 0, 'Wrap toggle did not mark tab dirty');

    // Regression: Live Preview TODO checkbox click focuses its editor without losing selection/scroll, enabling immediate Ctrl+Z / Ctrl+Y
    await page.setViewportSize({ width: 1280, height: 820 });
    await page.getByRole('button', { name: 'list_cont.md', exact: true }).click();
    const cbPanel = page.locator('.note-panel[data-note-path="list_cont.md"]');
    await cbPanel.locator('.note-content.live-preview .cm-content').waitFor();
    await page.waitForTimeout(80);

    const readEditorSnapshot = (panelLoc) => panelLoc.evaluate((root) => {
      const content = root.querySelector('.cm-content');
      let t = content?.cmTile || null;
      while (t && t.parent) t = t.parent;
      const view = (t && t.view) || (content?.cmView && content.cmView.view);
      const scrollEl = root.querySelector('.note-scroll');
      const ae = document.activeElement;
      return {
        doc: view.state.doc.toString(),
        anchor: view.state.selection.main.anchor,
        head: view.state.selection.main.head,
        hasFocus: view.hasFocus,
        activeIsContent: ae === content,
        activeTag: ae ? ae.tagName : null,
        activeClass: ae ? ae.className : null,
        noteScrollTop: scrollEl ? scrollEl.scrollTop : 0,
        cmScrollTop: view.scrollDOM.scrollTop,
      };
    });

    const setSelection = (panelLoc, anchor, head) => panelLoc.evaluate((root, range) => {
      const content = root.querySelector('.cm-content');
      let t = content?.cmTile || null;
      while (t && t.parent) t = t.parent;
      const view = (t && t.view) || (content?.cmView && content.cmView.view);
      view.dispatch({ selection: { anchor: range.anchor, head: range.head }, scrollIntoView: false });
      view.focus();
    }, { anchor, head });

    const initialCbSnap = await readEditorSnapshot(cbPanel);
    const originalCbDoc = initialCbSnap.doc;
    const expectedCheckedDoc = originalCbDoc.replace('- [ ] Next', '- [x] Next');
    assert.notEqual(expectedCheckedDoc, originalCbDoc, 'Fixture must contain an unchecked task');
    const selStart = originalCbDoc.indexOf('Paragraph');
    const selEnd = selStart + 'Paragraph'.length;
    assert.ok(selStart >= 0, 'Fixture must contain "Paragraph" for selection preservation check');

    // Case A: Editor initially focused with a non-empty selection on another line
    await setSelection(cbPanel, selStart, selEnd);
    const beforeFocused = await readEditorSnapshot(cbPanel);
    assert.equal(beforeFocused.hasFocus, true, 'Case A: editor should start focused');
    const cbInCont = cbPanel.locator('.cm-lp-checkbox').nth(1);
    assert.equal(await cbInCont.isChecked(), false, 'Case A: target checkbox starts unchecked');
    await cbInCont.click();
    await page.waitForTimeout(80);
    const afterFocused = await readEditorSnapshot(cbPanel);
    assert.equal(afterFocused.doc, expectedCheckedDoc, 'Case A: checkbox toggled to [x]');
    assert.equal(await cbInCont.isChecked(), true, 'Case A: checkbox DOM is checked');
    assert.equal(afterFocused.activeIsContent, true, 'Case A: editor content remains activeElement');
    assert.equal(afterFocused.hasFocus, true, 'Case A: CodeMirror hasFocus remains true');
    assert.equal(afterFocused.anchor, selStart, 'Case A: selection anchor preserved');
    assert.equal(afterFocused.head, selEnd, 'Case A: selection head preserved');
    assert.equal(afterFocused.noteScrollTop, beforeFocused.noteScrollTop, 'Case A: outer scroll preserved');
    assert.equal(afterFocused.cmScrollTop, beforeFocused.cmScrollTop, 'Case A: CM scroll preserved');
    assert.equal(await page.locator('.document-tab.active.dirty').count(), 1, 'Case A: tab marked dirty');

    await page.keyboard.press('Control+z');
    await page.waitForTimeout(80);
    assert.equal((await readEditorSnapshot(cbPanel)).doc, originalCbDoc, 'Case A: single Ctrl+Z reverts checkbox');
    assert.equal(await page.locator('.document-tab.active.dirty').count(), 0, 'Case A: Ctrl+Z clears dirty state');
    await page.keyboard.press('Control+y');
    await page.waitForTimeout(80);
    assert.equal((await readEditorSnapshot(cbPanel)).doc, expectedCheckedDoc, 'Case A: single Ctrl+Y reapplies checkbox');
    assert.equal(await page.locator('.document-tab.active.dirty').count(), 1, 'Case A: Ctrl+Y marks tab dirty');
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(80);
    assert.equal((await readEditorSnapshot(cbPanel)).doc, originalCbDoc, 'Case A: second Ctrl+Z restores original');
    assert.equal(await page.locator('.document-tab.active.dirty').count(), 0, 'Case A: second Ctrl+Z clears dirty state');

    // Case B: Sidebar toggle button initially focused (no click on editor text before toggling checkbox)
    const sidebarToggle = page.locator('button.menu-sidebar-toggle').first();
    await sidebarToggle.click();
    await page.waitForTimeout(60);
    const beforeBlurred = await readEditorSnapshot(cbPanel);
    assert.equal(beforeBlurred.activeTag, 'BUTTON', 'Case B: focus starts on sidebar toggle button');
    assert.ok(String(beforeBlurred.activeClass || '').includes('menu-sidebar-toggle'), 'Case B: activeElement is .menu-sidebar-toggle');
    assert.equal(beforeBlurred.hasFocus, false, 'Case B: editor starts unfocused');
    await cbInCont.click();
    await page.waitForTimeout(80);
    const afterBlurred = await readEditorSnapshot(cbPanel);
    assert.equal(afterBlurred.doc, expectedCheckedDoc, 'Case B: checkbox toggled to [x]');
    assert.equal(await cbInCont.isChecked(), true, 'Case B: checkbox DOM is checked');
    assert.equal(afterBlurred.activeIsContent, true, 'Case B: focus moved to editor content');
    assert.equal(afterBlurred.hasFocus, true, 'Case B: CodeMirror hasFocus is true');
    assert.equal(afterBlurred.anchor, selStart, 'Case B: selection anchor preserved');
    assert.equal(afterBlurred.head, selEnd, 'Case B: selection head preserved');
    assert.equal(afterBlurred.noteScrollTop, beforeBlurred.noteScrollTop, 'Case B: outer scroll preserved');
    assert.equal(afterBlurred.cmScrollTop, beforeBlurred.cmScrollTop, 'Case B: CM scroll preserved');
    assert.equal(await page.locator('.document-tab.active.dirty').count(), 1, 'Case B: tab marked dirty');

    await page.keyboard.press('Control+z');
    await page.waitForTimeout(80);
    assert.equal((await readEditorSnapshot(cbPanel)).doc, originalCbDoc, 'Case B: single Ctrl+Z reverts checkbox immediately');
    assert.equal(await page.locator('.document-tab.active.dirty').count(), 0, 'Case B: Ctrl+Z clears dirty state');
    await page.keyboard.press('Control+y');
    await page.waitForTimeout(80);
    assert.equal((await readEditorSnapshot(cbPanel)).doc, expectedCheckedDoc, 'Case B: single Ctrl+Y reapplies checkbox immediately');
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(80);
    assert.equal((await readEditorSnapshot(cbPanel)).doc, originalCbDoc, 'Case B: restored original doc');
    assert.equal(await page.locator('.document-tab.active.dirty').count(), 0, 'Case B: restored clean state');

    // Rapid double-toggle (< newGroupDelay: 500ms) must keep each checkbox toggle as its own undo/redo step
    await cbInCont.click();
    await page.waitForTimeout(80);
    assert.equal((await readEditorSnapshot(cbPanel)).doc, expectedCheckedDoc, 'Rapid toggle 1: checked');
    assert.equal(await cbInCont.isChecked(), true, 'Rapid toggle 1: checkbox DOM checked');
    await cbInCont.click();
    await page.waitForTimeout(80);
    assert.equal((await readEditorSnapshot(cbPanel)).doc, originalCbDoc, 'Rapid toggle 2: unchecked');
    assert.equal(await cbInCont.isChecked(), false, 'Rapid toggle 2: checkbox DOM unchecked');

    await page.keyboard.press('Control+z');
    await page.waitForTimeout(60);
    assert.equal((await readEditorSnapshot(cbPanel)).doc, expectedCheckedDoc, 'Rapid undo 1: returns to [x]');
    assert.equal(await cbInCont.isChecked(), true, 'Rapid undo 1: checkbox DOM checked');
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(60);
    assert.equal((await readEditorSnapshot(cbPanel)).doc, originalCbDoc, 'Rapid undo 2: returns to [ ]');
    assert.equal(await cbInCont.isChecked(), false, 'Rapid undo 2: checkbox DOM unchecked');
    assert.equal(await page.locator('.document-tab.active.dirty').count(), 0, 'Rapid undo 2: clean state');

    await page.keyboard.press('Control+y');
    await page.waitForTimeout(60);
    assert.equal((await readEditorSnapshot(cbPanel)).doc, expectedCheckedDoc, 'Rapid redo 1: returns to [x]');
    await page.keyboard.press('Control+y');
    await page.waitForTimeout(60);
    assert.equal((await readEditorSnapshot(cbPanel)).doc, originalCbDoc, 'Rapid redo 2: returns to [ ]');
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(40);
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(60);
    assert.equal((await readEditorSnapshot(cbPanel)).doc, originalCbDoc, 'Rapid toggle restored to original');
    assert.equal(await page.locator('.document-tab.active.dirty').count(), 0, 'Rapid toggle restored clean state');

    // Normal rapid typing still groups into a single undo step
    await setSelection(cbPanel, originalCbDoc.length, originalCbDoc.length);
    await page.keyboard.type('a');
    await page.waitForTimeout(50);
    await page.keyboard.type('b');
    await page.waitForTimeout(60);
    assert.equal((await readEditorSnapshot(cbPanel)).doc, `${originalCbDoc}ab`, 'Normal typing inserted ab');
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(60);
    assert.equal((await readEditorSnapshot(cbPanel)).doc, originalCbDoc, 'Normal rapid typing undoes together in one step');

    // Re-open the sidebar panel for Case C
    await sidebarToggle.click();
    await page.waitForTimeout(60);

    // Case C: Split view — clicking right pane's checkbox focuses right pane and enables undo/redo there
    await page.getByRole('button', { name: 'list_wrap.md', exact: true }).click({ button: 'right' });
    await page.locator('.context-menu').getByRole('menuitem', { name: 'Open in split view', exact: true }).click();
    const rightSlot = page.locator('.pane-editor-slot[data-pane="right"] .note-panel[data-note-path="list_wrap.md"]');
    await rightSlot.locator('.cm-lp-checkbox').first().waitFor();
    await page.waitForTimeout(80);
    const leftSlot = page.locator('.pane-editor-slot[data-pane="left"] .note-panel[data-note-path="list_cont.md"]');
    const leftDocBefore = (await readEditorSnapshot(leftSlot)).doc;
    const rightBefore = await readEditorSnapshot(rightSlot);
    const rightExpectedDoc = rightBefore.doc.replace('- [ ] OPENTASK', '- [x] OPENTASK');
    assert.notEqual(rightExpectedDoc, rightBefore.doc, 'Case C: right pane must contain unchecked OPENTASK');

    // Focus left pane first
    await leftSlot.locator('.cm-content').click();
    await page.waitForTimeout(60);
    assert.equal((await readEditorSnapshot(leftSlot)).hasFocus, true, 'Case C: left pane starts focused');
    assert.equal((await readEditorSnapshot(rightSlot)).hasFocus, false, 'Case C: right pane starts unfocused');

    // Click right pane's unchecked checkbox without clicking its text
    const rightCheckbox = rightSlot.locator('.cm-lp-checkbox').first();
    assert.equal(await rightCheckbox.isChecked(), false, 'Case C: right checkbox starts unchecked');
    await rightCheckbox.click();
    await page.waitForTimeout(80);
    const rightAfter = await readEditorSnapshot(rightSlot);
    const leftAfter = await readEditorSnapshot(leftSlot);
    assert.equal(rightAfter.doc, rightExpectedDoc, 'Case C: right pane checkbox toggled');
    assert.equal(leftAfter.doc, leftDocBefore, 'Case C: left pane doc unchanged');
    assert.equal(rightAfter.activeIsContent, true, 'Case C: right pane content is activeElement');
    assert.equal(rightAfter.hasFocus, true, 'Case C: right pane hasFocus is true');
    assert.equal(leftAfter.hasFocus, false, 'Case C: left pane lost focus');
    assert.equal(await page.locator('.document-tabs[data-pane="right"].pane-unfocused').count(), 0, 'Case C: right pane tab bar is focused');

    await page.keyboard.press('Control+z');
    await page.waitForTimeout(80);
    assert.equal((await readEditorSnapshot(rightSlot)).doc, rightBefore.doc, 'Case C: Ctrl+Z reverts right pane');
    await page.keyboard.press('Control+y');
    await page.waitForTimeout(80);
    assert.equal((await readEditorSnapshot(rightSlot)).doc, rightExpectedDoc, 'Case C: Ctrl+Y reapplies right pane');
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(80);
    assert.equal((await readEditorSnapshot(rightSlot)).doc, rightBefore.doc, 'Case C: right pane restored');

    // Close split view for clean List UX regression checks on left pane
    await page.locator('.document-tabs[data-pane="right"] .document-tab-close').click();
    await page.setViewportSize({ width: 900, height: 820 });
    await page.getByRole('button', { name: 'list_cont.md', exact: true }).click();
    const uxPanel = page.locator('.note-panel[data-note-path="list_cont.md"]');
    await uxPanel.locator('.note-content.live-preview .cm-content').waitFor();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

    // Regression (List UX): classic bullet vertical centering, 3px item gap, neutral border-left caret, 0ch guides + active ancestor highlight
    const uxMetrics = await uxPanel.evaluate(() => {
      const content = document.querySelector('.note-panel[data-note-path="list_cont.md"] .cm-content');
      let t = content.cmTile || null;
      while (t && t.parent) t = t.parent;
      const view = t.view;
      const lines = Array.from(document.querySelectorAll('.note-panel[data-note-path="list_cont.md"] .cm-line'));
      const rootLine = lines.find((el) => el.textContent.includes('Root'));
      const childLine = lines.find((el) => el.textContent.includes('child'));
      const bullet = rootLine?.querySelector('.cm-lp-bullet');
      const br = bullet?.getBoundingClientRect();
      const range = document.createRange();
      let textMid = null;
      const w = document.createTreeWalker(rootLine, NodeFilter.SHOW_TEXT);
      let n;
      while ((n = w.nextNode())) {
        const idx = n.nodeValue.indexOf('Root');
        if (idx >= 0) {
          range.setStart(n, idx);
          range.setEnd(n, idx + 4);
          const tr = range.getBoundingClientRect();
          textMid = (tr.top + tr.bottom) / 2;
          break;
        }
      }
      // Put cursor on child line so ancestor guide at col 0 is active
      const childPos = view.state.doc.toString().indexOf('child');
      view.dispatch({ selection: { anchor: childPos, head: childPos } });
      view.focus();
      return {
        bulletDiffMid: br && textMid !== null ? +Math.abs(((br.top + br.bottom) / 2) - textMid).toFixed(2) : null,
        childHasItemStart: childLine?.classList.contains('cm-list-item-start') ?? false,
        childPaddingTop: childLine ? parseFloat(getComputedStyle(childLine).paddingTop) : null,
        childGuideStyle: childLine?.getAttribute('style') ?? '',
      };
    });
    await page.waitForTimeout(60);
    const activeGuideAndCaret = await uxPanel.evaluate(() => {
      const content = document.querySelector('.note-panel[data-note-path="list_cont.md"] .cm-content');
      let t = content.cmTile || null;
      while (t && t.parent) t = t.parent;
      const view = t.view;
      const lines = Array.from(document.querySelectorAll('.note-panel[data-note-path="list_cont.md"] .cm-line'));
      const childLine = lines.find((el) => el.textContent.includes('child'));
      const lr = childLine.getBoundingClientRect();
      const lineStart = view.state.doc.lineAt(view.state.selection.main.head).from;
      const caret0 = view.coordsAtPos(lineStart, 1);
      const guideX = parseFloat(getComputedStyle(childLine, '::before').backgroundPositionX.split(',')[0]) + 2;
      const cursor = document.querySelector('.note-panel[data-note-path="list_cont.md"] .cm-cursor-primary');
      return {
        guideUsesActiveVar: (childLine.getAttribute('style') || '').includes('var(--guide-active)'),
        col0DeltaPx: caret0 ? +Math.abs(guideX - (caret0.left - lr.left)).toFixed(2) : null,
        borderLeftWidth: cursor ? getComputedStyle(cursor).borderLeftWidth : null,
        afterContent: cursor ? getComputedStyle(cursor, '::after').content : null,
      };
    });
    assert.ok(uxMetrics.bulletDiffMid !== null && uxMetrics.bulletDiffMid <= 1.2, `Bullet vertical centering diff ${uxMetrics.bulletDiffMid} > 1.2px`);
    assert.equal(uxMetrics.childHasItemStart, true, 'Expected .cm-list-item-start on second list item');
    assert.equal(uxMetrics.childPaddingTop, 4, 'Expected 3px item gap (padding-top: 4px)');
    assert.equal(activeGuideAndCaret.guideUsesActiveVar, true, 'Expected active ancestor guide to use var(--guide-active)');
    assert.ok(activeGuideAndCaret.col0DeltaPx !== null && activeGuideAndCaret.col0DeltaPx <= 1.5, `Guide/caret col 0 delta ${activeGuideAndCaret.col0DeltaPx} > 1.5px`);
    assert.equal(activeGuideAndCaret.borderLeftWidth, '1px', 'Expected 1px border-left caret');
    assert.equal(activeGuideAndCaret.afterContent, 'none', 'Expected no ::after caret pseudo-element');

    // Regression: nested ordered list hanging indent (9. -> 10. -> 11.) aligns wrapped rows under text, not marker
    const origUxDoc = await readEditorSnapshot(uxPanel).then((s) => s.doc);
    await uxPanel.evaluate(() => {
      const content = document.querySelector('.note-panel[data-note-path="list_cont.md"] .cm-content');
      let t = content.cmTile || null;
      while (t && t.parent) t = t.parent;
      const view = t.view;
      const doc = [
        '9. Dokuzuncu madde: uzun metin satir sonuna ulastiginda gorsel devam satiri kendi metin hizasinda kalmali.',
        '    10. Onuncu madde: iki basamakli numara nedeniyle hanging indent birkac piksel daha genis olmali ve devam satiri metinle hizalanmali.',
        '        11. On birinci madde: tum liste turlerinde imlec yuksekligi sabit kalmali ve metinle hizalanmali.',
        '',
        '```js',
        'const arr = [1, 2]',
        '```',
        '',
      ].join('\n');
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: doc }, selection: { anchor: doc.length, head: doc.length } });
      view.focus();
    });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r)))));
    await page.waitForTimeout(100);
    const nestedOrd = await uxPanel.evaluate(() => {
      const scroller = document.querySelector('.note-panel[data-note-path="list_cont.md"] .cm-scroller');
      const sr = scroller.getBoundingClientRect();
      const lines = Array.from(document.querySelectorAll('.note-panel[data-note-path="list_cont.md"] .cm-line'));
      const measure = (needle) => {
        const line = lines.find((el) => el.textContent.includes(needle));
        if (!line) return null;
        const w = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
        let n; let started = false;
        const range = document.createRange();
        const rects = [];
        while ((n = w.nextNode())) {
          const val = n.nodeValue || '';
          if (!started) {
            const idx = val.indexOf(needle);
            if (idx < 0) continue;
            started = true;
            range.setStart(n, idx);
            range.setEnd(n, val.length);
          } else {
            range.selectNodeContents(n);
          }
          for (const r of range.getClientRects()) {
            if (r.width > 0.5 && r.height > 1) rects.push({ top: r.top - sr.top, left: r.left - sr.left });
          }
        }
        const rows = [];
        for (const r of rects) {
          let row = rows.find((x) => Math.abs(x.top - r.top) < 6);
          if (!row) { row = { top: r.top, left: r.left }; rows.push(row); }
          else row.left = Math.min(row.left, r.left);
        }
        rows.sort((a, b) => a.top - b.top);
        const guideCount = line.classList.contains('cm-list-guide')
          ? getComputedStyle(line, '::before').backgroundPositionX.split(',').length
          : 0;
        return {
          rows: rows.length,
          maxDeltaPx: rows.length >= 2 ? +Math.max(...rows.slice(1).map((r) => Math.abs(r.left - rows[0].left))).toFixed(2) : null,
          guideCount,
        };
      };
      return {
        ten: measure('Onuncu'),
        eleven: measure('On birinci'),
      };
    });
    assert.ok(nestedOrd.ten && nestedOrd.ten.rows >= 2 && nestedOrd.ten.maxDeltaPx <= 2, `Nested 10. wrap failed: ${JSON.stringify(nestedOrd.ten)}`);
    assert.ok(nestedOrd.eleven && nestedOrd.eleven.rows >= 2 && nestedOrd.eleven.maxDeltaPx <= 2, `Nested 11. wrap failed: ${JSON.stringify(nestedOrd.eleven)}`);
    assert.equal(nestedOrd.eleven.guideCount, 2, 'Expected 2 ancestor guides on nested 11.');

    // Regression: smart list typing (Enter continue/outdent/exit, completed TODO -> unchecked, empty raw marker, active-raw TODO & code bracket matching)
    await uxPanel.evaluate(() => {
      const content = document.querySelector('.note-panel[data-note-path="list_cont.md"] .cm-content');
      let t = content.cmTile || null;
      while (t && t.parent) t = t.parent;
      const view = t.view;
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: '```js\nconst arr = [1, 2]\n```\n\n' } });
      view.dispatch({ selection: { anchor: view.state.doc.length, head: view.state.doc.length } });
      view.focus();
    });

    // Tab and Shift-Tab operate on every selected list row, while leaving the row at the selection end untouched.
    await uxPanel.evaluate(() => {
      const content = document.querySelector('.note-panel[data-note-path="list_cont.md"] .cm-content');
      let t = content.cmTile || null;
      while (t && t.parent) t = t.parent;
      const view = t.view;
      const doc = '- First\n- Second\n- Third';
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: doc },
        selection: { anchor: 0, head: doc.lastIndexOf('- Third') } });
      view.focus();
    });
    await page.keyboard.press('Tab');
    assert.equal((await readEditorSnapshot(uxPanel)).doc, '    - First\n    - Second\n- Third', 'Tab should indent each selected list row');
    await uxPanel.evaluate(() => {
      const content = document.querySelector('.note-panel[data-note-path="list_cont.md"] .cm-content');
      let t = content.cmTile || null;
      while (t && t.parent) t = t.parent;
      const view = t.view;
      view.dispatch({ selection: { anchor: 0, head: view.state.doc.line(3).from } });
      view.focus();
    });
    await page.keyboard.press('Shift+Tab');
    assert.equal((await readEditorSnapshot(uxPanel)).doc, '- First\n- Second\n- Third', 'Shift-Tab should outdent each selected list row');

    // Enter inside a fenced code block must use CodeMirror's ordinary newline behavior.
    await uxPanel.evaluate(() => {
      const content = document.querySelector('.note-panel[data-note-path="list_cont.md"] .cm-content');
      let t = content.cmTile || null;
      while (t && t.parent) t = t.parent;
      const view = t.view;
      const doc = '```text\n- sample\n```';
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: doc },
        selection: { anchor: doc.indexOf('- sample') + '- sample'.length, head: doc.indexOf('- sample') + '- sample'.length } });
      view.focus();
    });
    await page.keyboard.press('Enter');
    assert.equal((await readEditorSnapshot(uxPanel)).doc, '```text\n- sample\n\n```', 'Enter in fenced code must not insert a list marker');

    await uxPanel.evaluate(() => {
      const content = document.querySelector('.note-panel[data-note-path="list_cont.md"] .cm-content');
      let t = content.cmTile || null;
      while (t && t.parent) t = t.parent;
      const view = t.view;
      const doc = '```js\nconst arr = [1, 2]\n```\n\n';
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: doc },
        selection: { anchor: doc.length, head: doc.length } });
      view.focus();
    });
    await page.keyboard.type('- Root');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(40);
    // Empty root item shows raw marker (no bullet widget)
    assert.equal(await uxPanel.locator('.cm-line').last().locator('.cm-lp-bullet').count(), 0, 'Empty active item must show raw marker');
    await page.keyboard.press('Tab');
    await page.keyboard.type('Child');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter'); // outdent empty nested -> '- '
    await page.waitForTimeout(40);
    const afterNestedEnter = (await readEditorSnapshot(uxPanel)).doc;
    assert.ok(afterNestedEnter.endsWith('- Root\n    - Child\n- '), 'Empty nested Enter must outdent');
    await page.keyboard.press('Enter'); // exit root -> ''
    await page.waitForTimeout(40);
    assert.ok((await readEditorSnapshot(uxPanel)).doc.endsWith('- Root\n    - Child\n'), 'Empty root Enter must exit list');

    // Active-raw TODO typing suppresses bullet & bracket highlight box; code block retains bracket matching
    await page.keyboard.type('- [');
    await page.waitForTimeout(50);
    assert.equal(await uxPanel.locator('.cm-line').last().locator('.cm-lp-bullet').count(), 0, 'No bullet while typing - [');
    assert.equal(await uxPanel.locator('.cm-line').last().evaluate((el) => el.classList.contains('cm-lp-task-typing')), true, 'Task typing class applied');
    await page.keyboard.type(' ]');
    await page.waitForTimeout(50);
    assert.equal(await uxPanel.locator('.cm-line').last().locator('.cm-lp-bullet').count(), 0, 'No bullet while typing - [ ]');
    await page.keyboard.type(' DoneItem');
    await page.waitForTimeout(50);
    assert.equal(await uxPanel.locator('.cm-line').last().locator('.cm-lp-checkbox').count(), 1, 'Checkbox renders after text');

    // Check completed TODO Enter spawns unchecked [ ]
    await uxPanel.evaluate(() => {
      const content = document.querySelector('.note-panel[data-note-path="list_cont.md"] .cm-content');
      let t = content.cmTile || null;
      while (t && t.parent) t = t.parent;
      const view = t.view;
      const doc = view.state.doc.toString().replace('- [ ] DoneItem', '- [x] DoneItem');
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: doc }, selection: { anchor: doc.length, head: doc.length } });
      view.focus();
    });
    await page.keyboard.press('Enter');
    await page.waitForTimeout(40);
    assert.ok((await readEditorSnapshot(uxPanel)).doc.endsWith('- [x] DoneItem\n- [ ] '), 'Enter on [x] task must spawn unchecked [ ]');

    // Code block still keeps matching bracket highlight
    await uxPanel.evaluate(() => {
      const content = document.querySelector('.note-panel[data-note-path="list_cont.md"] .cm-content');
      let t = content.cmTile || null;
      while (t && t.parent) t = t.parent;
      const view = t.view;
      const pos = view.state.doc.toString().indexOf('[');
      view.dispatch({ selection: { anchor: pos, head: pos } });
      view.focus();
    });
    await page.waitForTimeout(60);
    assert.ok(await uxPanel.locator('.cm-lp-codeblock .cm-matchingBracket').count() >= 1, 'Code block must keep matchingBracket highlight');


    // Restore list_cont.md original content
    await uxPanel.evaluate((_root, orig) => {
      const content = document.querySelector('.note-panel[data-note-path="list_cont.md"] .cm-content');
      let t = content.cmTile || null;
      while (t && t.parent) t = t.parent;
      t.view.dispatch({ changes: { from: 0, to: t.view.state.doc.length, insert: orig } });
    }, origUxDoc);

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.map((e) => e.message).join('; ')}`);
    console.log('Live Preview lists Playwright checks passed');
  });
})().catch((error) => { console.error(error); process.exit(1); });
