import type { DocumentLoadReason } from '../editor/editorCore'
import type { EditorTransferState } from './bridgeTypes'
import type { EditorPreferences, EditorStatus, LoadedFileSnapshot, RecoveryDraft } from '../sharedTypes'
import { parseHistoryError, type ParsedHistoryError } from './historyError'
import { requestConfirm } from './confirmPrompt.svelte'

const draftDebounceMs = 600
const draftFlushIntervalMs = 2000

export type DraftRecoveryState =
  | { status: 'none' }
  | { status: 'available'; reason: 'version-mismatch' | 'multiple'; draft: RecoveryDraft }
  | { status: 'restored'; draft: RecoveryDraft }

export type FileReadOutcome =
  | { ok: true; file: LoadedFileSnapshot }
  | { ok: false; reason: 'too_large' | 'binary' | 'unsupported_encoding'; sizeBytes: number; maxBytes: number }

export type SaveSource = 'manual' | 'autosave'

export type HistoryFailureState = ParsedHistoryError & { source: SaveSource }

export type FileSessionOptions = {
  initialPath: string
  read: (path: string) => Promise<FileReadOutcome>
  save: (path: string, content: string, expectedVersion: string, hasBom: boolean, source: SaveSource, skipHistory?: boolean) => Promise<LoadedFileSnapshot>
  getPreferences: () => EditorPreferences
  getFreezeEditors: () => boolean
  onDocumentLoaded: (content: string, reason: DocumentLoadReason) => void
  onInitialLoadFinished?: () => void
  initialSnapshot?: LoadedFileSnapshot
  initialTransfer?: EditorTransferState
  entityLabel?: 'note' | 'file'
  draftId?: string
  getDraft?: (id: string, path: string) => Promise<RecoveryDraft[]>
  saveDraft?: (id: string, path: string, text: string, version: string) => Promise<string>
  discardDraft?: (id: string, path: string, revision: string) => Promise<void>
}

export class FileSession {
  path = $state<string | null>(null)
  text = $state('')
  savedText = $state('')
  version = $state('')
  hasBom = $state(false)
  message = $state('')
  error = $state('')
  historyFailure = $state<HistoryFailureState | null>(null)
  autosavePausedByHistory = $state(false)
  conflict = $state(false)
  missing = $state(false)
  diskVersion = $state('')
  diskText = $state('')
  diskHasBom = $state(false)
  saving = $state(false)
  prompt = $state(false)
  draftRecovery = $state<DraftRecoveryState>({ status: 'none' })
  draftRecoveryPending = $state(false)
  otherDrafts = $state.raw<RecoveryDraft[]>([])
  private ownedDrafts = new Map<string, string>()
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
  private suppressDisposeDraft = false
  private externalCheckPromise: Promise<void> | undefined
  private externalCheckPending = false

  constructor(options: FileSessionOptions) {
    this.options = options
  }

  get isDisposed(): boolean {
    return this.disposed
  }

  start() {
    const transfer = this.options.initialTransfer
    this.options.initialTransfer = undefined
    if (transfer) {
      this.path = transfer.path
      this.version = transfer.version
      this.savedText = transfer.savedText
      this.hasBom = transfer.hasBom
      this.text = transfer.text
      this.conflict = transfer.conflict
      this.diskVersion = transfer.diskVersion
      this.diskText = transfer.diskText
      this.diskHasBom = transfer.diskHasBom
      this.missing = false
      this.message = ''
      this.options.onDocumentLoaded(transfer.text, 'initial')
      this.scheduleExternalCheck()
      if (this.dirty && this.options.saveDraft && this.options.draftId) {
        const oldRevs = transfer.oldDraftRevisions ?? []
        const newPath = transfer.path
        const newText = transfer.text
        const newVersion = transfer.version
        this.loadingPromise = this.queueDraftSave(newPath, newText, newVersion)
          .then(async () => {
            if (!this.options.discardDraft || !this.options.draftId) return
            for (const entry of oldRevs) {
              if (entry.path === newPath) continue
              try {
                await this.options.discardDraft(this.options.draftId, entry.path, entry.revision)
              } catch {
                // Keep old draft silently if removal fails; new draft is already persisted.
              }
            }
          })
          .finally(() => {
            if (!this.disposed) this.options.onInitialLoadFinished?.()
          })
      } else {
        this.options.onInitialLoadFinished?.()
        this.loadingPromise = Promise.resolve()
      }
      return
    }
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

  captureTransfer(): EditorTransferState | null {
    if (!this.path) return null
    const oldDraftRevisions = Array.from(this.ownedDrafts.entries()).map(([path, revision]) => ({ path, revision }))
    return {
      path: this.path,
      previousPath: this.path,
      text: this.text,
      savedText: this.savedText,
      version: this.version,
      hasBom: this.hasBom,
      conflict: this.conflict,
      diskVersion: this.diskVersion,
      diskText: this.diskText,
      diskHasBom: this.diskHasBom,
      oldDraftRevisions,
    }
  }

  markTransferredOut() {
    this.suppressDisposeDraft = true
  }

  dispose() {
    this.disposed = true
    this.operation += 1
    clearTimeout(this.saveTimer)
    this.clearDraftTimers()
    clearTimeout(this.externalTimer)
    if (!this.suppressDisposeDraft && this.dirty && !this.restoredWithoutEdit && !this.discardedCurrentContent && this.path) {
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
      && !this.autosavePausedByHistory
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
      && !this.autosavePausedByHistory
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
        if (!this.prompt && !this.autosavePausedByHistory && !this.options.getFreezeEditors()) void this.save(this.version, 'autosave')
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

  async save(expected = this.version, source: SaveSource = 'manual', options?: { skipHistory?: boolean }): Promise<boolean> {
    if (this.draftRecoveryPending || this.draftRecovery.status === 'available') return false
    if (this.savePromise) return this.savePromise
    if (!this.path || (this.conflict && expected === this.version)) return false
    const label = this.options.entityLabel ?? 'note'
    const currentPath = this.path
    const content = this.text
    const bom = this.hasBom
    const skipHistory = source === 'manual' && Boolean(options?.skipHistory)
    const token = this.operation
    clearTimeout(this.saveTimer)
    this.saving = true
    this.error = ''
    this.savePromise = (async () => {
      try {
        const result = await this.options.save(currentPath, content, expected, bom, source, skipHistory)
        if (token !== this.operation) return false
        this.version = result.version
        this.savedText = content
        this.hasBom = result.has_bom !== undefined ? Boolean(result.has_bom) : bom
        this.conflict = false
        this.missing = false
        this.message = ''
        this.historyFailure = null
        this.autosavePausedByHistory = false
        this.restoredWithoutEdit = false
        if (this.text === this.savedText) {
          if (await this.clearDraft(currentPath)) this.draftRecovery = { status: 'none' }
        } else {
          this.clearDraftTimers()
          void this.queueDraftSave(currentPath, this.text, result.version)
          this.scheduleSave()
        }
        return true
      } catch (reason) {
        if (this.disposed || token !== this.operation) return false
        console.error(reason)
        // Clear saving before checking external changes so clean files can still auto-reload.
        this.saving = false
        await this.checkExternal()
        if (!this.disposed && token === this.operation && this.path === currentPath && this.dirty) {
          this.clearDraftTimers()
          await this.queueDraftSave(currentPath, this.text, this.version)
        }
        if (this.conflict) {
          this.historyFailure = null
        } else {
          const parsedHistory = parseHistoryError(reason)
          if (parsedHistory) {
            this.historyFailure = { ...parsedHistory, source }
            this.autosavePausedByHistory = true
            this.error = ''
          } else {
            this.historyFailure = null
            const message = reason instanceof Error ? reason.message : String(reason ?? '')
            this.error = /is read-only\b/i.test(message)
              ? `Could not save the ${label}: the file is read-only.`
              : `Could not save the ${label}.`
          }
        }
        return false
      } finally {
        this.saving = false
        this.savePromise = undefined
      }
    })()
    return this.savePromise
  }

  async retryHistorySave(): Promise<boolean> {
    if (this.saving || this.prompt || this.options.getFreezeEditors()) return false
    return this.save(this.version, 'manual', { skipHistory: false })
  }

  async saveWithoutHistory(): Promise<boolean> {
    if (this.historyFailure?.source !== 'manual') return false
    if (this.conflict || this.missing || this.saving || this.prompt || this.options.getFreezeEditors()) return false
    return this.save(this.version, 'manual', { skipHistory: true })
  }

  cancelHistoryFailure(): void {
    this.historyFailure = null
    // Keep autosavePausedByHistory true so repeated edits keep writing drafts
    // without retrying or bypassing history until an explicit manual save succeeds.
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
    if (this.dirty && !this.restoredWithoutEdit && !this.discardedCurrentContent && previousPath) {
      void this.queueDraftSave(previousPath, this.text, this.version)
    }
    this.operation += 1
    this.draftRecoveryPending = false
    this.otherDrafts = []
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
    if (this.dirty) {
      void this.confirmAndLoadDisk()
      return
    }
    this.applyLoadDisk()
  }

  private async confirmAndLoadDisk() {
    const ok = await requestConfirm({
      title: 'Discard unsaved changes?',
      message: 'Discard unsaved changes and load the version on disk?',
      confirmLabel: 'Load disk version',
      danger: true,
    })
    if (!ok) return
    if (this.draftRecoveryPending || this.saving || this.prompt || this.options.getFreezeEditors()) return
    this.applyLoadDisk()
  }

  private applyLoadDisk() {
    this.operation += 1
    clearTimeout(this.saveTimer)
    const recoveryBeforeReload = this.draftRecovery
    if (this.dirty && this.path) void this.clearDraft(this.path)
    this.version = this.diskVersion
    this.savedText = this.diskText
    this.hasBom = this.diskHasBom
    this.text = this.diskText
    this.options.onDocumentLoaded(this.diskText, 'reload')
    this.conflict = false
    this.historyFailure = null
    this.autosavePausedByHistory = false
    this.restoredWithoutEdit = false
    this.discardedCurrentContent = true
    if (recoveryBeforeReload.status !== 'available') this.draftRecovery = { status: 'none' }
    this.message = 'Loaded the version on disk.'
  }

  async restoreDraft(selected?: RecoveryDraft): Promise<boolean> {
    const recovery = this.draftRecovery
    const draft = selected ?? (recovery.status === 'available' ? recovery.draft : null)
    if (!draft || !this.path || this.draftRecoveryPending || this.disposed) return false
    if (!this.otherDrafts.some(item => item.revision === draft.revision)) return false
    if (this.dirty || this.saving || this.prompt || this.options.getFreezeEditors()) return false

    const currentDiskVersion = this.conflict ? this.diskVersion : this.version
    const hasVersionMismatch = draft.version !== currentDiskVersion
    if (!this.conflict) {
      this.diskVersion = this.version
      this.diskText = this.savedText
      this.diskHasBom = this.hasBom
    }
    this.text = draft.text
    this.version = draft.version
    this.conflict = this.conflict || hasVersionMismatch
    this.draftRecovery = { status: 'restored', draft }
    this.restoredWithoutEdit = true
    this.discardedCurrentContent = false
    this.message = hasVersionMismatch
      ? 'Recovered draft is based on an older disk version. Your editor content was kept.'
      : 'Recovered an unsaved draft.'
    this.error = ''
    this.options.onDocumentLoaded(draft.text, 'initial')
    return true
  }

  async discardRecoveryDraft(selected?: RecoveryDraft): Promise<void> {
    const recovery = this.draftRecovery
    const draft = selected ?? (recovery.status === 'available' ? recovery.draft : null)
    if (!draft || this.draftRecoveryPending || !this.otherDrafts.some(item => item.revision === draft.revision)) return
    this.draftRecoveryPending = true
    const token = this.operation
    try {
      if (!(await this.discardStoredDraft(draft.path, draft.revision)) || token !== this.operation) return
      this.otherDrafts = this.otherDrafts.filter(item => item.revision !== draft.revision)
      if (recovery.status === 'available') {
        this.draftRecovery = this.otherDrafts.length
          ? { status: 'available', reason: 'multiple', draft: this.otherDrafts[0]! }
          : { status: 'none' }
      }
    } finally {
      if (token === this.operation) this.draftRecoveryPending = false
    }
  }

  keepDisk(): void {
    if (!this.draftRecoveryPending && this.draftRecovery.status === 'available') {
      this.draftRecovery = { status: 'none' }
    }
  }

  async refreshDraftChoices(): Promise<void> {
    const { draftId, getDraft } = this.options
    const path = this.path
    const token = this.operation
    if (!draftId || !getDraft || !path || this.draftRecoveryPending || this.disposed) return
    // Serialize with publication/retirement, so a transient second copy of
    // our own work can never become a selectable foreign draft.
    await this.enqueueDraftOperation(async () => {
      const drafts = await getDraft(draftId, path)
      if (this.disposed || token !== this.operation || this.draftRecoveryPending) return
      const own = this.ownedDrafts.get(path)
      this.otherDrafts = drafts.filter(item => item.revision !== own)
      if (this.draftRecovery.status === 'available') {
        const first = this.otherDrafts[0]
        if (!first) this.draftRecovery = { status: 'none' }
        else if (this.otherDrafts.length > 1 || first.revision !== this.draftRecovery.draft.revision) {
          this.draftRecovery = { status: 'available', reason: 'multiple', draft: first }
        }
      }
    }, 'Could not refresh recovery drafts.')
  }

  private async loadDraft(file: LoadedFileSnapshot, token: number): Promise<void> {
    const getDraft = this.options.getDraft
    const id = this.options.draftId
    if (!getDraft || !id) return
    this.draftRecoveryPending = true
    try {
      const drafts = await getDraft(id, file.path)
      if (this.disposed || token !== this.operation || this.path !== file.path) return
      const draft = drafts[0]
      if (!draft) return
      this.otherDrafts = drafts
      if (drafts.length > 1) {
        this.draftRecovery = { status: 'available', reason: 'multiple', draft }
        return
      }
      const currentDiskVersion = this.conflict && this.diskVersion ? this.diskVersion : this.version
      const currentDiskText = this.conflict && this.diskVersion ? this.diskText : this.savedText
      const currentDiskHasBom = this.conflict && this.diskVersion ? this.diskHasBom : this.hasBom
      if (this.missing) {
        this.draftRecovery = { status: 'available', reason: 'version-mismatch', draft }
        return
      }
      // This revision could still be another live editor's only recovery copy.
      if (draft.text === currentDiskText) return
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
      const previous = this.ownedDrafts.get(path)
      const published = await saveDraft(id, path, text, version)
      if (!published) throw new Error('Missing draft revision')
      this.ownedDrafts.set(path, published)
      // Publish before retiring the previous revision. A crash between calls
      // leaves two recoverable choices, never a gap with no draft.
      if (previous) await this.options.discardDraft?.(id, path, previous)
      this.draftError = ''
    })
  }

  private async clearDraft(path: string): Promise<boolean> {
    this.clearDraftTimers()
    this.draftRevision += 1
    return await this.discardStoredDraft(path)
  }

  private discardStoredDraft(path: string, selected?: string): Promise<boolean> {
    const discardDraft = this.options.discardDraft
    const id = this.options.draftId
    if (!discardDraft || !id) return Promise.resolve(true)
    return this.enqueueDraftOperation(async () => {
      const revision = selected ?? this.ownedDrafts.get(path)
      if (!revision) return
      await discardDraft(id, path, revision)
      if (!selected) this.ownedDrafts.delete(path)
      this.draftError = ''
    })
  }

  private enqueueDraftOperation(operation: () => Promise<void>, message = 'Could not save or remove the recovery draft.'): Promise<boolean> {
    const result = this.draftOperation.then(operation).then(() => true, (reason: unknown) => {
      this.draftError = message
      console.error(reason)
      return false
    })
    this.draftOperation = result.then(() => undefined)
    return result
  }
}
