const assert = require('node:assert/strict');
const { withNoteCheckPage } = require('./helpers/noteCheckFixture.cjs');

(async () => {
  await withNoteCheckPage(async ({ page, mediaRequests, notePanel, editorFor }) => {
    const searchInput = page.locator('.cmd-search-input');
    await searchInput.fill('');
    await searchInput.press('Escape');
    await page.getByRole('button',{name:'Toggle left sidebar'}).click();
    await page.locator('.file-tree').waitFor({state:'detached'});
    assert.equal(await notePanel('note.md').isVisible(), true);
    await page.getByRole('button',{name:'Toggle left sidebar'}).click();
    await page.locator('.file-tree').waitFor();
    await page.evaluate(() => window.setLargeTree());
    await page.getByRole('button',{name:'Refresh file tree'}).click();
    await page.getByRole('button',{name:'note-00000.md',exact:true}).waitFor();
    await page.locator('.tree-viewport').evaluate(element => { element.scrollTop = element.scrollHeight; });
    await page.getByRole('button',{name:'note-10999.md',exact:true}).waitFor();
    const treeScrollTop = await page.locator('.tree-viewport').evaluate(element => element.scrollTop);
    await page.getByRole('button',{name:'Toggle left sidebar'}).click();
    await page.locator('.file-tree').waitFor({state:'detached'});
    await page.getByRole('button',{name:'Toggle left sidebar'}).click();
    await page.getByRole('button',{name:'note-10999.md',exact:true}).waitFor();
    assert.equal(await page.locator('.tree-viewport').evaluate(element => element.scrollTop), treeScrollTop);
    await page.evaluate(() => window.restoreSmallTree());
    await page.getByRole('button',{name:'Refresh file tree'}).click();
    await page.locator('.tree-viewport').evaluate(element => { element.scrollTop = 0; });
    await page.getByRole('button',{name:'note.md',exact:true}).waitFor();
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'warm-charcoal');
    await page.locator('.settings-menu > summary').click();
    await page.getByRole('button', {name: 'Open Settings'}).click();
    await page.locator('summary[aria-label="Theme"]').click();
    await page.locator('.setting-select-menu[aria-label="Theme"]').getByRole('button', {name:'Warm Paper',exact:true}).click();
    await page.waitForFunction(() => window.appearance.theme === 'warm-paper');
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'warm-paper');
    await page.locator('summary[aria-label="Theme"]').click();
    await page.locator('.setting-select-menu[aria-label="Theme"]').getByRole('button', {name:'Warm Charcoal',exact:true}).click();
    await page.getByRole('button', { name: 'Close Settings', exact: true }).click();
    await page.locator('.settings-modal').waitFor({ state: 'detached' });
    assert.equal(await page.getByRole('button',{name:'run.exe',exact:true}).locator('svg path').count(), 3);
    await page.getByRole('button',{name:'note.md',exact:true}).click();
    // Rapid back-to-back appearance edits from the note menu are queued so the second choice is not dropped.
    await page.evaluate(() => window.holdAppearanceSave());
    await page.locator('.note-panel[data-note-path="note.md"] .note-more-menu > summary').click();
    await page.locator('.note-panel[data-note-path="note.md"] .note-more-content').getByRole('button',{name:'Wide'}).click();
    await page.locator('.note-panel[data-note-path="note.md"] .note-more-menu > summary').click();
    await page.locator('.note-panel[data-note-path="note.md"] .note-more-content').getByRole('button',{name:'Readable'}).click();
    await page.evaluate(() => window.releaseAppearanceSave());
    await page.waitForFunction(() => window.appearance.page_width === '74ch');
    assert.equal(await page.locator('.note-panel[data-note-path="note.md"] .note-more-content').getByRole('button',{name:'Framed'}).count(), 0);
    assert.equal(await page.locator('.note-panel[data-note-path="note.md"] .note-more-content').getByRole('button',{name:'Seamless'}).count(), 0);
    // Failed appearance save from the note menu rolls back and shows a visible alert banner.
    await page.evaluate(() => window.failNextAppearanceSave());
    await page.locator('.note-panel[data-note-path="note.md"] .note-more-menu > summary').click();
    await page.locator('.note-panel[data-note-path="note.md"] .note-more-content').getByRole('button',{name:'Full'}).click();
    await page.locator('.workspace-message[role="alert"]').filter({hasText:'Could not save appearance settings.'}).waitFor();
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--page-width').trim()), '74ch');
    await page.locator('.note-panel[data-note-path="note.md"] .note-more-menu > summary').click();
    await page.locator('.note-panel[data-note-path="note.md"] .note-more-content').getByRole('button',{name:'Wide'}).click();
    await page.waitForFunction(() => window.appearance.page_width === '96ch');
    const submitInlineCreate = async (value, { keepOpenOnError = false } = {}) => {
      const input = page.locator('.tree-inline-input');
      await input.waitFor();
      await input.fill(value);
      await input.press('Enter');
      if (!keepOpenOnError) await input.waitFor({ state: 'detached' });
    };
    await page.getByRole('button',{name:'New folder',exact:true}).click();
    await submitInlineCreate('Created');
    await page.getByRole('button',{name:'Created',exact:true}).click();
    await page.locator('.settings-menu > summary').click();
    await page.getByRole('button', {name: 'Open Settings'}).click();
    await page.getByLabel('New items folder').fill('Created');
    await page.getByRole('button', {name: 'Save folder'}).click();
    await page.getByText('Default folder saved.').waitFor();
    await page.getByRole('button', { name: 'Close Settings', exact: true }).click();
    await page.locator('.settings-modal').waitFor({ state: 'detached' });
    await page.getByRole('button',{name:'note.md',exact:true}).click();
    const newTreeNote = page.getByRole('complementary', { name: 'Workspace file tree' })
      .getByRole('button', { name: 'New file', exact: true });
    await newTreeNote.click();
    await submitInlineCreate('Draft');
    await page.getByRole('button',{name:'Draft.md',exact:true}).waitFor();
    await page.getByLabel('Search files').fill('Draft');
    await page.getByRole('button',{name:'Created/Draft.md',exact:true}).waitFor();
    await page.getByLabel('Search files').fill('');
    await newTreeNote.click();
    await submitInlineCreate('Draft', { keepOpenOnError: true });
    await page.getByText('Could not create the item. Check its name, location, and whether it already exists.').waitFor();
    await page.locator('.tree-inline-input').press('Escape');
    await page.locator('.tree-inline-input').waitFor({ state: 'detached' });
    await page.getByRole('button',{name:'note.md',exact:true}).click();
    await editorFor('note.md').waitFor();
    await editorFor('note.md').click();
    await page.keyboard.press('End'); await page.keyboard.type(' edited');
    await page.getByRole('button',{name:'Read',exact:true}).click();
    assert.equal(await page.locator('.note-content.read-mode .cm-lp-h1').innerText(), 'Initial edited');
    assert.equal(await page.locator('.note-outline a').count(), 1);
    assert.equal(await page.locator('.note-outline a').innerText(), 'Initial edited');
    await page.getByLabel('Filter headings').fill('initial');
    assert.equal(await page.locator('.note-outline a').count(), 1);
    await page.getByLabel('Filter headings').fill('not present');
    await page.getByText('No headings match this filter.').waitFor();
    await page.getByLabel('Filter headings').fill('');
    await page.getByRole('button',{name:'Source',exact:true}).click();
    assert.equal(await page.locator('.note-outline a').count(), 1);
    await page.locator('.note-outline a').first().click();
    assert.equal(await editorFor('note.md').evaluate(element => element.contains(document.activeElement)), true);
    await page.getByLabel('More note actions').click();
    assert.equal(await page.getByRole('button',{name:'Rename',exact:true}).isDisabled(), false);
    assert.equal(await page.getByRole('button',{name:'Copy',exact:true}).isDisabled(), true);
    await page.getByLabel('More note actions').click();
    await editorFor('note.md').focus();
    await page.keyboard.press('Control+z');
    assert.equal(await editorFor('note.md').innerText(), '# Initial');
    await page.keyboard.press('Control+y');
    await page.keyboard.press('Control+s');
    await page.waitForFunction(() => window.disk() === '# Initial edited');
    await page.locator('.document-tab.active .tab-dirty-indicator').waitFor({state:'detached'});
    assert.equal(await notePanel('note.md').locator('.note-notices').count(), 0);
    await page.getByRole('button',{name:'Read',exact:true}).click();
    await page.evaluate(() => window.external('# Root\n\n## Child\n\n### Detail\n\n## Other'));
    await page.getByText('File changed externally and was reloaded.').waitFor();
    await page.getByRole('button',{name:'Collapse all headings'}).click();
    assert.equal(await page.locator('.note-outline a').count(), 1);
    await page.getByRole('button',{name:'Expand all headings'}).click();
    assert.equal(await page.locator('.note-outline a').count(), 4);
    const nestedHeading = page.locator('.outline-row').filter({ has: page.getByRole('link', {name:'Detail', exact:true}) });
    assert.equal(await nestedHeading.locator('.outline-indent-guide').count(), 2);
    const guides = await page.locator('.outline-row > .outline-indent-guide:first-child').evaluateAll(
      els => els.map(el => el.getBoundingClientRect().toJSON())
    );
    assert.equal(guides.length, 3);
    for (let i = 1; i < guides.length; i++) {
      assert.equal(guides[i - 1].bottom, guides[i].top);
    }
    assert.deepEqual(await nestedHeading.locator('.outline-indent-guide').evaluateAll(els => els.map(el => {
      const s = getComputedStyle(el);
      return [s.backgroundColor, s.borderLeftWidth, s.left];
    })), [['rgba(0, 0, 0, 0)', '1px', '10px'], ['rgba(0, 0, 0, 0)', '1px', '26px']]);
    assert.equal(await nestedHeading.evaluate(element => element.getBoundingClientRect().height), 27);
    await page.getByRole('button',{name:'Toggle right sidebar'}).click();
    assert.equal(await page.locator('.note-outline').count(), 0);
    await page.getByRole('button',{name:'Toggle right sidebar'}).click();
    assert.equal(await page.locator('.note-outline a').count(), 4);
    await page.getByRole('button',{name:'Source',exact:true}).click();
    await editorFor('note.md').focus();
    await page.keyboard.press('Control+End');
    const status = page.locator('.status-details');
    await status.getByText('Ln 7, Col 9', { exact: true }).waitFor();
    await page.evaluate(() => window.external('# Remote'));
    await page.waitForFunction(() => document.querySelector('.cm-content')?.textContent === '# Remote');
    await status.getByText('Ln 1, Col 9', { exact: true }).waitFor();
    await editorFor('note.md').click(); await page.keyboard.press('End'); await page.keyboard.type(' local');
    await page.evaluate(() => window.external('# Other'));
    await page.getByText('File changed externally. Your editor content was kept.').waitFor();
    assert.equal(await editorFor('note.md').innerText(), '# Remote local');
    await page.getByRole('button',{name:'other.md',exact:true}).click();
    await editorFor('other.md').waitFor();
    assert.equal(await editorFor('other.md').innerText(), '# Other');
    assert.equal(await editorFor('note.md').innerText(), '# Remote local');
    await page.getByRole('button',{name:'Close note.md',exact:true}).click();
    const noteClosePrompt = notePanel('note.md').getByRole('alert').filter({hasText:'You have unsaved changes.'});
    await noteClosePrompt.waitFor();
    await noteClosePrompt.getByRole('button',{name:'Cancel',exact:true}).click();
    assert.equal(await editorFor('note.md').innerText(), '# Remote local');
    await page.getByRole('button',{name:'Overwrite with editor version'}).click();
    const overwriteDialog = page.locator('dialog.confirm-dialog[aria-label="Overwrite file on disk?"]');
    await overwriteDialog.waitFor();
    await overwriteDialog.getByRole('button',{name:'Cancel',exact:true}).click();
    await overwriteDialog.waitFor({state:'detached'});
    assert.equal(await page.evaluate(() => window.disk()), '# Other');
    assert.equal(await editorFor('note.md').innerText(), '# Remote local');
    await page.getByRole('button',{name:'Overwrite with editor version'}).click();
    await overwriteDialog.waitFor();
    await overwriteDialog.getByRole('button',{name:'Overwrite',exact:true}).click();
    await overwriteDialog.waitFor({state:'detached'});
    await page.waitForFunction(() => window.disk() === '# Remote local');
    await page.locator('.document-tab.active .tab-dirty-indicator').waitFor({state:'detached'});
    assert.equal(await notePanel('note.md').locator('.note-notices').count(), 0);
    await page.locator('.settings-menu > summary').click();
    await page.getByLabel('Autosave').check();
    await editorFor('note.md').focus(); await page.keyboard.press('End'); await page.keyboard.type(' autosave');
    await page.waitForFunction(() => window.disk() === '# Remote local autosave');
    await page.getByLabel('Autosave').uncheck();
    await page.locator('.settings-menu > summary').click();
    await page.evaluate(() => window.holdSave());
    await editorFor('note.md').focus();
    await page.keyboard.type(' first');
    await page.keyboard.press('Control+s');
    await page.keyboard.type(' later');
    await page.evaluate(() => window.releaseSave());
    await page.locator('.document-tab.active .tab-dirty-indicator').waitFor();
    await page.waitForFunction(() => window.disk() === '# Remote local autosave first');
    assert.equal(await editorFor('note.md').innerText(), '# Remote local autosave first later');
    assert.equal(await page.getByText('Saved.', {exact:true}).count(), 0);
    await page.evaluate(() => window.requestClose());
    const closeAllDialog = page.getByRole('alertdialog');
    await closeAllDialog.waitFor();
    await closeAllDialog.getByRole('button',{name:'Cancel',exact:true}).click();
    assert.equal(await page.evaluate(() => window.didClose), false);
    await page.evaluate(() => window.requestClose());
    await page.getByRole('alertdialog').getByRole('button',{name:'Discard all',exact:true}).click();
    await page.waitForFunction(() => window.didClose);
    await page.reload();
    await page.locator('.workspace-picker > summary').click();
    await page.getByRole('button',{name:'test',exact:true}).click();
    await page.getByRole('button',{name:'note.md',exact:true}).click();
    await editorFor('note.md').waitFor();
    await page.locator('.settings-menu > summary').click();
    await page.getByLabel('Auto-reload unchanged notes').uncheck();
    await page.locator('.settings-menu > summary').click();
    await page.evaluate(() => window.external('# Notify'));
    await page.getByText('File changed externally. Your editor content was kept.').waitFor();
    assert.equal(await editorFor('note.md').innerText(), '# Initial');
    await page.getByRole('button',{name:'Load disk version'}).click();
    assert.equal(await editorFor('note.md').innerText(), '# Notify');
    await editorFor('note.md').focus();
    await page.keyboard.press('End'); await page.keyboard.type(' local');
    await page.evaluate(() => window.external('# Missed event', false));
    await page.keyboard.press('Control+s');
    await page.getByText('File changed externally. Your editor content was kept.').waitFor();
    assert.equal(await page.evaluate(() => window.disk()), '# Missed event');
    assert.equal(await editorFor('note.md').innerText(), '# Notify local');
    await page.evaluate(() => window.external(null));
    await page.getByText('File cannot be read. Your edits are safe in the editor. Once the file is accessible, choose Check again before saving.').waitFor();
    assert.equal(await editorFor('note.md').innerText(), '# Notify local');
    await page.reload();
    await page.locator('.workspace-picker > summary').click();
    await page.getByRole('button',{name:'test',exact:true}).click();
    await page.getByRole('button',{name:'note.md',exact:true}).click();
    await editorFor('note.md').waitFor();
    await page.locator('.settings-menu > summary').click();
    await page.getByLabel('Autosave').check();
    await page.locator('.settings-menu > summary').click();
    await editorFor('note.md').focus();
    await page.keyboard.press('End'); await page.keyboard.type(' local');
    await page.evaluate(() => window.external('# Conflict'));
    await page.getByText('File changed externally. Your editor content was kept.').waitFor();
    await page.evaluate(() => window.restore());
    await page.waitForFunction(() => window.disk() === '# Initial local');
    await page.evaluate(() => window.external('![Picture](images/photo.png)\n\n[Page](guide.pdf#page=3)\n\n[Guide](guide.pdf)\n\n[Other](other.md)'));
    await page.getByText('File changed externally and was reloaded.').waitFor();
    await page.getByRole('button',{name:'Read',exact:true}).click();
    const imageSrc = await page.locator('.note-content.read-mode .cm-lp-image-block img').getAttribute('src');
    const imageUrl = new URL(imageSrc);
    assert.equal(imageUrl.searchParams.get('note'), 'note.md');
    assert.equal(imageUrl.searchParams.get('src'), 'images/photo.png');
    await page.getByRole('link',{name:'Page',exact:true}).click();
    await page.getByText('Opening a specific section of this file is not supported.').waitFor();
    assert.equal(await page.evaluate(() => window.openedFile), undefined);
    await page.getByRole('link',{name:'Guide'}).click();
    await page.waitForFunction(() => window.openedFile?.path === 'guide.pdf');
    assert.deepEqual(await page.evaluate(() => window.openedFile), {id:'w',path:'guide.pdf'});
    await page.evaluate(() => {
      window.pywebview.api.open_workspace_file = async () => false;
      window.pywebview.api.reveal_workspace_file = async (id, path) => { window.revealedFile = {id, path} };
    });
    const blockedDialog = page.locator('dialog.confirm-dialog[aria-label="File type blocked"]');
    await page.getByRole('button',{name:'run.exe',exact:true}).click();
    await blockedDialog.waitFor();
    await blockedDialog.getByRole('button',{name:'Cancel',exact:true}).click();
    await blockedDialog.waitFor({state:'detached'});
    assert.equal(await page.evaluate(() => window.revealedFile), undefined);
    await page.getByRole('button',{name:'run.exe',exact:true}).click();
    await blockedDialog.waitFor();
    await blockedDialog.getByRole('button',{name:'Show in file manager',exact:true}).click();
    await blockedDialog.waitFor({state:'detached'});
    await page.waitForFunction(() => window.revealedFile?.path === 'run.exe');
    await page.getByRole('link',{name:'Guide'}).click();
    await blockedDialog.waitFor();
    await blockedDialog.getByRole('button',{name:'Show in file manager',exact:true}).click();
    await blockedDialog.waitFor({state:'detached'});
    await page.waitForFunction(() => window.revealedFile?.path === 'guide.pdf');
    await page.getByRole('link',{name:'Other'}).click();
    await page.getByText('other.md',{exact:true}).first().waitFor();
    // Verify Rename is exposed in the Markdown note menu (full move/rename scenarios are covered in rename_move_check.cjs).
    await page.locator('.note-panel[data-note-path="other.md"] .note-more-menu > summary').click();
    assert.equal(await page.locator('.note-panel[data-note-path="other.md"] .note-more-content').getByRole('button', { name: 'Rename', exact: true }).isDisabled(), false);
    await page.keyboard.press('Escape');
    const otherEditor = editorFor('other.md');
    await notePanel('other.md').locator('.note-mode-group').getByRole('button', { name: 'Live', exact: true }).click();
    await otherEditor.focus();
    await page.keyboard.press('Control+End');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await notePanel('other.md').locator('.note-mode-group').getByRole('button', { name: 'Source', exact: true }).click();
    const beforePastedImage = await otherEditor.innerText();
    await notePanel('other.md').locator('.note-mode-group').getByRole('button', { name: 'Live', exact: true }).click();
    await otherEditor.focus();
    await page.keyboard.press('Control+End');
    await page.evaluate(() => {
      const editor = document.querySelector('.note-panel[data-note-path="other.md"] .cm-content');
      const transfer = new DataTransfer();
      transfer.items.add(new File([Uint8Array.of(137,80,78,71,13,10,26,10)], 'Diagram #1 [final].png', { type: 'image/png' }));
      const event = new Event('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'clipboardData', { value: transfer });
      editor.dispatchEvent(event);
    });
    await page.waitForFunction(() => window.attachmentCalls.length === 1);
    await page.waitForFunction(() => document.querySelector('.note-panel[data-note-path="other.md"] .cm-content')?.textContent?.includes('Diagram #1'));
    await notePanel('other.md').locator('.note-mode-group').getByRole('button', { name: 'Source', exact: true }).click();
    assert.ok((await otherEditor.innerText()).includes('![Diagram #1 final.png](../assets/Diagram%20%231%20%5Bfinal%5D.png)'));
    assert.equal(await page.evaluate(() => window.attachmentCalls[0].note), 'other.md');
    assert.ok(await page.evaluate(() => window.attachmentCalls[0].encodedData.length > 0));
    await notePanel('other.md').locator('.note-mode-group').getByRole('button', { name: 'Live', exact: true }).click();
    const liveImage = notePanel('other.md').locator('.cm-lp-image-block img');
    await liveImage.waitFor();
    const liveImageUrl = new URL(await liveImage.getAttribute('src'));
    assert.equal(liveImageUrl.searchParams.get('note'), 'other.md');
    assert.equal(liveImageUrl.searchParams.get('src'), '../assets/Diagram%20%231%20%5Bfinal%5D.png');
    await page.waitForFunction(() => {
      const image = document.querySelector('.note-panel[data-note-path="other.md"] .cm-lp-image-block img');
      return image?.complete && image.naturalWidth === 1;
    });
    await notePanel('other.md').locator('.note-mode-group').getByRole('button', { name: 'Read', exact: true }).click();
    const readImage = notePanel('other.md').locator('.note-content.read-mode .cm-lp-image-block img');
    await readImage.waitFor();
    const readImageUrl = new URL(await readImage.getAttribute('src'));
    assert.equal(readImageUrl.searchParams.get('note'), 'other.md');
    assert.equal(readImageUrl.searchParams.get('src'), '../assets/Diagram%20%231%20%5Bfinal%5D.png');
    await page.waitForFunction(() => {
      const image = document.querySelector('.note-panel[data-note-path="other.md"] .note-content.read-mode .cm-lp-image-block img');
      return image?.complete && image.naturalWidth === 1;
    });
    assert.ok(mediaRequests.some((request) => {
      const url = new URL(request);
      return url.searchParams.get('note') === 'other.md' && url.searchParams.get('src') === '../assets/Diagram%20%231%20%5Bfinal%5D.png';
    }), 'Live and Read image rendering use the existing workspace media URL');
    await notePanel('other.md').locator('.note-mode-group').getByRole('button', { name: 'Source', exact: true }).click();
    await otherEditor.press('Control+z');
    assert.equal(await otherEditor.innerText(), beforePastedImage, 'one undo removes the pasted image reference');

    await page.evaluate(() => {
      const editor = document.querySelector('.note-panel[data-note-path="other.md"] .cm-content');
      const transfer = new DataTransfer();
      transfer.items.add(new File([Uint8Array.of(137,80,78,71,13,10,26,10)], 'Dropped image.png', { type: 'image/png' }));
      const over = new Event('dragover', { bubbles: true, cancelable: true });
      Object.defineProperty(over, 'dataTransfer', { value: { types: ['Files'], items: [{ kind: 'file', type: 'image/png', getAsFile: () => null }] } });
      editor.dispatchEvent(over);
      window.protectedDragoverAllowed = over.defaultPrevented;
      const rect = editor.getBoundingClientRect();
      const event = new MouseEvent('drop', { bubbles: true, cancelable: true, clientX: rect.left + 2, clientY: rect.top + 2 });
      Object.defineProperty(event, 'dataTransfer', { value: transfer });
      editor.dispatchEvent(event);
    });
    assert.equal(await page.evaluate(() => window.protectedDragoverAllowed), true, 'file type metadata is enough to allow a protected-mode dragover');
    await page.waitForFunction(() => window.attachmentCalls.length === 2);
    await page.waitForFunction(() => document.querySelector('.note-panel[data-note-path="other.md"] .cm-content')?.textContent?.includes('Dropped image.png'));
    assert.ok((await otherEditor.innerText()).startsWith('![Dropped image.png](../assets/Dropped%20image.png)'), 'drop inserts at the event coordinate');
    await otherEditor.press('Control+z');
    assert.equal(await otherEditor.innerText(), beforePastedImage, 'one undo removes the dropped image reference');

    await otherEditor.focus();
    await page.keyboard.press('Control+End');
    await page.evaluate(() => {
      const editor = document.querySelector('.note-panel[data-note-path="other.md"] .cm-content');
      const transfer = new DataTransfer();
      transfer.items.add(new File(['audio fixture'], 'Voice clip.mp3', { type: 'audio/mpeg' }));
      transfer.items.add(new File(['video fixture'], 'Scene #1.mp4', { type: 'video/mp4' }));
      transfer.items.add(new File(['%PDF-1.7\n%%EOF'], 'Reference.pdf', { type: 'application/pdf' }));
      transfer.items.add(new File(['print("attached preview")\n'], 'Türkçe helper.py', { type: 'text/x-python' }));
      const event = new Event('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'clipboardData', { value: transfer });
      editor.dispatchEvent(event);
    });
    await page.waitForFunction(() => window.attachmentCalls.length === 6);
    await page.waitForFunction(() => document.querySelector('.note-panel[data-note-path="other.md"] .cm-content')?.textContent?.includes('Reference.pdf'));
    assert.match(await otherEditor.innerText(), /!\[Scene #1\.mp4\]\(\.\.\/assets\/Scene%20%231\.mp4\)/);
    assert.match(await otherEditor.innerText(), /!\[Türkçe helper\.py\]\(\.\.\/assets\/T%C3%BCrk%C3%A7e%20helper\.py\)/);
    await notePanel('other.md').locator('.note-mode-group').getByRole('button', { name: 'Live', exact: true }).click();
    await notePanel('other.md').locator('.cm-lp-attachment-link').filter({ hasText: 'Reference.pdf' }).waitFor();
    await notePanel('other.md').locator('.cm-lp-text-embed-code').filter({ hasText: 'attached preview' }).waitFor();
    assert.ok(await notePanel('other.md').locator('.cm-lp-audio-block').count() === 1, 'audio attachments use the existing Live media control path');
    assert.ok(await notePanel('other.md').locator('.cm-lp-video-block').count() === 1, 'video attachments use the existing Live media control path');
    await notePanel('other.md').locator('.note-mode-group').getByRole('button', { name: 'Read', exact: true }).click();
    await notePanel('other.md').locator('.note-content.read-mode .cm-lp-attachment-link').filter({ hasText: 'Reference.pdf' }).waitFor();
    assert.equal(await notePanel('other.md').locator('.note-content.read-mode img[src$="Reference.pdf"]').count(), 0, 'PDF embeds show an accessible open link instead of a broken image');
    await notePanel('other.md').locator('.note-mode-group').getByRole('button', { name: 'Source', exact: true }).click();
    await otherEditor.press('Control+z');
    assert.equal(await otherEditor.innerText(), beforePastedImage, 'one undo removes all pasted attachment references');

    await page.evaluate(() => {
      const editor = document.querySelector('.note-panel[data-note-path="other.md"] .cm-content');
      const transfer = new DataTransfer();
      transfer.items.add(new File([Uint8Array.of(60,115,118,103,47,62)], 'vector.svg', { type: 'image/svg+xml' }));
      const event = new Event('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'clipboardData', { value: transfer });
      editor.dispatchEvent(event);
    });
    await page.getByText('This file type cannot be added as an attachment.', { exact: true }).waitFor();
    assert.equal(await otherEditor.innerText(), beforePastedImage, 'a rejected file leaves the note unchanged');

    await page.evaluate(() => {
      window.failNextAttachmentSave();
      const editor = document.querySelector('.note-panel[data-note-path="other.md"] .cm-content');
      const transfer = new DataTransfer();
      transfer.items.add(new File(['failed fixture'], 'Failed image.png', { type: 'image/png' }));
      const event = new Event('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'clipboardData', { value: transfer });
      editor.dispatchEvent(event);
    });
    await page.getByText('Could not save an attachment. Check the file and workspace attachment folder.', { exact: true }).waitFor();
    assert.equal(await otherEditor.innerText(), beforePastedImage, 'failed attachment save leaves the note unchanged');

    await page.evaluate(() => {
      window.holdAttachmentSave();
      const editor = document.querySelector('.note-panel[data-note-path="other.md"] .cm-content');
      const transfer = new DataTransfer();
      transfer.items.add(new File([Uint8Array.of(137,80,78,71,13,10,26,10)], 'Late image.png', { type: 'image/png' }));
      const event = new Event('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'clipboardData', { value: transfer });
      editor.dispatchEvent(event);
    });
    await page.waitForFunction(() => window.attachmentCalls.length === 8);
    await otherEditor.press('Control+Home');
    await page.evaluate(() => window.releaseAttachmentSave());
    await page.waitForFunction(() => document.querySelector('.note-panel[data-note-path="other.md"] .cm-content')?.textContent?.includes('Late image.png'));
    assert.ok((await otherEditor.innerText()).endsWith('![Late image.png](../assets/Late%20image.png)'), 'a moved caret does not change the original paste insertion position');
    await otherEditor.press('Control+z');
    assert.equal(await otherEditor.innerText(), beforePastedImage);

    await page.evaluate(() => {
      window.holdAttachmentSave();
      const editor = document.querySelector('.note-panel[data-note-path="other.md"] .cm-content');
      const transfer = new DataTransfer();
      transfer.items.add(new File([Uint8Array.of(137,80,78,71,13,10,26,10)], 'Stale image.png', { type: 'image/png' }));
      const event = new Event('paste', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'clipboardData', { value: transfer });
      editor.dispatchEvent(event);
    });
    await page.waitForFunction(() => window.attachmentCalls.length === 9);
    await page.getByRole('button', { name: 'note.md', exact: true }).first().click();
    await page.waitForFunction(() => document.querySelector('.note-panel[data-note-path="other.md"]')?.classList.contains('inactive'));
    await page.evaluate(() => window.releaseAttachmentSave());
    await page.waitForTimeout(50);
    assert.doesNotMatch(await otherEditor.innerText(), /Stale image\.png/, 'a late save does not insert into an inactive note');
    const panel = notePanel('note.md');
    const switchMode = name => panel.locator('.note-mode-group').getByRole('button', { name, exact: true }).click();
    await switchMode('Live');
    // At scrollTop 0, measuring just the scroll position misses changes to the page layout.
    await page.evaluate(() => window.external('# Welcome\n\nFirst paragraph.\n\n## Steps\n\n- One\n- Two\n- Three\n\n## Last heading'))
    await panel.getByText('First paragraph.', { exact: true }).waitFor()
    for (const mode of ['Live', 'Source']) {
      await switchMode(mode)
      await panel.evaluate(root => {
        const measure = () => {
          const blocks = [...root.querySelectorAll('.cm-line')]
          const positions = ['Welcome', 'First paragraph.', 'Steps', 'Last heading'].map(label =>
            blocks.find(el => el.textContent.includes(label))?.getBoundingClientRect().top)
          const column = root.querySelector('.cm-content').getBoundingClientRect()
          return [...positions, column.left, column.width]
        }
        window.positions = [measure()]
        function sample() {
          window.positions.push(measure())
          window.positionFrame = requestAnimationFrame(sample)
        }
        window.positionFrame = requestAnimationFrame(sample)
      })
      await switchMode('Read')
      const frames = await page.evaluate(async () => {
        for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame)
        cancelAnimationFrame(window.positionFrame)
        return window.positions
      })
      assert.ok(frames.every(frame => frame.every((value, i) => Math.abs(value - frames[0][i]) < 2)),
        `${mode} to Read moved content: ${JSON.stringify(frames)}`)
    }
    await switchMode('Live')
    await page.evaluate(() => window.external(Array.from({ length: 100 }, (_, i) => 'Paragraph ' + i).join('\n\n')));
    await panel.getByText('Paragraph 0', { exact: true }).waitFor();
    await panel.locator('.cm-scroller').evaluate(el => { el.scrollTop = 970; });
    await panel.getByText('Paragraph 17', { exact: true }).waitFor();
    async function checkModePosition(name, expectedRow = '') {
      // Start sampling before the click so a one-frame jump cannot escape the check.
      await panel.evaluate((root, row) => {
        const origin = root.querySelector('.cm-scroller').getBoundingClientRect().top;
        const blocks = () => [...root.querySelectorAll('.note-content:not([hidden]) :is(.cm-line, tbody tr)')];
        const first = blocks().find(el => row ? el.textContent.includes(row) :
          el.textContent.startsWith('Paragraph') && el.getBoundingClientRect().top >= origin);
        const label = row || first.textContent;
        window.modeFrames = [first.getBoundingClientRect().top];
        function sample() {
          const block = blocks().find(el => row ? el.textContent.includes(row) : el.textContent === label);
          window.modeFrames.push(block?.getBoundingClientRect().top);
          window.modeFrame = requestAnimationFrame(sample);
        }
        window.modeFrame = requestAnimationFrame(sample);
      }, expectedRow);
      await switchMode(name);
      const frames = await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => {
        cancelAnimationFrame(window.modeFrame);
        resolve(window.modeFrames);
      }))));
      assert.ok(frames.every(y => Math.abs(y - frames[0]) < 2), name + ' moved ' + (expectedRow || 'paragraph') + ': ' + frames);
    }
    const transitions = ['Source', 'Live', 'Read', 'Source', 'Read', 'Live'];
    for (const name of transitions) await checkModePosition(name);
    // A wrapped paragraph crossing the top edge must not jump to align the list below.
    const wrapped = 'Wrapped paragraph '.repeat(16);
    await page.evaluate(text => window.external(('Before\n\n').repeat(35) + text + '\n\n- One\n- Two\n- Three\n\n' + 'After\n\n'.repeat(70)), wrapped);
    for (const mode of ['Live', 'Source']) {
      await switchMode(mode);
      const paragraph = panel.locator('.cm-line').filter({hasText: 'Wrapped paragraph'}).first();
      await paragraph.scrollIntoViewIfNeeded();
      await paragraph.evaluate(el => {
        const scroll = el.closest('.cm-scroller');
        scroll.scrollTop += el.getBoundingClientRect().top - scroll.getBoundingClientRect().top + 5;
      });
      await checkModePosition('Read', 'Wrapped paragraph');
    }
    await switchMode('Live');
    await page.evaluate(() => window.external('# Table\n\n| Label | Item |\n| --- | --- |\n' +
      Array.from({ length: 180 }, (_, i) => '| Row-' + String(i).padStart(3, '0') + ' | Value |').join('\n')));
    const row = panel.locator('.cm-lp-table-block tbody tr').nth(90);
    await row.waitFor();
    await row.evaluate(el => {
      const scroll = el.closest('.cm-scroller');
      scroll.scrollTop += el.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 15;
    });
    for (const name of transitions) await checkModePosition(name, 'Row-090');
    // A single trailing line of prose above the heading has different margins
    // in Read and CodeMirror. Check the heading itself across both return paths.
    await page.evaluate(() => window.external(Array.from({ length: 140 }, (_, i) =>
      '# Section ' + i + '\n\nShort paragraph ' + i + '.\n').join('\n')));
    await panel.locator('.cm-scroller').evaluate(el => { el.scrollTop = 0; });
    await panel.getByText('Section 0', { exact: true }).waitFor();
    for (const mode of ['Live', 'Source']) {
      await switchMode('Read');
      // CodeMirror virtualizes offscreen lines, so scroll in steps until Section 97 renders.
      const heading = panel.locator('.note-content.read-mode .cm-lp-h1').filter({ hasText: /^Section 97$/ }).first();
      await panel.locator('.cm-scroller').evaluate(el => {
        el.scrollTop = Math.floor(el.scrollHeight * (97 / 140));
      });
      await heading.waitFor({ timeout: 5000 }).catch(async () => {
        for (let step = 0.55; step <= 0.85; step += 0.05) {
          await panel.locator('.cm-scroller').evaluate((el, s) => {
            el.scrollTop = Math.floor(el.scrollHeight * s);
          }, step);
          await page.waitForTimeout(80);
          if (await heading.count()) break;
        }
      });
      await heading.waitFor();
      await heading.evaluate(el => {
        const scroll = el.closest('.cm-scroller');
        scroll.scrollTop += el.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 48;
      });
      await checkModePosition(mode, 'Section 97');
    }
    // CodeMirror's built-in panel styles must not override the custom Find controls.
    for (const name of ['Live', 'Source']) {
      await switchMode(name);
      await editorFor('note.md').focus();
      await page.keyboard.press('Control+f');
      const searchPanel = panel.locator('.cm-panel.cm-search.pyne-find-panel');
      await searchPanel.waitFor();
      const metrics = await searchPanel.evaluate(el => {
        const close = el.querySelector('.pyne-find-close');
        return {
          padding: getComputedStyle(el).padding,
          fonts: [el, el.querySelector('.pyne-find-input'), el.querySelector('.pyne-find-option span'), close]
            .map(node => getComputedStyle(node).fontSize),
          closeSize: [close.offsetWidth, close.offsetHeight],
        };
      });
      assert.equal(metrics.padding, '7px 9px');
      assert.deepEqual(metrics.fonts, ['13px', '13px', '14px', '13px']);
      assert.deepEqual(metrics.closeSize, [26, 27]);
      await page.keyboard.press('Escape');
    }
    // Check tall valid and invalid YAML frontmatter preserve scroll position entering/leaving Read.
    await switchMode('Live');
    await panel.locator('.cm-scroller').evaluate(el => { el.scrollTop = 0; });
    const tallFm = '---\n' + Array.from({ length: 45 }, (_, i) => `field_${i}: value number ${i}`).join('\n') + '\n---\n\n' +
      Array.from({ length: 40 }, (_, i) => `Body ${i}`).join('\n\n');
    await page.evaluate(t => window.external(t), tallFm);
    await panel.getByText('field_0: value number 0').waitFor();
    await panel.locator('.cm-scroller').evaluate(el => { el.scrollTop = 450; });
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    await switchMode('Read');
    await panel.locator('.note-content.read-mode .cm-lp-fm-frame').waitFor();
    const fmReadScroll = await panel.locator('.cm-scroller').evaluate(el => el.scrollTop);
    assert.ok(fmReadScroll > 200, `Expected tall valid frontmatter Read scrollTop > 200, got ${fmReadScroll}`);
    await switchMode('Live');
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    const fmBackLiveScroll = await panel.locator('.cm-scroller').evaluate(el => el.scrollTop);
    assert.ok(fmBackLiveScroll > 200, `Expected tall valid frontmatter Live scrollTop > 200, got ${fmBackLiveScroll}`);
    const invalidFm = '---\ntitle: [unclosed\n' + Array.from({ length: 30 }, (_, i) => `bad_${i}: oops`).join('\n') + '\n---\n\n# After\n\nBody.';
    await page.evaluate(t => window.external(t), invalidFm);
    await panel.locator('.cm-scroller').evaluate(el => { el.scrollTop = 0; });
    await panel.getByText('bad_0: oops').waitFor();
    await panel.locator('.cm-scroller').evaluate(el => { el.scrollTop = 250; });
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    await switchMode('Read');
    await panel.locator('.note-content.read-mode .cm-lp-fm-invalid-banner').waitFor();
    const invReadScroll = await panel.locator('.cm-scroller').evaluate(el => el.scrollTop);
    assert.ok(invReadScroll > 100, `Expected tall invalid frontmatter Read scrollTop > 100, got ${invReadScroll}`);
    console.log('headless editor checks passed');
  });
})().catch((error) => { console.error(error); process.exit(1); });
