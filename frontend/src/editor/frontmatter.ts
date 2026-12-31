import { commonmarkLanguage } from '@codemirror/lang-markdown'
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
  const segments = parseFrontmatterInlineSegments(raw.trim())
  if (segments.length !== 1 || segments[0].kind !== 'link') return null
  return { label: segments[0].label, href: segments[0].href }
}

export function parseFrontmatterInlineSegments(raw: string): FrontmatterSegment[] {
  if (!raw) return []
  const leadingWs = raw.match(/^[ \t]+/)?.[0].length ?? 0
  const stripLeading = leadingWs >= 4 || raw.slice(0, leadingWs).includes('\t')
  const offset = stripLeading ? leadingWs : 0
  const source = stripLeading ? raw.slice(offset) : raw

  const links: { from: number; to: number; label: string; href: string }[] = []
  const tree = commonmarkLanguage.parser.parse(source)
  tree.iterate({
    enter(nodeRef) {
      if (nodeRef.name !== 'Link') return
      const marks = nodeRef.node.getChildren('LinkMark')
      const urlNode = nodeRef.node.getChild('URL')
      if (marks.length < 3 || !urlNode) return
      const label = source.slice(marks[0].to, marks[1].from).trim()
      let href = source.slice(urlNode.from, urlNode.to).trim()
      if (href.startsWith('<') && href.endsWith('>')) {
        href = href.slice(1, -1).trim()
      }
      if (!label || !href) return
      links.push({
        from: nodeRef.from + offset,
        to: nodeRef.to + offset,
        label,
        href,
      })
      return false
    },
  })

  const segments: FrontmatterSegment[] = []
  let lastIndex = 0
  for (const link of links) {
    if (link.from > lastIndex) {
      segments.push({ kind: 'text', text: raw.slice(lastIndex, link.from) })
    }
    segments.push({ kind: 'link', label: link.label, href: link.href })
    lastIndex = link.to
  }
  if (lastIndex < raw.length) {
    segments.push({ kind: 'text', text: raw.slice(lastIndex) })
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

export interface FrontmatterBounds {
  blockFrom: number
  openEnd: number
  closeFrom: number
  blockTo: number
  bodyStart: number
  innerYaml: string
}

export function findFrontmatterBounds(text: string): FrontmatterBounds | null {
  const blockFrom = text.startsWith('\uFEFF') ? 1 : 0
  const first = nextLineBreak(text, blockFrom)
  if (first.nextStart === first.lineEnd && first.lineEnd === text.length) {
    return null
  }
  const openLine = text.slice(blockFrom, first.lineEnd)
  if (!/^---[ \t]*$/.test(openLine)) {
    return null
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
    return null
  }

  const innerYaml = text.slice(first.nextStart, closeFrom).replace(/\r?\n$/, '')
  return {
    blockFrom,
    openEnd: first.nextStart,
    closeFrom,
    blockTo,
    bodyStart,
    innerYaml,
  }
}

export function extractRawFrontmatterBlock(text: string): string | null {
  const bounds = findFrontmatterBounds(text)
  return bounds ? text.slice(bounds.blockFrom, bounds.blockTo) : null
}

export function parseFrontmatter(text: string): FrontmatterParseResult {
  const bounds = findFrontmatterBounds(text)
  if (!bounds) {
    return { kind: 'none', bodyStart: 0 }
  }
  const { blockFrom, blockTo, bodyStart, innerYaml } = bounds
  const rawBlock = text.slice(blockFrom, blockTo)
  const doc = parseDocument(innerYaml, { schema: 'core', uniqueKeys: true })

  let invalidError = doc.errors[0]?.message ?? 'Frontmatter must be a YAML mapping.'
  if (doc.errors.length === 0 && isMap(doc.contents)) {
    try {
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
    } catch (err) {
      invalidError = err instanceof Error ? err.message : 'Invalid YAML frontmatter.'
    }
  }

  return {
    kind: 'invalid',
    blockFrom,
    blockTo,
    bodyStart,
    rawBlock,
    error: invalidError,
  }
}
