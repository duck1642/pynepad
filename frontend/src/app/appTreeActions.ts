import { isPathUnderMove, parentDirectories, rebaseMovedPath, type MoveExecutionResult } from './fileOps'
import type { WorkspaceSettingsController, WorkspaceNoticeKind } from './workspaceSettingsController.svelte'

export function normalizeRelativePath(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
}

export function workspaceLabel(path: string): string {
  return path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path
}

export function removeUnavailableHistoryEntry(
  history: string[],
  currentIndex: number,
  removeIndex: number,
): { history: string[]; index: number } {
  const next = history.filter((_, itemIndex) => itemIndex !== removeIndex)
  let nextIndex = removeIndex < currentIndex ? currentIndex - 1 : currentIndex
  // Collapse adjacent duplicates exposed when removing the item between them.
  const collapsed: string[] = []
  for (let i = 0; i < next.length; i += 1) {
    if (collapsed.length > 0 && collapsed[collapsed.length - 1] === next[i]) {
      if (i <= nextIndex) nextIndex -= 1
      continue
    }
    collapsed.push(next[i])
  }
  return {
    history: collapsed,
    index: collapsed.length ? Math.max(0, Math.min(nextIndex, collapsed.length - 1)) : -1,
  }
}

export function resolveRenameDestination(
  source: string,
  rawInput: string,
): { ok: true; normalizedSource: string; destination: string } | { ok: false; error?: string } {
  const normalized = source.replace(/\\/g, '/')
  const slash = normalized.lastIndexOf('/')
  const parent = slash >= 0 ? normalized.slice(0, slash) : ''
  const currentName = slash >= 0 ? normalized.slice(slash + 1) : normalized
  const trimmed = rawInput.trim()
  if (!trimmed) {
    return { ok: false, error: 'Name cannot be empty.' }
  }
  if (trimmed.includes('/') || trimmed.includes('\\')) {
    return { ok: false, error: 'Rename cannot contain path separators. Use Move to change folders.' }
  }
  if (trimmed === currentName) {
    return { ok: false }
  }
  const destination = parent ? `${parent}/${trimmed}` : trimmed
  return { ok: true, normalizedSource: normalized, destination }
}

export function resolveDropDestination(
  source: string,
  targetDir: string,
  isDirectory: boolean,
  normalizePathKey: (path: string) => string,
): { normalizedSource: string; destination: string } | null {
  const normalizedSource = normalizeRelativePath(source)
  const normalizedTarget = normalizeRelativePath(targetDir)
  const baseName = normalizedSource.split('/').pop() ?? ''
  if (!baseName) return null
  const destination = normalizedTarget ? `${normalizedTarget}/${baseName}` : baseName
  if (normalizePathKey(destination) === normalizePathKey(normalizedSource)) return null
  if (isDirectory) {
    const sourceKey = normalizePathKey(normalizedSource)
    const targetKey = normalizePathKey(normalizedTarget)
    if (targetKey === sourceKey || targetKey.startsWith(`${sourceKey}/`)) return null
  }
  return { normalizedSource, destination }
}

export function computeNextExpandedFolders(
  expandedFolders: string[],
  source: string,
  destination: string,
  isDirectory: boolean,
): string[] {
  const prevExpanded = new Set(expandedFolders)
  const nextExpanded: string[] = []
  const addExpanded = (folder: string) => {
    if (folder && !nextExpanded.includes(folder)) nextExpanded.push(folder)
  }
  for (const folder of expandedFolders) {
    if (isPathUnderMove(folder, source)) addExpanded(rebaseMovedPath(folder, source, destination))
    else addExpanded(folder)
  }
  for (const parent of parentDirectories(destination)) addExpanded(parent)
  if (isDirectory && prevExpanded.has(source)) addExpanded(destination)
  return nextExpanded
}

export function formatMoveOutcome(
  moveResult: Pick<MoveExecutionResult, 'destination' | 'updated' | 'failures' | 'historyFailures' | 'skipped'>,
  automaticLinkUpdate: WorkspaceSettingsController['automaticLinkUpdate'],
  syncErrors: string[],
): { text: string; kind: WorkspaceNoticeKind } {
  const skippedItems = moveResult.skipped
  const shownSkipped = skippedItems.slice(0, 5)
  const remainingSkipped = skippedItems.length - shownSkipped.length
  const skippedNote = skippedItems.length
    ? ` Skipped link updates: ${shownSkipped.map((item) => `${item.path}: ${item.reason}`).join('; ')}${remainingSkipped > 0 ? `; and ${remainingSkipped} more` : ''}.`
    : ''
  const syncNote = syncErrors.length ? ` Interface sync issues: ${syncErrors.join(' ')}` : ''
  const historyFailureNote = moveResult.historyFailures.length
    ? ` Local History could not follow the move for ${moveResult.historyFailures.map((item) => `${item.sourcePath} → ${item.destinationPath}: ${item.error}`).join('; ')}. The move completed, and those snapshots remain stored under their old path keys.`
    : ''
  if (moveResult.failures.length || moveResult.historyFailures.length) {
    const linkFailureNote = moveResult.failures.length
      ? ` Moved, but some notes could not be updated: ${moveResult.failures.map((item) => `${item.path}: ${item.error}`).join('; ')}.`
      : ' Moved.'
    return {
      text: `${linkFailureNote}${historyFailureNote}${skippedNote}${syncNote}`,
      kind: 'warning',
    }
  }
  if (skippedItems.length) {
    const updatedNote = moveResult.updated.length > 0 ? ` Updated links in ${moveResult.updated.length} notes.` : ''
    return {
      text: `Moved.${updatedNote}${skippedNote}${syncNote}`,
      kind: 'warning',
    }
  }
  if (syncErrors.length) {
    return {
      text: `Moved to ${moveResult.destination}, but the interface could not finish syncing: ${syncErrors.join(' ')}`,
      kind: 'warning',
    }
  }
  return {
    text: automaticLinkUpdate ? `Moved. Updated links in ${moveResult.updated.length} notes.` : 'Moved.',
    kind: 'info',
  }
}

export function formatDeleteOutcome(
  result: { mode: string; warning?: string | null },
  displayName: string,
  syncErrors: string[],
): { text: string; kind: WorkspaceNoticeKind } {
  const syncNote = syncErrors.length ? ` Interface sync issues: ${syncErrors.join(' ')}` : ''
  if (result.warning) {
    return { text: `${result.warning}${syncNote}`, kind: 'warning' }
  }
  if (syncErrors.length) {
    return {
      text: `Deleted "${displayName}", but the interface could not finish syncing: ${syncErrors.join(' ')}`,
      kind: 'warning',
    }
  }
  return {
    text: result.mode === 'permanent'
      ? `Permanently deleted "${displayName}".`
      : `Moved "${displayName}" to Recycle Bin.`,
    kind: 'info',
  }
}
