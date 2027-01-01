export type MissingLinkTarget = {
  path: string
  fragment: string
  canCreate: boolean
  parentExists: boolean
}

export function normalizeLinkKey(raw: string): string {
  const base = raw.split('#', 1)[0].trim().replace(/\\/g, '/')
  try {
    return decodeURIComponent(base).replace(/^\.\//, '').toLowerCase()
  } catch {
    return base.replace(/^\.\//, '').toLowerCase()
  }
}

export function isHrefUnresolved(href: string, unresolvedDestinations: Set<string>): boolean {
  if (!href || /^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(href)) return false
  return unresolvedDestinations.has(normalizeLinkKey(href))
}

export function buildUnresolvedDestinationSet(
  items: ReadonlyArray<{ destination?: string; target?: string }>,
): Set<string> {
  const next = new Set<string>()
  for (const item of items) {
    if (item.destination) next.add(normalizeLinkKey(item.destination))
    if (item.target) next.add(normalizeLinkKey(item.target))
  }
  return next
}

export function missingLinkQuery(path: string): string {
  const leaf = path.split('/').pop() ?? path
  const dot = leaf.lastIndexOf('.')
  return dot > 0 ? leaf.slice(0, dot) : leaf
}

export function resolveNoteMediaSrc(
  src: string,
  workspaceId: string,
  note: string | null,
  endpoint: string,
): string | null {
  if (!src) return null
  if (/^https?:\/\//i.test(src)) return src
  if (!note || !endpoint || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(src)) return null
  const params = new URLSearchParams({ workspace: workspaceId, note, src })
  return `${endpoint}?${params}`
}
