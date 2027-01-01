import { foldEffect, foldedRanges, unfoldEffect } from '@codemirror/language'
import { commonmarkLanguage } from '@codemirror/lang-markdown'
import {
  EditorSelection,
  Prec,
  StateEffect,
  StateField,
  type EditorState,
  type Range,
  type Text,
  type Transaction,
} from '@codemirror/state'
import {
  Decoration,
  EditorView,
  WidgetType,
  keymap,
  type DecorationSet,
} from '@codemirror/view'
import { isMap, isPair, isScalar, isSeq, parseDocument } from 'yaml'
import { extractRawFrontmatterBlock, findFrontmatterBounds } from './frontmatter.ts'
import { noteText } from './noteLineEndings.ts'
import { isReadMode } from './readModeState.ts'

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

const SVG_WRAP = '<path d="M3 6h18"/><path d="M3 12h15a3 3 0 1 1 0 6h-4"/><polyline points="16 16 14 18 16 20"/><path d="M3 18h7"/>'
const SVG_COPY = '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>'
const SVG_CHECK = '<path d="M20 6 9 17l-5-5"/>'
const SVG_CHEVRON_DOWN = '<polyline points="6 9 12 15 18 9"/>'
const SVG_CHEVRON_RIGHT = '<polyline points="9 18 15 12 9 6"/>'

function makeHeaderIcon(markup: string, size: number): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.9')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  svg.innerHTML = markup
  return svg
}

export const toggleFrontmatterWrapEffect = StateEffect.define<boolean | null>()

export const frontmatterWrappedField = StateField.define<boolean>({
  create: () => false,
  update(wrapped, tr) {
    for (const effect of tr.effects) {
      if (effect.is(toggleFrontmatterWrapEffect)) {
        return effect.value === null ? !wrapped : effect.value
      }
    }
    return wrapped
  },
})

function buildFrontmatterHeaderBar(view: EditorView, wrapped: boolean, folded: boolean): HTMLElement {
  const bar = document.createElement('div')
  bar.className = 'cm-lp-code-header cm-lp-fm-header'

  const foldBtn = document.createElement('button')
  foldBtn.type = 'button'
  foldBtn.className = 'cm-lp-fm-fold-btn'
  foldBtn.setAttribute('aria-expanded', String(!folded))
  foldBtn.setAttribute('aria-label', folded ? 'Expand frontmatter' : 'Collapse frontmatter')
  foldBtn.title = folded ? 'Expand frontmatter' : 'Collapse frontmatter'
  foldBtn.appendChild(makeHeaderIcon(folded ? SVG_CHEVRON_RIGHT : SVG_CHEVRON_DOWN, 13))
  const label = document.createElement('span')
  label.className = 'cm-lp-code-lang'
  label.textContent = 'Frontmatter'
  foldBtn.appendChild(label)
  foldBtn.addEventListener('mousedown', (event) => {
    event.preventDefault()
    event.stopPropagation()
  })
  foldBtn.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    const fmState = view.state.field(liveFrontmatterField, false)
    const info = fmState?.info
    if (!info || info.kind === 'none') return
    const openLine = view.state.doc.line(info.startLine)
    const from = openLine.to
    const to = info.blockTo
    if (to <= from) return
    if (fmState.folded) {
      view.dispatch({ effects: unfoldEffect.of({ from, to }) })
    } else {
      const targetAnchor = info.blockTo < view.state.doc.length ? Math.min(view.state.doc.length, info.blockTo + 1) : openLine.from
      const touchesFm = selectionTouches(view.state.selection, info.blockFrom, info.blockTo)
      view.dispatch({
        effects: foldEffect.of({ from, to }),
        selection: touchesFm ? { anchor: targetAnchor } : undefined,
      })
    }
  })

  const actions = document.createElement('span')
  actions.className = 'cm-lp-code-actions'

  const wrapBtn = document.createElement('button')
  wrapBtn.type = 'button'
  wrapBtn.className = `cm-lp-code-wrap cm-lp-fm-wrap${wrapped ? ' active' : ''}`
  wrapBtn.setAttribute('aria-label', 'Toggle word wrap')
  wrapBtn.setAttribute('aria-pressed', String(wrapped))
  wrapBtn.title = 'Toggle word wrap'
  wrapBtn.appendChild(makeHeaderIcon(SVG_WRAP, 14))
  wrapBtn.addEventListener('mousedown', (event) => {
    event.preventDefault()
    event.stopPropagation()
  })
  wrapBtn.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    view.dispatch({ effects: toggleFrontmatterWrapEffect.of(null) })
  })

  const copyBtn = document.createElement('button')
  copyBtn.type = 'button'
  copyBtn.className = 'cm-lp-code-copy cm-lp-fm-copy'
  copyBtn.setAttribute('aria-label', 'Copy frontmatter')
  copyBtn.title = 'Copy'
  copyBtn.appendChild(makeHeaderIcon(SVG_COPY, 13))
  copyBtn.addEventListener('mousedown', (event) => {
    event.preventDefault()
    event.stopPropagation()
  })
  copyBtn.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    const raw = extractRawFrontmatterBlock(noteText(view.state))
    if (raw === null) return
    void navigator.clipboard?.writeText(raw).then(() => {
      if (!copyBtn.isConnected) return
      copyBtn.replaceChildren(makeHeaderIcon(SVG_CHECK, 13))
      copyBtn.classList.add('copied')
      window.setTimeout(() => {
        if (!copyBtn.isConnected) return
        copyBtn.replaceChildren(makeHeaderIcon(SVG_COPY, 13))
        copyBtn.classList.remove('copied')
      }, 1500)
    }).catch(console.error)
  })

  actions.append(wrapBtn, copyBtn)
  bar.append(foldBtn, actions)
  return bar
}

export class FrontmatterHeaderWidget extends WidgetType {
  readonly wrapped: boolean
  readonly error: string
  readonly folded: boolean

  constructor(wrapped: boolean, error: string, folded = false) {
    super()
    this.wrapped = wrapped
    this.error = error
    this.folded = folded
  }

  eq(other: FrontmatterHeaderWidget): boolean {
    return other.wrapped === this.wrapped && other.error === this.error && other.folded === this.folded
  }

  toDOM(view: EditorView): HTMLElement {
    const shell = document.createElement('div')
    shell.className = `cm-lp-fm-header-shell${this.folded ? ' cm-lp-fm-header-folded' : ''}`
    shell.contentEditable = 'false'
    shell.appendChild(buildFrontmatterHeaderBar(view, this.wrapped, this.folded))
    if (this.error && !this.folded) {
      const banner = document.createElement('div')
      banner.className = 'cm-lp-fm-invalid-banner'
      banner.title = this.error
      banner.textContent = 'Invalid YAML'
      shell.appendChild(banner)
    }
    return shell
  }

  ignoreEvent(): boolean { return true }
}

function caretPosInElement(root: HTMLElement, clientX: number, clientY: number): { node: Node; offset: number } | null {
  const doc = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null
  }
  let node: Node | null = null
  let offset = 0
  if (typeof doc.caretPositionFromPoint === 'function') {
    const pos = doc.caretPositionFromPoint(clientX, clientY)
    if (pos) { node = pos.offsetNode; offset = pos.offset }
  } else if (typeof document.caretRangeFromPoint === 'function') {
    const range = document.caretRangeFromPoint(clientX, clientY)
    if (range) { node = range.startContainer; offset = range.startOffset }
  }
  if (!node || !root.contains(node)) return null
  return { node, offset }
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

export class FrontmatterFrameWidget extends WidgetType {
  readonly rawInner: string
  readonly bodyStartPos: number
  readonly bodyEndPos: number
  readonly isInvalid: boolean
  readonly error: string
  readonly lines: FrameLineData[]
  readonly wrapped: boolean
  readonly signature: string

  constructor(
    rawInner: string,
    bodyStartPos: number,
    bodyEndPos: number,
    isInvalid: boolean,
    error: string,
    lines: FrameLineData[],
    wrapped = false,
  ) {
    super()
    this.rawInner = rawInner
    this.bodyStartPos = bodyStartPos
    this.bodyEndPos = bodyEndPos
    this.isInvalid = isInvalid
    this.error = error
    this.lines = lines
    this.wrapped = wrapped
    this.signature = lines
      .map((l) => `${l.lineFrom}:${l.segments.map((s) => `${s.from}-${s.to}:${s.cls ?? ''}:${s.href ?? ''}`).join(',')}`)
      .join('|')
  }

  eq(other: FrontmatterFrameWidget): boolean {
    return (
      other.rawInner === this.rawInner
      && other.bodyStartPos === this.bodyStartPos
      && other.bodyEndPos === this.bodyEndPos
      && other.isInvalid === this.isInvalid
      && other.error === this.error
      && other.wrapped === this.wrapped
      && other.signature === this.signature
    )
  }

  toDOM(view: EditorView): HTMLElement {
    const frame = document.createElement('div')
    frame.className = 'cm-lp-fm-frame'
    frame.contentEditable = 'false'
    frame.appendChild(buildFrontmatterHeaderBar(view, this.wrapped, false))

    if (this.isInvalid) {
      const banner = document.createElement('div')
      banner.className = 'cm-lp-fm-invalid-banner'
      banner.title = this.error
      banner.textContent = 'Invalid YAML'
      frame.appendChild(banner)
    }

    const pre = document.createElement('pre')
    pre.className = `cm-lp-fm-scroll${this.wrapped ? ' cm-lp-fm-wrapped' : ''}`
    pre.tabIndex = -1
    if (this.isInvalid) {
      pre.textContent = this.rawInner
    } else {
      for (let i = 0; i < this.lines.length; i++) {
        const line = this.lines[i]
        const row = document.createElement('span')
        row.className = 'cm-lp-fm-scroll-line'
        row.dataset.fmLineFrom = String(line.lineFrom)
        row.dataset.fmLineTo = String(line.lineTo)
        for (const seg of line.segments) {
          const el = document.createElement('span')
          el.dataset.fmFrom = String(seg.from)
          if (seg.cls) el.className = seg.cls
          if (seg.href) el.setAttribute('data-lp-href', seg.href)
          if (seg.title) el.title = seg.title
          el.textContent = seg.text
          row.appendChild(el)
        }
        if (i < this.lines.length - 1) row.appendChild(document.createTextNode('\n'))
        pre.appendChild(row)
      }
    }

    pre.addEventListener('mousedown', (event) => {
      if (event.button !== 0) return
      const onLink = event.target instanceof Element && Boolean(event.target.closest('[data-lp-href]'))
      const readOnly = view.state.readOnly || isReadMode(view.state)
      if (onLink && (readOnly || event.ctrlKey || event.metaKey)) {
        return
      }
      // Keep native text selection inside the passive widget without letting CodeMirror move its selection into the block.
      event.stopPropagation()
      if (readOnly) return
      const startX = event.clientX
      const startY = event.clientY
      const onMouseUp = (upEvent: MouseEvent) => {
        window.removeEventListener('mouseup', onMouseUp)
        if (Math.hypot(upEvent.clientX - startX, upEvent.clientY - startY) > 4) return
        const sel = window.getSelection()
        if (sel && sel.toString().length > 0) return
        upEvent.preventDefault()
        sel?.removeAllRanges()
        let pos = this.bodyStartPos
        const hit = caretPosInElement(pre, upEvent.clientX, upEvent.clientY)
        if (hit) {
          if (this.isInvalid) {
            try {
              const prefix = document.createRange()
              prefix.setStart(pre, 0)
              prefix.setEnd(hit.node, hit.offset)
              pos = Math.max(this.bodyStartPos, Math.min(this.bodyEndPos, this.bodyStartPos + prefix.toString().length))
            } catch {
              pos = this.bodyStartPos
            }
          } else {
            const el = hit.node instanceof Element ? hit.node : hit.node.parentElement
            const segEl = el?.closest<HTMLElement>('[data-fm-from]')
            if (segEl && segEl.dataset.fmFrom) {
              const base = Number(segEl.dataset.fmFrom)
              const delta = hit.node.nodeType === Node.TEXT_NODE ? hit.offset : 0
              pos = Math.max(this.bodyStartPos, Math.min(this.bodyEndPos, base + delta))
            } else {
              const rowEl = el?.closest<HTMLElement>('[data-fm-line-to]')
              if (rowEl && rowEl.dataset.fmLineTo) {
                pos = Math.max(this.bodyStartPos, Math.min(this.bodyEndPos, Number(rowEl.dataset.fmLineTo)))
              }
            }
          }
        }
        view.dispatch({ selection: { anchor: pos }, scrollIntoView: false })
        view.focus()
      }
      window.addEventListener('mouseup', onMouseUp)
    })

    frame.appendChild(pre)
    return frame
  }

  ignoreEvent(event: Event): boolean {
    if (event.type === 'mousedown' || event.type === 'click' || event.type === 'auxclick') {
      const target = event.target
      if (target instanceof Element && target.closest('[data-lp-href]')) {
        const me = event as MouseEvent
        const inRead = Boolean(target.closest('.read-mode'))
        if (me.button === 1 || (me.button === 0 && (inRead || me.ctrlKey || me.metaKey))) return false
      }
    }
    return true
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
  state: { doc: Text; selection: EditorSelection; field?: <T>(f: StateField<T>, require?: false) => T | undefined; facet?: EditorState['facet'] },
  info: LiveFrontmatterInfo,
  wrapped = false,
  folded = false,
): DecorationSet {
  if (info.kind === 'none') return Decoration.none

  const { doc, selection } = state
  const ranges: Range<Decoration>[] = []
  const readOnlyMode = isReadMode(state)
  const isActive = (from: number, to: number) => !readOnlyMode && selectionTouches(selection, from, to)
  const blockActive = isActive(info.blockFrom, info.blockTo)

  // Inactive + unfolded (both wrapped and unwrapped): render single frame widget
  // with stationary header, fold toggle, clean text selection, and zero ghost --- rows.
  // Never emit FrontmatterFrameWidget while folded, otherwise Decoration.replace(blockFrom..blockTo) collides with the fold.
  if (!blockActive && !folded) {
    if (info.kind === 'invalid') {
      const rawBlock = doc.sliceString(info.blockFrom, info.blockTo)
      ranges.push(
        Decoration.replace({
          block: true,
          widget: new FrontmatterFrameWidget(rawBlock, info.blockFrom, info.blockTo, true, info.error, [], wrapped),
        }).range(info.blockFrom, info.blockTo),
      )
      return Decoration.set(ranges, true)
    }
    const openLine = doc.line(info.startLine)
    const bodyStartPos = info.endLine > info.startLine + 1 ? doc.line(info.startLine + 1).from : openLine.to
    const bodyEndPos = info.endLine > info.startLine + 1 ? Math.max(bodyStartPos, doc.line(info.endLine).from - 1) : openLine.to
    const rawInner = bodyEndPos > bodyStartPos ? doc.sliceString(bodyStartPos, bodyEndPos) : ''
    const frameLines: FrameLineData[] = []
    if (info.endLine > info.startLine + 1) {
      for (let n = info.startLine + 1; n < info.endLine; n++) {
        const line = doc.line(n)
        frameLines.push(buildPassiveFrameLine(line.from, line.to, line.text, info, n))
      }
    }
    ranges.push(
      Decoration.replace({
        block: true,
        widget: new FrontmatterFrameWidget(rawInner, bodyStartPos, bodyEndPos, false, '', frameLines, wrapped),
      }).range(info.blockFrom, info.blockTo),
    )
    return Decoration.set(ranges, true)
  }

  // Active OR folded: stationary header above editable/folded CodeMirror lines.
  ranges.push(
    Decoration.widget({
      widget: new FrontmatterHeaderWidget(wrapped, info.kind === 'invalid' ? info.error : '', folded),
      block: true,
      side: -1,
    }).range(info.blockFrom),
  )

  if (info.kind === 'invalid') {
    for (let n = info.startLine; n <= info.endLine; n++) {
      const line = doc.line(n)
      const classes = ['cm-lp-fm-line', 'cm-lp-fm-raw-line', 'cm-lp-fm-with-header']
      if (wrapped) classes.push('cm-lp-fm-wrapped')
      if (n === info.startLine) classes.push('cm-lp-fm-top')
      if (folded && n === info.startLine) classes.push('cm-lp-fm-folded-line')
      if (n === info.endLine || (folded && n === info.startLine)) classes.push('cm-lp-fm-bottom')
      if (isActive(line.from, line.to)) classes.push('cm-lp-fm-active-line')
      ranges.push(Decoration.line({ class: classes.join(' ') }).range(line.from))
    }
    return Decoration.set(ranges, true)
  }

  for (let n = info.startLine; n <= info.endLine; n++) {
    const line = doc.line(n)
    const active = isActive(line.from, line.to)
    const classes = ['cm-lp-fm-line', 'cm-lp-fm-with-header']
    if (wrapped) classes.push('cm-lp-fm-wrapped')
    if (n === info.startLine) classes.push('cm-lp-fm-top')
    if (folded && n === info.startLine) classes.push('cm-lp-fm-folded-line')
    if (n === info.endLine || (folded && n === info.startLine)) classes.push('cm-lp-fm-bottom')
    if (active) classes.push('cm-lp-fm-active-line')
    ranges.push(Decoration.line({ class: classes.join(' ') }).range(line.from))

    if (n === info.startLine || n === info.endLine) {
      const fenceFrom = n === info.startLine ? info.blockFrom : line.from
      if (line.to > fenceFrom) {
        const showFence = blockActive && !folded
        ranges.push((showFence ? Decoration.mark({ class: 'cm-lp-fm-punct' }) : HIDE_DECO).range(fenceFrom, line.to))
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
  folded: boolean
  decos: DecorationSet
}

function isFrontmatterFolded(
  state: { field?: <T>(f: StateField<T>, require?: false) => T | undefined },
  info: LiveFrontmatterInfo,
): boolean {
  if (info.kind === 'none' || typeof state.field !== 'function') return false
  const ranges = foldedRanges(state as EditorState)
  let folded = false
  ranges.between(info.blockFrom, info.blockTo, () => {
    folded = true
    return false
  })
  return folded
}

const frontmatterArrowUpKeymap = Prec.highest(keymap.of([
  {
    key: 'ArrowUp',
    run(view) {
      const fmState = view.state.field(liveFrontmatterField, false)
      if (!fmState || fmState.info.kind === 'none' || fmState.folded) return false
      const wrapped = view.state.field(frontmatterWrappedField, false) ?? false
      if (wrapped) return false
      const sel = view.state.selection
      if (sel.ranges.length !== 1 || !sel.main.empty) return false
      const { info } = fmState
      if (selectionTouches(sel, info.blockFrom, info.blockTo)) return false

      const head = sel.main.head
      const curLine = view.state.doc.lineAt(head)
      if (curLine.number !== info.endLine + 1) return false

      const targetLine = view.state.doc.line(info.endLine)
      const col = head - curLine.from
      const targetPos = Math.min(targetLine.to, targetLine.from + col)
      view.dispatch({
        selection: { anchor: targetPos },
        scrollIntoView: true,
      })
      return true
    },
  },
  {
    key: 'End',
    run(view) {
      const fmState = view.state.field(liveFrontmatterField, false)
      if (!fmState || fmState.info.kind !== 'valid' || fmState.folded) return false
      const sel = view.state.selection
      if (sel.ranges.length !== 1) return false
      const { info } = fmState
      if (!selectionTouches(sel, info.blockFrom, info.blockTo)) return false

      const line = view.state.doc.lineAt(sel.main.head)
      if (line.number < info.startLine || line.number > info.endLine) return false
      const hasClosingQuoteAtEol = info.scalars.some(
        (s) => s.canHideQuotes && s.to === line.to && s.innerTo < s.to,
      )
      if (!hasClosingQuoteAtEol) return false
      if (sel.main.empty && sel.main.head === line.to) return false

      view.dispatch({
        selection: { anchor: line.to },
        scrollIntoView: true,
      })
      return true
    },
  },
]))

export const liveFrontmatterField = StateField.define<LiveFrontmatterState>({
  create(state) {
    const info = inspectLiveFrontmatter(state.doc)
    const wrapped = state.field(frontmatterWrappedField, false) ?? false
    const folded = isFrontmatterFolded(state, info)
    return {
      info,
      folded,
      decos: buildLiveFrontmatterDecorations(state, info, wrapped, folded),
    }
  },
  update(value, tr) {
    const wrapToggled = tr.effects.some((e) => e.is(toggleFrontmatterWrapEffect))
    const foldToggled = tr.effects.some((e) => e.is(foldEffect) || e.is(unfoldEffect))
    const readModeChanged = isReadMode(tr.startState) !== isReadMode(tr.state)
    const wrapped = tr.state.field(frontmatterWrappedField, false) ?? false
    if (!tr.docChanged && !tr.selection && !wrapToggled && !foldToggled && !readModeChanged) return value
    if (wrapToggled || readModeChanged) {
      const folded = isFrontmatterFolded(tr.state, value.info)
      return {
        info: value.info,
        folded,
        decos: buildLiveFrontmatterDecorations(tr.state, value.info, wrapped, folded),
      }
    }
    if (tr.docChanged) {
      const nextInfo = changeAffectsLiveFrontmatter(tr, value.info)
        ? inspectLiveFrontmatter(tr.state.doc)
        : value.info
      const folded = isFrontmatterFolded(tr.state, nextInfo)
      if (nextInfo !== value.info || folded !== value.folded || foldToggled) {
        return {
          info: nextInfo,
          folded,
          decos: buildLiveFrontmatterDecorations(tr.state, nextInfo, wrapped, folded),
        }
      }
      if (!tr.selection) return value
      if (nextInfo.kind === 'none') return value
      const oldTouched = selectionTouches(tr.startState.selection, nextInfo.blockFrom, nextInfo.blockTo)
      const newTouched = selectionTouches(tr.state.selection, nextInfo.blockFrom, nextInfo.blockTo)
      if (!oldTouched && !newTouched) return value
      return {
        info: nextInfo,
        folded,
        decos: buildLiveFrontmatterDecorations(tr.state, nextInfo, wrapped, folded),
      }
    }
    const { info } = value
    if (info.kind === 'none') return value
    const folded = isFrontmatterFolded(tr.state, info)
    if (foldToggled || folded !== value.folded) {
      return {
        info,
        folded,
        decos: buildLiveFrontmatterDecorations(tr.state, info, wrapped, folded),
      }
    }
    const oldTouched = selectionTouches(tr.startState.selection, info.blockFrom, info.blockTo)
    const newTouched = selectionTouches(tr.state.selection, info.blockFrom, info.blockTo)
    if (!oldTouched && !newTouched) return value
    return {
      info,
      folded,
      decos: buildLiveFrontmatterDecorations(tr.state, info, wrapped, folded),
    }
  },
  provide: (field) => [
    EditorView.decorations.from(field, (v) => v.decos),
    frontmatterArrowUpKeymap,
  ],
})
