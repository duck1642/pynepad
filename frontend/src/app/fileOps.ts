import { planMoveLinks } from '../editor/markdownLinkPlan'
import type { TreeApi } from './bridgeTypes'

export function normalizeNotePathKey(path: string): string {
  return path.replace(/\\/g, '/').toLowerCase()
}

export function isPathUnderMove(path: string, source: string): boolean {
  const key = normalizeNotePathKey(path)
  const sourceKey = normalizeNotePathKey(source)
  return key === sourceKey || key.startsWith(`${sourceKey}/`)
}

export function rebaseMovedPath(path: string, source: string, destination: string): string {
  if (!isPathUnderMove(path, source)) return path
  const normalizedPath = path.replace(/\\/g, '/')
  const normalizedSource = source.replace(/\\/g, '/')
  const suffix = normalizedPath.slice(normalizedSource.length)
  return `${destination}${suffix}`
}

export function parentDirectories(path: string): string[] {
  const parts = path.replace(/\\/g, '/').split('/').filter(Boolean)
  parts.pop()
  const parents: string[] = []
  let current = ''
  for (const part of parts) {
    current = current ? `${current}/${part}` : part
    parents.push(current)
  }
  return parents
}

export type MoveExecutionResult = {
  destination: string
  updated: string[]
  updatedKeys: Set<string>
  rewrittenByKey: Map<string, string>
  failures: { path: string; error: string }[]
  historyFailures: { sourcePath: string; destinationPath: string; error: string }[]
  skipped: { path: string; reason: string }[]
}

export async function executeWorkspaceMove(
  api: TreeApi,
  workspaceId: string,
  source: string,
  destination: string,
  automaticLinkUpdate: boolean,
  onProgress: (message: string) => void,
): Promise<MoveExecutionResult> {
  onProgress(automaticLinkUpdate ? 'Preparing link updates...' : 'Moving...')
  const plan = automaticLinkUpdate ? await planMoveLinks(api, workspaceId, source, destination) : null
  onProgress(automaticLinkUpdate ? 'Moving and updating links...' : 'Moving...')
  const result = await api.commit_move(
    workspaceId,
    source,
    destination,
    plan?.snapshots ?? null,
    plan?.rewrites ?? [],
  )
  const rewrittenByKey = new Map<string, string>()
  for (const note of plan?.rewrites ?? []) {
    const nextNotePath = rebaseMovedPath(note.path, source, result.destination)
    rewrittenByKey.set(normalizeNotePathKey(nextNotePath), note.content)
  }
  const updatedKeys = new Set(result.updated.map((path) => normalizeNotePathKey(path)))
  return {
    destination: result.destination,
    updated: result.updated,
    updatedKeys,
    rewrittenByKey,
    failures: result.failures,
    historyFailures: result.history_failures.map((failure) => ({
      sourcePath: failure.source_path,
      destinationPath: failure.destination_path,
      error: failure.error,
    })),
    skipped: plan?.skipped ?? [],
  }
}
