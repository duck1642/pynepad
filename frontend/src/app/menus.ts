import type { ContextMenuItem } from '../components/ContextMenu.svelte'
import type { EditorViewSettings } from '../sharedTypes'
import type { DocumentTab } from './bridgeTypes'
import type { PaletteCommand } from './paletteModes'
import { formatShortcutDisplay, type resolveShortcuts } from './shortcuts'
import {
  findTabLeaf,
  getOtherLeafId,
  type SplitDirection,
  type SplitTreeState,
} from './splitLayoutTree'

export function isProtectedPath(path: string): boolean {
  const normalized = path.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  if (!normalized || normalized === '.') return true
  return normalized.split('/')[0].toLowerCase() === '.pynepad'
}

export type ContextMenuBuilderDeps = {
  tabsLocked: boolean
  moving: boolean
  creating: boolean
  deletionModeSaving: boolean
  totalTabs: number
  splitOpen: boolean
  splitLayout: SplitTreeState
  openFile: (path: string) => void
  openFileInNewTab: (path: string) => void
  openFileInSplit: (path: string) => void
  openTreeFile: (path: string) => void
  revealTreeEntry: (path: string) => void
  createEntry: (kind: 'note' | 'folder', targetFolder: string) => void
  renameEntry: (path: string, isDirectory: boolean) => void
  moveEntry: (path: string, isDirectory: boolean) => void
  deleteEntry: (path: string, isDirectory: boolean) => void
  refreshTree: (path: string) => void
  closeNoteTab: (key: string) => void
  closeOtherTabs: (key: string) => void
  closeTabsToRight: (key: string) => void
  closeAllOpenTabs: () => void
  openSplitForTab: (key: string, direction?: SplitDirection) => void
  moveTabAcrossPanes: (key: string, targetLeafId: string) => void
  closeSplitView: () => void
}

export function buildFileContextItems(path: string, deps: ContextMenuBuilderDeps): ContextMenuItem[] {
  return [
    { kind: 'action', id: 'open', label: 'Open', icon: 'file', disabled: deps.tabsLocked, onSelect: () => deps.openFile(path) },
    { kind: 'action', id: 'open-new-tab', label: 'Open in new tab', icon: 'plus', disabled: deps.tabsLocked, onSelect: () => deps.openFileInNewTab(path) },
    { kind: 'action', id: 'open-in-split', label: 'Open in split view', icon: 'columns', disabled: deps.tabsLocked || deps.moving, onSelect: () => deps.openFileInSplit(path) },
    { kind: 'action', id: 'open-default', label: 'Open with default app', icon: 'external-link', onSelect: () => deps.openTreeFile(path) },
    { kind: 'action', id: 'reveal', label: 'Reveal in Explorer', icon: 'folder-open', onSelect: () => deps.revealTreeEntry(path) },
    { kind: 'divider' },
    { kind: 'action', id: 'rename', label: 'Rename', icon: 'pencil', disabled: deps.tabsLocked || deps.moving, onSelect: () => deps.renameEntry(path, false) },
    { kind: 'action', id: 'move', label: 'Move', icon: 'move', disabled: deps.tabsLocked || deps.moving, onSelect: () => deps.moveEntry(path, false) },
    { kind: 'divider' },
    { kind: 'action', id: 'delete', label: 'Delete', icon: 'trash', danger: true, disabled: deps.tabsLocked || deps.moving || deps.deletionModeSaving || isProtectedPath(path), onSelect: () => deps.deleteEntry(path, false) },
  ]
}

export function buildFolderContextItems(path: string, deps: ContextMenuBuilderDeps): ContextMenuItem[] {
  return [
    { kind: 'action', id: 'new-note', label: 'New note', icon: 'file-plus', disabled: deps.creating || deps.moving, onSelect: () => deps.createEntry('note', path) },
    { kind: 'action', id: 'new-folder', label: 'New folder', icon: 'folder-plus', disabled: deps.creating || deps.moving, onSelect: () => deps.createEntry('folder', path) },
    { kind: 'action', id: 'reveal', label: 'Reveal in Explorer', icon: 'folder-open', onSelect: () => deps.revealTreeEntry(path) },
    { kind: 'divider' },
    { kind: 'action', id: 'rename', label: 'Rename', icon: 'pencil', disabled: deps.tabsLocked || deps.moving, onSelect: () => deps.renameEntry(path, true) },
    { kind: 'action', id: 'move', label: 'Move', icon: 'move', disabled: deps.tabsLocked || deps.moving, onSelect: () => deps.moveEntry(path, true) },
    { kind: 'divider' },
    { kind: 'action', id: 'delete', label: 'Delete', icon: 'trash', danger: true, disabled: deps.tabsLocked || deps.moving || deps.deletionModeSaving || isProtectedPath(path), onSelect: () => deps.deleteEntry(path, true) },
  ]
}

export function buildTreeEmptyContextItems(deps: ContextMenuBuilderDeps): ContextMenuItem[] {
  return [
    { kind: 'action', id: 'new-note', label: 'New note', icon: 'file-plus', disabled: deps.creating || deps.moving, onSelect: () => deps.createEntry('note', '') },
    { kind: 'action', id: 'new-folder', label: 'New folder', icon: 'folder-plus', disabled: deps.creating || deps.moving, onSelect: () => deps.createEntry('folder', '') },
    { kind: 'action', id: 'refresh', label: 'Refresh', icon: 'refresh', onSelect: () => deps.refreshTree('') },
  ]
}

export function buildTabContextItems(key: string, filePath: string | undefined, deps: ContextMenuBuilderDeps): ContextMenuItem[] {
  const leaf = findTabLeaf(deps.splitLayout, key)
  const paneKeys = leaf?.tabKeys ?? []
  const tabIndex = paneKeys.indexOf(key)
  const hasRightTabs = tabIndex !== -1 && tabIndex < paneKeys.length - 1
  const otherLeafId = leaf ? getOtherLeafId(deps.splitLayout, leaf.id) : null
  const items: ContextMenuItem[] = [
    { kind: 'action', id: 'close', label: 'Close', icon: 'x', disabled: deps.tabsLocked, onSelect: () => deps.closeNoteTab(key) },
    { kind: 'action', id: 'close-others', label: 'Close others', icon: 'x', disabled: deps.tabsLocked || paneKeys.length <= 1, onSelect: () => deps.closeOtherTabs(key) },
    { kind: 'action', id: 'close-right', label: 'Close to the right', icon: 'arrow-right', disabled: deps.tabsLocked || !hasRightTabs, onSelect: () => deps.closeTabsToRight(key) },
    { kind: 'action', id: 'close-all', label: 'Close all', icon: 'x', disabled: deps.tabsLocked || deps.totalTabs === 0, onSelect: () => deps.closeAllOpenTabs() },
  ]
  items.push({ kind: 'divider' })
  if (!deps.splitOpen) {
    items.push({
      kind: 'action',
      id: 'open-split',
      label: 'Split right',
      icon: 'columns',
      disabled: deps.tabsLocked || deps.moving,
      onSelect: () => deps.openSplitForTab(key, 'horizontal'),
    })
    items.push({
      kind: 'action',
      id: 'open-split-down',
      label: 'Split down',
      icon: 'columns',
      disabled: deps.tabsLocked || deps.moving,
      onSelect: () => deps.openSplitForTab(key, 'vertical'),
    })
  } else {
    items.push({
      kind: 'action',
      id: 'split-right',
      label: 'Split right',
      icon: 'columns',
      disabled: deps.tabsLocked || deps.moving,
      onSelect: () => deps.openSplitForTab(key, 'horizontal'),
    })
    items.push({
      kind: 'action',
      id: 'split-down',
      label: 'Split down',
      icon: 'columns',
      disabled: deps.tabsLocked || deps.moving,
      onSelect: () => deps.openSplitForTab(key, 'vertical'),
    })
    if (otherLeafId) {
      items.push({
        kind: 'action',
        id: 'move-other-pane',
        label: 'Move to next pane',
        icon: 'arrow-right',
        disabled: deps.tabsLocked || deps.moving,
        onSelect: () => deps.moveTabAcrossPanes(key, otherLeafId),
      })
    }
    items.push({
      kind: 'action',
      id: 'close-split',
      label: 'Close split view',
      icon: 'x',
      disabled: deps.tabsLocked || deps.moving,
      onSelect: () => deps.closeSplitView(),
    })
  }
  if (filePath) {
    items.push({ kind: 'divider' })
    items.push({ kind: 'action', id: 'rename', label: 'Rename', icon: 'pencil', disabled: deps.tabsLocked || deps.moving, onSelect: () => deps.renameEntry(filePath, false) })
    items.push({ kind: 'action', id: 'move', label: 'Move', icon: 'move', disabled: deps.tabsLocked || deps.moving, onSelect: () => deps.moveEntry(filePath, false) })
    items.push({ kind: 'divider' })
    items.push({ kind: 'action', id: 'reveal', label: 'Reveal in Explorer', icon: 'folder-open', onSelect: () => deps.revealTreeEntry(filePath) })
  }
  return items
}

export type PaletteCommandsDeps = {
  workspaceId: string | null
  moving: boolean
  creating: boolean
  tabsLocked: boolean
  activeTabKey: string | null
  activeTab: DocumentTab | null
  activeViewSettings: EditorViewSettings | null
  zoomPercent: number
  canGoBack: boolean
  canGoForward: boolean
  shortcuts: ReturnType<typeof resolveShortcuts>
  addWorkspace: () => Promise<void>
  addWorkspaceDisabled: boolean
  openSearch: (mode?: 'name' | 'content' | 'metadata', options?: { replace?: boolean }) => void
  newNote: () => void
  insertTemplate: () => void | Promise<void>
  insertCurrentDate: () => void
  insertCurrentTime: () => void
  configureTemplateFolder: () => void | Promise<void>
  saveActiveFile: () => void
  compareWithSaved: () => void
  compareWithDisk: () => void
  openLocalHistory: () => void
  canCompareWithDisk: boolean
  closeActiveTab: () => void
  toggleReadMode: () => void
  toggleSourceLiveMode: () => void
  toggleViewSetting: (setting: keyof EditorViewSettings) => void
  toggleFilesPanel: () => void
  toggleOutlinePanel: () => void
  zoomIn: () => void
  zoomOut: () => void
  resetZoom: () => void
  navigateBack: () => void
  navigateForward: () => void
  openSettings: () => void
}

export function buildPaletteCommands(deps: PaletteCommandsDeps): PaletteCommand[] {
  const s = deps.shortcuts
  return [
    {
      id: 'search-files',
      label: 'Quick search files',
      category: 'Search',
      shortcut: s.search ? formatShortcutDisplay(s.search) : '',
      disabled: !deps.workspaceId || deps.moving || deps.tabsLocked,
      keepsPaletteOpen: true,
      run: () => deps.openSearch('name'),
    },
    {
      id: 'search-content',
      label: 'Search in files',
      category: 'Search',
      shortcut: s.content_search ? formatShortcutDisplay(s.content_search) : '',
      disabled: !deps.workspaceId || deps.moving || deps.tabsLocked,
      keepsPaletteOpen: true,
      run: () => deps.openSearch('content'),
    },
    {
      id: 'replace-content',
      label: 'Find and replace',
      category: 'Search',
      shortcut: s.content_replace ? formatShortcutDisplay(s.content_replace) : '',
      disabled: !deps.workspaceId || deps.moving || deps.tabsLocked,
      keepsPaletteOpen: true,
      run: () => deps.openSearch('content', { replace: true }),
    },
    {
      id: 'new-note',
      label: 'New note',
      category: 'File',
      shortcut: s.new_note ? formatShortcutDisplay(s.new_note) : '',
      disabled: !deps.workspaceId || deps.moving || deps.creating || deps.tabsLocked,
      opensOverlay: true,
      run: () => deps.newNote(),
    },
    {
      id: 'insert-template',
      label: 'Insert template',
      category: 'File',
      shortcut: s.insert_template ? formatShortcutDisplay(s.insert_template) : '',
      disabled: !deps.workspaceId || deps.activeTab?.kind !== 'markdown' || deps.tabsLocked || deps.moving,
      opensOverlay: true,
      run: () => deps.insertTemplate(),
    },
    {
      id: 'insert-current-date',
      label: 'Insert current date',
      category: 'File',
      shortcut: s.insert_current_date ? formatShortcutDisplay(s.insert_current_date) : '',
      disabled: !deps.workspaceId || deps.activeTab?.kind !== 'markdown' || deps.tabsLocked || deps.moving,
      run: () => deps.insertCurrentDate(),
    },
    {
      id: 'insert-current-time',
      label: 'Insert current time',
      category: 'File',
      shortcut: s.insert_current_time ? formatShortcutDisplay(s.insert_current_time) : '',
      disabled: !deps.workspaceId || deps.activeTab?.kind !== 'markdown' || deps.tabsLocked || deps.moving,
      run: () => deps.insertCurrentTime(),
    },
    {
      id: 'set-templates-folder',
      label: 'Set templates folder',
      category: 'Preferences',
      disabled: !deps.workspaceId || deps.tabsLocked || deps.moving,
      opensOverlay: true,
      run: () => deps.configureTemplateFolder(),
    },
    {
      id: 'save-file',
      label: 'Save file',
      category: 'File',
      shortcut: s.save ? formatShortcutDisplay(s.save) : '',
      disabled: !deps.activeTabKey || deps.tabsLocked,
      run: () => deps.saveActiveFile(),
    },
    {
      id: 'compare-saved',
      label: 'Compare with saved version',
      category: 'File',
      disabled: !deps.activeTabKey || deps.tabsLocked || deps.moving,
      opensOverlay: true,
      run: () => deps.compareWithSaved(),
    },
    {
      id: 'compare-disk',
      label: 'Compare with disk version',
      category: 'File',
      disabled: !deps.activeTabKey || !deps.canCompareWithDisk || deps.tabsLocked || deps.moving,
      opensOverlay: true,
      run: () => deps.compareWithDisk(),
    },
    {
      id: 'open-local-history',
      label: 'Open Local History',
      category: 'File',
      disabled: !deps.workspaceId || !deps.activeTab || deps.tabsLocked || deps.moving,
      opensOverlay: true,
      run: () => deps.openLocalHistory(),
    },
    {
      id: 'close-tab',
      label: 'Close tab',
      category: 'File',
      shortcut: s.close_tab ? formatShortcutDisplay(s.close_tab) : '',
      disabled: !deps.activeTabKey || deps.tabsLocked || deps.moving,
      run: () => deps.closeActiveTab(),
    },
    {
      id: 'toggle-read-mode',
      label: 'Toggle Read mode',
      category: 'Editor',
      shortcut: s.toggle_read_mode ? formatShortcutDisplay(s.toggle_read_mode) : '',
      disabled: deps.activeTab?.kind !== 'markdown' || deps.tabsLocked || deps.moving,
      run: () => deps.toggleReadMode(),
    },
    {
      id: 'toggle-source-live',
      label: 'Toggle Source / Live',
      category: 'Editor',
      shortcut: s.toggle_source_live ? formatShortcutDisplay(s.toggle_source_live) : '',
      disabled: deps.activeTab?.kind !== 'markdown' || deps.tabsLocked || deps.moving,
      run: () => deps.toggleSourceLiveMode(),
    },
    {
      id: 'toggle-line-numbers',
      label: 'Toggle line numbers',
      category: 'View',
      disabled: !deps.activeViewSettings,
      run: () => deps.toggleViewSetting('lineNumbers'),
    },
    {
      id: 'toggle-word-wrap',
      label: 'Toggle word wrap',
      category: 'View',
      disabled: !deps.activeViewSettings,
      run: () => deps.toggleViewSetting('wordWrap'),
    },
    {
      id: 'toggle-files-panel',
      label: 'Toggle Left sidebar',
      category: 'View',
      shortcut: s.toggle_files_panel ? formatShortcutDisplay(s.toggle_files_panel) : '',
      run: () => deps.toggleFilesPanel(),
    },
    {
      id: 'toggle-outline-panel',
      label: 'Toggle Right sidebar',
      category: 'View',
      shortcut: s.toggle_outline_panel ? formatShortcutDisplay(s.toggle_outline_panel) : '',
      run: () => deps.toggleOutlinePanel(),
    },
    {
      id: 'zoom-in',
      label: 'Zoom in',
      category: 'View',
      shortcut: 'Ctrl++',
      disabled: deps.zoomPercent >= 200,
      run: () => deps.zoomIn(),
    },
    {
      id: 'zoom-out',
      label: 'Zoom out',
      category: 'View',
      shortcut: 'Ctrl+-',
      disabled: deps.zoomPercent <= 80,
      run: () => deps.zoomOut(),
    },
    {
      id: 'zoom-reset',
      label: `Reset zoom (${deps.zoomPercent}%)`,
      category: 'View',
      shortcut: 'Ctrl+0',
      disabled: deps.zoomPercent === 100,
      run: () => deps.resetZoom(),
    },
    {
      id: 'navigate-back',
      label: 'Navigate back',
      category: 'Navigate',
      shortcut: s.navigate_back ? formatShortcutDisplay(s.navigate_back) : '',
      disabled: !deps.canGoBack || deps.tabsLocked || deps.moving,
      run: () => deps.navigateBack(),
    },
    {
      id: 'navigate-forward',
      label: 'Navigate forward',
      category: 'Navigate',
      shortcut: s.navigate_forward ? formatShortcutDisplay(s.navigate_forward) : '',
      disabled: !deps.canGoForward || deps.tabsLocked || deps.moving,
      run: () => deps.navigateForward(),
    },
    {
      id: 'add-workspace',
      label: 'Add workspace...',
      category: 'Workspace',
      disabled: deps.addWorkspaceDisabled,
      opensOverlay: true,
      run: deps.addWorkspace,
    },
    {
      id: 'open-settings',
      label: 'Open Settings',
      category: 'Preferences',
      shortcut: s.open_settings ? formatShortcutDisplay(s.open_settings) : '',
      opensOverlay: true,
      run: () => deps.openSettings(),
    },
  ]
}
