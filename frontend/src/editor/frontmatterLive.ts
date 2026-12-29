import { commonmarkLanguage } from '@codemirror/lang-markdown'
import {
  EditorSelection,
  StateField,
  type Range,
  type Text,
  type Transaction,
} from '@codemirror/state'
import {
  Decoration,
  EditorView,
  WidgetType,
  type DecorationSet,
} from '@codemirror/view'
import { isMap, isPair, isScalar, isSeq, parseDocument } from 'yaml'
import { findFrontmatterBounds } from './frontmatter.ts'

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

const HIDE_DECO = Decoration.replace({})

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

export class FrontmatterInvalidWidget extends WidgetType {
  readonly error: string

  constructor(error: string) {
    super()
    this.error = error
  }

  eq(other: FrontmatterInvalidWidget): boolean {
    return other.error === this.error
  }

  toDOM(): HTMLElement {
    const banner = document.createElement('div')
    banner.className = 'cm-lp-fm-invalid-banner'
    banner.title = this.error
    banner.textContent = 'Invalid YAML'
    return banner
  }

  ignoreEvent(): boolean { return true }
}

function selectionTouches(selection: EditorSelection, from: number, to: number): boolean {
  for (const range of selection.ranges) {
    if (range.from <= to && range.to >= from) return true
  }
  return false
}

export function buildLiveFrontmatterDecorations(
  state: { doc: Text; selection: EditorSelection },
  info: LiveFrontmatterInfo,
): DecorationSet {
  if (info.kind === 'none') return Decoration.none

  const { doc, selection } = state
  const ranges: Range<Decoration>[] = []
  const isActive = (from: number, to: number) => selectionTouches(selection, from, to)

  if (info.kind === 'invalid') {
    ranges.push(
      Decoration.widget({
        widget: new FrontmatterInvalidWidget(info.error),
        block: true,
        side: -1,
      }).range(info.blockFrom),
    )
    for (let n = info.startLine; n <= info.endLine; n++) {
      const line = doc.line(n)
      const classes = ['cm-lp-fm-line', 'cm-lp-fm-raw-line']
      if (n === info.startLine) classes.push('cm-lp-fm-top')
      if (n === info.endLine) classes.push('cm-lp-fm-bottom')
      if (isActive(line.from, line.to)) classes.push('cm-lp-fm-active-line')
      ranges.push(Decoration.line({ class: classes.join(' ') }).range(line.from))
    }
    return Decoration.set(ranges, true)
  }

  for (let n = info.startLine; n <= info.endLine; n++) {
    const line = doc.line(n)
    const active = isActive(line.from, line.to)
    const classes = ['cm-lp-fm-line']
    if (n === info.startLine) classes.push('cm-lp-fm-top')
    if (n === info.endLine) classes.push('cm-lp-fm-bottom')
    if (active) classes.push('cm-lp-fm-active-line')
    ranges.push(Decoration.line({ class: classes.join(' ') }).range(line.from))

    if (n === info.startLine || n === info.endLine) {
      const fenceFrom = n === info.startLine ? info.blockFrom : line.from
      if (line.to > fenceFrom) {
        ranges.push((active ? Decoration.mark({ class: 'cm-lp-fm-punct' }) : HIDE_DECO).range(fenceFrom, line.to))
      }
    } else if (!info.multilineScalarLines.has(n)) {
      const dash = /^(\s*)-(?:\s|$)/.exec(line.text)
      if (dash) {
        const dashFrom = line.from + dash[1].length
        ranges.push(Decoration.mark({ class: 'cm-lp-fm-punct' }).range(dashFrom, dashFrom + 1))
      }
    }
  }

  for (const mark of info.marks) {
    if (mark.to > mark.from) {
      ranges.push(Decoration.mark({ class: mark.cls }).range(mark.from, mark.to))
    }
  }

  for (const scalar of info.scalars) {
    const { from, to, innerFrom, innerTo, canHideQuotes, links } = scalar
    if (canHideQuotes) {
      if (isActive(from, to)) {
        ranges.push(Decoration.mark({ class: 'cm-lp-fm-syntax' }).range(from, innerFrom))
        ranges.push(Decoration.mark({ class: 'cm-lp-fm-syntax' }).range(innerTo, to))
      } else {
        ranges.push(HIDE_DECO.range(from, innerFrom))
        ranges.push(HIDE_DECO.range(innerTo, to))
      }
    }

    for (const link of links) {
      const wholeQuotedLink = canHideQuotes && link.from === innerFrom && link.to === innerTo
      const linkActive = isActive(link.from, link.to) || (wholeQuotedLink && isActive(from, to))
      const linkAttrs: Record<string, string> = {
        'data-lp-href': link.href,
        title: `${link.href} (Ctrl+Click to open)`,
      }
      if (link.labelTo > link.labelFrom) {
        ranges.push(
          Decoration.mark({
            class: 'cm-lp-fm-link',
            attributes: linkAttrs,
          }).range(link.labelFrom, link.labelTo),
        )
      }
      if (linkActive) {
        if (link.labelFrom > link.from) {
          ranges.push(Decoration.mark({ class: 'cm-lp-fm-syntax', attributes: linkAttrs }).range(link.from, link.labelFrom))
        }
        if (link.urlFrom > link.labelTo) {
          ranges.push(Decoration.mark({ class: 'cm-lp-fm-syntax', attributes: linkAttrs }).range(link.labelTo, link.urlFrom))
        }
        if (link.urlTo > link.urlFrom) {
          ranges.push(Decoration.mark({ class: 'cm-lp-fm-dest', attributes: linkAttrs }).range(link.urlFrom, link.urlTo))
        }
        if (link.to > link.urlTo) {
          ranges.push(Decoration.mark({ class: 'cm-lp-fm-syntax', attributes: linkAttrs }).range(link.urlTo, link.to))
        }
      } else {
        if (link.labelFrom > link.from) {
          ranges.push(HIDE_DECO.range(link.from, link.labelFrom))
        }
        if (link.to > link.labelTo) {
          ranges.push(HIDE_DECO.range(link.labelTo, link.to))
        }
      }
    }
  }

  return Decoration.set(ranges, true)
}

function changeAffectsLiveFrontmatter(tr: Transaction, oldInfo: LiveFrontmatterInfo): boolean {
  const newFirstLine = tr.state.doc.line(1)
  const newOpenText = newFirstLine.text.startsWith('\uFEFF') ? newFirstLine.text.slice(1) : newFirstLine.text
  const newStartsWithFence = /^---[ \t]*$/.test(newOpenText)
  const oldEnd = oldInfo.kind === 'none' ? tr.startState.doc.line(1).to : oldInfo.blockTo

  let touched = false
  tr.changes.iterChanges((fromA, _toA, fromB, toB) => {
    if (touched) return
    if (fromA <= oldEnd || fromB <= newFirstLine.to) {
      touched = true
      return
    }
    if (oldInfo.kind === 'none' && newStartsWithFence) {
      const startLine = tr.state.doc.lineAt(fromB).number
      const endLine = tr.state.doc.lineAt(toB).number
      for (let n = startLine; n <= endLine; n++) {
        if (/^---[ \t]*$/.test(tr.state.doc.line(n).text)) {
          touched = true
          return
        }
      }
    }
  })
  return touched
}

type LiveFrontmatterState = {
  info: LiveFrontmatterInfo
  decos: DecorationSet
}

export const liveFrontmatterField = StateField.define<LiveFrontmatterState>({
  create(state) {
    const info = inspectLiveFrontmatter(state.doc)
    return {
      info,
      decos: buildLiveFrontmatterDecorations(state, info),
    }
  },
  update(value, tr) {
    if (!tr.docChanged && !tr.selection) return value
    if (tr.docChanged) {
      if (changeAffectsLiveFrontmatter(tr, value.info)) {
        const info = inspectLiveFrontmatter(tr.state.doc)
        return {
          info,
          decos: buildLiveFrontmatterDecorations(tr.state, info),
        }
      }
      if (!tr.selection) return value
      const { info } = value
      if (info.kind === 'none') return value
      const oldTouched = selectionTouches(tr.startState.selection, info.blockFrom, info.blockTo)
      const newTouched = selectionTouches(tr.state.selection, info.blockFrom, info.blockTo)
      if (!oldTouched && !newTouched) return value
      return {
        info,
        decos: buildLiveFrontmatterDecorations(tr.state, info),
      }
    }
    const { info } = value
    if (info.kind === 'none') return value
    const oldTouched = selectionTouches(tr.startState.selection, info.blockFrom, info.blockTo)
    const newTouched = selectionTouches(tr.state.selection, info.blockFrom, info.blockTo)
    if (!oldTouched && !newTouched) return value
    return {
      info,
      decos: buildLiveFrontmatterDecorations(tr.state, info),
    }
  },
  provide: (field) => EditorView.decorations.from(field, (v) => v.decos),
})
