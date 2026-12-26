<script module lang="ts">
  import type {
    AppearanceState,
    BulkCloseState,
    DeletePromptState,
    DocumentEditorHandle,
    DocumentTab,
    MovePromptState,
    NoteSnapshot,
    TreeApi,
    TreeSnapshot,
    WorkspaceAppearance,
  } from './app/bridgeTypes'
  export type {
    AppearanceState,
    BulkCloseState,
    DeletePromptState,
    DocumentEditorHandle,
    DocumentTab,
    MovePromptState,
    NoteSnapshot,
    TreeApi,
    TreeSnapshot,
    WorkspaceAppearance,
  }
</script>

<script lang="ts">
  import { onMount, tick, untrack } from 'svelte'
  import Icon from './components/Icon.svelte'
  import PopupMenu from './components/PopupMenu.svelte'
  import ContextMenu, { type ContextMenuItem } from './components/ContextMenu.svelte'
  import FileTreePanel from './components/FileTreePanel.svelte'
  import CommandSearch from './components/CommandSearch.svelte'
  import PaneTabBar, { type PaneTabEntry } from './components/PaneTabBar.svelte'
  import { DEFAULT_HIGHLIGHT_COLORS, type HighlightColor } from './editor/highlightSyntax'
  import { fileIconFor as classifyFileIcon } from './components/fileIcons'
  import { setFileIconColors } from './components/fileIconColors'
  import NoteEditor from './editor/NoteEditor.svelte'
  import { readNoteFast, readTextFileResultFast } from './app/fastFileRead'
  import TextEditor from './editor/TextEditor.svelte'
  import DraftRecovery from './components/DraftRecovery.svelte'
  import DiffViewer from './components/DiffViewer.svelte'
  import LocalHistory from './components/LocalHistory.svelte'
  import TemplatePicker from './components/TemplatePicker.svelte'
  import OutlinePanel from './components/OutlinePanel.svelte'
  import SettingsView from './components/SettingsView.svelte'
  import InputPrompt, { type InputPromptSpec } from './components/InputPrompt.svelte'
  import TopBar from './components/TopBar.svelte'
  import {
    activateTab,
    activeKeyOfFocusedPane,
    collapseSplit,
    createSplitLayout,
    findTabPane,
    focusPane,
    moveTabToPane,
    openTabInFocusedPane,
    openTabInSplit,
    removeTabs,
    type PaneId,
    type SplitLayoutState,
  } from './app/splitLayout'
  import { layoutFromSession, sessionLayoutFromTabs } from './app/sessionLayout'
  import { fileOpenKind, formatUnopenableFileMessage, isKnownExternalFile, isMarkdownPath, openWorkspaceFile } from './app/fileActions'
  import AppDialogs from './app/AppDialogs.svelte'
  import {
    defaultAppearance,
    defaultEditorPreferences,
    defaultMarkdownAppearance,
    isThemeId,
    markdownColorVarMap,
    normalizeAppearance,
    pageWidthPresets,
    toCssFontStack,
  } from './app/appearance'
  import {
    executeWorkspaceMove,
    isPathUnderMove,
    normalizeNotePathKey,
    parentDirectories,
    rebaseMovedPath,
  } from './app/fileOps'
  import {
    buildFileContextItems,
    buildFolderContextItems,
    buildPaletteCommands,
    buildTabContextItems,
    buildTreeEmptyContextItems,
    isProtectedPath,
  } from './app/menus'
  import { formatShortcutDisplay, matchesShortcut, resolveShortcuts } from './app/shortcuts'
  import { formatTemplateDate, interpolateTemplate, validateTemplateDateFormat } from './app/templates'
  import { resolvePalettePrefixes, type PaletteCommand } from './app/paletteModes'
  import type {
    AppearanceFonts,
    AppearancePatch,
    ContentSearchCaseMode,
    ContentSearchResponse,
    DeletionMode,
    DocumentInfo,
    DocumentKind,
    EditorLocation,
    EditorPreferences,
    EditorStatus,
    EditorViewSettings,
    FlatOutlineHeading,
    IndexStatus,
    LinkResult,
    LinkUpdateScope,
    LoadedFileSnapshot,
    MetadataFacetsResult,
    MetadataQueryResult,
    NoteMode,
    RecoveryDraft,
    ReplaceApplyResponse,
    ReplacePreviewResponse,
    ReplaceTarget,
    SearchSnapshot,
    SupportedDeletionMode,
    SurfaceMode,
    TextFileReadResult,
    ThemeId,
  } from './sharedTypes'
  import type { LocalHistorySnapshot } from './app/bridgeTypes'
  import type { WorkspaceSession } from './app/sessionLayout'
  import type { DirectorySnapshot, SortMode, TreeContextTarget } from './components/FileTreePanel.svelte'


  let ready = $state(false)
  let message = $state('Waiting for backend...')
  let workspaces = $state<string[]>([])
  let workspacesLoaded = $state(false)
  let previousWorkspacePath = $state('')
  let workspaceListBusy = $state(false)
  type WorkspaceNoticeKind = 'info' | 'progress' | 'warning' | 'error'
  let workspaceNotice = $state<{ text: string; kind: WorkspaceNoticeKind } | null>(null)
  function setWorkspaceMessage(text: string, kind: WorkspaceNoticeKind = 'error') {
    workspaceNotice = text ? { text, kind } : null
  }
  function clearWorkspaceMessage() {
    workspaceNotice = null
  }
  // Keep progress visible until the operation finishes; completed notices expire.
  $effect(() => {
    const current = workspaceNotice
    if (!current || current.kind === 'progress') return
    const timer = window.setTimeout(() => {
      if (workspaceNotice === current) workspaceNotice = null
    }, current.kind === 'info' ? 5000 : 12000)
    return () => window.clearTimeout(timer)
  })
  let blockedExtensions = $state('')
  let blockedMessage = $state('')
  let blockedSaving = $state(false)
  let blockedPendingCount = 0
  let blockedSaveQueue: Promise<boolean> = Promise.resolve(true)
  let editorPreferences = $state<EditorPreferences>(defaultEditorPreferences)
  let editorPreferencesLoaded = $state(false)
  let debugEnabled = $state(false)
  let debugSaving = $state(false)
  let debugMessage = $state('')
  let shortcutOverrides = $state<Record<string, string>>({})
  let shortcutsSaving = $state(false)
  let shortcutsMessage = $state('')
  let effectiveShortcuts = $derived(resolveShortcuts(shortcutOverrides))
  let palettePrefixOverrides = $state<Record<string, string>>({})
  let palettePrefixesSaving = $state(false)
  let palettePrefixesMessage = $state('')
  let palettePrefixesError = $state(false)
  let effectivePalettePrefixes = $derived(resolvePalettePrefixes(palettePrefixOverrides))
  let zoomPercent = $state(100)
  let tabSize = $state(4)
  let selectionToolbar = $state<{ mode: 'off' | 'auto' | 'context'; delay: number }>({ mode: 'off', delay: 500 })
  let selectionToolbarSaving = $state(false)
  let selectionToolbarMessage = $state('')
  let highlightColors = $state<HighlightColor[]>(DEFAULT_HIGHLIGHT_COLORS.map((item) => ({ ...item })))
  let highlightColorsSaving = $state(false)
  let highlightColorsMessage = $state('')
  let tabSizeSaving = $state(false)
  let tabSizeMessage = $state('')
  let editorPreferenceSaving = $state<Partial<Record<keyof EditorPreferences, boolean>>>({})
  let settingsMessage = $state('')
  let loadingWorkspace = $state(false)
  let selectedWorkspace = $state<string | null>(null)
  let workspaceId = $state<string | null>(null)
  let workspaceMediaUrl = $state('')
  let workspaceFileReadUrl = $state('')
  let appearance = $state<AppearanceState>(defaultAppearance)
  let committedAppearance: AppearanceState = defaultAppearance
  let pendingAppearancePatches: { id: string; patch: AppearancePatch }[] = []
  let appearanceSaveQueue: Promise<void> = Promise.resolve()
  let viewMenuOpen = $state(false)
  let editorViewSettings = $state<Record<DocumentKind, EditorViewSettings>>({
    markdown: { lineNumbers: false, wordWrap: true },
    text: { lineNumbers: true, wordWrap: false },
  })
  let unopenableFile = $state<{ path: string; message: string } | null>(null)
  let contextMenu = $state<{
    x: number
    y: number
    label: string
    items: ContextMenuItem[]
    trigger: HTMLElement | null
  } | null>(null)
  let appearanceSaving = $state(false)
  let settingsOpen = $state(false)
  let filePanelOpen = $state(true)
  let outlineOpen = $state(true)
  let tabOutlines = $state<Record<string, FlatOutlineHeading[]>>({})
  let indexRevision = $state(0)
  let indexStatus = $state<IndexStatus>({ state: 'scanning', processed: 0, total: null, error: null })
  let backlinks = $state<LinkResult[]>([])
  let outgoingLinks = $state<LinkResult[]>([])
  let unresolvedLinks = $state<LinkResult[]>([])
  let backlinksForPath: string | null = null
  let lastLinksWorkspaceId: string | null = null
  let unresolvedLoadedForWorkspace: string | null = null
  let unresolvedLoadedForRevision = -1
  let unresolvedInFlightKey: string | null = null
  let backlinksLoading = $state(false)
  let unresolvedLoading = $state(false)
  let backlinksError = $state('')
  let outgoingError = $state('')
  let unresolvedError = $state('')
  let backlinkRequestToken = 0
  let unresolvedRequestToken = 0

  function resetUnresolvedLinks() {
    unresolvedRequestToken += 1
    unresolvedLinks = []
    unresolvedLoading = false
    unresolvedError = ''
    unresolvedLoadedForWorkspace = null
    unresolvedLoadedForRevision = -1
    unresolvedInFlightKey = null
  }
  let workspacePicker: HTMLDetailsElement | undefined = $state()
  let commandSearch: CommandSearch | undefined = $state()
  let noteTabs = $state<DocumentTab[]>([])
  let splitLayout = $state<SplitLayoutState>(createSplitLayout())
  let splitRatio = $state(0.5)
  let splitDragging = $state(false)
  let splitHostEl = $state<HTMLDivElement | null>(null)
  let activeTabKey = $derived(activeKeyOfFocusedPane(splitLayout))
  let splitOpen = $derived(splitLayout.splitOpen)
  let focusedPane = $derived(splitLayout.focusedPane)
  let settingsTabOpen = $state(false)
  let diffPayload = $state<{
    title: string
    beforeLabel: string
    afterLabel: string
    beforeText: string
    afterText: string
  } | null>(null)
  let diffReturnFocus: HTMLElement | null = null
  let localHistoryPayload = $state<{
    token: number
    tabKey: string
    editor: DocumentEditorHandle
    workspaceId: string
    path: string
    editorVersion: string
    currentText: string
  } | null>(null)
  let localHistoryGeneration = 0
  let localHistoryReturnFocus: HTMLElement | null = null
  let tabStatuses = $state<Record<string, EditorStatus>>({})
  let documentInfo = $state<Record<string, DocumentInfo>>({})
  let activeDocumentInfo = $derived(activeTabKey ? documentInfo[activeTabKey] : undefined)
  let editors: Record<string, DocumentEditorHandle | undefined> = {}
  let mountedTabKeys = $state<Set<string>>(new Set())
  const pendingInitialSnapshots = new Map<string, LoadedFileSnapshot>()
  function markTabMounted(key: string) {
    if (mountedTabKeys.has(key)) return
    const next = new Set(mountedTabKeys)
    next.add(key)
    mountedTabKeys = next
  }
  $effect(() => {
    const validKeys = new Set(noteTabs.map((tab) => tab.key))
    const current = untrack(() => mountedTabKeys)
    let changed = false
    const next = new Set<string>()
    for (const key of current) {
      if (validKeys.has(key)) next.add(key)
      else changed = true
    }
    for (const tab of noteTabs) {
      if (isTabVisible(tab.key) && !next.has(tab.key)) {
        next.add(tab.key)
        changed = true
      }
    }
    if (changed) mountedTabKeys = next
  })
  function takeInitialSnapshot(key: string): LoadedFileSnapshot | undefined {
    const snapshot = pendingInitialSnapshots.get(key)
    pendingInitialSnapshots.delete(key)
    return snapshot
  }
  let bulkClose = $state<{ paths: string[]; error: string; busy: boolean; cancelable: boolean } | null>(null)
  let bulkCloseChoice: ((choice: 'save' | 'discard' | 'cancel') => void) | undefined
  let bulkCancelRequested = false
  let movePrompt = $state<{ paths: string[]; error: string; busy: boolean } | null>(null)
  let movePromptChoice: ((choice: 'save' | 'cancel') => void) | undefined
  let nextTabId = 0
  let deferredExternalCheck = false
  let tabMutationQueue: Promise<void> = Promise.resolve()
  let sessionSaveQueue: Promise<void> = Promise.resolve()
  let sessionPersistencePaused = $state(false)
  let sessionReadyWorkspaceId = $state<string | null>(null)
  let tabsLocked = $state(false)
  let closeRequestActive = false
  let activeTab = $derived(noteTabs.find((tab) => tab.key === activeTabKey) ?? null)
  let selectedNote = $derived(activeTab?.path ?? null)
  let activeFileKey = $derived(activeTab ? notePathKey(activeTab.path) : null)
  let activeDocumentKind = $derived<DocumentKind | null>(activeTab?.kind ?? null)
  let activeViewSettings = $derived(activeDocumentKind ? editorViewSettings[activeDocumentKind] : null)
  function workspaceLabel(path: string): string { return path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path }
  let workspaceName = $derived(selectedWorkspace ? workspaceLabel(selectedWorkspace) : '')
  let navHistory = $state<string[]>([])
  let navIndex = $state(-1)
  let canGoBack = $derived(navIndex > 0)
  let canGoForward = $derived(navIndex >= 0 && navIndex < navHistory.length - 1)
  let openTabs = $derived(noteTabs.length > 0)
  function isTabVisible(key: string): boolean {
    return splitLayout.panes.left.activeKey === key
      || (splitLayout.splitOpen && splitLayout.panes.right.activeKey === key)
  }
  function paneEntries(pane: PaneId): PaneTabEntry[] {
    const byKey = new Map(noteTabs.map((tab) => [tab.key, tab]))
    const entries: PaneTabEntry[] = []
    for (const key of splitLayout.panes[pane].tabKeys) {
      const tab = byKey.get(key)
      if (!tab) continue
      const title = tab.path.split(/[\\/]/).pop() ?? tab.path
      entries.push({
        kind: 'document',
        key: tab.key,
        path: tab.path,
        title,
        icon: fileIconFor(title),
        status: tabStatuses[tab.key],
      })
    }
    return entries
  }
  let leftPaneTabs = $derived(paneEntries('left'))
  let rightPaneTabs = $derived(splitOpen ? paneEntries('right') : [])
  function paneActiveKind(pane: PaneId): 'markdown' | 'text' | null {
    const key = splitLayout.panes[pane].activeKey
    if (!key) return null
    const tab = noteTabs.find((item) => item.key === key)
    if (!tab) return null
    return isMarkdownPath(tab.path) ? 'markdown' : 'text'
  }
  let leftActiveKind = $derived(paneActiveKind('left'))
  let rightActiveKind = $derived(splitOpen ? paneActiveKind('right') : null)
  let activeMarkdownKey = $derived(activeTab?.kind === 'markdown' ? activeTab.key : null)
  let activeMarkdownPath = $derived(activeTab?.kind === 'markdown' ? activeTab.path : null)
  let activeOutline = $derived(activeMarkdownKey ? tabOutlines[activeMarkdownKey] : undefined)
  let showRightPanel = $derived(activeTab?.kind === 'markdown' && outlineOpen)
  let filesWidth = $state(264)
  let contentsWidth = $state(224)
  let layoutWidth = $state(0)
  const activityWidth = 44
  const layoutChromeGap = 6
  const layoutHorizontalPadding = 14
  const minimumEditorWidth = 300
  const minimumSplitEditorWidth = 368
  const minimumFilesWidth = 180
  const minimumContentsWidth = 160
  let effectiveMinimumEditorWidth = $derived(splitOpen ? minimumSplitEditorWidth : minimumEditorWidth)
  let layoutChromeOverhead = $derived(
    activityWidth
    + layoutHorizontalPadding
    + (1 + (filePanelOpen ? 1 : 0) + (showRightPanel ? 1 : 0)) * layoutChromeGap,
  )
  // Preserve the chosen widths while the available space temporarily constrains the panels.
  let panelWidths = $derived.by(() => {
    if (layoutWidth <= 720) return { files: filesWidth, contents: contentsWidth }
    const available = Math.max(0, layoutWidth - layoutChromeOverhead - effectiveMinimumEditorWidth)
    const files = filePanelOpen
      ? Math.max(0, Math.min(filesWidth, available - (showRightPanel ? minimumContentsWidth : 0)))
      : 0
    const contents = showRightPanel ? Math.max(0, Math.min(contentsWidth, available - files)) : 0
    return { files, contents }
  })

  function resizePanel(side: 'left' | 'right', width: number) {
    const available = Math.max(0, layoutWidth - layoutChromeOverhead - effectiveMinimumEditorWidth)
    if (side === 'left') {
      filesWidth = Math.max(minimumFilesWidth, Math.min(width, available - panelWidths.contents))
    } else {
      contentsWidth = Math.max(minimumContentsWidth, Math.min(width, available - panelWidths.files))
    }
  }
  let latestRevision = -1
  let sortMode = $state<SortMode>('alphabetic')
  let directories = $state.raw<Record<string, DirectorySnapshot>>({})
  let expandedFolders = $state<string[]>([])
  let creationFolder = $state('')
  let creationFolderInput = $state('.')
  let folderSettingsMessage = $state('')
  let attachmentFolder = $state('.attachments')
  let attachmentFolderInput = $state('.attachments')
  let attachmentFolderSaving = $state(false)
  let attachmentFolderMessage = $state('')
  let defaultNoteMode = $state<NoteMode>('live')
  let defaultNoteModeSaving = $state(false)
  let defaultNoteModeError = $state('')
  let templatesFolder = $state<string | null>(null)
  let templateDateFormat = $state('YYYY-MM-DD')
  let templateTimeFormat = $state('HH:mm')
  let templateSettingsSaving = $state(false)
  let templateSettingsMessage = $state('')
  let templatePicker = $state<{
    token: number
    workspaceId: string
    tabKey: string
    folder: string
    files: string[]
    loading: boolean
    error: string
  } | null>(null)
  let templatePickerGeneration = 0
  let deletionMode = $state<DeletionMode>('recycle_bin')
  let deletionModeSaving = $state(false)
  let deletionModeMessage = $state('')
  let deletePrompt = $state<{ path: string; isDirectory: boolean; mode: SupportedDeletionMode; dirtyPaths: string[]; busy: boolean } | null>(null)
  let deletePromptChoice: ((choice: 'confirm' | 'cancel') => void) | undefined
  let creating = $state(false)
  let moving = $state(false)
  let inputPrompt = $state<InputPromptSpec | null>(null)
  let inputPromptResolve: ((value: string | null) => void) | undefined
  let modalOpen = $derived(Boolean(bulkClose || movePrompt || deletePrompt || inputPrompt || settingsTabOpen || diffPayload || localHistoryPayload || templatePicker))
  $effect(() => {
    if (moving || modalOpen) commandSearch?.close()
  })
  let automaticLinkUpdate = $state(true)
  let automaticLinkUpdateSaving = $state(false)
  let linkUpdateScope = $state<LinkUpdateScope>('skip_hidden')
  let linkUpdateScopeSaving = $state(false)
  let linkUpdateMessage = $state('')
  let watcherError = $state<string | null>(null)
  $effect(() => {
    document.documentElement.dataset.theme = appearance.theme
    setFileIconColors(document.documentElement)
  })
  $effect(() => {
    const root = document.documentElement
    root.dataset.surface = appearance.surface_mode
    root.style.setProperty('--page-width', appearance.page_width)
    root.style.setProperty('--font-ui', toCssFontStack('ui', appearance.fonts.ui))
    root.style.setProperty('--font-body', toCssFontStack('body', appearance.fonts.body))
    root.style.setProperty('--font-mono', toCssFontStack('monospace', appearance.fonts.monospace))
    root.style.setProperty('--font-size-ui', `${appearance.font_sizes.ui}px`)
    root.style.setProperty('--font-size-body', `${appearance.font_sizes.body}px`)
    root.style.setProperty('--font-size-mono', `${appearance.font_sizes.monospace}px`)
    root.style.setProperty('--font-weight-ui', String(appearance.font_weights.ui))
    root.style.setProperty('--font-weight-body', String(appearance.font_weights.body))
    root.style.setProperty('--font-weight-mono', String(appearance.font_weights.monospace))

    const activeOverrides = appearance.theme_overrides[appearance.theme] ?? {}
    for (const [role, cssVar] of markdownColorVarMap) {
      const value = activeOverrides[role]
      if (typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value)) {
        root.style.setProperty(cssVar, value)
      } else {
        root.style.removeProperty(cssVar)
      }
    }

    const md = appearance.markdown
    if (md.heading_font && md.heading_font.length > 0) {
      root.style.setProperty('--md-heading-font', toCssFontStack('body', md.heading_font))
    } else {
      root.style.removeProperty('--md-heading-font')
    }
    if (md.heading_weight !== null) {
      root.style.setProperty('--md-heading-weight', String(md.heading_weight))
    } else {
      root.style.removeProperty('--md-heading-weight')
    }
    root.style.setProperty('--md-heading-style', md.heading_italic ? 'italic' : 'normal')
    if (md.blockquote_weight !== null) {
      root.style.setProperty('--md-blockquote-weight', String(md.blockquote_weight))
    } else {
      root.style.removeProperty('--md-blockquote-weight')
    }
    root.style.setProperty('--md-blockquote-style', md.blockquote_italic ? 'italic' : 'normal')
    root.style.setProperty(
      '--md-table-stripe-bg',
      md.table_striped ? 'color-mix(in srgb, var(--ink) 4.5%, transparent)' : 'transparent',
    )
    root.style.setProperty(
      '--md-frontmatter-font',
      md.frontmatter_font === 'body'
        ? 'var(--font-body)'
        : md.frontmatter_font === 'mono'
          ? 'var(--font-mono)'
          : 'var(--font-ui)',
    )
  })

  function applySnapshot(snapshot: TreeSnapshot) {
    if (snapshot.workspace_id !== workspaceId || snapshot.revision < latestRevision) return
    latestRevision = snapshot.revision
    directories = Object.fromEntries(snapshot.directories.map((directory) => [directory.path, directory]))
    watcherError = snapshot.watcher_error
  }

  async function syncTree(): Promise<boolean> {
    const api = window.pywebview?.api
    const id = workspaceId
    if (!api || !id) return false
    try { applySnapshot(await api.get_tree(id)); return true }
    catch (error) { if (id === workspaceId) console.error(error); return false }
  }

  onMount(() => {
    let subscribedState: EventTarget | undefined
    function handleStateChange(event: Event) {
      const detail = (event as CustomEvent<{ key: string }>).detail
      if (detail?.key === 'file_tree_revision') { void syncTree(); scheduleNoteChecks() }
      if (detail?.key === 'note_revision') scheduleNoteChecks()
      if (detail?.key === 'index_revision') indexRevision += 1
      if (detail?.key === 'zoom_revision') {
        void window.pywebview?.api?.get_zoom?.().then((val) => {
          if (typeof val === 'number') zoomPercent = val
        }).catch(() => {})
      }
      if (detail?.key === 'close_request') void closeWindow()
    }
    async function closeWindow() {
      if (moving || closeRequestActive || tabsLocked) return
      closeRequestActive = true
      try {
        await serializeTabAction(async () => {
          const id = workspaceId
          const session = id ? sessionLayoutFromTabs(noteTabs, splitLayout, splitRatio) : null
          sessionPersistencePaused = true
          let closed = false
          try {
            closed = await closeAllTabsInMutation()
            if (!closed) return
            if (id && session) await writeSessionSnapshot(id, session)
            try {
              await window.pywebview?.api?.finish_close()
            } catch (error) {
              if (id) sessionReadyWorkspaceId = null
              sessionPersistencePaused = false
              setWorkspaceMessage('Could not close the application.', 'warning')
              console.error(error)
            }
          } finally {
            if (!closed) sessionPersistencePaused = false
          }
        })
      } catch (error) {
        sessionPersistencePaused = false
        setWorkspaceMessage('Could not close the application.', 'warning')
        console.error(error)
      } finally {
        closeRequestActive = false
      }
    }
    function updateBridgeStatus() {
      const webview = window.pywebview
      if (!ready && webview?.api && webview.state) {
        subscribedState = webview.state
        subscribedState.addEventListener('change', handleStateChange)
        ready = true
        message = 'Backend connected.'
        void loadWorkspaces()
        void syncTree()
      }
    }
    function onFocus() { void refreshTree(null); scheduleNoteChecks() }
    function onKeydown(event: KeyboardEvent) {
      if (event.target instanceof Element && event.target.closest('[data-shortcut-recorder]')) return
      if ((event.ctrlKey || event.metaKey) && !event.altKey) {
        if (event.key === '+' || event.code === 'NumpadAdd' || (!event.shiftKey && event.key === '=')) {
          event.preventDefault()
          void handleZoomIn()
          return
        }
        if (!event.shiftKey && (event.key === '-' || event.code === 'NumpadSubtract')) {
          event.preventDefault()
          void handleZoomOut()
          return
        }
        if (!event.shiftKey && (event.key === '0' || event.code === 'Numpad0')) {
          event.preventDefault()
          void handleResetZoom()
          return
        }
      }
      if (event.key === 'Escape' && settingsTabOpen && !event.defaultPrevented) {
        if (bulkClose || movePrompt || deletePrompt || inputPrompt) return
        if (document.querySelector('.settings-modal details.setting-select[open]')) return
        event.preventDefault()
        closeSettingsTab()
        return
      }
      if (matchesShortcut(event, effectiveShortcuts.open_settings)) {
        if (!event.repeat && !(bulkClose || movePrompt || deletePrompt || inputPrompt) && (!modalOpen || settingsTabOpen)) {
          event.preventDefault()
          if (settingsTabOpen) closeSettingsTab()
          else openSettingsTab()
        }
        return
      }
      if (matchesShortcut(event, effectiveShortcuts.navigate_back)) {
        if (!modalOpen && !moving && !tabsLocked && canGoBack) {
          event.preventDefault()
          void navigateBack()
        }
        return
      }
      if (matchesShortcut(event, effectiveShortcuts.navigate_forward)) {
        if (!modalOpen && !moving && !tabsLocked && canGoForward) {
          event.preventDefault()
          void navigateForward()
        }
        return
      }
      if (matchesShortcut(event, effectiveShortcuts.toggle_read_mode)) {
        if (!event.repeat && !modalOpen && !moving && !tabsLocked && activeTab?.kind === 'markdown') {
          event.preventDefault()
          editors[activeTab.key]?.toggleReadMode?.()
        }
        return
      }
      if (matchesShortcut(event, effectiveShortcuts.toggle_source_live)) {
        if (!event.repeat && !modalOpen && !moving && !tabsLocked && activeTab?.kind === 'markdown') {
          event.preventDefault()
          editors[activeTab.key]?.toggleSourceLiveMode?.()
        }
        return
      }
      if (matchesShortcut(event, effectiveShortcuts.toggle_files_panel)) {
        if (!event.repeat && !modalOpen) {
          event.preventDefault()
          toggleFilePanel()
        }
        return
      }
      if (matchesShortcut(event, effectiveShortcuts.toggle_outline_panel)) {
        if (!event.repeat && !modalOpen) {
          event.preventDefault()
          toggleOutlinePanel()
        }
        return
      }
      if (matchesShortcut(event, effectiveShortcuts.command_palette)) {
        if (!event.repeat && !modalOpen && !moving && !tabsLocked) {
          event.preventDefault()
          handleOpenCommandPalette()
        }
        return
      }
      if (matchesShortcut(event, effectiveShortcuts.search)) {
        event.preventDefault()
        if (tabsLocked || moving || modalOpen) return
        handleOpenSearch()
        return
      }
      if (matchesShortcut(event, effectiveShortcuts.close_tab)) {
        if (!event.repeat && !modalOpen && !moving && !tabsLocked && activeTabKey) {
          event.preventDefault()
          void closeNoteTab(activeTabKey)
        }
        return
      }
      if (matchesShortcut(event, effectiveShortcuts.new_note)) {
        if (!event.repeat && !modalOpen && !moving && !creating && !tabsLocked && workspaceId) {
          event.preventDefault()
          void createEntry('note')
        }
        return
      }
      if (matchesShortcut(event, effectiveShortcuts.insert_template)) {
        if (!event.repeat && !modalOpen && !moving && !tabsLocked && activeTab?.kind === 'markdown') {
          event.preventDefault()
          void openTemplatePicker()
        }
        return
      }
      if (matchesShortcut(event, effectiveShortcuts.insert_current_date)) {
        if (!event.repeat && !modalOpen && !moving && !tabsLocked && activeTab?.kind === 'markdown') {
          event.preventDefault()
          insertCurrentTemplateValue('date')
        }
        return
      }
      if (matchesShortcut(event, effectiveShortcuts.insert_current_time)) {
        if (!event.repeat && !modalOpen && !moving && !tabsLocked && activeTab?.kind === 'markdown') {
          event.preventDefault()
          insertCurrentTemplateValue('time')
        }
        return
      }
      if (!matchesShortcut(event, effectiveShortcuts.save)) return
      const instance = activeTabKey ? editors[activeTabKey] : undefined
      if (!instance) return
      event.preventDefault()
      if (tabsLocked) return
      if (!instance.closeStatus().dirty) {
        void instance.checkExternalNow()
        return
      }
      void instance.save()
    }
    function beforeUnload(event: BeforeUnloadEvent) {
      if (!noteTabs.some((tab) => editors[tab.key]?.hasUnsavedWork())) return
      event.preventDefault()
      event.returnValue = ''
    }
    function onCaptureKeydown(event: KeyboardEvent) {
      if (event.target instanceof Element && event.target.closest('[data-shortcut-recorder]')) return
      if (modalOpen || moving || tabsLocked) return
      if (matchesShortcut(event, effectiveShortcuts.content_search)) {
        event.preventDefault()
        event.stopPropagation()
        handleOpenSearch('content')
        return
      }
      if (matchesShortcut(event, effectiveShortcuts.content_replace)) {
        event.preventDefault()
        event.stopPropagation()
        handleOpenSearch('content', { replace: true })
      }
    }
    window.addEventListener('pywebviewready', updateBridgeStatus)
    window.addEventListener('focus', onFocus)
    window.addEventListener('keydown', onCaptureKeydown, true)
    window.addEventListener('keydown', onKeydown)
    window.addEventListener('beforeunload', beforeUnload)
    updateBridgeStatus()
    return () => {
      window.removeEventListener('pywebviewready', updateBridgeStatus)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('keydown', onCaptureKeydown, true)
      window.removeEventListener('keydown', onKeydown)
      window.removeEventListener('beforeunload', beforeUnload)
      subscribedState?.removeEventListener('change', handleStateChange)
    }
  })

  async function ping() {
    try { message = await window.pywebview?.api?.ping() ?? message }
    catch (error) { message = 'Could not connect to the backend.'; console.error(error) }
  }
  async function loadWorkspaces() {
    const api = window.pywebview?.api
    if (!api) return
    try {
      const settings = await api.get_settings()
      workspaces = settings.workspaces
      blockedExtensions = (settings.blocked_extensions ?? []).join(', ')
      editorPreferences = settings.editor ?? defaultEditorPreferences
      debugEnabled = settings.debug ?? false
      shortcutOverrides = settings.shortcuts ?? {}
      palettePrefixOverrides = settings.palette_prefixes ?? {}
      zoomPercent = typeof settings.zoom === 'number' ? settings.zoom : 100
      tabSize = typeof settings.tab_size === 'number' ? settings.tab_size : 4
      selectionToolbar = settings.selection_toolbar ?? { mode: 'off', delay: 500 }
      highlightColors = Array.isArray(settings.highlight_colors) && settings.highlight_colors.length > 0
        ? settings.highlight_colors
        : DEFAULT_HIGHLIGHT_COLORS.map((item) => ({ ...item }))
      editorPreferencesLoaded = true
      workspacesLoaded = true
    }
    catch (error) { setWorkspaceMessage('Could not load workspaces.'); console.error(error) }
  }

  async function handleZoomIn() {
    const api = window.pywebview?.api
    if (!api?.zoom_in) return
    try {
      const next = await api.zoom_in()
      if (typeof next === 'number') zoomPercent = next
    } catch (error) { console.error(error) }
  }

  async function handleZoomOut() {
    const api = window.pywebview?.api
    if (!api?.zoom_out) return
    try {
      const next = await api.zoom_out()
      if (typeof next === 'number') zoomPercent = next
    } catch (error) { console.error(error) }
  }

  async function handleResetZoom() {
    const api = window.pywebview?.api
    if (!api?.reset_zoom) return
    try {
      const next = await api.reset_zoom()
      if (typeof next === 'number') zoomPercent = next
    } catch (error) { console.error(error) }
  }

  async function updateSelectionToolbar(next: { mode: 'off' | 'auto' | 'context'; delay: number }) {
    const api = window.pywebview?.api
    if (!api?.set_selection_toolbar || selectionToolbarSaving) return
    selectionToolbarSaving = true
    selectionToolbarMessage = ''
    try { selectionToolbar = await api.set_selection_toolbar(next.mode, next.delay) }
    catch (error) { selectionToolbarMessage = 'Could not save selection toolbar settings.'; console.error(error) }
    finally { selectionToolbarSaving = false }
  }

  async function updateHighlightColors(next: HighlightColor[]) {
    const api = window.pywebview?.api
    if (!api?.set_highlight_colors || highlightColorsSaving) return
    highlightColorsSaving = true
    highlightColorsMessage = ''
    try { highlightColors = await api.set_highlight_colors(next) }
    catch (error) {
      highlightColorsMessage = error instanceof Error ? error.message : 'Could not save highlight colors.'
      console.error(error)
    } finally { highlightColorsSaving = false }
  }

  async function updateTabSize(nextSize: number) {
    const clamped = Math.max(2, Math.min(8, Math.round(nextSize)))
    const api = window.pywebview?.api
    if (!api?.set_tab_size) {
      tabSize = clamped
      return
    }
    if (tabSizeSaving) return
    tabSizeSaving = true
    tabSizeMessage = ''
    try {
      const saved = await api.set_tab_size(clamped)
      tabSize = typeof saved === 'number' ? saved : clamped
    } catch (error) {
      tabSizeMessage = 'Could not save tab size.'
      console.error(error)
    } finally {
      tabSizeSaving = false
    }
  }

  async function updateShortcuts(nextOverrides: Record<string, string>) {
    const api = window.pywebview?.api
    if (!api?.set_shortcuts || shortcutsSaving) return
    shortcutsSaving = true
    shortcutsMessage = ''
    try {
      const saved = await api.set_shortcuts(nextOverrides)
      shortcutOverrides = saved ?? nextOverrides
      shortcutsMessage = 'Shortcuts saved.'
    } catch (error) {
      shortcutsMessage = 'Could not save keyboard shortcuts.'
      console.error(error)
    } finally {
      shortcutsSaving = false
    }
  }

  async function updatePalettePrefixes(nextOverrides: Record<string, string>) {
    const api = window.pywebview?.api
    if (!api?.set_palette_prefixes || palettePrefixesSaving) return
    palettePrefixesSaving = true
    palettePrefixesMessage = ''
    palettePrefixesError = false
    try {
      const saved = await api.set_palette_prefixes(nextOverrides)
      palettePrefixOverrides = saved ?? nextOverrides
      palettePrefixesMessage = 'Search prefixes saved.'
      palettePrefixesError = false
    } catch (error) {
      palettePrefixesError = true
      palettePrefixesMessage = error instanceof Error && error.message ? error.message : 'Could not save search prefixes.'
      console.error(error)
    } finally {
      palettePrefixesSaving = false
    }
  }

  async function manageWorkspace(action: 'add' | 'remove' | 'relocate', path = '') {
    const api = window.pywebview?.api
    if (!api || workspaceListBusy || loadingWorkspace || moving || appearanceSaving || deletionModeSaving) return
    const isActive = Boolean(selectedWorkspace && notePathKey(path) === notePathKey(selectedWorkspace))
    if (action === 'remove' && !window.confirm('Remove this workspace from the list? Its files will not be deleted.')) return
    if (action === 'relocate' && isActive) {
      setWorkspaceMessage('Switch workspaces before changing this workspace path.', 'warning')
      return
    }
    workspaceListBusy = true
    try {
      if (action === 'remove') {
        workspaces = await api.remove_workspace(path)
        setWorkspaceMessage(
          isActive
            ? 'Removed from saved workspaces. It will stay open until you switch workspaces.'
            : 'Workspace removed from the list.',
          'info',
        )
      } else {
        const selected = await api.choose_workspace_directory()
        if (!selected) return
        workspaces = action === 'add'
          ? await api.add_workspace(selected)
          : await api.relocate_workspace(path, selected)
        if (action === 'relocate') previousWorkspacePath = path
        setWorkspaceMessage(action === 'add' ? 'Workspace added.' : 'Path updated. Previous drafts and history are available separately in Settings → Workspaces.', 'info')
      }
    } catch (error) {
      setWorkspaceMessage(`Could not update workspaces: ${String(error)}`, 'error')
    } finally { workspaceListBusy = false }
  }

  async function setDebug(input: HTMLInputElement) {
    const api = window.pywebview?.api
    if (!api || debugSaving) return
    const enabled = input.checked
    debugSaving = true
    debugMessage = ''
    try {
      await api.set_debug(enabled)
      debugEnabled = enabled
      debugMessage = 'Restart the application to apply this change.'
    } catch (error) {
      input.checked = debugEnabled
      debugMessage = 'Could not save debug settings.'
      console.error(error)
    } finally { debugSaving = false }
  }

  function serializeTabAction<T>(action: () => Promise<T>): Promise<T> {
    const pending = tabMutationQueue.then(action, action)
    tabMutationQueue = pending.then(() => undefined, () => undefined)
    return pending
  }

  function notePathKey(path: string): string {
    const normalized = path.replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/^(?:\.\/)+/, '')
    const windows = /^win/i.test(navigator.platform || '') || /windows/i.test(navigator.userAgent)
    return windows ? normalized.toLowerCase() : normalized
  }

  async function updateOpenNotes(tabs: DocumentTab[], id = workspaceId): Promise<boolean> {
    const api = window.pywebview?.api
    const register = api?.set_open_files ?? api?.set_open_notes
    if (!api || !id || !register) return true
    try {
      await register.call(api, id, tabs.map((tab) => tab.path))
      return true
    } catch (error) {
      setWorkspaceMessage('Could not update the open file list.')
      console.error(error)
      return false
    }
  }

  function queueSessionSave(id: string, session: WorkspaceSession): Promise<void> {
    const api = window.pywebview?.api
    const saveSession = api?.save_session
    if (!api || !saveSession) return Promise.resolve()
    const save = () => saveSession.call(api, id, session)
    const pending = sessionSaveQueue.then(save)
    sessionSaveQueue = pending.then(() => undefined, () => undefined)
    return pending
  }

  async function writeSessionSnapshot(id: string, session: WorkspaceSession): Promise<void> {
    if (id !== sessionReadyWorkspaceId || !window.pywebview?.api?.save_session) return
    try {
      await queueSessionSave(id, session)
    } catch (error) {
      if (id === workspaceId) setWorkspaceMessage('Could not save the workspace session layout.', 'warning')
      console.error(error)
    }
  }

  $effect(() => {
    const id = workspaceId
    if (!id || id !== sessionReadyWorkspaceId || sessionPersistencePaused) return
    if (!window.pywebview?.api?.save_session) return
    const session = sessionLayoutFromTabs(noteTabs, splitLayout, splitRatio)
    const timer = window.setTimeout(() => {
      void writeSessionSnapshot(id, session)
    }, 350)
    return () => window.clearTimeout(timer)
  })

  function toggleEditorViewSetting(setting: keyof EditorViewSettings) {
    if (!activeDocumentKind) return
    editorViewSettings = {
      ...editorViewSettings,
      [activeDocumentKind]: {
        ...editorViewSettings[activeDocumentKind],
        [setting]: !editorViewSettings[activeDocumentKind][setting],
      },
    }
    viewMenuOpen = false
  }

  function updateTabOutline(key: string, headings: FlatOutlineHeading[]) {
    tabOutlines = { ...tabOutlines, [key]: headings }
  }

  function toggleOutlinePanel() {
    outlineOpen = !outlineOpen
  }

  function jumpToHeading(id: string) {
    if (!activeMarkdownKey) return
    editors[activeMarkdownKey]?.jumpToHeading?.(id)
  }

  $effect(() => {
    const id = workspaceId
    const notePath = activeMarkdownPath
    const _revision = indexRevision
    const token = ++backlinkRequestToken
    const api = window.pywebview?.api
    if (id !== lastLinksWorkspaceId) {
      lastLinksWorkspaceId = id
      resetUnresolvedLinks()
    }
    if (notePath !== backlinksForPath) {
      backlinks = []
      outgoingLinks = []
      backlinksForPath = null
    }
    backlinksError = ''
    outgoingError = ''
    if (!id || !api?.get_index_status) {
      indexStatus = { state: 'ready', processed: 0, total: 0, error: null }
      backlinks = []
      outgoingLinks = []
      backlinksForPath = null
      backlinksLoading = false
      resetUnresolvedLinks()
      return
    }
    backlinksLoading = Boolean(notePath && backlinksForPath !== notePath)
    void (async () => {
      try {
        const status = await api.get_index_status!(id)
        if (token !== backlinkRequestToken || id !== workspaceId) return
        indexStatus = status
        if (status.state === 'ready') {
          const unresolvedKey = `${id}\0${_revision}`
          const needsUnresolved =
            (id !== unresolvedLoadedForWorkspace || _revision !== unresolvedLoadedForRevision)
            && unresolvedInFlightKey !== unresolvedKey
          if (needsUnresolved) {
            const uToken = ++unresolvedRequestToken
            unresolvedInFlightKey = unresolvedKey
            unresolvedLoading = true
            unresolvedError = ''
            void (async () => {
              try {
                const result = api.get_unresolved_links ? await api.get_unresolved_links(id, null) : []
                if (uToken !== unresolvedRequestToken || id !== workspaceId) return
                unresolvedLinks = result
                unresolvedLoadedForWorkspace = id
                unresolvedLoadedForRevision = _revision
              } catch (error) {
                if (uToken !== unresolvedRequestToken || id !== workspaceId) return
                unresolvedLinks = []
                unresolvedError = 'Could not load unresolved links.'
                unresolvedLoadedForWorkspace = id
                unresolvedLoadedForRevision = _revision
                console.error(error)
              } finally {
                if (uToken === unresolvedRequestToken) {
                  unresolvedInFlightKey = null
                  unresolvedLoading = false
                }
              }
            })()
          }
          if (notePath && notePath === activeMarkdownPath) {
            const [incomingResult, outgoingResult] = await Promise.allSettled([
              api.get_backlinks ? api.get_backlinks(id, notePath) : Promise.resolve<LinkResult[]>([]),
              api.get_outgoing_links ? api.get_outgoing_links(id, notePath) : Promise.resolve<LinkResult[]>([]),
            ])
            if (token !== backlinkRequestToken || id !== workspaceId || notePath !== activeMarkdownPath) return
            if (incomingResult.status === 'fulfilled') {
              backlinks = incomingResult.value
              backlinksError = ''
            } else {
              backlinks = []
              backlinksError = 'Could not load backlinks.'
              console.error(incomingResult.reason)
            }
            if (outgoingResult.status === 'fulfilled') {
              outgoingLinks = outgoingResult.value
              outgoingError = ''
            } else {
              outgoingLinks = []
              outgoingError = 'Could not load outgoing links.'
              console.error(outgoingResult.reason)
            }
            backlinksForPath = incomingResult.status === 'fulfilled' && outgoingResult.status === 'fulfilled'
              ? notePath
              : null
          } else {
            backlinks = []
            outgoingLinks = []
            backlinksError = ''
            outgoingError = ''
            backlinksForPath = null
          }
        } else {
          backlinks = []
          outgoingLinks = []
          backlinksForPath = null
          resetUnresolvedLinks()
        }
        backlinksLoading = false
      } catch (error) {
        if (token !== backlinkRequestToken || id !== workspaceId) return
        backlinks = []
        outgoingLinks = []
        backlinksForPath = null
        backlinksLoading = false
        resetUnresolvedLinks()
        backlinksError = 'Could not load backlinks.'
        outgoingError = 'Could not load backlinks.'
        unresolvedError = 'Could not load backlinks.'
        console.error(error)
      }
    })()
  })

  async function rebuildBacklinkIndex() {
    const api = window.pywebview?.api
    const id = workspaceId
    if (!api?.rebuild_backlink_index || !id) return
    backlinksError = ''
    outgoingError = ''
    unresolvedError = ''
    try {
      await api.rebuild_backlink_index(id)
      indexRevision += 1
    } catch (error) {
      if (id === workspaceId) {
        backlinksError = 'Could not rebuild backlink index.'
        outgoingError = 'Could not rebuild backlink index.'
        unresolvedError = 'Could not rebuild backlink index.'
      }
      console.error(error)
    }
  }

  function updateDocumentInfo(key: string, info: DocumentInfo) {
    documentInfo = { ...documentInfo, [key]: info }
  }

  function updateTabStatus(key: string, status: EditorStatus) {
    tabStatuses = { ...tabStatuses, [key]: status }
  }

  async function checkRegisteredNotes() {
    await tick()
    await Promise.allSettled(noteTabs.map(async (tab) => {
      const instance = editors[tab.key]
      if (!instance) return
      await instance.waitForLoad()
      await instance.checkExternalNow()
    }))
  }

  function scheduleNoteChecks() {
    if (moving) { deferredExternalCheck = true; return }
    for (const tab of noteTabs) editors[tab.key]?.scheduleExternalCheck()
  }

  function recordNavigation(path: string) {
    if (navIndex >= 0 && navHistory[navIndex] === path) return
    navHistory = [...navHistory.slice(0, navIndex + 1), path]
    navIndex = navHistory.length - 1
  }

  function removeUnavailableHistoryItem(index: number) {
    const next = navHistory.filter((_, itemIndex) => itemIndex !== index)
    let nextIndex = index < navIndex ? navIndex - 1 : navIndex
    // Collapse adjacent duplicates exposed when removing the item between them.
    const collapsed: string[] = []
    for (let i = 0; i < next.length; i += 1) {
      if (collapsed.length > 0 && collapsed[collapsed.length - 1] === next[i]) {
        if (i <= nextIndex) nextIndex -= 1
        continue
      }
      collapsed.push(next[i])
    }
    navHistory = collapsed
    navIndex = collapsed.length ? Math.max(0, Math.min(nextIndex, collapsed.length - 1)) : -1
  }

  function collectDirtySnapshots(): SearchSnapshot[] {
    const snapshots: SearchSnapshot[] = []
    const seen = new Set<string>()
    for (const tab of noteTabs) {
      const snapshot = editors[tab.key]?.getDirtySnapshot?.()
      if (!snapshot) continue
      const key = notePathKey(snapshot.path)
      if (seen.has(key)) continue
      seen.add(key)
      snapshots.push(snapshot)
    }
    return snapshots
  }

  async function openFile(path: string, fragment?: string, options?: { newTab?: boolean; historyDelta?: number; location?: EditorLocation }) {
    const requestedWorkspaceId = workspaceId
    const newTab = Boolean(options?.newTab)
    const location = options?.location
    return serializeTabAction(async () => {
      if (!requestedWorkspaceId || requestedWorkspaceId !== workspaceId || tabsLocked) return
      const historyIndex = options?.historyDelta === undefined ? undefined : navIndex + options.historyDelta
      if (historyIndex !== undefined) {
        const target = navHistory[historyIndex]
        if (!target) return
        path = target
      }
      unopenableFile = null
      clearWorkspaceMessage()
      const markdown = isMarkdownPath(path)
      if (!markdown && isKnownExternalFile(path)) {
        if (historyIndex === undefined) await openTreeFile(path)
        else removeUnavailableHistoryItem(historyIndex)
        return
      }
      const pathKey = notePathKey(path)
      const existing = noteTabs.find((tab) => notePathKey(tab.path) === pathKey)
      if (existing) {
        markTabMounted(existing.key)
        splitLayout = activateTab(splitLayout, existing.key)
        if (historyIndex === undefined) recordNavigation(existing.path)
        else navIndex = historyIndex
        if (location) {
          await tick()
          await editors[existing.key]?.navigateToLocation?.(location.line, location.column)
        } else if (fragment && existing.kind === 'markdown') {
          await tick()
          await editors[existing.key]?.navigateToFragment?.(fragment)
        }
        return
      }
      const key = `tab-${++nextTabId}`
      const kind: DocumentKind = markdown ? 'markdown' : 'text'
      tabsLocked = true
      try {
        let initialSnapshot: LoadedFileSnapshot | undefined
        if (kind === 'text') {
          const api = window.pywebview?.api
          if (!api?.read_text_file) {
            if (historyIndex === undefined) await openTreeFile(path)
            return
          }
          try {
            const result = await readTextFileResultFast(
              workspaceFileReadUrl,
              requestedWorkspaceId,
              path,
              () => api.read_text_file!(requestedWorkspaceId, path),
            )
            if (requestedWorkspaceId !== workspaceId) return
            if (!result.ok) {
              unopenableFile = { path, message: formatUnopenableFileMessage(path, result) }
              if (historyIndex !== undefined) removeUnavailableHistoryItem(historyIndex)
              return
            }
            initialSnapshot = {
              path: result.path,
              content: result.content,
              version: result.version,
              has_bom: result.has_bom,
            }
          } catch (error) {
            if (requestedWorkspaceId === workspaceId) setWorkspaceMessage('Could not open the file.')
            if (requestedWorkspaceId === workspaceId && historyIndex !== undefined) removeUnavailableHistoryItem(historyIndex)
            console.error(error)
            return
          }
        }
        // Freeze the current editor before checking whether replacing its tab is safe.
        await tick()
        const currentIndex = !newTab && activeTabKey
          ? noteTabs.findIndex((tab) => tab.key === activeTabKey)
          : -1
        const currentTab = currentIndex >= 0 ? noteTabs[currentIndex] : undefined
        const currentEditor = currentTab ? editors[currentTab.key] : undefined
        const currentStatus = currentTab ? (currentEditor?.closeStatus() ?? tabStatuses[currentTab.key]) : undefined
        const canReplace = Boolean(
          currentTab &&
          !currentEditor?.hasUnsavedWork() &&
          !currentStatus?.dirty &&
          !currentStatus?.saving &&
          !currentStatus?.conflict,
        )
        const newEntry: DocumentTab = { key, path, kind }
        const next = canReplace && currentTab
          ? noteTabs.map((tab, index) => (index === currentIndex ? newEntry : tab))
          : [...noteTabs, newEntry]
        if (!(await updateOpenNotes(next))) return
        if (canReplace && currentTab) {
          pendingInitialSnapshots.delete(currentTab.key)
          const nextStatuses = { ...tabStatuses }
          delete documentInfo[currentTab.key]
          delete nextStatuses[currentTab.key]
          tabStatuses = nextStatuses
          const nextOutlines = { ...tabOutlines }
          delete nextOutlines[currentTab.key]
          tabOutlines = nextOutlines
        }
        if (initialSnapshot) pendingInitialSnapshots.set(key, initialSnapshot)
        noteTabs = next
        splitLayout = openTabInFocusedPane(splitLayout, key, canReplace && currentTab ? currentTab.key : null)
        if (historyIndex === undefined) recordNavigation(path)
        else navIndex = historyIndex
      } finally { tabsLocked = false }
      await checkRegisteredNotes()
      if (location) {
        await tick()
        await editors[key]?.navigateToLocation?.(location.line, location.column)
      } else if (fragment && kind === 'markdown') {
        await editors[key]?.navigateToFragment?.(fragment)
      }
    })
  }

  function recordFocusedTabNavigation(layout: SplitLayoutState = splitLayout) {
    const focusedKey = activeKeyOfFocusedPane(layout)
    if (!focusedKey) return
    const tab = noteTabs.find((item) => item.key === focusedKey)
    if (tab) recordNavigation(tab.path)
  }

  function handleFocusPane(pane: PaneId) {
    if (tabsLocked) return
    const nextLayout = focusPane(splitLayout, pane)
    if (nextLayout === splitLayout) return
    splitLayout = nextLayout
    recordFocusedTabNavigation(nextLayout)
  }

  function activateNote(key: string) {
    void serializeTabAction(async () => {
      if (tabsLocked) return
      const tab = noteTabs.find((item) => item.key === key)
      if (!tab) return
      splitLayout = activateTab(splitLayout, key)
      recordNavigation(tab.path)
    })
  }

  function openSplitForTab(key: string) {
    void serializeTabAction(async () => {
      if (tabsLocked || moving) return
      const result = openTabInSplit(splitLayout, key)
      if (!result.ok) {
        setWorkspaceMessage(result.reason, 'warning')
        return
      }
      splitLayout = result.state
      recordFocusedTabNavigation(result.state)
    })
  }

  function moveTabAcrossPanes(key: string, targetPane: PaneId) {
    void serializeTabAction(async () => {
      if (tabsLocked || moving) return
      const result = moveTabToPane(splitLayout, key, targetPane)
      if (!result.ok) {
        setWorkspaceMessage(result.reason, 'warning')
        return
      }
      splitLayout = result.state
      recordFocusedTabNavigation(result.state)
    })
  }

  function closeSplitView() {
    void serializeTabAction(async () => {
      if (tabsLocked || moving) return
      const result = collapseSplit(splitLayout)
      if (!result.ok) {
        setWorkspaceMessage(result.reason, 'warning')
        return
      }
      splitLayout = result.state
      recordFocusedTabNavigation(result.state)
    })
  }

  function beginSplitResize(event: PointerEvent) {
    if (event.button !== 0 || !splitHostEl) return
    event.preventDefault()
    const host = splitHostEl
    splitDragging = true
    const onMove = (moveEvent: PointerEvent) => {
      const rect = host.getBoundingClientRect()
      if (rect.width <= 0) return
      const ratio = (moveEvent.clientX - rect.left) / rect.width
      splitRatio = Math.min(0.8, Math.max(0.2, ratio))
    }
    const onStop = () => {
      splitDragging = false
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onStop)
      window.removeEventListener('pointercancel', onStop)
      window.removeEventListener('blur', onStop)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onStop)
    window.addEventListener('pointercancel', onStop)
    window.addEventListener('blur', onStop)
  }

  function handleSplitResizeKeydown(event: KeyboardEvent) {
    if (event.key === 'ArrowLeft') {
      event.preventDefault()
      splitRatio = Math.max(0.2, +(splitRatio - 0.05).toFixed(2))
    } else if (event.key === 'ArrowRight') {
      event.preventDefault()
      splitRatio = Math.min(0.8, +(splitRatio + 0.05).toFixed(2))
    }
  }

  function navigateBack() {
    if (!canGoBack || tabsLocked) return
    void openFile('', undefined, { historyDelta: -1 })
  }

  function navigateForward() {
    if (!canGoForward || tabsLocked) return
    void openFile('', undefined, { historyDelta: 1 })
  }

  function chooseBulkClose(choice: 'save' | 'discard' | 'cancel') {
    if (choice === 'cancel' && bulkClose && !bulkClose.cancelable) return
    if (bulkClose?.busy && choice !== 'cancel') return
    const resolve = bulkCloseChoice
    bulkCloseChoice = undefined
    if (choice === 'cancel' && !resolve) bulkCancelRequested = true
    resolve?.(choice)
  }

  async function closeTabsInMutation(
    targetKeys: Set<string>,
    options: { nextActiveKey?: string | null } = {},
  ): Promise<boolean> {
    const id = workspaceId
    const targets = noteTabs.filter((tab) => targetKeys.has(tab.key))
    const remaining = noteTabs.filter((tab) => !targetKeys.has(tab.key))
    if (targets.length === 0) {
      return id && noteTabs.length === 0 ? await updateOpenNotes([], id) : true
    }
    if (!id) return true
    tabsLocked = true
    bulkCancelRequested = false
    const inFlight = targets.filter((tab) => editors[tab.key]?.closeStatus().saving)
    bulkClose = inFlight.length ? { paths: [], error: '', busy: true, cancelable: true } : null
    let discardedTabs: DocumentTab[] = []
    try {
      await Promise.all(inFlight.map((tab) => editors[tab.key]?.waitForSave()))
      if (bulkCancelRequested) return false
      await tick()
      const dirtyTabs = targets.filter((tab) => {
        const status = editors[tab.key]?.closeStatus() ?? tabStatuses[tab.key]
        return status?.dirty || status?.saving
      })
      if (dirtyTabs.length) {
        bulkClose = { paths: dirtyTabs.map((tab) => tab.path), error: '', busy: false, cancelable: true }
        let choice = await new Promise<'save' | 'discard' | 'cancel'>((resolve) => { bulkCloseChoice = resolve })
        while (choice !== 'cancel') {
          bulkClose = { paths: dirtyTabs.map((tab) => tab.path), error: '', busy: true, cancelable: true }
          if (choice === 'save') {
            const results = await Promise.all(targets.map(async (tab) => {
              const instance = editors[tab.key]
              const status = instance?.closeStatus() ?? tabStatuses[tab.key]
              if (!instance || (!status?.dirty && !status?.saving)) return true
              return instance.save()
            }))
            if (bulkCancelRequested) return false
            await tick()
            if (bulkCancelRequested) return false
            const unresolved = targets.filter((tab) => {
              const status = editors[tab.key]?.closeStatus() ?? tabStatuses[tab.key]
              return status?.dirty || status?.saving
            })
            if (results.every(Boolean) && unresolved.length === 0) break
            bulkClose = {
              paths: unresolved.length ? unresolved.map((tab) => tab.path) : dirtyTabs.map((tab) => tab.path),
              error: 'Some notes could not be saved. Resolve their conflicts or discard all changes to close.',
              busy: false,
              cancelable: true,
            }
            choice = await new Promise<'save' | 'discard' | 'cancel'>((resolve) => { bulkCloseChoice = resolve })
            continue
          }
          const results = await Promise.all(dirtyTabs.map((tab) => editors[tab.key]?.discardForClose() ?? false))
          discardedTabs = dirtyTabs.filter((_, index) => results[index])
          if (bulkCancelRequested) return false
          if (results.every(Boolean)) break
          for (const tab of discardedTabs) editors[tab.key]?.resumeAfterFailedClose()
          discardedTabs = []
          bulkClose = {
            paths: dirtyTabs.map((tab) => tab.path),
            error: 'Some recovery drafts could not be discarded. Open tabs were kept.',
            busy: false,
            cancelable: true,
          }
          choice = await new Promise<'save' | 'discard' | 'cancel'>((resolve) => { bulkCloseChoice = resolve })
        }
        if (choice === 'cancel') return false
      } else bulkClose = null
      if (bulkClose) bulkClose = { ...bulkClose, busy: true, cancelable: false }
      if (!(await updateOpenNotes(remaining, id))) {
        setWorkspaceMessage('The open file list could not be cleared. Open tabs are still open.')
        return false
      }
      for (const key of targetKeys) pendingInitialSnapshots.delete(key)
      noteTabs = remaining
      const nextStatuses = { ...tabStatuses }
      const nextOutlines = { ...tabOutlines }
      for (const key of targetKeys) {
        delete documentInfo[key]
        delete nextStatuses[key]
        delete nextOutlines[key]
      }
      tabStatuses = nextStatuses
      tabOutlines = nextOutlines
      splitLayout = removeTabs(splitLayout, targetKeys, options.nextActiveKey)
      discardedTabs = []
      return true
    } finally {
      for (const tab of discardedTabs) editors[tab.key]?.resumeAfterFailedClose()
      bulkCloseChoice = undefined
      bulkCancelRequested = false
      bulkClose = null
      tabsLocked = false
    }
  }

  async function closeAllTabsInMutation(): Promise<boolean> {
    return closeTabsInMutation(new Set(noteTabs.map((tab) => tab.key)))
  }

  async function closeOtherTabs(keepKey: string) {
    const requestedWorkspaceId = workspaceId
    return serializeTabAction(async () => {
      if (tabsLocked || requestedWorkspaceId !== workspaceId) return
      const pane = findTabPane(splitLayout, keepKey)
      const paneKeys = pane ? splitLayout.panes[pane].tabKeys : noteTabs.map((tab) => tab.key)
      const targetKeys = new Set(paneKeys.filter((key) => key !== keepKey))
      if (await closeTabsInMutation(targetKeys, { nextActiveKey: keepKey })) {
        await checkRegisteredNotes()
      }
    })
  }

  async function closeTabsToRight(fromKey: string) {
    const requestedWorkspaceId = workspaceId
    return serializeTabAction(async () => {
      if (tabsLocked || requestedWorkspaceId !== workspaceId) return
      const pane = findTabPane(splitLayout, fromKey)
      if (!pane) return
      const paneKeys = splitLayout.panes[pane].tabKeys
      const index = paneKeys.indexOf(fromKey)
      if (index === -1) return
      const targetKeys = new Set(paneKeys.slice(index + 1))
      if (await closeTabsInMutation(targetKeys, { nextActiveKey: fromKey })) {
        await checkRegisteredNotes()
      }
    })
  }

  async function closeAllOpenTabs() {
    const requestedWorkspaceId = workspaceId
    return serializeTabAction(async () => {
      if (tabsLocked || requestedWorkspaceId !== workspaceId) return
      const targetKeys = new Set(noteTabs.map((tab) => tab.key))
      await closeTabsInMutation(targetKeys, { nextActiveKey: null })
    })
  }

  async function closeNoteTab(key: string) {
    const requestedWorkspaceId = workspaceId
    return serializeTabAction(async () => {
      if (tabsLocked || requestedWorkspaceId !== workspaceId) return
      const tab = noteTabs.find((item) => item.key === key)
      if (!tab) return
      const instance = editors[key]
      tabsLocked = true
      const pane = findTabPane(splitLayout, key)
      const previousFocusedPane = splitLayout.focusedPane
      const previousPaneActive = pane ? splitLayout.panes[pane].activeKey : null
      const needsPrompt = Boolean(instance && (instance.hasUnsavedWork() || tabStatuses[key]?.dirty || tabStatuses[key]?.saving))
      if (needsPrompt) {
        splitLayout = activateTab(splitLayout, key)
        await tick()
      }
      try {
        if (instance && !(await instance.prepareClose())) return
        const next = noteTabs.filter((item) => item.key !== key)
        if (!(await updateOpenNotes(next))) { instance?.resumeAfterFailedClose(); return }
        pendingInitialSnapshots.delete(key)
        noteTabs = next
        const nextStatuses = { ...tabStatuses }
        delete documentInfo[key]
        delete nextStatuses[key]
        tabStatuses = nextStatuses
        const nextOutlines = { ...tabOutlines }
        delete nextOutlines[key]
        tabOutlines = nextOutlines
        const afterRemove = removeTabs(
          splitLayout,
          new Set([key]),
          previousPaneActive && previousPaneActive !== key ? previousPaneActive : null,
        )
        splitLayout = afterRemove.splitOpen ? focusPane(afterRemove, previousFocusedPane) : afterRemove
        await checkRegisteredNotes()
      } finally {
        tabsLocked = false
        recordFocusedTabNavigation()
      }
    })
  }

  function openSettingsTab() {
    settingsOpen = false
    settingsTabOpen = true
  }

  function closeSettingsTab() {
    settingsTabOpen = false
  }

  async function setEditorPreference(key: keyof EditorPreferences, input: HTMLInputElement) {
    const api = window.pywebview?.api
    if (!api || editorPreferenceSaving[key]) return
    const value = input.checked
    editorPreferenceSaving = { ...editorPreferenceSaving, [key]: true }
    settingsMessage = ''
    try {
      await api.set_editor_preference(key, value)
      editorPreferences = { ...editorPreferences, [key]: value }
    }
    catch (error) {
      input.checked = editorPreferences[key]
      settingsMessage = 'Could not save editor settings.'
      console.error(error)
    } finally { editorPreferenceSaving = { ...editorPreferenceSaving, [key]: false } }
  }
  function updateBlockedExtensions(transform: (current: string[]) => string[]): Promise<boolean> {
    const run = blockedSaveQueue.then(async () => {
      const api = window.pywebview?.api
      if (!api || !editorPreferencesLoaded) return false
      const current = blockedExtensions.split(/[\s,]+/).map((item) => item.trim()).filter(Boolean)
      const next = transform(current)
      if (next.length === current.length && next.every((item, index) => item === current[index])) return true
      blockedMessage = ''
      try {
        await api.set_blocked_extensions(next)
        blockedExtensions = next.join(', ')
        blockedMessage = 'Blocked extensions saved.'
        return true
      } catch (error) {
        blockedMessage = 'Could not save blocked extensions. Use extensions such as .exe.'
        console.error(error)
        return false
      }
    })
    blockedPendingCount += 1
    blockedSaving = true
    blockedSaveQueue = run.then(() => true, () => false)
    return run.finally(() => {
      blockedPendingCount -= 1
      blockedSaving = blockedPendingCount > 0
    })
  }
  async function openTreeFile(path: string) {
    if (!workspaceId) return
    try { await openWorkspaceFile(workspaceId, path) }
    catch (error) { setWorkspaceMessage('Could not open the file.'); console.error(error) }
  }
  async function revealTreeEntry(path: string) {
    const api = window.pywebview?.api
    if (!api?.reveal_workspace_file || !workspaceId) return
    try { await api.reveal_workspace_file(workspaceId, path) }
    catch (error) { setWorkspaceMessage('Could not reveal the item in Explorer.'); console.error(error) }
  }
  function openFileInNewTabFromMenu(path: string) {
    if (!isMarkdownPath(path) && isKnownExternalFile(path)) {
      const name = path.split(/[\\/]/).pop() ?? path
      unopenableFile = {
        path,
        message: `${name} cannot be opened in a tab. Some file types can run code on your computer; open with the default app only if you trust this file.`,
      }
      return
    }
    void openFile(path, undefined, { newTab: true })
  }
  async function openFileInSplitFromMenu(path: string) {
    if (!isMarkdownPath(path) && isKnownExternalFile(path)) {
      openFileInNewTabFromMenu(path)
      return
    }
    const originalWorkspace = workspaceId
    const sourcePane = focusedPane
    await openFile(path, undefined, { newTab: true })
    await serializeTabAction(async () => {
      if (!originalWorkspace || workspaceId !== originalWorkspace || moving || tabsLocked) return
      const tab = noteTabs.find((item) => notePathKey(item.path) === notePathKey(path))
      if (!tab) return
      const targetPane = sourcePane === 'left' ? 'right' : 'left'
      const currentPane = findTabPane(splitLayout, tab.key)
      if (splitLayout.splitOpen && currentPane === targetPane) {
        splitLayout = activateTab(splitLayout, tab.key)
      } else {
        const result = splitLayout.splitOpen
          ? moveTabToPane(splitLayout, tab.key, targetPane)
          : openTabInSplit(splitLayout, tab.key)
        if (!result.ok) {
          setWorkspaceMessage(result.reason, 'warning')
          return
        }
        splitLayout = result.state
      }
      recordFocusedTabNavigation()
    })
  }
  function closeContextMenu(restoreFocus = false) {
    const trigger = contextMenu?.trigger
    contextMenu = null
    if (restoreFocus && trigger?.isConnected) trigger.focus()
  }
  function showContextMenu(x: number, y: number, label: string, items: ContextMenuItem[], trigger: HTMLElement | null) {
    if (bulkClose || movePrompt) return
    contextMenu = { x, y, label, items, trigger }
  }
  function keyboardContextCoords(el: HTMLElement): { x: number; y: number } {
    const rect = el.getBoundingClientRect()
    return { x: Math.round(rect.left + Math.min(rect.width / 2, 48)), y: Math.round(rect.bottom + 2) }
  }
  function isContextMenuShortcut(event: KeyboardEvent): boolean {
    return event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')
  }
  function contextMenuDeps() {
    return {
      tabsLocked,
      moving,
      creating,
      deletionModeSaving,
      totalTabs: noteTabs.length,
      splitOpen,
      splitLayout,
      openFile: (path: string) => void openFile(path),
      openFileInNewTab: (path: string) => openFileInNewTabFromMenu(path),
      openFileInSplit: (path: string) => void openFileInSplitFromMenu(path),
      openTreeFile: (path: string) => void openTreeFile(path),
      revealTreeEntry: (path: string) => void revealTreeEntry(path),
      createEntry: (kind: 'note' | 'folder', targetFolder: string) => void createEntry(kind, targetFolder),
      renameEntry: (path: string, isDirectory: boolean) => void renameEntry(path, isDirectory),
      moveEntry: (path: string, isDirectory: boolean) => void moveEntry(path, isDirectory),
      deleteEntry: (path: string, isDirectory: boolean) => void deleteEntry(path, isDirectory),
      refreshTree: (path: string) => void refreshTree(path),
      closeNoteTab: (key: string) => void closeNoteTab(key),
      closeOtherTabs: (key: string) => void closeOtherTabs(key),
      closeTabsToRight: (key: string) => void closeTabsToRight(key),
      closeAllOpenTabs: () => void closeAllOpenTabs(),
      openSplitForTab: (key: string) => openSplitForTab(key),
      moveTabAcrossPanes: (key: string, targetPane: PaneId) => moveTabAcrossPanes(key, targetPane),
      closeSplitView: () => closeSplitView(),
    }
  }
  function fileContextItems(path: string): ContextMenuItem[] {
    return buildFileContextItems(path, contextMenuDeps())
  }
  function folderContextItems(path: string): ContextMenuItem[] {
    return buildFolderContextItems(path, contextMenuDeps())
  }
  function treeEmptyContextItems(): ContextMenuItem[] {
    return buildTreeEmptyContextItems(contextMenuDeps())
  }
  function tabContextItems(key: string, filePath?: string): ContextMenuItem[] {
    return buildTabContextItems(key, filePath, contextMenuDeps())
  }
  function handleTreeContextMenu(target: TreeContextTarget, x: number, y: number, trigger: HTMLElement) {
    if (target.kind === 'file') {
      showContextMenu(x, y, 'File actions', fileContextItems(target.path), trigger)
    } else if (target.kind === 'folder') {
      showContextMenu(x, y, 'Folder actions', folderContextItems(target.path), trigger)
    } else if (workspaceId) {
      showContextMenu(x, y, 'Workspace tree actions', treeEmptyContextItems(), trigger)
    }
  }
  function openTabContextMenu(event: MouseEvent, key: string, filePath?: string) {
    event.preventDefault()
    event.stopPropagation()
    showContextMenu(event.clientX, event.clientY, 'Tab actions', tabContextItems(key, filePath), event.currentTarget as HTMLElement)
  }
  function handleContextKeydown(event: KeyboardEvent, label: string, buildItems: () => ContextMenuItem[]) {
    if (!isContextMenuShortcut(event)) return
    event.preventDefault()
    event.stopPropagation()
    const target = event.currentTarget as HTMLElement
    const { x, y } = keyboardContextCoords(target)
    showContextMenu(x, y, label, buildItems(), target)
  }

  type PreloadedSessionTab = {
    path: string
    kind: DocumentKind
    initialSnapshot: LoadedFileSnapshot
  }

  async function preloadSessionTab(id: string, path: string): Promise<PreloadedSessionTab | null> {
    const api = window.pywebview?.api
    if (!api) return null
    const kind = fileOpenKind(path)
    if (kind === 'external') return null
    const readUrl = workspaceId === id ? workspaceFileReadUrl : ''
    try {
      if (kind === 'markdown') {
        const snapshot = await readNoteFast(readUrl, id, path, () => api.read_note(id, path))
        return { path, kind, initialSnapshot: snapshot }
      }
      if (!api.read_text_file) return null
      const result = await readTextFileResultFast(readUrl, id, path, () => api.read_text_file!(id, path))
      if (!result.ok) return null
      return {
        path,
        kind,
        initialSnapshot: {
          path: result.path,
          content: result.content,
          version: result.version,
          has_bom: result.has_bom,
        },
      }
    } catch {
      return null
    }
  }

  async function restoreWorkspaceSession(id: string): Promise<void> {
    const api = window.pywebview?.api
    if (!api?.get_session) return
    try {
      const session = await api.get_session(id)
      sessionReadyWorkspaceId = id
      if (!session) return

      const paths = [...session.panes.left.paths, ...session.panes.right.paths]
      const requested = [...new Map(paths.map((path) => [notePathKey(path), path])).values()]
      const tabs: DocumentTab[] = []
      const snapshots: { key: string; snapshot: LoadedFileSnapshot }[] = []
      const initialMountedKeys = new Set<string>()

      if (api.check_session_paths) {
        const [existingList, draftList] = await Promise.all([
          api.check_session_paths(id, requested),
          api.list_draft_paths?.(id).catch(() => [] as string[]) ?? Promise.resolve([] as string[]),
        ])
        const existingSet = new Set(existingList.map((p) => notePathKey(p)))
        const draftSet = new Set(draftList.map((p) => notePathKey(p)))
        const validPaths = requested.filter(
          (path) => existingSet.has(notePathKey(path)) && fileOpenKind(path) !== 'external',
        )
        const visibleKeys = new Set<string>()
        const leftValid = session.panes.left.paths.filter(
          (p) => existingSet.has(notePathKey(p)) && fileOpenKind(p) !== 'external',
        )
        const leftClaimed = new Set(leftValid.map((p) => notePathKey(p)))
        const leftActive = session.panes.left.activePath && leftClaimed.has(notePathKey(session.panes.left.activePath))
          ? session.panes.left.activePath
          : leftValid[leftValid.length - 1]
        if (leftActive) visibleKeys.add(notePathKey(leftActive))
        if (session.splitOpen) {
          const rightValid = session.panes.right.paths.filter(
            (p) => existingSet.has(notePathKey(p)) && fileOpenKind(p) !== 'external' && !leftClaimed.has(notePathKey(p)),
          )
          const rightClaimed = new Set(rightValid.map((p) => notePathKey(p)))
          const rightActive = session.panes.right.activePath && rightClaimed.has(notePathKey(session.panes.right.activePath))
            ? session.panes.right.activePath
            : rightValid[rightValid.length - 1]
          if (rightActive) visibleKeys.add(notePathKey(rightActive))
        }
        const eagerSet = new Set<string>()
        const eagerPaths = validPaths.filter((path) => {
          const key = notePathKey(path)
          const eager = visibleKeys.has(key) || draftSet.has(key)
          if (eager) eagerSet.add(key)
          return eager
        })
        const preloadedMap = new Map<string, PreloadedSessionTab>()
        for (let start = 0; start < eagerPaths.length; start += 4) {
          const batch = eagerPaths.slice(start, start + 4)
          const results = await Promise.all(batch.map((path) => preloadSessionTab(id, path)))
          for (const item of results) {
            if (item) preloadedMap.set(notePathKey(item.path), item)
          }
        }
        for (const path of validPaths) {
          const kind = fileOpenKind(path) as DocumentKind
          const normKey = notePathKey(path)
          const preloaded = preloadedMap.get(normKey)
          if (eagerSet.has(normKey) && !preloaded) continue
          const key = `tab-${++nextTabId}`
          tabs.push({ key, path, kind })
          if (preloaded) {
            snapshots.push({ key, snapshot: preloaded.initialSnapshot })
            if (draftSet.has(normKey)) initialMountedKeys.add(key)
          }
        }
      } else {
        const loaded: (PreloadedSessionTab | null)[] = []
        for (let start = 0; start < requested.length; start += 4) {
          const batch = requested.slice(start, start + 4)
          loaded.push(...await Promise.all(batch.map((path) => preloadSessionTab(id, path))))
        }
        for (const item of loaded) {
          if (!item) continue
          const key = `tab-${++nextTabId}`
          tabs.push({ key, path: item.path, kind: item.kind })
          snapshots.push({ key, snapshot: item.initialSnapshot })
        }
      }

      if (tabs.length > 0 && !(await updateOpenNotes(tabs, id))) {
        sessionReadyWorkspaceId = null
        return
      }
      for (const { key, snapshot } of snapshots) pendingInitialSnapshots.set(key, snapshot)
      mountedTabKeys = initialMountedKeys
      noteTabs = tabs
      splitLayout = layoutFromSession(session, tabs, notePathKey)
      if (typeof session.splitRatio === 'number' && Number.isFinite(session.splitRatio)) {
        splitRatio = Math.min(0.8, Math.max(0.2, session.splitRatio))
      }
    } catch (error) {
      sessionReadyWorkspaceId = null
      setWorkspaceMessage('Could not restore the workspace session layout.', 'warning')
      console.error(error)
    }
  }

  async function selectWorkspace(path: string) {
    return serializeTabAction(async () => {
      const api = window.pywebview?.api
      if (!api || appearanceSaving || deletionModeSaving || defaultNoteModeSaving || moving) return
      const previousId = workspaceId
      const previousSession = previousId
        ? sessionLayoutFromTabs(noteTabs, splitLayout, splitRatio)
        : null
      sessionPersistencePaused = true
      const closed = await closeAllTabsInMutation()
      if (!closed) {
        sessionPersistencePaused = false
        return
      }
      if (previousId && previousSession) await writeSessionSnapshot(previousId, previousSession)
      if (workspacePicker) workspacePicker.open = false
      loadingWorkspace = true
      sessionReadyWorkspaceId = null
      clearWorkspaceMessage()
      unopenableFile = null
      settingsMessage = ''
      folderSettingsMessage = ''
      selectedWorkspace = null
      workspaceId = null
      indexRevision = 0
      indexStatus = { state: 'scanning', processed: 0, total: null, error: null }
      backlinks = []
      outgoingLinks = []
      backlinksForPath = null
      backlinksLoading = false
      backlinksError = ''
      outgoingError = ''
      lastLinksWorkspaceId = null
      resetUnresolvedLinks()
      navHistory = []
      navIndex = -1
      appearance = { ...defaultAppearance, file_icons: { set: 'minimal', extensions: {} } }
      committedAppearance = appearance
      pendingAppearancePatches = []
      appearanceSaving = false
      latestRevision = -1
      directories = {}
      expandedFolders = []
      creationFolder = ''
      creationFolderInput = '.'
      attachmentFolder = '.attachments'
      attachmentFolderInput = '.attachments'
      attachmentFolderSaving = false
      attachmentFolderMessage = ''
      defaultNoteMode = 'live'
      defaultNoteModeError = ''
      templatesFolder = null
      templateDateFormat = 'YYYY-MM-DD'
      templateTimeFormat = 'HH:mm'
      templateSettingsSaving = false
      templateSettingsMessage = ''
      templatePickerGeneration += 1
      templatePicker = null
      deletionMode = 'recycle_bin'
      deletionModeSaving = false
      deletionModeMessage = ''
      automaticLinkUpdate = true
      automaticLinkUpdateSaving = false
      linkUpdateScope = 'skip_hidden'
      linkUpdateScopeSaving = false
      linkUpdateMessage = ''
      sortMode = 'alphabetic'
      splitRatio = 0.5
      try {
        const preferences = await api.get_workspace_settings(path)
        const snapshot = await api.open_workspace(path)
        workspaceId = snapshot.workspace_id
        workspaceMediaUrl = ''
        workspaceFileReadUrl = ''
        void Promise.all([
          api.media_url?.(snapshot.workspace_id).catch(() => '') ?? Promise.resolve(''),
          api.file_read_url?.(snapshot.workspace_id).catch(() => '') ?? Promise.resolve(''),
        ]).then(([mUrl, fUrl]) => {
          if (workspaceId !== snapshot.workspace_id) return
          workspaceMediaUrl = mUrl
          workspaceFileReadUrl = fUrl
        })
        selectedWorkspace = path
        automaticLinkUpdate = preferences.automatic_link_update !== false
        linkUpdateScope = preferences.link_update_scope === 'include_hidden' ? 'include_hidden' : 'skip_hidden'
        creationFolder = !preferences.new_notes_folder || preferences.new_notes_folder === '.' ? '' : preferences.new_notes_folder
        creationFolderInput = preferences.new_notes_folder || '.'
        attachmentFolder = preferences.attachment_folder || '.attachments'
        attachmentFolderInput = attachmentFolder
        defaultNoteMode = preferences.default_note_mode ?? 'live'
        templatesFolder = preferences.templates_folder ?? null
        templateDateFormat = preferences.template_date_format || 'YYYY-MM-DD'
        templateTimeFormat = preferences.template_time_format || 'HH:mm'
        deletionMode = preferences.deletion_mode === 'permanent' || preferences.deletion_mode === 'custom_folder'
          ? preferences.deletion_mode
          : 'recycle_bin'
        appearance = normalizeAppearance(preferences.appearance)
        committedAppearance = appearance
        pendingAppearancePatches = []
        applySnapshot(snapshot)
        await syncTree()
        await restoreWorkspaceSession(snapshot.workspace_id)
      } catch (error) {
        sessionReadyWorkspaceId = null
        setWorkspaceMessage(`Could not open workspace: ${path}. Check the folder and its settings.`)
        console.error(error)
      } finally {
        loadingWorkspace = false
        sessionPersistencePaused = false
      }
    })
  }
  function toggleFilePanel() {
    filePanelOpen = !filePanelOpen
  }
  function closeOpenPopups() {
    viewMenuOpen = false
    settingsOpen = false
    if (workspacePicker) workspacePicker.open = false
    for (const menu of document.querySelectorAll<HTMLDetailsElement>('.file-tree details.sort-control[open]')) {
      menu.open = false
    }
  }
  function handleOpenSearch(mode?: 'name' | 'content' | 'metadata', options?: { replace?: boolean }) {
    if (tabsLocked || moving || modalOpen) return
    closeOpenPopups()
    void commandSearch?.openAndFocus(mode, options)
  }
  function handleOpenCommandPalette() {
    if (tabsLocked || moving || modalOpen) return
    closeOpenPopups()
    void commandSearch?.openAndFocus('command')
  }
  function openDiff(target: 'saved' | 'disk') {
    if (!activeTabKey) return
    const snapshot = editors[activeTabKey]?.getCompareSnapshot?.()
    if (!snapshot || (target === 'disk' && !snapshot.conflict)) return
    diffReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    diffPayload = {
      title: snapshot.path,
      beforeLabel: target === 'saved' ? 'Saved version' : 'Disk version',
      afterLabel: 'Current edits',
      beforeText: target === 'saved' ? snapshot.savedText : (snapshot.diskText ?? snapshot.savedText),
      afterText: snapshot.currentText,
    }
  }
  function openLocalHistory() {
    if (!activeTabKey || !activeTab || !workspaceId || tabsLocked || moving) return
    const editor = editors[activeTabKey]
    if (!editor) return
    const snapshot = editor?.getCompareSnapshot?.()
    if (!snapshot) return
    closeOpenPopups()
    localHistoryReturnFocus = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null
    localHistoryPayload = {
      token: ++localHistoryGeneration,
      tabKey: activeTabKey,
      editor,
      workspaceId,
      path: activeTab.path,
      editorVersion: snapshot.version ?? '',
      currentText: snapshot.currentText,
    }
  }
  function closeLocalHistory(token: number) {
    if (localHistoryPayload?.token !== token) return
    localHistoryGeneration += 1
    localHistoryPayload = null
    requestAnimationFrame(() => {
      localHistoryReturnFocus?.focus()
      localHistoryReturnFocus = null
    })
  }
  function compareHistorySnapshot(token: number, snapshot: LocalHistorySnapshot) {
    const payload = localHistoryPayload
    if (!payload || payload.token !== token) return
    diffReturnFocus = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null
    diffPayload = {
      title: payload.path,
      beforeLabel: `Local History · ${new Date(snapshot.created_ns / 1_000_000).toLocaleString()}`,
      afterLabel: 'Current edits',
      beforeText: snapshot.content,
      afterText: payload.currentText,
    }
  }
  async function handleHistoryRestored(
    token: number,
    editor: DocumentEditorHandle,
    snapshot: LoadedFileSnapshot,
  ) {
    await editor.reloadAfterMove?.(snapshot.content)
    closeLocalHistory(token)
  }
  async function handleHistoryRestoreError(token: number, editor: DocumentEditorHandle) {
    await editor?.checkExternalNow?.()
    const snapshot = editor?.getCompareSnapshot?.()
    const payload = localHistoryPayload
    if (snapshot && payload?.token === token) {
      localHistoryPayload = {
        ...payload,
        editorVersion: snapshot.version ?? '',
        currentText: snapshot.currentText,
      }
    }
  }
  function closeDiff() {
    diffPayload = null
    requestAnimationFrame(() => {
      diffReturnFocus?.focus()
      diffReturnFocus = null
    })
  }
  let paletteCommands = $derived<PaletteCommand[]>(buildPaletteCommands({
    workspaceId,
    moving,
    creating,
    tabsLocked,
    activeTabKey,
    activeTab,
    activeViewSettings,
    zoomPercent,
    canGoBack,
    canGoForward,
    shortcuts: effectiveShortcuts,
    openSearch: handleOpenSearch,
    newNote: () => createEntry('note'),
    insertTemplate: openTemplatePicker,
    insertCurrentDate: () => insertCurrentTemplateValue('date'),
    insertCurrentTime: () => insertCurrentTemplateValue('time'),
    configureTemplateFolder: async () => { await configureTemplateFolder() },
    saveActiveFile: () => {
      const instance = activeTabKey ? editors[activeTabKey] : undefined
      if (!instance) return
      if (!instance.closeStatus().dirty) {
        void instance.checkExternalNow()
        return
      }
      void instance.save()
    },
    compareWithSaved: () => openDiff('saved'),
    compareWithDisk: () => openDiff('disk'),
    openLocalHistory,
    canCompareWithDisk: Boolean(activeTabKey && tabStatuses[activeTabKey]?.conflict),
    closeActiveTab: () => { if (activeTabKey) void closeNoteTab(activeTabKey) },
    toggleReadMode: () => { if (activeTab) editors[activeTab.key]?.toggleReadMode?.() },
    toggleSourceLiveMode: () => { if (activeTab) editors[activeTab.key]?.toggleSourceLiveMode?.() },
    toggleViewSetting: toggleEditorViewSetting,
    toggleFilesPanel: toggleFilePanel,
    toggleOutlinePanel,
    zoomIn: handleZoomIn,
    zoomOut: handleZoomOut,
    resetZoom: handleResetZoom,
    navigateBack,
    navigateForward,
    openSettings: openSettingsTab,
  }))
  function fileIconFor(name: string) {
    return classifyFileIcon(name, appearance.file_icons.extensions)
  }
  function setAppearance(patch: AppearancePatch): Promise<void> {
    const api = window.pywebview?.api
    const id = workspaceId
    if (!api || !id) return Promise.resolve()
    const entry = { id, patch }
    pendingAppearancePatches.push(entry)
    appearanceSaving = true
    appearance = { ...appearance, ...patch }
    clearWorkspaceMessage()
    settingsMessage = ''
    const run = async () => {
      try {
        if (id !== workspaceId) return
        await api.set_workspace_appearance(id, patch)
        if (id === workspaceId) committedAppearance = { ...committedAppearance, ...patch }
      } catch (error) {
        const index = pendingAppearancePatches.indexOf(entry)
        if (index !== -1) pendingAppearancePatches.splice(index, 1)
        if (id === workspaceId) {
          let next = { ...committedAppearance }
          for (const queued of pendingAppearancePatches) {
            if (queued.id === id) next = { ...next, ...queued.patch }
          }
          appearance = next
          settingsMessage = 'Could not save appearance settings.'
          if (!settingsTabOpen) setWorkspaceMessage('Could not save appearance settings.')
        }
        console.error(error)
        return
      } finally {
        const index = pendingAppearancePatches.indexOf(entry)
        if (index !== -1) pendingAppearancePatches.splice(index, 1)
        if (pendingAppearancePatches.length === 0) appearanceSaving = false
      }
    }
    appearanceSaveQueue = appearanceSaveQueue.then(run, run)
    return appearanceSaveQueue
  }
  async function toggleFolder(path: string) {
    const api = window.pywebview?.api
    const id = workspaceId
    if (!api || !id) return
    const closing = expandedFolders.includes(path)
    const affected = closing ? expandedFolders.filter((p) => p === path || p.startsWith(`${path}/`)) : [path]
    expandedFolders = closing ? expandedFolders.filter((p) => !affected.includes(p)) : [...expandedFolders, path]
    try {
      for (const folder of affected) applySnapshot(await api.set_directory_visible(id, folder, !closing))
    } catch (error) { if (id === workspaceId) { setWorkspaceMessage('Could not update the folder.'); console.error(error) } }
  }
  function askInputPrompt(spec: InputPromptSpec): Promise<string | null> {
    if (inputPrompt) return Promise.resolve(null)
    return new Promise<string | null>((resolve) => {
      inputPromptResolve = resolve
      inputPrompt = spec
    })
  }
  function resolveInputPrompt(value: string | null) {
    const resolve = inputPromptResolve
    inputPromptResolve = undefined
    inputPrompt = null
    resolve?.(value)
  }
  async function createEntry(kind: 'note' | 'folder', targetFolder = creationFolder) {
    const api = window.pywebview?.api
    const id = workspaceId
    if (!api || !id || creating) return
    const name = await askInputPrompt({
      title: kind === 'note' ? 'New note' : 'New folder',
      placeholder: kind === 'note' ? 'e.g. Meeting notes' : 'e.g. projects',
      hint: targetFolder ? `Location: ${targetFolder}/` : 'Location: workspace root',
      confirmLabel: 'Create',
      selectMode: 'end',
    })
    if (name === null) return
    creating = true
    clearWorkspaceMessage()
    try {
      if (kind === 'note') await api.create_note(id, targetFolder, name)
      else await api.create_directory(id, targetFolder, name)
      if (id === workspaceId) {
        if (targetFolder && !expandedFolders.includes(targetFolder)) {
          expandedFolders = [...expandedFolders, targetFolder]
          applySnapshot(await api.set_directory_visible(id, targetFolder, true))
        }
        await syncTree()
      }
    } catch (error) {
      if (id === workspaceId) setWorkspaceMessage('Could not create the item. Check its name, location, and whether it already exists.')
      console.error(error)
    } finally { creating = false }
  }
  function chooseMovePrompt(choice: 'save' | 'cancel') {
    if (movePrompt?.busy) return
    const resolve = movePromptChoice
    movePromptChoice = undefined
    resolve?.(choice)
  }

  async function renameEntry(source: string, isDirectory: boolean) {
    if (!workspaceId || moving || tabsLocked) return
    const normalized = source.replace(/\\/g, '/')
    const slash = normalized.lastIndexOf('/')
    const parent = slash >= 0 ? normalized.slice(0, slash) : ''
    const currentName = slash >= 0 ? normalized.slice(slash + 1) : normalized
    const raw = await askInputPrompt({
      title: isDirectory ? 'Rename folder' : 'Rename file',
      initialValue: currentName,
      confirmLabel: 'Rename',
      selectMode: isDirectory ? 'all' : 'stem',
    })
    if (raw === null) return
    const trimmed = raw.trim()
    if (!trimmed) {
      setWorkspaceMessage('Name cannot be empty.')
      return
    }
    if (trimmed.includes('/') || trimmed.includes('\\')) {
      setWorkspaceMessage('Rename cannot contain path separators. Use Move to change folders.')
      return
    }
    if (trimmed === currentName) return
    const destination = parent ? `${parent}/${trimmed}` : trimmed
    await performMove(normalized, destination, isDirectory)
  }

  async function moveEntry(source: string, isDirectory = false) {
    if (!workspaceId || moving || tabsLocked) return
    const normalized = source.replace(/\\/g, '/')
    const raw = await askInputPrompt({
      title: isDirectory ? 'Move folder' : 'Move file',
      initialValue: normalized,
      hint: 'Workspace-relative path (e.g. folder/note.md)',
      confirmLabel: 'Move',
      selectMode: 'all',
    })
    if (raw === null) return
    const destination = raw.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    if (!destination) {
      setWorkspaceMessage('Destination path cannot be empty.')
      return
    }
    if (destination === normalized) return
    await performMove(normalized, destination, isDirectory)
  }

  async function dropMoveEntry(source: string, targetDir: string, isDirectory: boolean) {
    if (!workspaceId || moving || tabsLocked) return
    const normalizedSource = source.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    const normalizedTarget = targetDir.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    const baseName = normalizedSource.split('/').pop() ?? ''
    if (!baseName) return
    const destination = normalizedTarget ? `${normalizedTarget}/${baseName}` : baseName
    if (notePathKey(destination) === notePathKey(normalizedSource)) return
    if (isDirectory) {
      const sourceKey = notePathKey(normalizedSource)
      const targetKey = notePathKey(normalizedTarget)
      if (targetKey === sourceKey || targetKey.startsWith(`${sourceKey}/`)) return
    }
    await performMove(normalizedSource, destination, isDirectory)
  }

  async function performMove(source: string, destination: string, isDirectory: boolean) {
    const requestedWorkspaceId = workspaceId
    return serializeTabAction(async () => {
      const api = window.pywebview?.api
      const id = requestedWorkspaceId
      if (!api || !id || id !== workspaceId || moving || tabsLocked) return
      if (!isDirectory) {
        const sourceKind = fileOpenKind(source)
        const destKind = fileOpenKind(destination)
        if (sourceKind !== destKind) {
          setWorkspaceMessage(sourceKind === 'markdown'
            ? 'A Markdown note must keep its .md extension.'
            : (destKind === 'markdown'
              ? 'A non-Markdown file cannot be renamed to .md.'
              : 'Cannot change between text and external file types.'))
          return
        }
      }
      moving = true
      tabsLocked = true
      deferredExternalCheck = false
      clearWorkspaceMessage()
      let moved = false
      let movedDestination = destination
      try {
        await tick()
        const affectedTabs = noteTabs.filter((tab) =>
          (automaticLinkUpdate && tab.kind === 'markdown') || isPathUnderMove(tab.path, source),
        )
        const inFlight = affectedTabs.filter((tab) => editors[tab.key]?.closeStatus().saving)
        if (inFlight.length) {
          await Promise.all(inFlight.map((tab) => editors[tab.key]?.waitForSave()))
          await tick()
        }
        const dirtyTabs = affectedTabs.filter((tab) => {
          const status = editors[tab.key]?.closeStatus() ?? tabStatuses[tab.key]
          return status?.dirty || status?.saving || status?.conflict
        })
        if (dirtyTabs.length) {
          movePrompt = { paths: dirtyTabs.map((tab) => tab.path), error: '', busy: false }
          const choice = await new Promise<'save' | 'cancel'>((resolve) => { movePromptChoice = resolve })
          if (choice === 'cancel') return
          movePrompt = { paths: dirtyTabs.map((tab) => tab.path), error: '', busy: true }
          const results = await Promise.all(dirtyTabs.map(async (tab) => {
            const instance = editors[tab.key]
            if (!instance) return false
            const status = instance.closeStatus()
            if (status.conflict) return false
            if (!status.dirty && !status.saving) return true
            return instance.save()
          }))
          await tick()
          const stillUnsaved = affectedTabs.filter((tab) => {
            const status = editors[tab.key]?.closeStatus() ?? tabStatuses[tab.key]
            return status?.dirty || status?.saving || status?.conflict
          })
          if (!results.every(Boolean) || stillUnsaved.length > 0) {
            setWorkspaceMessage(`Could not save before moving: ${stillUnsaved.map((tab) => tab.path).join(', ')}. Resolve any errors or conflicts first.`)
            return
          }
          movePrompt = null
        }

        const moveResult = await executeWorkspaceMove(
          api,
          id,
          source,
          destination,
          automaticLinkUpdate,
          (progressText) => setWorkspaceMessage(progressText, 'progress'),
        )
        moved = true
        movedDestination = moveResult.destination
        const result = {
          destination: moveResult.destination,
          updated: moveResult.updated,
          failures: moveResult.failures,
          historyFailures: moveResult.historyFailures,
        }
        const rewrittenByKey = moveResult.rewrittenByKey
        const updatedKeys = moveResult.updatedKeys

        noteTabs = noteTabs.map((tab) => {
          if (!isPathUnderMove(tab.path, source)) return tab
          const nextPath = rebaseMovedPath(tab.path, source, result.destination)
          const editor = editors[tab.key]
          if (editor) editor.relocatePath(nextPath)
          else pendingInitialSnapshots.delete(tab.key)
          return { ...tab, path: nextPath }
        })
        navHistory = navHistory.map((path) => rebaseMovedPath(path, source, result.destination))

        const prevExpanded = new Set(expandedFolders)
        const nextExpanded: string[] = []
        const addExpanded = (folder: string) => {
          if (folder && !nextExpanded.includes(folder)) nextExpanded.push(folder)
        }
        for (const folder of expandedFolders) {
          if (isPathUnderMove(folder, source)) addExpanded(rebaseMovedPath(folder, source, result.destination))
          else addExpanded(folder)
        }
        for (const parent of parentDirectories(result.destination)) addExpanded(parent)
        if (isDirectory && prevExpanded.has(source)) addExpanded(result.destination)
        expandedFolders = nextExpanded
        const syncErrors: string[] = []
        let folderSyncFailed = false
        for (const folder of nextExpanded) {
          if (!prevExpanded.has(folder)) {
            try { applySnapshot(await api.set_directory_visible(id, folder, true)) } catch (error) {
              folderSyncFailed = true
              console.error(error)
            }
          }
        }
        if (folderSyncFailed) syncErrors.push('Could not expand moved folders.')

        if (!(await updateOpenNotes(noteTabs, id))) {
          syncErrors.push('Could not update the open file list.')
        }
        await tick()
        for (const tab of noteTabs) {
          const key = notePathKey(tab.path)
          if (updatedKeys.has(key)) {
            const editor = editors[tab.key]
            if (editor) await editor.reloadAfterMove(rewrittenByKey.get(key))
            else pendingInitialSnapshots.delete(tab.key)
          }
        }
        if (!(await syncTree())) {
          syncErrors.push('Could not refresh the file tree.')
        }
        const skippedItems = moveResult.skipped
        const shownSkipped = skippedItems.slice(0, 5)
        const remainingSkipped = skippedItems.length - shownSkipped.length
        const skippedNote = skippedItems.length
          ? ` Skipped link updates: ${shownSkipped.map((item) => `${item.path}: ${item.reason}`).join('; ')}${remainingSkipped > 0 ? `; and ${remainingSkipped} more` : ''}.`
          : ''
        const syncNote = syncErrors.length ? ` Interface sync issues: ${syncErrors.join(' ')}` : ''
        const historyFailureNote = result.historyFailures.length
          ? ` Local History could not follow the move for ${result.historyFailures.map((item) => `${item.sourcePath} → ${item.destinationPath}: ${item.error}`).join('; ')}. The move completed, and those snapshots remain stored under their old path keys.`
          : ''
        if (result.failures.length || result.historyFailures.length) {
          const linkFailureNote = result.failures.length
            ? ` Moved, but some notes could not be updated: ${result.failures.map((item) => `${item.path}: ${item.error}`).join('; ')}.`
            : ' Moved.'
          setWorkspaceMessage(
            `${linkFailureNote}${historyFailureNote}${skippedNote}${syncNote}`,
            'warning',
          )
        } else if (skippedItems.length) {
          const updatedNote = result.updated.length > 0 ? ` Updated links in ${result.updated.length} notes.` : ''
          setWorkspaceMessage(
            `Moved.${updatedNote}${skippedNote}${syncNote}`,
            'warning',
          )
        } else if (syncErrors.length) {
          setWorkspaceMessage(
            `Moved to ${result.destination}, but the interface could not finish syncing: ${syncErrors.join(' ')}`,
            'warning',
          )
        } else {
          setWorkspaceMessage(
            automaticLinkUpdate ? `Moved. Updated links in ${result.updated.length} notes.` : 'Moved.',
            'info',
          )
        }
      } catch (error) {
        if (moved) {
          setWorkspaceMessage(
            `Moved to ${movedDestination}, but the interface could not finish syncing: ${String(error)}`,
            'warning',
          )
        } else {
          setWorkspaceMessage(`Could not complete the move: ${String(error)}`, 'error')
        }
        console.error(error)
      } finally {
        movePromptChoice = undefined
        movePrompt = null
        moving = false
        tabsLocked = false
        if (moved || deferredExternalCheck) {
          deferredExternalCheck = false
          await checkRegisteredNotes()
        }
      }
    })
  }
  function chooseDeletePrompt(choice: 'confirm' | 'cancel') {
    const resolve = deletePromptChoice
    deletePromptChoice = undefined
    resolve?.(choice)
  }

  async function setDefaultNoteMode(mode: NoteMode) {
    const api = window.pywebview?.api
    const id = workspaceId
    if (!api || !id || loadingWorkspace || defaultNoteModeSaving || mode === defaultNoteMode) return
    defaultNoteModeSaving = true
    defaultNoteModeError = ''
    try {
      await api.set_default_note_mode(id, mode)
      if (id === workspaceId) defaultNoteMode = mode
    } catch (error) {
      if (id === workspaceId) defaultNoteModeError = 'Could not save the default Markdown note mode.'
      console.error(error)
    } finally {
      defaultNoteModeSaving = false
    }
  }

  async function setDeletionMode(mode: SupportedDeletionMode) {
    const api = window.pywebview?.api
    const id = workspaceId
    if (!api?.set_deletion_mode || !id || deletionModeSaving || moving || tabsLocked) return
    deletionModeSaving = true
    deletionModeMessage = ''
    try {
      await api.set_deletion_mode(id, mode)
      if (id !== workspaceId) return
      deletionMode = mode
      deletionModeMessage = 'Deletion mode saved.'
    } catch (error) {
      if (id === workspaceId) deletionModeMessage = 'Could not save deletion mode.'
      console.error(error)
    } finally {
      if (id === workspaceId) deletionModeSaving = false
    }
  }

  async function setAutomaticLinkUpdate(enabled: boolean) {
    const api = window.pywebview?.api
    const id = workspaceId
    if (!api?.set_automatic_link_update || !id || automaticLinkUpdateSaving || moving || tabsLocked) return
    automaticLinkUpdateSaving = true
    linkUpdateMessage = ''
    try {
      await api.set_automatic_link_update(id, enabled)
      if (id !== workspaceId) return
      automaticLinkUpdate = enabled
      linkUpdateMessage = enabled ? 'Automatic link updates enabled.' : 'Automatic link updates disabled.'
    } catch (error) {
      if (id === workspaceId) linkUpdateMessage = 'Could not save automatic link update setting.'
      console.error(error)
    } finally {
      if (id === workspaceId) automaticLinkUpdateSaving = false
    }
  }

  async function setLinkUpdateScope(scope: LinkUpdateScope) {
    const api = window.pywebview?.api
    const id = workspaceId
    if (!api?.set_link_update_scope || !id || linkUpdateScopeSaving || moving || tabsLocked) return
    linkUpdateScopeSaving = true
    linkUpdateMessage = ''
    try {
      await api.set_link_update_scope(id, scope)
      if (id !== workspaceId) return
      linkUpdateScope = scope
      linkUpdateMessage = 'Link update scope saved.'
    } catch (error) {
      if (id === workspaceId) linkUpdateMessage = 'Could not save link update scope.'
      console.error(error)
    } finally {
      if (id === workspaceId) linkUpdateScopeSaving = false
    }
  }

  async function deleteEntry(targetPath: string, isDirectory: boolean) {
    const requestedWorkspaceId = workspaceId
    const normalized = targetPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    if (!requestedWorkspaceId || moving || tabsLocked || deletionModeSaving || deletePrompt || bulkClose || movePrompt) return
    if (isProtectedPath(normalized)) {
      setWorkspaceMessage('Workspace settings folder cannot be deleted.')
      return
    }
    if (deletionMode !== 'recycle_bin' && deletionMode !== 'permanent') {
      setWorkspaceMessage('Custom trash folder deletion is not supported yet. Choose System recycle bin or Permanently delete in Settings.')
      return
    }
    const activeMode: SupportedDeletionMode = deletionMode
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    return serializeTabAction(async () => {
      const api = window.pywebview?.api
      const id = requestedWorkspaceId
      if (!api?.delete_entry || !id || id !== workspaceId || moving || tabsLocked || deletionModeSaving) return
      moving = true
      tabsLocked = true
      deferredExternalCheck = false
      clearWorkspaceMessage()
      let deleted = false
      const displayName = normalized.split('/').pop() ?? normalized
      try {
        await tick()
        const matchesDeleted = (candidate: string) => (
          isDirectory
            ? isPathUnderMove(candidate, normalized)
            : notePathKey(candidate) === notePathKey(normalized)
        )
        const affectedTabs = noteTabs.filter((tab) => matchesDeleted(tab.path))
        if (affectedTabs.length) {
          await Promise.all(affectedTabs.map((tab) => editors[tab.key]?.waitForLoad()))
          const inFlight = affectedTabs.filter((tab) => editors[tab.key]?.closeStatus().saving)
          if (inFlight.length) {
            await Promise.all(inFlight.map((tab) => editors[tab.key]?.waitForSave()))
          }
          await tick()
        }
        const dirtyTabs = affectedTabs.filter((tab) => {
          const status = editors[tab.key]?.closeStatus() ?? tabStatuses[tab.key]
          return status?.dirty || status?.saving || status?.conflict
        })

        deletePrompt = {
          path: normalized,
          isDirectory,
          mode: activeMode,
          dirtyPaths: dirtyTabs.map((tab) => tab.path),
          busy: false,
        }
        await tick()
        const choice = await new Promise<'confirm' | 'cancel'>((resolve) => { deletePromptChoice = resolve })
        if (choice === 'cancel') return

        deletePrompt = { ...deletePrompt, busy: true }
        const result = await api.delete_entry(id, normalized, activeMode)
        deleted = true
        deletePrompt = null

        const removedKeys = new Set(affectedTabs.map((tab) => tab.key))
        const syncErrors: string[] = []
        if (removedKeys.size > 0) {
          const results = await Promise.all(affectedTabs.map((tab) => editors[tab.key]?.discardForClose() ?? true))
          if (!results.every(Boolean)) syncErrors.push('Some recovery drafts could not be discarded.')
          const remainingTabs = noteTabs.filter((tab) => !removedKeys.has(tab.key))
          noteTabs = remainingTabs
          for (const key of removedKeys) {
            delete documentInfo[key]
            delete tabStatuses[key]
            delete tabOutlines[key]
          }
          splitLayout = removeTabs(splitLayout, removedKeys)
        }

        expandedFolders = expandedFolders.filter((folder) => !matchesDeleted(folder))
        if (creationFolder && matchesDeleted(creationFolder) && !result.warning) {
          creationFolder = ''
          creationFolderInput = '.'
        }

        if (!(await updateOpenNotes(noteTabs, id))) {
          syncErrors.push('Could not update the open file list.')
        }
        await tick()
        if (!(await syncTree())) {
          syncErrors.push('Could not refresh the file tree.')
        }

        const syncNote = syncErrors.length ? ` Interface sync issues: ${syncErrors.join(' ')}` : ''
        if (result.warning) {
          setWorkspaceMessage(`${result.warning}${syncNote}`, 'warning')
        } else if (syncErrors.length) {
          setWorkspaceMessage(
            `Deleted "${displayName}", but the interface could not finish syncing: ${syncErrors.join(' ')}`,
            'warning',
          )
        } else {
          setWorkspaceMessage(
            result.mode === 'permanent'
              ? `Permanently deleted "${displayName}".`
              : `Moved "${displayName}" to Recycle Bin.`,
            'info',
          )
        }
      } catch (error) {
        if (!deleted) {
          await syncTree()
          setWorkspaceMessage(`Could not delete "${displayName}": ${String(error)}`, 'error')
        } else {
          setWorkspaceMessage(
            `Deleted "${displayName}", but the interface could not finish syncing: ${String(error)}`,
            'warning',
          )
        }
        console.error(error)
      } finally {
        deletePromptChoice = undefined
        deletePrompt = null
        moving = false
        tabsLocked = false
        if (deleted || deferredExternalCheck) {
          deferredExternalCheck = false
          await checkRegisteredNotes()
        }
        if (previousFocus?.isConnected) {
          await tick()
          previousFocus.focus()
        }
      }
    })
  }

  async function changeSortMode(mode: SortMode) {
    const api = window.pywebview?.api
    const id = workspaceId
    if (!api || !id) return
    try {
      const snapshot = await api.set_tree_sort(id, mode)
      if (id !== workspaceId) return
      sortMode = mode
      clearWorkspaceMessage()
      applySnapshot(snapshot)
    } catch (error) {
      if (id === workspaceId) setWorkspaceMessage('Could not change sorting.')
      console.error(error)
    }
  }
  async function saveCreationFolder() {
    const id = workspaceId
    if (!id) return
    try {
      const folder = creationFolderInput.trim() || '.'
      await window.pywebview?.api?.set_new_items_folder(id, folder)
      if (id !== workspaceId) return
      creationFolder = folder === '.' ? '' : folder
      creationFolderInput = folder
      folderSettingsMessage = 'Default folder saved.'
    } catch (error) { folderSettingsMessage = 'Choose an existing folder inside the workspace.'; console.error(error) }
  }
  async function saveAttachmentFolder(folder?: string): Promise<void> {
    const api = window.pywebview?.api
    const id = workspaceId
    if (!api?.set_attachment_folder || !id || attachmentFolderSaving) return
    const requested = (folder ?? attachmentFolderInput).trim()
    attachmentFolderSaving = true
    attachmentFolderMessage = ''
    try {
      const savedFolder = await api.set_attachment_folder(id, requested || null)
      if (id !== workspaceId) return
      attachmentFolder = savedFolder
      attachmentFolderInput = savedFolder
      attachmentFolderMessage = 'Attachment folder saved.'
    } catch (error) {
      if (id === workspaceId) attachmentFolderMessage = 'Choose a workspace-relative folder without links or parent traversal.'
      console.error(error)
    } finally {
      if (id === workspaceId) attachmentFolderSaving = false
    }
  }
  async function saveTemplateSettings(folder: string, dateFormat: string, timeFormat: string): Promise<boolean> {
    const api = window.pywebview?.api
    const id = workspaceId
    if (!api?.set_template_settings || !id || templateSettingsSaving) return false
    templateSettingsMessage = ''
    const dateFormatError = validateTemplateDateFormat(dateFormat)
    if (dateFormatError) {
      const message = `Date format: ${dateFormatError}`
      templateSettingsMessage = message
      if (!settingsTabOpen) setWorkspaceMessage(message, 'error')
      return false
    }
    const timeFormatError = validateTemplateDateFormat(timeFormat)
    if (timeFormatError) {
      const message = `Time format: ${timeFormatError}`
      templateSettingsMessage = message
      if (!settingsTabOpen) setWorkspaceMessage(message, 'error')
      return false
    }
    templateSettingsSaving = true
    try {
      const result = await api.set_template_settings(id, folder.trim() || null, dateFormat, timeFormat)
      if (id !== workspaceId) return false
      templatesFolder = result.templates_folder
      templateDateFormat = result.template_date_format
      templateTimeFormat = result.template_time_format
      templateSettingsMessage = 'Template settings saved.'
      return true
    } catch (error) {
      if (id === workspaceId) {
        const message = error instanceof Error
          ? error.message
          : 'Could not save template settings. Check the folder and date/time formats.'
        templateSettingsMessage = message
        if (!settingsTabOpen) setWorkspaceMessage(message, 'error')
      }
      console.error(error)
      return false
    } finally {
      if (id === workspaceId) templateSettingsSaving = false
    }
  }
  async function configureTemplateFolder(): Promise<boolean> {
    const id = workspaceId
    if (!id) return false
    const value = await askInputPrompt({
      title: 'Templates folder',
      placeholder: 'templates',
      hint: 'Workspace-relative. Leave empty to disable template insertion.',
      initialValue: templatesFolder ?? '',
      confirmLabel: 'Save folder',
      selectMode: 'all',
    })
    if (id !== workspaceId || value === null) return false
    return await saveTemplateSettings(value, templateDateFormat, templateTimeFormat)
  }
  function closeTemplatePicker() {
    const tabKey = templatePicker?.tabKey
    templatePickerGeneration += 1
    templatePicker = null
    if (tabKey) void tick().then(() => editors[tabKey]?.focusEditor?.())
  }
  async function configureFolderFromPicker() {
    closeTemplatePicker()
    if (await configureTemplateFolder() && templatesFolder) await openTemplatePicker()
  }
  async function openTemplatePicker() {
    const api = window.pywebview?.api
    const id = workspaceId
    const tab = activeTab
    if (!api?.list_templates || !id || !tab || tab.kind !== 'markdown' || tabsLocked || moving) return
    if (!templatesFolder && !(await configureTemplateFolder())) return
    if (!templatesFolder) return
    if (id !== workspaceId || tab.key !== activeTabKey) return
    const token = ++templatePickerGeneration
    const picker = {
      token,
      workspaceId: id,
      tabKey: tab.key,
      folder: templatesFolder ?? '',
      files: [] as string[],
      loading: true,
      error: '',
    }
    templatePicker = picker
    try {
      const files = await api.list_templates(id)
      if (token !== templatePickerGeneration || id !== workspaceId || tab.key !== activeTabKey) return
      templatePicker = {
        ...picker,
        files: files.filter((path) => notePathKey(path) !== notePathKey(tab.path)),
        loading: false,
      }
    } catch (error) {
      if (token === templatePickerGeneration) {
        templatePicker = { ...picker, loading: false, error: error instanceof Error ? error.message : 'Could not list templates.' }
      }
    }
  }
  async function insertSelectedTemplate(path: string) {
    const picker = templatePicker
    const api = window.pywebview?.api
    if (!picker || !api || !picker.files.includes(path)) return
    const { token, workspaceId: id, tabKey } = picker
    const tab = noteTabs.find((item) => item.key === tabKey)
    const editor = editors[tabKey]
    if (!tab || tab.kind !== 'markdown' || !editor?.insertTextAtCursor) return
    if (notePathKey(path) === notePathKey(tab.path)) {
      templatePicker = { ...picker, error: 'The current note cannot be inserted as its own template.' }
      return
    }
    try {
      const snapshot = await api.read_template(id, path)
      if (templatePickerGeneration !== token || workspaceId !== id || activeTabKey !== tabKey) return
      const title = tab.path.split(/[\\/]/).pop()?.replace(/\.md$/i, '') ?? tab.path
      const text = interpolateTemplate(snapshot.content, {
        title,
        dateFormat: templateDateFormat,
        timeFormat: templateTimeFormat,
        now: new Date(),
      })
      if (text.length === 0) {
        closeTemplatePicker()
        return
      }
      if (!editor.insertTextAtCursor(text)) {
        templatePicker = { ...picker, error: 'Switch to Live or Source mode before inserting a template.' }
        return
      }
      closeTemplatePicker()
    } catch (error) {
      if (templatePickerGeneration === token) {
        templatePicker = { ...picker, error: error instanceof Error ? error.message : 'Could not read the template.' }
      }
    }
  }
  function insertCurrentTemplateValue(kind: 'date' | 'time') {
    if (activeTab?.kind !== 'markdown' || !activeTabKey) return
    const editor = editors[activeTabKey]
    if (!editor?.insertTextAtCursor) return
    try {
      const now = new Date()
      const format = kind === 'date' ? templateDateFormat : templateTimeFormat
      if (!editor.insertTextAtCursor(formatTemplateDate(now, format))) {
        setWorkspaceMessage('Switch to Live or Source mode before inserting the date or time.', 'warning')
      }
    } catch (error) {
      setWorkspaceMessage(
        error instanceof Error ? error.message : 'The template date/time format is unsupported.',
        'warning',
      )
    }
  }
  async function revealFolder(path: string): Promise<boolean> {
    const id = workspaceId
    const api = window.pywebview?.api
    if (!id || !api) return false
    try {
      const parts = path.split('/').filter(Boolean)
      for (let i = 1; i <= parts.length; i++) {
        const folder = parts.slice(0, i).join('/')
        if (!expandedFolders.includes(folder)) {
          applySnapshot(await api.set_directory_visible(id, folder, true))
          if (id !== workspaceId) return false
          expandedFolders = [...expandedFolders, folder]
        }
      }
      return true
    } catch (error) {
      console.error(error)
      return false
    }
  }
  async function refreshTree(path: string | null) {
    const api = window.pywebview?.api
    const id = workspaceId
    if (!api || !id) return
    try { applySnapshot(await api.refresh_tree(id, path)) }
    catch (error) { if (id === workspaceId) { setWorkspaceMessage('Could not refresh the file tree.'); console.error(error) } }
  }
</script>

<main class="app-shell">
  <TopBar
    {filePanelOpen}
    {outlineOpen}
    {activeDocumentKind}
    {activeViewSettings}
    bind:viewMenuOpen
    {zoomPercent}
    inert={modalOpen}
    onToggleFilePanel={toggleFilePanel}
    onToggleOutlinePanel={toggleOutlinePanel}
    onToggleEditorViewSetting={toggleEditorViewSetting}
    onZoomIn={handleZoomIn}
    onZoomOut={handleZoomOut}
    onResetZoom={handleResetZoom}
  >
    {#snippet center()}
      <CommandSearch
        bind:this={commandSearch}
        {workspaceId}
        {indexRevision}
        indexState={indexStatus.state}
        {moving}
        {fileIconFor}
        searchShortcut={effectiveShortcuts.search ? formatShortcutDisplay(effectiveShortcuts.search) : ''}
        commands={paletteCommands}
        prefixes={effectivePalettePrefixes}
        activeHeadings={activeOutline ?? []}
        {activeDocumentKind}
        activeDocumentLines={activeDocumentInfo?.lines ?? null}
        modeShortcuts={{
          command: effectiveShortcuts.command_palette ? formatShortcutDisplay(effectiveShortcuts.command_palette) : '',
          content: effectiveShortcuts.content_search ? formatShortcutDisplay(effectiveShortcuts.content_search) : '',
        }}
        onJumpHeading={jumpToHeading}
        onGoToLine={(line) => { if (activeTabKey) void editors[activeTabKey]?.navigateToLocation?.(line, 1) }}
        getDirtySnapshots={collectDirtySnapshots}
        onFilesReplaced={() => void checkRegisteredNotes()}
        onOpen={closeOpenPopups}
        onOpenFile={(path, newTab, location) => openFile(path, undefined, { newTab, location })}
        onRevealFolder={revealFolder}
        onDeleteEntry={(path, isDirectory) => deleteEntry(path, isDirectory)}
        onContextMenu={handleTreeContextMenu}
      />
    {/snippet}
  </TopBar>

  <div class="workspace-layout" class:files-hidden={!filePanelOpen} class:outline-open={showRightPanel} bind:clientWidth={layoutWidth} style:--files-width={`${panelWidths.files}px`} style:--contents-width={`${panelWidths.contents}px`} inert={modalOpen}>
    <nav class="activity-bar" aria-label="Application tools">
      <button class="activity-button" class:active={filePanelOpen} onclick={() => filePanelOpen = true} aria-label="Files" aria-pressed={filePanelOpen} title="Files"><Icon name="folder" /></button>
      <button type="button" class="activity-button" onclick={() => handleOpenSearch()} aria-label="Search" title={effectiveShortcuts.search ? `Search (${formatShortcutDisplay(effectiveShortcuts.search)})` : 'Search'}><Icon name="search" size={18} /></button>
      <button class="activity-button" disabled aria-label="Graph view" title="Graph view is not available yet"><Icon name="network" /></button>
      <div class="activity-spacer"></div>
      <details bind:open={settingsOpen} class="settings-menu">
        <summary class="activity-button" aria-label="Settings" title={effectiveShortcuts.open_settings ? `Settings (${formatShortcutDisplay(effectiveShortcuts.open_settings)})` : 'Settings'}><Icon name="settings" /></summary>
        <PopupMenu class="settings-content">
          <button class="popup-menu-item" aria-label="Open Settings" onclick={openSettingsTab}><span>Settings...</span></button>
          <div class="popup-menu-divider"></div>
          <label class="popup-menu-item quick-setting"><input type="checkbox" checked={editorPreferences.autosave} disabled={!editorPreferencesLoaded || editorPreferenceSaving.autosave} onchange={(event) => setEditorPreference('autosave', event.currentTarget)} /><span>Autosave</span>{#if editorPreferences.autosave}<span class="popup-menu-mark" aria-hidden="true"><Icon name="check" size={14} /></span>{/if}</label>
          <label class="popup-menu-item quick-setting"><input type="checkbox" checked={editorPreferences.auto_reload} disabled={!editorPreferencesLoaded || editorPreferenceSaving.auto_reload} onchange={(event) => setEditorPreference('auto_reload', event.currentTarget)} /><span>Auto-reload unchanged notes</span>{#if editorPreferences.auto_reload}<span class="popup-menu-mark" aria-hidden="true"><Icon name="check" size={14} /></span>{/if}</label>
          {#if settingsMessage}<p role="alert">{settingsMessage}</p>{/if}
        </PopupMenu>
      </details>
    </nav>

    <FileTreePanel
      open={filePanelOpen}
      width={panelWidths.files}
      {workspaceId}
      {loadingWorkspace}
      {directories}
      {expandedFolders}
      {sortMode}
      {activeFileKey}
      {watcherError}
      {creating}
      {moving}
      {fileIconFor}
      normalizePathKey={notePathKey}
      onResize={(width) => resizePanel('left', width)}
      onOpenFile={(path, newTab) => openFile(path, undefined, { newTab })}
      onToggleFolder={toggleFolder}
      onChangeSort={changeSortMode}
      onRefresh={refreshTree}
      onCreateEntry={(kind) => createEntry(kind)}
      onDeleteEntry={(path, isDirectory) => deleteEntry(path, isDirectory)}
      onDropMove={dropMoveEntry}
      onContextMenu={handleTreeContextMenu}
    >
      {#snippet footer()}
        <footer class="sidebar-footer">
          <details bind:this={workspacePicker} class="workspace-picker">
            <summary title={selectedWorkspace ?? 'Select workspace'}><span>{workspaceName || 'Select workspace'}</span><Icon name="chevron-down" size={16} /></summary>
            <PopupMenu class="workspace-picker-menu">
              <strong>Workspaces</strong>
              {#if workspacesLoaded && workspaces.length === 0}<p class="empty-workspaces">No saved workspaces.</p>{/if}
              {#each workspaces as workspace}
                <button class="popup-menu-item workspace-option" class:selected={selectedWorkspace === workspace} aria-label={workspace} aria-current={selectedWorkspace === workspace ? 'page' : undefined} onclick={() => selectWorkspace(workspace)} disabled={loadingWorkspace || moving || appearanceSaving || deletionModeSaving || workspaceListBusy} title={workspace}><span class="workspace-option-details"><span class="workspace-option-name">{workspaceLabel(workspace)}</span><span class="workspace-option-path">{workspace}</span></span>{#if selectedWorkspace === workspace}<span class="popup-menu-mark" aria-hidden="true"><Icon name="check" size={14} /></span>{/if}</button>
              {/each}
            </PopupMenu>
          </details>
        </footer>
      {/snippet}
    </FileTreePanel>

    <section class="document-host" aria-label="Open documents">
      {#if openTabs}
        <div
          class="document-host-grid"
          class:split-open={splitOpen}
          bind:this={splitHostEl}
          style:--split-left={`${Math.round(splitRatio * 1000) / 10}fr`}
          style:--split-right={`${Math.round((1 - splitRatio) * 1000) / 10}fr`}
        >
          <div class="document-pane pane-left" aria-hidden="true"></div>
          {#if splitOpen}
            <div class="document-pane pane-right" aria-hidden="true"></div>
          {/if}
          <PaneTabBar
            pane="left"
            tabs={leftPaneTabs}
            activeKey={splitLayout.panes.left.activeKey}
            focused={focusedPane === 'left'}
            {splitOpen}
            {tabsLocked}
            activeKind={leftActiveKind}
            onFocusPane={handleFocusPane}
            onActivateTab={activateNote}
            onCloseTab={(key) => void closeNoteTab(key)}
            onTabContextMenu={openTabContextMenu}
            onTabContextKeydown={(event, key, filePath) => handleContextKeydown(event, 'Tab actions', () => tabContextItems(key, filePath))}
          />
          {#if splitOpen}
            <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
            <div
              class="split-resize-handle"
              class:dragging={splitDragging}
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize split view"
              aria-valuenow={Math.round(splitRatio * 100)}
              aria-valuemin={20}
              aria-valuemax={80}
              tabindex="0"
              onpointerdown={beginSplitResize}
              onkeydown={handleSplitResizeKeydown}
            ></div>
            <PaneTabBar
              pane="right"
              tabs={rightPaneTabs}
              activeKey={splitLayout.panes.right.activeKey}
              focused={focusedPane === 'right'}
              {splitOpen}
              {tabsLocked}
              activeKind={rightActiveKind}
              onFocusPane={handleFocusPane}
              onActivateTab={activateNote}
              onCloseTab={(key) => void closeNoteTab(key)}
              onTabContextMenu={openTabContextMenu}
              onTabContextKeydown={(event, key, filePath) => handleContextKeydown(event, 'Tab actions', () => tabContextItems(key, filePath))}
            />
          {/if}
          {#each (splitOpen ? ['left', 'right'] : ['left']) as paneId}
            {@const pane = paneId as PaneId}
            {#if !splitLayout.panes[pane].activeKey}
              <!-- svelte-ignore a11y_no_static_element_interactions -->
              <div class="pane-editor-slot empty-state" class:pane-left={pane === 'left'} class:pane-right={pane === 'right'} data-pane={pane} onpointerdown={() => handleFocusPane(pane)}>
                <h2>No file open</h2><p>Choose a file from the workspace tree.</p>
              </div>
            {/if}
          {/each}
          {#each noteTabs as tab (tab.key)}
            {@const pane = findTabPane(splitLayout, tab.key) ?? 'left'}
            {@const visible = isTabVisible(tab.key)}
            {@const mounted = visible || mountedTabKeys.has(tab.key)}
            <!-- svelte-ignore a11y_no_static_element_interactions -->
            <div
              class="pane-editor-slot"
              class:pane-left={pane === 'left'}
              class:pane-right={pane === 'right'}
              class:pane-focused={pane === focusedPane}
              class:inactive={!visible}
              data-pane={pane}
              onpointerdown={() => handleFocusPane(pane)}
              onfocusin={() => handleFocusPane(pane)}
            >
              {#if mounted}
              {#if tab.kind === 'markdown'}
                <NoteEditor
                  bind:this={editors[tab.key]}
                  tabKey={tab.key}
                  notePath={tab.path}
                  defaultMode={defaultNoteMode}
                  active={visible}
                  freezeEditors={tabsLocked}
                  workspaceId={workspaceId ?? ''}
                  {workspaceName}
                  {workspaceMediaUrl}
                  {workspaceFileReadUrl}
                  {editorPreferences}
                  showLineNumbers={editorViewSettings.markdown.lineNumbers}
                  wordWrap={editorViewSettings.markdown.wordWrap}
                  {tabSize}
                  {selectionToolbar}
                  {highlightColors}
                  readSurface={appearance.surface_mode}
                  onSetReadSurface={(surface) => setAppearance({ surface_mode: surface })}
                  pageWidth={appearance.page_width}
                  {pageWidthPresets}
                  onSetPageWidth={(width) => setAppearance({ page_width: width })}
                  {canGoBack}
                  {canGoForward}
                  onNavigateBack={navigateBack}
                  onNavigateForward={navigateForward}
                  onRename={() => void renameEntry(tab.path, false)}
                  onOpenFile={openFile}
                  takeInitialSnapshot={() => takeInitialSnapshot(tab.key)}
                  onStatusChange={updateTabStatus}
                  onDocumentInfo={updateDocumentInfo}
                  onOutlineChange={updateTabOutline}
                />
              {:else}
                <TextEditor
                  bind:this={editors[tab.key]}
                  tabKey={tab.key}
                  filePath={tab.path}
                  takeInitialSnapshot={() => takeInitialSnapshot(tab.key)}
                  active={visible}
                  freezeEditors={tabsLocked}
                  workspaceId={workspaceId ?? ''}
                  {workspaceName}
                  {workspaceFileReadUrl}
                  {editorPreferences}
                  showLineNumbers={editorViewSettings.text.lineNumbers}
                  wordWrap={editorViewSettings.text.wordWrap}
                  {tabSize}
                  {canGoBack}
                  {canGoForward}
                  onNavigateBack={navigateBack}
                  onNavigateForward={navigateForward}
                  onRename={() => void renameEntry(tab.path, false)}
                  onStatusChange={updateTabStatus}
                  onDocumentInfo={updateDocumentInfo}
                />
              {/if}
              {/if}
            </div>
          {/each}
        </div>
      {:else if workspaceId}
        <section class="empty-state"><h2>No note selected</h2><p>Choose a Markdown file from the workspace tree.</p></section>
      {:else if selectedWorkspace}
        <section class="empty-state"><h2>No note selected</h2><p>Choose a workspace to see its files.</p></section>
      {:else if !loadingWorkspace}
        <section class="empty-state" aria-live="polite">
          <h2>Select a workspace</h2><p>Choose a workspace from the file panel.</p>
        </section>
      {/if}
      {#if workspaceId && !loadingWorkspace}
        {#key workspaceId}
          <DraftRecovery
            {workspaceId}
            openPaths={noteTabs.map((tab) => tab.path)}
            normalizePath={notePathKey}
            listPaths={(id) => window.pywebview?.api?.list_draft_paths?.(id) ?? Promise.resolve([])}
            getDraft={(id, path) => window.pywebview?.api?.get_drafts?.(id, path) ?? Promise.resolve([])}
            discard={(id, path, revision) => window.pywebview?.api?.discard_draft?.(id, path, revision) ?? Promise.reject(new Error('Draft storage unavailable'))}
          />
        {/key}
      {/if}
      {#if unopenableFile}
        {@const blocked = unopenableFile}
        <div role="alert" class="workspace-notice-banner">
          <span>{blocked.message}</span>
          <span class="workspace-notice-actions">
            <button onclick={() => { void openTreeFile(blocked.path); unopenableFile = null }}>Open with default app</button>
            <button onclick={() => { unopenableFile = null }}>Dismiss</button>
          </span>
        </div>
      {/if}
      {#if workspaceNotice}
        <div role={workspaceNotice.kind === 'error' || workspaceNotice.kind === 'warning' ? 'alert' : 'status'} class="workspace-message" class:warning={workspaceNotice.kind === 'warning'} class:error={workspaceNotice.kind === 'error'}>
          <span>{workspaceNotice.text}</span>
          {#if workspaceNotice.kind !== 'progress'}<button type="button" class="workspace-message-dismiss" aria-label="Dismiss notification" onclick={clearWorkspaceMessage}><Icon name="x" size={14} /></button>{/if}
        </div>
      {/if}
    </section>

    <OutlinePanel
      open={showRightPanel}
      noteKey={activeMarkdownKey}
      notePath={activeMarkdownPath}
      headings={activeOutline}
      {indexStatus}
      {backlinks}
      {outgoingLinks}
      {unresolvedLinks}
      {backlinksLoading}
      {unresolvedLoading}
      {backlinksError}
      {outgoingError}
      {unresolvedError}
      width={panelWidths.contents}
      onResize={(width) => resizePanel('right', width)}
      onJump={jumpToHeading}
      onOpenBacklink={(link, newTab) => openFile(link.source, undefined, { newTab, location: { line: link.line, column: link.column } })}
      onOpenOutgoingLink={(link, newTab) =>
        link.resolved
          ? openFile(link.target, link.fragment || undefined, { newTab })
          : openFile(link.source, undefined, { newTab, location: { line: link.line, column: link.column } })}
      onRebuildIndex={rebuildBacklinkIndex}
    />
  </div>
  <footer class="status-bar">
    <span class="status-path" title={selectedNote ?? selectedWorkspace ?? ''}>{selectedNote ?? selectedWorkspace ?? 'No workspace selected'}</span>
    {#if activeDocumentInfo && activeTab}
      <div class="status-details" aria-label="Active document information">
        <span title="Unicode code points, including line endings">{activeDocumentInfo.characters.toLocaleString()} chars · {activeDocumentInfo.lines.toLocaleString()} lines</span>
        {#if activeDocumentInfo.cursor}
          <span>Ln {activeDocumentInfo.cursor.line}, Col {activeDocumentInfo.cursor.column}{#if activeDocumentInfo.cursor.selected} · Sel: {activeDocumentInfo.cursor.selected} chars{/if}</span>
        {/if}
        <span>{activeDocumentInfo.encoding}</span>
        {#if activeDocumentInfo.lineEnding}<span>{activeDocumentInfo.lineEnding}</span>{/if}
        <span>{activeDocumentInfo.language}</span>
      </div>
    {/if}
  </footer>
  <AppDialogs
    {bulkClose}
    {movePrompt}
    {deletePrompt}
    onBulkCloseChoice={chooseBulkClose}
    onMovePromptChoice={chooseMovePrompt}
    onDeletePromptChoice={chooseDeletePrompt}
  />
  <DiffViewer
    open={diffPayload !== null}
    title={diffPayload?.title ?? ''}
    beforeLabel={diffPayload?.beforeLabel ?? ''}
    afterLabel={diffPayload?.afterLabel ?? ''}
    beforeText={diffPayload?.beforeText ?? ''}
    afterText={diffPayload?.afterText ?? ''}
    onClose={closeDiff}
  />
  {#if localHistoryPayload}
    {@const history = localHistoryPayload}
    <LocalHistory
      open={true}
      workspaceId={history.workspaceId}
      path={history.path}
      editorVersion={history.editorVersion}
      currentText={history.currentText}
      canRestore={() => history.editor.canRestoreSavedVersion?.() ?? false}
      onCompare={(snapshot) => compareHistorySnapshot(history.token, snapshot)}
      onRestored={(snapshot) => handleHistoryRestored(history.token, history.editor, snapshot)}
      onRestoreError={() => handleHistoryRestoreError(history.token, history.editor)}
      onCopyCreated={() => refreshTree(null)}
      onClose={() => closeLocalHistory(history.token)}
    />
  {/if}
  {#if templatePicker}
    <TemplatePicker
      folder={templatePicker.folder}
      files={templatePicker.files}
      loading={templatePicker.loading}
      error={templatePicker.error}
      onSelect={insertSelectedTemplate}
      onConfigureFolder={configureFolderFromPicker}
      onClose={closeTemplatePicker}
    />
  {/if}
  {#if settingsTabOpen}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="settings-modal-backdrop" onpointerdown={(event) => { if (event.target === event.currentTarget) closeSettingsTab() }}>
      <div class="settings-modal" role="dialog" aria-modal="true" aria-label="Settings">
        <button type="button" class="icon-button settings-modal-close" aria-label="Close Settings" title="Close Settings (Esc)" onclick={closeSettingsTab}><Icon name="x" size={16} /></button>
        <SettingsView
          active={true}
          {workspaceId}
          {workspaces}
          {selectedWorkspace}
          {workspaceListBusy}
          {previousWorkspacePath}
          onManageWorkspace={manageWorkspace}
          {appearance}
          {appearanceSaving}
          {editorPreferences}
          {editorPreferencesLoaded}
          {tabSize}
          {selectionToolbar}
          {selectionToolbarSaving}
          {selectionToolbarMessage}
          {highlightColors}
          {highlightColorsSaving}
          {highlightColorsMessage}
          {tabSizeSaving}
          {tabSizeMessage}
          {debugEnabled}
          {debugSaving}
          {debugMessage}
          {shortcutOverrides}
          {shortcutsSaving}
          {shortcutsMessage}
          {palettePrefixOverrides}
          {palettePrefixesSaving}
          {palettePrefixesMessage}
          {palettePrefixesError}
          {editorPreferenceSaving}
          {settingsMessage}
          bind:creationFolderInput
          {folderSettingsMessage}
          bind:attachmentFolderInput
          {attachmentFolder}
          {attachmentFolderSaving}
          {attachmentFolderMessage}
          {defaultNoteMode}
          {defaultNoteModeSaving}
          {defaultNoteModeError}
          {templatesFolder}
          {templateDateFormat}
          {templateTimeFormat}
          {templateSettingsSaving}
          {templateSettingsMessage}
          {deletionMode}
          {deletionModeSaving}
          {deletionModeMessage}
          {automaticLinkUpdate}
          {automaticLinkUpdateSaving}
          {linkUpdateScope}
          {linkUpdateScopeSaving}
          {linkUpdateMessage}
          {blockedExtensions}
          {blockedMessage}
          {blockedSaving}
          {ready}
          connectionMessage={message}
          onSetAppearance={setAppearance}
          onSetEditorPreference={setEditorPreference}
          onSetTabSize={updateTabSize}
          onSetSelectionToolbar={updateSelectionToolbar}
          onSetHighlightColors={updateHighlightColors}
          onSaveCreationFolder={saveCreationFolder}
          onSaveAttachmentFolder={saveAttachmentFolder}
          onSetDefaultNoteMode={setDefaultNoteMode}
          onSaveTemplateSettings={(folder, dateFormat, timeFormat) => { void saveTemplateSettings(folder, dateFormat, timeFormat) }}
          onSetDeletionMode={setDeletionMode}
          onSetAutomaticLinkUpdate={setAutomaticLinkUpdate}
          onSetLinkUpdateScope={setLinkUpdateScope}
          onUpdateBlockedExtensions={updateBlockedExtensions}
          onPing={ping}
          onSetDebug={setDebug}
          onSetShortcuts={updateShortcuts}
          onSetPalettePrefixes={updatePalettePrefixes}
        />
      </div>
    </div>
  {/if}
  {#if inputPrompt}
    <InputPrompt
      prompt={inputPrompt}
      onSubmit={(val) => resolveInputPrompt(val)}
      onCancel={() => resolveInputPrompt(null)}
    />
  {/if}
  <ContextMenu
    open={Boolean(contextMenu)}
    x={contextMenu?.x ?? 0}
    y={contextMenu?.y ?? 0}
    label={contextMenu?.label ?? 'Context menu'}
    items={contextMenu?.items ?? []}
    onClose={closeContextMenu}
  />
</main>
