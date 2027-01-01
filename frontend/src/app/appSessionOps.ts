import type { DocumentTab, TreeSnapshot, WorkspaceAppearance } from './bridgeTypes'
import type { DocumentKind, LoadedFileSnapshot } from '../sharedTypes'
import { fileOpenKind } from './fileActions'
import { clampSplitRatio } from './paneResize'
import {
  layoutFromSession,
  sessionLayoutFromTabs,
  type WorkspaceSession,
} from './sessionLayout'
import type { SplitLayoutState } from './splitLayout'
import type { PreloadedSessionTab } from './appTabOps'
import type { WorkspaceNoticeKind } from './workspaceSettingsController.svelte'

export interface AppSessionOpsDeps {
  getWorkspaceId: () => string | null
  setWorkspaceId: (v: string | null) => void
  setSelectedWorkspace: (v: string | null) => void
  setWorkspaceMediaUrl: (v: string) => void
  setWorkspaceFileReadUrl: (v: string) => void
  setLoadingWorkspace: (v: boolean) => void
  setSessionReadyWorkspaceId: (v: string | null) => void
  setSessionPersistencePaused: (v: boolean) => void
  getNoteTabs: () => DocumentTab[]
  setNoteTabs: (v: DocumentTab[]) => void
  getSplitLayout: () => SplitLayoutState
  setSplitLayout: (v: SplitLayoutState) => void
  getSplitRatio: () => number
  setSplitRatio: (v: number) => void
  setMountedTabKeys: (v: Set<string>) => void
  pendingInitialSnapshots: Map<string, LoadedFileSnapshot>
  allocateTabKey: () => string
  preloadSessionTab: (id: string, path: string) => Promise<PreloadedSessionTab | null>
  updateOpenNotes: (tabs: DocumentTab[], id?: string | null) => Promise<boolean>
  closeAllTabsInMutation: () => Promise<boolean>
  writeSessionSnapshot: (id: string, session: WorkspaceSession) => Promise<void>
  closeWorkspacePicker: () => void
  clearWorkspaceMessage: () => void
  setWorkspaceMessage: (text: string, kind?: WorkspaceNoticeKind) => void
  resetTransientWorkspaceState: () => void
  isBlockedForWorkspaceSwitch: () => boolean
  applyLoadedPreferences: (prefs: { appearance?: Partial<WorkspaceAppearance>; [key: string]: unknown }) => void
  applySnapshot: (snapshot: TreeSnapshot) => void
  syncTree: () => Promise<boolean>
  openFileInMutation: (path: string) => Promise<void>
  notePathKey: (path: string) => string
  serializeTabAction: <T>(action: () => Promise<T>) => Promise<T>
}

export async function appRestoreWorkspaceSession(deps: AppSessionOpsDeps, id: string): Promise<void> {
  const api = window.pywebview?.api
  if (!api?.get_session) return
  try {
    const session = await api.get_session(id)
    deps.setSessionReadyWorkspaceId(id)
    if (!session) return

    const paths = [...session.panes.left.paths, ...session.panes.right.paths]
    const requested = [...new Map(paths.map((path) => [deps.notePathKey(path), path])).values()]
    const tabs: DocumentTab[] = []
    const snapshots: { key: string; snapshot: LoadedFileSnapshot }[] = []
    const initialMountedKeys = new Set<string>()

    if (api.check_session_paths) {
      const [existingList, draftList] = await Promise.all([
        api.check_session_paths(id, requested),
        api.list_draft_paths?.(id).catch(() => [] as string[]) ?? Promise.resolve([] as string[]),
      ])
      const existingSet = new Set(existingList.map((p) => deps.notePathKey(p)))
      const draftSet = new Set(draftList.map((p) => deps.notePathKey(p)))
      const validPaths = requested.filter(
        (path) => existingSet.has(deps.notePathKey(path)) && fileOpenKind(path) !== 'external',
      )
      const visibleKeys = new Set<string>()
      const leftValid = session.panes.left.paths.filter(
        (p) => existingSet.has(deps.notePathKey(p)) && fileOpenKind(p) !== 'external',
      )
      const leftClaimed = new Set(leftValid.map((p) => deps.notePathKey(p)))
      const leftActive = session.panes.left.activePath && leftClaimed.has(deps.notePathKey(session.panes.left.activePath))
        ? session.panes.left.activePath
        : leftValid[leftValid.length - 1]
      if (leftActive) visibleKeys.add(deps.notePathKey(leftActive))
      if (session.splitOpen) {
        const rightValid = session.panes.right.paths.filter(
          (p) => existingSet.has(deps.notePathKey(p)) && fileOpenKind(p) !== 'external' && !leftClaimed.has(deps.notePathKey(p)),
        )
        const rightClaimed = new Set(rightValid.map((p) => deps.notePathKey(p)))
        const rightActive = session.panes.right.activePath && rightClaimed.has(deps.notePathKey(session.panes.right.activePath))
          ? session.panes.right.activePath
          : rightValid[rightValid.length - 1]
        if (rightActive) visibleKeys.add(deps.notePathKey(rightActive))
      }
      const eagerSet = new Set<string>()
      const eagerPaths = validPaths.filter((path) => {
        const key = deps.notePathKey(path)
        const eager = visibleKeys.has(key) || draftSet.has(key)
        if (eager) eagerSet.add(key)
        return eager
      })
      const preloadedMap = new Map<string, PreloadedSessionTab>()
      for (let start = 0; start < eagerPaths.length; start += 4) {
        const batch = eagerPaths.slice(start, start + 4)
        const results = await Promise.all(batch.map((path) => deps.preloadSessionTab(id, path)))
        for (const item of results) {
          if (item) preloadedMap.set(deps.notePathKey(item.path), item)
        }
      }
      for (const path of validPaths) {
        const kind = fileOpenKind(path) as DocumentKind
        const normKey = deps.notePathKey(path)
        const preloaded = preloadedMap.get(normKey)
        if (eagerSet.has(normKey) && !preloaded) continue
        const key = deps.allocateTabKey()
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
        loaded.push(...await Promise.all(batch.map((path) => deps.preloadSessionTab(id, path))))
      }
      for (const item of loaded) {
        if (!item) continue
        const key = deps.allocateTabKey()
        tabs.push({ key, path: item.path, kind: item.kind })
        snapshots.push({ key, snapshot: item.initialSnapshot })
      }
    }

    if (tabs.length > 0 && !(await deps.updateOpenNotes(tabs, id))) {
      deps.setSessionReadyWorkspaceId(null)
      return
    }
    for (const { key, snapshot } of snapshots) deps.pendingInitialSnapshots.set(key, snapshot)
    deps.setMountedTabKeys(initialMountedKeys)
    deps.setNoteTabs(tabs)
    deps.setSplitLayout(layoutFromSession(session, tabs, deps.notePathKey))
    if (typeof session.splitRatio === 'number' && Number.isFinite(session.splitRatio)) {
      deps.setSplitRatio(clampSplitRatio(session.splitRatio))
    }
  } catch (error) {
    deps.setSessionReadyWorkspaceId(null)
    deps.setWorkspaceMessage('Could not restore the workspace session layout.', 'warning')
    console.error(error)
  }
}

export async function appSelectWorkspace(deps: AppSessionOpsDeps, path: string): Promise<void> {
  return deps.serializeTabAction(async () => {
    const api = window.pywebview?.api
    if (!api || deps.isBlockedForWorkspaceSwitch()) return
    const previousId = deps.getWorkspaceId()
    const previousSession = previousId
      ? sessionLayoutFromTabs(deps.getNoteTabs(), deps.getSplitLayout(), deps.getSplitRatio())
      : null
    deps.setSessionPersistencePaused(true)
    const closed = await deps.closeAllTabsInMutation()
    if (!closed) {
      deps.setSessionPersistencePaused(false)
      return
    }
    if (previousId && previousSession) await deps.writeSessionSnapshot(previousId, previousSession)
    deps.closeWorkspacePicker()
    deps.setLoadingWorkspace(true)
    deps.setSessionReadyWorkspaceId(null)
    deps.clearWorkspaceMessage()
    deps.resetTransientWorkspaceState()
    try {
      const preferences = await api.get_workspace_settings(path)
      const snapshot = await api.open_workspace(path)
      deps.setWorkspaceId(snapshot.workspace_id)
      deps.setWorkspaceMediaUrl('')
      deps.setWorkspaceFileReadUrl('')
      void Promise.all([
        api.media_url?.(snapshot.workspace_id).catch(() => '') ?? Promise.resolve(''),
        api.file_read_url?.(snapshot.workspace_id).catch(() => '') ?? Promise.resolve(''),
      ]).then(([mUrl, fUrl]) => {
        if (deps.getWorkspaceId() !== snapshot.workspace_id) return
        deps.setWorkspaceMediaUrl(mUrl)
        deps.setWorkspaceFileReadUrl(fUrl)
      })
      deps.setSelectedWorkspace(path)
      deps.applyLoadedPreferences(preferences)
      deps.applySnapshot(snapshot)
      await deps.syncTree()
      await appRestoreWorkspaceSession(deps, snapshot.workspace_id)
      const homepage = typeof preferences.homepage === 'string' ? preferences.homepage.trim() : ''
      if (homepage && deps.getNoteTabs().length === 0 && deps.getWorkspaceId() === snapshot.workspace_id) {
        await deps.openFileInMutation(homepage)
      }
      if (snapshot.warnings?.length) {
        deps.setWorkspaceMessage(snapshot.warnings.join(' '), 'warning')
      }
    } catch (error) {
      deps.setSessionReadyWorkspaceId(null)
      deps.setWorkspaceMessage(`Could not open workspace: ${path}. Check .pynepad/settings.json and the folder. Restore a settings backup if needed, then try again. ${String(error)}`)
      console.error(error)
    } finally {
      deps.setLoadingWorkspace(false)
      deps.setSessionPersistencePaused(false)
    }
  })
}
