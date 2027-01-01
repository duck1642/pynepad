const assert = require('node:assert/strict');
const { maybeScreenshot, withLivePreviewPage } = require('./helpers/livePreviewFixture.cjs');

(async () => {
  await withLivePreviewPage(async ({ page, panel, pageErrors, fixture }) => {
    // 1. Default mode is Live
    assert.equal(await panel.getByRole('button', { name: 'Live', exact: true }).getAttribute('aria-pressed'), 'true');

    // Move cursor to "Tail line" at the end so Heading One is idle
    await panel.evaluate((root) => {
      const content = root.querySelector('.cm-content');
      let tile = content?.cmTile || null;
      while (tile && tile.parent) tile = tile.parent;
      const view = tile?.view;
      if (!view) throw new Error('CodeMirror view unavailable');
      const end = view.state.doc.length;
      view.dispatch({ selection: { anchor: end } });
      view.focus();
    });
    await page.waitForTimeout(150);

    // 2. Idle Live Preview checks
    assert.equal(await panel.locator('.cm-lp-h1').textContent(), 'Heading One');
    assert.equal(await panel.locator('.cm-lp-bullet').count(), 1);
    assert.equal(await panel.locator('.cm-lp-checkbox').count(), 2);
    assert.equal(await panel.locator('.cm-lp-code-header .cm-lp-code-lang').textContent(), 'ts');
    assert.equal((await panel.locator('.cm-lp-code-header .cm-lp-code-copy').textContent()).trim(), '');
    const liveWrapBtn = panel.locator('.cm-lp-code-header .cm-lp-code-wrap');
    assert.equal(await liveWrapBtn.getAttribute('aria-pressed'), 'true');
    await liveWrapBtn.click();
    await page.waitForTimeout(80);
    assert.equal(await panel.locator('.cm-lp-code-header .cm-lp-code-wrap').getAttribute('aria-pressed'), 'false');
    assert.equal(await panel.locator('.cm-lp-codeblock.cm-lp-codeblock-wrapped').count(), 0);
    await panel.locator('.cm-lp-code-header .cm-lp-code-wrap').click();
    await page.waitForTimeout(80);
    assert.equal(await panel.locator('.cm-lp-code-header .cm-lp-code-wrap').getAttribute('aria-pressed'), 'true');
    assert.ok((await panel.locator('.cm-lp-codeblock.cm-lp-codeblock-wrapped').count()) > 0);
    assert.equal(await panel.locator('.cm-lp-image-block img').count(), 1);
    const liveAudio = panel.locator('.cm-lp-audio');
    const liveVideo = panel.locator('.cm-lp-video');
    await liveAudio.waitFor();
    await liveVideo.waitFor();
    await panel.locator('.cm-lp-media-fallback').waitFor();
    assert.equal(await liveAudio.evaluate((el) => el.controls), true, 'Live audio uses native controls');
    assert.equal(await liveVideo.evaluate((el) => el.controls), true, 'Live video uses native controls');
    assert.ok((await panel.locator('.cm-lp-media-fallback').textContent()).includes('missing or format unsupported'));

    await panel.evaluate((root) => {
      const content = root.querySelector('.cm-content');
      let tile = content?.cmTile || null;
      while (tile && tile.parent) tile = tile.parent;
      const view = tile?.view;
      if (!view) throw new Error('CodeMirror view unavailable');
      const pos = view.state.doc.toString().indexOf('![Python source]');
      if (pos < 0) throw new Error('Python embed fixture missing');
      root.querySelector('.cm-scroller').scrollTop = view.lineBlockAt(pos).top;
    });
    await page.waitForTimeout(120);
    const livePythonEmbed = panel.locator('.cm-lp-text-embed').filter({ hasText: 'Python source' });
    await livePythonEmbed.waitFor({ timeout: 3000 });
    await livePythonEmbed.locator('.cm-lp-text-embed-code code').waitFor();
    assert.ok((await livePythonEmbed.locator('.cm-lp-text-embed-code').textContent()).includes('def greet(name):'));
    await page.waitForFunction(() => document.querySelectorAll('.cm-lp-text-embed-code code span').length > 0);
    const plainEmbed = panel.locator('.cm-lp-text-embed').filter({ hasText: 'Plain text' });
    await plainEmbed.locator('.cm-lp-text-embed-code').waitFor();
    assert.equal(await plainEmbed.locator('.cm-lp-text-embed-code b').count(), 0, 'Embedded text is never interpreted as HTML');
    assert.ok((await plainEmbed.locator('.cm-lp-text-embed-code').textContent()).includes('<b>literal markup</b>'));
    const longEmbed = panel.locator('.cm-lp-text-embed').filter({ hasText: 'Long preview' });
    await longEmbed.locator('.cm-lp-text-embed-code').waitFor();
    assert.equal((await longEmbed.locator('.cm-lp-text-embed-code').textContent()).length, 32000, 'Preview content is capped at 32k characters');
    assert.ok((await longEmbed.locator('.cm-lp-text-embed-truncated').textContent()).includes('Open the file'));
    assert.ok((await panel.locator('.cm-lp-text-embed-status').allTextContents()).some((text) => text.includes('binary data')));
    assert.ok((await panel.locator('.cm-lp-text-embed-status').allTextContents()).some((text) => text.includes('limited to 2 MB')));
    assert.ok((await panel.locator('.cm-lp-text-embed-status').allTextContents()).some((text) => text.includes('file may be missing')));

    await page.evaluate(() => { window.__copiedText = null; });
    await livePythonEmbed.getByRole('button', { name: 'Copy preview text' }).click();
    await page.waitForFunction(() => window.__copiedText?.includes('def greet(name):'));
    await page.evaluate(() => { window.__clipboardShouldFail = true; });
    const copyPreviewBtn = livePythonEmbed.getByRole('button', { name: 'Copy preview text' });
    await copyPreviewBtn.click();
    await livePythonEmbed.getByText('Could not copy this preview.').waitFor();
    assert.equal(await copyPreviewBtn.getAttribute('aria-label'), 'Copy preview text');
    assert.equal(await copyPreviewBtn.getAttribute('title'), 'Copy preview text');
    assert.equal((await copyPreviewBtn.textContent()).trim(), '', 'Copy preview button is icon-only');
    assert.equal(await livePythonEmbed.locator('.cm-lp-text-embed-status[role="status"]').textContent(), 'Could not copy this preview.');
    await page.evaluate(() => { window.__clipboardShouldFail = false; });
    await livePythonEmbed.getByRole('button', { name: 'Open src/example.py' }).click();
    await page.locator('.note-panel[data-note-path="src/example.py"][data-editor-kind="text"]').waitFor();
    await page.getByRole('button', { name: 'live.md', exact: true }).click();
    await panel.locator('.note-content.live-preview .cm-content').waitFor();

    await panel.evaluate((root) => {
      const content = root.querySelector('.cm-content');
      let tile = content?.cmTile || null;
      while (tile && tile.parent) tile = tile.parent;
      const view = tile?.view;
      if (!view) throw new Error('CodeMirror view unavailable');
      const pos = view.state.doc.toString().indexOf('![Embedded note]');
      if (pos < 0) throw new Error('Markdown note embed fixture missing');
      root.querySelector('.cm-scroller').scrollTop = view.lineBlockAt(pos).top;
    });
    const liveNoteEmbed = panel.locator('.cm-lp-note-embed').filter({ hasText: 'Embedded note' });
    await liveNoteEmbed.locator('.cm-lp-note-embed-body h1', { hasText: 'Embedded child note' }).waitFor();
    assert.ok(!(await liveNoteEmbed.locator('.cm-lp-note-embed-body').textContent()).includes('Hidden embedded frontmatter'));
    assert.ok((await liveNoteEmbed.locator('.cm-lp-note-embed-body strong').textContent()).includes('rendered'));
    assert.equal(await liveNoteEmbed.locator('.cm-lp-note-embed-body .cm-lp-note-embed').count(), 0, 'Nested note embeds remain links');
    assert.equal(await liveNoteEmbed.locator('.note-embed-nested-link').textContent(), 'Nested note');
    await liveNoteEmbed.locator('.cm-lp-note-embed-truncated').waitFor();
    await liveNoteEmbed.locator('.cm-lp-text-embed-code code').waitFor();
    const liveEmbeddedImage = liveNoteEmbed.locator('.cm-lp-note-embed-body img[alt="Embedded image"]');
    await liveEmbeddedImage.waitFor();
    assert.equal(await liveEmbeddedImage.evaluate((img) => new URL(img.src).searchParams.get('note')), 'folder/child.md');
    assert.equal(await liveEmbeddedImage.evaluate((img) => new URL(img.src).searchParams.get('src')), '../images/%C3%A7ay%20time.png');
    assert.equal(await liveEmbeddedImage.evaluate((img) => decodeURIComponent(new URL(img.src).searchParams.get('src'))), '../images/çay time.png');
    const liveEmbeddedAudio = liveNoteEmbed.locator('.read-audio[aria-label="Embedded audio"]');
    await liveEmbeddedAudio.waitFor();
    assert.equal(await liveEmbeddedAudio.evaluate((audio) => audio.controls), true);
    assert.equal(await liveEmbeddedAudio.evaluate((audio) => new URL(audio.src).searchParams.get('note')), 'folder/child.md');
    assert.equal(await page.evaluate(() => Boolean(window.__embeddedScriptRan)), false, 'Embedded HTML is sanitized');
    await panel.evaluate((root) => { root.querySelector('.cm-scroller').scrollTop = 0; });

    await maybeScreenshot(page, 'live_preview_idle.png');

    // 3. Node-level reveal: click inside "bold text"
    await panel.locator('.cm-lp-strong', { hasText: 'bold text' }).click();
    await page.waitForTimeout(180);
    const lineText = await panel.locator('.cm-line', { hasText: 'bold text' }).textContent();
    assert.ok(lineText.includes('**bold text**'), `Expected **bold text** revealed, got: ${lineText}`);
    assert.ok(!lineText.includes('*italic text*'), `Expected *italic text* markers hidden on same line, got: ${lineText}`);
    assert.ok(!lineText.includes('`inline code`'), `Expected inline code backticks hidden on same line, got: ${lineText}`);
    assert.ok(!lineText.includes('(target.md)'), `Expected link URL hidden on same line, got: ${lineText}`);

    await maybeScreenshot(page, 'live_preview_node_reveal.png');

    // 4. Task checkbox click toggles "[ ]" -> "[x]"
    const firstCheckbox = panel.locator('.cm-lp-checkbox').first();
    assert.equal(await firstCheckbox.isChecked(), false);
    await firstCheckbox.click();
    await page.waitForTimeout(100);
    assert.equal(await firstCheckbox.isChecked(), true);

    // 5. Selection changes reveal the active heading without a timer.
    const h1Line = panel.locator('.cm-lp-h1');
    await h1Line.scrollIntoViewIfNeeded();
    const h1Box = await h1Line.boundingBox();
    await page.mouse.move(h1Box.x + 12, h1Box.y + h1Box.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(40);
    assert.equal(await h1Line.textContent(), '# Heading One');
    await page.mouse.up();
    await page.waitForTimeout(180);
    // After release, "# " reveals
    assert.equal(await h1Line.textContent(), '# Heading One');

    // 6. Plain click edits the link; Ctrl-click opens it in the current tab.
    const linkEl = panel.locator('.cm-lp-link', { hasText: 'Target Note' });
    assert.equal(await linkEl.evaluate((el) => getComputedStyle(el).cursor), 'text');
    const pausesBeforeTabSwitch = await page.evaluate(() => window.__mediaPauseCount);
    await linkEl.click();
    assert.ok((await panel.locator('.cm-line', { hasText: 'Target Note' }).textContent()).includes('(target.md)'));
    await linkEl.click({ modifiers: ['Control'] });
    await page.locator('.note-panel[data-note-path="target.md"]:not(.inactive)').waitFor();
    await page.waitForFunction((previous) => window.__mediaPauseCount > previous, pausesBeforeTabSwitch);

    await page.getByRole('button', { name: 'live.md', exact: true }).click();
    await panel.locator('.cm-content').waitFor();
    const linkLine = panel.locator('.cm-line', { hasText: 'Target Note' });
    await linkLine.click({ position: { x: 4, y: 10 } });
    await page.keyboard.press('End');
    for (let i = 0; i < 8; i++) {
      await page.keyboard.press('ArrowLeft');
    }
    await page.waitForTimeout(180);
    assert.ok((await linkLine.textContent()).includes('(target.md)'));
    assert.equal(
      await panel.locator('.cm-lp-link', { hasText: 'Target Note' }).evaluate((el) => getComputedStyle(el).cursor),
      'text',
    );

    // 7. Switch back to live.md, test Read mode icon-only copy button and Source mode preservation
    await page.getByRole('button', { name: 'live.md', exact: true }).click();
    await panel.getByRole('button', { name: 'Read', exact: true }).click();
    await panel.locator('.note-read .read-code-copy').waitFor();
    const readPythonEmbed = panel.locator('.note-read .read-text-embed').filter({ hasText: 'Python source' });
    await readPythonEmbed.locator('.read-text-embed-code code').waitFor();
    assert.ok((await readPythonEmbed.locator('.read-text-embed-code').textContent()).includes('def greet(name):'));
    const readNoteEmbed = panel.locator('.read-note-embed').filter({ hasText: 'Embedded note' });
    await readNoteEmbed.locator('.read-note-embed-body h1', { hasText: 'Embedded child note' }).waitFor();
    assert.ok(!(await readNoteEmbed.locator('.read-note-embed-body').textContent()).includes('Hidden embedded frontmatter'));
    assert.ok((await readNoteEmbed.locator('.read-note-embed-body strong').textContent()).includes('rendered'));
    assert.equal(await readNoteEmbed.locator('.read-note-embed-body .read-note-embed').count(), 0, 'Nested note embeds remain links');
    assert.equal(await readNoteEmbed.locator('.note-embed-nested-link').textContent(), 'Nested note');
    await readNoteEmbed.locator('.read-note-embed-truncated').waitFor();
    await readNoteEmbed.locator('.read-text-embed-code code').waitFor();
    const readEmbeddedImage = readNoteEmbed.locator('.read-note-embed-body img[alt="Embedded image"]');
    await readEmbeddedImage.waitFor();
    assert.equal(await readEmbeddedImage.evaluate((img) => new URL(img.src).searchParams.get('note')), 'folder/child.md');
    assert.equal(await readEmbeddedImage.evaluate((img) => new URL(img.src).searchParams.get('src')), '../images/%C3%A7ay%20time.png');
    assert.equal(await readEmbeddedImage.evaluate((img) => decodeURIComponent(new URL(img.src).searchParams.get('src'))), '../images/çay time.png');
    const readEmbeddedAudio = readNoteEmbed.locator('.read-audio[aria-label="Embedded audio"]');
    await readEmbeddedAudio.waitFor();
    assert.equal(await readEmbeddedAudio.evaluate((audio) => audio.controls), true);
    assert.equal(await readEmbeddedAudio.evaluate((audio) => new URL(audio.src).searchParams.get('note')), 'folder/child.md');
    await panel.locator('.read-note-embed').filter({ hasText: 'Self note' }).getByText('A note cannot embed itself.').waitFor();
    await panel.locator('.read-note-embed').filter({ hasText: 'Missing note' }).getByText('Could not load this note preview.', { exact: false }).waitFor();
    await panel.locator('.read-note-embed').filter({ hasText: 'Outside note' }).getByText('Could not load this note preview.', { exact: false }).waitFor();
    await panel.locator('.read-note-embed').filter({ hasText: 'Oversized note' }).getByText('Markdown preview is limited to 2 MB.').waitFor();
    assert.equal(await page.evaluate(() => Boolean(window.__embeddedScriptRan)), false, 'Embedded HTML is sanitized in Read');
    assert.ok((await panel.locator('.note-read .read-text-embed-status').allTextContents()).some((text) => text.includes('binary data')));
    assert.ok((await panel.locator('.note-read .read-text-embed-status').allTextContents()).some((text) => text.includes('limited to 2 MB')));
    assert.ok((await panel.locator('.note-read .read-text-embed-status').allTextContents()).some((text) => text.includes('file may be missing')));
    const exampleReadsBeforeExternalChange = fixture.exampleReadCount;
    const missingReadsBeforeExternalChange = fixture.missingReadCount;
    fixture.exampleBody = 'def updated_from_disk():\n    return "fresh contents"\n';
    fixture.missingTextAvailable = true;
    await page.waitForTimeout(100);
    assert.ok((await readPythonEmbed.locator('.read-text-embed-code').textContent()).includes('def greet(name):'), 'A mounted Read preview stays unchanged until it is remounted');
    assert.ok((await panel.locator('.note-read .read-text-embed-status').allTextContents()).some((text) => text.includes('file may be missing')), 'A mounted error preview stays unchanged until it is remounted');
    const readAudio = panel.locator('.note-read audio[aria-label="Audio"]');
    const readVideo = panel.locator('.note-read video[aria-label="Video"]');
    await readAudio.waitFor();
    await readVideo.waitFor();
    await panel.locator('.note-read .read-media-fallback').waitFor();
    assert.equal(await readAudio.evaluate((el) => el.controls), true, 'Read audio uses native controls');
    assert.equal(await readVideo.evaluate((el) => el.controls), true, 'Read video uses native controls');
    assert.ok(await panel.locator('.note-read a').filter({ hasText: 'Video file' }).count() === 1, 'Ordinary Markdown video link stays a link');
    assert.equal((await panel.locator('.note-read .read-code-copy').textContent()).trim(), '');
    const readWrapBtn = panel.locator('.note-read .read-code-wrap');
    assert.equal(await readWrapBtn.getAttribute('aria-pressed'), 'false');
    await readWrapBtn.click();
    assert.equal(await readWrapBtn.getAttribute('aria-pressed'), 'true');
    assert.equal(await panel.locator('.note-read .read-code-block.wrapped').count(), 1);

    await panel.getByRole('button', { name: 'Source', exact: true }).click();
    await panel.locator('.cm-content').waitFor();
    assert.equal(await panel.locator('.cm-lp-h1').count(), 0);
    const sourceText = await panel.evaluate((root) => {
      const content = root.querySelector('.cm-content');
      let tile = content?.cmTile || null;
      while (tile && tile.parent) tile = tile.parent;
      if (!tile?.view) throw new Error('CodeMirror view unavailable');
      return tile.view.state.doc.toString();
    });
    assert.ok(sourceText.includes('![Audio](voice.wav)'));
    assert.ok(sourceText.includes('![Video](clip.mp4)'));
    assert.ok(sourceText.includes('![Missing](missing.mp4)'));
    assert.ok(sourceText.includes('![Python source](src/example.py)'));
    assert.ok(sourceText.includes('![Plain text](notes.txt)'));
    assert.ok(sourceText.includes('![Oversized preview](oversized.txt)'));
    assert.ok(sourceText.includes('![Embedded note](folder/child.md)'));
    assert.ok(sourceText.includes('![Self note](live.md)'));
    assert.ok(sourceText.includes('![Oversized note](oversized.md)'));
    assert.equal(await panel.getByRole('button', { name: 'Source', exact: true }).getAttribute('aria-pressed'), 'true');

    await panel.getByRole('button', { name: 'Read', exact: true }).click();
    const refreshedReadPython = panel.locator('.note-read .read-text-embed').filter({ hasText: 'Python source' });
    await refreshedReadPython.getByText('def updated_from_disk()', { exact: false }).waitFor();
    const recoveredReadEmbed = panel.locator('.note-read .read-text-embed').filter({ hasText: 'Missing source' });
    await recoveredReadEmbed.getByText('def recovered()', { exact: false }).waitFor();
    assert.ok(fixture.exampleReadCount > exampleReadsBeforeExternalChange, 'Remounting Read rereads a previously successful embed');
    assert.ok(fixture.missingReadCount > missingReadsBeforeExternalChange, 'Remounting Read retries a previously failed embed');

    const exampleReadsBeforeLiveRemount = fixture.exampleReadCount;
    fixture.exampleBody = 'def refreshed_in_live():\n    return "visible again"\n';
    await panel.getByRole('button', { name: 'Source', exact: true }).click();
    await panel.locator('.cm-content').waitFor();
    await panel.getByRole('button', { name: 'Live', exact: true }).click();
    await panel.locator('.note-content.live-preview .cm-content').waitFor();
    await panel.evaluate((root) => {
      const content = root.querySelector('.cm-content');
      let tile = content?.cmTile || null;
      while (tile && tile.parent) tile = tile.parent;
      const view = tile?.view;
      if (!view) throw new Error('CodeMirror view unavailable');
      const pos = view.state.doc.toString().indexOf('![Python source]');
      if (pos < 0) throw new Error('Python embed fixture missing');
      root.querySelector('.cm-scroller').scrollTop = view.lineBlockAt(pos).top;
    });
    const refreshedLivePython = panel.locator('.cm-lp-text-embed').filter({ hasText: 'Python source' });
    await refreshedLivePython.getByText('def refreshed_in_live()', { exact: false }).waitFor();
    assert.ok(fixture.exampleReadCount > exampleReadsBeforeLiveRemount, 'Remounting a visible Live embed rereads changed contents');

    // 8. Regression checks on edge.md: unclosed fenced code block & mid-typing emphasis
    await page.getByRole('button', { name: 'edge.md', exact: true }).click();
    const edgePanel = page.locator('.note-panel[data-note-path="edge.md"]');
    await edgePanel.locator('.note-content.live-preview .cm-content').waitFor();

    // Place cursor at start of line 1 ("**one** middle **two**"), outside the code block
    const firstLine = edgePanel.locator('.cm-line').first();
    await firstLine.click();
    await page.keyboard.press('Home');
    await page.waitForTimeout(150);

    // 8a. Unclosed fenced code block at EOF keeps last line visible and copies full body
    assert.equal(await edgePanel.locator('.cm-lp-codeblock-end-hidden').count(), 0);
    const codeLinesText = await edgePanel.locator('.cm-lp-codeblock').allTextContents();
    assert.ok(
      codeLinesText.some((t) => t.includes('const b = 2')),
      `Expected last line "const b = 2" to remain visible, got: ${JSON.stringify(codeLinesText)}`,
    );
    await edgePanel.locator('.cm-lp-code-copy').click();
    await page.waitForTimeout(100);
    assert.equal(await page.evaluate(() => window.__copiedText), 'const a = 1\nconst b = 2');

    // 8b. Cursor inside "middle" of "**one** middle **two**" must NOT bold "middle"
    await firstLine.click();
    await page.keyboard.press('Home');
    for (let i = 0; i < 11; i++) await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(150);
    const strongTexts = await firstLine.locator('.cm-lp-strong').allTextContents();
    assert.ok(
      !strongTexts.some((t) => t.includes('middle')),
      `Expected "middle" not to be bolded, got strong spans: ${JSON.stringify(strongTexts)}`,
    );

    // 8c. Cursor on "b" inside "`a * b * c`" must NOT italicize "b"
    const codeLine = edgePanel.locator('.cm-line', { hasText: 'a * b * c' });
    await codeLine.click();
    await page.keyboard.press('Home');
    for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight');
    await page.waitForTimeout(150);
    assert.equal(await codeLine.locator('.cm-lp-em').count(), 0);


    await page.getByRole('button', { name: 'live.md', exact: true }).click();
    await panel.getByRole('button', { name: 'Live', exact: true }).click();
    await panel.locator('.note-content.live-preview .cm-content').click();
    // Reduced-motion mode must not freeze CodeMirror's .cm-cursorLayer blink
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.waitForTimeout(40);
    const reducedMotionCaret = await panel.evaluate(() => {
      const layer = document.querySelector('.note-panel[data-note-path="live.md"] .cm-cursorLayer');
      const tab = document.querySelector('.document-tab.active');
      const lcs = layer ? getComputedStyle(layer) : null;
      const tcs = tab ? getComputedStyle(tab) : null;
      return {
        durationSec: lcs ? parseFloat(lcs.animationDuration) : 0,
        iterations: lcs ? lcs.animationIterationCount : null,
        uiTransitionSec: tcs ? parseFloat(tcs.transitionDuration) : null,
      };
    });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    assert.equal(reducedMotionCaret.iterations, 'infinite', 'Caret layer must keep infinite blink under reduced motion');
    assert.ok(reducedMotionCaret.durationSec >= 1, `Caret blink duration should be >= 1s, got ${reducedMotionCaret.durationSec}s`);
    assert.ok(reducedMotionCaret.uiTransitionSec !== null && reducedMotionCaret.uiTransitionSec < 0.01, `UI transitions must stay reduced, got ${reducedMotionCaret.uiTransitionSec}s`);


    await page.getByRole('button', { name: 'live.md', exact: true }).click();
    await panel.getByRole('button', { name: 'Read', exact: true }).click();
    const linkedReadEmbed = panel.locator('.read-note-embed').filter({ hasText: 'Embedded note' });
    const siblingLink = linkedReadEmbed.locator('a[data-note-base="folder/child.md"]', { hasText: 'Sibling note' });
    await siblingLink.waitFor();
    await siblingLink.click();
    await page.locator('.note-panel[data-note-path="folder/sibling.md"]:not(.inactive)').waitFor();
    assert.ok(await page.locator('.note-panel[data-note-path="folder/sibling.md"] .note-read').count() === 0);


    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.map((e) => e.message).join('; ')}`);
    console.log('Live Preview V1 Playwright checks passed');
  });
})().catch((error) => { console.error(error); process.exit(1); });
