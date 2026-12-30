const { withVitePage } = require('./playwrightHarness.cjs');

async function withNoteCheckPage(fn, options = {}) {
  return withVitePage(async ({ page, baseUrl }) => {
    const mediaRequests = [];
    await page.route('http://127.0.0.1:12345/image**', (route) => {
      mediaRequests.push(route.request().url());
      return route.fulfill({
        status: 200,
        contentType: 'image/png',
        body: Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000b49444154789c636000020000050001a5f645400000000049454e44ae426082', 'hex'),
      });
    });
    if (options.customThemes) {
      await page.addInitScript(themes => { window.testThemes = themes }, options.customThemes)
    }
    if (options.selectionToolbar) {
      await page.addInitScript(() => { window.testSelectionToolbar = true; });
    }
    await page.addInitScript(({ includeTextFile, autosave }) => {
      let rev = 0, hold = false, release;
      const notes = new Map([
        ['note.md', { content: '# Initial', version: '1' }],
        ['other.md', { content: '# Other', version: '1' }],
      ]);
      window.disk = (notePath = 'note.md') => notes.get(notePath)?.content ?? null;
      window.savedNotes = [];
      const templates = new Map([
        ['templates/daily.md', '\n\n## Template for {{title}}\nDate: {{date}}\nTime: {{time}}\nExact: {{date:YYYYMMDDHHmmss}}'],
        ['templates/empty.md', ''],
        ['templates/yaml-value.md', '{{date}}'],
        ['templates/unsupported-format.md', '\n\nDate: {{date:Do MMM}}'],
        ['note.md', '# Current note'],
      ]);
      window.templateSettings = { folder: '.', dateFormat: 'YYYY-MM-DD', timeFormat: 'HH:mm' };
      const state = new EventTarget();
      const signal = () => state.dispatchEvent(new CustomEvent('change', { detail: { key: 'note_revision' } }));
      const items = [{ name: 'note.md', is_directory: false, modified_time: null }, { name: 'other.md', is_directory: false, modified_time: null }, { name: 'run.exe', is_directory: false, modified_time: null }, ...(includeTextFile ? [{ name: 'sample.txt', is_directory: false, modified_time: null }] : [])];
      const originalItems = items.slice();
      window.setLargeTree = () => items.splice(0, items.length, ...Array.from({ length: 11000 }, (_, index) => ({ name: `note-${String(index).padStart(5, '0')}.md`, is_directory: false, modified_time: null })));
      window.restoreSmallTree = () => items.splice(0, items.length, ...originalItems);
      const nested = [];
      const snap = () => ({ workspace_id: 'w', revision: ++rev, watcher_error: null, directories: [{ workspace_id: 'w', path: '', items, loading: false, stale: false, error: null }, { workspace_id: 'w', path: 'Created', items: nested, loading: false, stale: false, error: null }] });
      const create = (directory, name, isDirectory) => { const list = directory ? nested : items; if (list.some((item) => item.name === name)) throw Error('already exists'); list.push({ name, is_directory: isDirectory, modified_time: null }); };
      window.external = (text, notify = true, notePath = 'note.md') => {
        const current = notes.get(notePath);
        if (!current) throw Error(`Unknown note: ${notePath}`);
        notes.set(notePath, { content: text, version: String(Number(current.version) + 1) });
        if (notify) signal();
      };
      window.restore = () => { notes.set('note.md', { content: '# Initial', version: '1' }); signal(); };
      window.disk = (notePath = 'note.md') => notes.get(notePath)?.content ?? null;
      window.holdSave = () => { hold = true; };
      window.releaseSave = () => { hold = false; release(); };
      window.requestClose = () => state.dispatchEvent(new CustomEvent('change', { detail: { key: 'close_request' } }));
      window.didClose = false;
      window.openNoteRegistrations = [];
      window.appearance = { theme: 'warm-charcoal', surface_mode: 'framed', page_width: '74ch', fonts: { ui: ['system-ui'], body: ['serif'], monospace: ['monospace'] }, font_sizes: { ui: 14, body: 16, monospace: 14 }, theme_overrides: {}, custom_themes: window.testThemes ?? {}, file_icons: { set: 'minimal', extensions: { '.exe': 'code' } } };
      let holdAppearance = false; let releaseAppearance; let failNextAppearance = false;
      window.holdAppearanceSave = () => { holdAppearance = true; };
      window.releaseAppearanceSave = () => { holdAppearance = false; releaseAppearance?.(); releaseAppearance = undefined; };
      window.failNextAppearanceSave = () => { failNextAppearance = true; };
      window.pywebview = {
        state,
        api: {
          create_note: async (id, dir, name) => { const file = name.endsWith('.md') ? name : `${name}.md`; create(dir, file, false); return file; },
          create_directory: async (id, dir, name) => { create(dir, name, true); return name; },
          set_directory_visible: async () => snap(),
          media_url: async () => 'http://127.0.0.1:12345/image',
          resolve_note_link: async (id, note, href) => { const [p, fragment = ''] = href.split('#'); return { path: p, fragment }; },
          read_text_file: async (id, p) => ({ ok: true, path: p, content: 'print("attached preview")', version: '1', has_bom: false, size_bytes: 24 }),
          open_workspace_file: async (id, p) => { window.openedFile = { id, path: p }; return true; },
          open_external_link: async () => {},
          finish_close: async () => { window.didClose = true; },
          get_settings: async () => ({ workspaces: ['test'], blocked_extensions: [], editor: { autosave: Boolean(autosave), auto_reload: true, reload_notice: true } }),
          set_editor_preference: async () => {},
          set_new_items_folder: async () => {},
          set_template_settings: async (id, folder, dateFormat, timeFormat) => { window.templateSettings = { folder, dateFormat, timeFormat }; return { templates_folder: folder, template_date_format: dateFormat, template_time_format: timeFormat }; },
          list_templates: async () => [...templates.keys()],
          read_template: async (id, p) => { const content = templates.get(p); if (content === undefined) throw Error('missing'); return { path: p, content, version: 'template-v1' }; },
          search_workspace: async () => ({ items: [{ path: 'Created/Draft.md', is_directory: false }], truncated: false, error: null }),
          set_open_notes: async (id, paths) => { window.openNoteRegistrations.push([...paths]); },
          get_workspace_settings: async () => ({ automatic_link_update: true, new_notes_folder: '.', templates_folder: window.templateSettings.folder, template_date_format: window.templateSettings.dateFormat, template_time_format: window.templateSettings.timeFormat, appearance: window.appearance }),
          set_workspace_appearance: async (id, patch) => { if (holdAppearance) { holdAppearance = false; await new Promise((r) => { releaseAppearance = r; }); } if (failNextAppearance) { failNextAppearance = false; throw Error('disk error'); } Object.assign(window.appearance, patch); },
          open_workspace: async () => snap(),
          get_tree: async () => snap(),
          refresh_tree: async () => snap(),
          read_note: async (id, p) => { const note = notes.get(p); if (!note || note.content === null) throw Error('missing'); return { path: p, content: note.content, version: note.version }; },
          save_note: async (id, p, text, expected) => { if (hold) await new Promise((r) => { release = r; }); const note = notes.get(p); if (!note || note.content === null || expected !== note.version) throw Error('conflict'); note.content = text; note.version = String(Number(note.version) + 1); window.savedNotes.push({ path: p, content: text, version: note.version }); return { path: p, content: text, version: note.version }; },
        },
      };
      const drafts = new Map(); let draftRevision = 0;
      window.pywebview.api.get_drafts = async (id, p) => [...drafts.values()].filter((draft) => draft.id === id && draft.path === p);
      window.pywebview.api.save_draft = async (id, p, text, version) => {
        const revision = String(++draftRevision);
        drafts.set(revision, { id, path: p, text, version, revision, savedAt: Date.now() });
        return revision;
      };
      window.pywebview.api.discard_draft = async (_id, _path, revision) => { drafts.delete(revision); };
      if (window.testSelectionToolbar) {
        const getSettings = window.pywebview.api.get_settings;
        window.selectionToolbarState = { mode: 'auto', delay: 500 };
        window.pywebview.api.get_settings = async () => ({ ...await getSettings(), selection_toolbar: { ...window.selectionToolbarState } });
        window.pywebview.api.set_selection_toolbar = async (mode, delay) => {
          window.selectionToolbarState = { mode, delay };
          return { ...window.selectionToolbarState };
        };
      }
      let holdAttachmentSave = false; let releaseAttachmentSave; let failNextAttachment = false;
      window.attachmentCalls = [];
      window.holdAttachmentSave = () => { holdAttachmentSave = true; };
      window.releaseAttachmentSave = () => { holdAttachmentSave = false; releaseAttachmentSave?.(); releaseAttachmentSave = undefined; };
      window.failNextAttachmentSave = () => { failNextAttachment = true; };
      window.pywebview.api.save_attachment = async (id, note, filename, mimeType, encodedData) => {
        window.attachmentCalls.push({ id, note, filename, mimeType, encodedData });
        if (holdAttachmentSave) await new Promise((resolve) => { releaseAttachmentSave = resolve; });
        if (failNextAttachment) { failNextAttachment = false; throw Error('write failed'); }
        return { path: `assets/${filename}`, relative_href: `../assets/${filename}`, name: filename };
      };
    }, { includeTextFile: options.textFile ?? false, autosave: options.autosave ?? false });

    await page.goto(baseUrl);
    const notePanel = (notePath) => page.locator(`.note-panel[data-note-path="${notePath}"]`);
    const editorFor = (notePath) => notePanel(notePath).locator('.cm-content');
    const runPaletteCommand = async (label) => {
      const input = page.locator('.cmd-search-input');
      await input.fill(`>${label}`);
      await page.getByRole('option', { name: new RegExp(label, 'i') }).click();
    };
    await page.locator('.workspace-picker > summary').click();
    await page.getByRole('button', { name: 'test', exact: true }).click();
    await page.getByRole('button', { name: 'note.md', exact: true }).waitFor();
    await page.getByRole('button', { name: 'note.md', exact: true }).click();
    await notePanel('note.md').waitFor();

    return await fn({ page, baseUrl, mediaRequests, notePanel, editorFor, runPaletteCommand });
  }, { viewport: null });
}

module.exports = {
  withNoteCheckPage,
};
