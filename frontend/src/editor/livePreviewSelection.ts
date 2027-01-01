import { syntaxTree } from '@codemirror/language'
import { CharCategory, EditorSelection, Transaction, type EditorState, type Text } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import type { SyntaxNode } from '@lezer/common'
import { isCursorInRange, isCursorOnLine } from './livePreviewShared'
import { isReadMode } from './readModeState'

const INLINE_PASSIVE_NODES = new Set([
  'StrongEmphasis',
  'Emphasis',
  'Strikethrough',
  'PyneHighlight',
  'InlineCode',
])

const DOUBLE_CLICK_MAX_MS = 650
const DOUBLE_CLICK_MAX_DIST_PX = 8
const INTERACTIVE_SKIP_SELECTOR = '.cm-lp-link, .cm-lp-codeblock-frame, .cm-lp-fm-frame, .cm-lp-table-frame, .cm-lp-checkbox'

interface PassiveHit {
  nodeKeys: Set<string>
  headingLines: Set<number>
  contentFrom: number
  contentTo: number
}

interface ClickSnapshot {
  time: number
  x: number
  y: number
  pos: number
  doc: Text
  contentFrom: number
  contentTo: number
}

interface ActiveGesture {
  suppressKeys: Set<string>
  suppressHeadingLines: Set<number>
}

interface PointerController {
  gesture: ActiveGesture | null
  lastClick: ClickSnapshot | null
  cleanupWindowListeners: (() => void) | null
}

const controllers = new WeakMap<EditorView, PointerController>()
let refreshEffectFactory: (() => { is: (e: unknown) => boolean }) | null = null

export function setRefreshEffectFactory(factory: () => unknown): void {
  refreshEffectFactory = factory as () => { is: (e: unknown) => boolean }
}

function getInlineContentSpan(state: EditorState, node: SyntaxNode): { from: number; to: number } {
  if (node.name === 'StrongEmphasis' || node.name === 'Emphasis' || node.name === 'Strikethrough') {
    const marks = node.getChildren('EmphasisMark').concat(node.getChildren('StrikethroughMark'))
    if (marks.length >= 2) {
      const open = marks.reduce((a, b) => (a.from < b.from ? a : b))
      const close = marks.reduce((a, b) => (a.to > b.to ? a : b))
      if (open.to <= close.from) return { from: open.to, to: close.from }
    }
  } else if (node.name === 'PyneHighlight') {
    const from = Math.min(node.to, node.from + 2)
    const to = Math.max(from, node.to - 2)
    const body = state.sliceDoc(from, to)
    const pipeIdx = body.indexOf('|')
    if (pipeIdx > 0 && pipeIdx <= 24 && /^[a-zA-Z0-9#_-]+$/.test(body.slice(0, pipeIdx))) {
      return { from: from + pipeIdx + 1, to }
    }
    return { from, to }
  } else if (node.name === 'InlineCode') {
    const marks = node.getChildren('CodeMark')
    if (marks.length >= 2) {
      const open = marks[0]
      const close = marks[marks.length - 1]
      if (open.to <= close.from) return { from: open.to, to: close.from }
    }
  }
  return { from: node.from, to: node.to }
}

function findPassiveHitAtPos(state: EditorState, pos: number): PassiveHit | null {
  const tree = syntaxTree(state)
  const nodeKeys = new Set<string>()
  const headingLines = new Set<number>()
  let contentFrom = 0
  let contentTo = state.doc.length
  let hasContentBounds = false

  for (const bias of [-1, 1] as const) {
    let cur: SyntaxNode | null = tree.resolveInner(pos, bias)
    while (cur) {
      if (INLINE_PASSIVE_NODES.has(cur.name)) {
        if (!isCursorInRange(state, cur.from, cur.to)) {
          nodeKeys.add(`${cur.name}:${cur.from}:${cur.to}`)
          const span = getInlineContentSpan(state, cur)
          if (!hasContentBounds || (span.from >= contentFrom && span.to <= contentTo)) {
            contentFrom = span.from
            contentTo = span.to
            hasContentBounds = true
          }
        }
      } else if (cur.name.startsWith('ATXHeading')) {
        const mark = cur.getChild('HeaderMark')
        if (mark && !isCursorOnLine(state, cur.from, cur.to)) {
          const line = state.doc.lineAt(cur.from)
          headingLines.add(line.number)
          const trail = state.sliceDoc(mark.to, mark.to + 1) === ' ' ? 1 : 0
          if (!hasContentBounds) {
            contentFrom = Math.min(line.to, mark.to + trail)
            contentTo = line.to
            hasContentBounds = true
          }
        }
      }
      cur = cur.parent
    }
  }

  if (nodeKeys.size === 0 && headingLines.size === 0) return null
  return { nodeKeys, headingLines, contentFrom, contentTo }
}

function findWordInContent(state: EditorState, pos: number, contentFrom: number, contentTo: number): { from: number; to: number } | null {
  if (contentFrom >= contentTo) return null
  const clamped = Math.max(contentFrom, Math.min(contentTo, pos))
  const word = state.wordAt(clamped)
  if (word && word.from < word.to) {
    const from = Math.max(contentFrom, word.from)
    const to = Math.min(contentTo, word.to)
    if (from < to) {
      const slice = state.sliceDoc(from, to)
      if (!/^[#=*`~_]+$/.test(slice)) return { from, to }
    }
  }

  const categorize = state.charCategorizer(clamped)
  const line = state.doc.lineAt(clamped)
  const lineStart = Math.max(line.from, contentFrom)
  const lineEnd = Math.min(line.to, contentTo)
  if (lineStart >= lineEnd) return null
  const text = state.sliceDoc(lineStart, lineEnd)
  let offset = Math.max(0, Math.min(text.length - 1, clamped - lineStart))
  if (categorize(text[offset]) !== CharCategory.Word && offset > 0 && categorize(text[offset - 1]) === CharCategory.Word) {
    offset -= 1
  }
  if (categorize(text[offset]) !== CharCategory.Word) return null
  let start = offset
  let end = offset + 1
  while (start > 0 && categorize(text[start - 1]) === CharCategory.Word) start--
  while (end < text.length && categorize(text[end]) === CharCategory.Word) end++
  return { from: lineStart + start, to: lineStart + end }
}

function triggerRefresh(view: EditorView): void {
  if (!view.dom.isConnected || !refreshEffectFactory) return
  view.dispatch({
    effects: [refreshEffectFactory() as never],
    annotations: Transaction.addToHistory.of(false),
  })
}

function endGesture(view: EditorView, controller: PointerController): void {
  const hadGesture = controller.gesture !== null
  controller.gesture = null
  if (controller.cleanupWindowListeners) {
    controller.cleanupWindowListeners()
    controller.cleanupWindowListeners = null
  }
  if (hadGesture) triggerRefresh(view)
}

export function ensurePointerGestureController(view: EditorView): PointerController {
  const existing = controllers.get(view)
  if (existing) return existing

  const controller: PointerController = {
    gesture: null,
    lastClick: null,
    cleanupWindowListeners: null,
  }
  controllers.set(view, controller)

  const onMouseDown = (event: MouseEvent) => {
    if (event.button !== 0 || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) {
      controller.lastClick = null
      endGesture(view, controller)
      return
    }
    if (isReadMode(view.state)) {
      controller.lastClick = null
      endGesture(view, controller)
      return
    }
    if (!(event.target instanceof Node) || !view.contentDOM.contains(event.target)) return
    const targetEl = event.target instanceof Element ? event.target : event.target.parentElement
    if (targetEl?.closest(INTERACTIVE_SKIP_SELECTOR)) {
      controller.lastClick = null
      return
    }

    if (event.detail === 2 && controller.lastClick) {
      const snap = controller.lastClick
      controller.lastClick = null
      const dt = event.timeStamp - snap.time
      const dist = Math.hypot(event.clientX - snap.x, event.clientY - snap.y)
      if (snap.doc === view.state.doc && dt >= 0 && dt <= DOUBLE_CLICK_MAX_MS && dist <= DOUBLE_CLICK_MAX_DIST_PX) {
        const word = findWordInContent(view.state, snap.pos, snap.contentFrom, snap.contentTo)
        if (word && word.from < word.to) {
          event.preventDefault()
          event.stopPropagation()
          endGesture(view, controller)
          view.focus()
          view.dispatch({
            selection: EditorSelection.range(word.from, word.to),
            userEvent: 'select.pointer',
          })
          return
        }
      }
    }

    if (event.detail !== 1) {
      controller.lastClick = null
      endGesture(view, controller)
      return
    }

    const pos = view.posAtCoords({ x: event.clientX, y: event.clientY }, false)
    if (pos === null) {
      controller.lastClick = null
      return
    }
    const hit = findPassiveHitAtPos(view.state, pos)
    if (!hit) {
      const prev = controller.lastClick
      const stillSameSpot = prev
        && prev.doc === view.state.doc
        && (event.timeStamp - prev.time) >= 0
        && (event.timeStamp - prev.time) <= DOUBLE_CLICK_MAX_MS
        && Math.hypot(event.clientX - prev.x, event.clientY - prev.y) <= DOUBLE_CLICK_MAX_DIST_PX
      if (!stillSameSpot) controller.lastClick = null
      return
    }

    controller.lastClick = {
      time: event.timeStamp,
      x: event.clientX,
      y: event.clientY,
      pos,
      doc: view.state.doc,
      contentFrom: hit.contentFrom,
      contentTo: hit.contentTo,
    }
    controller.gesture = {
      suppressKeys: hit.nodeKeys,
      suppressHeadingLines: hit.headingLines,
    }

    if (controller.cleanupWindowListeners) controller.cleanupWindowListeners()
    const onEnd = () => endGesture(view, controller)
    window.addEventListener('mouseup', onEnd, true)
    window.addEventListener('pointercancel', onEnd, true)
    view.contentDOM.addEventListener('blur', onEnd)
    controller.cleanupWindowListeners = () => {
      window.removeEventListener('mouseup', onEnd, true)
      window.removeEventListener('pointercancel', onEnd, true)
      view.contentDOM.removeEventListener('blur', onEnd)
    }
  }

  view.contentDOM.addEventListener('mousedown', onMouseDown, true)
  return controller
}

export function isFormattingRangeSuppressed(view: EditorView, name: string, from: number, to: number): boolean {
  const gesture = controllers.get(view)?.gesture
  if (!gesture) return false
  return gesture.suppressKeys.has(`${name}:${from}:${to}`)
}

export function isHeadingLineSuppressed(view: EditorView, lineNumber: number): boolean {
  const gesture = controllers.get(view)?.gesture
  if (!gesture) return false
  return gesture.suppressHeadingLines.has(lineNumber)
}
