import type { ContextMenuItem } from '../components/ContextMenu.svelte'
import type { TreeContextTarget } from '../components/FileTreePanel.svelte'
import type { SplitDirection, SplitTreeState } from './splitLayoutTree'
import {
  buildFileContextItems,
  buildFolderContextItems,
  buildTabContextItems,
  buildTreeEmptyContextItems,
} from './menus'
import { buildTextContextMenu } from './textContextMenu'
import { isContextMenuShortcut, keyboardContextCoords } from './appShortcuts'

export interface AppContextMenuState {
  x: number
  y: number
  label: string
  items: ContextMenuItem[]
  trigger: HTMLElement | null
}

export interface AppContextMenuDeps {
  tabsLocked: boolean
  moving: boolean
  creating: boolean
  deletionModeSaving: boolean
  totalTabs: number
  splitOpen: boolean
  splitLayout: SplitTreeState
  workspaceId: string | null
  hasBlockingOverlay: () => boolean
  getMenu: () => AppContextMenuState | null
  setMenu: (next: AppContextMenuState | null) => void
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

export function closeAppContextMenu(deps: AppContextMenuDeps, restoreFocus = false): void {
  const trigger = deps.getMenu()?.trigger
  deps.setMenu(null)
  if (restoreFocus && trigger?.isConnected) trigger.focus()
}

export function showAppContextMenu(
  deps: AppContextMenuDeps,
  x: number,
  y: number,
  label: string,
  items: ContextMenuItem[],
  trigger: HTMLElement | null,
): void {
  if (deps.hasBlockingOverlay()) return
  deps.setMenu({ x, y, label, items, trigger })
}

export function handleAppTreeContextMenu(
  deps: AppContextMenuDeps,
  target: TreeContextTarget,
  x: number,
  y: number,
  trigger: HTMLElement,
): void {
  if (target.kind === 'file') {
    showAppContextMenu(deps, x, y, 'File actions', buildFileContextItems(target.path, deps), trigger)
  } else if (target.kind === 'folder') {
    showAppContextMenu(deps, x, y, 'Folder actions', buildFolderContextItems(target.path, deps), trigger)
  } else if (deps.workspaceId) {
    showAppContextMenu(deps, x, y, 'Workspace tree actions', buildTreeEmptyContextItems(deps), trigger)
  }
}

export function openAppTabContextMenu(
  deps: AppContextMenuDeps,
  event: MouseEvent,
  key: string,
  filePath?: string,
): void {
  event.preventDefault()
  event.stopPropagation()
  showAppContextMenu(
    deps,
    event.clientX,
    event.clientY,
    'Tab actions',
    buildTabContextItems(key, filePath, deps),
    event.currentTarget as HTMLElement,
  )
}

export function handleAppGlobalContextMenu(deps: AppContextMenuDeps, event: MouseEvent): void {
  if (event.defaultPrevented) return
  event.preventDefault()
  if (deps.hasBlockingOverlay()) return
  const menu = buildTextContextMenu(event)
  if (!menu) return
  const coords = event.clientX === 0 && event.clientY === 0
    ? keyboardContextCoords(menu.trigger)
    : { x: event.clientX, y: event.clientY }
  showAppContextMenu(deps, coords.x, coords.y, menu.label, menu.items, menu.trigger)
}

export function handleAppContextKeydown(
  deps: AppContextMenuDeps,
  event: KeyboardEvent,
  label: string,
  buildItems: () => ContextMenuItem[],
): void {
  if (!isContextMenuShortcut(event)) return
  event.preventDefault()
  event.stopPropagation()
  const target = event.currentTarget as HTMLElement
  const { x, y } = keyboardContextCoords(target)
  showAppContextMenu(deps, x, y, label, buildItems(), target)
}
