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
  import SplitBranch from './components/SplitBranch.svelte'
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
  import AboutDialog from './components/AboutDialog.svelte'
  import ConfirmDialog from './components/ConfirmDialog.svelte'
  import { getConfirmPrompt, resolveConfirm } from './app/confirmPrompt.svelte'
  import InputPrompt, { type InputPromptSpec } from './components/InputPrompt.svelte'
  import TopBar, { type TopBarMenuActions } from './components/TopBar.svelte'
  import StatusBar from './components/StatusBar.svelte'
  import {
    formatTopBarShortcuts,
    handleAppCaptureKeydown,
    handleAppKeydown,
    isContextMenuShortcut,
    keyboardContextCoords,
    type AppShortcutDeps,
  } from './app/appShortcuts'
  import { removeUnavailableHistoryEntry, workspaceLabel } from './app/appTreeActions'
  import {
    treeChangeSortMode,
    treeCreateEntry,
    treeDeleteEntry,
    treeDropMoveEntry,
    treeEnsureFolderExpanded,
    treeMoveEntry,
    treePerformMove,
    treeRefresh,
    treeRenameEntry,
    treeRevealFolder,
    treeSubmitInlineCreate,
    treeToggleFolder,
    type AppTreeOpsDeps,
  } from './app/appTreeOps'
  import {
    activateTab,
    activeKeyOfFocusedLeaf,
    collapseAllToSingleLeaf,
    createSplitTree,
    findLeaf,
    findTabLeaf,
    focusLeaf,
    getAllLeaves,
    getOtherLeafId,
    isSplitOpen,
    moveTabToLeaf,
    openTabInFocusedLeaf,
    removeTabs,
    splitLeaf,
    toSessionTree,
    updateBranchSizes,
    type LeafNode,
    type SplitDirection,
    type SplitInsertion,
    type SplitTreeState,
  } from './app/splitLayoutTree'
  import { getDraggingTabKey, setDraggingTabKey, TAB_DRAG_MIME } from './app/tabDragState.svelte'
  import { fileOpenKind, formatUnopenableFileMessage, isKnownExternalFile, isMarkdownPath, openWorkspaceFile } from './app/fileActions'
  import AppDialogs from './app/AppDialogs.svelte'
  import { pageWidthPresets, syncWindowBackground, themeTokens, toCssFontStack } from './app/appearance'
  import { AppSettingsController } from './app/appSettingsController.svelte'
  import { WorkspaceSettingsController, type WorkspaceNoticeKind } from './app/workspaceSettingsController.svelte'
  import { LinksController } from './app/linksController.svelte'
  import { TemplateController } from './app/templateController.svelte'
  import { createDefaultGraphPrefs } from './graph/types'
  import {
    MINIMUM_EDITOR_WIDTH,
    MINIMUM_FILES_WIDTH,
    MINIMUM_SPLIT_EDITOR_WIDTH,
    ACTIVITY_WIDTH,
    visiblePanels,
    DEFAULT_CONTENTS_WIDTH,
    DEFAULT_FILES_WIDTH,
    LAYOUT_CHROME_GAP,
    LAYOUT_HORIZONTAL_PADDING,
    clampPanelWidth,
    computePanelWidths,
  } from './app/paneResize'
  import {
    executeWorkspaceMove,
    isPathUnderMove,
    normalizeNotePathKey,
    rebaseMovedPath,
  } from './app/fileOps'
  import {
    buildPaletteCommands,
    buildTabContextItems,
    isProtectedPath,
  } from './app/menus'
  import {
    appRestoreWorkspaceSession,
    appSelectWorkspace,
    type AppSessionOpsDeps,
  } from './app/appSessionOps'
  import {
    appCloseAllOpenTabs,
    appCloseNoteTab,
    appCloseOtherTabs,
    appCloseTabsInMutation,
    appCloseTabsToRight,
    appOpenFile,
    appOpenFileInMutation,
    appPreloadSessionTab,
    recordFocusedNav,
    type AppTabOpsDeps,
    type PreloadedSessionTab,
  } from './app/appTabOps'
  import {
    closeAppContextMenu,
    handleAppContextKeydown,
    handleAppGlobalContextMenu,
    handleAppTreeContextMenu,
    openAppTabContextMenu,
    type AppContextMenuDeps,
  } from './app/appContextMenus'
  import { formatShortcutDisplay } from './app/shortcuts'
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
  import type { AnyWorkspaceSession, LocalHistorySnapshot } from './app/bridgeTypes'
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
    splitLayout = openTabInFocusedLeaf(splitLayout, GRAPH_TAB_KEY)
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
  let splitLayout = $state<SplitTreeState>(createSplitTree())
  let splitHostEl = $state<HTMLDivElement | null>(null)
  let leafRects = $state<Record<string, { top: number; left: number; width: number; height: number }>>({})
  type SplitEdge = 'up' | 'down' | 'left' | 'right'
  const splitEdges: Array<{ id: SplitEdge; direction: SplitDirection; insertion: SplitInsertion }> = [
    { id: 'left', direction: 'horizontal', insertion: 'before' },
    { id: 'right', direction: 'horizontal', insertion: 'after' },
    { id: 'up', direction: 'vertical', insertion: 'before' },
    { id: 'down', direction: 'vertical', insertion: 'after' },
  ]
  let hoveredEdge = $state<{ leafId: string; edge: SplitEdge } | null>(null)
  let activeDraggedTabKey = $derived(getDraggingTabKey())
  let allLeaves = $derived(getAllLeaves(splitLayout))
  let activeTabKey = $derived(activeKeyOfFocusedLeaf(splitLayout))
  let splitOpen = $derived(isSplitOpen(splitLayout))
  let focusedPane = $derived(splitLayout.focusedLeafId)
  let graphTabLeaf = $derived(findTabLeaf(splitLayout, GRAPH_TAB_KEY))
  let graphTabPane = $derived(graphTabLeaf?.id ?? null)
  let graphTabOpen = $derived(graphTabLeaf !== null)
  let graphTabActive = $derived(graphTabLeaf !== null && graphTabLeaf.activeKey === GRAPH_TAB_KEY)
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
  let workspaceName = $derived(selectedWorkspace ? workspaceLabel(selectedWorkspace) : '')
  let navHistory = $state<string[]>([])
  let navIndex = $state(-1)
  let canGoBack = $derived(navIndex > 0)
  let canGoForward = $derived(navIndex >= 0 && navIndex < navHistory.length - 1)
  let openTabs = $derived(noteTabs.length > 0)
  function isTabVisible(key: string): boolean {
    return allLeaves.some((leaf) => leaf.activeKey === key)
  }
  function leafEntries(leaf: LeafNode): PaneTabEntry[] {
    const byKey = new Map(noteTabs.map((tab) => [tab.key, tab]))
    const entries: PaneTabEntry[] = []
    for (const key of leaf.tabKeys) {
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
  function leafActiveKind(leaf: LeafNode): 'markdown' | 'text' | 'graph' | null {
    const key = leaf.activeKey
    if (!key) return null
    if (key === GRAPH_TAB_KEY) return 'graph'
    const tab = noteTabs.find((item) => item.key === key)
    if (!tab) return null
    return isMarkdownPath(tab.path) ? 'markdown' : 'text'
  }
  function clearSplitDragState() {
    hoveredEdge = null
    setDraggingTabKey(null)
  }
  function handleEdgeDragOver(event: DragEvent, leafId: string, edge: SplitEdge) {
    if (tabsLocked || moving) return
    const key = getDraggingTabKey()
    if (!key && !event.dataTransfer?.types.includes(TAB_DRAG_MIME)) return
    event.preventDefault()
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
    if (hoveredEdge?.leafId !== leafId || hoveredEdge?.edge !== edge) {
      hoveredEdge = { leafId, edge }
    }
  }
  function handleEdgeDragLeave(event: DragEvent, leafId: string, edge: SplitEdge) {
    const el = event.currentTarget as HTMLElement | null
    const next = event.relatedTarget as Node | null
    if (el && next && el.contains(next)) return
    if (hoveredEdge?.leafId === leafId && hoveredEdge?.edge === edge) {
      hoveredEdge = null
    }
  }
  function handleEdgeDrop(event: DragEvent, targetLeafId: string, edge: SplitEdge) {
    if (tabsLocked || moving) {
      clearSplitDragState()
      return
    }
    const key = event.dataTransfer?.getData(TAB_DRAG_MIME) || getDraggingTabKey()
    clearSplitDragState()
    if (!key) return
    event.preventDefault()
    const spec = splitEdges.find((item) => item.id === edge)
    if (!spec) return
    void serializeTabAction(async () => {
      if (tabsLocked || moving) return
      const sourceLeaf = findTabLeaf(splitLayout, key)
      if (!sourceLeaf) return
      // Don't split a leaf that only holds the dragged tab onto its own edge.
      if (sourceLeaf.id === targetLeafId && sourceLeaf.tabKeys.length <= 1) return
      const next = splitLeaf(splitLayout, targetLeafId, spec.direction, spec.insertion, key)
      splitLayout = next
      recordFocusedTabNavigation(next)
    })
  }
  function measureLeafRects() {
    const host = splitHostEl
    if (!host) return
    const hostRect = host.getBoundingClientRect()
    const viewports = host.querySelectorAll<HTMLElement>('[data-leaf-viewport]')
    const next: Record<string, { top: number; left: number; width: number; height: number }> = {}
    let changed = false
    for (const el of viewports) {
      const leafId = el.dataset.leafViewport
      if (!leafId) continue
      const r = el.getBoundingClientRect()
      const entry = {
        top: r.top - hostRect.top,
        left: r.left - hostRect.left,
        width: r.width,
        height: r.height,
      }
      next[leafId] = entry
      const prev = leafRects[leafId]
      if (
        !prev
        || Math.abs(prev.top - entry.top) > 0.25
        || Math.abs(prev.left - entry.left) > 0.25
        || Math.abs(prev.width - entry.width) > 0.25
        || Math.abs(prev.height - entry.height) > 0.25
      ) {
        changed = true
      }
    }
    if (changed || Object.keys(next).length !== Object.keys(leafRects).length) {
      leafRects = next
    }
  }
  $effect(() => {
    const host = splitHostEl
    void splitLayout
    void allLeaves.length
    if (!host) return
    const raf = requestAnimationFrame(measureLeafRects)
    if (typeof ResizeObserver === 'undefined') {
      return () => cancelAnimationFrame(raf)
    }
    const observer = new ResizeObserver(() => measureLeafRects())
    observer.observe(host)
    for (const el of host.querySelectorAll<HTMLElement>('[data-leaf-viewport]')) {
      observer.observe(el)
    }
    return () => {
      cancelAnimationFrame(raf)
      observer.disconnect()
    }
  })
  let lastMarkdownKey = $state<string | null>(null)
  $effect(() => {
    if (activeTab?.kind === 'markdown') lastMarkdownKey = activeTab.key
  })
  let sidebarMarkdownTab = $derived.by(() => {
    if (activeTab?.kind === 'markdown') return activeTab
    if (activeTabKey !== GRAPH_TAB_KEY) return null
    if (splitOpen) {
      const otherLeafId = getOtherLeafId(splitLayout, focusedPane)
      const otherLeaf = otherLeafId ? findLeaf(splitLayout, otherLeafId) : null
      const otherTab = otherLeaf ? noteTabs.find((tab) => tab.key === otherLeaf.activeKey && tab.kind === 'markdown') : undefined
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
  let pendingRemoveWorkspace = $state<string | null>(null)
  let aboutOpen = $state(false)
  let aboutReturnFocus: HTMLElement | null = null
  let confirmPrompt = $derived(getConfirmPrompt())
  let inputPromptResolve: ((value: string | null) => void) | undefined
  let modalOpen = $derived(Boolean(bulkClose || movePrompt || deletePrompt || inputPrompt || settingsTabOpen || diffPayload || localHistoryPayload || templates.picker || aboutOpen || pendingRemoveWorkspace !== null || confirmPrompt))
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
          const session = id ? toSessionTree(splitLayout, noteTabs) : null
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
    const shortcutDeps: AppShortcutDeps = {
      getEffectiveShortcuts: () => appSettings.effectiveShortcuts,
      getGraphTabKey: () => GRAPH_TAB_KEY,
      getActiveTabKey: () => activeTabKey,
      getActiveTab: () => activeTab,
      getEditor: (key) => editors[key],
      isModalOpen: () => modalOpen,
      isBlockingPromptOpen: () => Boolean(bulkClose || movePrompt || deletePrompt || inputPrompt || aboutOpen || pendingRemoveWorkspace !== null || confirmPrompt),
      isSettingsTabOpen: () => settingsTabOpen,
      isMoving: () => moving,
      isCreating: () => creating,
      isTabsLocked: () => tabsLocked,
      hasWorkspace: () => Boolean(workspaceId),
      canGoBack: () => canGoBack,
      canGoForward: () => canGoForward,
      onZoomIn: () => { void appSettings.handleZoomIn() },
      onZoomOut: () => { void appSettings.handleZoomOut() },
      onResetZoom: () => { void appSettings.handleResetZoom() },
      onOpenSettings: openSettingsTab,
      onCloseSettings: closeSettingsTab,
      onNavigateBack: () => { void navigateBack() },
      onNavigateForward: () => { void navigateForward() },
      onToggleFilePanel: toggleFilePanel,
      onToggleOutlinePanel: toggleOutlinePanel,
      onOpenCommandPalette: handleOpenCommandPalette,
      onOpenSearch: handleOpenSearch,
      onCloseGraphTab: closeGraphTab,
      onCloseNoteTab: (key) => { void closeNoteTab(key) },
      onCreateNote: () => { void createEntry('note') },
      onInsertTemplate: () => { void templates.openPicker() },
      onInsertCurrentDate: () => { templates.insertCurrentValue('date') },
      onInsertCurrentTime: () => { templates.insertCurrentValue('time') },
    }
    function onKeydown(event: KeyboardEvent) {
      handleAppKeydown(event, shortcutDeps)
    }
    function beforeUnload(event: BeforeUnloadEvent) {
      if (!noteTabs.some((tab) => editors[tab.key]?.hasUnsavedWork())) return
      event.preventDefault()
      event.returnValue = ''
    }
    function onCaptureKeydown(event: KeyboardEvent) {
      handleAppCaptureKeydown(event, shortcutDeps)
    }
    function onMouseButtonNavigate(event: MouseEvent) {
      if (event.button !== 3 && event.button !== 4) return
      event.preventDefault()
      event.stopPropagation()
      if (event.type !== 'mouseup' || modalOpen || moving || tabsLocked) return
      if (event.button === 3) navigateBack()
      else navigateForward()
    }
    function onEscapeDrag(event: KeyboardEvent) {
      if (event.key === 'Escape' && getDraggingTabKey() !== null) clearSplitDragState()
    }
    function onWindowBlurDrag() {
      if (getDraggingTabKey() !== null) clearSplitDragState()
    }
    function onWindowDragEnd() {
      if (getDraggingTabKey() !== null) clearSplitDragState()
    }
    window.addEventListener('pywebviewready', updateBridgeStatus)
    window.addEventListener('focus', onFocus)
    window.addEventListener('blur', onWindowBlurDrag)
    window.addEventListener('dragend', onWindowDragEnd)
    window.addEventListener('drop', onWindowDragEnd)
    window.addEventListener('keydown', onEscapeDrag, true)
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
      window.removeEventListener('blur', onWindowBlurDrag)
      window.removeEventListener('dragend', onWindowDragEnd)
      window.removeEventListener('drop', onWindowDragEnd)
      window.removeEventListener('keydown', onEscapeDrag, true)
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
  let startupAutoOpenDone = false
  async function loadWorkspaces() {
    const api = window.pywebview?.api
    if (!api) return
    try {
      const loaded = await appSettings.loadAppSettings()
      if (loaded) workspaces = loaded
      workspacesLoaded = true
      if (!startupAutoOpenDone && !selectedWorkspace && !loadingWorkspace && workspaces.length > 0 && api.get_startup_mode) {
        startupAutoOpenDone = true
        try {
          const mode = await api.get_startup_mode()
          if (mode === 'last' && !selectedWorkspace && !loadingWorkspace && workspaces.length > 0) {
            const last = await api.get_last_workspace?.() ?? null
            if (last && !selectedWorkspace && !loadingWorkspace && workspaces.length > 0) {
              const lastKey = notePathKey(last)
              const matched = workspaces.find((entry) => notePathKey(entry) === lastKey)
              if (matched) void selectWorkspace(matched)
            }
          }
        } catch (error) {
          console.error(error)
        }
      }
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
    if (action === 'remove') {
      pendingRemoveWorkspace = path
      return
    }
    if (action === 'relocate' && isActive) {
      setWorkspaceMessage('Switch workspaces before changing this workspace path.', 'warning')
      return
    }
    workspaceListBusy = true
    try {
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
    } catch (error) {
      setWorkspaceMessage(`Could not update workspaces: ${String(error)}`, 'error')
    } finally { workspaceListBusy = false }
  }

  async function confirmRemoveWorkspace() {
    const path = pendingRemoveWorkspace
    pendingRemoveWorkspace = null
    const api = window.pywebview?.api
    if (!path || !api || workspaceListBusy || loadingWorkspace || moving || wsSettings.appearanceSaving || wsSettings.deletionModeSaving) return
    await serializeTabAction(async () => {
      if (workspaceListBusy || loadingWorkspace || moving || wsSettings.appearanceSaving || wsSettings.deletionModeSaving) return
      const isActive = Boolean(selectedWorkspace && notePathKey(path) === notePathKey(selectedWorkspace))
      if (isActive) {
        const previousId = workspaceId
        const previousSession = previousId ? toSessionTree(splitLayout, noteTabs) : null
        sessionPersistencePaused = true
        workspaceListBusy = true
        try {
          const closed = await closeAllTabsInMutation()
          if (!closed) return
          if (previousId && previousSession) await writeSessionSnapshot(previousId, previousSession)
          workspaces = await api.remove_workspace(path)
          unopenableFile = null
          settingsMessage = ''
          selectedWorkspace = null
          workspaceId = null
          workspaceMediaUrl = ''
          workspaceFileReadUrl = ''
          sessionReadyWorkspaceId = null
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
          splitLayout = createSplitTree()
          if (workspacePicker) workspacePicker.open = false
          setWorkspaceMessage('Workspace removed from the list.', 'info')
        } catch (error) {
          setWorkspaceMessage(`Could not update workspaces: ${String(error)}`, 'error')
        } finally {
          sessionPersistencePaused = false
          workspaceListBusy = false
        }
        return
      }
      workspaceListBusy = true
      try {
        workspaces = await api.remove_workspace(path)
        setWorkspaceMessage('Workspace removed from the list.', 'info')
      } catch (error) {
        setWorkspaceMessage(`Could not update workspaces: ${String(error)}`, 'error')
      } finally {
        workspaceListBusy = false
      }
    })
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

  function queueSessionSave(id: string, session: AnyWorkspaceSession): Promise<void> {
    const api = window.pywebview?.api
    const saveSession = api?.save_session
    if (!api || !saveSession) return Promise.resolve()
    const save = () => saveSession.call(api, id, session)
    const pending = sessionSaveQueue.then(save)
    sessionSaveQueue = pending.then(() => undefined, () => undefined)
    return pending
  }

  async function writeSessionSnapshot(id: string, session: AnyWorkspaceSession): Promise<void> {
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
    const session = toSessionTree(splitLayout, noteTabs)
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
    const next = removeUnavailableHistoryEntry(navHistory, navIndex, index)
    navHistory = next.history
    navIndex = next.index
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

  function getTabOpsDeps(): AppTabOpsDeps {
    return {
      getWorkspaceId: () => workspaceId,
      getWorkspaceFileReadUrl: () => workspaceFileReadUrl,
      getNoteTabs: () => noteTabs,
      setNoteTabs: (v) => { noteTabs = v },
      getSplitLayout: () => splitLayout,
      setSplitLayout: (v) => { splitLayout = v },
      getActiveTabKey: () => activeTabKey,
      getGraphTabOpen: () => graphTabOpen,
      graphTabKey: GRAPH_TAB_KEY,
      getTabsLocked: () => tabsLocked,
      setTabsLocked: (v) => { tabsLocked = v },
      getNavIndex: () => navIndex,
      setNavIndex: (v) => { navIndex = v },
      getNavHistory: () => navHistory,
      getBulkClose: () => bulkClose,
      setBulkClose: (v) => { bulkClose = v },
      getBulkCancelRequested: () => bulkCancelRequested,
      setBulkCancelRequested: (v) => { bulkCancelRequested = v },
      waitForBulkChoice: () => new Promise<'save' | 'discard' | 'cancel'>((resolve) => { bulkCloseChoice = resolve }),
      clearBulkChoice: () => { bulkCloseChoice = undefined },
      getEditors: () => editors,
      getTabStatuses: () => tabStatuses,
      setTabStatuses: (v) => { tabStatuses = v },
      getTabOutlines: () => tabOutlines,
      setTabOutlines: (v) => { tabOutlines = v },
      getDocumentInfo: () => documentInfo,
      pendingInitialSnapshots,
      allocateTabKey: () => `tab-${++nextTabId}`,
      markTabMounted,
      notePathKey,
      setUnopenableFile: (v) => { unopenableFile = v },
      setWorkspaceMessage,
      clearWorkspaceMessage,
      openTreeFile,
      closeGraphTab,
      recordNavigation,
      removeUnavailableHistoryItem,
      updateOpenNotes,
      checkRegisteredNotes,
      serializeTabAction,
    }
  }
  const openFile = (path: string, fragment?: string, options?: { newTab?: boolean; historyDelta?: number; location?: EditorLocation }) =>
    appOpenFile(getTabOpsDeps(), path, fragment, options)
  const openFileInMutation = (path: string, fragment?: string, options?: { newTab?: boolean; historyDelta?: number; location?: EditorLocation; requestedWorkspaceId?: string | null }) =>
    appOpenFileInMutation(getTabOpsDeps(), path, fragment, options)

  function recordFocusedTabNavigation(layout: SplitTreeState = splitLayout) {
    recordFocusedNav(getTabOpsDeps(), layout)
  }

  function handleFocusPane(leafId: string) {
    if (tabsLocked) return
    const nextLayout = focusLeaf(splitLayout, leafId)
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

  function openSplitForTab(key: string, direction: SplitDirection = 'horizontal') {
    void serializeTabAction(async () => {
      if (tabsLocked || moving) return
      const sourceLeaf = findTabLeaf(splitLayout, key)
      if (!sourceLeaf) {
        setWorkspaceMessage('Tab is no longer open.', 'warning')
        return
      }
      const next = splitLeaf(splitLayout, sourceLeaf.id, direction, 'after', key)
      splitLayout = next
      recordFocusedTabNavigation(next)
    })
  }

  function moveTabAcrossPanes(key: string, targetLeafId: string, insertIndex?: number) {
    void serializeTabAction(async () => {
      if (tabsLocked || moving) return
      const next = moveTabToLeaf(splitLayout, key, targetLeafId, insertIndex)
      splitLayout = next
      recordFocusedTabNavigation(next)
    })
  }

  function handleResizeBranch(branchId: string, sizes: number[]) {
    if (tabsLocked) return
    splitLayout = updateBranchSizes(splitLayout, branchId, sizes)
  }

  function closeSplitView() {
    void serializeTabAction(async () => {
      if (tabsLocked || moving) return
      if (!isSplitOpen(splitLayout)) return
      const next = collapseAllToSingleLeaf(splitLayout)
      splitLayout = next
      recordFocusedTabNavigation(next)
    })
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

  const closeTabsInMutation = (targetKeys: Set<string>, options: { nextActiveKey?: string | null } = {}) =>
    appCloseTabsInMutation(getTabOpsDeps(), targetKeys, options)

  async function closeAllTabsInMutation(): Promise<boolean> {
    return closeTabsInMutation(new Set(noteTabs.map((tab) => tab.key)))
  }

  const closeOtherTabs = (keepKey: string) => appCloseOtherTabs(getTabOpsDeps(), keepKey)
  const closeTabsToRight = (fromKey: string) => appCloseTabsToRight(getTabOpsDeps(), fromKey)
  const closeAllOpenTabs = () => appCloseAllOpenTabs(getTabOpsDeps())
  const closeNoteTab = (key: string) => appCloseNoteTab(getTabOpsDeps(), key)

  function resolveSettingsInvoker(): HTMLElement | null {
    const active = document.activeElement
    if (!(active instanceof HTMLElement) || active === document.body) return null
    if (active.closest('.popup-menu')) {
      const owningMenu = active.closest('.compact-menu') ?? active.closest('.settings-menu, details')
      return owningMenu?.querySelector<HTMLElement>(':scope > summary') ?? null
    }
    return active
  }

  function openAboutDialog() {
    if (!aboutOpen) {
      aboutReturnFocus = resolveSettingsInvoker()
    }
    aboutOpen = true
  }

  function closeAboutDialog() {
    const target = aboutReturnFocus
    aboutReturnFocus = null
    aboutOpen = false
    if (!target) return
    requestAnimationFrame(() => {
      if (target.isConnected && target.getClientRects().length > 0) {
        target.focus()
      }
    })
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
    const sourceLeafId = focusedPane
    await openFile(path, undefined, { newTab: true })
    await serializeTabAction(async () => {
      if (!originalWorkspace || workspaceId !== originalWorkspace || moving || tabsLocked) return
      const tab = noteTabs.find((item) => notePathKey(item.path) === notePathKey(path))
      if (!tab) return
      const otherLeafId = getOtherLeafId(splitLayout, sourceLeafId)
      if (otherLeafId) {
        splitLayout = moveTabToLeaf(splitLayout, tab.key, otherLeafId)
      } else {
        const targetId = findTabLeaf(splitLayout, tab.key)?.id ?? sourceLeafId
        splitLayout = splitLeaf(splitLayout, targetId, 'horizontal', 'after', tab.key)
      }
      recordFocusedTabNavigation()
    })
  }
  function getContextMenuDeps(): AppContextMenuDeps {
    return {
      tabsLocked,
      moving,
      creating,
      deletionModeSaving: wsSettings.deletionModeSaving,
      totalTabs: noteTabs.length + (graphTabOpen ? 1 : 0),
      splitOpen,
      splitLayout,
      workspaceId,
      hasBlockingOverlay: () => Boolean(bulkClose || movePrompt),
      getMenu: () => contextMenu,
      setMenu: (next) => { contextMenu = next },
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
      openSplitForTab: (key: string, direction?: SplitDirection) => openSplitForTab(key, direction),
      moveTabAcrossPanes: (key: string, targetLeafId: string) => moveTabAcrossPanes(key, targetLeafId),
      closeSplitView: () => closeSplitView(),
    }
  }
  const tabContextItems = (key: string, filePath?: string): ContextMenuItem[] =>
    buildTabContextItems(key, filePath, getContextMenuDeps())
  const closeContextMenu = (restoreFocus = false) => closeAppContextMenu(getContextMenuDeps(), restoreFocus)
  const handleTreeContextMenu = (target: TreeContextTarget, x: number, y: number, trigger: HTMLElement) =>
    handleAppTreeContextMenu(getContextMenuDeps(), target, x, y, trigger)
  const openTabContextMenu = (event: MouseEvent, key: string, filePath?: string) =>
    openAppTabContextMenu(getContextMenuDeps(), event, key, filePath)
  const handleGlobalContextMenu = (event: MouseEvent) =>
    handleAppGlobalContextMenu(getContextMenuDeps(), event)
  const handleContextKeydown = (event: KeyboardEvent, label: string, buildItems: () => ContextMenuItem[]) =>
    handleAppContextKeydown(getContextMenuDeps(), event, label, buildItems)

  const preloadSessionTab = (id: string, path: string): Promise<PreloadedSessionTab | null> =>
    appPreloadSessionTab(workspaceId, workspaceFileReadUrl, id, path)

  function getSessionOpsDeps(): AppSessionOpsDeps {
    return {
      getWorkspaceId: () => workspaceId,
      setWorkspaceId: (v) => { workspaceId = v },
      setSelectedWorkspace: (v) => { selectedWorkspace = v },
      setWorkspaceMediaUrl: (v) => { workspaceMediaUrl = v },
      setWorkspaceFileReadUrl: (v) => { workspaceFileReadUrl = v },
      setLoadingWorkspace: (v) => { loadingWorkspace = v },
      setSessionReadyWorkspaceId: (v) => { sessionReadyWorkspaceId = v },
      setSessionPersistencePaused: (v) => { sessionPersistencePaused = v },
      getNoteTabs: () => noteTabs,
      setNoteTabs: (v) => { noteTabs = v },
      getSplitLayout: () => splitLayout,
      setSplitLayout: (v) => { splitLayout = v },
      setMountedTabKeys: (v) => { mountedTabKeys = v },
      pendingInitialSnapshots,
      allocateTabKey: () => `tab-${++nextTabId}`,
      preloadSessionTab,
      updateOpenNotes,
      closeAllTabsInMutation,
      writeSessionSnapshot,
      closeWorkspacePicker: () => { if (workspacePicker) workspacePicker.open = false },
      clearWorkspaceMessage,
      setWorkspaceMessage,
      resetTransientWorkspaceState: () => {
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
        splitLayout = createSplitTree()
      },
      isBlockedForWorkspaceSwitch: () => Boolean(wsSettings.appearanceSaving || wsSettings.deletionModeSaving || wsSettings.defaultNoteModeSaving || moving),
      applyLoadedPreferences: (prefs) => wsSettings.applyLoadedPreferences(prefs as Parameters<typeof wsSettings.applyLoadedPreferences>[0]),
      applySnapshot,
      syncTree,
      openFileInMutation,
      notePathKey,
      serializeTabAction,
    }
  }
  const selectWorkspace = (path: string) => appSelectWorkspace(getSessionOpsDeps(), path)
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
    shortcuts: formatTopBarShortcuts(appSettings.effectiveShortcuts),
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
    onOpenAbout: openAboutDialog,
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
  function getTreeOpsDeps(): AppTreeOpsDeps {
    return {
      getWorkspaceId: () => workspaceId,
      getCreating: () => creating,
      setCreating: (v) => { creating = v },
      getMoving: () => moving,
      setMoving: (v) => { moving = v },
      getTabsLocked: () => tabsLocked,
      setTabsLocked: (v) => { tabsLocked = v },
      getDeferredExternalCheck: () => deferredExternalCheck,
      setDeferredExternalCheck: (v) => { deferredExternalCheck = v },
      getExpandedFolders: () => expandedFolders,
      setExpandedFolders: (v) => { expandedFolders = v },
      getInlineCreate: () => inlineCreate,
      setInlineCreate: (v) => { inlineCreate = v },
      getNoteTabs: () => noteTabs,
      setNoteTabs: (v) => { noteTabs = v },
      getSplitLayout: () => splitLayout,
      setSplitLayout: (v) => { splitLayout = v },
      getNavHistory: () => navHistory,
      setNavHistory: (v) => { navHistory = v },
      getSortMode: () => sortMode,
      setSortMode: (v) => { sortMode = v },
      getMovePrompt: () => movePrompt,
      setMovePrompt: (v) => { movePrompt = v },
      getDeletePrompt: () => deletePrompt,
      setDeletePrompt: (v) => { deletePrompt = v },
      getBulkClose: () => bulkClose,
      getCreationFolder: () => wsSettings.creationFolder,
      setCreationFolder: (folder, input) => {
        wsSettings.creationFolder = folder
        wsSettings.creationFolderInput = input
      },
      getAutomaticLinkUpdate: () => wsSettings.automaticLinkUpdate,
      getDeletionMode: () => wsSettings.deletionMode,
      getDeletionModeSaving: () => wsSettings.deletionModeSaving,
      getEditors: () => editors,
      getTabStatuses: () => tabStatuses,
      getTabOutlines: () => tabOutlines,
      getDocumentInfo: () => documentInfo,
      pendingInitialSnapshots,
      pendingInitialTransfers,
      mountedTabKeys,
      isTabVisible,
      setFilePanelOpen: (open) => { filePanelOpen = open },
      applySnapshot,
      syncTree,
      updateOpenNotes,
      checkRegisteredNotes,
      setWorkspaceMessage,
      clearWorkspaceMessage,
      notePathKey,
      askInputPrompt,
      serializeTabAction,
      waitForMoveChoice: () => new Promise<'save' | 'cancel'>((resolve) => { movePromptChoice = resolve }),
      clearMoveChoice: () => { movePromptChoice = undefined },
      waitForDeleteChoice: () => new Promise<'confirm' | 'cancel'>((resolve) => { deletePromptChoice = resolve }),
      clearDeleteChoice: () => { deletePromptChoice = undefined },
    }
  }
  const toggleFolder = (path: string) => treeToggleFolder(getTreeOpsDeps(), path)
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
  const ensureFolderExpanded = (id: string, targetFolder: string) => treeEnsureFolderExpanded(getTreeOpsDeps(), id, targetFolder)
  const createEntry = (kind: 'note' | 'folder', targetFolder = wsSettings.creationFolder) => treeCreateEntry(getTreeOpsDeps(), kind, targetFolder)
  function cancelInlineCreate() {
    inlineCreate = null
  }
  const submitInlineCreate = (kind: 'note' | 'folder', targetFolder: string, name: string) => treeSubmitInlineCreate(getTreeOpsDeps(), kind, targetFolder, name)
  function chooseMovePrompt(choice: 'save' | 'cancel') {
    if (movePrompt?.busy) return
    const resolve = movePromptChoice
    movePromptChoice = undefined
    resolve?.(choice)
  }
  const renameEntry = (source: string, isDirectory: boolean) => treeRenameEntry(getTreeOpsDeps(), source, isDirectory)
  const moveEntry = (source: string, isDirectory = false) => treeMoveEntry(getTreeOpsDeps(), source, isDirectory)
  const dropMoveEntry = (source: string, targetDir: string, isDirectory: boolean) => treeDropMoveEntry(getTreeOpsDeps(), source, targetDir, isDirectory)
  const performMove = (source: string, destination: string, isDirectory: boolean) => treePerformMove(getTreeOpsDeps(), source, destination, isDirectory)
  function chooseDeletePrompt(choice: 'confirm' | 'cancel') {
    const resolve = deletePromptChoice
    deletePromptChoice = undefined
    resolve?.(choice)
  }
  const deleteEntry = (targetPath: string, isDirectory: boolean) => treeDeleteEntry(getTreeOpsDeps(), targetPath, isDirectory)
  const changeSortMode = (mode: SortMode) => treeChangeSortMode(getTreeOpsDeps(), mode)
  const revealFolder = (path: string) => treeRevealFolder(getTreeOpsDeps(), path)
  const refreshTree = (path: string | null) => treeRefresh(getTreeOpsDeps(), path)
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
      onCollapseAll={() => { expandedFolders = [] }}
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
          class="document-host-tree"
          class:split-open={splitOpen}
          class:is-dragging-tab={activeDraggedTabKey !== null}
          bind:this={splitHostEl}
        >
          <SplitBranch
            node={splitLayout.root}
            focusedLeafId={focusedPane}
            onresizebranch={handleResizeBranch}
          >
            {#snippet renderLeaf(leaf)}
              <div
                class="split-leaf-pane"
                class:is-focused={leaf.id === focusedPane}
                data-pane={leaf.id}
              >
                <PaneTabBar
                  pane={leaf.id}
                  tabs={leafEntries(leaf)}
                  activeKey={leaf.activeKey}
                  focused={focusedPane === leaf.id}
                  {splitOpen}
                  {tabsLocked}
                  activeKind={leafActiveKind(leaf)}
                  onFocusPane={handleFocusPane}
                  onActivateTab={handleActivatePaneTab}
                  onCloseTab={handleClosePaneTab}
                  onMoveTab={moveTabAcrossPanes}
                  onTabContextMenu={openTabContextMenu}
                  onTabContextKeydown={(event, key, filePath) => handleContextKeydown(event, 'Tab actions', () => tabContextItems(key, filePath))}
                />
                <!-- svelte-ignore a11y_no_static_element_interactions -->
                <div
                  class="split-leaf-viewport"
                  class:is-focused={leaf.id === focusedPane}
                  data-leaf-viewport={leaf.id}
                  data-pane={leaf.id}
                  onpointerdown={() => handleFocusPane(leaf.id)}
                >
                  {#if !leaf.activeKey}
                    <div class="pane-empty-slot">
                      <EmptyEditor shortcuts={appSettings.effectiveShortcuts} />
                    </div>
                  {/if}
                </div>
              </div>
            {/snippet}
          </SplitBranch>
          {#if activeDraggedTabKey !== null}
            {#each allLeaves as leaf (leaf.id)}
              {@const overlayRect = leafRects[leaf.id]}
              {#if overlayRect}
                <div
                  class="split-edge-overlay"
                  data-leaf-overlay={leaf.id}
                  style={`top:${overlayRect.top}px;left:${overlayRect.left}px;width:${overlayRect.width}px;height:${overlayRect.height}px;`}
                >
                  {#each splitEdges as edge (edge.id)}
                    <!-- svelte-ignore a11y_no_static_element_interactions -->
                    <div
                      class={`split-edge-zone edge-${edge.id}`}
                      class:is-over={hoveredEdge?.leafId === leaf.id && hoveredEdge?.edge === edge.id}
                      data-split-edge={edge.id}
                      data-target-leaf={leaf.id}
                      ondragover={(event) => handleEdgeDragOver(event, leaf.id, edge.id)}
                      ondragenter={(event) => handleEdgeDragOver(event, leaf.id, edge.id)}
                      ondragleave={(event) => handleEdgeDragLeave(event, leaf.id, edge.id)}
                      ondrop={(event) => handleEdgeDrop(event, leaf.id, edge.id)}
                    ></div>
                  {/each}
                </div>
              {/if}
            {/each}
          {/if}
          {#if graphTabActive && graphTabPane}
            {@const graphRect = leafRects[graphTabPane]}
            <!-- svelte-ignore a11y_no_static_element_interactions -->
            <div
              class="pane-editor-slot graph-tab-slot"
              class:pane-focused={focusedPane === graphTabPane}
              data-pane={graphTabPane}
              style={graphRect ? `top:${graphRect.top}px;left:${graphRect.left}px;width:${graphRect.width}px;height:${graphRect.height}px;` : undefined}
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
            {@const leaf = findTabLeaf(splitLayout, tab.key)}
            {@const pane = leaf?.id ?? focusedPane}
            {@const visible = isTabVisible(tab.key)}
            {@const mounted = visible || mountedTabKeys.has(tab.key)}
            {@const slotRect = visible ? leafRects[pane] : undefined}
            <!-- svelte-ignore a11y_no_static_element_interactions -->
            <div
              class="pane-editor-slot"
              class:pane-focused={pane === focusedPane}
              class:inactive={!visible}
              data-pane={pane}
              data-tab-key={tab.key}
              style={slotRect ? `top:${slotRect.top}px;left:${slotRect.left}px;width:${slotRect.width}px;height:${slotRect.height}px;` : undefined}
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
  <StatusBar
    {selectedNote}
    {selectedWorkspace}
    {activeDocumentInfo}
    hasActiveTab={Boolean(activeTab)}
  />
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
  <ConfirmDialog
    open={pendingRemoveWorkspace !== null}
    title="Remove workspace?"
    message="Remove this workspace from the list? Its files will not be deleted."
    confirmLabel="Remove"
    danger={true}
    busy={workspaceListBusy}
    onConfirm={() => { void confirmRemoveWorkspace() }}
    onCancel={() => { pendingRemoveWorkspace = null }}
  />
  <ConfirmDialog
    open={confirmPrompt !== null}
    title={confirmPrompt?.title ?? ''}
    message={confirmPrompt?.message ?? ''}
    confirmLabel={confirmPrompt?.confirmLabel ?? 'Confirm'}
    cancelLabel={confirmPrompt?.cancelLabel ?? 'Cancel'}
    danger={confirmPrompt?.danger ?? false}
    onConfirm={() => resolveConfirm(true)}
    onCancel={() => resolveConfirm(false)}
  />
  <AboutDialog
    open={aboutOpen}
    onClose={closeAboutDialog}
  />
  <ContextMenu
    open={Boolean(contextMenu)}
    x={contextMenu?.x ?? 0}
    y={contextMenu?.y ?? 0}
    label={contextMenu?.label ?? 'Context menu'}
    items={contextMenu?.items ?? []}
    onClose={closeContextMenu}
  />
</main>
