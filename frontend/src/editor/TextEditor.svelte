<script lang="ts">
  import { onMount, untrack } from 'svelte'
  import type { LanguageSupport } from '@codemirror/language'
  import { Compartment, EditorState } from '@codemirror/state'
  import { EditorView } from '@codemirror/view'
  import Icon from '../components/Icon.svelte'
  import PopupMenu from '../components/PopupMenu.svelte'
  import {
    captureEditorHistoryJson,
    createBaseEditorExtensions,
    foldGutterExtension,
    inNoteReplaceExtension,
    isClickOnScrollbar,
    lineNumbersExtension,
    openFindInEditor,
    replaceEditorDocument,
    resolveLanguageByFilename,
    restoreEditorTransferState,
    tabSizeExtension,
    wordWrapExtension,
    type DocumentLoadReason,
  } from './editorCore'
  import EditorDrafts from '../components/EditorDrafts.svelte'
  import HistoryErrorNotice from '../components/HistoryErrorNotice.svelte'
  import { FileSession, type SaveSource } from '../app/fileSession.svelte'
  import { readTextFileFast } from '../app/fastFileRead'
  import { noteLineEndings, noteText } from './noteLineEndings'
  import { documentCounts, editorCursor } from './documentInfo'
  import type {
    DocumentInfo,
    EditorPreferences,
    EditorStatus,
    LoadedFileSnapshot,
    SearchSnapshot,
  } from '../sharedTypes'
  import type { EditorTransferState } from '../app/bridgeTypes'

  let {
    workspaceId,
    workspaceName = '',
    workspaceFileReadUrl = '',
    tabKey,
    filePath,
    takeInitialSnapshot,
    takeInitialTransfer,
    active,
    freezeEditors = false,
    editorPreferences,
    showLineNumbers = true,
    wordWrap = false,
    tabSize = 4,
    canGoBack = false,
    canGoForward = false,
    onNavigateBack,
    onNavigateForward,
    onRename,
    onStatusChange,
    onDocumentInfo,
  }: {
    workspaceId: string
    workspaceName?: string
    workspaceFileReadUrl?: string
    tabKey: string
    filePath: string
    takeInitialSnapshot?: () => LoadedFileSnapshot | undefined
    takeInitialTransfer?: () => EditorTransferState | undefined
    active: boolean
    freezeEditors?: boolean
    editorPreferences: EditorPreferences
    showLineNumbers?: boolean
    wordWrap?: boolean
    tabSize?: number
    canGoBack?: boolean
    canGoForward?: boolean
    onNavigateBack?: () => void
    onNavigateForward?: () => void
    onRename?: () => void
    onStatusChange: (key: string, status: EditorStatus) => void
    onDocumentInfo: (key: string, info: DocumentInfo) => void
  } = $props()

  let host: HTMLDivElement
  let view: EditorView
  let cursor = $state<DocumentInfo['cursor']>(null)
  let moreMenuOpen = $state(false)
  const editableCompartment = new Compartment()
  const readOnlyCompartment = new Compartment()
  const lineNumbersCompartment = new Compartment()
  const wordWrapCompartment = new Compartment()
  const tabSizeCompartment = new Compartment()
  const languageCompartment = new Compartment()
  const foldGutterCompartment = new Compartment()
  const findReplaceCompartment = new Compartment()

  let loadedLanguage: LanguageSupport | null = null
  let languageRequest = 0
  let prevReadOnly: boolean | undefined
  let prevFindReplace: boolean | undefined
  let prevLineNumbers: boolean | undefined
  let prevWordWrap: boolean | undefined
  let prevLanguageKey: string | undefined
  const languageDesc = $derived(resolveLanguageByFilename(filePath))
  let languageLabel = $derived(languageDesc?.name ?? 'Plain text')

  let pendingTransfer = untrack(() => takeInitialTransfer?.())
  const session = new FileSession({
    entityLabel: 'file',
    draftId: untrack(() => workspaceId),
    getDraft: (id, path) => window.pywebview?.api?.get_drafts?.(id, path) ?? Promise.resolve([]),
    saveDraft: (id, path, text, version) => window.pywebview?.api?.save_draft?.(id, path, text, version) ?? Promise.reject(new Error('Draft storage unavailable')),
    discardDraft: (id, path, revision) => window.pywebview?.api?.discard_draft?.(id, path, revision) ?? Promise.reject(new Error('Draft storage unavailable')),
    initialPath: untrack(() => filePath),
    initialSnapshot: pendingTransfer ? undefined : untrack(() => takeInitialSnapshot?.()),
    initialTransfer: pendingTransfer,
    read: async (targetPath) => {
      const api = window.pywebview?.api
      if (!api?.read_text_file) throw new Error('Backend unavailable')
      return await readTextFileFast(workspaceFileReadUrl, workspaceId, targetPath, () => api.read_text_file!(workspaceId, targetPath))
    },
    save: async (targetPath, content, expectedVersion, hasBom, source: SaveSource, skipHistory = false) => {
      const api = window.pywebview?.api
      if (!api?.save_text_file) throw new Error('Backend unavailable')
      return await api.save_text_file(workspaceId, targetPath, content, expectedVersion, hasBom, source, skipHistory)
    },
    getPreferences: () => editorPreferences,
    getFreezeEditors: () => freezeEditors,
    onDocumentLoaded: (content, reason) => {
      setDocument(content, reason)
    },
  })
  const editorReadOnly = $derived(session.prompt || freezeEditors || session.draftRecoveryPending || session.draftRecovery.status === 'available')

  $effect(() => {
    const key = tabKey
    const status = { dirty: session.dirty, saving: session.saving, conflict: session.conflict }
    untrack(() => onStatusChange(key, status))
  })

  let counts = $derived(documentCounts(session.text))

  $effect(() => {
    if (!session.path) return
    const info: DocumentInfo = { ...counts, encoding: session.hasBom ? 'UTF-8 BOM' : 'UTF-8', language: languageLabel, cursor: cursor }
    untrack(() => onDocumentInfo(tabKey, info))
  })

  $effect(() => {
    session.syncAutosave()
  })

  $effect(() => {
    const readOnly = editorReadOnly
    const currentView = view
    if (!currentView || prevReadOnly === undefined || prevReadOnly === readOnly) return
    prevReadOnly = readOnly
    currentView.dispatch({ effects: [
      editableCompartment.reconfigure(EditorView.editable.of(!readOnly)),
      readOnlyCompartment.reconfigure(EditorState.readOnly.of(readOnly)),
    ] })
  })

  $effect(() => {
    const enabled = editorPreferences.find_replace
    const currentView = view
    if (!currentView) return
    if (prevFindReplace === undefined) { prevFindReplace = enabled; return }
    if (prevFindReplace === enabled) return
    prevFindReplace = enabled
    currentView.dispatch({ effects: findReplaceCompartment.reconfigure(inNoteReplaceExtension(enabled)) })
  })

  $effect(() => {
    const enabled = showLineNumbers
    const currentView = view
    if (!currentView || prevLineNumbers === undefined || prevLineNumbers === enabled) return
    prevLineNumbers = enabled
    currentView.dispatch({ effects: lineNumbersCompartment.reconfigure(lineNumbersExtension(enabled)) })
  })

  $effect(() => {
    const enabled = wordWrap
    const currentView = view
    if (!currentView || prevWordWrap === undefined || prevWordWrap === enabled) return
    prevWordWrap = enabled
    currentView.dispatch({ effects: wordWrapCompartment.reconfigure(wordWrapExtension(enabled)) })
  })

  $effect(() => {
    const size = tabSize
    const currentView = view
    if (!currentView) return
    currentView.dispatch({ effects: tabSizeCompartment.reconfigure(tabSizeExtension(size)) })
  })

  function syncLanguage(desc: ReturnType<typeof resolveLanguageByFilename>, initialMount = false) {
    const currentView = view
    if (!currentView) return
    const key = desc?.name ?? ''
    if (!initialMount && prevLanguageKey === key) return
    prevLanguageKey = key
    const token = ++languageRequest
    if (!initialMount) {
      currentView.dispatch({ effects: foldGutterCompartment.reconfigure(foldGutterExtension(desc !== null)) })
    }
    if (!desc) {
      loadedLanguage = null
      if (!initialMount) currentView.dispatch({ effects: languageCompartment.reconfigure([]) })
      return
    }
    void desc.load().then((support) => {
      if (session.isDisposed || token !== languageRequest || !view) return
      loadedLanguage = support
      view.dispatch({ effects: languageCompartment.reconfigure(support) })
    }).catch(console.error)
  }

  $effect(() => {
    const desc = languageDesc
    if (!view || prevLanguageKey === undefined) return
    syncLanguage(desc)
  })

  function setDocument(content: string, reason: DocumentLoadReason) {
    const transfer = reason === 'initial' ? pendingTransfer : undefined
    if (reason === 'initial') pendingTransfer = undefined
    const restored = transfer?.historyJson !== undefined
      ? restoreEditorTransferState(
          view,
          content,
          extensions(transfer.savedText || content),
          transfer.historyJson,
          transfer.selection,
          transfer.scrollTop,
        )
      : false
    if (!restored) {
      replaceEditorDocument(view, content, extensions(transfer?.savedText || content), reason)
      if (transfer?.selection) {
        const len = view.state.doc.length
        view.dispatch({
          selection: {
            anchor: Math.max(0, Math.min(len, transfer.selection.anchor)),
            head: Math.max(0, Math.min(len, transfer.selection.head)),
          },
        })
      }
    }
    if (view) cursor = editorCursor(view.state)
  }

  function extensions(content = '') {
    return createBaseEditorExtensions([
      noteLineEndings(content),
      languageCompartment.of(loadedLanguage ?? []),
      foldGutterCompartment.of(foldGutterExtension(languageDesc !== null)),
      lineNumbersCompartment.of(lineNumbersExtension(showLineNumbers)),
      wordWrapCompartment.of(wordWrapExtension(wordWrap)),
      tabSizeCompartment.of(tabSizeExtension(tabSize)),
      findReplaceCompartment.of(inNoteReplaceExtension(editorPreferences.find_replace)),
      editableCompartment.of(EditorView.editable.of(!editorReadOnly)),
      readOnlyCompartment.of(EditorState.readOnly.of(editorReadOnly)),
      EditorView.updateListener.of((update) => {
        if (update.docChanged || update.selectionSet) cursor = editorCursor(update.state)
        if (update.docChanged) {
          session.onEditorTextChange(noteText(update.state))
        }
      }),
    ], [], { foldGutter: false })
  }

  function handleHostMousedown(event: MouseEvent) {
    if (event.button !== 0 || !session.path || !view || freezeEditors || session.prompt) return
    const target = event.target as HTMLElement | null
    if (!target) return
    const scroller = target.closest<HTMLElement>('.cm-scroller')
    if (scroller && isClickOnScrollbar(event, scroller)) return
    if (target.closest('.cm-content') || target.closest('.cm-gutters') || target.closest('.cm-panels') || target.closest('button, a, input, summary')) return
    event.preventDefault()
    const end = view.state.doc.length
    view.dispatch({ selection: { anchor: end } })
    view.focus()
  }

  onMount(() => {
    prevReadOnly = editorReadOnly
    prevFindReplace = editorPreferences.find_replace
    prevLineNumbers = showLineNumbers
    prevWordWrap = wordWrap
    view = new EditorView({ state: EditorState.create({ extensions: extensions() }), parent: host })
    cursor = editorCursor(view.state)
    session.start()
    syncLanguage(languageDesc, true)
    return () => {
      session.dispose()
      view.destroy()
    }
  })

  export function prepareClose(): Promise<boolean> { return session.prepareClose() }
  export function waitForLoad(): Promise<void> { return session.waitForLoad() }
  export function waitForSave(): Promise<boolean> { return session.waitForSave() }
  export function resumeAfterFailedClose() { session.resumeAfterFailedClose() }
  export function save(expected?: string): Promise<boolean> { return session.save(expected) }
  export function scheduleExternalCheck() { session.scheduleExternalCheck() }
  export function checkExternalNow(): Promise<void> { return session.checkExternalNow() }
  export function openFind() { if (view) openFindInEditor(view) }
  export async function navigateToLocation(line: number, column: number) {
    await session.waitForLoad()
    if (session.isDisposed || !view) return
    const clampedLine = Math.max(1, Math.min(view.state.doc.lines, Math.trunc(line) || 1))
    const docLine = view.state.doc.line(clampedLine)
    const offset = Math.max(0, Math.min(docLine.length, (Math.trunc(column) || 1) - 1))
    const pos = docLine.from + offset
    view.dispatch({
      selection: { anchor: pos },
      effects: EditorView.scrollIntoView(pos, { y: 'center' }),
    })
    view.focus()
  }
  export function hasUnsavedWork(): boolean { return session.hasUnsavedWork() }
  export function getDirtySnapshot(): SearchSnapshot | null {
    return session.dirty && session.path ? { path: session.path, content: session.text } : null
  }
  export function captureTransferState(): EditorTransferState | null {
    const base = session.captureTransfer()
    if (!base) return null
    if (!view) return base
    const main = view.state.selection.main
    return {
      ...base,
      historyJson: captureEditorHistoryJson(view),
      selection: { anchor: main.anchor, head: main.head },
      scrollTop: view.scrollDOM.scrollTop,
    }
  }
  export function markTransferredOut() { session.markTransferredOut() }
  export function getCompareSnapshot() {
    return {
      path: session.path ?? '',
      version: session.version,
      currentText: session.text,
      savedText: session.savedText,
      diskText: session.conflict ? session.diskText : undefined,
      conflict: session.conflict,
    }
  }
  export function canRestoreSavedVersion(): boolean { return session.canRestoreSavedVersion() }
  export function closeStatus(): EditorStatus { return session.closeStatus() }
  export function discardForClose(): Promise<boolean> { return session.discardForClose() }
  export function relocatePath(newPath: string) { session.relocate(newPath) }
  export function reloadAfterMove(expectedContent?: string): Promise<void> { return session.reloadAfterMove(expectedContent) }
</script>

<svelte:window onfocus={() => { if (active && !document.querySelector('dialog[open]')) void session.refreshDraftChoices() }} />

<section class="note-panel text-editor-panel" class:inactive={!active} aria-label="Text editor" aria-hidden={!active} inert={!active} data-note-path={filePath} data-editor-kind="text">
  <div class="note-toolbar">
    <div class="note-nav-buttons">
      <button class="icon-button note-nav-btn" onclick={() => onNavigateBack?.()} disabled={!canGoBack || freezeEditors} aria-label="Navigate back" title="Navigate back"><Icon name="arrow-left" size={14} /></button>
      <button class="icon-button note-nav-btn" onclick={() => onNavigateForward?.()} disabled={!canGoForward || freezeEditors} aria-label="Navigate forward" title="Navigate forward"><Icon name="arrow-right" size={14} /></button>
    </div>
    {#if session.path}
      <div class="note-toolbar-actions">
        <button onclick={() => session.save()} disabled={!session.dirty || session.saving || session.conflict || freezeEditors || session.prompt} aria-label="Save" title="Save"><Icon name="save" size={14} /></button>
        <details class="note-more-menu" bind:open={moreMenuOpen}>
          <summary aria-label="More file actions" title="More file actions"><Icon name="ellipsis" size={14} /></summary>
          <PopupMenu class="note-more-content">
            <button class="popup-menu-item note-more-compact-only" disabled={!canGoBack || freezeEditors} onclick={() => { moreMenuOpen = false; onNavigateBack?.() }}>Back</button>
            <button class="popup-menu-item note-more-compact-only" disabled={!canGoForward || freezeEditors} onclick={() => { moreMenuOpen = false; onNavigateForward?.() }}>Forward</button>
            <div class="popup-menu-divider note-more-compact-only"></div>
            <button class="popup-menu-item note-more-compact-only" disabled={!session.dirty || session.saving || session.conflict || freezeEditors || session.prompt} onclick={() => { moreMenuOpen = false; session.save() }}>Save</button>
            <div class="popup-menu-divider note-more-compact-only"></div>
            <button class="popup-menu-item" disabled={!onRename || freezeEditors || session.prompt} onclick={() => { moreMenuOpen = false; onRename?.() }}>Rename</button>
            <button class="popup-menu-item" disabled title="Not available yet">Copy</button>
          </PopupMenu>
        </details>
      </div>
    {/if}
  </div>
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="text-editor-body" onmousedown={handleHostMousedown}>
    <div class="text-editor-host" hidden={!session.path} bind:this={host}></div>
  </div>
  {#if session.message || session.error || session.historyFailure || session.draftError || session.otherDrafts.length || session.conflict || session.prompt}
    <div class="note-notices">
      {#if session.message && !session.conflict}<p role="status" class="status-notice">{session.message}</p>{/if}
      {#if session.historyFailure && !session.conflict}<HistoryErrorNotice {session} {freezeEditors} />{/if}
      {#if session.error}<p role="alert" class="note-error">{session.error}</p>{/if}
      {#if session.draftError}<p role="alert" class="note-error">{session.draftError}</p>{/if}
      {#if session.otherDrafts.length}
        <EditorDrafts {session} {freezeEditors} label="file" />
      {/if}
      {#if session.conflict}
        <div role="alert" class="note-conflict">
          <span>{session.message || (session.missing ? 'The file is missing or cannot be read.' : 'The file changed outside pynepad.')}</span>
          {#if !session.missing}
            <button disabled={session.saving || freezeEditors || session.prompt} onclick={() => session.loadDisk()}>Load disk version</button>
            {#if session.dirty}<button disabled={session.saving || freezeEditors || session.prompt} onclick={() => { if (window.confirm('Replace the disk version with the editor content?')) void session.save(session.diskVersion) }}>Overwrite with editor version</button>{/if}
          {/if}
          <button disabled={session.saving || freezeEditors || session.prompt} onclick={() => void session.checkExternal()}>Check again</button>
        </div>
      {/if}
      {#if session.prompt}
        <div role="alert" class="note-conflict">You have unsaved changes.
          <button onclick={() => session.resolveClose('save')}>Save</button>
          <button onclick={() => session.resolveClose('discard')}>Discard</button>
          <button onclick={() => session.resolveClose('cancel')}>Cancel</button>
        </div>
      {/if}
    </div>
  {/if}
</section>
