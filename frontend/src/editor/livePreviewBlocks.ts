import { Decoration } from '@codemirror/view'
import { StateField, type EditorState, type Range } from '@codemirror/state'
import type { SyntaxNode } from '@lezer/common'
import { isCursorInRange, isCursorOnLine } from './livePreviewShared'
import { isReadMode } from './readModeState'

const AMBIGUOUS_SETEXT_UNDERLINE_RE = /^[ ]{0,3}(?:={1,2}|-{1,2})[ \t]*$/

function isAmbiguousSetextLine(text: string): boolean {
  return AMBIGUOUS_SETEXT_UNDERLINE_RE.test(text)
}

/**
 * Tracks newly typed/edited ambiguous short Setext underline lines (1-2 `=` or `-`)
 * by line start position while a caret remains on that line. Existing Setext headings
 * are never added on click or selection alone.
 */
export const ambiguousSetextLinesField = StateField.define<Set<number>>({
  create: () => new Set<number>(),
  update(prev, tr) {
    if (isReadMode(tr.state)) return prev.size === 0 ? prev : new Set<number>()
    if (!tr.docChanged) {
      if (prev.size === 0 || !tr.selection) return prev
      const next = new Set<number>()
      for (const pos of prev) {
        if (pos > tr.state.doc.length) continue
        const line = tr.state.doc.lineAt(pos)
        if (isAmbiguousSetextLine(line.text) && isCursorOnLine(tr.state, line.from, line.to)) {
          next.add(line.from)
        }
      }
      if (next.size === prev.size) {
        let same = true
        for (const pos of next) {
          if (!prev.has(pos)) { same = false; break }
        }
        if (same) return prev
      }
      return next
    }

    const next = new Set<number>()
    for (const pos of prev) {
      const mapped = tr.changes.mapPos(pos, -1)
      if (mapped > tr.state.doc.length) continue
      const line = tr.state.doc.lineAt(mapped)
      if (isAmbiguousSetextLine(line.text) && isCursorOnLine(tr.state, line.from, line.to)) {
        next.add(line.from)
      }
    }
    tr.changes.iterChanges((_fromA, _toA, fromB, toB) => {
      const startLine = tr.state.doc.lineAt(Math.min(fromB, tr.state.doc.length))
      const endLine = toB > startLine.to
        ? tr.state.doc.lineAt(Math.min(toB, tr.state.doc.length))
        : startLine
      for (let n = startLine.number; n <= endLine.number; n++) {
        const line = tr.state.doc.line(n)
        if (isAmbiguousSetextLine(line.text) && isCursorOnLine(tr.state, line.from, line.to)) {
          next.add(line.from)
        }
      }
    })
    return next
  },
})

export function renderBlockSyntax(
  name: string, from: number, to: number, node: SyntaxNode, state: EditorState,
  visibleFirstLine: number, visibleLastLine: number, ranges: Range<Decoration>[],
  addHideOrSyntax: (from: number, to: number, active: boolean) => void,
  suppressHeadingLine?: (lineNumber: number) => boolean,
): 'handled' | 'skip' | null {
  if (name.startsWith('ATXHeading')) {
    const level = Number(name.slice(10))
    if (level >= 1 && level <= 6) {
      const headingLine = state.doc.lineAt(from)
      const firstLine = Math.max(headingLine.number, visibleFirstLine)
      const lastLine = Math.min(state.doc.lineAt(to).number, visibleLastLine)
      for (let n = firstLine; n <= lastLine; n++) {
        ranges.push(Decoration.line({ class: `cm-lp-heading cm-lp-h${level}` }).range(state.doc.line(n).from))
      }
      const mark = node.getChild('HeaderMark')
      if (mark) {
        const active = isCursorOnLine(state, from, to) && !(suppressHeadingLine?.(headingLine.number) ?? false)
        const trail = state.sliceDoc(mark.to, mark.to + 1) === ' ' ? 1 : 0
        addHideOrSyntax(mark.from, mark.to + trail, active)
      }
    }
    return 'handled'
  }
  
  if (name === 'SetextHeading1' || name === 'SetextHeading2') {
    if (!isReadMode(state)) {
      const ambiguousLines = state.field(ambiguousSetextLinesField, false)
      if (ambiguousLines && ambiguousLines.size > 0) {
        const underlinePos = to > from && state.sliceDoc(to - 1, to) === '\n' ? to - 1 : to
        const lastNodeLine = state.doc.lineAt(underlinePos)
        if (ambiguousLines.has(lastNodeLine.from) && isCursorOnLine(state, lastNodeLine.from, lastNodeLine.to)) {
          return 'handled'
        }
      }
    }
    const level = name === 'SetextHeading1' ? 1 : 2
    const firstLine = Math.max(state.doc.lineAt(from).number, visibleFirstLine)
    const lastLine = Math.min(state.doc.lineAt(to).number, visibleLastLine)
    for (let n = firstLine; n <= lastLine; n++) {
      ranges.push(Decoration.line({ class: `cm-lp-heading cm-lp-h${level}` }).range(state.doc.line(n).from))
    }
    return 'handled'
  }
  
  if (name === 'Blockquote') {
    const firstLine = Math.max(state.doc.lineAt(from).number, visibleFirstLine)
    const lastLine = Math.min(state.doc.lineAt(to).number, visibleLastLine)
    for (let n = firstLine; n <= lastLine; n++) {
      ranges.push(Decoration.line({ class: 'cm-lp-blockquote' }).range(state.doc.line(n).from))
    }
    return 'handled'
  }
  
  if (name === 'QuoteMark') {
    let block = node.parent
    while (block && block.name !== 'Blockquote') block = block.parent
    const active = block
      ? isCursorInRange(state, block.from, block.to)
      : isCursorOnLine(state, from, to)
    const trail = state.sliceDoc(to, to + 1) === ' ' ? 1 : 0
    addHideOrSyntax(from, to + trail, active)
    return 'handled'
  }
  
  if (name === 'HorizontalRule') {
    const active = isCursorOnLine(state, from, to)
    if (!active) ranges.push(Decoration.line({ class: 'cm-lp-hr' }).range(state.doc.lineAt(from).from))
    addHideOrSyntax(from, to, active)
    return 'skip'
  }
  
  if (name === 'Table') {
    return 'skip'
  }
  
  return null
}
