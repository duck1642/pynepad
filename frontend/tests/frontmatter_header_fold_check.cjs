const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { withVitePage } = require('./helpers/playwrightHarness.cjs');

const SCREENSHOT_DIR = process.env.SCREENSHOT_DIR
  ? path.resolve(process.env.SCREENSHOT_DIR)
  : path.resolve(__dirname, '../../tmp/qa-20261231-round2/frontmatter-header');

async function switchMode(panel, modeLabel) {
  const inlineBtn = panel.locator(`.note-mode-group button[aria-label="${modeLabel}"]`);
  if (await inlineBtn.isVisible()) {
    await inlineBtn.click();
  } else {
    await panel.locator('.note-more-menu > summary').click();
    await panel.locator('.note-more-content button.note-more-compact-only', { hasText: modeLabel }).click();
  }
}

async function openNote(page, name) {
  const tab = page.locator(`.document-tab[title="${name}"], .document-tab:has-text("${name}")`).first();
  if (await tab.isVisible().catch(() => false)) {
    await tab.click();
  } else {
    await page.getByRole('button', { name, exact: true }).click();
  }
  const panel = page.locator(`.note-panel[data-note-path="${name}"]`);
  await panel.waitFor({ state: 'visible' });
  return panel;
}

(async () => {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  await withVitePage(async ({ page, baseUrl }) => {
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err));

    const LONG_VAL = 'long_value_without_spaces_' + 'abcdefghijklmnopqrstuvwxyz0123456789_'.repeat(6);
    const LONG_NOTE_CRLF = [
      '\uFEFF---',
      '# Top YAML comment should NOT be H1 or foldable',
      'title: "Exact Spacing Test"  ',
      'nested:',
      '  # Indented comment',
      `  url: "${LONG_VAL}"`,
      '  keep: true',
      '---',
      '',
      '# Real Heading',
      '',
      'Body line under real heading.',
      '',
      'Setext Heading',
      '===',
      '',
      'Paragraph before HR.',
      '',
      '---',
      '',
      'Paragraph after HR.',
      '',
    ].join('\r\n');

    const EMPTY_FM = '---\n---\n\n# After Empty\n';
    const EOF_FM = '---\n# Comment\ntitle: EOF\n---';
    const SCRATCH_DOC = '# Start Here\n\nBody text stays visible.\n';
    const INVALID_DOC = '---\n# Not H1\nbroken: [[a: b\n---\n\n# Body After Invalid\n';

    await page.addInitScript(({ longNote, emptyFm, eofFm, scratchDoc, invalidDoc }) => {
      const notes = new Map([
        ['long.md', { content: longNote.replace(/^\uFEFF/, ''), version: '1', has_bom: true }],
        ['empty.md', { content: emptyFm, version: '1', has_bom: false }],
        ['eof.md', { content: eofFm, version: '1', has_bom: false }],
        ['scratch.md', { content: scratchDoc, version: '1', has_bom: false }],
        ['invalid.md', { content: invalidDoc, version: '1', has_bom: false }],
        ['blank.md', { content: '', version: '1', has_bom: false }],
      ]);

      const treeSnapshot = {
        workspace_id: 'w',
        revision: 1,
        watcher_error: null,
        directories: [{
          workspace_id: 'w',
          path: '',
          items: Array.from(notes.keys()).map((name) => ({ name, is_directory: false, modified_time: null })),
          loading: false,
          stale: false,
          error: null,
        }],
      };

      window.__copiedArgs = [];
      const origWriteText = navigator.clipboard?.writeText?.bind(navigator.clipboard);
      if (navigator.clipboard) {
        navigator.clipboard.writeText = async (text) => {
          window.__copiedArgs.push(text);
          if (origWriteText) {
            try { await origWriteText(text); } catch {}
          }
        };
      }
      window.__saved = [];
      window.__theme = 'warm-charcoal';
      window.pywebview = {
        state: new EventTarget(),
        api: {
          get_settings: async () => ({
            workspaces: ['test'],
            blocked_extensions: [],
            editor: { autosave: false, auto_reload: true, reload_notice: true },
          }),
          get_workspace_settings: async () => ({
            automatic_link_update: true,
            new_notes_folder: '.',
            deletion_mode: 'recycle_bin',
            appearance: {
              theme: window.__theme,
              surface_mode: 'seamless',
              page_width: '72ch',
              link_underline: true,
              frontmatter_font: 'mono',
              fonts: { ui: ['system-ui'], body: ['Georgia', 'serif'], monospace: ['Consolas', 'monospace'] },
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
            const nextVer = String(Number(notes.get(p)?.version ?? '1') + 1);
            notes.set(p, { content, version: nextVer, has_bom: notes.get(p)?.has_bom ?? false });
            window.__saved.push({ path: p, content });
            return { ok: true, version: nextVer };
          },
          resolve_note_link: async (_id, _from, href) => ({ path: href, fragment: '' }),
          media_url: async () => 'http://127.0.0.1:12345/mock-media',
          get_index_status: async () => ({ state: 'ready', processed: 5, total: 5, error: null }),
          get_backlinks: async () => [],
        },
      };
    }, {
      longNote: LONG_NOTE_CRLF,
      emptyFm: EMPTY_FM,
      eofFm: EOF_FM,
      scratchDoc: SCRATCH_DOC,
      invalidDoc: INVALID_DOC,
    });

    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await page.locator('.workspace-picker > summary').click();
    await page.getByRole('button', { name: 'test', exact: true }).click();

    // === 1. Long CRLF note: Header, Wrap, Local Scroll, Copy, Comments, H1, Setext, HR, Dirty state ===
    const longPanel = await openNote(page, 'long.md');
    await longPanel.locator('.cm-lp-fm-frame').waitFor();
    const saveBtn = longPanel.locator('.note-more-menu button[aria-label="Save"]');
    assert.equal(await saveBtn.isDisabled(), true, 'Initial long.md must be clean');

    // Header text and actions
    assert.equal(await longPanel.locator('.cm-lp-fm-header .cm-lp-code-lang').textContent(), 'Frontmatter');
    assert.equal(await longPanel.locator('.cm-lp-fm-wrap').getAttribute('aria-pressed'), 'false');

    // YAML # comment is NOT H1 styling and NOT in outline
    const outlineTexts = await page.locator('.note-outline a').allInnerTexts();
    assert.ok(outlineTexts.includes('Real Heading'), `Expected Real Heading in outline: ${outlineTexts}`);
    assert.ok(outlineTexts.includes('Setext Heading'), `Expected Setext Heading in outline: ${outlineTexts}`);
    assert.ok(!outlineTexts.some((t) => t.includes('Top YAML comment')), `YAML comment leaked to outline: ${outlineTexts}`);
    assert.ok(!outlineTexts.some((t) => t.includes('Indented comment')), `YAML indented comment leaked to outline: ${outlineTexts}`);

    // Unwrapped local scroll: outer editor must NOT overflow horizontally, inner .cm-lp-fm-scroll MUST scroll
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'live-dark-unwrapped.png') });
    const frameBox = await longPanel.locator('.cm-lp-fm-frame').boundingBox();
    if (frameBox) {
      await page.screenshot({
        path: path.join(SCREENSHOT_DIR, 'live-dark-unwrapped-crop.png'),
        clip: {
          x: Math.max(0, frameBox.x - 8),
          y: Math.max(0, frameBox.y - 8),
          width: Math.min(1280, frameBox.width + 16),
          height: Math.min(820, frameBox.height + 16),
        },
      });
    }
    const unwrappedMetrics = await longPanel.evaluate((panel) => {
      const scroller = panel.querySelector('.cm-scroller');
      const fmScroll = panel.querySelector('.cm-lp-fm-scroll');
      const header = panel.querySelector('.cm-lp-fm-header');
      const headerBefore = header.getBoundingClientRect().left;
      if (fmScroll) fmScroll.scrollLeft = 180;
      const headerAfter = header.getBoundingClientRect().left;
      return {
        outerOverflow: scroller ? scroller.scrollWidth - scroller.clientWidth : 0,
        innerOverflow: fmScroll ? fmScroll.scrollWidth - fmScroll.clientWidth : 0,
        scrolled: fmScroll ? fmScroll.scrollLeft : 0,
        headerShift: Math.abs(headerAfter - headerBefore),
      };
    });
    assert.ok(unwrappedMetrics.outerOverflow <= 2, `Outer editor overflowed when unwrapped: ${unwrappedMetrics.outerOverflow}`);
    assert.ok(unwrappedMetrics.innerOverflow > 50, `Expected local horizontal overflow in frontmatter scroll: ${unwrappedMetrics.innerOverflow}`);
    assert.ok(unwrappedMetrics.scrolled > 0, 'Expected .cm-lp-fm-scroll to scroll horizontally');
    assert.ok(unwrappedMetrics.headerShift < 1, `Header moved during horizontal scroll: ${unwrappedMetrics.headerShift}`);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'live-dark-unwrapped-scrolled.png') });
    await longPanel.evaluate((panel) => {
      const fmScroll = panel.querySelector('.cm-lp-fm-scroll');
      if (fmScroll) fmScroll.scrollLeft = 0;
    });

    // Copy button in Live mode copies BOTH --- delimiters, preserves comments/indentation/trailing spaces/CRLF, excludes BOM & trailing body separator
    await longPanel.locator('.cm-lp-fm-copy').click();
    await page.waitForTimeout(80);
    const liveCopied = await page.evaluate(() => navigator.clipboard.readText());
    const expectedRawFm = [
      '---',
      '# Top YAML comment should NOT be H1 or foldable',
      'title: "Exact Spacing Test"  ',
      'nested:',
      '  # Indented comment',
      `  url: "${LONG_VAL}"`,
      '  keep: true',
      '---',
    ].join('\r\n');
    assert.equal(liveCopied, expectedRawFm, `Live copy mismatch:\nGOT: ${JSON.stringify(liveCopied)}\nEXP: ${JSON.stringify(expectedRawFm)}`);

    // Toggle Wrap ON in Live: header X stays stationary, outer editor doesn't overflow, lines wrap
    const headerLeftBeforeWrap = await longPanel.locator('.cm-lp-fm-header').evaluate((el) => el.getBoundingClientRect().left);
    await longPanel.locator('.cm-lp-fm-wrap').click();
    await longPanel.locator('.cm-lp-fm-line.cm-lp-fm-wrapped').first().waitFor();
    assert.equal(await longPanel.locator('.cm-lp-fm-wrap').getAttribute('aria-pressed'), 'true');
    const wrappedMetrics = await longPanel.evaluate((panel) => {
      const scroller = panel.querySelector('.cm-scroller');
      const header = panel.querySelector('.cm-lp-fm-header');
      return {
        outerOverflow: scroller ? scroller.scrollWidth - scroller.clientWidth : 0,
        headerLeft: header.getBoundingClientRect().left,
      };
    });
    assert.ok(wrappedMetrics.outerOverflow <= 2, `Outer editor overflowed when wrapped: ${wrappedMetrics.outerOverflow}`);
    assert.ok(Math.abs(wrappedMetrics.headerLeft - headerLeftBeforeWrap) < 2, 'Header shifted when toggling Wrap ON');
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'live-dark-wrapped.png') });

    // Wrap toggle & copy must NOT mark note dirty
    assert.equal(await saveBtn.isDisabled(), true, 'Wrap/copy must not dirty note');

    // Toggle Wrap OFF again
    await longPanel.locator('.cm-lp-fm-wrap').click();
    await longPanel.locator('.cm-lp-fm-frame').waitFor();

    // Check Read mode header, wrap, local scroll, copy
    await switchMode(longPanel, 'Read');
    await longPanel.locator('.read-fm-card').waitFor();
    assert.equal(await longPanel.locator('.read-fm-header .read-code-lang').textContent(), 'Frontmatter');
    assert.equal(await longPanel.locator('.read-fm-wrap').getAttribute('aria-pressed'), 'false');
    const readUnwrapped = await longPanel.evaluate((panel) => {
      const read = panel.querySelector('.note-read');
      const scroll = panel.querySelector('.read-fm-scroll');
      return {
        outerOverflow: read ? read.scrollWidth - read.clientWidth : 0,
        innerOverflow: scroll ? scroll.scrollWidth - scroll.clientWidth : 0,
      };
    });
    assert.ok(readUnwrapped.outerOverflow <= 2, `Read view outer overflowed: ${readUnwrapped.outerOverflow}`);
    assert.ok(readUnwrapped.innerOverflow > 50, `Read view frontmatter should scroll locally: ${readUnwrapped.innerOverflow}`);
    await longPanel.locator('.read-fm-copy').click();
    await page.waitForTimeout(80);
    const readCopied = await page.evaluate(() => navigator.clipboard.readText());
    assert.equal(readCopied, expectedRawFm, 'Read copy must match raw frontmatter block with CRLF & both delimiters');
    await longPanel.locator('.read-fm-wrap').click();
    assert.equal(await longPanel.locator('.read-fm-wrap').getAttribute('aria-pressed'), 'true');
    const readWrapOverflow = await longPanel.evaluate((panel) => {
      const scroll = panel.querySelector('.read-fm-scroll');
      return scroll ? scroll.scrollWidth - scroll.clientWidth : 0;
    });
    assert.ok(readWrapOverflow <= 2, `Read wrapped frontmatter should not overflow horizontally: ${readWrapOverflow}`);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'read-dark-wrapped.png') });

    // Light theme check
    await page.evaluate(() => {
      document.documentElement.setAttribute('data-theme', 'warm-paper');
    });
    await page.waitForTimeout(60);
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'read-light-wrapped.png') });
    await switchMode(longPanel, 'Live');
    await longPanel.locator('.cm-lp-fm-frame').waitFor();
    await page.screenshot({ path: path.join(SCREENSHOT_DIR, 'live-light-unwrapped.png') });
    await page.evaluate(() => {
      document.documentElement.setAttribute('data-theme', 'warm-charcoal');
    });

    // Source mode: plain editable Markdown, NO decorative header toolbar, single fold on line 1, NO fold on # comment
    await switchMode(longPanel, 'Source');
    await longPanel.locator('.cm-content').waitFor();
    assert.equal(await longPanel.locator('.cm-lp-fm-header').count(), 0, 'Source mode must not show decorative frontmatter header');
    assert.equal(await longPanel.locator('.cm-lp-fm-frame').count(), 0, 'Source mode must not show frame widget');

    // Verify fold gutter: line 1 (opening ---) has a fold marker, line 2 (# Top YAML comment) and line 5 (# Indented comment) do NOT!
    await page.waitForTimeout(100);
    const sourceFoldInfo = await longPanel.evaluate((panel) => {
      const lines = Array.from(panel.querySelectorAll('.cm-content .cm-line'));
      const markers = Array.from(panel.querySelectorAll('.cm-foldGutter .cm-gutterElement'));
      const findLineHasFold = (needle) => {
        const line = lines.find((l) => (l.textContent || '').includes(needle));
        if (!line) return { found: false, hasFold: false };
        const r = line.getBoundingClientRect();
        const midY = r.top + r.height / 2;
        const marker = markers.find((m) => {
          const mr = m.getBoundingClientRect();
          return mr.height > 0 && midY >= mr.top - 1 && midY <= mr.bottom + 1 && Boolean(m.querySelector('.cm-fold-chevron'));
        });
        return { found: true, hasFold: Boolean(marker), title: marker?.getAttribute('title') ?? '' };
      };
      return {
        openFence: findLineHasFold('---'),
        topComment: findLineHasFold('Top YAML comment'),
        indentedComment: findLineHasFold('Indented comment'),
        realHeading: findLineHasFold('# Real Heading'),
      };
    });
    assert.ok(sourceFoldInfo.openFence.hasFold, `Expected fold marker on line 1 ---: ${JSON.stringify(sourceFoldInfo)}`);
    assert.equal(sourceFoldInfo.topComment.hasFold, false, `YAML # comment must NOT be foldable: ${JSON.stringify(sourceFoldInfo)}`);
    assert.equal(sourceFoldInfo.indentedComment.hasFold, false, `Indented YAML # comment must NOT be foldable: ${JSON.stringify(sourceFoldInfo)}`);
    assert.ok(sourceFoldInfo.realHeading.hasFold, `Real # Heading must remain foldable: ${JSON.stringify(sourceFoldInfo)}`);

    // Click fold marker on line 1 in Source mode via coordinates of the positive-height gutter element on line 1
    const line1FoldBox = await longPanel.evaluate((panel) => {
      const line1 = Array.from(panel.querySelectorAll('.cm-content .cm-line')).find((l) => (l.textContent || '').trim() === '---');
      const markers = Array.from(panel.querySelectorAll('.cm-foldGutter .cm-gutterElement'));
      if (!line1) return null;
      const lr = line1.getBoundingClientRect();
      const midY = lr.top + lr.height / 2;
      const m = markers.find((el) => {
        const mr = el.getBoundingClientRect();
        return mr.height > 0 && midY >= mr.top - 1 && midY <= mr.bottom + 1 && Boolean(el.querySelector('.cm-fold-chevron'));
      });
      if (!m) return null;
      const r = m.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    assert.ok(line1FoldBox, 'Expected positive-height fold gutter box on line 1');
    await page.mouse.move(line1FoldBox.x, line1FoldBox.y);
    await page.waitForTimeout(40);
    await page.mouse.click(line1FoldBox.x, line1FoldBox.y);
    await page.waitForTimeout(80);
    const sourceAfterFold = await longPanel.evaluate((panel) => {
      const content = panel.querySelector('.cm-content')?.textContent ?? '';
      return {
        hasPlaceholder: Boolean(panel.querySelector('.cm-foldPlaceholder')),
        hasComment: content.includes('Top YAML comment'),
        hasBodyHeading: content.includes('# Real Heading'),
      };
    });
    assert.ok(sourceAfterFold.hasPlaceholder, 'Expected fold placeholder after folding line 1 in Source');
    assert.equal(sourceAfterFold.hasComment, false, 'Folded YAML should hide comment line');
    assert.ok(sourceAfterFold.hasBodyHeading, 'First body heading must stay visible after folding frontmatter');
    // Unfold again
    await longPanel.locator('.cm-foldPlaceholder').click();
    await page.waitForTimeout(80);
    assert.ok((await longPanel.locator('.cm-content').textContent()).includes('Top YAML comment'));

    // Switching Live -> Read -> Source -> Live must keep note clean
    await switchMode(longPanel, 'Live');
    await longPanel.locator('.cm-lp-fm-frame').waitFor();
    assert.equal(await saveBtn.isDisabled(), true, 'Mode round-trip must not dirty note');

    // Verify Live mode single fold on line 1 (active or passive)
    const livePassiveChevrons = await longPanel.locator('.cm-foldGutter .cm-fold-chevron').count();
    await longPanel.locator('.cm-lp-fm-scroll-line').first().click();
    await longPanel.locator('.cm-lp-fm-line').first().waitFor();
    await page.waitForTimeout(80);
    const liveActiveFoldInfo = await longPanel.evaluate((panel) => {
      const lines = Array.from(panel.querySelectorAll('.cm-content .cm-line'));
      const markers = Array.from(panel.querySelectorAll('.cm-foldGutter .cm-gutterElement'));
      const hasChevronAt = (needle) => {
        const line = lines.find((l) => (l.textContent || '').includes(needle));
        if (!line) return false;
        const r = line.getBoundingClientRect();
        const midY = r.top + r.height / 2;
        return markers.some((m) => {
          const mr = m.getBoundingClientRect();
          return mr.height > 0 && midY >= mr.top - 1 && midY <= mr.bottom + 1 && Boolean(m.querySelector('.cm-fold-chevron'));
        });
      };
      return {
        totalChevrons: markers.filter((m) => Boolean(m.querySelector('.cm-fold-chevron'))).length,
        topCommentFoldable: hasChevronAt('Top YAML comment'),
        indentedCommentFoldable: hasChevronAt('Indented comment'),
        realHeadingFoldable: hasChevronAt('Real Heading'),
      };
    });
    assert.equal(liveActiveFoldInfo.topCommentFoldable, false, 'Live YAML # comment must not be foldable');
    assert.equal(liveActiveFoldInfo.indentedCommentFoldable, false, 'Live indented YAML # comment must not be foldable');
    assert.ok(liveActiveFoldInfo.realHeadingFoldable, 'Live real heading must be foldable');
    console.log('LIVE_FOLD_CHECK:', { livePassiveChevrons, ...liveActiveFoldInfo });

    // === 2. Unsaved edit in Read copy ===
    if (await longPanel.locator('.cm-lp-fm-scroll-line').count()) {
      await longPanel.locator('.cm-lp-fm-scroll-line').filter({ hasText: 'title:' }).click();
    } else {
      await longPanel.locator('.cm-lp-fm-line').filter({ hasText: 'title:' }).click();
    }
    await page.keyboard.press('End');
    await page.keyboard.type(' # unsaved');
    await page.waitForTimeout(80);
    assert.equal(await saveBtn.isDisabled(), false, 'Typing inside frontmatter must mark dirty');
    await switchMode(longPanel, 'Read');
    await longPanel.locator('.read-fm-copy').click();
    await page.waitForTimeout(80);
    const unsavedReadCopy = await page.evaluate(() => navigator.clipboard.readText());
    assert.ok(unsavedReadCopy.includes('# unsaved'), `Read copy must include unsaved edits: ${unsavedReadCopy}`);
    assert.ok(unsavedReadCopy.startsWith('---\r\n') && unsavedReadCopy.endsWith('\r\n---'), 'Unsaved Read copy must keep CRLF & both delimiters');

    // Undo back to clean in Live
    await switchMode(longPanel, 'Live');
    await longPanel.locator('.cm-lp-fm-line').first().waitFor();
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(80);

    // === 3. Empty & EOF & Invalid YAML (assert exact writeText arg, bypassing Windows CF_UNICODETEXT CRLF normalization) ===
    const emptyPanel = await openNote(page, 'empty.md');
    await emptyPanel.locator('.cm-lp-fm-frame, .cm-lp-fm-header').first().waitFor();
    await emptyPanel.locator('.cm-lp-fm-copy').click();
    await page.waitForTimeout(60);
    assert.equal(await page.evaluate(() => window.__copiedArgs[window.__copiedArgs.length - 1]), '---\n---');

    const eofPanel = await openNote(page, 'eof.md');
    await eofPanel.locator('.cm-lp-fm-frame, .cm-lp-fm-header').first().waitFor();
    await eofPanel.locator('.cm-lp-fm-copy').click();
    await page.waitForTimeout(60);
    assert.equal(await page.evaluate(() => window.__copiedArgs[window.__copiedArgs.length - 1]), EOF_FM);

    const invPanel = await openNote(page, 'invalid.md');
    await invPanel.locator('.cm-lp-fm-invalid-banner').waitFor();
    assert.deepEqual(await page.locator('.note-outline a').allInnerTexts(), ['Body After Invalid']);
    await invPanel.locator('.cm-lp-fm-copy').click();
    await page.waitForTimeout(60);
    assert.equal(
      await page.evaluate(() => window.__copiedArgs[window.__copiedArgs.length - 1]),
      '---\n# Not H1\nbroken: [[a: b\n---',
    );

    // === 4. Live typing boundary: open --- char-by-char, # comment, close --- char-by-char, delete & retype ===
    const scratchPanel = await openNote(page, 'scratch.md');
    await scratchPanel.locator('.cm-line').first().waitFor();
    await scratchPanel.locator('.cm-line').first().click();
    await page.keyboard.press('Home');
    await page.keyboard.press('Enter');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.type('---');
    await page.keyboard.press('Enter');
    await page.keyboard.type('# live comment');
    await page.keyboard.press('Enter');
    await page.keyboard.type('key: val');
    await page.keyboard.press('Enter');
    // Before closing ---: MUST NOT create frontmatter header, body stays visible!
    assert.equal(await scratchPanel.locator('.cm-lp-fm-header').count(), 0, 'Unclosed --- must not render frontmatter header');
    assert.ok((await scratchPanel.locator('.cm-content').textContent()).includes('Body text stays visible.'));

    // Type closing --- char-by-char
    await page.keyboard.type('-');
    assert.equal(await scratchPanel.locator('.cm-lp-fm-header').count(), 0);
    await page.keyboard.type('-');
    assert.equal(await scratchPanel.locator('.cm-lp-fm-header').count(), 0);
    await page.keyboard.type('-');
    await scratchPanel.locator('.cm-lp-fm-header').waitFor();
    assert.ok((await scratchPanel.locator('.cm-content').textContent()).includes('Body text stays visible.'));

    // Delete one '-' of closing --- -> header MUST disappear cleanly (no stale header)
    await page.keyboard.press('Backspace');
    await page.waitForTimeout(80);
    assert.equal(await scratchPanel.locator('.cm-lp-fm-header').count(), 0, 'Deleting closing --- must clear header immediately');
    assert.ok((await scratchPanel.locator('.cm-content').textContent()).includes('Body text stays visible.'));

    // Retype '-' -> header returns cleanly
    await page.keyboard.type('-');
    await scratchPanel.locator('.cm-lp-fm-header').waitFor();

    // Save payload matches exact typed bytes
    await page.keyboard.press('Control+s');
    await page.waitForTimeout(100);
    const savedScratch = await page.evaluate(() => window.__saved[window.__saved.length - 1]?.content);
    assert.equal(savedScratch, '---\n# live comment\nkey: val\n---\n# Start Here\n\nBody text stays visible.\n');

    // === 5. Brand-new empty note: open/close ---, ArrowUp/ArrowDown across boundary, click in/out, empty ---/--- ===
    const blankPanel = await openNote(page, 'blank.md');
    await blankPanel.locator('.cm-content').waitFor();
    await blankPanel.locator('.cm-content').click();
    await page.keyboard.type('---');
    await page.keyboard.press('Enter');
    await page.keyboard.type('title: test');
    await page.keyboard.press('Enter');
    await page.keyboard.type('# comment');
    await page.keyboard.press('Enter');
    await page.keyboard.type('tags: [a]');
    await page.keyboard.press('Enter');
    assert.equal(await blankPanel.locator('.cm-lp-fm-header').count(), 0, 'Unclosed frontmatter in blank note must not show header');

    await page.keyboard.type('---');
    await blankPanel.locator('.cm-lp-fm-header').waitFor();
    await blankPanel.locator('.cm-lp-fm-line.cm-lp-fm-bottom.cm-lp-fm-active-line').waitFor();

    // Move out via Enter and type body line
    await page.keyboard.press('Enter');
    await page.keyboard.type('Body line');
    await blankPanel.locator('.cm-lp-fm-frame').waitFor();
    assert.equal(await blankPanel.locator('.cm-lp-fm-header').count(), 1, 'Passive frame must keep header visible');

    // ArrowUp from body line MUST enter closing --- (not skip to opening ---)
    await page.keyboard.press('ArrowUp');
    await blankPanel.locator('.cm-lp-fm-line.cm-lp-fm-bottom.cm-lp-fm-active-line').waitFor();
    assert.equal(await blankPanel.locator('.cm-lp-fm-header').count(), 1);
    for (const expectedLine of ['tags: [a]', '# comment', 'title: test']) {
      await page.keyboard.press('ArrowUp');
      await page.waitForTimeout(40);
      assert.equal(await blankPanel.locator('.cm-activeLine').textContent(), expectedLine);
      assert.equal(await blankPanel.locator('.cm-lp-fm-header').count(), 1, `Header vanished on ${expectedLine}`);
    }
    await page.keyboard.press('ArrowUp');
    await blankPanel.locator('.cm-lp-fm-line.cm-lp-fm-top.cm-lp-fm-active-line').waitFor();
    assert.equal(await blankPanel.locator('.cm-lp-fm-header').count(), 1);

    // ArrowDown back out to body line
    for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowDown');
    await blankPanel.locator('.cm-lp-fm-frame').waitFor();
    assert.equal(await blankPanel.locator('.cm-activeLine').textContent(), 'Body line');

    // Click inside passive frame lands on clicked YAML line
    await blankPanel.locator('.cm-lp-fm-scroll-line', { hasText: 'tags: [a]' }).click();
    await blankPanel.locator('.cm-lp-fm-line.cm-lp-fm-active-line').waitFor();
    assert.equal(await blankPanel.locator('.cm-activeLine').textContent(), 'tags: [a]');

    // Break & restore opening --- cleanly
    await blankPanel.locator('.cm-lp-fm-line.cm-lp-fm-top').click();
    await page.keyboard.press('End');
    await page.keyboard.press('Backspace');
    await page.waitForTimeout(60);
    assert.equal(await blankPanel.locator('.cm-lp-fm-header').count(), 0, 'Breaking opening --- must clear header');
    await page.keyboard.type('-');
    await blankPanel.locator('.cm-lp-fm-header').waitFor();

    // Break & restore closing --- cleanly
    await blankPanel.locator('.cm-lp-fm-line.cm-lp-fm-bottom').click();
    await page.keyboard.press('End');
    await page.keyboard.press('Backspace');
    await page.waitForTimeout(60);
    assert.equal(await blankPanel.locator('.cm-lp-fm-header').count(), 0, 'Breaking closing --- must clear header');
    await page.keyboard.type('-');
    await blankPanel.locator('.cm-lp-fm-header').waitFor();

    // Verify exact raw Markdown saved bytes
    await page.keyboard.press('Control+s');
    await page.waitForTimeout(100);
    const savedBlank = await page.evaluate(() => window.__saved[window.__saved.length - 1]?.content);
    assert.equal(savedBlank, '---\ntitle: test\n# comment\ntags: [a]\n---\nBody line');

    // Empty frontmatter (---\n---) ArrowUp lands on closing --- and keeps stable height
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Backspace');
    await page.keyboard.type('---');
    await page.keyboard.press('Enter');
    await page.keyboard.type('---');
    await blankPanel.locator('.cm-lp-fm-invalid-banner').waitFor();
    const invalidActiveH = await blankPanel.evaluate((p) => {
      const top = p.querySelector('.cm-lp-fm-header-shell').getBoundingClientRect().top;
      const lines = p.querySelectorAll('.cm-lp-fm-line');
      return lines[lines.length - 1].getBoundingClientRect().bottom - top;
    });
    await page.keyboard.press('Enter');
    await page.keyboard.type('Body line');
    await blankPanel.locator('.cm-lp-fm-frame').waitFor();
    const invalidFrameH = await blankPanel.locator('.cm-lp-fm-frame').evaluate((el) => el.getBoundingClientRect().height);
    assert.ok(
      Math.abs(invalidFrameH - invalidActiveH) <= 4,
      `Expected empty invalid frontmatter height delta <= 4px, got frame=${invalidFrameH} active=${invalidActiveH}`,
    );
    await page.keyboard.press('ArrowUp');
    await blankPanel.locator('.cm-lp-fm-line.cm-lp-fm-bottom.cm-lp-fm-active-line').waitFor();
    await page.keyboard.press('ArrowDown');
    await blankPanel.locator('.cm-lp-fm-frame').waitFor();
    assert.equal(await blankPanel.locator('.cm-activeLine').textContent(), 'Body line');

    // === 6. Live Preview fold/unfold stays folded across caret movement (wrapped=false AND wrapped=true) ===
    const foldPanel = await openNote(page, 'long.md');
    await foldPanel.locator('.cm-lp-fm-frame, .cm-lp-fm-line').first().waitFor();
    const clickFmFoldChevron = async () => {
      const box = await foldPanel.evaluate((panel) => {
        const markers = Array.from(panel.querySelectorAll('.cm-foldGutter .cm-gutterElement'));
        const fmAnchor = panel.querySelector('.cm-lp-fm-line.cm-lp-fm-top') || panel.querySelector('.cm-lp-fm-frame');
        if (!fmAnchor) return null;
        const fr = fmAnchor.getBoundingClientRect();
        const m = markers.find((el) => {
          const mr = el.getBoundingClientRect();
          return mr.height > 0 && mr.top >= fr.top - 4 && mr.top <= fr.bottom + 4 && Boolean(el.querySelector('.cm-fold-chevron'));
        });
        if (!m) return null;
        const r = m.getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      });
      assert.ok(box, 'Expected fold chevron aligned with frontmatter in Live Preview');
      await page.mouse.move(box.x, box.y);
      await page.mouse.click(box.x, box.y);
      await page.waitForTimeout(80);
    };

    for (const wrapped of [false, true]) {
      const wrapBtn = foldPanel.locator('.cm-lp-fm-wrap');
      const isWrapped = (await wrapBtn.getAttribute('aria-pressed')) === 'true';
      if (isWrapped !== wrapped) {
        await wrapBtn.click();
        await page.waitForTimeout(80);
      }
      // Enter frontmatter line 1 to expose the line-1 fold chevron consistently
      if (await foldPanel.locator('.cm-lp-fm-scroll-line').count()) {
        await foldPanel.locator('.cm-lp-fm-scroll-line').first().click();
      }
      await foldPanel.locator('.cm-lp-fm-line.cm-lp-fm-top').waitFor();
      await foldPanel.locator('.cm-lp-fm-line.cm-lp-fm-top').click();
      await page.waitForTimeout(60);

      await clickFmFoldChevron();
      await foldPanel.locator('.cm-foldPlaceholder').waitFor();
      assert.equal(await foldPanel.locator('.cm-lp-fm-frame').count(), 0, `Folded frontmatter (wrapped=${wrapped}) must not render frame widget`);
      assert.equal(await foldPanel.locator('.cm-lp-fm-header').count(), 1, `Folded frontmatter (wrapped=${wrapped}) must keep header visible`);
      assert.ok(
        (await foldPanel.locator('.cm-lp-fm-line.cm-lp-fm-top').textContent()).includes('---'),
        `Folded frontmatter (wrapped=${wrapped}) must keep opening --- visible`,
      );

      // Move caret to body lines below (mouse click + ArrowDown) -> MUST stay folded with header + placeholder
      await foldPanel.locator('.cm-line', { hasText: 'Body line under real heading.' }).click();
      await page.waitForTimeout(80);
      await page.keyboard.press('ArrowDown');
      await page.waitForTimeout(80);
      assert.equal(await foldPanel.locator('.cm-foldPlaceholder').count(), 1, `Folded frontmatter (wrapped=${wrapped}) popped open on caret move`);
      assert.equal(await foldPanel.locator('.cm-lp-fm-frame').count(), 0, `Folded frontmatter (wrapped=${wrapped}) replaced by frame on caret move`);
      assert.equal(await foldPanel.locator('.cm-lp-fm-header').count(), 1, `Folded frontmatter (wrapped=${wrapped}) lost header on caret move`);
      assert.ok(
        (await foldPanel.locator('.cm-lp-fm-line.cm-lp-fm-top').textContent()).includes('---'),
        `Folded frontmatter (wrapped=${wrapped}) hid opening --- when caret moved out`,
      );
      assert.equal(
        (await foldPanel.locator('.cm-content').textContent()).includes('Exact Spacing Test'),
        false,
        `Folded frontmatter (wrapped=${wrapped}) leaked YAML body`,
      );

      // Unfold cleanly via placeholder click
      await foldPanel.locator('.cm-foldPlaceholder').click();
      await page.waitForTimeout(80);
      assert.equal(await foldPanel.locator('.cm-foldPlaceholder').count(), 0, `Unfold (wrapped=${wrapped}) did not clear placeholder`);
      assert.ok(
        (await foldPanel.locator('.cm-content').textContent()).includes('Exact Spacing Test'),
        `Unfold (wrapped=${wrapped}) did not restore YAML body`,
      );
      assert.equal(await foldPanel.locator('.cm-lp-fm-header').count(), 1, `Unfold (wrapped=${wrapped}) lost header`);
    }

    assert.equal(pageErrors.length, 0, `Page errors: ${pageErrors.map((e) => e.message).join('; ')}`);
    console.log('Frontmatter header & fold regression checks passed');
  }, {
    contextOptions: {
      viewport: { width: 1280, height: 820 },
      permissions: ['clipboard-read', 'clipboard-write'],
    },
  });
})().catch((error) => { console.error(error); process.exit(1); });
