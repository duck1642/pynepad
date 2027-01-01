<script module lang="ts">
  import type {
    AppearanceState,
    BulkCloseState,
    DeletePromptState,
    DocumentEditorHandle,
    DocumentTab,
    EditorTransferState,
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
    EditorTransferState,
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
  import { buildTextContextMenu } from './app/textContextMenu'
  import FileTreePanel from './components/FileTreePanel.svelte'
  import CommandSearch from './components/CommandSearch.svelte'
  import EmptyEditor from './components/EmptyEditor.svelte'
  import EmptyWorkspace from './components/EmptyWorkspace.svelte'
  import PaneTabBar, { type PaneTabEntry } from './components/PaneTabBar.svelte'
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
  import TopBar, { type TopBarMenuActions } from './components/TopBar.svelte'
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
  import { pageWidthPresets, syncWindowBackground, themeTokens, toCssFontStack } from './app/appearance'
  import { AppSettingsController } from './app/appSettingsController.svelte'
  import { WorkspaceSettingsController, type WorkspaceNoticeKind } from './app/workspaceSettingsController.svelte'
  import { LinksController } from './app/linksController.svelte'
  import { TemplateController } from './app/templateController.svelte'
  import { createDefaultGraphPrefs } from './graph/types'
  import {
    ACTIVITY_WIDTH,
    visiblePanels,
    DEFAULT_CONTENTS_WIDTH,
    DEFAULT_FILES_WIDTH,
    LAYOUT_CHROME_GAP,
    LAYOUT_HORIZONTAL_PADDING,
    MINIMUM_EDITOR_WIDTH,
    MINIMUM_FILES_WIDTH,
    MINIMUM_SPLIT_EDITOR_WIDTH,
    beginSplitResize as startSplitResize,
    clampPanelWidth,
    clampSplitRatio,
    computePanelWidths,
    handleSplitResizeKeydown as splitResizeKeydown,
  } from './app/paneResize'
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
  import { formatShortcutDisplay, matchesShortcut } from './app/shortcuts'
  import type { PaletteCommand } from './app/paletteModes'
  import type {
    DocumentInfo,
    DocumentKind,
    EditorLocation,
    EditorStatus,
    EditorViewSettings,
    FlatOutlineHeading,
    LoadedFileSnapshot,
    SearchSnapshot,
    SupportedDeletionMode,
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
    if (!current || current.kind === 'progress' || current.kind === 'error') return
    const timer = window.setTimeout(() => {
      if (workspaceNotice === current) workspaceNotice = null
    }, current.kind === 'info' ? 5000 : 12000)
    return () => window.clearTimeout(timer)
  })
  let settingsMessage = $state('')
  let loadingWorkspace = $state(false)
  let selectedWorkspace = $state<string | null>(null)
  let workspaceId = $state<string | null>(null)
  let workspaceMediaUrl = $state('')
  let workspaceFileReadUrl = $state('')
  const GRAPH_TAB_KEY = '__pynepad_graph__'
  let settingsTabOpen = $state(false)
  let graphPrefs = $state(createDefaultGraphPrefs())
  type GraphViewCtor = typeof import('./components/GraphView.svelte').default
  let GraphViewComponent = $state<GraphViewCtor | null>(null)
  let graphLoadError = $state('')
  let graphLoadPromise: Promise<void> | null = null

  function ensureGraphViewLoaded() {
    if (GraphViewComponent || graphLoadPromise) return
    graphLoadError = ''
    graphLoadPromise = import('./components/GraphView.svelte')
      .then((mod) => {
        GraphViewComponent = mod.default
      })
      .catch((error) => {
        graphLoadError = error instanceof Error ? error.message : 'Could not load Graph View.'
        console.error(error)
      })
      .finally(() => {
        graphLoadPromise = null
      })
  }

  function toggleGraphView() {
    if (modalOpen) return
    closeOpenPopups()
    splitLayout = openTabInFocusedPane(splitLayout, GRAPH_TAB_KEY)
    ensureGraphViewLoaded()
  }

  function closeGraphTab() {
    splitLayout = removeTabs(splitLayout, new Set([GRAPH_TAB_KEY]))
  }

  function handleActivatePaneTab(key: string) {
    if (key === GRAPH_TAB_KEY) {
      splitLayout = activateTab(splitLayout, GRAPH_TAB_KEY)
      ensureGraphViewLoaded()
      return
    }
    activateNote(key)
  }

  function handleClosePaneTab(key: string) {
    if (key === GRAPH_TAB_KEY) {
      closeGraphTab()
      return
    }
    void closeNoteTab(key)
  }
  let moving = $state(false)
  let tabsLocked = $state(false)

  const appSettings = new AppSettingsController({
    onSettingsMessage: (text) => { settingsMessage = text },
  })
  const wsSettings = new WorkspaceSettingsController({
    getWorkspaceId: () => workspaceId,
    isLoadingWorkspace: () => loadingWorkspace,
    isMoving: () => moving,
    isTabsLocked: () => tabsLocked,
    isSettingsTabOpen: () => settingsTabOpen,
    setSettingsMessage: (text) => { settingsMessage = text },
    setWorkspaceMessage,
    clearWorkspaceMessage,
  })
  const links = new LinksController({
    getWorkspaceId: () => workspaceId,
    getActiveMarkdownPath: () => activeMarkdownPath,
    onIndexRevisionBump: () => { indexRevision += 1 },
  })
  const templates = new TemplateController({
    getWorkspaceId: () => workspaceId,
    getActiveTabKey: () => activeTabKey,
    getActiveTab: () => activeTab,
    getTabs: () => noteTabs,
    getEditor: (key) => editors[key],
    isLockedOrMoving: () => tabsLocked || moving,
    normalizePathKey: notePathKey,
    getTemplatesFolder: () => wsSettings.templatesFolder,
    getDateFormat: () => wsSettings.templateDateFormat,
    getTimeFormat: () => wsSettings.templateTimeFormat,
    saveTemplateSettings: (folder, dateFormat, timeFormat) => wsSettings.saveTemplateSettings(folder, dateFormat, timeFormat),
    askInputPrompt,
    setWorkspaceMessage,
  })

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
  let settingsOpen = $state(false)
  let settingsReturnFocus: HTMLElement | null = null
  let filePanelOpen = $state(true)
  let outlineOpen = $state(true)
  let tabOutlines = $state<Record<string, FlatOutlineHeading[]>>({})
  let indexRevision = $state(0)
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
  let graphTabPane = $derived(findTabPane(splitLayout, GRAPH_TAB_KEY))
  let graphTabOpen = $derived(graphTabPane !== null)
  let graphTabActive = $derived(graphTabPane !== null && splitLayout.panes[graphTabPane].activeKey === GRAPH_TAB_KEY)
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
  const pendingInitialTransfers = new Map<string, EditorTransferState>()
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
  function takeInitialTransfer(key: string): EditorTransferState | undefined {
    const transfer = pendingInitialTransfers.get(key)
    pendingInitialTransfers.delete(key)
    return transfer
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
      if (key === GRAPH_TAB_KEY) {
        entries.push({
          kind: 'graph',
          key: GRAPH_TAB_KEY,
          path: 'Global graph view',
          title: 'Graph',
        })
        continue
      }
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
  let leftPaneActiveKey = $derived(splitLayout.panes.left.activeKey)
  function paneActiveKind(pane: PaneId): 'markdown' | 'text' | 'graph' | null {
    const key = splitLayout.panes[pane].activeKey
    if (!key) return null
    if (key === GRAPH_TAB_KEY) return 'graph'
    const tab = noteTabs.find((item) => item.key === key)
    if (!tab) return null
    return isMarkdownPath(tab.path) ? 'markdown' : 'text'
  }
  let leftActiveKind = $derived(paneActiveKind('left'))
  let rightActiveKind = $derived(splitOpen ? paneActiveKind('right') : null)
  let lastMarkdownKey = $state<string | null>(null)
  $effect(() => {
    if (activeTab?.kind === 'markdown') lastMarkdownKey = activeTab.key
  })
  let sidebarMarkdownTab = $derived.by(() => {
    if (activeTab?.kind === 'markdown') return activeTab
    if (activeTabKey !== GRAPH_TAB_KEY) return null
    if (splitOpen) {
      const otherPane: PaneId = focusedPane === 'left' ? 'right' : 'left'
      const otherKey = splitLayout.panes[otherPane].activeKey
      const otherTab = noteTabs.find((tab) => tab.key === otherKey && tab.kind === 'markdown')
      if (otherTab) return otherTab
    }
    return noteTabs.find((tab) => tab.key === lastMarkdownKey && tab.kind === 'markdown') ?? null
  })
  let activeMarkdownKey = $derived(sidebarMarkdownTab?.key ?? null)
  let activeMarkdownPath = $derived(sidebarMarkdownTab?.path ?? null)
  let activeOutline = $derived(activeMarkdownKey ? tabOutlines[activeMarkdownKey] : undefined)
  let filesWidth = $state(DEFAULT_FILES_WIDTH)
  let contentsWidth = $state(DEFAULT_CONTENTS_WIDTH)
  let layoutWidth = $state(0)
  let effectiveMinimumEditorWidth = $derived(splitOpen ? MINIMUM_SPLIT_EDITOR_WIDTH : MINIMUM_EDITOR_WIDTH)
  let revealPanel = $state<{ side: 'left' | 'right'; width: number }>()
  let panels = $derived(visiblePanels(layoutWidth, effectiveMinimumEditorWidth, filePanelOpen,
    sidebarMarkdownTab !== null && outlineOpen, revealPanel?.width === layoutWidth ? revealPanel.side : undefined))
  let showRightPanel = $derived(panels.contents)
  let showFiles = $derived(panels.files)
  $effect(() => {
    if (revealPanel && revealPanel.width !== layoutWidth) revealPanel = undefined
  })
  let layoutChromeOverhead = $derived(
    ACTIVITY_WIDTH
    + LAYOUT_HORIZONTAL_PADDING
    + (1 + (showFiles ? 1 : 0) + (showRightPanel ? 1 : 0)) * LAYOUT_CHROME_GAP,
  )
  let reservedEditorWidth = $derived(revealPanel
    ? Math.min(effectiveMinimumEditorWidth, Math.max(0, layoutWidth - layoutChromeOverhead - MINIMUM_FILES_WIDTH))
    : effectiveMinimumEditorWidth)
  // Preserve the chosen widths while the available space temporarily constrains the panels.
  let panelWidths = $derived(computePanelWidths({
    layoutWidth,
    filePanelOpen: showFiles,
    showRightPanel,
    filesWidth,
    contentsWidth,
    overhead: layoutChromeOverhead,
    minEditorWidth: reservedEditorWidth,
  }))

  function resizePanel(side: 'left' | 'right', width: number) {
    const next = clampPanelWidth({
      side,
      width,
      layoutWidth,
      overhead: layoutChromeOverhead,
      minEditorWidth: reservedEditorWidth,
      currentWidths: panelWidths,
    })
    if (side === 'left') filesWidth = next
    else contentsWidth = next
  }
  let latestRevision = -1
  let sortMode = $state<SortMode>('alphabetic')
  let directories = $state.raw<Record<string, DirectorySnapshot>>({})
  let expandedFolders = $state<string[]>([])
  let deletePrompt = $state<{ path: string; isDirectory: boolean; mode: SupportedDeletionMode; dirtyPaths: string[]; busy: boolean } | null>(null)
  let deletePromptChoice: ((choice: 'confirm' | 'cancel') => void) | undefined
  let creating = $state(false)
  let inlineCreate = $state<{ kind: 'note' | 'folder'; parent: string } | null>(null)
  let inputPrompt = $state<InputPromptSpec | null>(null)
  let inputPromptResolve: ((value: string | null) => void) | undefined
  let modalOpen = $derived(Boolean(bulkClose || movePrompt || deletePrompt || inputPrompt || settingsTabOpen || diffPayload || localHistoryPayload || templates.picker))
  $effect(() => {
    if (moving || modalOpen) commandSearch?.close()
  })
  let watcherError = $state<string | null>(null)
  $effect(() => {
    const { theme, custom_themes } = wsSettings.appearance
    const custom = custom_themes[theme]
    document.documentElement.dataset.theme = custom?.base ?? theme
    for (const token of themeTokens) {
      document.documentElement.style.setProperty(`--${token}`, custom?.colors[token] ?? '')
    }
    setFileIconColors(document.documentElement)
    syncWindowBackground(custom?.base ?? theme, custom?.colors['bg-app'])
  })
  $effect(() => {
    const font = appSettings.interfaceFont
    const style = document.documentElement.style
    style.setProperty('--font-ui', toCssFontStack('ui', font.family))
    style.setProperty('--font-size-ui', `${font.size}px`)
    style.setProperty('--font-weight-ui', String(font.weight))
  })
  $effect(() => {
    wsSettings.applyAppearanceStyles(document.documentElement)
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
        appSettings.refreshZoom()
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
          void appSettings.handleZoomIn()
          return
        }
        if (!event.shiftKey && (event.key === '-' || event.code === 'NumpadSubtract')) {
          event.preventDefault()
          void appSettings.handleZoomOut()
          return
        }
        if (!event.shiftKey && (event.key === '0' || event.code === 'Numpad0')) {
          event.preventDefault()
          void appSettings.handleResetZoom()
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
      if (matchesShortcut(event, appSettings.effectiveShortcuts.open_settings)) {
        if (!event.repeat && !(bulkClose || movePrompt || deletePrompt || inputPrompt) && (!modalOpen || settingsTabOpen)) {
          event.preventDefault()
          if (settingsTabOpen) closeSettingsTab()
          else openSettingsTab()
        }
        return
      }
      if (matchesShortcut(event, appSettings.effectiveShortcuts.navigate_back)) {
        if (!modalOpen && !moving && !tabsLocked && canGoBack) {
          event.preventDefault()
          void navigateBack()
        }
        return
      }
      if (matchesShortcut(event, appSettings.effectiveShortcuts.navigate_forward)) {
        if (!modalOpen && !moving && !tabsLocked && canGoForward) {
          event.preventDefault()
          void navigateForward()
        }
        return
      }
      if (matchesShortcut(event, appSettings.effectiveShortcuts.toggle_read_mode)) {
        if (!event.repeat && !modalOpen && !moving && !tabsLocked && activeTab?.kind === 'markdown') {
          event.preventDefault()
          editors[activeTab.key]?.toggleReadMode?.()
        }
        return
      }
      if (matchesShortcut(event, appSettings.effectiveShortcuts.toggle_source_live)) {
        if (!event.repeat && !modalOpen && !moving && !tabsLocked && activeTab?.kind === 'markdown') {
          event.preventDefault()
          editors[activeTab.key]?.toggleSourceLiveMode?.()
        }
        return
      }
      if (matchesShortcut(event, appSettings.effectiveShortcuts.toggle_files_panel)) {
        if (!event.repeat && !modalOpen) {
          event.preventDefault()
          toggleFilePanel()
        }
        return
      }
      if (matchesShortcut(event, appSettings.effectiveShortcuts.toggle_outline_panel)) {
        if (!event.repeat && !modalOpen) {
          event.preventDefault()
          toggleOutlinePanel()
        }
        return
      }
      if (matchesShortcut(event, appSettings.effectiveShortcuts.command_palette)) {
        if (!event.repeat && !modalOpen && !moving && !tabsLocked) {
          event.preventDefault()
          handleOpenCommandPalette()
        }
        return
      }
      if (matchesShortcut(event, appSettings.effectiveShortcuts.search)) {
        event.preventDefault()
        if (tabsLocked || moving || modalOpen) return
        handleOpenSearch()
        return
      }
      if (matchesShortcut(event, appSettings.effectiveShortcuts.close_tab)) {
        if (!event.repeat && !modalOpen && !moving && !tabsLocked) {
          if (activeTabKey === GRAPH_TAB_KEY) {
            event.preventDefault()
            closeGraphTab()
          } else if (activeTabKey) {
            event.preventDefault()
            void closeNoteTab(activeTabKey)
          }
        }
        return
      }
      if (matchesShortcut(event, appSettings.effectiveShortcuts.new_note)) {
        if (!event.repeat && !modalOpen && !moving && !creating && !tabsLocked && workspaceId) {
          event.preventDefault()
          void createEntry('note')
        }
        return
      }
      if (matchesShortcut(event, appSettings.effectiveShortcuts.insert_template)) {
        if (!event.repeat && !modalOpen && !moving && !tabsLocked && activeTab?.kind === 'markdown') {
          event.preventDefault()
          void templates.openPicker()
        }
        return
      }
      if (matchesShortcut(event, appSettings.effectiveShortcuts.insert_current_date)) {
        if (!event.repeat && !modalOpen && !moving && !tabsLocked && activeTab?.kind === 'markdown') {
          event.preventDefault()
          templates.insertCurrentValue('date')
        }
        return
      }
      if (matchesShortcut(event, appSettings.effectiveShortcuts.insert_current_time)) {
        if (!event.repeat && !modalOpen && !moving && !tabsLocked && activeTab?.kind === 'markdown') {
          event.preventDefault()
          templates.insertCurrentValue('time')
        }
        return
      }
      if (!matchesShortcut(event, appSettings.effectiveShortcuts.save)) return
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
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest('[data-shortcut-recorder]')) return
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'f') {
        if (target?.closest('input, textarea, select, [contenteditable="true"], dialog, [role="dialog"]')) return
        if (modalOpen || moving || tabsLocked) return
        const editor = activeTabKey ? editors[activeTabKey] : undefined
        if (!editor?.openFind) return
        event.preventDefault()
        event.stopPropagation()
        editor.openFind()
        return
      }
      if (modalOpen || moving || tabsLocked) return
      if (matchesShortcut(event, appSettings.effectiveShortcuts.content_search)) {
        event.preventDefault()
        event.stopPropagation()
        handleOpenSearch('content')
        return
      }
      if (matchesShortcut(event, appSettings.effectiveShortcuts.content_replace)) {
        event.preventDefault()
        event.stopPropagation()
        handleOpenSearch('content', { replace: true })
      }
    }
    function onMouseButtonNavigate(event: MouseEvent) {
      if (event.button !== 3 && event.button !== 4) return
      event.preventDefault()
      event.stopPropagation()
      if (event.type !== 'mouseup' || modalOpen || moving || tabsLocked) return
      if (event.button === 3) navigateBack()
      else navigateForward()
    }
    window.addEventListener('pywebviewready', updateBridgeStatus)
    window.addEventListener('focus', onFocus)
    window.addEventListener('keydown', onCaptureKeydown, true)
    window.addEventListener('keydown', onKeydown)
    window.addEventListener('mousedown', onMouseButtonNavigate, true)
    window.addEventListener('mouseup', onMouseButtonNavigate, true)
    window.addEventListener('auxclick', onMouseButtonNavigate, true)
    window.addEventListener('contextmenu', handleGlobalContextMenu)
    window.addEventListener('beforeunload', beforeUnload)
    updateBridgeStatus()
    return () => {
      window.removeEventListener('pywebviewready', updateBridgeStatus)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('keydown', onCaptureKeydown, true)
      window.removeEventListener('keydown', onKeydown)
      window.removeEventListener('mousedown', onMouseButtonNavigate, true)
      window.removeEventListener('mouseup', onMouseButtonNavigate, true)
      window.removeEventListener('auxclick', onMouseButtonNavigate, true)
      window.removeEventListener('contextmenu', handleGlobalContextMenu)
      window.removeEventListener('beforeunload', beforeUnload)
      subscribedState?.removeEventListener('change', handleStateChange)
    }
  })

  async function ping() {
    try { message = await window.pywebview?.api?.ping() ?? message }
    catch (error) { message = 'Could not connect to the backend.'; console.error(error) }
  }
  async function loadWorkspaces() {
    if (!window.pywebview?.api) return
    try {
      const loaded = await appSettings.loadAppSettings()
      if (loaded) workspaces = loaded
      workspacesLoaded = true
    }
    catch (error) {
      setWorkspaceMessage(`Could not load application settings. Check the settings file and restore a backup if needed, then restart. ${String(error)}`)
      console.error(error)
    }
  }

  let addWorkspaceDisabled = $derived(workspaceListBusy || loadingWorkspace || moving || tabsLocked ||
    wsSettings.appearanceSaving || wsSettings.deletionModeSaving || wsSettings.defaultNoteModeSaving)

  async function addWorkspace() {
    if (addWorkspaceDisabled) return
    closeOpenPopups()
    await manageWorkspace('add')
  }

  async function manageWorkspace(action: 'add' | 'remove' | 'relocate', path = '') {
    const api = window.pywebview?.api
    if (!api || workspaceListBusy || loadingWorkspace || moving || wsSettings.appearanceSaving || wsSettings.deletionModeSaving) return
    if (action === 'add' && addWorkspaceDisabled) return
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
        if (action === 'add') {
          workspaces = await api.add_workspace(selected)
          // The bridge appends the resolved path, which may differ from the picker result.
          if (settingsTabOpen) closeSettingsTab()
          await selectWorkspace(workspaces[workspaces.length - 1])
          return
        }
        workspaces = await api.relocate_workspace(path, selected)
        previousWorkspacePath = path
        setWorkspaceMessage('Path updated. Previous drafts and history are available separately in Settings → Workspaces.', 'info')
      }
    } catch (error) {
      setWorkspaceMessage(`Could not update workspaces: ${String(error)}`, 'error')
    } finally { workspaceListBusy = false }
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

  let outlinePanel = $state<{ resetLayout(): void }>()

  function toggleOutlinePanel() {
    outlineOpen = !showRightPanel
    revealPanel = outlineOpen ? { side: 'right', width: layoutWidth } : undefined
  }

  function jumpToHeading(id: string) {
    if (!activeMarkdownKey) return
    editors[activeMarkdownKey]?.jumpToHeading?.(id)
  }

  $effect(() => {
    links.sync(workspaceId, activeMarkdownPath, indexRevision)
  })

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

  function moveTabAcrossPanes(key: string, targetPane: PaneId, insertIndex?: number) {
    void serializeTabAction(async () => {
      if (tabsLocked || moving) return
      const result = moveTabToPane(splitLayout, key, targetPane, insertIndex)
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
    startSplitResize(
      event,
      splitHostEl,
      (ratio) => { splitRatio = ratio },
      (dragging) => { splitDragging = dragging },
    )
  }

  function handleSplitResizeKeydown(event: KeyboardEvent) {
    splitResizeKeydown(event, splitRatio, (ratio) => { splitRatio = ratio })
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
      if (graphTabOpen) targetKeys.add(GRAPH_TAB_KEY)
      await closeTabsInMutation(targetKeys, { nextActiveKey: null })
    })
  }

  async function closeNoteTab(key: string) {
    if (key === GRAPH_TAB_KEY) {
      closeGraphTab()
      return
    }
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

  function resolveSettingsInvoker(): HTMLElement | null {
    const active = document.activeElement
    if (!(active instanceof HTMLElement) || active === document.body) return null
    if (active.closest('.popup-menu')) {
      const owningMenu = active.closest('.compact-menu') ?? active.closest('.settings-menu, details')
      return owningMenu?.querySelector<HTMLElement>(':scope > summary') ?? null
    }
    return active
  }

  function openSettingsTab() {
    if (!settingsTabOpen) {
      settingsReturnFocus = resolveSettingsInvoker()
    }
    settingsOpen = false
    settingsTabOpen = true
  }

  function closeSettingsTab() {
    const target = settingsReturnFocus
    settingsReturnFocus = null
    settingsTabOpen = false
    if (!target) return
    requestAnimationFrame(() => {
      if (target.isConnected && target.getClientRects().length > 0) {
        target.focus()
      }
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
      deletionModeSaving: wsSettings.deletionModeSaving,
      totalTabs: noteTabs.length + (graphTabOpen ? 1 : 0),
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
  function handleGlobalContextMenu(event: MouseEvent) {
    if (event.defaultPrevented) return
    event.preventDefault()
    if (bulkClose || movePrompt) return
    const menu = buildTextContextMenu(event)
    if (!menu) return
    const coords = event.clientX === 0 && event.clientY === 0
      ? keyboardContextCoords(menu.trigger)
      : { x: event.clientX, y: event.clientY }
    showContextMenu(coords.x, coords.y, menu.label, menu.items, menu.trigger)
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
        splitRatio = clampSplitRatio(session.splitRatio)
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
      if (!api || wsSettings.appearanceSaving || wsSettings.deletionModeSaving || wsSettings.defaultNoteModeSaving || moving) return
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
      selectedWorkspace = null
      workspaceId = null
      indexRevision = 0
      links.resetAll()
      navHistory = []
      navIndex = -1
      latestRevision = -1
      directories = {}
      expandedFolders = []
      inlineCreate = null
      wsSettings.reset()
      templates.reset()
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
        wsSettings.applyLoadedPreferences(preferences)
        applySnapshot(snapshot)
        await syncTree()
        await restoreWorkspaceSession(snapshot.workspace_id)
        if (snapshot.warnings?.length) {
          setWorkspaceMessage(snapshot.warnings.join(' '), 'warning')
        }
      } catch (error) {
        sessionReadyWorkspaceId = null
        setWorkspaceMessage(`Could not open workspace: ${path}. Check .pynepad/settings.json and the folder. Restore a settings backup if needed, then try again. ${String(error)}`)
        console.error(error)
      } finally {
        loadingWorkspace = false
        sessionPersistencePaused = false
      }
    })
  }
  function toggleFilePanel() {
    filePanelOpen = !showFiles
    revealPanel = filePanelOpen ? { side: 'left', width: layoutWidth } : undefined
  }
  function closeOpenPopups() {
    viewMenuOpen = false
    settingsOpen = false
    if (workspacePicker) workspacePicker.open = false
    for (const menu of document.querySelectorAll<HTMLDetailsElement>('.file-tree details.sort-control[open]')) {
      menu.open = false
    }
  }
  function handleOpenSearch(mode?: 'name' | 'content' | 'metadata', options?: { replace?: boolean; query?: string }) {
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
  let ribbonActions = $derived<Array<{
    id: string
    label: string
    title: string
    icon: 'search' | 'terminal' | 'file-plus' | 'network'
    size: number
    disabled: boolean
    action: () => void
  }>>([
    {
      id: 'graph',
      label: 'Graph view',
      title: 'Open graph view',
      icon: 'network' as const,
      size: 18,
      disabled: false,
      action: () => toggleGraphView(),
    },
  ])

  let paletteCommands = $derived<PaletteCommand[]>(buildPaletteCommands({
    workspaceId,
    moving,
    creating,
    tabsLocked,
    activeTabKey,
    activeTab,
    activeViewSettings,
    zoomPercent: appSettings.zoomPercent,
    canGoBack,
    canGoForward,
    shortcuts: appSettings.effectiveShortcuts,
    addWorkspace,
    addWorkspaceDisabled,
    openSearch: handleOpenSearch,
    newNote: () => createEntry('note'),
    insertTemplate: () => templates.openPicker(),
    insertCurrentDate: () => templates.insertCurrentValue('date'),
    insertCurrentTime: () => templates.insertCurrentValue('time'),
    configureTemplateFolder: async () => { await templates.configureFolder() },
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
    zoomIn: () => appSettings.handleZoomIn(),
    zoomOut: () => appSettings.handleZoomOut(),
    resetZoom: () => appSettings.handleResetZoom(),
    navigateBack,
    navigateForward,
    openSettings: openSettingsTab,
  }))
  let topBarMenuActions = $derived<TopBarMenuActions>({
    hasWorkspace: Boolean(workspaceId),
    hasActiveTab: Boolean(activeTabKey),
    isMarkdown: activeTab?.kind === 'markdown',
    canGoBack,
    canGoForward,
    canCompareWithDisk: Boolean(activeTabKey && tabStatuses[activeTabKey]?.conflict),
    disabled: tabsLocked || moving,
    creating,
    shortcuts: {
      newNote: appSettings.effectiveShortcuts.new_note ? formatShortcutDisplay(appSettings.effectiveShortcuts.new_note) : undefined,
      save: appSettings.effectiveShortcuts.save ? formatShortcutDisplay(appSettings.effectiveShortcuts.save) : undefined,
      closeTab: appSettings.effectiveShortcuts.close_tab ? formatShortcutDisplay(appSettings.effectiveShortcuts.close_tab) : undefined,
      search: appSettings.effectiveShortcuts.search ? formatShortcutDisplay(appSettings.effectiveShortcuts.search) : undefined,
      commandPalette: appSettings.effectiveShortcuts.command_palette ? formatShortcutDisplay(appSettings.effectiveShortcuts.command_palette) : undefined,
      contentSearch: appSettings.effectiveShortcuts.content_search ? formatShortcutDisplay(appSettings.effectiveShortcuts.content_search) : undefined,
      contentReplace: appSettings.effectiveShortcuts.content_replace ? formatShortcutDisplay(appSettings.effectiveShortcuts.content_replace) : undefined,
      insertTemplate: appSettings.effectiveShortcuts.insert_template ? formatShortcutDisplay(appSettings.effectiveShortcuts.insert_template) : undefined,
      insertDate: appSettings.effectiveShortcuts.insert_current_date ? formatShortcutDisplay(appSettings.effectiveShortcuts.insert_current_date) : undefined,
      insertTime: appSettings.effectiveShortcuts.insert_current_time ? formatShortcutDisplay(appSettings.effectiveShortcuts.insert_current_time) : undefined,
      toggleFilesPanel: appSettings.effectiveShortcuts.toggle_files_panel ? formatShortcutDisplay(appSettings.effectiveShortcuts.toggle_files_panel) : undefined,
      toggleOutlinePanel: appSettings.effectiveShortcuts.toggle_outline_panel ? formatShortcutDisplay(appSettings.effectiveShortcuts.toggle_outline_panel) : undefined,
      toggleReadMode: appSettings.effectiveShortcuts.toggle_read_mode ? formatShortcutDisplay(appSettings.effectiveShortcuts.toggle_read_mode) : undefined,
      toggleSourceLive: appSettings.effectiveShortcuts.toggle_source_live ? formatShortcutDisplay(appSettings.effectiveShortcuts.toggle_source_live) : undefined,
      navigateBack: appSettings.effectiveShortcuts.navigate_back ? formatShortcutDisplay(appSettings.effectiveShortcuts.navigate_back) : undefined,
      navigateForward: appSettings.effectiveShortcuts.navigate_forward ? formatShortcutDisplay(appSettings.effectiveShortcuts.navigate_forward) : undefined,
      openSettings: appSettings.effectiveShortcuts.open_settings ? formatShortcutDisplay(appSettings.effectiveShortcuts.open_settings) : undefined,
    },
    onNewNote: () => void createEntry('note'),
    onAddWorkspace: () => void addWorkspace(),
    onSave: () => {
      const instance = activeTabKey ? editors[activeTabKey] : undefined
      if (!instance) return
      if (!instance.closeStatus().dirty) {
        void instance.checkExternalNow()
        return
      }
      void instance.save()
    },
    onCloseTab: () => { if (activeTabKey) void closeNoteTab(activeTabKey) },
    onCompareSaved: () => openDiff('saved'),
    onCompareDisk: () => openDiff('disk'),
    onOpenLocalHistory: openLocalHistory,
    onOpenSettings: openSettingsTab,
    onFindInFile: () => { if (activeTabKey) editors[activeTabKey]?.openFind?.() },
    onSearchContent: () => handleOpenSearch('content'),
    onReplaceContent: () => handleOpenSearch('content', { replace: true }),
    onInsertTemplate: () => { void templates.openPicker() },
    onInsertDate: () => templates.insertCurrentValue('date'),
    onInsertTime: () => templates.insertCurrentValue('time'),
    onToggleReadMode: () => { if (activeTab) editors[activeTab.key]?.toggleReadMode?.() },
    onToggleSourceLive: () => { if (activeTab) editors[activeTab.key]?.toggleSourceLiveMode?.() },
    onToggleGraph: toggleGraphView,
    onResetInspectorLayout: () => {
      if (!showRightPanel) outlineOpen = true
      outlinePanel?.resetLayout()
    },
    onNavigateBack: navigateBack,
    onNavigateForward: navigateForward,
    onQuickSearch: () => handleOpenSearch('name'),
    onCommandPalette: handleOpenCommandPalette,
  })
  function fileIconFor(name: string) {
    return classifyFileIcon(name, wsSettings.appearance.file_icons.extensions)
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
  async function ensureFolderExpanded(id: string, targetFolder: string) {
    const api = window.pywebview?.api
    if (!api || !targetFolder) return
    const parts = targetFolder.replace(/\\/g, '/').split('/').filter(Boolean)
    let prefix = ''
    for (const part of parts) {
      prefix = prefix ? `${prefix}/${part}` : part
      if (!expandedFolders.includes(prefix)) {
        expandedFolders = [...expandedFolders, prefix]
        try {
          applySnapshot(await api.set_directory_visible(id, prefix, true))
        } catch (error) {
          console.error(error)
        }
      }
    }
  }
  async function createEntry(kind: 'note' | 'folder', targetFolder = wsSettings.creationFolder) {
    const api = window.pywebview?.api
    const id = workspaceId
    if (!api || !id || creating) return
    const normalized = targetFolder.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    filePanelOpen = true
    clearWorkspaceMessage()
    if (normalized) {
      await ensureFolderExpanded(id, normalized)
    }
    if (id !== workspaceId) return
    inlineCreate = { kind, parent: normalized }
  }
  function cancelInlineCreate() {
    inlineCreate = null
  }
  async function submitInlineCreate(kind: 'note' | 'folder', targetFolder: string, name: string) {
    const api = window.pywebview?.api
    const id = workspaceId
    if (!api || !id || creating) return
    creating = true
    clearWorkspaceMessage()
    try {
      if (kind === 'note') await api.create_note(id, targetFolder, name)
      else await api.create_directory(id, targetFolder, name)
      if (id === workspaceId) {
        inlineCreate = null
        if (targetFolder) await ensureFolderExpanded(id, targetFolder)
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
        const editable = (kind: string) => kind === 'markdown' || kind === 'text'
        if (editable(sourceKind) !== editable(destKind)) {
          setWorkspaceMessage('Cannot change between text and external file types.')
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
          (wsSettings.automaticLinkUpdate && tab.kind === 'markdown') || isPathUnderMove(tab.path, source),
        )
        const inFlight = affectedTabs.filter((tab) => editors[tab.key]?.closeStatus().saving)
        if (inFlight.length) {
          await Promise.all(inFlight.map((tab) => editors[tab.key]?.waitForSave()))
          await tick()
        }
        const isExtensionSwapMove =
          !isDirectory
          && fileOpenKind(source) !== fileOpenKind(destination)
          && fileOpenKind(source) !== 'external'
          && fileOpenKind(destination) !== 'external'
        const swapTab = isExtensionSwapMove
          ? noteTabs.find((tab) => notePathKey(tab.path) === notePathKey(source))
          : undefined
        const dirtyTabs = affectedTabs.filter((tab) => {
          if (swapTab && tab.key === swapTab.key) return false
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

        const capturedTransfer = swapTab
          ? (editors[swapTab.key]?.captureTransferState?.() ?? null)
          : null

        const moveResult = await executeWorkspaceMove(
          api,
          id,
          source,
          destination,
          wsSettings.automaticLinkUpdate,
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

        const closedMovedKeys = new Set<string>()
        const kindChangedKeys = new Set<string>()
        noteTabs = noteTabs.flatMap((tab) => {
          if (!isPathUnderMove(tab.path, source)) return [tab]
          const nextPath = rebaseMovedPath(tab.path, source, result.destination)
          const nextKind = fileOpenKind(nextPath)
          if (nextKind === 'external') {
            closedMovedKeys.add(tab.key)
            pendingInitialSnapshots.delete(tab.key)
            mountedTabKeys.delete(tab.key)
            delete documentInfo[tab.key]
            delete tabStatuses[tab.key]
            delete tabOutlines[tab.key]
            return []
          }
          if (nextKind !== tab.kind) {
            kindChangedKeys.add(tab.key)
            pendingInitialSnapshots.delete(tab.key)
            if (capturedTransfer && swapTab && tab.key === swapTab.key) {
              editors[tab.key]?.markTransferredOut?.()
              pendingInitialTransfers.set(tab.key, { ...capturedTransfer, path: nextPath })
            }
            if (!isTabVisible(tab.key)) mountedTabKeys.delete(tab.key)
            if (tab.kind === 'markdown') delete tabOutlines[tab.key]
            return [{ ...tab, path: nextPath, kind: nextKind }]
          }
          const editor = editors[tab.key]
          if (editor) editor.relocatePath(nextPath)
          else pendingInitialSnapshots.delete(tab.key)
          return [{ ...tab, path: nextPath }]
        })
        if (closedMovedKeys.size > 0) {
          splitLayout = removeTabs(splitLayout, closedMovedKeys)
        }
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
          if (updatedKeys.has(key) && !kindChangedKeys.has(tab.key)) {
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
            wsSettings.automaticLinkUpdate ? `Moved. Updated links in ${result.updated.length} notes.` : 'Moved.',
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

  async function deleteEntry(targetPath: string, isDirectory: boolean) {
    const requestedWorkspaceId = workspaceId
    const normalized = targetPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    if (!requestedWorkspaceId || moving || tabsLocked || wsSettings.deletionModeSaving || deletePrompt || bulkClose || movePrompt) return
    if (isProtectedPath(normalized)) {
      setWorkspaceMessage('Workspace settings folder cannot be deleted.')
      return
    }
    if (wsSettings.deletionMode !== 'recycle_bin' && wsSettings.deletionMode !== 'permanent') {
      setWorkspaceMessage('Custom trash folder deletion is not supported yet. Choose System recycle bin or Permanently delete in Settings.')
      return
    }
    const activeMode: SupportedDeletionMode = wsSettings.deletionMode
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    return serializeTabAction(async () => {
      const api = window.pywebview?.api
      const id = requestedWorkspaceId
      if (!api?.delete_entry || !id || id !== workspaceId || moving || tabsLocked || wsSettings.deletionModeSaving) return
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
        if (wsSettings.creationFolder && matchesDeleted(wsSettings.creationFolder) && !result.warning) {
          wsSettings.creationFolder = ''
          wsSettings.creationFolderInput = '.'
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
    filePanelOpen={showFiles}
    outlineOpen={showRightPanel}
    {activeDocumentKind}
    {activeViewSettings}
    bind:viewMenuOpen
    zoomPercent={appSettings.zoomPercent}
    inert={modalOpen}
    menuActions={topBarMenuActions}
    onToggleFilePanel={toggleFilePanel}
    onToggleOutlinePanel={toggleOutlinePanel}
    onToggleEditorViewSetting={toggleEditorViewSetting}
    onZoomIn={() => appSettings.handleZoomIn()}
    onZoomOut={() => appSettings.handleZoomOut()}
    onResetZoom={() => appSettings.handleResetZoom()}
  >
    {#snippet center()}
      <CommandSearch
        bind:this={commandSearch}
        {workspaceId}
        {indexRevision}
        indexState={links.indexStatus.state}
        {moving}
        {fileIconFor}
        searchShortcut={appSettings.effectiveShortcuts.search ? formatShortcutDisplay(appSettings.effectiveShortcuts.search) : ''}
        commands={paletteCommands}
        prefixes={appSettings.effectivePalettePrefixes}
        activeHeadings={activeOutline ?? []}
        {activeDocumentKind}
        activeDocumentLines={activeDocumentInfo?.lines ?? null}
        modeShortcuts={{
          command: appSettings.effectiveShortcuts.command_palette ? formatShortcutDisplay(appSettings.effectiveShortcuts.command_palette) : '',
          content: appSettings.effectiveShortcuts.content_search ? formatShortcutDisplay(appSettings.effectiveShortcuts.content_search) : '',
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

  <div class="workspace-layout" class:files-hidden={!showFiles} class:outline-open={showRightPanel} bind:clientWidth={layoutWidth} style:--files-width={`${panelWidths.files}px`} style:--contents-width={`${panelWidths.contents}px`} inert={modalOpen}>
    <nav class="activity-bar" aria-label="Quick actions">
      {#each ribbonActions as item (item.id)}
        <button
          type="button"
          class="activity-button"
          onclick={item.action}
          disabled={item.disabled}
          aria-label={item.label}
          title={item.title}
        ><Icon name={item.icon} size={item.size} /></button>
      {/each}
      <div class="activity-spacer"></div>
      <details bind:open={settingsOpen} class="settings-menu">
        <summary class="activity-button" aria-label="Settings" title={appSettings.effectiveShortcuts.open_settings ? `Settings (${formatShortcutDisplay(appSettings.effectiveShortcuts.open_settings)})` : 'Settings'}><Icon name="settings" /></summary>
        <PopupMenu class="settings-content">
          <button class="popup-menu-item" aria-label="Open Settings" onclick={openSettingsTab}><span>Settings...</span></button>
          <div class="popup-menu-divider"></div>
          <label class="popup-menu-item quick-setting"><input type="checkbox" checked={appSettings.editorPreferences.autosave} disabled={!appSettings.editorPreferencesLoaded || appSettings.editorPreferenceSaving.autosave} onchange={(event) => appSettings.setEditorPreference('autosave', event.currentTarget)} /><span>Autosave</span>{#if appSettings.editorPreferences.autosave}<span class="popup-menu-mark" aria-hidden="true"><Icon name="check" size={14} /></span>{/if}</label>
          <label class="popup-menu-item quick-setting"><input type="checkbox" checked={appSettings.editorPreferences.auto_reload} disabled={!appSettings.editorPreferencesLoaded || appSettings.editorPreferenceSaving.auto_reload} onchange={(event) => appSettings.setEditorPreference('auto_reload', event.currentTarget)} /><span>Auto-reload unchanged notes</span>{#if appSettings.editorPreferences.auto_reload}<span class="popup-menu-mark" aria-hidden="true"><Icon name="check" size={14} /></span>{/if}</label>
          {#if settingsMessage}<p role="alert">{settingsMessage}</p>{/if}
        </PopupMenu>
      </details>
    </nav>

    <FileTreePanel
      open={showFiles}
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
      {inlineCreate}
      {fileIconFor}
      normalizePathKey={notePathKey}
      onResize={(width) => resizePanel('left', width)}
      onOpenFile={(path, newTab) => openFile(path, undefined, { newTab })}
      onToggleFolder={toggleFolder}
      onChangeSort={changeSortMode}
      onRefresh={refreshTree}
      onCreateEntry={(kind) => createEntry(kind)}
      onSubmitInlineCreate={submitInlineCreate}
      onCancelInlineCreate={cancelInlineCreate}
      onDeleteEntry={(path, isDirectory) => deleteEntry(path, isDirectory)}
      onDropMove={dropMoveEntry}
      onContextMenu={handleTreeContextMenu}
    >
      {#snippet footer()}
        <footer class="sidebar-footer">
          <details bind:this={workspacePicker} class="workspace-picker">
            <summary title={selectedWorkspace ?? 'Select workspace'}><span>{workspaceName || 'Select workspace'}</span><Icon name="chevron-down" size={16} /></summary>
            <PopupMenu class="workspace-picker-menu">
              {#if workspacesLoaded && workspaces.length === 0}<p class="empty-workspaces">No saved workspaces.</p>{/if}
              {#each workspaces as workspace}
                <button class="popup-menu-item workspace-option" aria-label={workspace} aria-current={selectedWorkspace === workspace ? 'page' : undefined} onclick={() => selectWorkspace(workspace)} disabled={loadingWorkspace || moving || wsSettings.appearanceSaving || wsSettings.deletionModeSaving || workspaceListBusy} title={workspace}><span class="workspace-option-details"><span class="workspace-option-name">{workspaceLabel(workspace)}</span><span class="workspace-option-path">{workspace}</span></span>{#if selectedWorkspace === workspace}<span class="popup-menu-mark" aria-hidden="true"><Icon name="check" size={14} /></span>{/if}</button>
              {/each}
              <div class="popup-menu-divider"></div>
              <button class="popup-menu-item" disabled={addWorkspaceDisabled} onclick={addWorkspace}>
                <Icon name="plus" size={14} /> Add workspace...
              </button>
            </PopupMenu>
          </details>
        </footer>
      {/snippet}
    </FileTreePanel>

    <section class="document-host" aria-label="Open documents">
      {#if openTabs || graphTabOpen}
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
            activeKey={leftPaneActiveKey}
            focused={focusedPane === 'left'}
            {splitOpen}
            {tabsLocked}
            activeKind={leftActiveKind}
            onFocusPane={handleFocusPane}
            onActivateTab={handleActivatePaneTab}
            onCloseTab={handleClosePaneTab}
            onMoveTab={moveTabAcrossPanes}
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
              onActivateTab={handleActivatePaneTab}
              onCloseTab={handleClosePaneTab}
              onMoveTab={moveTabAcrossPanes}
              onTabContextMenu={openTabContextMenu}
              onTabContextKeydown={(event, key, filePath) => handleContextKeydown(event, 'Tab actions', () => tabContextItems(key, filePath))}
            />
          {/if}
          {#each (splitOpen ? ['left', 'right'] : ['left']) as paneId}
            {@const pane = paneId as PaneId}
            {#if !splitLayout.panes[pane].activeKey}
              <!-- svelte-ignore a11y_no_static_element_interactions -->
              <div class="pane-editor-slot empty-state" class:pane-left={pane === 'left'} class:pane-right={pane === 'right'} data-pane={pane} onpointerdown={() => handleFocusPane(pane)}>
                <EmptyEditor shortcuts={appSettings.effectiveShortcuts} />
              </div>
            {/if}
          {/each}
          {#if graphTabActive && graphTabPane}
            <!-- svelte-ignore a11y_no_static_element_interactions -->
            <div
              class="pane-editor-slot graph-tab-slot"
              class:pane-left={graphTabPane === 'left'}
              class:pane-right={graphTabPane === 'right'}
              class:pane-focused={focusedPane === graphTabPane}
              data-pane={graphTabPane}
              onpointerdown={() => handleFocusPane(graphTabPane)}
              onfocusin={() => handleFocusPane(graphTabPane)}
            >
              {#if GraphViewComponent}
                <GraphViewComponent
                  mode="global"
                  {workspaceId}
                  activeNotePath={activeMarkdownPath}
                  {indexRevision}
                  fpsCap={appSettings.graphFps}
                  themeKey={wsSettings.appearance.theme}
                  prefs={graphPrefs}
                  onOpenNote={(path) => {
                    void openFile(path)
                  }}
                  onClose={closeGraphTab}
                />
              {:else if graphLoadError}
                <section class="empty-state" role="alert">
                  <h2>Could not load Graph view</h2>
                  <p>{graphLoadError}</p>
                  <button type="button" class="text-button" onclick={closeGraphTab}>Close</button>
                </section>
              {:else}
                <section class="empty-state" aria-live="polite">
                  <p>Loading graph view...</p>
                </section>
              {/if}
            </div>
          {/if}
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
                  defaultMode={wsSettings.defaultNoteMode}
                  active={visible}
                  freezeEditors={tabsLocked}
                  workspaceId={workspaceId ?? ''}
                  {workspaceName}
                  {workspaceMediaUrl}
                  {workspaceFileReadUrl}
                  editorPreferences={appSettings.editorPreferences}
                  showLineNumbers={editorViewSettings.markdown.lineNumbers}
                  wordWrap={editorViewSettings.markdown.wordWrap}
                  tabSize={appSettings.tabSize}
                  selectionToolbar={appSettings.selectionToolbar}
                  highlightColors={appSettings.highlightColors}
                  readSurface={wsSettings.appearance.surface_mode}
                  onSetReadSurface={(surface) => wsSettings.setAppearance({ surface_mode: surface })}
                  pageWidth={wsSettings.appearance.page_width}
                  {pageWidthPresets}
                  onSetPageWidth={(width) => wsSettings.setAppearance({ page_width: width })}
                  {canGoBack}
                  {canGoForward}
                  onNavigateBack={navigateBack}
                  onNavigateForward={navigateForward}
                  onRename={() => void renameEntry(tab.path, false)}
                  onOpenFile={openFile}
                  onFindMissingFile={(query) => handleOpenSearch('name', { query })}
                  takeInitialSnapshot={() => takeInitialSnapshot(tab.key)}
                  takeInitialTransfer={() => takeInitialTransfer(tab.key)}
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
                  takeInitialTransfer={() => takeInitialTransfer(tab.key)}
                  active={visible}
                  freezeEditors={tabsLocked}
                  workspaceId={workspaceId ?? ''}
                  {workspaceName}
                  {workspaceFileReadUrl}
                  editorPreferences={appSettings.editorPreferences}
                  showLineNumbers={editorViewSettings.text.lineNumbers}
                  wordWrap={editorViewSettings.text.wordWrap}
                  onToggleWrap={() => { editorViewSettings.text.wordWrap = !editorViewSettings.text.wordWrap }}
                  tabSize={appSettings.tabSize}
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
        <section class="empty-state"><EmptyEditor shortcuts={appSettings.effectiveShortcuts} /></section>
      {:else if selectedWorkspace}
        <section class="empty-state"><h2>No note selected</h2><p>Choose a workspace to see its files.</p></section>
      {:else if !loadingWorkspace}
        <section class="empty-state" aria-live="polite">
          <EmptyWorkspace
            addDisabled={addWorkspaceDisabled}
            onAdd={addWorkspace}
          />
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
      bind:this={outlinePanel}
      open={showRightPanel}
      noteKey={activeMarkdownKey}
      notePath={activeMarkdownPath}
      headings={activeOutline}
      {workspaceId}
      {indexRevision}
      graphFps={appSettings.graphFps}
      themeKey={wsSettings.appearance.theme}
      {graphPrefs}
      graphComponent={GraphViewComponent}
      {graphLoadError}
      indexStatus={links.indexStatus}
      backlinks={links.backlinks}
      outgoingLinks={links.outgoingLinks}
      unresolvedLinks={links.unresolvedLinks}
      backlinksLoading={links.backlinksLoading}
      unresolvedLoading={links.unresolvedLoading}
      backlinksError={links.backlinksError}
      outgoingError={links.outgoingError}
      unresolvedError={links.unresolvedError}
      width={panelWidths.contents}
      onResize={(width) => resizePanel('right', width)}
      onJump={jumpToHeading}
      onOpenBacklink={(link, newTab) => openFile(link.source, undefined, { newTab, location: { line: link.line, column: link.column } })}
      onOpenOutgoingLink={(link, newTab) =>
        link.resolved
          ? openFile(link.target, link.fragment || undefined, { newTab })
          : openFile(link.source, undefined, { newTab, location: { line: link.line, column: link.column } })}
      onOpenGraphNote={(path) => openFile(path)}
      onEnsureGraphLoaded={ensureGraphViewLoaded}
      onRebuildIndex={() => links.rebuild()}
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
  {#if templates.picker}
    <TemplatePicker
      folder={templates.picker.folder}
      files={templates.picker.files}
      loading={templates.picker.loading}
      error={templates.picker.error}
      onSelect={(path) => templates.insertSelected(path)}
      onConfigureFolder={() => templates.configureFolderFromPicker()}
      onClose={() => templates.closePicker()}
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
          appearance={wsSettings.appearance}
          appearanceSaving={wsSettings.appearanceSaving}
          editorPreferences={appSettings.editorPreferences}
          editorPreferencesLoaded={appSettings.editorPreferencesLoaded}
          tabSize={appSettings.tabSize}
          selectionToolbar={appSettings.selectionToolbar}
          selectionToolbarSaving={appSettings.selectionToolbarSaving}
          selectionToolbarMessage={appSettings.selectionToolbarMessage}
          highlightColors={appSettings.highlightColors}
          highlightColorsSaving={appSettings.highlightColorsSaving}
          highlightColorsMessage={appSettings.highlightColorsMessage}
          interfaceFont={appSettings.interfaceFont}
          interfaceFontSaving={appSettings.interfaceFontSaving}
          onSetInterfaceFont={patch => appSettings.setInterfaceFont(patch)}
          tabSizeSaving={appSettings.tabSizeSaving}
          tabSizeMessage={appSettings.tabSizeMessage}
          graphFps={appSettings.graphFps}
          graphFpsSaving={appSettings.graphFpsSaving}
          graphFpsMessage={appSettings.graphFpsMessage}
          debugEnabled={appSettings.debugEnabled}
          debugSaving={appSettings.debugSaving}
          debugMessage={appSettings.debugMessage}
          shortcutOverrides={appSettings.shortcutOverrides}
          shortcutsSaving={appSettings.shortcutsSaving}
          shortcutsMessage={appSettings.shortcutsMessage}
          palettePrefixOverrides={appSettings.palettePrefixOverrides}
          palettePrefixesSaving={appSettings.palettePrefixesSaving}
          palettePrefixesMessage={appSettings.palettePrefixesMessage}
          palettePrefixesError={appSettings.palettePrefixesError}
          editorPreferenceSaving={appSettings.editorPreferenceSaving}
          {settingsMessage}
          bind:creationFolderInput={wsSettings.creationFolderInput}
          folderSettingsMessage={wsSettings.folderSettingsMessage}
          bind:attachmentFolderInput={wsSettings.attachmentFolderInput}
          attachmentFolder={wsSettings.attachmentFolder}
          attachmentFolderSaving={wsSettings.attachmentFolderSaving}
          attachmentFolderMessage={wsSettings.attachmentFolderMessage}
          defaultNoteMode={wsSettings.defaultNoteMode}
          defaultNoteModeSaving={wsSettings.defaultNoteModeSaving}
          defaultNoteModeError={wsSettings.defaultNoteModeError}
          templatesFolder={wsSettings.templatesFolder}
          templateDateFormat={wsSettings.templateDateFormat}
          templateTimeFormat={wsSettings.templateTimeFormat}
          templateSettingsSaving={wsSettings.templateSettingsSaving}
          templateSettingsMessage={wsSettings.templateSettingsMessage}
          deletionMode={wsSettings.deletionMode}
          deletionModeSaving={wsSettings.deletionModeSaving}
          deletionModeMessage={wsSettings.deletionModeMessage}
          automaticLinkUpdate={wsSettings.automaticLinkUpdate}
          automaticLinkUpdateSaving={wsSettings.automaticLinkUpdateSaving}
          linkUpdateScope={wsSettings.linkUpdateScope}
          linkUpdateScopeSaving={wsSettings.linkUpdateScopeSaving}
          linkUpdateMessage={wsSettings.linkUpdateMessage}
          blockedExtensions={appSettings.blockedExtensions}
          blockedMessage={appSettings.blockedMessage}
          blockedSaving={appSettings.blockedSaving}
          {ready}
          connectionMessage={message}
          onSetAppearance={(patch) => wsSettings.setAppearance(patch)}
          onSetEditorPreference={(key, input) => appSettings.setEditorPreference(key, input)}
          onSetTabSize={(size) => appSettings.updateTabSize(size)}
          onSetGraphFps={(fps) => appSettings.updateGraphFps(fps)}
          onSetSelectionToolbar={(next) => appSettings.updateSelectionToolbar(next)}
          onSetHighlightColors={(next) => appSettings.updateHighlightColors(next)}
          onSaveCreationFolder={() => wsSettings.saveCreationFolder()}
          onSaveAttachmentFolder={(folder) => wsSettings.saveAttachmentFolder(folder)}
          onSetDefaultNoteMode={(mode) => wsSettings.setDefaultNoteMode(mode)}
          onSaveTemplateSettings={(folder, dateFormat, timeFormat) => { void wsSettings.saveTemplateSettings(folder, dateFormat, timeFormat) }}
          onSetDeletionMode={(mode) => wsSettings.setDeletionMode(mode)}
          onSetAutomaticLinkUpdate={(enabled) => wsSettings.setAutomaticLinkUpdate(enabled)}
          onSetLinkUpdateScope={(scope) => wsSettings.setLinkUpdateScope(scope)}
          onUpdateBlockedExtensions={(transform) => appSettings.updateBlockedExtensions(transform)}
          onPing={ping}
          onSetDebug={(input) => appSettings.setDebug(input)}
          onSetShortcuts={(overrides) => appSettings.updateShortcuts(overrides)}
          onSetPalettePrefixes={(overrides) => appSettings.updatePalettePrefixes(overrides)}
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
