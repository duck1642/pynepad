import { invertedEffects } from '@codemirror/commands'
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import {
  EditorSelection,
  EditorState,
  StateEffect,
  StateField,
  Transaction,
  type Extension,
  type Range,
  type Text,
} from '@codemirror/state'
import {
  Decoration,
  EditorView,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view'
import type { SyntaxNode, Tree } from '@lezer/common'
import {
  DEFAULT_HIGHLIGHT_COLORS,
  buildHighlightColorMap,
  parseHighlightBody,
  type HighlightColor,
} from './highlightSyntax'
import { isPdfAttachmentPath } from '../app/attachments'
import { localMediaKind } from '../app/media'
import { isMarkdownNoteEmbedPath, type MarkdownNoteEmbedData } from '../app/markdownNoteEmbeds'
import { isSupportedTextEmbedPath } from '../app/textEmbeds'
import type { TextEmbedViewData } from './textEmbedView'
import {
  extractFrontmatterPrefix,
  frontmatterWrappedField,
  liveFrontmatterField,
} from './frontmatterLive'
import {
  BulletWidget,
  AttachmentLinkWidget,
  CodeBlockWidget,
  CodeHeaderWidget,
  ImageWidget,
  MediaWidget,
  MarkdownNoteEmbedWidget,
  TextEmbedWidget,
  TaskCheckboxWidget,
  enterEmptyFenceEffect,
  toggleCodeWrapEffect,
} from './livePreviewWidgets'
import {
  buildTableBlocks,
  changeAffectsTables,
} from './livePreviewTables'
export { extractFrontmatterPrefix }

export type LivePreviewOptions = {
  resolveImageSrc: (src: string) => string | null
  onOpenLink: (href: string, options: { newTab: boolean }) => void
  notePath: string
  loadTextEmbed: (src: string, label: string, notePath: string) => Promise<TextEmbedViewData>
  onOpenTextFile: (path: string) => void | Promise<void>
  loadMarkdownNoteEmbed: (src: string, label: string, notePath: string) => Promise<MarkdownNoteEmbedData>
  renderMarkdownNoteEmbed: (data: MarkdownNoteEmbedData) => HTMLElement
  onMarkdownNoteEmbedMounted: (node: HTMLElement) => void | (() => void)
  getMediaUrl?: () => string
  getHighlightColors?: () => HighlightColor[]
  isLinkUnresolved?: (href: string) => boolean
  onHighlightCode?: (codeEl: HTMLElement, lang: string) => void
}

const HIDE_DECO = Decoration.replace({})
const taskTypingLineDeco = Decoration.line({ class: 'cm-lp-task-typing' })

function isTaskTypingLine(text: string): boolean {
  return /^[ \t]*[-+*][ \t]+\[[^\]]*\]?[ \t]*$/.test(text)
}
const FREEZE_RELEASE_MS = 100
const TREE_TICK_BUDGET_MS = 30
const TREE_GROWTH_THRESHOLD = 8192

const INITIAL_BLOCK_PARSE_TARGET = 24_000
const INITIAL_BLOCK_PARSE_BUDGET_MS = 25

const setFrozenEffect = StateEffect.define<boolean>()
const treeGrowthEffect = StateEffect.define<null>()
export const refreshImagesEffect = StateEffect.define<null>()
export const refreshHighlightsEffect = StateEffect.define<null>()
export const refreshLinksEffect = StateEffect.define<null>()

function getFrontmatterBlockTo(state: EditorView['state']): number {
  const info = state.field(liveFrontmatterField, false)?.info
  return info && info.kind !== 'none' ? info.blockTo : 0
}

const wrappedCodeBlocksField = StateField.define<Set<number>>({
  create: () => new Set<number>(),
  update(wrapped, tr) {
    let next = wrapped
    if (tr.docChanged && wrapped.size > 0) {
      const mapped = new Set<number>()
      for (const pos of wrapped) mapped.add(tr.changes.mapPos(pos, 1))
      next = mapped
    }
    for (const effect of tr.effects) {
      if (effect.is(toggleCodeWrapEffect)) {
        const updated = new Set(next)
        if (updated.has(effect.value)) updated.delete(effect.value)
        else updated.add(effect.value)
        next = updated
      }
    }
    return next
  },
})

type EmptyFenceInsertTarget = { openLineTo: number; closeLineFrom: number }

const setRedoCaretEffect = StateEffect.define<number | null>()

const emptyFenceInsertField = StateField.define<EmptyFenceInsertTarget | null>({
  create: () => null,
  update(target, tr) {
    for (const effect of tr.effects) {
      if (effect.is(enterEmptyFenceEffect)) return effect.value
    }
    if (!target) return null
    if (tr.docChanged) return null
    if (tr.selection) {
      const sel = tr.state.selection.main
      if (!sel.empty || sel.anchor !== target.closeLineFrom) return null
    }
    return target
  },
})

const pendingRedoCaretField = StateField.define<number | null>({
  create: () => null,
  update(pos, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setRedoCaretEffect)) return effect.value
    }
    if (pos !== null && (tr.docChanged || tr.selection)) return null
    return pos
  },
})

const emptyFenceInvertedEffects = invertedEffects.of((tr) => {
  if (!tr.docChanged) return []
  const prev = tr.startState.field(emptyFenceInsertField, false) ?? null
  const next = tr.state.field(emptyFenceInsertField, false) ?? null
  if (!prev && !next) return []
  if (prev && next && prev.openLineTo === next.openLineTo && prev.closeLineFrom === next.closeLineFrom) return []
  const effects: StateEffect<unknown>[] = [enterEmptyFenceEffect.of(prev)]
  if (tr.isUserEvent('undo') && !prev && next && tr.startState.selection.main.empty) {
    const prevAnchor = tr.startState.selection.main.anchor
    if (prevAnchor >= next.closeLineFrom && prevAnchor < tr.startState.doc.length) {
      effects.push(setRedoCaretEffect.of(prevAnchor))
    }
  }
  return effects
})

const emptyFenceRedoCaretPlugin = ViewPlugin.fromClass(
  class {
    update(update: ViewUpdate) {
      const target = update.state.field(pendingRedoCaretField, false)
      if (target === null || target === undefined) return
      const view = update.view
      queueMicrotask(() => {
        if (!view.dom.isConnected) return
        const pending = view.state.field(pendingRedoCaretField, false)
        if (pending !== target) return
        const clamped = Math.max(0, Math.min(view.state.doc.length, pending))
        view.dispatch({
          selection: EditorSelection.cursor(clamped),
          effects: setRedoCaretEffect.of(null),
          annotations: Transaction.addToHistory.of(false),
          scrollIntoView: true,
        })
      })
    }
  },
)

const emptyFenceTransactionFilter = EditorState.transactionFilter.of((tr) => {
  const target = tr.startState.field(emptyFenceInsertField, false)
  if (!target || !tr.docChanged) return tr
  if (!tr.isUserEvent('input') || tr.isUserEvent('input.type.compose')) return tr
  const sel = tr.startState.selection.main
  if (!sel.empty || sel.anchor !== target.closeLineFrom) return tr
  let count = 0
  let fromA = -1
  let toA = -1
  let inserted = ''
  tr.changes.iterChanges((changeFrom, changeTo, _fromB, _toB, text) => {
    count++
    fromA = changeFrom
    toA = changeTo
    inserted = text.toString()
  })
  if (count !== 1 || fromA !== target.closeLineFrom || toA !== target.closeLineFrom || !inserted) return tr
  if (inserted === '\n') {
    return {
      changes: { from: target.closeLineFrom, to: target.closeLineFrom, insert: '\n' },
      selection: EditorSelection.cursor(target.closeLineFrom),
      effects: enterEmptyFenceEffect.of(null),
      userEvent: tr.annotation(Transaction.userEvent),
      scrollIntoView: true,
    }
  }
  const needsNewline = !inserted.endsWith('\n')
  const caretOffset = needsNewline ? inserted.length : inserted.length - 1
  return {
    changes: {
      from: target.closeLineFrom,
      to: target.closeLineFrom,
      insert: needsNewline ? `${inserted}\n` : inserted,
    },
    selection: EditorSelection.cursor(target.closeLineFrom + caretOffset),
    effects: enterEmptyFenceEffect.of(null),
    userEvent: tr.annotation(Transaction.userEvent),
    scrollIntoView: true,
  }
})

function getFencedCodeInfo(
  state: EditorView['state'],
  node: SyntaxNode,
  from: number,
  to: number,
) {
  const openLine = state.doc.lineAt(from)
  const closeLine = state.doc.lineAt(to)
  const closeMark = node.getChildren('CodeMark').find((mark) => state.doc.lineAt(mark.from).number > openLine.number)
  const hasClosingFence = closeMark !== undefined
  const infoNode = node.getChild('CodeInfo')
  const lang = infoNode ? state.sliceDoc(infoNode.from, infoNode.to).trim() : ''
  const bodyStart = openLine.to < to ? openLine.to + 1 : openLine.to
  const bodyEnd = hasClosingFence ? (closeLine.from > bodyStart ? closeLine.from - 1 : bodyStart) : to
  const codeBody = bodyEnd > bodyStart ? state.sliceDoc(bodyStart, bodyEnd) : ''
  const hasBody = hasClosingFence
    ? closeLine.number > openLine.number + 1
    : openLine.to < to
  const bodyLineFrom = hasBody ? openLine.number + 1 : openLine.number
  const bodyLineCount = hasBody
    ? Math.max(1, (hasClosingFence ? closeLine.number - 1 : closeLine.number) - bodyLineFrom + 1)
    : 0
  return {
    openLine,
    closeLine,
    hasClosingFence,
    lang,
    bodyStart,
    bodyEnd,
    codeBody,
    bodyLineFrom,
    bodyLineCount,
  }
}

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

const freezeMousePlugin = ViewPlugin.fromClass(
  class {
    private releaseTimer: number | null = null

    private readonly onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0 || this.view.state.readOnly) return
      const target = event.target
      if (!(target instanceof Node) || !this.view.contentDOM.contains(target)) return
      if (target instanceof Element && target.closest('.cm-lp-checkbox, .cm-lp-codeblock-frame, .cm-lp-code-copy, .cm-lp-code-wrap, .cm-lp-table-block, .cm-lp-fm-frame, .cm-lp-fm-header-shell, .cm-lp-fm-line, .cm-lp-fm-invalid-banner, .cm-lp-attachment-link, .cm-lp-text-embed, .cm-lp-note-embed, .cm-lp-link:not(.cm-lp-link-editing)')) return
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
  const match = /^!\[([^\]]*)\]\(\s*(?:<([^<>]+)>|([^\s<)"][^\s)"]*))(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)$/.exec(raw)
  if (!match) return null
  return { alt: match[1] ?? '', src: match[2] ?? match[3] ?? '' }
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
  fmBlockTo: number,
): void {
  const seenLines = new Set<number>()
  for (const sel of state.selection.ranges) {
    if (fmBlockTo > 0 && sel.head <= fmBlockTo) continue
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
  const fmBlockTo = getFrontmatterBlockTo(state)
  const activeTaskTypingLines = new Set<number>()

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
        if (fmBlockTo > 0) {
          if (to <= fmBlockTo) return false
          if (from < fmBlockTo && name !== 'Document') return false
        }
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

        if (name === 'SetextHeading1' || name === 'SetextHeading2') {
          const level = name === 'SetextHeading1' ? 1 : 2
          const firstLine = Math.max(state.doc.lineAt(from).number, visibleFirstLine)
          const lastLine = Math.min(state.doc.lineAt(to).number, visibleLastLine)
          for (let n = firstLine; n <= lastLine; n++) {
            ranges.push(Decoration.line({ class: `cm-lp-heading cm-lp-h${level}` }).range(state.doc.line(n).from))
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
          if (!active) ranges.push(Decoration.line({ class: 'cm-lp-hr' }).range(state.doc.lineAt(from).from))
          addHideOrSyntax(from, to, active)
          return false
        }

        if (name === 'Table') {
          return false
        }

        if (name === 'FencedCode') {
          const fence = getFencedCodeInfo(state, node, from, to)
          const { openLine, closeLine, hasClosingFence } = fence
          const wrapped = state.field(wrappedCodeBlocksField, false)?.has(from) ?? false
          const firstVisible = Math.max(openLine.number, visibleFirstLine)
          const lastVisible = Math.min(closeLine.number, visibleLastLine)
          const active = isCursorInRange(state, from, to)
          const isTopLevel = !node.parent || node.parent.name === 'Document'
          if (!active && !wrapped && isTopLevel) {
            return false
          }
          for (let n = firstVisible; n <= lastVisible; n++) {
            const lineFrom = state.doc.line(n).from
            const cls = [
              'cm-lp-codeblock',
              wrapped ? 'cm-lp-codeblock-wrapped' : '',
              n === openLine.number ? 'cm-lp-codeblock-start' : '',
              n === closeLine.number ? 'cm-lp-codeblock-end' : '',
            ].filter(Boolean).join(' ')
            ranges.push(Decoration.line({ class: cls }).range(lineFrom))
          }

          if (!active) {
            if (openLine.number >= visibleFirstLine && openLine.number <= visibleLastLine) {
              ranges.push(
                Decoration.replace({ widget: new CodeHeaderWidget(fence.lang, fence.codeBody, from, wrapped) }).range(openLine.from, openLine.to),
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

        if (name === 'StrongEmphasis' || name === 'Emphasis' || name === 'Strikethrough' || name === 'PyneHighlight') {
          const active = isCursorInRange(state, from, to)
          const markName = name === 'PyneHighlight' ? 'PyneHighlightMark' : name === 'Strikethrough' ? 'StrikethroughMark' : 'EmphasisMark'
          if (name === 'PyneHighlight') {
            const colorMap = buildHighlightColorMap(options.getHighlightColors?.() ?? DEFAULT_HIGHLIGHT_COLORS)
            // Skip nested PyneHighlight nodes inside an already valid highlight so decorations don't double-apply.
            let ancestor = node.parent
            while (ancestor) {
              if (ancestor.name === 'PyneHighlight') {
                const ancestorBody = state.sliceDoc(ancestor.from + 2, ancestor.to - 2)
                if (parseHighlightBody(ancestorBody, colorMap)) return
              }
              ancestor = ancestor.parent
            }
            const body = state.sliceDoc(from + 2, to - 2)
            const parsed = parseHighlightBody(body, colorMap)
            if (!parsed) return
            const contentFrom = from + 2 + parsed.prefixLength
            const contentTo = to - 2
            if (active) {
              // Keep active highlight delimiters and color prefix legible outside the tinted backing.
              if (contentFrom > from) {
                ranges.push(Decoration.mark({ class: 'cm-lp-syntax cm-lp-highlight-syntax' }).range(from, contentFrom))
              }
              if (contentFrom < contentTo) {
                ranges.push(Decoration.mark({
                  class: 'cm-lp-highlight',
                  attributes: { style: `--hl-color: ${parsed.hex}` },
                }).range(contentFrom, contentTo))
              }
              if (contentTo < to) {
                ranges.push(Decoration.mark({ class: 'cm-lp-syntax cm-lp-highlight-syntax' }).range(contentTo, to))
              }
              return
            }
            ranges.push(Decoration.mark({
              class: 'cm-lp-highlight',
              attributes: { style: `--hl-color: ${parsed.hex}` },
            }).range(from, to))
            if (parsed.prefixLength > 0) {
              addHideOrSyntax(from + 2, from + 2 + parsed.prefixLength, false)
            }
            for (const mark of node.getChildren(markName)) {
              addHideOrSyntax(mark.from, mark.to, false)
            }
            return
          } else {
            const cls = name === 'StrongEmphasis' ? 'cm-lp-strong' : name === 'Emphasis' ? 'cm-lp-em' : 'cm-lp-strike'
            ranges.push(Decoration.mark({ class: cls }).range(from, to))
          }
          for (const mark of node.getChildren(markName)) {
            addHideOrSyntax(mark.from, mark.to, active)
          }
          return
        }

        if (name === 'InlineCode') {
          const active = isCursorInRange(state, from, to)
          const marks = node.getChildren('CodeMark')
          if (marks.length >= 2) {
            const openMark = marks[0]
            const closeMark = marks[marks.length - 1]
            if (openMark.to < closeMark.from) {
              // Keep backticks outside the pill so partial selections never leave a dark trailing cap inside its border.
              addHideOrSyntax(openMark.from, openMark.to, active)
              ranges.push(Decoration.mark({ class: 'cm-lp-inline-code' }).range(openMark.to, closeMark.from))
              addHideOrSyntax(closeMark.from, closeMark.to, active)
              return
            }
          }
          ranges.push(Decoration.mark({ class: 'cm-lp-inline-code' }).range(from, to))
          for (const mark of marks) {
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
            const attributes: Record<string, string> = { 'data-lp-href': href }
            if (href) {
              attributes.title = active ? `${href} (Ctrl+Click to open)` : href
            }
            const isLocal = Boolean(href) && !/^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(href)
            const unresolved = isLocal && Boolean(options.isLinkUnresolved?.(href))
            const classes = [
              'cm-lp-link',
              active ? 'cm-lp-link-editing' : '',
              unresolved ? 'cm-lp-link-unresolved' : '',
            ].filter(Boolean).join(' ')
            ranges.push(
              Decoration.mark({
                class: classes,
                attributes,
              }).range(labelFrom, labelTo),
            )
          }
          addHideOrSyntax(marks[0].from, marks[0].to, active)
          addHideOrSyntax(marks[1].from, to, active)
          return
        }

        if (name === 'Image') {
          const parsed = parseImageSyntax(state.sliceDoc(from, to))
          if (!parsed) return
          const isEmbed = (
            isMarkdownNoteEmbedPath(parsed.src)
            || isSupportedTextEmbedPath(parsed.src)
            || isPdfAttachmentPath(parsed.src)
          )
          if (!isEmbed && !options.resolveImageSrc(parsed.src)) return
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
          if (!/^[-+*]$/.test(raw)) {
            if (/^\d+[.)]$/.test(raw)) {
              ranges.push(Decoration.mark({ class: 'cm-lp-ordered-mark' }).range(from, to))
            }
            return
          }
          const line = state.doc.lineAt(from)
          const taskMarker = parent?.name === 'ListItem' && parent.getChild('Task')?.getChild('TaskMarker')

          if (!taskMarker && isTaskTypingLine(line.text)) {
            activeTaskTypingLines.add(line.number)
            ranges.push(taskTypingLineDeco.range(line.from))
            ranges.push(Decoration.mark({ class: 'cm-lp-syntax' }).range(from, line.to))
            return
          }

          if (taskMarker) {
            const active = isCursorInRange(state, from, taskMarker.to)
            if (active) {
              activeTaskTypingLines.add(line.number)
              ranges.push(taskTypingLineDeco.range(line.from))
              ranges.push(Decoration.mark({ class: 'cm-lp-syntax' }).range(from, taskMarker.to))
            } else {
              const trail = state.sliceDoc(to, to + 1) === ' ' ? 1 : 0
              ranges.push(HIDE_DECO.range(from, to + trail))
            }
            return
          }

          const isEmpty = line.text.slice(to - line.from).trim() === ''
          if (isEmpty && isCursorOnLine(state, line.from, line.to)) {
            ranges.push(Decoration.mark({ class: 'cm-lp-syntax' }).range(from, Math.min(line.to, to + 1)))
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
          const line = state.doc.lineAt(to)
          if (checked) {
            const label = line.text.slice(to - line.from).trim()
            if (label) {
              const start = line.from + line.text.indexOf(label, to - line.from)
              ranges.push(Decoration.mark({ class: 'cm-lp-task-done' }).range(start, start + label.length))
            }
          }
          const parentItem = node.parent?.parent
          const listMark = parentItem?.getChild('ListMark')
          const active = listMark
            ? isCursorInRange(state, listMark.from, to)
            : isCursorInRange(state, from, to)
          if (!active) {
            ranges.push(Decoration.replace({ widget: new TaskCheckboxWidget(checked, from) }).range(from, to))
          } else {
            ranges.push(Decoration.mark({ class: 'cm-lp-syntax' }).range(from, to))
            if (!activeTaskTypingLines.has(line.number)) {
              activeTaskTypingLines.add(line.number)
              ranges.push(taskTypingLineDeco.range(line.from))
            }
          }
        }
      },
    })
  }

  supplementMidTypingEmphasis(state, tree, visibleRanges, ranges, fmBlockTo)
  return Decoration.set(ranges, true)
}

function getBlockSyntaxTree(state: EditorView['state'], fromGrowth: boolean): Tree {
  if (fromGrowth) return syntaxTree(state)
  const target = Math.min(state.doc.length, INITIAL_BLOCK_PARSE_TARGET)
  return ensureSyntaxTree(state, target, INITIAL_BLOCK_PARSE_BUDGET_MS) ?? syntaxTree(state)
}

function buildImageBlocks(state: EditorView['state'], options: LivePreviewOptions, fromGrowth = false): DecorationSet {
  const ranges: Range<Decoration>[] = []
  const fmBlockTo = getFrontmatterBlockTo(state)
  const tree = getBlockSyntaxTree(state, fromGrowth)
  tree.iterate({
    enter(nodeRef) {
      if (nodeRef.name !== 'Image') return
      if (fmBlockTo > 0 && nodeRef.from < fmBlockTo) return false
      const parsed = parseImageSyntax(state.sliceDoc(nodeRef.from, nodeRef.to))
      if (!parsed) return
      const line = state.doc.lineAt(nodeRef.from)
      const mediaKind = localMediaKind(parsed.src)
      let widget: ImageWidget | MediaWidget | TextEmbedWidget | MarkdownNoteEmbedWidget | AttachmentLinkWidget
      if (isMarkdownNoteEmbedPath(parsed.src)) {
        widget = new MarkdownNoteEmbedWidget(
          parsed.src,
          parsed.alt,
          options.notePath,
          () => options.loadMarkdownNoteEmbed(parsed.src, parsed.alt, options.notePath),
          options.renderMarkdownNoteEmbed,
          options.onMarkdownNoteEmbedMounted,
          options.getMediaUrl?.() ?? '',
        )
      } else if (isSupportedTextEmbedPath(parsed.src)) {
        widget = new TextEmbedWidget(
          parsed.src,
          parsed.alt,
          options.notePath,
          () => options.loadTextEmbed(parsed.src, parsed.alt, options.notePath),
          options.onOpenTextFile,
        )
      } else if (isPdfAttachmentPath(parsed.src)) {
        widget = new AttachmentLinkWidget(parsed.src, parsed.alt, (source) => options.onOpenLink(source, { newTab: false }))
      } else {
        const resolved = options.resolveImageSrc(parsed.src)
        if (!resolved) return
        widget = mediaKind
          ? new MediaWidget(resolved, parsed.alt, mediaKind)
          : new ImageWidget(resolved, parsed.alt)
      }
      ranges.push(
        Decoration.widget({
          widget,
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


function buildCodeBlocks(
  state: EditorView['state'],
  tree: Tree,
  fmBlockTo: number,
  options: LivePreviewOptions,
): DecorationSet {
  const ranges: Range<Decoration>[] = []
  const wrapped = state.field(wrappedCodeBlocksField, false)
  tree.iterate({
    enter(nodeRef) {
      const { name, from, to, node } = nodeRef
      if (fmBlockTo > 0) {
        if (to <= fmBlockTo) return false
        if (from < fmBlockTo && name !== 'Document') return false
      }
      if (name !== 'FencedCode') return
      if (node.parent && node.parent.name !== 'Document') return false
      if (wrapped?.has(from)) return false
      if (isCursorInRange(state, from, to)) return false
      const fence = getFencedCodeInfo(state, node, from, to)
      ranges.push(
        Decoration.replace({
          block: true,
          widget: new CodeBlockWidget(
            fence.lang,
            fence.codeBody,
            from,
            fence.bodyStart,
            fence.bodyEnd,
            fence.bodyLineFrom,
            fence.bodyLineCount,
            fence.hasClosingFence,
            options.onHighlightCode,
          ),
        }).range(from, to),
      )
      return false
    },
  })
  return Decoration.set(ranges, true)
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
        const imagesRefreshed = update.transactions.some((tr) => tr.effects.some((e) => e.is(refreshImagesEffect)))
        const highlightsRefreshed = update.transactions.some((tr) => tr.effects.some((e) => e.is(refreshHighlightsEffect)))
        const linksRefreshed = update.transactions.some((tr) => tr.effects.some((e) => e.is(refreshLinksEffect)))
        const wrapToggled = update.transactions.some((tr) => tr.effects.some((e) => e.is(toggleCodeWrapEffect)))
        const unfroze =
          update.startState.field(previewFrozenField, false) && !update.state.field(previewFrozenField, false)
        if (update.docChanged || update.selectionSet || update.focusChanged || update.viewportChanged || treeGrew || imagesRefreshed || highlightsRefreshed || linksRefreshed || wrapToggled || unfroze) {
          this.decorations = buildInlineDecorations(update.view, options)
        }
      }
    },
    { decorations: (plugin) => plugin.decorations },
  )

  const imageBlocksField = StateField.define<DecorationSet>({
    create: (state) => buildImageBlocks(state, options),
    update(deco, tr) {
      if (tr.effects.some((e) => e.is(treeGrowthEffect) || e.is(refreshImagesEffect))) {
        return buildImageBlocks(tr.state, options, tr.effects.some((e) => e.is(treeGrowthEffect)))
      }
      if (!tr.docChanged) return deco
      const mapped = deco.map(tr.changes)
      if (!changeAffectsImages(tr, deco)) return mapped
      return buildImageBlocks(tr.state, options)
    },
    provide: (field) => EditorView.decorations.from(field),
  })

  const tableBlocksField = StateField.define<DecorationSet>({
    create: (state) => buildTableBlocks(state, getBlockSyntaxTree(state, false), getFrontmatterBlockTo(state)),
    update(deco, tr) {
      if (tr.effects.some((e) => e.is(treeGrowthEffect))) return buildTableBlocks(tr.state, getBlockSyntaxTree(tr.state, true), getFrontmatterBlockTo(tr.state))
      if (!tr.docChanged) return deco
      const mapped = deco.map(tr.changes)
      if (!changeAffectsTables(tr, deco)) return mapped
      return buildTableBlocks(tr.state, getBlockSyntaxTree(tr.state, false), getFrontmatterBlockTo(tr.state))
    },
    provide: (field) => EditorView.decorations.from(field),
  })

  const linkClickHandlers = EditorView.domEventHandlers({
    mousedown(event) {
      if (!(event.target instanceof Element)) return false
      const fmLinkEl = event.target.closest<HTMLElement>('.cm-lp-fm-line [data-lp-href], .cm-lp-fm-frame [data-lp-href]')
      if (fmLinkEl) {
        if (event.button === 1 || (event.button === 0 && (event.ctrlKey || event.metaKey))) {
          event.preventDefault()
          return true
        }
        return false
      }
      const linkEl = event.target.closest<HTMLElement>('.cm-lp-link')
      if (!linkEl) return false
      const editing = linkEl.classList.contains('cm-lp-link-editing')
      if (event.button === 1 || (event.button === 0 && (!editing || event.ctrlKey || event.metaKey))) {
        event.preventDefault()
        return true
      }
      return false
    },
    click(event) {
      if (!(event.target instanceof Element)) return false
      const fmLinkEl = event.target.closest<HTMLElement>('.cm-lp-fm-line [data-lp-href], .cm-lp-fm-frame [data-lp-href]')
      if (fmLinkEl) {
        if (event.button !== 0 || (!event.ctrlKey && !event.metaKey)) return false
        const href = fmLinkEl.getAttribute('data-lp-href') ?? ''
        if (!href) return false
        event.preventDefault()
        options.onOpenLink(href, { newTab: true })
        return true
      }
      const linkEl = event.target.closest<HTMLElement>('.cm-lp-link')
      if (!linkEl || event.button !== 0) return false
      const editing = linkEl.classList.contains('cm-lp-link-editing')
      if (editing && !event.ctrlKey && !event.metaKey) return false
      const href = linkEl.getAttribute('data-lp-href') ?? ''
      if (!href) return false
      event.preventDefault()
      options.onOpenLink(href, { newTab: event.ctrlKey || event.metaKey || event.shiftKey })
      return true
    },
    auxclick(event) {
      if (event.button !== 1 || !(event.target instanceof Element)) return false
      const fmLinkEl = event.target.closest<HTMLElement>('.cm-lp-fm-line [data-lp-href], .cm-lp-fm-frame [data-lp-href]')
      if (fmLinkEl) {
        const href = fmLinkEl.getAttribute('data-lp-href') ?? ''
        if (!href) return false
        event.preventDefault()
        options.onOpenLink(href, { newTab: true })
        return true
      }
      const linkEl = event.target.closest<HTMLElement>('.cm-lp-link')
      if (!linkEl) return false
      const href = linkEl.getAttribute('data-lp-href') ?? ''
      if (!href) return false
      event.preventDefault()
      options.onOpenLink(href, { newTab: true })
      return true
    },
  })

  const codeBlocksField = StateField.define<DecorationSet>({
    create: (state) => buildCodeBlocks(state, getBlockSyntaxTree(state, false), getFrontmatterBlockTo(state), options),
    update(deco, tr) {
      if (tr.state.field(previewFrozenField, false)) {
        return tr.docChanged ? deco.map(tr.changes) : deco
      }
      const treeGrew = tr.effects.some((e) => e.is(treeGrowthEffect))
      const wrapToggled = tr.effects.some((e) => e.is(toggleCodeWrapEffect))
      const unfroze = tr.startState.field(previewFrozenField, false) && !tr.state.field(previewFrozenField, false)
      if (tr.docChanged || tr.selection || treeGrew || wrapToggled || unfroze) {
        return buildCodeBlocks(tr.state, getBlockSyntaxTree(tr.state, treeGrew), getFrontmatterBlockTo(tr.state), options)
      }
      return deco
    },
    provide: (field) => EditorView.decorations.from(field),
  })

  return [
    previewFrozenField,
    wrappedCodeBlocksField,
    emptyFenceInsertField,
    pendingRedoCaretField,
    emptyFenceInvertedEffects,
    emptyFenceRedoCaretPlugin,
    emptyFenceTransactionFilter,
    freezeMousePlugin,
    treeProgressPlugin,
    frontmatterWrappedField,
    liveFrontmatterField,
    inlinePlugin,
    imageBlocksField,
    tableBlocksField,
    codeBlocksField,
    linkClickHandlers,
  ]
}
