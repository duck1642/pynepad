const { chromium } = require('playwright-core');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const path = require('node:path');
const net = require('node:net');

(async () => {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  const baseUrl = `http://127.0.0.1:${port}`;
  const vite = spawn(
    process.execPath,
    [path.resolve(__dirname, '../node_modules/vite/bin/vite.js'), '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
    { cwd: path.resolve(__dirname, '..'), stdio: 'ignore' },
  );
  let browser;
  try {
    for (let attempt = 0; ; attempt++) {
      try { if ((await fetch(baseUrl)).ok) break; } catch {}
      if (attempt >= 100 || vite.exitCode !== null) throw Error('Vite did not start');
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    });
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const pageErrors = [];
    page.on('pageerror', (err) => pageErrors.push(err));
    await page.addInitScript(() => {
      let releaseSettings;
      const settingsReady = new Promise((resolve) => { releaseSettings = resolve; });
      let holdBlocked = false;
      let releaseBlocked;
      let failNextBlocked = false;
      const notes = new Map([
        ['note.md', { content: '# Root\n\n## Child\n\n## Other\n\n```python\nprint(\'hi\')\n```', version: '1' }],
        ['other.md', { content: '# Second\n\n- First item\n-\n\nParagraph\n-', version: '1' }],
        ['regressions.md', {
          content: [
            'Paragraph',
            '- item',
            '---',
            '',
            'Title',
            '---',
            '',
            'Top title',
            '===',
            '',
            '> ## Same',
            '',
            '- ## Same',
            '',
            '## Same',
            '',
            'Same',
            '---',
            '',
            '```c++',
            'int x = 1;',
            '```',
            '',
            '```c#',
            'var x = 1;',
            '```',
            '',
            '```f#',
            'let x = 1',
            '```',
            '',
            '```plaintext',
            '\\section{not latex}',
            '```',
          ].join('\n'),
          version: '1',
        }],
        ['crlf.md', { content: 'line1\r\nline2\r\nline3\r\nline4', version: '1' }],
        ['parser-edge.md', { content: '# Start\n\nAlpha\n-\tBeta\n---\n\n<pre>raw line one\nraw line two</pre>', version: '1' }],
        ['styled.md', { content: '# Heading One\n\nParagraph with **bold**, *italic*, and `code`.\n\n> Quoted block\n\nTail line', version: '1' }],
      ]);
      const items = [
        { name: 'note.md', is_directory: false, modified_time: null },
        { name: 'other.md', is_directory: false, modified_time: null },
        { name: 'regressions.md', is_directory: false, modified_time: null },
        { name: 'crlf.md', is_directory: false, modified_time: null },
        { name: 'parser-edge.md', is_directory: false, modified_time: null },
        { name: 'styled.md', is_directory: false, modified_time: null },
      ];
      let activeWorkspacePath = 'test';
      const workspaceAttachmentFolders = { test: '.attachments', other: 'other-assets' };
      const snap = (workspacePath = activeWorkspacePath) => {
        const id = workspacePath === 'other' ? 'other-w' : 'w';
        return {
        workspace_id: id,
        revision: 1,
        watcher_error: null,
        directories: [{ workspace_id: id, path: '', items, loading: false, stale: false, error: null }],
      };
      };
      window.blockedSaveCalls = [];
      window.linkUpdateCalls = [];
      window.linkUpdateScopeCalls = [];
      window.attachmentFolderCalls = [];
      window.attachmentFolders = workspaceAttachmentFolders;
      window.workspaceSettingsRequests = [];
      window.openWorkspaceCalls = [];
      window.palettePrefixSaveCalls = [];
      window.tabSizeSaveCalls = [];
      let savedTabSize = 4;
      let savedPalettePrefixes = {};
      let failNextPrefixSave = false;
      window.failNextPrefixSave = () => { failNextPrefixSave = true; };
      let defaultNoteMode = 'live';
      let automaticLinkUpdate = true;
      let linkUpdateScope = 'skip_hidden';
      window.releaseSettings = () => releaseSettings();
      window.holdBlockedSave = () => { holdBlocked = true; };
      window.releaseBlockedSave = () => { holdBlocked = false; releaseBlocked?.(); releaseBlocked = undefined; };
      window.failNextBlockedSave = () => { failNextBlocked = true; };
      window.appearance = {
        theme: 'warm-charcoal',
        surface_mode: 'framed',
        page_width: '74ch',
        fonts: { ui: ['system-ui'], body: ['serif'], monospace: ['monospace'] },
        font_sizes: { ui: 14, body: 16, monospace: 14 },
        font_weights: { ui: 400, body: 400, monospace: 400 },
        theme_overrides: {},
        custom_themes: {},
        file_icons: { set: 'minimal', extensions: {} },
      };
      window.copiedText = '';
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async (text) => { window.copiedText = text; } },
      });
      window.pywebview = {
        state: new EventTarget(),
        api: {
          get_settings: async () => {
            await settingsReady;
            return {
              workspaces: ['test'],
              blocked_extensions: ['.exe', '.bat'],
              palette_prefixes: { ...savedPalettePrefixes },
              tab_size: savedTabSize,
              editor: { autosave: false, auto_reload: true, reload_notice: true },
            };
          },
          choose_workspace_directory: async () => window.workspaceChoice,
          add_workspace: async (path) => ['test', path],
          list_previous_drafts: async (root) => root === 'extra'
            ? [{ path: 'test.md', revision: 'old', savedAt: Date.now(), text: 'previous draft' }] : [],
          list_previous_history: async (root, file) => root === 'extra' && file === 'test.md'
            ? [{ id: 'version1', created_ns: Date.now() * 1e6, reason: 'save', size_bytes: 8 }] : [],
          read_previous_history: async (root, file, id) => [root, file, id].join('/'),
          relocate_workspace: async (_old, path) => ['test', path],
          remove_workspace: async (path) => (path === 'test' ? [] : ['test']),
          set_blocked_extensions: async (extensions) => {
            window.blockedSaveCalls.push([...extensions]);
            if (holdBlocked) await new Promise((resolve) => { releaseBlocked = resolve; });
            if (failNextBlocked) {
              failNextBlocked = false;
              throw Error('invalid extension');
            }
          },
          set_palette_prefixes: async (prefixes) => {
            window.palettePrefixSaveCalls.push({ ...prefixes });
            if (failNextPrefixSave) {
              failNextPrefixSave = false;
              throw Error('Backend prefix save failed');
            }
            savedPalettePrefixes = { ...prefixes };
            return { ...savedPalettePrefixes };
          },
          set_tab_size: async (size) => {
            window.tabSizeSaveCalls.push(size);
            savedTabSize = size;
            return savedTabSize;
          },
          get_workspace_settings: async (workspacePath) => {
            window.workspaceSettingsRequests.push(workspacePath);
            return {
            automatic_link_update: automaticLinkUpdate,
            link_update_scope: linkUpdateScope,
            appearance: window.appearance,
            attachment_folder: workspaceAttachmentFolders[workspacePath] ?? '.attachments',
            new_notes_folder: '.',
            default_note_mode: defaultNoteMode,
            };
          },
          set_attachment_folder: async (id, folder) => {
            if (folder?.includes('..')) throw Error('Attachment folder must stay inside the workspace.');
            const workspacePath = id === 'other-w' ? 'other' : 'test';
            const saved = folder?.trim() || '.attachments';
            window.attachmentFolderCalls.push({ id, folder: folder ?? null, saved });
            workspaceAttachmentFolders[workspacePath] = saved;
            return saved;
          },
          set_default_note_mode: async (_id, mode) => { defaultNoteMode = mode; },
          set_automatic_link_update: async (_id, enabled) => {
            automaticLinkUpdate = enabled;
            window.linkUpdateCalls.push(enabled);
          },
          set_link_update_scope: async (_id, scope) => {
            linkUpdateScope = scope;
            window.linkUpdateScopeCalls.push(scope);
          },
          set_workspace_appearance: async (id, patch) => { Object.assign(window.appearance, patch); },
          open_workspace: async (workspacePath) => {
            activeWorkspacePath = workspacePath;
            window.openWorkspaceCalls.push(workspacePath);
            return snap(workspacePath);
          },
          get_tree: async () => snap(),
          refresh_tree: async () => snap(),
          set_open_notes: async () => {},
          media_url: async () => 'http://127.0.0.1:12345/image',
          read_note: async (id, notePath) => ({ path: notePath, ...notes.get(notePath) }),
        },
      };
    });

    await page.goto(baseUrl);

    // 1. Blocked extensions stay locked while startup settings are loading.
    const openSettings = async () => {
      await page.locator('.settings-menu > summary').click();
      await page.getByRole('button', { name: 'Open Settings' }).click();
      await page.locator('.settings-modal[role="dialog"]').waitFor();
      assert.equal(await page.locator('.document-tabs-list [role="tab"]', { hasText: 'Settings' }).count(), 0);
      assert.equal(await page.locator('.settings-document-tab').count(), 0);
    };
    const closeSettingsByButton = async () => {
      await page.getByRole('button', { name: 'Close Settings', exact: true }).click();
      await page.locator('.settings-modal').waitFor({ state: 'detached' });
    };
    const closeSettingsByEscape = async () => {
      await page.keyboard.press('Escape');
      await page.locator('.settings-modal').waitFor({ state: 'detached' });
    };

    await openSettings();
    await page.getByRole('tab', { name: 'Application' }).click();
    const extInput = page.locator('#settings-blocked-extensions');
    await extInput.waitFor();
    assert.equal(await extInput.isDisabled(), true);
    await page.getByText('Loading blocked extensions...').waitFor();

    // Release initial settings and verify existing extensions load before edits.
    await page.evaluate(() => window.releaseSettings());
    await page.getByRole('listitem').filter({ hasText: '.exe' }).waitFor();
    await page.getByRole('listitem').filter({ hasText: '.bat' }).waitFor();
    assert.equal(await extInput.isDisabled(), false);

    // Workspace actions in Settings and the picker share the same list.
    await page.evaluate(() => { window.workspaceChoice = 'extra'; });
    await page.locator('.settings-modal').getByRole('button', { name: 'Add workspace...' }).click();
    await page.locator('.settings-modal').getByText('extra', { exact: true }).waitFor();
    await closeSettingsByButton();
    await page.locator('.workspace-picker > summary').click();
    await page.getByRole('button', { name: 'extra', exact: true }).waitFor();
    await page.locator('.workspace-picker > summary').click();
    await openSettings();
    await page.getByRole('tab', { name: 'Application' }).click();
    await page.evaluate(() => { window.workspaceChoice = 'relocated'; });
    await page.locator('.settings-modal').getByRole('button', { name: 'Change path for extra' }).click();
    await page.locator('.settings-modal').getByText('relocated', { exact: true }).waitFor();
    await page.getByText('Review previous location', { exact: true }).click();
    await page.getByText('Copying recovers text only; the original BOM and line endings may not be preserved.').waitFor();
    assert.equal(await page.getByLabel('Previous workspace path').inputValue(), 'extra');
    await page.getByRole('button', { name: 'Find drafts' }).click();
    await page.getByRole('button', { name: /#1 .*test.md/ }).click();
    const previous = page.getByLabel(/Read-only preview/);
    assert.equal(await previous.inputValue(), 'previous draft');
    assert.equal(await previous.isEditable(), false);
    await page.getByLabel(/Previous file path relative/).fill('test.md');
    await page.getByRole('button', { name: 'Find history' }).click();
    await page.getByRole('button', { name: /#1 .*8 bytes/ }).click();
    assert.equal(await previous.inputValue(), 'extra/test.md/version1');
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
      configurable: true, value: { writeText: async text => { window.copiedPrevious = text; } },
    }));
    await page.getByRole('button', { name: 'Copy text', exact: true }).click();
    assert.equal(await page.evaluate(() => window.copiedPrevious), 'extra/test.md/version1');
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
      configurable: true, value: { writeText: async () => { throw Error('clipboard denied'); } },
    }));
    await page.getByRole('button', { name: 'Copy text', exact: true }).click();
    await page.getByRole('status').getByText('Copy the selected text using your system Copy command.').waitFor();
    assert.equal(await previous.evaluate(el => document.activeElement === el && el.selectionStart === 0 && el.selectionEnd === el.value.length), true);
    await page.evaluate(() => { delete navigator.clipboard; });
    await page.getByLabel('Previous workspace path').fill('other');
    assert.equal(await previous.count(), 0);
    await page.getByText('Review previous location', { exact: true }).click();
    if (process.env.ACORN_PREVIOUS_ONLY) {
      assert.deepEqual(pageErrors, []);
      console.log('headless previous location checks passed');
      return;
    }
    page.once('dialog', (dialog) => dialog.accept());
    await page.locator('.settings-modal').getByRole('button', { name: 'Remove relocated' }).click();
    assert.equal(await page.locator('.settings-modal').getByText('relocated', { exact: true }).count(), 0);
    await closeSettingsByEscape();
    await page.locator('.workspace-picker > summary').click();
    assert.equal(await page.getByRole('button', { name: 'relocated', exact: true }).count(), 0);
    await page.locator('.workspace-picker > summary').click();

    // Attachment-folder state follows the selected workspace and does not leak between workspaces.
    await openSettings();
    await page.getByRole('tab', { name: 'Application' }).click();
    await page.evaluate(() => { window.workspaceChoice = 'other'; });
    await page.locator('.settings-modal').getByRole('button', { name: 'Add workspace...' }).click();
    await page.locator('.settings-modal').getByText('other', { exact: true }).waitFor();
    await closeSettingsByButton();
    await page.locator('.workspace-picker > summary').click();
    await page.getByRole('button', { name: 'other', exact: true }).click();
    await page.waitForFunction(() => window.openWorkspaceCalls.includes('other'));
    await page.waitForFunction(() => window.workspaceSettingsRequests.includes('other'));
    await openSettings();
    await page.getByRole('tab', { name: 'Workspace' }).click();
    assert.equal(await page.getByRole('textbox', { name: 'Attachment folder' }).inputValue(), 'other-assets');
    await closeSettingsByButton();
    await page.locator('.workspace-picker > summary').click();
    await page.getByRole('button', { name: 'test', exact: true }).click();
    await page.waitForFunction(() => window.openWorkspaceCalls.includes('test'));
    await page.waitForFunction(() => window.workspaceSettingsRequests.includes('test'));
    await openSettings();
    await page.getByRole('tab', { name: 'Workspace' }).click();
    assert.equal(await page.getByRole('textbox', { name: 'Attachment folder' }).inputValue(), '.attachments');
    await closeSettingsByButton();

    // 2. Concurrent typing while saving .foo must not be cleared when .foo completes.
    await openSettings();
    await page.getByRole('tab', { name: 'Application' }).click();
    await page.evaluate(() => window.holdBlockedSave());
    await extInput.fill('.foo');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page.waitForFunction(() => window.blockedSaveCalls.length === 1);
    assert.deepEqual(await page.evaluate(() => window.blockedSaveCalls[0]), ['.exe', '.bat', '.foo']);
    await extInput.fill('.bar');
    await page.evaluate(() => window.releaseBlockedSave());
    await page.getByRole('listitem').filter({ hasText: '.foo' }).waitFor();
    assert.equal(await extInput.inputValue(), '.bar');

    // Submit .bar and verify normal clear when input did not change during save.
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page.getByRole('listitem').filter({ hasText: '.bar' }).waitFor();
    assert.equal(await extInput.inputValue(), '');
    assert.deepEqual(await page.evaluate(() => window.blockedSaveCalls[1]), ['.exe', '.bat', '.foo', '.bar']);

    // 3. Failed save must not add a stale chip and must preserve input.
    await page.evaluate(() => window.failNextBlockedSave());
    await extInput.fill('.bad');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: 'Could not save blocked extensions.' }).waitFor();
    assert.equal(await page.getByRole('listitem').filter({ hasText: '.bad' }).count(), 0);
    assert.equal(await extInput.inputValue(), '.bad');
    await closeSettingsByEscape();

    // 4. OutlinePanel preserves filter across hide/show, jumps to heading, and updates on tab switch.
    await page.locator('.workspace-picker > summary').click();
    await page.getByRole('button', { name: 'test', exact: true }).click();
    await page.getByRole('button', { name: 'note.md', exact: true }).waitFor();
    await page.getByRole('button', { name: 'note.md', exact: true }).click();
    await page.locator('.note-outline a').first().waitFor();
    assert.equal(await page.locator('.note-outline a').count(), 3);
    await page.getByRole('button', { name: 'Toggle heading filter' }).click();
    await page.getByLabel('Filter headings').fill('child');
    assert.equal(await page.locator('.note-outline a').count(), 2);
    await page.getByRole('button', { name: 'Toggle contents panel' }).click();
    assert.equal(await page.locator('.note-outline').count(), 0);
    await page.getByRole('button', { name: 'Toggle contents panel' }).click();
    await page.locator('.note-outline').waitFor();
    assert.equal(await page.getByLabel('Filter headings').inputValue(), 'child');
    assert.equal(await page.locator('.note-outline a').count(), 2);
    await page.getByLabel('Filter headings').fill('');
    await page.locator('.note-outline a', { hasText: 'Child' }).click();
    assert.equal(await page.locator('.note-panel:not(.inactive) .cm-content').evaluate((el) => el.contains(document.activeElement)), true);
    await page.getByRole('button', { name: 'other.md', exact: true }).click();
    await page.locator('.note-outline a', { hasText: 'Second' }).waitFor();
    // A paragraph followed by a single dash is a valid Setext heading; list items stay out of Contents.
    assert.deepEqual(await page.locator('.note-outline a').allInnerTexts(), ['Second', 'Paragraph']);

    // 5. Editor features: line numbers toggle, fold gutter, Ctrl+B shortcut, click-below focus, Read code highlighting + Copy.
    await page.getByRole('button', { name: 'note.md', exact: true }).click();
    await page.locator('.note-panel:not(.inactive) .cm-content').waitFor();
    assert.equal(await page.locator('.note-panel:not(.inactive) .cm-lineNumbers').count(), 0);
    assert.equal(await page.locator('.note-panel:not(.inactive) .cm-foldGutter').count(), 1);
    await page.locator('.view-menu > summary').click();
    await page.locator('.view-menu-content').getByRole('button', { name: 'Line numbers' }).click();
    assert.equal(await page.locator('.note-panel:not(.inactive) .cm-lineNumbers').count(), 1);
    // Click empty area in .note-scroll below editor text to focus editor at end.
    await page.locator('.note-panel:not(.inactive) .note-scroll').click({ position: { x: 20, y: 500 } });
    assert.equal(await page.locator('.note-panel:not(.inactive) .cm-content').evaluate((el) => el.contains(document.activeElement)), true);
    await page.keyboard.press('Enter');
    await page.keyboard.type('word');
    await page.keyboard.press('Shift+Home');
    await page.keyboard.press('Control+b');
    assert.ok((await page.locator('.note-panel:not(.inactive) .cm-content').innerText()).includes('**word**'));
    // Read mode highlights Python code block and copies code via Copy button.
    await page.getByRole('button', { name: 'Read', exact: true }).click();
    await page.locator('.read-code-block pre code .tok-string').waitFor();
    await page.locator('.read-code-copy').click();
    await page.locator('.read-code-copy.copied').waitFor();
    assert.equal(await page.evaluate(() => window.copiedText), "print('hi')");

    // 6. Typography font weight selector persists and updates CSS variable.
    await openSettings();
    await page.getByRole('tab', { name: 'Workspace' }).click();
    const attachmentFolderInput = page.getByRole('textbox', { name: 'Attachment folder' });
    assert.equal(await attachmentFolderInput.inputValue(), '.attachments');
    await attachmentFolderInput.fill('assets/images');
    await page.getByRole('button', { name: 'Save attachment folder' }).click();
    await page.waitForFunction(() => window.attachmentFolderCalls.length === 1);
    assert.deepEqual(await page.evaluate(() => window.attachmentFolderCalls[0]), {
      id: 'w', folder: 'assets/images', saved: 'assets/images',
    });
    await attachmentFolderInput.fill('../outside');
    await page.getByRole('button', { name: 'Save attachment folder' }).click();
    await page.getByText(/Choose a workspace-relative folder/).waitFor();
    assert.equal(await page.evaluate(() => window.attachmentFolderCalls.length), 1);
    assert.equal(await page.evaluate(() => window.attachmentFolders.test), 'assets/images');
    await page.getByRole('button', { name: 'Reset attachment folder' }).click();
    await page.waitForFunction(() => window.attachmentFolderCalls.length === 2);
    assert.deepEqual(await page.evaluate(() => window.attachmentFolderCalls[1]), {
      id: 'w', folder: null, saved: '.attachments',
    });
    assert.equal(await attachmentFolderInput.inputValue(), '.attachments');
    await page.locator('.setting-select > summary[aria-label="Reading font weight"]').click();
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.settings-modal').count(), 1);
    assert.equal(await page.locator('.settings-modal details.setting-select[open]').count(), 0);
    await page.locator('.setting-select > summary[aria-label="Reading font weight"]').click();
    await page.getByRole('button', { name: 'Medium', exact: true }).click();
    await page.waitForFunction(() => window.appearance.font_weights.body === 500);
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--font-weight-body').trim()), '500');
    assert.equal(await page.locator('.document-tabs-list [role="tab"]', { hasText: 'note.md' }).count(), 1);
    await closeSettingsByButton();
    await page.locator('.note-panel[data-note-path="note.md"]:not(.inactive)').waitFor();

    // 7. Markdown regressions: no Setext block swallowing, nested heading jumpToHeading, code language labels/highlighting.
    await page.getByRole('button', { name: 'regressions.md', exact: true }).click();
    await page.locator('.note-panel[data-note-path="regressions.md"]:not(.inactive) .cm-content').waitFor();
    assert.deepEqual(await page.locator('.note-outline a').allInnerTexts(), ['Title', 'Top title', 'Same', 'Same']);
    await page.locator('.note-outline a', { hasText: 'Top title' }).click();
    assert.equal((await page.locator('.note-panel[data-note-path="regressions.md"] .cm-activeLine').innerText()).trim(), 'Top title');
    await page.locator('.note-outline a', { hasText: 'Title' }).first().click();
    assert.equal((await page.locator('.note-panel[data-note-path="regressions.md"] .cm-activeLine').innerText()).trim(), 'Title');
    // Jump from Contents in Source mode should focus editor on the top-level "## Same" despite quoted/list "## Same".
    await page.getByRole('link', { name: 'Same', exact: true }).first().click();
    const activeLineText = await page.locator('.note-panel[data-note-path="regressions.md"] .cm-activeLine').innerText();
    assert.equal(activeLineText.trim(), '## Same');
    await page.getByRole('link', { name: 'Same', exact: true }).last().click();
    assert.equal((await page.locator('.note-panel[data-note-path="regressions.md"] .cm-activeLine').innerText()).trim(), 'Same');
    await page.locator('.note-panel[data-note-path="regressions.md"]').getByRole('button', { name: 'Read', exact: true }).click();
    const readPanel = page.locator('.note-panel[data-note-path="regressions.md"] .note-read');
    assert.equal(await readPanel.locator('hr').count(), 1);
    assert.equal(await readPanel.getByRole('heading', { name: 'Title', exact: true, level: 2 }).count(), 1);
    assert.equal(await readPanel.getByRole('heading', { name: 'Top title', exact: true, level: 1 }).count(), 1);
    assert.equal(await readPanel.getByRole('heading', { name: 'Same', exact: true, level: 2 }).last().getAttribute('id'), 'same-3');
    assert.equal(await readPanel.locator('ul li').first().innerText(), 'item');
    assert.deepEqual(
      await readPanel.locator('.read-code-lang').allTextContents(),
      ['c++', 'c#', 'f#', 'plaintext'],
    );
    // Wait for C++, C#, F# syntax highlighting and verify plaintext is NOT highlighted as LaTeX.
    await readPanel.locator('.read-code-block').nth(0).locator('pre code .tok-typeName, pre code .tok-keyword, pre code .tok-number').first().waitFor();
    await readPanel.locator('.read-code-block').nth(1).locator('pre code .tok-keyword, pre code .tok-number').first().waitFor();
    await readPanel.locator('.read-code-block').nth(2).locator('pre code .tok-keyword, pre code .tok-number').first().waitFor();
    await page.waitForTimeout(150);
    assert.equal(await readPanel.locator('.read-code-block').nth(3).locator('pre code span[class^="tok-"]').count(), 0);

    // 8. CRLF multiline shortcuts (Ctrl+B toggle and Ctrl+K link wrap) do not miscalculate offsets or throw.
    await page.getByRole('button', { name: 'crlf.md', exact: true }).click();
    const crlfEditor = page.locator('.note-panel[data-note-path="crlf.md"]:not(.inactive) .cm-content');
    await crlfEditor.waitFor();
    await crlfEditor.click();
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Control+b');
    assert.equal(await crlfEditor.innerText(), '**line1\nline2\nline3\nline4**');
    // Toggle bold back off while selection is preserved across all 4 CRLF lines.
    await page.keyboard.press('Control+b');
    assert.equal(await crlfEditor.innerText(), 'line1\nline2\nline3\nline4');
    // Wrap all 4 CRLF lines as a link and replace selected "url" by typing.
    await page.keyboard.press('Control+k');
    await page.keyboard.type('https://example.com');
    assert.equal(await crlfEditor.innerText(), '[line1\nline2\nline3\nline4](https://example.com)');

    // Marked and CodeMirror can parse Setext differently; navigation follows the rendered heading.
    await page.getByRole('button', { name: 'parser-edge.md', exact: true }).click();
    const edgePanel = page.locator('.note-panel[data-note-path="parser-edge.md"]');
    await edgePanel.locator('.cm-content').waitFor();
    await page.locator('.note-outline a', { hasText: 'Alpha' }).click();
    assert.equal((await edgePanel.locator('.cm-activeLine').innerText()).trim(), 'Alpha');
    await edgePanel.getByRole('button', { name: 'Read', exact: true }).click();
    await edgePanel.locator('.read-code-copy').click();
    assert.equal(await page.evaluate(() => window.copiedText), 'raw line one\nraw line two');

    // 9. Markdown styles and theme-scoped color overrides apply in both Live Preview and Read mode, switch by theme, and reset.
    await openSettings();
    await page.getByRole('tab', { name: 'Workspace' }).click();

    await page.locator('.setting-select > summary[aria-label="Heading font"]').click();
    await page.locator('.popup-menu[aria-label="Heading font"] button', { hasText: 'Georgia (Serif)' }).click();
    await page.locator('.setting-select > summary[aria-label="Heading weight"]').click();
    await page.locator('.popup-menu[aria-label="Heading weight"] button', { hasText: /^Bold$/ }).click();
    await page.getByLabel('Heading italic').check();
    await page.locator('.setting-select > summary[aria-label="Blockquote weight"]').click();
    await page.locator('.popup-menu[aria-label="Blockquote weight"] button', { hasText: /^Medium$/ }).click();
    await page.getByLabel('Blockquote italic').check();

    const setColorPicker = async (label, hex) => {
      const picker = page.getByLabel(label, { exact: true });
      await picker.evaluate((el, value) => {
        el.value = value;
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }, hex);
    };
    await setColorPicker('Heading 1 color', '#ff6633');
    await setColorPicker('Bold color', '#33aaff');
    await setColorPicker('Italic color', '#ee55aa');
    await setColorPicker('Inline code color', '#cc8800');
    await setColorPicker('Blockquote color', '#66cc99');
    await setColorPicker('Table grid color', '#887766');
    await page.getByLabel('Table striped rows').check();
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--md-table-border-color').trim()), '#887766');
    assert.notEqual(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--md-table-stripe-bg').trim()), 'transparent');
    // Escape closes Settings modal even while a disclosure section is expanded.
    await closeSettingsByEscape();

    // Open styled.md and move cursor to Tail line so Live Preview renders idle nodes.
    await page.getByRole('button', { name: 'styled.md', exact: true }).click();
    const styledPanel = page.locator('.note-panel[data-note-path="styled.md"]');
    await styledPanel.locator('.note-content.live-preview .cm-content').waitFor();
    await styledPanel.locator('.cm-content').click();
    await page.keyboard.press('Control+End');
    await page.waitForTimeout(150);

    const liveStyles = await styledPanel.evaluate((panel) => {
      const h1 = panel.querySelector('.cm-lp-h1');
      const strong = panel.querySelector('.cm-lp-strong');
      const em = panel.querySelector('.cm-lp-em');
      const code = panel.querySelector('.cm-lp-inline-code');
      const quote = panel.querySelector('.cm-lp-blockquote');
      return {
        h1Color: getComputedStyle(h1).color,
        h1Font: getComputedStyle(h1).fontFamily,
        h1Weight: getComputedStyle(h1).fontWeight,
        h1Style: getComputedStyle(h1).fontStyle,
        boldColor: getComputedStyle(strong).color,
        italicColor: getComputedStyle(em).color,
        codeColor: getComputedStyle(code).color,
        quoteColor: getComputedStyle(quote).color,
        quoteWeight: getComputedStyle(quote).fontWeight,
        quoteStyle: getComputedStyle(quote).fontStyle,
      };
    });
    assert.equal(liveStyles.h1Color, 'rgb(255, 102, 51)');
    assert.ok(liveStyles.h1Font.includes('Georgia'), `Expected Georgia heading font, got: ${liveStyles.h1Font}`);
    assert.equal(liveStyles.h1Weight, '700');
    assert.equal(liveStyles.h1Style, 'italic');
    assert.equal(liveStyles.boldColor, 'rgb(51, 170, 255)');
    assert.equal(liveStyles.italicColor, 'rgb(238, 85, 170)');
    assert.equal(liveStyles.codeColor, 'rgb(204, 136, 0)');
    assert.equal(liveStyles.quoteColor, 'rgb(102, 204, 153)');
    assert.equal(liveStyles.quoteWeight, '500');
    assert.equal(liveStyles.quoteStyle, 'italic');

    // Switch to Read mode and verify identical --md-* styling.
    await styledPanel.getByRole('button', { name: 'Read', exact: true }).click();
    await styledPanel.locator('.note-read h1').waitFor();
    const readStyles = await styledPanel.evaluate((panel) => {
      const h1 = panel.querySelector('.note-read h1');
      const strong = panel.querySelector('.note-read strong');
      const em = panel.querySelector('.note-read em');
      const code = panel.querySelector('.note-read code');
      const quote = panel.querySelector('.note-read blockquote');
      return {
        h1Color: getComputedStyle(h1).color,
        h1Font: getComputedStyle(h1).fontFamily,
        h1Weight: getComputedStyle(h1).fontWeight,
        h1Style: getComputedStyle(h1).fontStyle,
        boldColor: getComputedStyle(strong).color,
        italicColor: getComputedStyle(em).color,
        codeColor: getComputedStyle(code).color,
        quoteColor: getComputedStyle(quote).color,
        quoteWeight: getComputedStyle(quote).fontWeight,
        quoteStyle: getComputedStyle(quote).fontStyle,
      };
    });
    assert.deepEqual(readStyles, liveStyles);

    // Switch theme to Warm Paper: warm-charcoal color overrides disappear, formatting persists.
    await openSettings();
    await page.locator('.setting-select > summary[aria-label="Theme"]').click();
    await page.getByRole('button', { name: 'Warm Paper', exact: true }).click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'warm-paper');
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--md-h1-color').trim()), '');
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--md-heading-style').trim()), 'italic');

    // Set a Warm Paper override, switch back to Warm Charcoal, verify Warm Charcoal override is intact.
    await setColorPicker('Heading 1 color', '#1122aa');
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--md-h1-color').trim()), '#1122aa');
    await page.locator('.setting-select > summary[aria-label="Theme"]').click();
    await page.getByRole('button', { name: 'Warm Charcoal', exact: true }).click();
    await page.waitForFunction(() => document.documentElement.dataset.theme === 'warm-charcoal');
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--md-h1-color').trim()), '#ff6633');

    // Reset Heading 1 color and heading formatting; verify fallback to defaults.
    await page.getByRole('button', { name: 'Reset Heading 1 color', exact: true }).click();
    await page.getByRole('button', { name: 'Reset heading styles', exact: true }).click();
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--md-h1-color').trim()), '');
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--md-heading-style').trim()), 'normal');
    assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--md-heading-font').trim()), '');

    const modePicker = page.locator('summary[aria-label="Default Markdown note mode"]');
    assert.equal((await modePicker.innerText()).trim(), 'Live');
    for (const mode of ['Source', 'Read', 'Live']) {
      await modePicker.click();
      await page.locator('.settings-modal').getByRole('button', { name: mode, exact: true }).click();
      await modePicker.getByText(mode, { exact: true }).waitFor();
      assert.equal(await page.locator('.document-tabs-list [role="tab"]', { hasText: 'styled.md' }).count(), 1);
      await closeSettingsByButton();
      await page.getByRole('button', { name: 'Close styled.md', exact: true }).click();
      await styledPanel.waitFor({ state: 'detached' });
      await page.getByRole('button', { name: 'styled.md', exact: true }).click();
      const activeMode = styledPanel.getByRole('button', { name: mode, exact: true, pressed: true });
      await activeMode.waitFor();
      await openSettings();
    }

    const scopePicker = page.locator('summary[aria-label="Markdown link update scope"]');
    assert.equal((await scopePicker.innerText()).trim(), 'Skip hidden notes');
    await scopePicker.click();
    await page.locator('.settings-modal').getByRole('button', { name: 'Include hidden notes', exact: true }).click();
    await scopePicker.getByText('Include hidden notes', { exact: true }).waitFor();
    assert.deepEqual(await page.evaluate(() => window.linkUpdateScopeCalls), ['include_hidden']);

    const autoLinkToggle = page.getByRole('checkbox', { name: 'Automatic Markdown link updates' });
    assert.equal(await autoLinkToggle.isChecked(), true);
    await autoLinkToggle.click();
    await page.waitForFunction(() => window.linkUpdateCalls.length === 1);
    assert.deepEqual(await page.evaluate(() => window.linkUpdateCalls), [false]);
    assert.equal(await scopePicker.getAttribute('aria-disabled'), 'true');
    await autoLinkToggle.click();
    await page.waitForFunction(() => window.linkUpdateCalls.length === 2);
    assert.deepEqual(await page.evaluate(() => window.linkUpdateCalls), [false, true]);
    assert.equal(await scopePicker.getAttribute('aria-disabled'), 'false');

    // Search prefixes: Application Settings UI, validation, atomic swap, shortcut integration, reset.
    await page.locator('.settings-scope-tab', { hasText: 'Application' }).click();
    const prefixGroup = page.locator('[data-settings-group="search-prefixes"]');
    await prefixGroup.waitFor();
    const commandPrefixInput = prefixGroup.getByRole('textbox', { name: 'Commands prefix' });
    const contentPrefixInput = prefixGroup.getByRole('textbox', { name: 'Content prefix' });
    const savePrefixesBtn = prefixGroup.getByRole('button', { name: 'Save prefixes', exact: true });
    const resetAllPrefixesBtn = prefixGroup.getByRole('button', { name: 'Reset all prefixes', exact: true });
    assert.equal(await commandPrefixInput.inputValue(), '>');
    assert.equal(await contentPrefixInput.inputValue(), '?');
    assert.equal(await savePrefixesBtn.isDisabled(), true);

    // Reject alphanumeric, space, backslash, and duplicate characters.
    for (const badChar of ['a', ' ', '\\', '>']) {
      await contentPrefixInput.fill(badChar);
      await prefixGroup.locator('[role="alert"]').waitFor();
      assert.equal(await savePrefixesBtn.isDisabled(), true);
    }

    // Valid override: change Content prefix to '!' and save.
    await contentPrefixInput.fill('!');
    assert.equal(await savePrefixesBtn.isDisabled(), false);
    await savePrefixesBtn.click();
    await page.waitForFunction(() => window.palettePrefixSaveCalls.length === 1);
    assert.deepEqual(await page.evaluate(() => window.palettePrefixSaveCalls[0]), { content: '!' });
    await prefixGroup.getByText('Search prefixes saved.').waitFor();

    await closeSettingsByEscape();

    // Ctrl+Shift+F and Ctrl+Shift+H should open with '!', '?' should fall back to file mode.
    await page.keyboard.press('Control+Shift+f');
    const cmdInput = page.locator('.cmd-search-input');
    await cmdInput.waitFor();
    assert.equal(await cmdInput.inputValue(), '!');
    await page.keyboard.press('Escape');

    await page.keyboard.press('Control+Shift+h');
    await cmdInput.waitFor();
    assert.equal(await cmdInput.inputValue(), '!');
    await page.getByRole('textbox', { name: 'Replace with' }).waitFor();
    await page.keyboard.press('Escape');

    await page.keyboard.press('Control+p');
    await cmdInput.fill('?note');
    assert.equal(await page.locator('.cmd-mode-label').textContent(), 'Files');
    await cmdInput.fill('\\!note');
    assert.equal(await page.locator('.cmd-mode-label').textContent(), 'Files (literal)');
    await page.keyboard.press('Escape');

    // Failed save keeps last working prefix.
    await openSettings();
    await page.locator('.settings-scope-tab', { hasText: 'Application' }).click();
    await page.evaluate(() => window.failNextPrefixSave());
    await contentPrefixInput.fill('~');
    await savePrefixesBtn.click();
    await page.waitForFunction(() => window.palettePrefixSaveCalls.length === 2);
    await prefixGroup.getByText('Backend prefix save failed').waitFor();
    await closeSettingsByEscape();
    await page.keyboard.press('Control+Shift+f');
    assert.equal(await cmdInput.inputValue(), '!');
    await page.keyboard.press('Escape');

    // Atomic swap: Command '?' and Content '>' in one save.
    await openSettings();
    await page.locator('.settings-scope-tab', { hasText: 'Application' }).click();
    await commandPrefixInput.fill('?');
    await contentPrefixInput.fill('>');
    assert.equal(await savePrefixesBtn.isDisabled(), false);
    await savePrefixesBtn.click();
    await page.waitForFunction(() => window.palettePrefixSaveCalls.length === 3);
    assert.deepEqual(await page.evaluate(() => window.palettePrefixSaveCalls[2]), { command: '?', content: '>' });

    // Single-row reset puts draft back to default, Reset all prefixes saves {}.
    await prefixGroup.getByRole('button', { name: 'Reset Commands prefix', exact: true }).click();
    assert.equal(await commandPrefixInput.inputValue(), '>');
    await resetAllPrefixesBtn.click();
    await page.waitForFunction(() => window.palettePrefixSaveCalls.length === 4);
    assert.deepEqual(await page.evaluate(() => window.palettePrefixSaveCalls[3]), {});
    assert.equal(await commandPrefixInput.inputValue(), '>');
    assert.equal(await contentPrefixInput.inputValue(), '?');

    // Tab size setting (default 4, change to 2) + nested list indent guide check
    const tabSizeGroup = page.getByRole('group', { name: 'Tab size' });
    await tabSizeGroup.waitFor();
    assert.equal((await tabSizeGroup.locator('span').innerText()).trim(), '4');
    await closeSettingsByEscape();

    // Default Tab inserts 4 spaces in editor
    const editorPanel = page.locator('.note-panel[data-note-path="styled.md"]');
    await editorPanel.locator('.cm-line', { hasText: 'Tail line' }).click();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    await page.keyboard.type('four');
    await page.waitForTimeout(80);
    assert.ok((await editorPanel.locator('.cm-line', { hasText: 'four' }).textContent()).startsWith('    four'));

    await page.keyboard.insertText('\n\n- parent\n\t- [ ] child\n\t\t- [x] done\n- sibling\n\n1. parent\n    1. inner\n        1. nested\n\nAfter lists');
    const checkGuides = async (size) => {
      const rows = editorPanel.locator('.cm-list-guide');
      await rows.first().waitFor();
      const data = await rows.evaluateAll(lines => lines.map(line => {
        const guide = getComputedStyle(line, '::before');
        return {
          width: line.querySelector('.cm-list-indent').getBoundingClientRect().width,
          offsets: guide.backgroundPositionX.split(',').map(parseFloat).sort((a, b) => a - b),
          height: parseFloat(guide.height),
          rowHeight: line.getBoundingClientRect().height,
        };
      }));
      assert.equal(data.length, 4);
      const column = data[2].width / 4;
      for (const [i, row] of data.entries()) {
        const step = i < 2 ? size : 4;
        assert.ok(Math.abs(row.width - (1 + i % 2) * step * column) < 1);
        assert.equal(row.offsets.length, 1 + i % 2);
        if (i % 2) assert.ok(Math.abs(row.offsets[1] - row.offsets[0] - step * column) < 1);
        assert.ok(Math.abs(row.height - row.rowHeight) < 1);
      }
      return data.map(row => row.width);
    };
    const liveWidths = await checkGuides(4);
    // The cursor uses CodeMirror's border-left stroke consistently across tabs, task markers and text.
    await editorPanel.locator('.cm-line', { hasText: 'child' }).click();
    const caretMetrics = [];
    for (const key of ['Home', 'Home', 'ArrowRight', 'End']) {
      await page.keyboard.press(key);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      caretMetrics.push(await editorPanel.locator('.cm-cursor-primary').evaluate(cursor => ({
        borderLeftWidth: getComputedStyle(cursor).borderLeftWidth,
        height: cursor.getBoundingClientRect().height,
        afterContent: getComputedStyle(cursor, '::after').content,
      })));
    }
    assert.ok(caretMetrics.every(m => m.height > 0 && m.borderLeftWidth === caretMetrics[0].borderLeftWidth && m.afterContent === 'none'));
    await editorPanel.locator('.cm-line', { hasText: 'After lists' }).click();
    await editorPanel.locator('.cm-lp-checkbox').first().click();
    assert.deepEqual(await checkGuides(4), liveWidths);
    const completed = editorPanel.locator('.cm-line', { hasText: 'child' });
    await completed.click();
    await page.keyboard.press('End');
    assert.equal(await completed.locator('.cm-lp-task-done').textContent(), 'child');
    assert.equal(await completed.evaluate(line => getComputedStyle(line).textDecorationLine), 'none');
    assert.equal(await completed.locator('.cm-lp-checkbox').count(), 1);
    await editorPanel.locator('.cm-line', { hasText: 'After lists' }).click();
    await editorPanel.getByRole('button', { name: 'Source', exact: true }).click();
    const sourceWidths = await checkGuides(4);
    assert.ok(sourceWidths.every((w, i) => w > 0 && w <= liveWidths[i]));
    await editorPanel.getByRole('button', { name: 'Live', exact: true }).click();
    assert.deepEqual(await checkGuides(4), liveWidths);

    // Change Tab size to 2 via stepper and verify Tab inserts 2 spaces
    await openSettings();
    await page.locator('.settings-scope-tab', { hasText: 'Application' }).click();
    await tabSizeGroup.getByRole('button', { name: 'Decrease tab size', exact: true }).click();
    await tabSizeGroup.getByRole('button', { name: 'Decrease tab size', exact: true }).click();
    await page.waitForFunction(() => window.tabSizeSaveCalls.length === 2);
    assert.deepEqual(await page.evaluate(() => window.tabSizeSaveCalls), [3, 2]);
    assert.equal((await tabSizeGroup.locator('span').innerText()).trim(), '2');
    await closeSettingsByEscape();
    await checkGuides(2);

    await editorPanel.locator('.cm-line', { hasText: 'Tail line' }).click();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    await page.keyboard.type('two');
    await page.waitForTimeout(80);
    const twoLine = await editorPanel.locator('.cm-line', { hasText: 'two' }).textContent();
    assert.equal(twoLine, '  two', `Expected 2-space indent, got ${JSON.stringify(twoLine)}`);

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.map((e) => e.message).join('; ')}`);

    console.log('headless settings and outline checks passed');
  } finally {
    if (browser) await browser.close();
    vite.kill();
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
