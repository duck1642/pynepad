import { tick } from 'svelte'
import type {
  DeletePromptState,
  DocumentEditorHandle,
  DocumentTab,
  EditorTransferState,
  MovePromptState,
  TreeSnapshot,
} from './bridgeTypes'
import type {
  DocumentInfo,
  EditorStatus,
  FlatOutlineHeading,
  LoadedFileSnapshot,
  SupportedDeletionMode,
} from '../sharedTypes'
import type { SortMode } from '../components/FileTreePanel.svelte'
import type { InputPromptSpec } from '../components/InputPrompt.svelte'
import { fileOpenKind } from './fileActions'
import { executeWorkspaceMove, isPathUnderMove, rebaseMovedPath } from './fileOps'
import { isProtectedPath } from './menus'
import { removeTabs, type SplitTreeState } from './splitLayoutTree'
import {
  computeNextExpandedFolders,
  formatDeleteOutcome,
  formatMoveOutcome,
  normalizeRelativePath,
  resolveDropDestination,
  resolveRenameDestination,
} from './appTreeActions'
import type { WorkspaceNoticeKind } from './workspaceSettingsController.svelte'

export interface AppTreeOpsDeps {
  getWorkspaceId: () => string | null
  getCreating: () => boolean
  setCreating: (v: boolean) => void
  getMoving: () => boolean
  setMoving: (v: boolean) => void
  getTabsLocked: () => boolean
  setTabsLocked: (v: boolean) => void
  getDeferredExternalCheck: () => boolean
  setDeferredExternalCheck: (v: boolean) => void
  getExpandedFolders: () => string[]
  setExpandedFolders: (v: string[]) => void
  getInlineCreate: () => { kind: 'note' | 'folder'; parent: string } | null
  setInlineCreate: (v: { kind: 'note' | 'folder'; parent: string } | null) => void
  getNoteTabs: () => DocumentTab[]
  setNoteTabs: (v: DocumentTab[]) => void
  getSplitLayout: () => SplitTreeState
  setSplitLayout: (v: SplitTreeState) => void
  getNavHistory: () => string[]
  setNavHistory: (v: string[]) => void
  getSortMode: () => SortMode
  setSortMode: (v: SortMode) => void
  getMovePrompt: () => MovePromptState | null
  setMovePrompt: (v: MovePromptState | null) => void
  getDeletePrompt: () => DeletePromptState | null
  setDeletePrompt: (v: DeletePromptState | null) => void
  getBulkClose: () => unknown
  getCreationFolder: () => string
  setCreationFolder: (folder: string, input: string) => void
  getAutomaticLinkUpdate: () => boolean
  getDeletionMode: () => string
  getDeletionModeSaving: () => boolean
  getEditors: () => Record<string, DocumentEditorHandle | undefined>
  getTabStatuses: () => Record<string, EditorStatus | undefined>
  getTabOutlines: () => Record<string, FlatOutlineHeading[]>
  getDocumentInfo: () => Record<string, DocumentInfo | undefined>
  pendingInitialSnapshots: Map<string, LoadedFileSnapshot>
  pendingInitialTransfers: Map<string, EditorTransferState>
  mountedTabKeys: Set<string>
  isTabVisible: (key: string) => boolean
  setFilePanelOpen: (open: boolean) => void
  applySnapshot: (snapshot: TreeSnapshot) => void
  syncTree: () => Promise<boolean>
  updateOpenNotes: (tabs: DocumentTab[], id: string) => Promise<boolean>
  checkRegisteredNotes: () => Promise<void>
  setWorkspaceMessage: (text: string, kind?: WorkspaceNoticeKind) => void
  clearWorkspaceMessage: () => void
  notePathKey: (path: string) => string
  askInputPrompt: (spec: InputPromptSpec) => Promise<string | null>
  serializeTabAction: <T>(action: () => Promise<T>) => Promise<T>
  waitForMoveChoice: () => Promise<'save' | 'cancel'>
  clearMoveChoice: () => void
  waitForDeleteChoice: () => Promise<'confirm' | 'cancel'>
  clearDeleteChoice: () => void
}

export async function treeToggleFolder(deps: AppTreeOpsDeps, path: string): Promise<void> {
  const api = window.pywebview?.api
  const id = deps.getWorkspaceId()
  if (!api || !id) return
  const expanded = deps.getExpandedFolders()
  const closing = expanded.includes(path)
  const affected = closing ? expanded.filter((p) => p === path || p.startsWith(`${path}/`)) : [path]
  deps.setExpandedFolders(closing ? expanded.filter((p) => !affected.includes(p)) : [...expanded, path])
  try {
    for (const folder of affected) deps.applySnapshot(await api.set_directory_visible(id, folder, !closing))
  } catch (error) {
    if (id === deps.getWorkspaceId()) {
      deps.setWorkspaceMessage('Could not update the folder.')
      console.error(error)
    }
  }
}

export async function treeEnsureFolderExpanded(deps: AppTreeOpsDeps, id: string, targetFolder: string): Promise<void> {
  const api = window.pywebview?.api
  if (!api || !targetFolder) return
  const parts = targetFolder.replace(/\\/g, '/').split('/').filter(Boolean)
  let prefix = ''
  for (const part of parts) {
    prefix = prefix ? `${prefix}/${part}` : part
    const expanded = deps.getExpandedFolders()
    if (!expanded.includes(prefix)) {
      deps.setExpandedFolders([...expanded, prefix])
      try {
        deps.applySnapshot(await api.set_directory_visible(id, prefix, true))
      } catch (error) {
        console.error(error)
      }
    }
  }
}

export async function treeCreateEntry(
  deps: AppTreeOpsDeps,
  kind: 'note' | 'folder',
  targetFolder = deps.getCreationFolder(),
): Promise<void> {
  const api = window.pywebview?.api
  const id = deps.getWorkspaceId()
  if (!api || !id || deps.getCreating()) return
  const normalized = normalizeRelativePath(targetFolder)
  deps.setFilePanelOpen(true)
  deps.clearWorkspaceMessage()
  if (normalized) {
    await treeEnsureFolderExpanded(deps, id, normalized)
  }
  if (id !== deps.getWorkspaceId()) return
  deps.setInlineCreate({ kind, parent: normalized })
}

export async function treeSubmitInlineCreate(
  deps: AppTreeOpsDeps,
  kind: 'note' | 'folder',
  targetFolder: string,
  name: string,
): Promise<void> {
  const api = window.pywebview?.api
  const id = deps.getWorkspaceId()
  if (!api || !id || deps.getCreating()) return
  deps.setCreating(true)
  deps.clearWorkspaceMessage()
  try {
    if (kind === 'note') await api.create_note(id, targetFolder, name)
    else await api.create_directory(id, targetFolder, name)
    if (id === deps.getWorkspaceId()) {
      deps.setInlineCreate(null)
      if (targetFolder) await treeEnsureFolderExpanded(deps, id, targetFolder)
      await deps.syncTree()
    }
  } catch (error) {
    if (id === deps.getWorkspaceId()) {
      deps.setWorkspaceMessage('Could not create the item. Check its name, location, and whether it already exists.')
    }
    console.error(error)
  } finally {
    deps.setCreating(false)
  }
}

export async function treeRenameEntry(deps: AppTreeOpsDeps, source: string, isDirectory: boolean): Promise<void> {
  if (!deps.getWorkspaceId() || deps.getMoving() || deps.getTabsLocked()) return
  const normalized = source.replace(/\\/g, '/')
  const currentName = normalized.split('/').pop() ?? normalized
  const raw = await deps.askInputPrompt({
    title: isDirectory ? 'Rename folder' : 'Rename file',
    initialValue: currentName,
    confirmLabel: 'Rename',
    selectMode: isDirectory ? 'all' : 'stem',
  })
  if (raw === null) return
  const resolved = resolveRenameDestination(normalized, raw)
  if (!resolved.ok) {
    if (resolved.error) deps.setWorkspaceMessage(resolved.error)
    return
  }
  await treePerformMove(deps, resolved.normalizedSource, resolved.destination, isDirectory)
}

export async function treeMoveEntry(deps: AppTreeOpsDeps, source: string, isDirectory = false): Promise<void> {
  if (!deps.getWorkspaceId() || deps.getMoving() || deps.getTabsLocked()) return
  const normalized = source.replace(/\\/g, '/')
  const raw = await deps.askInputPrompt({
    title: isDirectory ? 'Move folder' : 'Move file',
    initialValue: normalized,
    hint: 'Workspace-relative path (e.g. folder/note.md)',
    confirmLabel: 'Move',
    selectMode: 'all',
  })
  if (raw === null) return
  const destination = raw.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  if (!destination) {
    deps.setWorkspaceMessage('Destination path cannot be empty.')
    return
  }
  if (destination === normalized) return
  await treePerformMove(deps, normalized, destination, isDirectory)
}

export async function treeDropMoveEntry(
  deps: AppTreeOpsDeps,
  source: string,
  targetDir: string,
  isDirectory: boolean,
): Promise<void> {
  if (!deps.getWorkspaceId() || deps.getMoving() || deps.getTabsLocked()) return
  const resolved = resolveDropDestination(source, targetDir, isDirectory, deps.notePathKey)
  if (!resolved) return
  await treePerformMove(deps, resolved.normalizedSource, resolved.destination, isDirectory)
}

export async function treePerformMove(
  deps: AppTreeOpsDeps,
  source: string,
  destination: string,
  isDirectory: boolean,
): Promise<void> {
  const requestedWorkspaceId = deps.getWorkspaceId()
  return deps.serializeTabAction(async () => {
    const api = window.pywebview?.api
    const id = requestedWorkspaceId
    if (!api || !id || id !== deps.getWorkspaceId() || deps.getMoving() || deps.getTabsLocked()) return
    if (!isDirectory) {
      const sourceKind = fileOpenKind(source)
      const destKind = fileOpenKind(destination)
      const editable = (kind: string) => kind === 'markdown' || kind === 'text'
      if (editable(sourceKind) !== editable(destKind)) {
        deps.setWorkspaceMessage('Cannot change between text and external file types.')
        return
      }
    }
    deps.setMoving(true)
    deps.setTabsLocked(true)
    deps.setDeferredExternalCheck(false)
    deps.clearWorkspaceMessage()
    let moved = false
    let movedDestination = destination
    try {
      await tick()
      const editors = deps.getEditors()
      const tabStatuses = deps.getTabStatuses()
      const noteTabs = deps.getNoteTabs()
      const automaticLinkUpdate = deps.getAutomaticLinkUpdate()
      const affectedTabs = noteTabs.filter((tab) =>
        (automaticLinkUpdate && tab.kind === 'markdown') || isPathUnderMove(tab.path, source),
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
        ? noteTabs.find((tab) => deps.notePathKey(tab.path) === deps.notePathKey(source))
        : undefined
      const dirtyTabs = affectedTabs.filter((tab) => {
        if (swapTab && tab.key === swapTab.key) return false
        const status = editors[tab.key]?.closeStatus() ?? tabStatuses[tab.key]
        return status?.dirty || status?.saving || status?.conflict
      })
      if (dirtyTabs.length) {
        deps.setMovePrompt({ paths: dirtyTabs.map((tab) => tab.path), error: '', busy: false })
        const choice = await deps.waitForMoveChoice()
        if (choice === 'cancel') return
        deps.setMovePrompt({ paths: dirtyTabs.map((tab) => tab.path), error: '', busy: true })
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
          deps.setWorkspaceMessage(`Could not save before moving: ${stillUnsaved.map((tab) => tab.path).join(', ')}. Resolve any errors or conflicts first.`)
          return
        }
        deps.setMovePrompt(null)
      }

      const capturedTransfer = swapTab
        ? (editors[swapTab.key]?.captureTransferState?.() ?? null)
        : null

      const moveResult = await executeWorkspaceMove(
        api,
        id,
        source,
        destination,
        automaticLinkUpdate,
        (progressText) => deps.setWorkspaceMessage(progressText, 'progress'),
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
      const documentInfo = deps.getDocumentInfo()
      const tabOutlines = deps.getTabOutlines()
      const nextTabs = noteTabs.flatMap((tab) => {
        if (!isPathUnderMove(tab.path, source)) return [tab]
        const nextPath = rebaseMovedPath(tab.path, source, result.destination)
        const nextKind = fileOpenKind(nextPath)
        if (nextKind === 'external') {
          closedMovedKeys.add(tab.key)
          deps.pendingInitialSnapshots.delete(tab.key)
          deps.mountedTabKeys.delete(tab.key)
          delete documentInfo[tab.key]
          delete tabStatuses[tab.key]
          delete tabOutlines[tab.key]
          return []
        }
        if (nextKind !== tab.kind) {
          kindChangedKeys.add(tab.key)
          deps.pendingInitialSnapshots.delete(tab.key)
          if (capturedTransfer && swapTab && tab.key === swapTab.key) {
            editors[tab.key]?.markTransferredOut?.()
            deps.pendingInitialTransfers.set(tab.key, { ...capturedTransfer, path: nextPath })
          }
          if (!deps.isTabVisible(tab.key)) deps.mountedTabKeys.delete(tab.key)
          if (tab.kind === 'markdown') delete tabOutlines[tab.key]
          return [{ ...tab, path: nextPath, kind: nextKind }]
        }
        const editor = editors[tab.key]
        const deferLiveRefresh = updatedKeys.has(deps.notePathKey(nextPath)) && !kindChangedKeys.has(tab.key)
        if (editor) editor.relocatePath(nextPath, deferLiveRefresh ? { deferLiveRefresh: true } : undefined)
        else deps.pendingInitialSnapshots.delete(tab.key)
        return [{ ...tab, path: nextPath }]
      })
      deps.setNoteTabs(nextTabs)
      if (closedMovedKeys.size > 0) {
        deps.setSplitLayout(removeTabs(deps.getSplitLayout(), closedMovedKeys))
      }
      deps.setNavHistory(deps.getNavHistory().map((path) => rebaseMovedPath(path, source, result.destination)))

      const prevExpanded = new Set(deps.getExpandedFolders())
      const nextExpanded = computeNextExpandedFolders(deps.getExpandedFolders(), source, result.destination, isDirectory)
      deps.setExpandedFolders(nextExpanded)
      const syncErrors: string[] = []
      let folderSyncFailed = false
      for (const folder of nextExpanded) {
        if (!prevExpanded.has(folder)) {
          try {
            deps.applySnapshot(await api.set_directory_visible(id, folder, true))
          } catch (error) {
            folderSyncFailed = true
            console.error(error)
          }
        }
      }
      if (folderSyncFailed) syncErrors.push('Could not expand moved folders.')

      if (!(await deps.updateOpenNotes(nextTabs, id))) {
        syncErrors.push('Could not update the open file list.')
      }
      await tick()
      for (const tab of nextTabs) {
        const key = deps.notePathKey(tab.path)
        if (updatedKeys.has(key) && !kindChangedKeys.has(tab.key)) {
          const editor = editors[tab.key]
          if (editor) await editor.reloadAfterMove(rewrittenByKey.get(key))
          else deps.pendingInitialSnapshots.delete(tab.key)
        }
      }
      if (!(await deps.syncTree())) {
        syncErrors.push('Could not refresh the file tree.')
      }
      const moveOutcome = formatMoveOutcome(moveResult, automaticLinkUpdate, syncErrors)
      deps.setWorkspaceMessage(moveOutcome.text, moveOutcome.kind)
    } catch (error) {
      if (moved) {
        deps.setWorkspaceMessage(
          `Moved to ${movedDestination}, but the interface could not finish syncing: ${String(error)}`,
          'warning',
        )
      } else {
        deps.setWorkspaceMessage(`Could not complete the move: ${String(error)}`, 'error')
      }
      console.error(error)
    } finally {
      deps.clearMoveChoice()
      deps.setMovePrompt(null)
      deps.setMoving(false)
      deps.setTabsLocked(false)
      if (moved || deps.getDeferredExternalCheck()) {
        deps.setDeferredExternalCheck(false)
        await deps.checkRegisteredNotes()
      }
    }
  })
}

export async function treeDeleteEntry(deps: AppTreeOpsDeps, targetPath: string, isDirectory: boolean): Promise<void> {
  const requestedWorkspaceId = deps.getWorkspaceId()
  const normalized = targetPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  if (
    !requestedWorkspaceId
    || deps.getMoving()
    || deps.getTabsLocked()
    || deps.getDeletionModeSaving()
    || deps.getDeletePrompt()
    || deps.getBulkClose()
    || deps.getMovePrompt()
  ) return
  if (isProtectedPath(normalized)) {
    deps.setWorkspaceMessage('Workspace settings folder cannot be deleted.')
    return
  }
  const deletionMode = deps.getDeletionMode()
  if (deletionMode !== 'recycle_bin' && deletionMode !== 'permanent') {
    deps.setWorkspaceMessage('Custom trash folder deletion is not supported yet. Choose System recycle bin or Permanently delete in Settings.')
    return
  }
  const activeMode: SupportedDeletionMode = deletionMode
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
  return deps.serializeTabAction(async () => {
    const api = window.pywebview?.api
    const id = requestedWorkspaceId
    if (!api?.delete_entry || !id || id !== deps.getWorkspaceId() || deps.getMoving() || deps.getTabsLocked() || deps.getDeletionModeSaving()) return
    deps.setMoving(true)
    deps.setTabsLocked(true)
    deps.setDeferredExternalCheck(false)
    deps.clearWorkspaceMessage()
    let deleted = false
    const displayName = normalized.split('/').pop() ?? normalized
    try {
      await tick()
      const matchesDeleted = (candidate: string) => (
        isDirectory
          ? isPathUnderMove(candidate, normalized)
          : deps.notePathKey(candidate) === deps.notePathKey(normalized)
      )
      const noteTabs = deps.getNoteTabs()
      const editors = deps.getEditors()
      const tabStatuses = deps.getTabStatuses()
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

      deps.setDeletePrompt({
        path: normalized,
        isDirectory,
        mode: activeMode,
        dirtyPaths: dirtyTabs.map((tab) => tab.path),
        busy: false,
      })
      await tick()
      const choice = await deps.waitForDeleteChoice()
      if (choice === 'cancel') return

      const currentPrompt = deps.getDeletePrompt()
      if (currentPrompt) deps.setDeletePrompt({ ...currentPrompt, busy: true })
      const result = await api.delete_entry(id, normalized, activeMode)
      deleted = true
      deps.setDeletePrompt(null)

      const removedKeys = new Set(affectedTabs.map((tab) => tab.key))
      const syncErrors: string[] = []
      const documentInfo = deps.getDocumentInfo()
      const tabOutlines = deps.getTabOutlines()
      let remainingTabs = noteTabs
      if (removedKeys.size > 0) {
        const results = await Promise.all(affectedTabs.map((tab) => editors[tab.key]?.discardForClose() ?? true))
        if (!results.every(Boolean)) syncErrors.push('Some recovery drafts could not be discarded.')
        remainingTabs = noteTabs.filter((tab) => !removedKeys.has(tab.key))
        deps.setNoteTabs(remainingTabs)
        for (const key of removedKeys) {
          delete documentInfo[key]
          delete tabStatuses[key]
          delete tabOutlines[key]
        }
        deps.setSplitLayout(removeTabs(deps.getSplitLayout(), removedKeys))
      }

      deps.setExpandedFolders(deps.getExpandedFolders().filter((folder) => !matchesDeleted(folder)))
      const creationFolder = deps.getCreationFolder()
      if (creationFolder && matchesDeleted(creationFolder) && !result.warning) {
        deps.setCreationFolder('', '.')
      }

      if (!(await deps.updateOpenNotes(remainingTabs, id))) {
        syncErrors.push('Could not update the open file list.')
      }
      await tick()
      if (!(await deps.syncTree())) {
        syncErrors.push('Could not refresh the file tree.')
      }

      const deleteOutcome = formatDeleteOutcome(result, displayName, syncErrors)
      deps.setWorkspaceMessage(deleteOutcome.text, deleteOutcome.kind)
    } catch (error) {
      if (!deleted) {
        await deps.syncTree()
        deps.setWorkspaceMessage(`Could not delete "${displayName}": ${String(error)}`, 'error')
      } else {
        deps.setWorkspaceMessage(
          `Deleted "${displayName}", but the interface could not finish syncing: ${String(error)}`,
          'warning',
        )
      }
      console.error(error)
    } finally {
      deps.clearDeleteChoice()
      deps.setDeletePrompt(null)
      deps.setMoving(false)
      deps.setTabsLocked(false)
      if (deleted || deps.getDeferredExternalCheck()) {
        deps.setDeferredExternalCheck(false)
        await deps.checkRegisteredNotes()
      }
      if (previousFocus?.isConnected) {
        await tick()
        previousFocus.focus()
      }
    }
  })
}

export async function treeChangeSortMode(deps: AppTreeOpsDeps, mode: SortMode): Promise<void> {
  const api = window.pywebview?.api
  const id = deps.getWorkspaceId()
  if (!api || !id) return
  try {
    const snapshot = await api.set_tree_sort(id, mode)
    if (id !== deps.getWorkspaceId()) return
    deps.setSortMode(mode)
    deps.clearWorkspaceMessage()
    deps.applySnapshot(snapshot)
  } catch (error) {
    if (id === deps.getWorkspaceId()) deps.setWorkspaceMessage('Could not change sorting.')
    console.error(error)
  }
}

export async function treeRevealFolder(deps: AppTreeOpsDeps, path: string): Promise<boolean> {
  const id = deps.getWorkspaceId()
  const api = window.pywebview?.api
  if (!id || !api) return false
  try {
    const parts = path.split('/').filter(Boolean)
    for (let i = 1; i <= parts.length; i++) {
      const folder = parts.slice(0, i).join('/')
      const expanded = deps.getExpandedFolders()
      if (!expanded.includes(folder)) {
        deps.applySnapshot(await api.set_directory_visible(id, folder, true))
        if (id !== deps.getWorkspaceId()) return false
        deps.setExpandedFolders([...deps.getExpandedFolders(), folder])
      }
    }
    return true
  } catch (error) {
    console.error(error)
    return false
  }
}

export async function treeRefresh(deps: AppTreeOpsDeps, path: string | null): Promise<void> {
  const api = window.pywebview?.api
  const id = deps.getWorkspaceId()
  if (!api || !id) return
  try {
    deps.applySnapshot(await api.refresh_tree(id, path))
  } catch (error) {
    if (id === deps.getWorkspaceId()) {
      deps.setWorkspaceMessage('Could not refresh the file tree.')
      console.error(error)
    }
  }
}
