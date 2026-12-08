import { isMap, parseDocument } from 'yaml'

export type FrontmatterValue =
  | { kind: 'null' }
  | { kind: 'empty' }
  | { kind: 'text'; text: string }

export type FrontmatterSegment =
  | { kind: 'text'; text: string }
  | { kind: 'link'; label: string; href: string }

export type FrontmatterField =
  | { key: string; kind: 'scalar'; value: FrontmatterValue }
  | { key: string; kind: 'list'; items: FrontmatterValue[] }

export type FrontmatterParseResult =
  | { kind: 'none'; bodyStart: 0 }
  | {
    kind: 'valid'
    blockFrom: number
    blockTo: number
    bodyStart: number
    rawBlock: string
    fields: FrontmatterField[]
  }
  | {
    kind: 'invalid'
    blockFrom: number
    blockTo: number
    bodyStart: number
    rawBlock: string
    error: string
  }

export function parseFrontmatterLink(raw: string): { label: string; href: string } | null {
  const match = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(raw.trim())
  if (!match) return null
  const label = match[1].trim()
  const href = match[2].trim()
  if (!label || !href) return null
  return { label, href }
}

export function parseFrontmatterInlineSegments(raw: string): FrontmatterSegment[] {
  const segments: FrontmatterSegment[] = []
  const pattern = /\[([^\]\n]+)\]\(([^)\n]+)\)/g
  let lastIndex = 0
  for (let match = pattern.exec(raw); match !== null; match = pattern.exec(raw)) {
    const label = match[1].trim()
    const href = match[2].trim()
    if (!label || !href) continue
    if (match.index > lastIndex) {
      segments.push({ kind: 'text', text: raw.slice(lastIndex, match.index) })
    }
    segments.push({ kind: 'link', label, href })
    lastIndex = match.index + match[0].length
  }
  if (lastIndex < raw.length) {
    segments.push({ kind: 'text', text: raw.slice(lastIndex) })
  }
  if (segments.length === 0 && raw.length > 0) {
    segments.push({ kind: 'text', text: raw })
  }
  return segments
}

function formatFrontmatterValue(value: unknown): FrontmatterValue {
  if (value === null || value === undefined) return { kind: 'null' }
  if (typeof value === 'string') {
    if (value === '') return { kind: 'empty' }
    return { kind: 'text', text: value.replace(/\r?\n/g, ' ') }
  }
  if (typeof value === 'number' || typeof value === 'boolean') return { kind: 'text', text: String(value) }
  if (value instanceof Date) return { kind: 'text', text: value.toISOString() }
  try {
    return { kind: 'text', text: JSON.stringify(value) }
  } catch {
    return { kind: 'text', text: String(value) }
  }
}

function nextLineBreak(text: string, from: number): { lineEnd: number; nextStart: number } {
  const lf = text.indexOf('\n', from)
  if (lf === -1) return { lineEnd: text.length, nextStart: text.length }
  const lineEnd = lf > from && text[lf - 1] === '\r' ? lf - 1 : lf
  return { lineEnd, nextStart: lf + 1 }
}

export function parseFrontmatter(text: string): FrontmatterParseResult {
  const blockFrom = text.startsWith('\uFEFF') ? 1 : 0
  const first = nextLineBreak(text, blockFrom)
  if (first.nextStart === first.lineEnd && first.lineEnd === text.length) {
    return { kind: 'none', bodyStart: 0 }
  }
  const openLine = text.slice(blockFrom, first.lineEnd)
  if (!/^---[ \t]*$/.test(openLine)) {
    return { kind: 'none', bodyStart: 0 }
  }

  let cursor = first.nextStart
  let closeFrom = -1
  let blockTo = -1
  let bodyStart = 0

  while (cursor <= text.length) {
    const { lineEnd, nextStart } = nextLineBreak(text, cursor)
    const line = text.slice(cursor, lineEnd)
    if (/^---[ \t]*$/.test(line)) {
      closeFrom = cursor
      blockTo = lineEnd
      bodyStart = nextStart
      break
    }
    if (nextStart === cursor) break
    cursor = nextStart
  }

  if (closeFrom === -1) {
    return { kind: 'none', bodyStart: 0 }
  }

  const innerYaml = text.slice(first.nextStart, closeFrom).replace(/\r?\n$/, '')
  if (!innerYaml.trim()) {
    return { kind: 'none', bodyStart: 0 }
  }

  const rawBlock = text.slice(blockFrom, blockTo)
  const doc = parseDocument(innerYaml, { schema: 'core', uniqueKeys: true })

  if (doc.errors.length === 0 && isMap(doc.contents)) {
    const rawObj = doc.toJS() as Record<string, unknown>
    const fields: FrontmatterField[] = []
    if (rawObj && typeof rawObj === 'object' && !Array.isArray(rawObj)) {
      for (const [key, val] of Object.entries(rawObj)) {
        if (Array.isArray(val)) {
          fields.push({
            key,
            kind: 'list',
            items: val.map((item) => formatFrontmatterValue(item)),
          })
        } else {
          fields.push({
            key,
            kind: 'scalar',
            value: formatFrontmatterValue(val),
          })
        }
      }
    }
    return { kind: 'valid', blockFrom, blockTo, bodyStart, rawBlock, fields }
  }

  return {
    kind: 'invalid',
    blockFrom,
    blockTo,
    bodyStart,
    rawBlock,
    error: doc.errors[0]?.message ?? 'Frontmatter must be a YAML mapping.',
  }
}
