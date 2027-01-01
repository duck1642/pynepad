import type { DocumentEditorHandle, DocumentTab } from './bridgeTypes'
import type { TopBarMenuActions } from '../components/TopBar.svelte'
import { formatShortcutDisplay, matchesShortcut, type ShortcutActionId } from './shortcuts'

export type EffectiveShortcuts = Record<ShortcutActionId, string>

export function formatTopBarShortcuts(effectiveShortcuts: EffectiveShortcuts): TopBarMenuActions['shortcuts'] {
  const fmt = (id: ShortcutActionId) => (effectiveShortcuts[id] ? formatShortcutDisplay(effectiveShortcuts[id]) : undefined)
  return {
    newNote: fmt('new_note'),
    save: fmt('save'),
    closeTab: fmt('close_tab'),
    search: fmt('search'),
    commandPalette: fmt('command_palette'),
    contentSearch: fmt('content_search'),
    contentReplace: fmt('content_replace'),
    insertTemplate: fmt('insert_template'),
    insertDate: fmt('insert_current_date'),
    insertTime: fmt('insert_current_time'),
    toggleFilesPanel: fmt('toggle_files_panel'),
    toggleOutlinePanel: fmt('toggle_outline_panel'),
    toggleReadMode: fmt('toggle_read_mode'),
    toggleSourceLive: fmt('toggle_source_live'),
    navigateBack: fmt('navigate_back'),
    navigateForward: fmt('navigate_forward'),
    openSettings: fmt('open_settings'),
  }
}

export function isContextMenuShortcut(event: KeyboardEvent): boolean {
  return event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')
}

export function keyboardContextCoords(el: HTMLElement): { x: number; y: number } {
  const rect = el.getBoundingClientRect()
  return { x: Math.round(rect.left + Math.min(rect.width / 2, 48)), y: Math.round(rect.bottom + 2) }
}

export interface AppShortcutDeps {
  getEffectiveShortcuts: () => EffectiveShortcuts
  getGraphTabKey: () => string
  getActiveTabKey: () => string | null
  getActiveTab: () => DocumentTab | null
  getEditor: (key: string) => DocumentEditorHandle | undefined
  isModalOpen: () => boolean
  isBlockingPromptOpen: () => boolean
  isSettingsTabOpen: () => boolean
  isMoving: () => boolean
  isCreating: () => boolean
  isTabsLocked: () => boolean
  hasWorkspace: () => boolean
  canGoBack: () => boolean
  canGoForward: () => boolean
  onZoomIn: () => void
  onZoomOut: () => void
  onResetZoom: () => void
  onOpenSettings: () => void
  onCloseSettings: () => void
  onNavigateBack: () => void
  onNavigateForward: () => void
  onToggleFilePanel: () => void
  onToggleOutlinePanel: () => void
  onOpenCommandPalette: () => void
  onOpenSearch: (mode?: 'name' | 'content' | 'metadata', options?: { replace?: boolean; query?: string }) => void
  onCloseGraphTab: () => void
  onCloseNoteTab: (key: string) => void
  onCreateNote: () => void
  onInsertTemplate: () => void
  onInsertCurrentDate: () => void
  onInsertCurrentTime: () => void
}

export function handleAppKeydown(event: KeyboardEvent, deps: AppShortcutDeps): void {
  if (event.target instanceof Element && event.target.closest('[data-shortcut-recorder]')) return
  if ((event.ctrlKey || event.metaKey) && !event.altKey) {
    if (event.key === '+' || event.code === 'NumpadAdd' || (!event.shiftKey && event.key === '=')) {
      event.preventDefault()
      deps.onZoomIn()
      return
    }
    if (!event.shiftKey && (event.key === '-' || event.code === 'NumpadSubtract')) {
      event.preventDefault()
      deps.onZoomOut()
      return
    }
    if (!event.shiftKey && (event.key === '0' || event.code === 'Numpad0')) {
      event.preventDefault()
      deps.onResetZoom()
      return
    }
  }
  const settingsTabOpen = deps.isSettingsTabOpen()
  const blockingPromptOpen = deps.isBlockingPromptOpen()
  const modalOpen = deps.isModalOpen()
  const moving = deps.isMoving()
  const tabsLocked = deps.isTabsLocked()
  const shortcuts = deps.getEffectiveShortcuts()
  const activeTab = deps.getActiveTab()
  const activeTabKey = deps.getActiveTabKey()

  if (event.key === 'Escape' && settingsTabOpen && !event.defaultPrevented) {
    if (blockingPromptOpen) return
    if (document.querySelector('.settings-modal details.setting-select[open]')) return
    event.preventDefault()
    deps.onCloseSettings()
    return
  }
  if (matchesShortcut(event, shortcuts.open_settings)) {
    if (!event.repeat && !blockingPromptOpen && (!modalOpen || settingsTabOpen)) {
      event.preventDefault()
      if (settingsTabOpen) deps.onCloseSettings()
      else deps.onOpenSettings()
    }
    return
  }
  if (matchesShortcut(event, shortcuts.navigate_back)) {
    if (!modalOpen && !moving && !tabsLocked && deps.canGoBack()) {
      event.preventDefault()
      deps.onNavigateBack()
    }
    return
  }
  if (matchesShortcut(event, shortcuts.navigate_forward)) {
    if (!modalOpen && !moving && !tabsLocked && deps.canGoForward()) {
      event.preventDefault()
      deps.onNavigateForward()
    }
    return
  }
  if (matchesShortcut(event, shortcuts.toggle_read_mode)) {
    if (!event.repeat && !modalOpen && !moving && !tabsLocked && activeTab?.kind === 'markdown') {
      event.preventDefault()
      deps.getEditor(activeTab.key)?.toggleReadMode?.()
    }
    return
  }
  if (matchesShortcut(event, shortcuts.toggle_source_live)) {
    if (!event.repeat && !modalOpen && !moving && !tabsLocked && activeTab?.kind === 'markdown') {
      event.preventDefault()
      deps.getEditor(activeTab.key)?.toggleSourceLiveMode?.()
    }
    return
  }
  if (matchesShortcut(event, shortcuts.toggle_files_panel)) {
    if (!event.repeat && !modalOpen) {
      event.preventDefault()
      deps.onToggleFilePanel()
    }
    return
  }
  if (matchesShortcut(event, shortcuts.toggle_outline_panel)) {
    if (!event.repeat && !modalOpen) {
      event.preventDefault()
      deps.onToggleOutlinePanel()
    }
    return
  }
  if (matchesShortcut(event, shortcuts.command_palette)) {
    if (!event.repeat && !modalOpen && !moving && !tabsLocked) {
      event.preventDefault()
      deps.onOpenCommandPalette()
    }
    return
  }
  if (matchesShortcut(event, shortcuts.search)) {
    event.preventDefault()
    if (tabsLocked || moving || modalOpen) return
    deps.onOpenSearch()
    return
  }
  if (matchesShortcut(event, shortcuts.close_tab)) {
    if (!event.repeat && !modalOpen && !moving && !tabsLocked) {
      if (activeTabKey === deps.getGraphTabKey()) {
        event.preventDefault()
        deps.onCloseGraphTab()
      } else if (activeTabKey) {
        event.preventDefault()
        deps.onCloseNoteTab(activeTabKey)
      }
    }
    return
  }
  if (matchesShortcut(event, shortcuts.new_note)) {
    if (!event.repeat && !modalOpen && !moving && !deps.isCreating() && !tabsLocked && deps.hasWorkspace()) {
      event.preventDefault()
      deps.onCreateNote()
    }
    return
  }
  if (matchesShortcut(event, shortcuts.insert_template)) {
    if (!event.repeat && !modalOpen && !moving && !tabsLocked && activeTab?.kind === 'markdown') {
      event.preventDefault()
      deps.onInsertTemplate()
    }
    return
  }
  if (matchesShortcut(event, shortcuts.insert_current_date)) {
    if (!event.repeat && !modalOpen && !moving && !tabsLocked && activeTab?.kind === 'markdown') {
      event.preventDefault()
      deps.onInsertCurrentDate()
    }
    return
  }
  if (matchesShortcut(event, shortcuts.insert_current_time)) {
    if (!event.repeat && !modalOpen && !moving && !tabsLocked && activeTab?.kind === 'markdown') {
      event.preventDefault()
      deps.onInsertCurrentTime()
    }
    return
  }
  if (!matchesShortcut(event, shortcuts.save)) return
  const instance = activeTabKey ? deps.getEditor(activeTabKey) : undefined
  if (!instance) return
  event.preventDefault()
  if (tabsLocked) return
  if (!instance.closeStatus().dirty) {
    void instance.checkExternalNow()
    return
  }
  void instance.save()
}

export function handleAppCaptureKeydown(event: KeyboardEvent, deps: AppShortcutDeps): void {
  const target = event.target instanceof Element ? event.target : null
  if (target?.closest('[data-shortcut-recorder]')) return
  if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'f') {
    if (target?.closest('input, textarea, select, [contenteditable="true"], dialog, [role="dialog"]')) return
    if (deps.isModalOpen() || deps.isMoving() || deps.isTabsLocked()) return
    const activeTabKey = deps.getActiveTabKey()
    const editor = activeTabKey ? deps.getEditor(activeTabKey) : undefined
    if (!editor?.openFind) return
    event.preventDefault()
    event.stopPropagation()
    editor.openFind()
    return
  }
  if (deps.isModalOpen() || deps.isMoving() || deps.isTabsLocked()) return
  const shortcuts = deps.getEffectiveShortcuts()
  if (matchesShortcut(event, shortcuts.content_search)) {
    event.preventDefault()
    event.stopPropagation()
    deps.onOpenSearch('content')
    return
  }
  if (matchesShortcut(event, shortcuts.content_replace)) {
    event.preventDefault()
    event.stopPropagation()
    deps.onOpenSearch('content', { replace: true })
  }
}
