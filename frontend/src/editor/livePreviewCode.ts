import { syntaxTree } from '@codemirror/language'
import { Decoration, type DecorationSet, type EditorView } from '@codemirror/view'
import { EditorSelection, type Range } from '@codemirror/state'
import type { Tree } from '@lezer/common'
import { CodeBlockWidget, enterEmptyFenceEffect } from './livePreviewWidgets'
import { getFencedCodeInfo, getFrontmatterBlockTo, isCursorInRange, wrappedCodeBlocksField } from './livePreviewShared'
import { isReadMode } from './readModeState'
import type { LivePreviewOptions } from './livePreview'

const WRAPPED_CODE_LINE_DECO = Decoration.line({ class: 'cm-lp-codeblock-wrapped' })
const PLAIN_PRE_RE = /^<pre(?:\s[^>]*)?>([\s\S]*?)<\/pre>\s*$/i

const navListenerState = new WeakMap<
  EditorView,
  { elements: Set<HTMLElement>; handler: (event: KeyboardEvent) => void }
>()
const navElementView = new WeakMap<HTMLElement, EditorView>()

function findAdjacentPassiveFence(
  state: EditorView['state'],
  head: number,
  direction: 'down' | 'up',
) {
  const curLine = state.doc.lineAt(head)
  const targetLineNum = direction === 'down' ? curLine.number + 1 : curLine.number - 1
  if (targetLineNum < 1 || targetLineNum > state.doc.lines) return null
  const targetLine = state.doc.line(targetLineNum)
  const fmBlockTo = getFrontmatterBlockTo(state)
  const tree = syntaxTree(state)

  let node: ReturnType<typeof tree.resolveInner> | null = tree.resolveInner(
    direction === 'down' ? targetLine.from : targetLine.to,
    direction === 'down' ? 1 : -1,
  )
  while (node) {
    if (node.name === 'FencedCode' && (!node.parent || node.parent.name === 'Document')) {
      if (fmBlockTo > 0 && node.from < fmBlockTo) return null
      if (isCursorInRange(state, node.from, node.to)) return null
      const fence = getFencedCodeInfo(state, node, node.from, node.to)
      const effectiveCloseLine = node.to > node.from && state.sliceDoc(node.to - 1, node.to) === '\n'
        ? state.doc.lineAt(node.to - 1)
        : fence.closeLine
      const matchesEdge = direction === 'down'
        ? fence.openLine.number === targetLineNum
        : effectiveCloseLine.number === targetLineNum
      if (!matchesEdge) return null
      return { from: node.from, to: node.to, fence }
    }
    node = node.parent
  }
  return null
}

function handleCodeBlockKeyNav(view: EditorView, event: KeyboardEvent): void {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
  if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return
  if (event.defaultPrevented) return
  const { state } = view
  if (isReadMode(state)) return
  if (state.selection.ranges.length !== 1) return
  const sel = state.selection.main
  const direction: 'down' | 'up' = event.key === 'ArrowDown' ? 'down' : 'up'
  const match = findAdjacentPassiveFence(state, sel.head, direction)
  if (!match) return

  const { fence } = match
  const curLine = state.doc.lineAt(sel.head)
  const col = sel.head - curLine.from

  let targetPos: number
  let extraEffect: ReturnType<typeof enterEmptyFenceEffect.of> | null = null

  if (fence.bodyLineCount === 0) {
    if (fence.hasClosingFence && fence.openLine.number < state.doc.lines) {
      const closeLineFrom = state.doc.line(fence.openLine.number + 1).from
      targetPos = closeLineFrom
      extraEffect = enterEmptyFenceEffect.of({ openLineTo: fence.openLine.to, closeLineFrom })
    } else {
      targetPos = fence.openLine.to
    }
  } else {
    const targetLineNum = direction === 'down'
      ? fence.bodyLineFrom
      : fence.bodyLineFrom + fence.bodyLineCount - 1
    const targetLine = state.doc.line(Math.min(state.doc.lines, Math.max(1, targetLineNum)))
    targetPos = Math.min(targetLine.to, targetLine.from + col)
  }

  event.preventDefault()
  event.stopPropagation()
  const selection = event.shiftKey
    ? EditorSelection.single(sel.anchor, targetPos)
    : EditorSelection.cursor(targetPos)
  view.dispatch({
    selection,
    effects: extraEffect ? [extraEffect] : [],
    scrollIntoView: true,
  })
}

function attachCodeBlockNav(view: EditorView, el: HTMLElement): void {
  let entry = navListenerState.get(view)
  if (!entry) {
    const handler = (event: KeyboardEvent) => handleCodeBlockKeyNav(view, event)
    entry = { elements: new Set<HTMLElement>(), handler }
    navListenerState.set(view, entry)
    view.contentDOM.addEventListener('keydown', handler, true)
  }
  entry.elements.add(el)
  navElementView.set(el, view)
}

function detachCodeBlockNav(el: HTMLElement): void {
  const view = navElementView.get(el)
  if (!view) return
  navElementView.delete(el)
  const entry = navListenerState.get(view)
  if (!entry) return
  entry.elements.delete(el)
  if (entry.elements.size === 0) {
    view.contentDOM.removeEventListener('keydown', entry.handler, true)
    navListenerState.delete(view)
  }
}

function parsePlainPreHtmlBlock(raw: string): { body: string; bodyStartOffset: number; bodyEndOffset: number } | null {
  const match = PLAIN_PRE_RE.exec(raw)
  if (!match) return null
  const body = match[1] ?? ''
  if (body.includes('<')) return null
  const bodyStartOffset = raw.indexOf('>') + 1
  return { body, bodyStartOffset, bodyEndOffset: bodyStartOffset + body.length }
}

class NavigableCodeBlockWidget extends CodeBlockWidget {
  override eq(other: CodeBlockWidget): boolean {
    return other.constructor === this.constructor && super.eq(other)
  }

  override toDOM(view: EditorView): HTMLElement {
    const frame = super.toDOM(view)
    attachCodeBlockNav(view, frame)
    return frame
  }

  override destroy(dom: HTMLElement): void {
    super.destroy(dom)
    detachCodeBlockNav(dom)
  }
}

class DefaultWrappedCodeBlockWidget extends NavigableCodeBlockWidget {
  readonly wrapped = true

  override toDOM(view: EditorView): HTMLElement {
    const frame = super.toDOM(view)
    const wrapButton = frame.querySelector('.cm-lp-code-wrap')
    if (wrapButton) {
      wrapButton.classList.add('active')
      wrapButton.setAttribute('aria-pressed', 'true')
    }
    const pre = frame.querySelector('pre.cm-lp-codeblock')
    if (pre) pre.classList.add('cm-lp-codeblock-wrapped')
    return frame
  }
}

export function buildCodeBlocks(
  state: EditorView['state'],
  tree: Tree,
  fmBlockTo: number,
  options: LivePreviewOptions,
): DecorationSet {
  const ranges: Range<Decoration>[] = []
  const toggled = state.field(wrappedCodeBlocksField, false)
  tree.iterate({
    enter(nodeRef) {
      const { name, from, to, node } = nodeRef
      if (fmBlockTo > 0) {
        if (to <= fmBlockTo) return false
        if (from < fmBlockTo && name !== 'Document') return false
      }
      if (name === 'HTMLBlock') {
        if (node.parent && node.parent.name !== 'Document') return false
        const parsed = parsePlainPreHtmlBlock(state.sliceDoc(from, to))
        if (!parsed) return false
        if (isCursorInRange(state, from, to)) return false
        const isWrapped = !(toggled?.has(from) ?? false)
        const bodyStart = from + parsed.bodyStartOffset
        const bodyEnd = from + parsed.bodyEndOffset
        const firstLine = state.doc.lineAt(bodyStart)
        const lastLine = state.doc.lineAt(Math.max(bodyStart, bodyEnd - 1))
        const bodyLineCount = Math.max(1, lastLine.number - firstLine.number + 1)
        const widget = isWrapped
          ? new DefaultWrappedCodeBlockWidget(
            '',
            parsed.body,
            from,
            bodyStart,
            bodyEnd,
            firstLine.number,
            bodyLineCount,
            true,
            options.onHighlightCode,
          )
          : new CodeBlockWidget(
            '',
            parsed.body,
            from,
            bodyStart,
            bodyEnd,
            firstLine.number,
            bodyLineCount,
            true,
            options.onHighlightCode,
          )
        ranges.push(
          Decoration.replace({
            block: true,
            widget,
          }).range(from, to),
        )
        return false
      }
      if (name !== 'FencedCode') return
      if (node.parent && node.parent.name !== 'Document') return false
      const isWrapped = !(toggled?.has(from) ?? false)
      const fence = getFencedCodeInfo(state, node, from, to)
      if (isCursorInRange(state, from, to)) {
        if (isWrapped) {
          for (let n = fence.openLine.number; n <= fence.closeLine.number; n++) {
            ranges.push(WRAPPED_CODE_LINE_DECO.range(state.doc.line(n).from))
          }
        }
        return false
      }
      const widget = isWrapped
        ? new DefaultWrappedCodeBlockWidget(
          fence.lang,
          fence.codeBody,
          from,
          fence.bodyStart,
          fence.bodyEnd,
          fence.bodyLineFrom,
          fence.bodyLineCount,
          fence.hasClosingFence,
          options.onHighlightCode,
        )
        : new NavigableCodeBlockWidget(
          fence.lang,
          fence.codeBody,
          from,
          fence.bodyStart,
          fence.bodyEnd,
          fence.bodyLineFrom,
          fence.bodyLineCount,
          fence.hasClosingFence,
          options.onHighlightCode,
        )
      ranges.push(
        Decoration.replace({
          block: true,
          widget,
        }).range(from, to),
      )
      return false
    },
  })
  return Decoration.set(ranges, true)
}

