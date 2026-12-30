import assert from 'node:assert/strict'
import { undoDepth } from '@codemirror/commands'
import { EditorSelection, EditorState } from '@codemirror/state'
import { createServer } from 'vite'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const server = await createServer({ server: { middlewareMode: true }, appType: 'custom' })
try {
  const { FileSession } = await server.ssrLoadModule('/src/app/fileSession.svelte.ts')
  const { layoutFromSession } = await server.ssrLoadModule('/src/app/sessionLayout.ts')
  const { createBaseEditorExtensions, replaceEditorDocument, resolveLanguageByFilename } = await server.ssrLoadModule('/src/editor/editorCore.ts')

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

  // 3. The first edit is persisted immediately, with both trailing and periodic updates.
  const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds))

  // Inspect a disk-backed draft after the failed save and before retry.
  for (const conflict of [false, true]) {
    const dir = await mkdtemp(join(tmpdir(), 'pynepad-failed-save-'))
    const draftPath = join(dir, 'draft.json')
    let disk = { path: 'failed.md', content: 'original', version: '1', has_bom: false }
    let revision = 0
    const drafts = new Map()
    let pendingDraftWrite = Promise.resolve()
    const queueDraftWrite = () => {
      const next = pendingDraftWrite.then(() => writeFile(draftPath, JSON.stringify([...drafts.values()])))
      pendingDraftWrite = next.catch(() => {})
      return next
    }
    const failed = new FileSession({
      initialPath: disk.path, initialSnapshot: { ...disk }, draftId: 'workspace',
      getDraft: async () => [],
      saveDraft: async (_id, _path, text, version) => {
        const rev = String(++revision)
        drafts.set(rev, { text, version })
        await queueDraftWrite()
        return rev
      },
      discardDraft: async (_id, _path, rev) => {
        drafts.delete(rev)
        await queueDraftWrite()
      },
      read: async () => ({ ok: true, file: { ...disk } }),
      save: async () => { throw new Error('injected save failure') },
      getPreferences: () => ({ autosave: false, auto_reload: true, reload_notice: true }),
      getFreezeEditors: () => false, onDocumentLoaded: () => {},
    })
    try {
      failed.start()
      await failed.waitForLoad()
      failed.onEditorTextChange('first')
      await delay(20)
      failed.onEditorTextChange('latest unsaved text')
      if (conflict) disk = { ...disk, content: 'external change', version: '2' }
      const originalConsoleError = console.error
      console.error = () => {}
      try { assert.equal(await failed.save(), false) } finally { console.error = originalConsoleError }
      assert.equal(failed.conflict, conflict)
      assert.equal(failed.text, 'latest unsaved text')
      assert.deepEqual(JSON.parse(await readFile(draftPath, 'utf8')), [{ text: 'latest unsaved text', version: '1' }])
      assert.equal(disk.content, conflict ? 'external change' : 'original')
    } finally {
      failed.dispose()
      await pendingDraftWrite
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 })
    }
  }
  // A delayed recovery read must not discard a draft based on an obsolete opening snapshot.
  for (const missing of [false, true]) {
    const opening = { path: 'race.txt', content: 'draft content', version: '2', has_bom: false }
    let releaseDraft
    const draftGate = new Promise((resolve) => { releaseDraft = resolve })
    const discarded = []
    const raceSession = new FileSession({
      initialPath: opening.path,
      initialSnapshot: opening,
      draftId: 'race-workspace',
      getDraft: async () => { await draftGate; return [{ path: opening.path, text: 'draft content', version: '1', revision: 'race' }] },
      discardDraft: async (_id, path) => { discarded.push(path) },
      read: async () => missing
        ? { ok: false, reason: 'missing' }
        : { ok: true, file: { ...opening, content: 'external replacement', version: '3' } },
      save: async () => { throw new Error('Unexpected save') },
      getPreferences: () => ({ autosave: false, auto_reload: true, reload_notice: true }),
      getFreezeEditors: () => false,
      onDocumentLoaded: () => {},
    })
    raceSession.start()
    await raceSession.checkExternalNow()
    releaseDraft()
    await raceSession.waitForLoad()
    assert.equal(raceSession.draftRecovery.status, 'available')
    assert.deepEqual(discarded, [])
    raceSession.dispose()
  }
  const persistedDrafts = []
  const removedDrafts = []
  let failCloseDiscard = false
  let currentDisk = { path: 'draft.txt', content: 'seed', version: '1', has_bom: false }
  let releaseSave
  const saveGate = new Promise((resolve) => { releaseSave = resolve })
  const draftSession = new FileSession({
    initialPath: currentDisk.path,
    initialSnapshot: { ...currentDisk },
    draftId: 'workspace-id',
    getDraft: async () => [],
    saveDraft: async (...args) => { persistedDrafts.push(args); return String(persistedDrafts.length) },
    discardDraft: async (_id, path, revision) => {
      assert.equal(path, 'draft.txt')
      if (failCloseDiscard) throw new Error('temporary draft store failure')
      removedDrafts.push(revision)
    },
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
  await delay(0)
  assert.deepEqual(persistedDrafts, [['workspace-id', 'draft.txt', 'first draft', '1']])

  draftSession.onEditorTextChange('after a pause')
  await delay(0)
  assert.equal(persistedDrafts.length, 1)
  await delay(650)
  assert.equal(persistedDrafts.at(-1)[2], 'after a pause')

  const beforeTyping = persistedDrafts.length
  for (let index = 0; index < 10; index++) {
    draftSession.onEditorTextChange(`typing ${index}`)
    await delay(250)
  }
  assert.ok(persistedDrafts.length > beforeTyping, 'Continuous typing must flush before the debounce expires.')
  await delay(650)
  assert.equal(persistedDrafts.at(-1)[2], 'typing 9')

  const inFlightSave = draftSession.save()
  draftSession.onEditorTextChange('newer draft')
  releaseSave()
  assert.equal(await inFlightSave, true)
  await delay(20)
  assert.deepEqual(persistedDrafts.at(-1), ['workspace-id', 'draft.txt', 'newer draft', '2'])
  assert.equal(await draftSession.save(), true)
  assert.deepEqual(removedDrafts, persistedDrafts.map((_, index) => String(index + 1)))
  draftSession.onEditorTextChange('keep if discard fails')
  await delay(0)
  failCloseDiscard = true
  const consoleError = console.error
  console.error = () => {}
  try {
    assert.equal(await draftSession.discardForClose(), false)
  } finally {
    console.error = consoleError
  }
  assert.equal(draftSession.text, 'keep if discard fails')
  assert.equal(draftSession.dirty, true)
  assert.notEqual(draftSession.draftError, '')
  failCloseDiscard = false
  assert.equal(await draftSession.discardForClose(), true)
  const writesBeforeDispose = persistedDrafts.length
  draftSession.dispose()
  await delay(0)
  assert.equal(persistedDrafts.length, writesBeforeDispose, 'Closing must not recreate a discarded draft.')

  const restoredLayout = layoutFromSession({
    panes: {
      left: { paths: ['shared.md'], activePath: 'shared.md' },
      right: { paths: ['SHARED.md', 'other.md'], activePath: 'SHARED.md' },
    },
    splitOpen: true,
    focusedPane: 'right',
  }, [{ key: 'shared', path: 'shared.md' }, { key: 'other', path: 'other.md' }], (path) => path.toLowerCase())
  assert.deepEqual(restoredLayout.panes, {
    left: { tabKeys: ['shared'], activeKey: 'shared' },
    right: { tabKeys: ['other'], activeKey: 'other' },
  })

  // Matching drafts restore as unsaved text without triggering autosave.
  let autosaveCalls = 0
  const restoredSession = new FileSession({
    initialPath: 'restored.txt',
    initialSnapshot: { path: 'restored.txt', content: 'on disk', version: 'same', has_bom: false },
    draftId: 'workspace-id',
    getDraft: async () => [{ path: 'restored.txt', text: 'recovered text', version: 'same', revision: 'restored' }],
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

  // Local History restore is available only for a clean, checked editor without pending recovery work.
  let historyFreeze = false
  const historyGuardSession = new FileSession({
    initialPath: 'history.md',
    initialSnapshot: { path: 'history.md', content: 'saved', version: 'history-v1', has_bom: false },
    read: async () => ({ ok: true, file: { path: 'history.md', content: 'saved', version: 'history-v1', has_bom: false } }),
    save: async (path, content, _expectedVersion, hasBom) => ({ path, content, version: 'history-v2', has_bom: hasBom }),
    getPreferences: () => ({ autosave: false, auto_reload: true, reload_notice: true }),
    getFreezeEditors: () => historyFreeze,
    onDocumentLoaded: () => {},
  })
  historyGuardSession.start()
  await historyGuardSession.waitForLoad()
  assert.equal(historyGuardSession.canRestoreSavedVersion(), true)
  historyGuardSession.onEditorTextChange('unsaved')
  assert.equal(historyGuardSession.canRestoreSavedVersion(), false, 'Unsaved edits must block restore.')
  historyGuardSession.onEditorTextChange('saved')
  historyGuardSession.conflict = true
  assert.equal(historyGuardSession.canRestoreSavedVersion(), false, 'A disk conflict must block restore.')
  historyGuardSession.conflict = false
  historyGuardSession.draftRecoveryPending = true
  assert.equal(historyGuardSession.canRestoreSavedVersion(), false, 'Draft lookup in progress must block restore.')
  historyGuardSession.draftRecoveryPending = false
  historyGuardSession.draftRecovery = {
    status: 'available',
    reason: 'version-mismatch',
    draft: { path: 'history.md', text: 'recovered', version: 'old-version' },
  }
  assert.equal(historyGuardSession.canRestoreSavedVersion(), false, 'An unresolved recovery draft must block restore.')
  historyGuardSession.draftRecovery = { status: 'none' }
  historyGuardSession.saving = true
  assert.equal(historyGuardSession.canRestoreSavedVersion(), false, 'A save in progress must block restore.')
  historyGuardSession.saving = false
  historyGuardSession.missing = true
  assert.equal(historyGuardSession.canRestoreSavedVersion(), false, 'A missing file must block restore.')
  historyGuardSession.missing = false
  historyGuardSession.prompt = true
  assert.equal(historyGuardSession.canRestoreSavedVersion(), false, 'A close prompt must block restore.')
  historyGuardSession.prompt = false
  historyFreeze = true
  assert.equal(historyGuardSession.canRestoreSavedVersion(), false, 'Frozen editors must block restore.')
  historyGuardSession.dispose()

  // 4. Version-mismatched drafts stay untouched until explicitly opened or discarded.
  let mismatchSaveExpected
  let failDraftClear = true
  const mismatchSession = new FileSession({
    initialPath: 'changed.txt',
    initialSnapshot: { path: 'changed.txt', content: 'current disk', version: 'current', has_bom: false },
    draftId: 'workspace-id',
    getDraft: async () => [{ path: 'changed.txt', text: 'older draft', version: 'older', revision: 'older' }],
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
  assert.deepEqual(removedDrafts, persistedDrafts.map((_, index) => String(index + 1)), 'Saving recovered content must preserve a different live editor’s draft.')
  mismatchSession.dispose()

  // A background writer must not replace our live editor or be retired by its save.
  const shared = new Map()
  let sequence = 0
  const makeSession = () => new FileSession({
    initialPath: 'shared.md',
    initialSnapshot: { path: 'shared.md', content: 'disk', version: 'v1' },
    draftId: 'workspace',
    getDraft: async () => [...shared.values()],
    saveDraft: async (_id, path, text, version) => {
      const revision = String(++sequence)
      shared.set(revision, { path, text, version, revision })
      return revision
    },
    discardDraft: async (_id, _path, revision) => { shared.delete(revision) },
    save: async (path, content) => ({ path, content, version: 'v2' }),
    getPreferences: () => ({ autosave: false }),
    getFreezeEditors: () => false,
    onDocumentLoaded: () => {},
  })
  const left = makeSession()
  const right = makeSession()
  left.start()
  right.start()
  await Promise.all([left.waitForLoad(), right.waitForLoad()])
  left.onEditorTextChange('left')
  right.onEditorTextChange('right')
  await delay(0)
  await left.refreshDraftChoices()
  assert.equal(left.text, 'left')
  assert.deepEqual(left.otherDrafts.map(d => d.text), ['right'])
  assert.equal(await left.save(), true)
  assert.deepEqual([...shared.values()].map(d => d.text), ['right'])
  assert.equal(await right.discardForClose(), true)
  left.dispose()
  right.dispose()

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
  // 6. relocate() on an unedited restored draft must not publish a duplicate draft under the old path.
  const relocateSaved = []
  const relocateSession = new FileSession({
    initialPath: 'old.md',
    initialSnapshot: { path: 'old.md', content: 'disk', version: 'v1', has_bom: false },
    draftId: 'relocate-workspace',
    getDraft: async () => [{ path: 'old.md', text: 'recovered', version: 'v1', revision: 'orig' }],
    saveDraft: async (...args) => { relocateSaved.push(args); return 'dup' },
    discardDraft: async () => {},
    read: async (path) => ({ ok: true, file: { path, content: 'disk', version: 'v1', has_bom: false } }),
    save: async (path, content) => ({ path, content, version: 'v2', has_bom: false }),
    getPreferences: () => ({ autosave: false, auto_reload: true, reload_notice: true }),
    getFreezeEditors: () => false,
    onDocumentLoaded: () => {},
  })
  relocateSession.start()
  await relocateSession.waitForLoad()
  assert.equal(relocateSession.draftRecovery.status, 'restored')
  assert.equal(relocateSession.dirty, true)
  relocateSession.relocate('new.md')
  await delay(0)
  assert.equal(relocateSaved.length, 0)
  relocateSession.onEditorTextChange('edited after restore')
  relocateSession.relocate('newer.md')
  await delay(0)
  assert.equal(relocateSaved.length, 1)
  assert.equal(relocateSaved[0][1], 'new.md')
  relocateSession.dispose()

  // 7. Read-only save errors surface a specific user message while generic errors remain unchanged.
  let saveError = new Error('NoteReadOnlyError: Note is read-only and could not be saved')
  const roSession = new FileSession({
    initialPath: 'ro.md',
    initialSnapshot: { path: 'ro.md', content: 'original', version: 'v1', has_bom: false },
    read: async (path) => ({ ok: true, file: { path, content: 'original', version: 'v1', has_bom: false } }),
    save: async () => { throw saveError },
    getPreferences: () => ({ autosave: false, auto_reload: true, reload_notice: true }),
    getFreezeEditors: () => false,
    onDocumentLoaded: () => {},
  })
  roSession.start()
  await roSession.waitForLoad()
  roSession.onEditorTextChange('changed')
  assert.equal(await roSession.save('v1', 'manual'), false)
  assert.equal(roSession.error, 'Could not save the note: the file is read-only.')
  saveError = new Error('generic disk error')
  assert.equal(await roSession.save('v1', 'manual'), false)
  assert.equal(roSession.error, 'Could not save the note.')
  roSession.dispose()
} finally {
  await server.close()
}

console.log('FileSession and editorCore checks passed')
