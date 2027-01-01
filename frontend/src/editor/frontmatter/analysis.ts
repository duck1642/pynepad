import { commonmarkLanguage } from '@codemirror/lang-markdown'
import type { Text } from '@codemirror/state'
import { isMap, isPair, isScalar, isSeq, parseDocument } from 'yaml'
import { findFrontmatterBounds } from '../frontmatter.ts'

export type LiveFrontmatterMark = {
  from: number
  to: number
  cls: string
}

export type LiveFrontmatterLink = {
  from: number
  to: number
  labelFrom: number
  labelTo: number
  urlFrom: number
  urlTo: number
  href: string
}

export type LiveFrontmatterScalar = {
  from: number
  to: number
  innerFrom: number
  innerTo: number
  quoted: boolean
  canHideQuotes: boolean
  links: LiveFrontmatterLink[]
}

export type LiveFrontmatterInfo = {
  kind: 'none' | 'valid' | 'invalid'
  blockFrom: number
  blockTo: number
  startLine: number
  endLine: number
  marks: LiveFrontmatterMark[]
  scalars: LiveFrontmatterScalar[]
  multilineScalarLines: Set<number>
  error: string
}

export interface FrameLineSegment {
  from: number
  to: number
  text: string
  cls?: string
  href?: string
  title?: string
}

export interface FrameLineData {
  lineFrom: number
  lineTo: number
  segments: FrameLineSegment[]
}

const EMPTY_INFO: LiveFrontmatterInfo = {
  kind: 'none',
  blockFrom: 0,
  blockTo: 0,
  startLine: 0,
  endLine: 0,
  marks: [],
  scalars: [],
  multilineScalarLines: new Set(),
  error: '',
}

export function extractFrontmatterPrefix(doc: Text): string | null {
  if (doc.lines < 2) return null
  const firstLine = doc.line(1)
  const openText = firstLine.text.startsWith('\uFEFF') ? firstLine.text.slice(1) : firstLine.text
  if (!/^---[ \t]*$/.test(openText)) return null
  for (let n = 2; n <= doc.lines; n++) {
    const line = doc.line(n)
    if (/^---[ \t]*$/.test(line.text)) {
      const end = n < doc.lines ? doc.line(n + 1).from : line.to
      return doc.sliceString(0, end)
    }
  }
  return null
}

function findColonOnSameLine(src: string, from: number): number {
  for (let i = from; i < src.length; i++) {
    const ch = src[i]
    if (ch === '\n' || ch === '\r' || ch === '#') return -1
    if (ch === ':') return i
  }
  return -1
}

function extractRawLinks(rawInner: string, innerFrom: number): LiveFrontmatterLink[] {
  if (!rawInner.includes('](')) return []
  const leadingWs = rawInner.match(/^[ \t]+/)?.[0].length ?? 0
  const stripLeading = leadingWs >= 4 || rawInner.slice(0, leadingWs).includes('\t')
  const offset = stripLeading ? leadingWs : 0
  const source = stripLeading ? rawInner.slice(offset) : rawInner
  const baseFrom = innerFrom + offset
  const links: LiveFrontmatterLink[] = []
  commonmarkLanguage.parser.parse(source).iterate({
    enter(nodeRef) {
      if (nodeRef.name !== 'Link') return
      const marks = nodeRef.node.getChildren('LinkMark')
      const urlNode = nodeRef.node.getChild('URL')
      if (!urlNode || marks.length < 3) return
      const labelFrom = baseFrom + marks[0].to
      const labelTo = baseFrom + marks[1].from
      if (labelFrom >= labelTo) return
      if (!source.slice(marks[0].to, marks[1].from).trim()) return
      const urlFrom = baseFrom + urlNode.from
      const urlTo = baseFrom + urlNode.to
      let href = source.slice(urlNode.from, urlNode.to).trim()
      if (href.startsWith('<') && href.endsWith('>')) {
        href = href.slice(1, -1).trim()
      }
      if (!href) return
      links.push({
        from: baseFrom + nodeRef.from,
        to: baseFrom + nodeRef.to,
        labelFrom,
        labelTo,
        urlFrom,
        urlTo,
        href,
      })
      return false
    },
  })
  return links
}

export function inspectLiveFrontmatter(doc: Text): LiveFrontmatterInfo {
  const prefix = extractFrontmatterPrefix(doc)
  if (!prefix) return EMPTY_INFO
  const bounds = findFrontmatterBounds(prefix)
  if (!bounds) return EMPTY_INFO

  const startLine = doc.lineAt(bounds.blockFrom).number
  const endLine = doc.lineAt(bounds.closeFrom).number
  const src = doc.sliceString(bounds.openEnd, bounds.closeFrom)
  const yamlDoc = parseDocument(src, { schema: 'core', uniqueKeys: true })

  if (yamlDoc.errors.length === 0 && isMap(yamlDoc.contents)) {
    try {
      yamlDoc.toJS()
    } catch (err) {
      const error = err instanceof Error ? err.message.split('\n')[0] : 'Invalid YAML frontmatter.'
      return {
        kind: 'invalid',
        blockFrom: bounds.blockFrom,
        blockTo: bounds.blockTo,
        startLine,
        endLine,
        marks: [],
        scalars: [],
        multilineScalarLines: new Set(),
        error,
      }
    }
  } else {
    const error = yamlDoc.errors[0]?.message.split('\n')[0] || 'Frontmatter must be a YAML mapping.'
    return {
      kind: 'invalid',
      blockFrom: bounds.blockFrom,
      blockTo: bounds.blockTo,
      startLine,
      endLine,
      marks: [],
      scalars: [],
      multilineScalarLines: new Set(),
      error,
    }
  }

  const marks: LiveFrontmatterMark[] = []
  const scalars: LiveFrontmatterScalar[] = []
  const multilineScalarLines = new Set<number>()

  const visitNode = (node: unknown, parentKey = '') => {
    if (isMap(node)) {
      for (const pair of node.items) {
        if (!isPair(pair)) continue
        const keyNode = pair.key as { range?: [number, number, number] | null; value?: unknown } | null
        let keyName = ''
        if (keyNode?.range) {
          const [ka, kb] = keyNode.range
          if (kb > ka) {
            marks.push({ from: bounds.openEnd + ka, to: bounds.openEnd + kb, cls: 'cm-lp-fm-key' })
          }
          keyName = typeof keyNode.value === 'string' ? keyNode.value.trim().toLowerCase() : ''
          const colon = findColonOnSameLine(src, kb)
          if (colon >= 0) {
            marks.push({ from: bounds.openEnd + colon, to: bounds.openEnd + colon + 1, cls: 'cm-lp-fm-punct' })
          }
        }
        visitNode(pair.value, keyName)
      }
      return
    }
    if (isSeq(node)) {
      for (const item of node.items) {
        visitNode(item, parentKey)
      }
      return
    }
    if (isScalar(node) && node.range) {
      const from = bounds.openEnd + node.range[0]
      const to = bounds.openEnd + node.range[1]
      if (to <= from) return
      const raw = doc.sliceString(from, to)
      if (node.type === 'BLOCK_LITERAL' || node.type === 'BLOCK_FOLDED' || raw.includes('\n')) {
        const sLine = doc.lineAt(from).number
        const eLine = doc.lineAt(Math.max(from, to - 1)).number
        for (let ln = sLine; ln <= eLine; ln++) multilineScalarLines.add(ln)
        return
      }
      if (!raw) return

      if (typeof node.value === 'boolean') {
        marks.push({ from, to, cls: 'cm-lp-fm-bool' })
      } else if (typeof node.value === 'number') {
        marks.push({ from, to, cls: 'cm-lp-fm-number' })
      } else if (node.value === null) {
        marks.push({ from, to, cls: 'cm-lp-fm-punct' })
      } else if ((parentKey === 'tags' || parentKey === 'tag') && typeof node.value === 'string') {
        marks.push({ from, to, cls: 'cm-lp-fm-tag' })
      }

      const quoted = (
        (node.type === 'QUOTE_DOUBLE' && raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2)
        || (node.type === 'QUOTE_SINGLE' && raw.startsWith("'") && raw.endsWith("'") && raw.length >= 2)
      )
      const innerFrom = quoted ? from + 1 : from
      const innerTo = quoted ? to - 1 : to
      const rawInner = doc.sliceString(innerFrom, innerTo)

      // Never apply decoded string offsets directly to raw YAML; only decorate/hide when raw matches decoded value.
      const safeToDecorate = typeof node.value === 'string' && (!quoted || rawInner === node.value)
      const canHideQuotes = quoted && safeToDecorate && innerTo > innerFrom
      const links = safeToDecorate ? extractRawLinks(rawInner, innerFrom) : []

      scalars.push({
        from,
        to,
        innerFrom,
        innerTo,
        quoted,
        canHideQuotes,
        links,
      })
    }
  }

  visitNode(yamlDoc.contents)

  for (let n = startLine + 1; n < endLine; n++) {
    if (multilineScalarLines.has(n)) continue
    const line = doc.line(n)
    if (/^[ \t]*#/.test(line.text)) {
      marks.push({ from: line.from, to: line.to, cls: 'cm-lp-fm-comment' })
    }
  }

  return {
    kind: 'valid',
    blockFrom: bounds.blockFrom,
    blockTo: bounds.blockTo,
    startLine,
    endLine,
    marks,
    scalars,
    multilineScalarLines,
    error: '',
  }
}

export function buildPassiveFrameLine(
  lineFrom: number,
  lineTo: number,
  text: string,
  info: LiveFrontmatterInfo,
  lineNumber: number,
): FrameLineData {
  const hidden: Array<{ from: number; to: number }> = []
  const marks: Array<{ from: number; to: number; cls: string; href?: string; title?: string }> = []

  if (!info.multilineScalarLines.has(lineNumber)) {
    const dash = /^(\s*)-(?:\s|$)/.exec(text)
    if (dash) {
      const dashFrom = lineFrom + dash[1].length
      marks.push({ from: dashFrom, to: dashFrom + 1, cls: 'cm-lp-fm-punct' })
    }
  }

  for (const m of info.marks) {
    if (m.to <= lineFrom || m.from >= lineTo) continue
    marks.push({
      from: Math.max(lineFrom, m.from),
      to: Math.min(lineTo, m.to),
      cls: m.cls,
    })
  }

  for (const scalar of info.scalars) {
    if (scalar.to <= lineFrom || scalar.from >= lineTo) continue
    if (scalar.canHideQuotes) {
      if (scalar.innerFrom > scalar.from && scalar.innerFrom <= lineTo && scalar.from >= lineFrom) {
        hidden.push({ from: scalar.from, to: scalar.innerFrom })
      }
      if (scalar.to > scalar.innerTo && scalar.to <= lineTo && scalar.innerTo >= lineFrom) {
        hidden.push({ from: scalar.innerTo, to: scalar.to })
      }
    }
    for (const link of scalar.links) {
      if (link.to <= lineFrom || link.from >= lineTo) continue
      if (link.labelTo > link.labelFrom) {
        marks.push({
          from: Math.max(lineFrom, link.labelFrom),
          to: Math.min(lineTo, link.labelTo),
          cls: 'cm-lp-fm-link',
          href: link.href,
          title: `${link.href} (Ctrl+Click to open)`,
        })
      }
      if (link.labelFrom > link.from) {
        hidden.push({ from: Math.max(lineFrom, link.from), to: Math.min(lineTo, link.labelFrom) })
      }
      if (link.to > link.labelTo) {
        hidden.push({ from: Math.max(lineFrom, link.labelTo), to: Math.min(lineTo, link.to) })
      }
    }
  }

  // Collect boundary points inside [lineFrom, lineTo]
  const pts = new Set<number>([lineFrom, lineTo])
  for (const h of hidden) {
    pts.add(Math.max(lineFrom, Math.min(lineTo, h.from)))
    pts.add(Math.max(lineFrom, Math.min(lineTo, h.to)))
  }
  for (const m of marks) {
    pts.add(Math.max(lineFrom, Math.min(lineTo, m.from)))
    pts.add(Math.max(lineFrom, Math.min(lineTo, m.to)))
  }
  const sorted = Array.from(pts).sort((a, b) => a - b)

  const segments: FrameLineSegment[] = []
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i]
    const b = sorted[i + 1]
    if (b <= a) continue
    if (hidden.some((h) => a >= h.from && b <= h.to)) continue
    const activeMarks = marks.filter((m) => a >= m.from && b <= m.to)
    let cls: string | undefined
    let href: string | undefined
    let title: string | undefined
    if (activeMarks.length > 0) {
      const classes = new Set<string>()
      for (const m of activeMarks) {
        classes.add(m.cls)
        if (m.href) href = m.href
        if (m.title) title = m.title
      }
      cls = Array.from(classes).join(' ')
    }
    const segText = text.slice(a - lineFrom, b - lineFrom)
    const prev = segments[segments.length - 1]
    if (prev && prev.to === a && prev.cls === cls && prev.href === href && prev.title === title) {
      prev.to = b
      prev.text += segText
    } else {
      segments.push({ from: a, to: b, text: segText, cls, href, title })
    }
  }

  return { lineFrom, lineTo, segments }
}
