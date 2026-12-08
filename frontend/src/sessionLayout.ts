import type { PaneId, SplitLayoutState } from './splitLayout'

export type SessionPane = {
  paths: string[]
  activePath: string | null
}

export type WorkspaceSession = {
  panes: Record<PaneId, SessionPane>
  splitOpen: boolean
  focusedPane: PaneId
  splitRatio?: number
}

export type SessionTab = {
  key: string
  path: string
}

export function sessionLayoutFromTabs(
  tabs: readonly SessionTab[],
  layout: SplitLayoutState,
  splitRatio?: number,
): WorkspaceSession {
  const tabsByKey = new Map(tabs.map((tab) => [tab.key, tab]))
  const pane = (paneId: PaneId): SessionPane => {
    const paths = layout.panes[paneId].tabKeys.flatMap((key) => {
      const tab = tabsByKey.get(key)
      return tab ? [tab.path] : []
    })
    const activeKey = layout.panes[paneId].activeKey
    const activeTab = activeKey ? tabsByKey.get(activeKey) : undefined
    return { paths, activePath: activeTab?.path ?? null }
  }
  return {
    panes: { left: pane('left'), right: pane('right') },
    splitOpen: layout.splitOpen,
    focusedPane: layout.splitOpen ? layout.focusedPane : 'left',
    ...(splitRatio !== undefined ? { splitRatio } : {}),
  }
}

export function layoutFromSession(
  session: WorkspaceSession,
  tabs: readonly SessionTab[],
  pathKey: (path: string) => string,
): SplitLayoutState {
  const tabsByPath = new Map(tabs.map((tab) => [pathKey(tab.path), tab]))
  const assignedKeys = new Set<string>()
  const restoredPane = (paneId: PaneId) => {
    const paneSession = session.panes[paneId]
    const paneTabs = paneSession.paths.flatMap((path) => {
      const tab = tabsByPath.get(pathKey(path))
      if (!tab || assignedKeys.has(tab.key)) return []
      assignedKeys.add(tab.key)
      return [tab]
    })
    const activeTab = paneSession.activePath
      ? tabsByPath.get(pathKey(paneSession.activePath))
      : undefined
    return {
      tabKeys: paneTabs.map((tab) => tab.key),
      activeKey: activeTab && paneTabs.some((tab) => tab.key === activeTab.key)
        ? activeTab.key
        : paneTabs[paneTabs.length - 1]?.key ?? null,
    }
  }
  const panes = { left: restoredPane('left'), right: restoredPane('right') }
  const splitOpen = session.splitOpen && (panes.left.tabKeys.length > 0 || panes.right.tabKeys.length > 0)
  const focusedPane = splitOpen
    ? session.focusedPane === 'right' && panes.right.tabKeys.length === 0 && panes.left.tabKeys.length > 0
      ? 'left'
      : session.focusedPane === 'left' && panes.left.tabKeys.length === 0 && panes.right.tabKeys.length > 0
        ? 'right'
        : session.focusedPane
    : 'left'
  return {
    splitOpen,
    focusedPane,
    panes,
  }
}
