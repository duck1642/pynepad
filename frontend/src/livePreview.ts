import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import {
  EditorSelection,
  StateEffect,
  StateField,
  type Extension,
  type Range,
  type Text,
  type Transaction,
} from '@codemirror/state'
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view'
import type { SyntaxNode, Tree } from '@lezer/common'
import { icons } from './icons'

export type LivePreviewOptions = {
  resolveImageSrc: (src: string) => string | null
  onOpenLink: (href: string, options: { newTab: boolean }) => void
}

const HIDE_DECO = Decoration.replace({})
const FREEZE_RELEASE_MS = 100
const TREE_TICK_BUDGET_MS = 30
const TREE_GROWTH_THRESHOLD = 8192

const setFrozenEffect = StateEffect.define<boolean>()
const treeGrowthEffect = StateEffect.define<null>()

const previewFrozenField = StateField.define<boolean>({
  create: () => false,
  update(frozen, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setFrozenEffect)) return effect.value
    }
    return frozen
  },
})

function isCursorInRange(state: { selection: EditorSelection }, from: number, to: number): boolean {
  for (const range of state.selection.ranges) {
    if (range.from <= to && range.to >= from) return true
  }
  return false
}

function isCursorOnLine(state: { doc: Text; selection: EditorSelection }, from: number, to: number): boolean {
  const startLine = state.doc.lineAt(from).number
  const endLine = state.doc.lineAt(to).number
  for (const range of state.selection.ranges) {
    const selStart = state.doc.lineAt(range.from).number
    const selEnd = state.doc.lineAt(range.to).number
    if (selStart <= endLine && selEnd >= startLine) return true
  }
  return false
}

function makeIconSvg(name: keyof typeof icons, size = 13): SVGSVGElement {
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
  // Static SVG paths from ./icons, never workspace data.
  svg.innerHTML = icons[name]
  return svg
}

class BulletWidget extends WidgetType {
  eq(): boolean { return true }
  toDOM(): HTMLElement {
    const span = document.createElement('span')
    span.className = 'cm-lp-bullet'
    span.textContent = '•'
    span.setAttribute('aria-hidden', 'true')
    return span
  }
}

class TaskCheckboxWidget extends WidgetType {
  private dom?: HTMLInputElement

  constructor(readonly checked: boolean, readonly fallbackPos: number) {
    super()
  }

  eq(other: TaskCheckboxWidget): boolean {
    return other.checked === this.checked && other.fallbackPos === this.fallbackPos
  }

  toDOM(view: EditorView): HTMLElement {
    const input = document.createElement('input')
    input.type = 'checkbox'
    input.className = 'cm-lp-checkbox'
    input.checked = this.checked
    input.setAttribute('aria-label', this.checked ? 'Completed task' : 'Incomplete task')
    input.addEventListener('mousedown', (event) => {
      event.preventDefault()
      event.stopPropagation()
    })
    input.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      if (view.state.readOnly) return
      let pos = this.fallbackPos
      try {
        pos = view.posAtDOM(input, 0)
      } catch {
        // Fall back to captured marker position if DOM lookup is unavailable.
      }
      const docSlice = view.state.sliceDoc(pos, pos + 3)
      if (!/^\[[ xX]\]$/.test(docSlice)) return
      const next = docSlice[1] === ' ' ? '[x]' : '[ ]'
      view.dispatch({ changes: { from: pos, to: pos + 3, insert: next } })
    })
    this.dom = input
    return input
  }

  ignoreEvent(): boolean { return true }
}

class CodeHeaderWidget extends WidgetType {
  constructor(readonly lang: string, readonly code: string) {
    super()
  }

  eq(other: CodeHeaderWidget): boolean {
    return other.lang === this.lang && other.code === this.code
  }

  toDOM(): HTMLElement {
    const bar = document.createElement('span')
    bar.className = 'cm-lp-code-header'
    const label = document.createElement('span')
    label.className = 'cm-lp-code-lang'
    label.textContent = this.lang || 'code'

    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'cm-lp-code-copy'
    button.setAttribute('aria-label', 'Copy code')
    button.title = 'Copy'
    button.appendChild(makeIconSvg('copy', 13))
    button.addEventListener('mousedown', (event) => {
      event.preventDefault()
      event.stopPropagation()
    })
    button.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      void navigator.clipboard?.writeText(this.code).then(() => {
        if (!button.isConnected) return
        button.replaceChildren(makeIconSvg('check', 13))
        button.classList.add('copied')
        window.setTimeout(() => {
          if (!button.isConnected) return
          button.replaceChildren(makeIconSvg('copy', 13))
          button.classList.remove('copied')
        }, 1500)
      }).catch(console.error)
    })

    bar.append(label, button)
    return bar
  }

  ignoreEvent(): boolean { return true }
}

const IMAGE_HEIGHT_CACHE = new Map<string, number>()

class ImageWidget extends WidgetType {
  constructor(readonly src: string, readonly alt: string) {
    super()
  }

  eq(other: ImageWidget): boolean {
    return other.src === this.src && other.alt === this.alt
  }

  override get estimatedHeight(): number {
    return IMAGE_HEIGHT_CACHE.get(this.src) ?? 180
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('div')
    wrap.className = 'cm-lp-image-block'
    const img = document.createElement('img')
    img.src = this.src
    img.alt = this.alt
    img.loading = 'lazy'
    img.addEventListener('load', () => {
      if (img.naturalHeight > 0 && img.clientHeight > 0) {
        IMAGE_HEIGHT_CACHE.set(this.src, img.clientHeight)
        if (IMAGE_HEIGHT_CACHE.size > 100) {
          const first = IMAGE_HEIGHT_CACHE.keys().next().value
          if (first) IMAGE_HEIGHT_CACHE.delete(first)
        }
        view.requestMeasure()
      }
    })
    img.addEventListener('error', () => {
      wrap.classList.add('broken')
      img.remove()
      const fallback = document.createElement('span')
      fallback.className = 'cm-lp-image-fallback'
      fallback.textContent = this.alt ? `Image unavailable: ${this.alt}` : 'Image unavailable'
      wrap.appendChild(fallback)
    })
    wrap.appendChild(img)
    return wrap
  }

  ignoreEvent(): boolean { return true }
}

const freezeMousePlugin = ViewPlugin.fromClass(
  class {
    private releaseTimer: number | null = null

    private readonly onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0 || this.view.state.readOnly) return
      const target = event.target
      if (!(target instanceof Node) || !this.view.contentDOM.contains(target)) return
      if (target instanceof Element && target.closest('.cm-lp-checkbox, .cm-lp-code-copy')) return
      if (this.releaseTimer !== null) {
        window.clearTimeout(this.releaseTimer)
        this.releaseTimer = null
      }
      if (!this.view.state.field(previewFrozenField, false)) {
        this.view.dispatch({ effects: setFrozenEffect.of(true) })
      }
    }

    private readonly onPointerUp = () => {
      if (!this.view.state.field(previewFrozenField, false)) return
      if (this.releaseTimer !== null) window.clearTimeout(this.releaseTimer)
      this.releaseTimer = window.setTimeout(() => {
        this.releaseTimer = null
        if (this.view.dom.isConnected && this.view.state.field(previewFrozenField, false)) {
          this.view.dispatch({ effects: setFrozenEffect.of(false) })
        }
      }, FREEZE_RELEASE_MS)
    }

    constructor(readonly view: EditorView) {
      view.dom.addEventListener('pointerdown', this.onPointerDown, { capture: true })
      window.addEventListener('pointerup', this.onPointerUp)
      window.addEventListener('pointercancel', this.onPointerUp)
    }

    destroy() {
      this.view.dom.removeEventListener('pointerdown', this.onPointerDown, { capture: true })
      window.removeEventListener('pointerup', this.onPointerUp)
      window.removeEventListener('pointercancel', this.onPointerUp)
      if (this.releaseTimer !== null) window.clearTimeout(this.releaseTimer)
    }
  },
)

const treeProgressPlugin = ViewPlugin.fromClass(
  class {
    private lastLen: number
    private timerId: number | null = null
    private destroyed = false

    constructor(readonly view: EditorView) {
      this.lastLen = syntaxTree(view.state).length
      this.schedule()
    }

    update(update: ViewUpdate) {
      if (update.docChanged) {
        this.lastLen = syntaxTree(update.state).length
        this.schedule()
      }
    }

    destroy() {
      this.destroyed = true
      if (this.timerId !== null) window.clearTimeout(this.timerId)
    }

    private schedule() {
      if (this.timerId !== null || this.lastLen >= this.view.state.doc.length) return
      this.timerId = window.setTimeout(() => {
        this.timerId = null
        if (this.destroyed) return
        const docLen = this.view.state.doc.length
        if (this.lastLen >= docLen) return
        const tree = ensureSyntaxTree(this.view.state, docLen, TREE_TICK_BUDGET_MS) ?? syntaxTree(this.view.state)
        if (tree.length - this.lastLen >= TREE_GROWTH_THRESHOLD || tree.length >= docLen) {
          this.lastLen = tree.length
          this.view.dispatch({ effects: treeGrowthEffect.of(null) })
        }
        if (this.lastLen < docLen) this.schedule()
      }, 40)
    }
  },
)

function parseImageSyntax(raw: string): { alt: string; src: string } | null {
  const match = /^!\[([^\]]*)\]\(([^\s)"']+)(?:\s+["'][^)]*["'])?\)$/.exec(raw)
  if (!match) return null
  return { alt: match[1] ?? '', src: match[2] ?? '' }
}

function extractLinkHref(state: EditorView['state'], node: SyntaxNode): string {
  const urlNode = node.getChild('URL')
  if (urlNode) return state.sliceDoc(urlNode.from, urlNode.to).trim()
  const raw = state.sliceDoc(node.from, node.to)
  const match = /\]\(([^)\s]+)/.exec(raw)
  return match?.[1] ?? ''
}

function isInsideCodeContext(tree: Tree, pos: number): boolean {
  for (const bias of [-1, 1] as const) {
    let cur: SyntaxNode | null = tree.resolveInner(pos, bias)
    while (cur) {
      if (cur.name === 'FencedCode' || cur.name === 'CodeBlock') return true
      if (
        (cur.name === 'InlineCode' || cur.name === 'CodeText' || cur.name === 'URL' || cur.name === 'HTMLBlock') &&
        pos > cur.from &&
        pos < cur.to
      ) {
        return true
      }
      cur = cur.parent
    }
  }
  return false
}

function findPairedDelimiterSpan(
  text: string,
  offset: number,
  marker: string,
): { from: number; to: number } | null {
  const positions: number[] = []
  let i = 0
  while (i < text.length) {
    if (text[i] === '\\') {
      i += 2
      continue
    }
    if (text[i] === '`') {
      let run = 0
      while (i + run < text.length && text[i + run] === '`') run++
      let j = i + run
      let closedAt = -1
      while (j < text.length) {
        if (text[j] === '`') {
          let closeRun = 0
          while (j + closeRun < text.length && text[j + closeRun] === '`') closeRun++
          if (closeRun === run) {
            closedAt = j + closeRun
            break
          }
          j += closeRun
        } else {
          j++
        }
      }
      i = closedAt !== -1 ? closedAt : i + run
      continue
    }
    if (text.startsWith(marker, i)) {
      if (marker.length === 1 && (text[i - 1] === marker || text[i + 1] === marker)) {
        i++
        continue
      }
      positions.push(i)
      i += marker.length
      continue
    }
    i++
  }

  for (let idx = 0; idx + 1 < positions.length; idx += 2) {
    const innerFrom = positions[idx] + marker.length
    const innerTo = positions[idx + 1]
    if (innerFrom < innerTo && offset >= innerFrom && offset <= innerTo) {
      return { from: innerFrom, to: innerTo }
    }
  }
  return null
}

function supplementMidTypingEmphasis(
  state: EditorView['state'],
  tree: Tree,
  visibleRanges: readonly { from: number; to: number }[],
  ranges: Range<Decoration>[],
): void {
  const seenLines = new Set<number>()
  for (const sel of state.selection.ranges) {
    if (!visibleRanges.some((r) => sel.head >= r.from && sel.head <= r.to)) continue
    if (isInsideCodeContext(tree, sel.head)) continue
    const line = state.doc.lineAt(sel.head)
    if (seenLines.has(line.number)) continue
    seenLines.add(line.number)
    const text = line.text
    const offset = sel.head - line.from
    for (const [marker, cls] of [
      ['**', 'cm-lp-strong'],
      ['__', 'cm-lp-strong'],
      ['~~', 'cm-lp-strike'],
      ['*', 'cm-lp-em'],
    ] as const) {
      const span = findPairedDelimiterSpan(text, offset, marker)
      if (!span) continue
      const inner = text.slice(span.from, span.to)
      if (!inner || inner.includes('\n')) continue
      ranges.push(Decoration.mark({ class: cls }).range(line.from + span.from, line.from + span.to))
    }
  }
}

function buildInlineDecorations(view: EditorView, options: LivePreviewOptions): DecorationSet {
  const { state, visibleRanges } = view
  if (visibleRanges.length === 0) return Decoration.none

  const ranges: Range<Decoration>[] = []
  const maxVisibleTo = visibleRanges.reduce((max, r) => Math.max(max, r.to), 0)
  const tree = ensureSyntaxTree(state, maxVisibleTo, 50) ?? syntaxTree(state)
  const visibleFirstLine = state.doc.lineAt(visibleRanges[0].from).number
  const visibleLastLine = state.doc.lineAt(maxVisibleTo).number
  const seenNodes = new Set<string>()

  const addHideOrSyntax = (from: number, to: number, active: boolean) => {
    if (from >= to) return
    ranges.push((active ? Decoration.mark({ class: 'cm-lp-syntax' }) : HIDE_DECO).range(from, to))
  }

  for (const { from: rangeFrom, to: rangeTo } of visibleRanges) {
    tree.iterate({
      from: rangeFrom,
      to: rangeTo,
      enter(nodeRef) {
        const { name, from, to, node } = nodeRef
        const nodeKey = `${name}:${from}:${to}`
        if (seenNodes.has(nodeKey)) {
          if (name === 'FencedCode' && !isCursorInRange(state, from, to)) return false
          return
        }
        seenNodes.add(nodeKey)

        if (name.startsWith('ATXHeading')) {
          const level = Number(name.slice(10))
          if (level >= 1 && level <= 6) {
            const firstLine = Math.max(state.doc.lineAt(from).number, visibleFirstLine)
            const lastLine = Math.min(state.doc.lineAt(to).number, visibleLastLine)
            for (let n = firstLine; n <= lastLine; n++) {
              ranges.push(Decoration.line({ class: `cm-lp-heading cm-lp-h${level}` }).range(state.doc.line(n).from))
            }
            const mark = node.getChild('HeaderMark')
            if (mark) {
              const active = isCursorOnLine(state, from, to)
              const trail = state.sliceDoc(mark.to, mark.to + 1) === ' ' ? 1 : 0
              addHideOrSyntax(mark.from, mark.to + trail, active)
            }
          }
          return
        }

        if (name === 'Blockquote') {
          const firstLine = Math.max(state.doc.lineAt(from).number, visibleFirstLine)
          const lastLine = Math.min(state.doc.lineAt(to).number, visibleLastLine)
          for (let n = firstLine; n <= lastLine; n++) {
            ranges.push(Decoration.line({ class: 'cm-lp-blockquote' }).range(state.doc.line(n).from))
          }
          return
        }

        if (name === 'QuoteMark') {
          const active = isCursorOnLine(state, from, to)
          const trail = state.sliceDoc(to, to + 1) === ' ' ? 1 : 0
          addHideOrSyntax(from, to + trail, active)
          return
        }

        if (name === 'HorizontalRule') {
          const active = isCursorOnLine(state, from, to)
          ranges.push(Decoration.line({ class: 'cm-lp-hr' }).range(state.doc.lineAt(from).from))
          addHideOrSyntax(from, to, active)
          return false
        }

        if (name === 'FencedCode') {
          const openLine = state.doc.lineAt(from)
          const closeLine = state.doc.lineAt(to)
          const closeMark = node.getChildren('CodeMark').find((mark) => state.doc.lineAt(mark.from).number > openLine.number)
          const hasClosingFence = closeMark !== undefined
          const firstVisible = Math.max(openLine.number, visibleFirstLine)
          const lastVisible = Math.min(closeLine.number, visibleLastLine)
          for (let n = firstVisible; n <= lastVisible; n++) {
            const lineFrom = state.doc.line(n).from
            const cls = [
              'cm-lp-codeblock',
              n === openLine.number ? 'cm-lp-codeblock-start' : '',
              n === closeLine.number ? 'cm-lp-codeblock-end' : '',
            ].filter(Boolean).join(' ')
            ranges.push(Decoration.line({ class: cls }).range(lineFrom))
          }

          const active = isCursorInRange(state, from, to)
          if (!active) {
            const infoNode = node.getChild('CodeInfo')
            const lang = infoNode ? state.sliceDoc(infoNode.from, infoNode.to).trim() : ''
            const bodyStart = openLine.to < to ? openLine.to + 1 : openLine.to
            const bodyEnd = hasClosingFence ? (closeLine.from > bodyStart ? closeLine.from - 1 : bodyStart) : to
            const codeBody = bodyEnd > bodyStart ? state.sliceDoc(bodyStart, bodyEnd) : ''
            if (openLine.number >= visibleFirstLine && openLine.number <= visibleLastLine) {
              ranges.push(
                Decoration.replace({ widget: new CodeHeaderWidget(lang, codeBody) }).range(openLine.from, openLine.to),
              )
            }
            if (hasClosingFence && closeLine.number >= visibleFirstLine && closeLine.number <= visibleLastLine) {
              ranges.push(Decoration.line({ class: 'cm-lp-codeblock-end-hidden' }).range(closeLine.from))
              ranges.push(HIDE_DECO.range(closeLine.from, closeLine.to))
            }
            return false
          }
          for (const mark of node.getChildren('CodeMark')) {
            ranges.push(Decoration.mark({ class: 'cm-lp-syntax' }).range(mark.from, mark.to))
          }
          if (node.getChild('CodeInfo')) {
            const info = node.getChild('CodeInfo')!
            ranges.push(Decoration.mark({ class: 'cm-lp-syntax' }).range(info.from, info.to))
          }
          return
        }

        if (name === 'StrongEmphasis' || name === 'Emphasis' || name === 'Strikethrough') {
          const active = isCursorInRange(state, from, to)
          const markName = name === 'Strikethrough' ? 'StrikethroughMark' : 'EmphasisMark'
          const cls = name === 'StrongEmphasis' ? 'cm-lp-strong' : name === 'Emphasis' ? 'cm-lp-em' : 'cm-lp-strike'
          ranges.push(Decoration.mark({ class: cls }).range(from, to))
          for (const mark of node.getChildren(markName)) {
            addHideOrSyntax(mark.from, mark.to, active)
          }
          return
        }

        if (name === 'InlineCode') {
          const active = isCursorInRange(state, from, to)
          ranges.push(Decoration.mark({ class: 'cm-lp-inline-code' }).range(from, to))
          for (const mark of node.getChildren('CodeMark')) {
            addHideOrSyntax(mark.from, mark.to, active)
          }
          return
        }

        if (name === 'Escape') {
          const active = isCursorInRange(state, from, to)
          addHideOrSyntax(from, from + 1, active)
          return
        }

        if (name === 'Link') {
          const marks = node.getChildren('LinkMark')
          if (marks.length < 3) return
          const active = isCursorInRange(state, from, to)
          const href = extractLinkHref(state, node)
          const labelFrom = marks[0].to
          const labelTo = marks[1].from
          if (labelFrom < labelTo) {
            ranges.push(
              Decoration.mark({
                class: 'cm-lp-link',
                attributes: {
                  'data-lp-href': href,
                  title: href ? `${href} (Ctrl+Click to open)` : 'Ctrl+Click to open',
                },
              }).range(labelFrom, labelTo),
            )
          }
          addHideOrSyntax(marks[0].from, marks[0].to, active)
          addHideOrSyntax(marks[1].from, to, active)
          return
        }

        if (name === 'Image') {
          const parsed = parseImageSyntax(state.sliceDoc(from, to))
          if (!parsed || !options.resolveImageSrc(parsed.src)) return
          if (!isCursorOnLine(state, from, to)) {
            ranges.push(HIDE_DECO.range(from, to))
            return false
          }
          ranges.push(Decoration.mark({ class: 'cm-lp-syntax' }).range(from, to))
          return false
        }

        if (name === 'ListMark') {
          const parent = node.parent
          const raw = state.sliceDoc(from, to)
          if (!/^[-+*]$/.test(raw)) return
          const hasTaskSibling = parent?.name === 'ListItem' && parent.getChild('Task') !== null
          if (hasTaskSibling) {
            if (!isCursorOnLine(state, from, to)) {
              const trail = state.sliceDoc(to, to + 1) === ' ' ? 1 : 0
              ranges.push(HIDE_DECO.range(from, to + trail))
            }
            return
          }
          if (!isCursorInRange(state, from, to)) {
            ranges.push(Decoration.replace({ widget: new BulletWidget() }).range(from, to))
          }
          return
        }

        if (name === 'TaskMarker') {
          const markerText = state.sliceDoc(from, to)
          const checked = /^\[[xX]\]$/.test(markerText)
          if (checked) {
            ranges.push(Decoration.line({ class: 'cm-lp-task-done' }).range(state.doc.lineAt(from).from))
          }
          if (!isCursorInRange(state, from, to)) {
            ranges.push(Decoration.replace({ widget: new TaskCheckboxWidget(checked, from) }).range(from, to))
          } else {
            ranges.push(Decoration.mark({ class: 'cm-lp-syntax' }).range(from, to))
          }
        }
      },
    })
  }

  supplementMidTypingEmphasis(state, tree, visibleRanges, ranges)
  return Decoration.set(ranges, true)
}

function buildImageBlocks(state: EditorView['state'], options: LivePreviewOptions): DecorationSet {
  const ranges: Range<Decoration>[] = []
  const tree = ensureSyntaxTree(state, state.doc.length, 120) ?? syntaxTree(state)
  tree.iterate({
    enter(nodeRef) {
      if (nodeRef.name !== 'Image') return
      const parsed = parseImageSyntax(state.sliceDoc(nodeRef.from, nodeRef.to))
      if (!parsed) return
      const resolved = options.resolveImageSrc(parsed.src)
      if (!resolved) return
      const line = state.doc.lineAt(nodeRef.from)
      ranges.push(
        Decoration.widget({
          widget: new ImageWidget(resolved, parsed.alt),
          block: true,
          side: 1,
        }).range(line.to),
      )
    },
  })
  return Decoration.set(ranges, true)
}

function changeAffectsImages(tr: Transaction, existing: DecorationSet): boolean {
  let affected = false
  tr.changes.iterChanges((fromA, toA) => {
    if (affected) return
    existing.between(fromA, toA, () => {
      affected = true
      return false
    })
  })
  if (affected) return true
  tr.changes.iterChanges((_fromA, _toA, fromB, toB) => {
    if (affected) return
    const startLine = tr.state.doc.lineAt(fromB)
    const endLine = toB > startLine.to ? tr.state.doc.lineAt(toB) : startLine
    for (let n = startLine.number; n <= endLine.number; n++) {
      if (tr.state.doc.line(n).text.includes('![')) {
        affected = true
        break
      }
    }
  })
  return affected
}

export function createLivePreviewExtensions(options: LivePreviewOptions): Extension[] {
  const inlinePlugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet

      constructor(view: EditorView) {
        this.decorations = buildInlineDecorations(view, options)
      }

      update(update: ViewUpdate) {
        if (update.transactions.some((tr) => tr.isUserEvent('input.type.compose'))) {
          if (update.docChanged) this.decorations = this.decorations.map(update.changes)
          return
        }
        if (update.state.field(previewFrozenField, false)) {
          if (update.docChanged) this.decorations = this.decorations.map(update.changes)
          return
        }
        const treeGrew = update.transactions.some((tr) => tr.effects.some((e) => e.is(treeGrowthEffect)))
        const unfroze =
          update.startState.field(previewFrozenField, false) && !update.state.field(previewFrozenField, false)
        if (update.docChanged || update.selectionSet || update.focusChanged || update.viewportChanged || treeGrew || unfroze) {
          this.decorations = buildInlineDecorations(update.view, options)
        }
      }
    },
    { decorations: (plugin) => plugin.decorations },
  )

  const imageBlocksField = StateField.define<DecorationSet>({
    create: (state) => buildImageBlocks(state, options),
    update(deco, tr) {
      if (tr.effects.some((e) => e.is(treeGrowthEffect))) return buildImageBlocks(tr.state, options)
      if (!tr.docChanged) return deco
      const mapped = deco.map(tr.changes)
      if (!changeAffectsImages(tr, deco)) return mapped
      return buildImageBlocks(tr.state, options)
    },
    provide: (field) => EditorView.decorations.from(field),
  })

  const linkClickHandlers = EditorView.domEventHandlers({
    mousedown(event) {
      if (!(event.target instanceof Element)) return false
      const linkEl = event.target.closest<HTMLElement>('.cm-lp-link')
      if (!linkEl) return false
      if ((event.ctrlKey || event.metaKey) && event.button === 0) {
        event.preventDefault()
        return true
      }
      if (event.button === 1) {
        event.preventDefault()
        return true
      }
      return false
    },
    click(event) {
      if (!(event.target instanceof Element)) return false
      const linkEl = event.target.closest<HTMLElement>('.cm-lp-link')
      if (!linkEl) return false
      if (!(event.ctrlKey || event.metaKey) || event.button !== 0) return false
      const href = linkEl.getAttribute('data-lp-href') ?? ''
      if (!href) return false
      event.preventDefault()
      options.onOpenLink(href, { newTab: event.shiftKey })
      return true
    },
    auxclick(event) {
      if (event.button !== 1 || !(event.target instanceof Element)) return false
      const linkEl = event.target.closest<HTMLElement>('.cm-lp-link')
      if (!linkEl) return false
      const href = linkEl.getAttribute('data-lp-href') ?? ''
      if (!href) return false
      event.preventDefault()
      options.onOpenLink(href, { newTab: true })
      return true
    },
  })

  return [
    previewFrozenField,
    freezeMousePlugin,
    treeProgressPlugin,
    inlinePlugin,
    imageBlocksField,
    linkClickHandlers,
  ]
}
