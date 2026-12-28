import type { GraphSnapshot } from './types'

interface WorkspaceGraphCacheEntry {
  workspaceId: string
  indexRevision: number
  graphUrl: string
  layoutUrl: string
  snapshot: GraphSnapshot | null
  snapshotPromise: Promise<GraphSnapshot | null> | null
  layoutLoaded: boolean
  layoutPromise: Promise<Map<string, [number, number]>> | null
  layoutCache: Map<string, [number, number]>
}

const entries = new Map<string, WorkspaceGraphCacheEntry>()

export function getOrCreateGraphCacheEntry(workspaceId: string): WorkspaceGraphCacheEntry {
  let entry = entries.get(workspaceId)
  if (!entry) {
    entry = {
      workspaceId,
      indexRevision: -1,
      graphUrl: '',
      layoutUrl: '',
      snapshot: null,
      snapshotPromise: null,
      layoutLoaded: false,
      layoutPromise: null,
      layoutCache: new Map(),
    }
    entries.set(workspaceId, entry)
  }
  return entry
}

export function clearGraphCache(workspaceId?: string) {
  if (workspaceId) {
    entries.delete(workspaceId)
    return
  }
  entries.clear()
}
