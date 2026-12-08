import assert from 'node:assert/strict'
import { undoDepth } from '@codemirror/commands'
import { EditorSelection, EditorState } from '@codemirror/state'
import { createServer } from 'vite'

const server = await createServer({ server: { middlewareMode: true }, appType: 'custom' })
try {
  const { FileSession } = await server.ssrLoadModule('/src/fileSession.svelte.ts')
  const { createBaseEditorExtensions, replaceEditorDocument, resolveLanguageByFilename } = await server.ssrLoadModule('/src/editorCore.ts')

  // 1. resolveLanguageByFilename handles uppercase extensions, CMakeLists.txt, and plain text.
  assert.equal(resolveLanguageByFilename('SCRIPT.PY')?.name, 'Python')
  assert.equal(resolveLanguageByFilename('CONFIG.JSON')?.name, 'JSON')
  assert.equal(resolveLanguageByFilename('CMakeLists.txt')?.name, 'CMake')
  assert.equal(resolveLanguageByFilename('notes.txt'), null)
  assert.equal(resolveLanguageByFilename('NOTES.TXT'), null)

  // 2. FileSession emits explicit 'initial' vs 'reload' reasons and dispose() settles prepareClose().
  let disk = { path: 'demo.txt', content: 'original', version: '1', has_bom: false }
  const loadReasons = []
  const session = new FileSession({
    entityLabel: 'file',
    initialPath: 'demo.txt',
    initialSnapshot: { ...disk },
    read: async () => ({ ok: true, file: { ...disk } }),
    save: async (path, content, _expected, hasBom) => ({ path, content, version: '2', has_bom: hasBom }),
    getPreferences: () => ({ autosave: false, auto_reload: true, reload_notice: true }),
    getFreezeEditors: () => false,
    onDocumentLoaded: (_content, reason) => { loadReasons.push(reason) },
  })
  session.start()
  assert.deepEqual(loadReasons, ['initial'])

  disk = { path: 'demo.txt', content: 'external', version: '2', has_bom: false }
  await session.checkExternalNow()
  assert.deepEqual(loadReasons, ['initial', 'reload'])

  session.onEditorTextChange('edited')
  const pendingClose = session.prepareClose()
  assert.equal(session.prompt, true)
  session.dispose()
  assert.equal(await pendingClose, false)
  assert.equal(session.prompt, false)

  // 3. FileSession persists debounced drafts and restores matching versions as unsaved text.
  const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds))
  const persistedDrafts = []
  const removedDrafts = []
  let currentDisk = { path: 'draft.txt', content: 'seed', version: '1', has_bom: false }
  let releaseSave
  const saveGate = new Promise((resolve) => { releaseSave = resolve })
  const draftSession = new FileSession({
    initialPath: currentDisk.path,
    initialSnapshot: { ...currentDisk },
    draftId: 'workspace-id',
    getDraft: async () => null,
    saveDraft: async (...args) => { persistedDrafts.push(args) },
    discardDraft: async (_id, path) => { removedDrafts.push(path) },
    read: async () => ({ ok: true, file: { ...currentDisk } }),
    save: async (path, content, expectedVersion, hasBom) => {
      await saveGate
      currentDisk = { path, content, version: expectedVersion === '1' ? '2' : '3', has_bom: hasBom }
      return { ...currentDisk }
    },
    getPreferences: () => ({ autosave: false, auto_reload: true, reload_notice: true }),
    getFreezeEditors: () => false,
    onDocumentLoaded: () => {},
  })
  draftSession.start()
  await draftSession.waitForLoad()
  draftSession.onEditorTextChange('first draft')
  await delay(650)
  assert.deepEqual(persistedDrafts, [['workspace-id', 'draft.txt', 'first draft', '1']])

  const inFlightSave = draftSession.save()
  draftSession.onEditorTextChange('newer draft')
  releaseSave()
  assert.equal(await inFlightSave, true)
  await delay(20)
  assert.deepEqual(persistedDrafts.at(-1), ['workspace-id', 'draft.txt', 'newer draft', '2'])
  assert.equal(await draftSession.save(), true)
  assert.deepEqual(removedDrafts, ['draft.txt'])
  draftSession.dispose()

  let autosaveCalls = 0
  const restoredSession = new FileSession({
    initialPath: 'restored.txt',
    initialSnapshot: { path: 'restored.txt', content: 'on disk', version: 'same', has_bom: false },
    draftId: 'workspace-id',
    getDraft: async () => ({ path: 'restored.txt', text: 'recovered text', version: 'same' }),
    saveDraft: async () => {},
    discardDraft: async () => {},
    read: async () => ({ ok: true, file: { path: 'restored.txt', content: 'on disk', version: 'same', has_bom: false } }),
    save: async (path, content, _expectedVersion, hasBom) => {
      autosaveCalls += 1
      return { path, content, version: 'saved', has_bom: hasBom }
    },
    getPreferences: () => ({ autosave: true, auto_reload: true, reload_notice: true }),
    getFreezeEditors: () => false,
    onDocumentLoaded: () => {},
  })
  restoredSession.start()
  await restoredSession.waitForLoad()
  assert.equal(restoredSession.text, 'recovered text')
  assert.equal(restoredSession.dirty, true)
  assert.equal(restoredSession.draftRecovery.status, 'restored')
  restoredSession.syncAutosave()
  await delay(1050)
  assert.equal(autosaveCalls, 0)
  restoredSession.dispose()

  // 4. Version-mismatched drafts stay untouched until explicitly opened or discarded.
  let mismatchSaveExpected
  let failDraftClear = true
  const mismatchSession = new FileSession({
    initialPath: 'changed.txt',
    initialSnapshot: { path: 'changed.txt', content: 'current disk', version: 'current', has_bom: false },
    draftId: 'workspace-id',
    getDraft: async () => ({ path: 'changed.txt', text: 'older draft', version: 'older' }),
    saveDraft: async () => {},
    discardDraft: async (_id, path) => {
      if (failDraftClear) {
        failDraftClear = false
        throw new Error('temporary draft store failure')
      }
      removedDrafts.push(path)
    },
    read: async () => ({ ok: true, file: { path: 'changed.txt', content: 'current disk', version: 'current', has_bom: false } }),
    save: async (path, content, expectedVersion, hasBom) => {
      mismatchSaveExpected = expectedVersion
      return { path, content, version: 'new', has_bom: hasBom }
    },
    getPreferences: () => ({ autosave: false, auto_reload: true, reload_notice: true }),
    getFreezeEditors: () => false,
    onDocumentLoaded: () => {},
  })
  mismatchSession.start()
  await mismatchSession.waitForLoad()
  assert.equal(mismatchSession.draftRecovery.status, 'available')
  assert.equal(mismatchSession.text, 'current disk')
  assert.equal(await mismatchSession.save(), false)
  const originalConsoleError = console.error
  console.error = () => {}
  try {
    await mismatchSession.discardRecoveryDraft()
  } finally {
    console.error = originalConsoleError
  }
  assert.equal(mismatchSession.draftRecovery.status, 'available')
  assert.notEqual(mismatchSession.draftError, '')
  assert.equal(await mismatchSession.restoreDraft(), true)
  assert.equal(mismatchSession.text, 'older draft')
  assert.equal(mismatchSession.conflict, true)
  assert.equal(await mismatchSession.save('current'), true)
  assert.equal(mismatchSaveExpected, 'current')
  assert.deepEqual(removedDrafts, ['draft.txt', 'changed.txt'])
  mismatchSession.dispose()

  // 5. replaceEditorDocument('reload') clears undo history while preserving clamped line/column selection and scroll.
  const baseExt = () => createBaseEditorExtensions([])
  const scrollDOM = { scrollTop: 320, scrollLeft: 48 }
  const outerScroll = { scrollTop: 510, scrollLeft: 12 }
  const fakeView = {
    state: EditorState.create({ doc: 'alpha\nbeta gamma\ndelta', extensions: baseExt() }),
    scrollDOM,
    dom: { isConnected: true },
    setState(next) { this.state = next },
  }
  // Create a local edit so undoDepth > 0 and move selection to line 2, col 5..10 ("gamma").
  fakeView.state = fakeView.state.update({
    changes: { from: 0, to: 5, insert: 'ALPHA' },
    selection: EditorSelection.single(11, 16),
  }).state
  assert.ok(undoDepth(fakeView.state) > 0)

  // Reload with a shorter line 2: undo history must reset to 0, selection clamps cleanly, scroll is restored.
  replaceEditorDocument(fakeView, 'one\ntwo\nthree', baseExt(), 'reload', outerScroll)
  assert.equal(undoDepth(fakeView.state), 0)
  const main = fakeView.state.selection.main
  const line2 = fakeView.state.doc.line(2)
  assert.equal(main.anchor, line2.to)
  assert.equal(main.head, line2.to)
  assert.equal(scrollDOM.scrollTop, 320)
  assert.equal(scrollDOM.scrollLeft, 48)
  assert.equal(outerScroll.scrollTop, 510)
  assert.equal(outerScroll.scrollLeft, 12)
} finally {
  await server.close()
}

console.log('FileSession and editorCore checks passed')
