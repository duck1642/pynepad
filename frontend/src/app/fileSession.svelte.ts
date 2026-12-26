import type { DocumentLoadReason } from '../editor/editorCore'
import type { EditorPreferences, EditorStatus, LoadedFileSnapshot, RecoveryDraft } from '../sharedTypes'

const draftDebounceMs = 600
const draftFlushIntervalMs = 2000

export type DraftRecoveryState =
  | { status: 'none' }
  | { status: 'available'; reason: 'version-mismatch' | 'discard-failed'; draft: RecoveryDraft }
  | { status: 'restored'; draft: RecoveryDraft }

export type FileReadOutcome =
  | { ok: true; file: LoadedFileSnapshot }
  | { ok: false; reason: 'too_large' | 'binary' | 'unsupported_encoding'; sizeBytes: number; maxBytes: number }

export type FileSessionOptions = {
  initialPath: string
  read: (path: string) => Promise<FileReadOutcome>
  save: (path: string, content: string, expectedVersion: string, hasBom: boolean) => Promise<LoadedFileSnapshot>
  getPreferences: () => EditorPreferences
  getFreezeEditors: () => boolean
  onDocumentLoaded: (content: string, reason: DocumentLoadReason) => void
  onInitialLoadFinished?: () => void
  initialSnapshot?: LoadedFileSnapshot
  entityLabel?: 'note' | 'file'
  draftId?: string
  getDraft?: (id: string, path: string) => Promise<RecoveryDraft | null>
  saveDraft?: (id: string, path: string, text: string, version: string) => Promise<void>
  discardDraft?: (id: string, path: string) => Promise<void>
}

export class FileSession {
  path = $state<string | null>(null)
  text = $state('')
  savedText = $state('')
  version = $state('')
  hasBom = $state(false)
  message = $state('')
  error = $state('')
  conflict = $state(false)
  missing = $state(false)
  diskVersion = $state('')
  diskText = $state('')
  diskHasBom = $state(false)
  saving = $state(false)
  prompt = $state(false)
  draftRecovery = $state<DraftRecoveryState>({ status: 'none' })
  draftRecoveryPending = $state(false)
  draftError = $state('')
  dirty = $derived(this.text !== this.savedText)

  private options: FileSessionOptions
  private opening = false
  private disposed = false
  private loadingPromise: Promise<void> = Promise.resolve()
  private chooseClose: ((choice: 'save' | 'discard' | 'cancel') => void) | undefined
  private operation = 0
  private externalTimer: ReturnType<typeof setTimeout> | undefined
  private saveTimer: ReturnType<typeof setTimeout> | undefined
  private draftTimer: ReturnType<typeof setTimeout> | undefined
  private draftFlushTimer: ReturnType<typeof setTimeout> | undefined
  private savePromise: Promise<boolean> | undefined
  private draftOperation: Promise<void> = Promise.resolve()
  private draftRevision = 0
  private restoredWithoutEdit = false
  private discardedCurrentContent = false
  private externalCheckPromise: Promise<void> | undefined
  private externalCheckPending = false

  constructor(options: FileSessionOptions) {
    this.options = options
  }

  get isDisposed(): boolean {
    return this.disposed
  }

  start() {
    const initial = this.options.initialSnapshot
    this.options.initialSnapshot = undefined
    if (initial) {
      this.path = initial.path
      this.version = initial.version
      this.savedText = initial.content
      this.hasBom = Boolean(initial.has_bom)
      this.text = initial.content
      this.options.onDocumentLoaded(initial.content, 'initial')
      this.conflict = false
      this.missing = false
      this.message = ''
      this.scheduleExternalCheck()
      if (this.options.getDraft && this.options.draftId) {
        this.loadingPromise = this.loadDraft(initial, this.operation).finally(() => {
          if (!this.disposed) this.options.onInitialLoadFinished?.()
        })
      } else {
        this.options.onInitialLoadFinished?.()
        this.loadingPromise = Promise.resolve()
      }
      return
    }
    this.loadingPromise = this.load()
  }

  dispose() {
    this.disposed = true
    this.operation += 1
    clearTimeout(this.saveTimer)
    this.clearDraftTimers()
    clearTimeout(this.externalTimer)
    if (this.dirty && !this.discardedCurrentContent && this.path) {
      void this.queueDraftSave(this.path, this.text, this.version)
    }
    const resolve = this.chooseClose
    this.chooseClose = undefined
    this.prompt = false
    resolve?.('cancel')
  }

  onEditorTextChange(nextText: string) {
    if (this.draftRecoveryPending || this.draftRecovery.status === 'available') return
    const changed = this.text !== nextText
    const wasDirty = this.dirty
    this.text = nextText
    this.message = ''
    if (changed) {
      this.discardedCurrentContent = false
      this.restoredWithoutEdit = false
      if (this.dirty) this.scheduleDraftSave(!wasDirty)
      else if (this.path) {
        void this.clearDraft(this.path).then((cleared) => {
          if (cleared && this.draftRecovery.status === 'restored') this.draftRecovery = { status: 'none' }
        })
      }
      this.scheduleSave()
    }
  }

  syncAutosave() {
    const prefs = this.options.getPreferences()
    const canAutoSave = prefs.autosave
      && !this.draftRecoveryPending
      && this.draftRecovery.status !== 'available'
      && !this.prompt
      && !this.options.getFreezeEditors()
      && !this.conflict
      && Boolean(this.path)
      && this.dirty
    if (!canAutoSave) clearTimeout(this.saveTimer)
    else this.scheduleSave()
  }

  scheduleSave() {
    clearTimeout(this.saveTimer)
    const prefs = this.options.getPreferences()
    const canSave = prefs.autosave
      && !this.draftRecoveryPending
      && this.draftRecovery.status !== 'available'
      && !this.restoredWithoutEdit
      && !this.prompt
      && !this.options.getFreezeEditors()
      && this.dirty
      && this.path
      && !this.conflict
    if (canSave) {
      this.saveTimer = setTimeout(() => {
        if (!this.prompt && !this.options.getFreezeEditors()) void this.save()
      }, 1000)
    }
  }

  resolveClose(choice: 'save' | 'discard' | 'cancel') {
    this.chooseClose?.(choice)
  }

  async prepareClose(): Promise<boolean> {
    if (this.prompt) return false
    if (this.opening) {
      await this.loadingPromise
      if (this.disposed) return false
    }
    if (this.savePromise && !(await this.savePromise)) return false
    if (!this.dirty) return true
    this.prompt = true
    const choice = await new Promise<'save' | 'discard' | 'cancel'>((resolve) => { this.chooseClose = resolve })
    this.prompt = false
    this.chooseClose = undefined
    if (choice === 'cancel') return false
    if (choice === 'discard') return this.discardForClose()
    return await this.save() && this.text === this.savedText
  }

  async waitForLoad(): Promise<void> {
    await this.loadingPromise
  }

  async waitForSave(): Promise<boolean> {
    return this.savePromise ? await this.savePromise : true
  }

  resumeAfterFailedClose() {
    if (this.discardedCurrentContent && this.dirty) {
      this.discardedCurrentContent = false
      this.scheduleDraftSave(true)
    }
    this.scheduleSave()
  }

  async load() {
    if (this.opening || this.disposed) return
    const label = this.options.entityLabel ?? 'note'
    const token = ++this.operation
    this.opening = true
    this.error = ''
    try {
      const outcome = await this.options.read(this.path ?? this.options.initialPath)
      if (token !== this.operation) return
      if (!outcome.ok) {
        if (outcome.reason === 'too_large') {
          const maxMb = (outcome.maxBytes / (1024 * 1024)).toFixed(0)
          this.error = `This file exceeds the ${maxMb} MB text editor size limit.`
        } else if (outcome.reason === 'binary') {
          this.error = 'This file appears to contain binary data and cannot be opened in the text editor.'
        } else {
          this.error = 'This file is not valid UTF-8 text (it may be binary or use an unsupported encoding).'
        }
        return
      }
      const file = outcome.file
      clearTimeout(this.saveTimer)
      this.path = file.path
      this.version = file.version
      this.savedText = file.content
      this.hasBom = Boolean(file.has_bom)
      this.text = file.content
      this.options.onDocumentLoaded(file.content, 'initial')
      this.conflict = false
      this.missing = false
      this.message = ''
      this.scheduleExternalCheck()
      await this.loadDraft(file, token)
    } catch (reason) {
      if (token === this.operation) {
        this.error = `Could not open or watch the ${label}.`
        console.error(reason)
      }
    } finally {
      this.opening = false
      if (!this.disposed && token === this.operation) this.options.onInitialLoadFinished?.()
    }
  }

  async save(expected = this.version): Promise<boolean> {
    if (this.draftRecoveryPending || this.draftRecovery.status === 'available') return false
    if (this.savePromise) return this.savePromise
    if (!this.path || (this.conflict && expected === this.version)) return false
    const label = this.options.entityLabel ?? 'note'
    const currentPath = this.path
    const content = this.text
    const bom = this.hasBom
    const token = this.operation
    clearTimeout(this.saveTimer)
    this.saving = true
    this.error = ''
    this.savePromise = (async () => {
      try {
        const result = await this.options.save(currentPath, content, expected, bom)
        if (token !== this.operation) return false
        this.version = result.version
        this.savedText = content
        this.hasBom = result.has_bom !== undefined ? Boolean(result.has_bom) : bom
        this.conflict = false
        this.missing = false
        this.message = ''
        this.restoredWithoutEdit = false
        if (this.text === this.savedText) {
          if (await this.clearDraft(currentPath)) this.draftRecovery = { status: 'none' }
        } else {
          this.clearDraftTimers()
          void this.queueDraftSave(currentPath, this.text, result.version)
          if (this.draftRecovery.status === 'restored') {
            this.draftRecovery = {
              status: 'restored',
              draft: { path: currentPath, text: this.text, version: result.version },
            }
          }
          this.scheduleSave()
        }
        return true
      } catch (reason) {
        if (this.disposed || token !== this.operation) return false
        console.error(reason)
        // Clear saving before checking external changes so clean files can still auto-reload.
        this.saving = false
        await this.checkExternal()
        if (!this.conflict) this.error = `Could not save the ${label}.`
        return false
      } finally {
        this.saving = false
        this.savePromise = undefined
      }
    })()
    return this.savePromise
  }

  scheduleExternalCheck() {
    clearTimeout(this.externalTimer)
    this.externalTimer = setTimeout(() => void this.checkExternal(), 250)
  }

  async checkExternalNow() {
    clearTimeout(this.externalTimer)
    await this.checkExternal()
  }

  hasUnsavedWork(): boolean {
    return this.dirty || this.saving
  }

  closeStatus(): EditorStatus {
    return { dirty: this.dirty, saving: this.saving, conflict: this.conflict }
  }

  canRestoreSavedVersion(): boolean {
    return Boolean(this.path)
      && !this.dirty
      && !this.saving
      && !this.conflict
      && !this.missing
      && !this.draftRecoveryPending
      && this.draftRecovery.status !== 'available'
      && !this.prompt
      && !this.options.getFreezeEditors()
  }

  async discardForClose(): Promise<boolean> {
    clearTimeout(this.saveTimer)
    if (this.savePromise) await this.savePromise
    clearTimeout(this.saveTimer)
    if (this.dirty && this.path) {
      if (!(await this.clearDraft(this.path))) {
        this.scheduleDraftSave()
        return false
      }
      this.discardedCurrentContent = true
      this.draftRecovery = { status: 'none' }
    }
    return true
  }

  relocate(newPath: string): void {
    clearTimeout(this.saveTimer)
    this.clearDraftTimers()
    clearTimeout(this.externalTimer)
    const previousPath = this.path
    if (this.dirty && previousPath) void this.queueDraftSave(previousPath, this.text, this.version)
    this.operation += 1
    this.draftRecoveryPending = false
    this.path = newPath
    this.options.initialPath = newPath
    this.missing = false
    // Leave unresolved drafts under their original key for the workspace recovery viewer.
    if (this.draftRecovery.status === 'available') this.draftRecovery = { status: 'none' }
  }

  async reloadAfterMove(expectedContent?: string): Promise<void> {
    if (this.disposed || !this.path) return
    if (this.dirty || this.saving) {
      await this.checkExternalNow()
      return
    }
    const token = ++this.operation
    try {
      const outcome = await this.options.read(this.path)
      if (this.disposed || token !== this.operation) return
      if (!outcome.ok || this.dirty || this.saving) {
        await this.checkExternalNow()
        return
      }
      const file = outcome.file
      if (expectedContent !== undefined && file.content !== expectedContent) {
        // Another writer changed the file after commit_move; surface through standard conflict/external flow.
        await this.checkExternalNow()
        return
      }
      this.version = file.version
      this.savedText = file.content
      this.hasBom = Boolean(file.has_bom)
      this.text = file.content
      this.conflict = false
      this.missing = false
      this.message = ''
      this.options.onDocumentLoaded(file.content, 'reload')
    } catch (reason) {
      if (!this.disposed && token === this.operation) {
        console.error(reason)
        await this.checkExternalNow()
      }
    }
  }

  async checkExternal() {
    this.externalCheckPending = true
    if (this.externalCheckPromise) return this.externalCheckPromise
    this.externalCheckPromise = (async () => {
      while (this.externalCheckPending && !this.disposed) {
        this.externalCheckPending = false
        await this.checkExternalOnce()
      }
    })()
    try { await this.externalCheckPromise }
    finally { this.externalCheckPromise = undefined }
  }

  private async checkExternalOnce() {
    if (this.disposed) return
    if (!this.path) { await this.load(); return }
    const token = this.operation
    const checkedVersion = this.version
    try {
      const outcome = await this.options.read(this.path ?? this.options.initialPath)
      if (token !== this.operation) return
      if (checkedVersion !== this.version) { this.externalCheckPending = true; return }
      if (!outcome.ok) {
        clearTimeout(this.saveTimer)
        this.conflict = true
        this.missing = true
        this.message = outcome.reason === 'too_large'
          ? 'File on disk exceeds the text editor size limit. Your editor content was kept.'
          : 'File on disk can no longer be read as UTF-8 text. Your editor content was kept.'
        return
      }
      const file = outcome.file
      if (file.version === this.version) {
        const resolved = this.conflict
        this.conflict = false
        this.missing = false
        if (resolved) { this.message = ''; if (this.dirty) this.scheduleSave() }
        return
      }
      this.diskVersion = file.version
      this.diskText = file.content
      this.diskHasBom = Boolean(file.has_bom)
      this.missing = false
      const prefs = this.options.getPreferences()
      if (!this.dirty && prefs.auto_reload && !this.saving) {
        this.version = file.version
        this.savedText = file.content
        this.hasBom = Boolean(file.has_bom)
        this.text = file.content
        this.options.onDocumentLoaded(file.content, 'reload')
        this.conflict = false
        this.message = prefs.reload_notice ? 'File changed externally and was reloaded.' : ''
      } else {
        clearTimeout(this.saveTimer)
        this.conflict = true
        this.message = 'File changed externally. Your editor content was kept.'
      }
    } catch (reason) {
      if (token !== this.operation) return
      if (checkedVersion !== this.version) { this.externalCheckPending = true; return }
      clearTimeout(this.saveTimer)
      this.conflict = true
      this.missing = true
      this.message = 'File cannot be read. Your edits are safe in the editor. Once the file is accessible, choose Check again before saving.'
      console.error(reason)
    }
  }

  loadDisk() {
    if (this.draftRecoveryPending || this.saving || this.prompt || this.options.getFreezeEditors()) return
    if (this.dirty && !window.confirm('Discard unsaved changes and load the version on disk?')) return
    if (this.draftRecoveryPending || this.saving || this.prompt || this.options.getFreezeEditors()) return
    this.operation += 1
    clearTimeout(this.saveTimer)
    const recoveryBeforeReload = this.draftRecovery
    const draftToDiscard = recoveryBeforeReload.status === 'restored'
      ? recoveryBeforeReload.draft
      : this.dirty && this.path
        ? { path: this.path, text: this.text, version: this.version }
        : null
    if (draftToDiscard) {
      void this.clearDraft(draftToDiscard.path).then((cleared) => {
        if (cleared) this.draftRecovery = { status: 'none' }
        else this.draftRecovery = { status: 'available', reason: 'discard-failed', draft: draftToDiscard }
      })
    }
    this.version = this.diskVersion
    this.savedText = this.diskText
    this.hasBom = this.diskHasBom
    this.text = this.diskText
    this.options.onDocumentLoaded(this.diskText, 'reload')
    this.conflict = false
    this.restoredWithoutEdit = false
    this.discardedCurrentContent = true
    if (recoveryBeforeReload.status !== 'available') this.draftRecovery = { status: 'none' }
    this.message = 'Loaded the version on disk.'
  }

  async restoreDraft(): Promise<boolean> {
    const recovery = this.draftRecovery
    if (recovery.status !== 'available' || recovery.reason !== 'version-mismatch' || !this.path) return false
    if (this.dirty || this.saving || this.prompt || this.options.getFreezeEditors()) return false

    const currentDiskVersion = this.conflict ? this.diskVersion : this.version
    const hasVersionMismatch = recovery.draft.version !== currentDiskVersion
    this.text = recovery.draft.text
    this.version = recovery.draft.version
    this.conflict = this.conflict || hasVersionMismatch
    this.draftRecovery = { status: 'restored', draft: recovery.draft }
    this.restoredWithoutEdit = true
    this.discardedCurrentContent = false
    this.message = hasVersionMismatch
      ? 'Recovered draft is based on an older disk version. Your editor content was kept.'
      : 'Recovered an unsaved draft.'
    this.error = ''
    this.options.onDocumentLoaded(recovery.draft.text, 'initial')
    return true
  }

  async discardRecoveryDraft(): Promise<void> {
    const recovery = this.draftRecovery
    if (recovery.status === 'none') return
    if (this.savePromise) await this.savePromise
    this.clearDraftTimers()
    this.draftRevision += 1
    if (!(await this.discardStoredDraft(recovery.draft.path))) return
    this.draftRecovery = { status: 'none' }
    this.draftError = ''

    if (recovery.status === 'restored') {
      const content = this.conflict ? this.diskText : this.savedText
      const version = this.conflict ? this.diskVersion : this.version
      this.version = version
      this.savedText = content
      this.text = content
      this.hasBom = this.conflict ? this.diskHasBom : this.hasBom
      this.conflict = false
      this.missing = false
      this.message = 'Discarded the recovered draft and kept the version on disk.'
      this.restoredWithoutEdit = false
      this.discardedCurrentContent = true
      this.options.onDocumentLoaded(content, 'reload')
    }
  }

  private async loadDraft(file: LoadedFileSnapshot, token: number): Promise<void> {
    const getDraft = this.options.getDraft
    const id = this.options.draftId
    if (!getDraft || !id) return
    this.draftRecoveryPending = true
    try {
      const draft = await getDraft(id, file.path)
      if (this.disposed || token !== this.operation || this.path !== file.path || !draft) return
      const currentDiskVersion = this.conflict && this.diskVersion ? this.diskVersion : this.version
      const currentDiskText = this.conflict && this.diskVersion ? this.diskText : this.savedText
      const currentDiskHasBom = this.conflict && this.diskVersion ? this.diskHasBom : this.hasBom
      if (this.missing) {
        this.draftRecovery = { status: 'available', reason: 'version-mismatch', draft }
        return
      }
      if (draft.text === currentDiskText) {
        if (!(await this.clearDraft(file.path))) {
          this.draftRecovery = { status: 'available', reason: 'discard-failed', draft }
        }
        return
      }
      if (draft.version === currentDiskVersion) {
        if (this.conflict) {
          this.version = currentDiskVersion
          this.savedText = currentDiskText
          this.hasBom = currentDiskHasBom
          this.conflict = false
          this.missing = false
        }
        this.text = draft.text
        this.draftRecovery = { status: 'restored', draft }
        this.restoredWithoutEdit = true
        this.options.onDocumentLoaded(draft.text, 'initial')
      } else {
        this.diskVersion = currentDiskVersion
        this.diskText = currentDiskText
        this.diskHasBom = currentDiskHasBom
        this.draftRecovery = { status: 'available', reason: 'version-mismatch', draft }
      }
    } catch (reason) {
      if (!this.disposed && token === this.operation) {
        this.draftError = 'Could not read the recovery draft.'
        console.error(reason)
      }
    } finally {
      if (token === this.operation) this.draftRecoveryPending = false
    }
  }

  private clearDraftTimers(): void {
    clearTimeout(this.draftTimer)
    clearTimeout(this.draftFlushTimer)
    this.draftFlushTimer = undefined
  }

  private scheduleDraftSave(immediate = false): void {
    const path = this.path
    if (!path || !this.dirty || this.draftRecoveryPending || !this.options.saveDraft || !this.options.draftId || this.draftRecovery.status === 'available') return
    const flush = () => {
      this.clearDraftTimers()
      if (this.path === path && this.dirty && this.draftRecovery.status !== 'available') {
        void this.queueDraftSave(path, this.text, this.version)
      }
    }
    if (immediate) {
      flush()
      return
    }
    clearTimeout(this.draftTimer)
    this.draftTimer = setTimeout(flush, draftDebounceMs)
    this.draftFlushTimer ??= setTimeout(flush, draftFlushIntervalMs)
  }

  private queueDraftSave(path: string, text: string, version: string): Promise<boolean> {
    const saveDraft = this.options.saveDraft
    const id = this.options.draftId
    if (!saveDraft || !id) return Promise.resolve(true)
    const revision = this.draftRevision
    return this.enqueueDraftOperation(async () => {
      if (revision !== this.draftRevision) return
      await saveDraft(id, path, text, version)
      this.draftError = ''
    })
  }

  private async clearDraft(path: string): Promise<boolean> {
    this.clearDraftTimers()
    this.draftRevision += 1
    return await this.discardStoredDraft(path)
  }

  private discardStoredDraft(path: string): Promise<boolean> {
    const discardDraft = this.options.discardDraft
    const id = this.options.draftId
    if (!discardDraft || !id) return Promise.resolve(true)
    return this.enqueueDraftOperation(async () => {
      await discardDraft(id, path)
      this.draftError = ''
    })
  }

  private enqueueDraftOperation(operation: () => Promise<void>): Promise<boolean> {
    const result = this.draftOperation.then(operation).then(() => true, (reason: unknown) => {
      this.draftError = 'Could not save or remove the recovery draft.'
      console.error(reason)
      return false
    })
    this.draftOperation = result.then(() => undefined)
    return result
  }
}
