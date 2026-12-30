export type HistoryErrorCategory =
  | 'path_too_long'
  | 'disk_full'
  | 'permission_denied'
  | 'file_locked'
  | 'collision_exhausted'
  | 'outside_workspace'
  | 'symlink_rejected'
  | 'damaged_snapshot'
  | 'unknown'

export type ParsedHistoryError = {
  category: HistoryErrorCategory
  operation: string
  errorCode: string
  path: string
  detail: string
  message: string
}

const MARKER_PREFIX = '[pynepad-history-error:'

const SUMMARY_BY_CATEGORY: Record<HistoryErrorCategory, string> = {
  path_too_long: 'Could not save Local History: the history path is too long.',
  disk_full: 'Could not save Local History: the disk is full.',
  permission_denied: 'Could not save Local History: access was denied.',
  file_locked: 'Could not save Local History: a history file is locked.',
  collision_exhausted: 'Could not save Local History: could not create a unique snapshot name.',
  outside_workspace: 'Could not save Local History: storage must stay outside the workspace.',
  symlink_rejected: 'Could not save Local History: storage cannot follow a link or junction.',
  damaged_snapshot: 'Could not save Local History: a snapshot file is damaged.',
  unknown: 'Could not save Local History.',
}

const VALID_CATEGORIES = new Set<string>(Object.keys(SUMMARY_BY_CATEGORY))

export function parseHistoryError(reason: unknown): ParsedHistoryError | null {
  const raw = reason instanceof Error ? reason.message : String(reason ?? '')
  const start = raw.indexOf(MARKER_PREFIX)
  if (start === -1) return null
  const jsonStart = start + MARKER_PREFIX.length
  const end = raw.lastIndexOf(']')
  if (end <= jsonStart) return null
  const jsonText = raw.slice(jsonStart, end)
  let parsed: unknown
  try {
    parsed = JSON.parse(jsonText)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') return null
  const record = parsed as Record<string, unknown>
  const categoryRaw = typeof record.category === 'string' ? record.category : 'unknown'
  const category: HistoryErrorCategory = VALID_CATEGORIES.has(categoryRaw)
    ? (categoryRaw as HistoryErrorCategory)
    : 'unknown'
  const operation = typeof record.operation === 'string' && record.operation.trim()
    ? record.operation.trim()
    : 'unknown'
  const errorCode = typeof record.error_code === 'string' && record.error_code.trim()
    ? record.error_code.trim()
    : 'unknown'
  const path = typeof record.path === 'string' && record.path.trim()
    ? record.path.trim()
    : '(unknown path)'
  const detail = typeof record.message === 'string' && record.message.trim()
    ? record.message.trim()
    : raw.slice(0, start).trim()
  return {
    category,
    operation,
    errorCode,
    path,
    detail,
    message: SUMMARY_BY_CATEGORY[category],
  }
}
