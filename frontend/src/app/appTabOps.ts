import { tick } from 'svelte'
import type {
  BulkCloseState,
  DocumentEditorHandle,
  DocumentTab,
} from './bridgeTypes'
import type {
  DocumentInfo,
  DocumentKind,
  EditorLocation,
  EditorStatus,
  FlatOutlineHeading,
  LoadedFileSnapshot,
} from '../sharedTypes'
import { fileOpenKind, formatUnopenableFileMessage, isKnownExternalFile, isMarkdownPath } from './fileActions'
import { readNoteFast, readTextFileResultFast } from './fastFileRead'
import {
  activateTab,
  activeKeyOfFocusedPane,
  findTabPane,
  focusPane,
  openTabInFocusedPane,
  removeTabs,
  type SplitLayoutState,
} from './splitLayout'

export interface PreloadedSessionTab {
  path: string
  kind: DocumentKind
  initialSnapshot: LoadedFileSnapshot
}

export interface AppTabOpsDeps {
  getWorkspaceId: () => string | null
  getWorkspaceFileReadUrl: () => string
  getNoteTabs: () => DocumentTab[]
  setNoteTabs: (v: DocumentTab[]) => void
  getSplitLayout: () => SplitLayoutState
  setSplitLayout: (v: SplitLayoutState) => void
  getActiveTabKey: () => string | null
  getGraphTabOpen: () => boolean
  graphTabKey: string
  getTabsLocked: () => boolean
  setTabsLocked: (v: boolean) => void
  getNavIndex: () => number
  setNavIndex: (v: number) => void
  getNavHistory: () => string[]
  getBulkClose: () => BulkCloseState | null
  setBulkClose: (v: BulkCloseState | null) => void
  getBulkCancelRequested: () => boolean
  setBulkCancelRequested: (v: boolean) => void
  waitForBulkChoice: () => Promise<'save' | 'discard' | 'cancel'>
  clearBulkChoice: () => void
  getEditors: () => Record<string, DocumentEditorHandle | undefined>
  getTabStatuses: () => Record<string, EditorStatus>
  setTabStatuses: (v: Record<string, EditorStatus>) => void
  getTabOutlines: () => Record<string, FlatOutlineHeading[]>
  setTabOutlines: (v: Record<string, FlatOutlineHeading[]>) => void
  getDocumentInfo: () => Record<string, DocumentInfo | undefined>
  pendingInitialSnapshots: Map<string, LoadedFileSnapshot>
  allocateTabKey: () => string
  markTabMounted: (key: string) => void
  notePathKey: (path: string) => string
  setUnopenableFile: (v: { path: string; message: string } | null) => void
  setWorkspaceMessage: (text: string, kind?: 'error' | 'warning' | 'info' | 'progress') => void
  clearWorkspaceMessage: () => void
  openTreeFile: (path: string) => Promise<void>
  closeGraphTab: () => void
  recordNavigation: (path: string) => void
  removeUnavailableHistoryItem: (index: number) => void
  updateOpenNotes: (tabs: DocumentTab[], id?: string | null) => Promise<boolean>
  checkRegisteredNotes: () => Promise<void>
  serializeTabAction: <T>(action: () => Promise<T>) => Promise<T>
}

export function recordFocusedNav(deps: AppTabOpsDeps, layout: SplitLayoutState = deps.getSplitLayout()): void {
  const focusedKey = activeKeyOfFocusedPane(layout)
  if (!focusedKey) return
  const tab = deps.getNoteTabs().find((item) => item.key === focusedKey)
  if (tab) deps.recordNavigation(tab.path)
}

export async function appOpenFileInMutation(
  deps: AppTabOpsDeps,
  path: string,
  fragment?: string,
  options?: { newTab?: boolean; historyDelta?: number; location?: EditorLocation; requestedWorkspaceId?: string | null },
): Promise<void> {
  const requestedWorkspaceId = options?.requestedWorkspaceId === undefined
    ? deps.getWorkspaceId()
    : options.requestedWorkspaceId
  const newTab = Boolean(options?.newTab)
  const location = options?.location
  if (!requestedWorkspaceId || requestedWorkspaceId !== deps.getWorkspaceId() || deps.getTabsLocked()) return
  const historyIndex = options?.historyDelta === undefined ? undefined : deps.getNavIndex() + options.historyDelta
  if (historyIndex !== undefined) {
    const target = deps.getNavHistory()[historyIndex]
    if (!target) return
    path = target
  }
  deps.setUnopenableFile(null)
  deps.clearWorkspaceMessage()
  const markdown = isMarkdownPath(path)
  if (!markdown && isKnownExternalFile(path)) {
    if (historyIndex === undefined) await deps.openTreeFile(path)
    else deps.removeUnavailableHistoryItem(historyIndex)
    return
  }
  const pathKey = deps.notePathKey(path)
  const noteTabs = deps.getNoteTabs()
  const existing = noteTabs.find((tab) => deps.notePathKey(tab.path) === pathKey)
  if (existing) {
    deps.markTabMounted(existing.key)
    deps.setSplitLayout(activateTab(deps.getSplitLayout(), existing.key))
    if (historyIndex === undefined) deps.recordNavigation(existing.path)
    else deps.setNavIndex(historyIndex)
    if (location) {
      await tick()
      await deps.getEditors()[existing.key]?.navigateToLocation?.(location.line, location.column)
    } else if (fragment && existing.kind === 'markdown') {
      await tick()
      await deps.getEditors()[existing.key]?.navigateToFragment?.(fragment)
    }
    return
  }
  const key = deps.allocateTabKey()
  const kind: DocumentKind = markdown ? 'markdown' : 'text'
  deps.setTabsLocked(true)
  try {
    let initialSnapshot: LoadedFileSnapshot | undefined
    if (kind === 'text') {
      const api = window.pywebview?.api
      if (!api?.read_text_file) {
        if (historyIndex === undefined) await deps.openTreeFile(path)
        return
      }
      try {
        const result = await readTextFileResultFast(
          deps.getWorkspaceFileReadUrl(),
          requestedWorkspaceId,
          path,
          () => api.read_text_file!(requestedWorkspaceId, path),
        )
        if (requestedWorkspaceId !== deps.getWorkspaceId()) return
        if (!result.ok) {
          deps.setUnopenableFile({ path, message: formatUnopenableFileMessage(path, result) })
          if (historyIndex !== undefined) deps.removeUnavailableHistoryItem(historyIndex)
          return
        }
        initialSnapshot = {
          path: result.path,
          content: result.content,
          version: result.version,
          has_bom: result.has_bom,
        }
      } catch (error) {
        if (requestedWorkspaceId === deps.getWorkspaceId()) deps.setWorkspaceMessage('Could not open the file.')
        if (requestedWorkspaceId === deps.getWorkspaceId() && historyIndex !== undefined) {
          deps.removeUnavailableHistoryItem(historyIndex)
        }
        console.error(error)
        return
      }
    }
    await tick()
    const activeTabKey = deps.getActiveTabKey()
    const currentTabs = deps.getNoteTabs()
    const currentIndex = !newTab && activeTabKey
      ? currentTabs.findIndex((tab) => tab.key === activeTabKey)
      : -1
    const currentTab = currentIndex >= 0 ? currentTabs[currentIndex] : undefined
    const editors = deps.getEditors()
    const currentEditor = currentTab ? editors[currentTab.key] : undefined
    const currentStatus = currentTab ? (currentEditor?.closeStatus() ?? deps.getTabStatuses()[currentTab.key]) : undefined
    const canReplace = Boolean(
      currentTab &&
      !currentEditor?.hasUnsavedWork() &&
      !currentStatus?.dirty &&
      !currentStatus?.saving &&
      !currentStatus?.conflict,
    )
    const newEntry: DocumentTab = { key, path, kind }
    const next = canReplace && currentTab
      ? currentTabs.map((tab, index) => (index === currentIndex ? newEntry : tab))
      : [...currentTabs, newEntry]
    if (!(await deps.updateOpenNotes(next))) return
    if (canReplace && currentTab) {
      deps.pendingInitialSnapshots.delete(currentTab.key)
      const nextStatuses = { ...deps.getTabStatuses() }
      delete deps.getDocumentInfo()[currentTab.key]
      delete nextStatuses[currentTab.key]
      deps.setTabStatuses(nextStatuses)
      const nextOutlines = { ...deps.getTabOutlines() }
      delete nextOutlines[currentTab.key]
      deps.setTabOutlines(nextOutlines)
    }
    if (initialSnapshot) deps.pendingInitialSnapshots.set(key, initialSnapshot)
    deps.setNoteTabs(next)
    deps.setSplitLayout(openTabInFocusedPane(deps.getSplitLayout(), key, canReplace && currentTab ? currentTab.key : null))
    if (historyIndex === undefined) deps.recordNavigation(path)
    else deps.setNavIndex(historyIndex)
  } finally {
    deps.setTabsLocked(false)
  }
  await deps.checkRegisteredNotes()
  if (location) {
    await tick()
    await deps.getEditors()[key]?.navigateToLocation?.(location.line, location.column)
  } else if (fragment && kind === 'markdown') {
    await deps.getEditors()[key]?.navigateToFragment?.(fragment)
  }
}

export async function appOpenFile(
  deps: AppTabOpsDeps,
  path: string,
  fragment?: string,
  options?: { newTab?: boolean; historyDelta?: number; location?: EditorLocation },
): Promise<void> {
  const requestedWorkspaceId = deps.getWorkspaceId()
  return deps.serializeTabAction(() =>
    appOpenFileInMutation(deps, path, fragment, { ...options, requestedWorkspaceId }),
  )
}

export async function appCloseTabsInMutation(
  deps: AppTabOpsDeps,
  targetKeys: Set<string>,
  options: { nextActiveKey?: string | null } = {},
): Promise<boolean> {
  const id = deps.getWorkspaceId()
  const noteTabs = deps.getNoteTabs()
  const targets = noteTabs.filter((tab) => targetKeys.has(tab.key))
  const remaining = noteTabs.filter((tab) => !targetKeys.has(tab.key))
  if (targets.length === 0) {
    return id && noteTabs.length === 0 ? await deps.updateOpenNotes([], id) : true
  }
  if (!id) return true
  deps.setTabsLocked(true)
  deps.setBulkCancelRequested(false)
  const editors = deps.getEditors()
  const inFlight = targets.filter((tab) => editors[tab.key]?.closeStatus().saving)
  deps.setBulkClose(inFlight.length ? { paths: [], error: '', busy: true, cancelable: true } : null)
  let discardedTabs: DocumentTab[] = []
  try {
    await Promise.all(inFlight.map((tab) => editors[tab.key]?.waitForSave()))
    if (deps.getBulkCancelRequested()) return false
    await tick()
    const tabStatuses = deps.getTabStatuses()
    const dirtyTabs = targets.filter((tab) => {
      const status = editors[tab.key]?.closeStatus() ?? tabStatuses[tab.key]
      return status?.dirty || status?.saving
    })
    if (dirtyTabs.length) {
      deps.setBulkClose({ paths: dirtyTabs.map((tab) => tab.path), error: '', busy: false, cancelable: true })
      let choice = await deps.waitForBulkChoice()
      while (choice !== 'cancel') {
        deps.setBulkClose({ paths: dirtyTabs.map((tab) => tab.path), error: '', busy: true, cancelable: true })
        if (choice === 'save') {
          const results = await Promise.all(targets.map(async (tab) => {
            const instance = editors[tab.key]
            const status = instance?.closeStatus() ?? deps.getTabStatuses()[tab.key]
            if (!instance || (!status?.dirty && !status?.saving)) return true
            return instance.save()
          }))
          if (deps.getBulkCancelRequested()) return false
          await tick()
          if (deps.getBulkCancelRequested()) return false
          const unresolved = targets.filter((tab) => {
            const status = editors[tab.key]?.closeStatus() ?? deps.getTabStatuses()[tab.key]
            return status?.dirty || status?.saving
          })
          if (results.every(Boolean) && unresolved.length === 0) break
          deps.setBulkClose({
            paths: unresolved.length ? unresolved.map((tab) => tab.path) : dirtyTabs.map((tab) => tab.path),
            error: 'Some notes could not be saved. Resolve their conflicts or discard all changes to close.',
            busy: false,
            cancelable: true,
          })
          choice = await deps.waitForBulkChoice()
          continue
        }
        const results = await Promise.all(dirtyTabs.map((tab) => editors[tab.key]?.discardForClose() ?? false))
        discardedTabs = dirtyTabs.filter((_, index) => results[index])
        if (deps.getBulkCancelRequested()) return false
        if (results.every(Boolean)) break
        for (const tab of discardedTabs) editors[tab.key]?.resumeAfterFailedClose()
        discardedTabs = []
        deps.setBulkClose({
          paths: dirtyTabs.map((tab) => tab.path),
          error: 'Some recovery drafts could not be discarded. Open tabs were kept.',
          busy: false,
          cancelable: true,
        })
        choice = await deps.waitForBulkChoice()
      }
      if (choice === 'cancel') return false
    } else {
      deps.setBulkClose(null)
    }
    const currentBulk = deps.getBulkClose()
    if (currentBulk) deps.setBulkClose({ ...currentBulk, busy: true, cancelable: false })
    if (!(await deps.updateOpenNotes(remaining, id))) {
      deps.setWorkspaceMessage('The open file list could not be cleared. Open tabs are still open.')
      return false
    }
    for (const key of targetKeys) deps.pendingInitialSnapshots.delete(key)
    deps.setNoteTabs(remaining)
    const nextStatuses = { ...deps.getTabStatuses() }
    const nextOutlines = { ...deps.getTabOutlines() }
    const documentInfo = deps.getDocumentInfo()
    for (const key of targetKeys) {
      delete documentInfo[key]
      delete nextStatuses[key]
      delete nextOutlines[key]
    }
    deps.setTabStatuses(nextStatuses)
    deps.setTabOutlines(nextOutlines)
    deps.setSplitLayout(removeTabs(deps.getSplitLayout(), targetKeys, options.nextActiveKey))
    discardedTabs = []
    return true
  } finally {
    for (const tab of discardedTabs) editors[tab.key]?.resumeAfterFailedClose()
    deps.clearBulkChoice()
    deps.setBulkCancelRequested(false)
    deps.setBulkClose(null)
    deps.setTabsLocked(false)
  }
}

export async function appCloseOtherTabs(deps: AppTabOpsDeps, keepKey: string): Promise<void> {
  const requestedWorkspaceId = deps.getWorkspaceId()
  return deps.serializeTabAction(async () => {
    if (deps.getTabsLocked() || requestedWorkspaceId !== deps.getWorkspaceId()) return
    const layout = deps.getSplitLayout()
    const pane = findTabPane(layout, keepKey)
    const paneKeys = pane ? layout.panes[pane].tabKeys : deps.getNoteTabs().map((tab) => tab.key)
    const targetKeys = new Set(paneKeys.filter((key) => key !== keepKey))
    if (await appCloseTabsInMutation(deps, targetKeys, { nextActiveKey: keepKey })) {
      await deps.checkRegisteredNotes()
    }
  })
}

export async function appCloseTabsToRight(deps: AppTabOpsDeps, fromKey: string): Promise<void> {
  const requestedWorkspaceId = deps.getWorkspaceId()
  return deps.serializeTabAction(async () => {
    if (deps.getTabsLocked() || requestedWorkspaceId !== deps.getWorkspaceId()) return
    const layout = deps.getSplitLayout()
    const pane = findTabPane(layout, fromKey)
    if (!pane) return
    const paneKeys = layout.panes[pane].tabKeys
    const index = paneKeys.indexOf(fromKey)
    if (index === -1) return
    const targetKeys = new Set(paneKeys.slice(index + 1))
    if (await appCloseTabsInMutation(deps, targetKeys, { nextActiveKey: fromKey })) {
      await deps.checkRegisteredNotes()
    }
  })
}

export async function appCloseAllOpenTabs(deps: AppTabOpsDeps): Promise<void> {
  const requestedWorkspaceId = deps.getWorkspaceId()
  return deps.serializeTabAction(async () => {
    if (deps.getTabsLocked() || requestedWorkspaceId !== deps.getWorkspaceId()) return
    const targetKeys = new Set(deps.getNoteTabs().map((tab) => tab.key))
    if (deps.getGraphTabOpen()) targetKeys.add(deps.graphTabKey)
    await appCloseTabsInMutation(deps, targetKeys, { nextActiveKey: null })
  })
}

export async function appCloseNoteTab(deps: AppTabOpsDeps, key: string): Promise<void> {
  if (key === deps.graphTabKey) {
    deps.closeGraphTab()
    return
  }
  const requestedWorkspaceId = deps.getWorkspaceId()
  return deps.serializeTabAction(async () => {
    if (deps.getTabsLocked() || requestedWorkspaceId !== deps.getWorkspaceId()) return
    const noteTabs = deps.getNoteTabs()
    const tab = noteTabs.find((item) => item.key === key)
    if (!tab) return
    const instance = deps.getEditors()[key]
    deps.setTabsLocked(true)
    const layout = deps.getSplitLayout()
    const pane = findTabPane(layout, key)
    const previousFocusedPane = layout.focusedPane
    const previousPaneActive = pane ? layout.panes[pane].activeKey : null
    const status = deps.getTabStatuses()[key]
    const needsPrompt = Boolean(instance && (instance.hasUnsavedWork() || status?.dirty || status?.saving))
    if (needsPrompt) {
      deps.setSplitLayout(activateTab(layout, key))
      await tick()
    }
    try {
      if (instance && !(await instance.prepareClose())) return
      const next = noteTabs.filter((item) => item.key !== key)
      if (!(await deps.updateOpenNotes(next))) {
        instance?.resumeAfterFailedClose()
        return
      }
      deps.pendingInitialSnapshots.delete(key)
      deps.setNoteTabs(next)
      const nextStatuses = { ...deps.getTabStatuses() }
      delete deps.getDocumentInfo()[key]
      delete nextStatuses[key]
      deps.setTabStatuses(nextStatuses)
      const nextOutlines = { ...deps.getTabOutlines() }
      delete nextOutlines[key]
      deps.setTabOutlines(nextOutlines)
      const afterRemove = removeTabs(
        deps.getSplitLayout(),
        new Set([key]),
        previousPaneActive && previousPaneActive !== key ? previousPaneActive : null,
      )
      deps.setSplitLayout(afterRemove.splitOpen ? focusPane(afterRemove, previousFocusedPane) : afterRemove)
      await deps.checkRegisteredNotes()
    } finally {
      deps.setTabsLocked(false)
      recordFocusedNav(deps)
    }
  })
}

export async function appPreloadSessionTab(
  workspaceId: string | null,
  workspaceFileReadUrl: string,
  id: string,
  path: string,
): Promise<PreloadedSessionTab | null> {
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
