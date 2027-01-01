import { Decoration } from '@codemirror/view'
import type { EditorState, Range } from '@codemirror/state'
import type { SyntaxNode } from '@lezer/common'
import { isCursorInRange, isCursorOnLine } from './livePreviewShared'

export function renderBlockSyntax(
  name: string, from: number, to: number, node: SyntaxNode, state: EditorState,
  visibleFirstLine: number, visibleLastLine: number, ranges: Range<Decoration>[],
  addHideOrSyntax: (from: number, to: number, active: boolean) => void,
): 'handled' | 'skip' | null {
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
    return 'handled'
  }
  
  if (name === 'SetextHeading1' || name === 'SetextHeading2') {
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
