import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import type { Tree } from '@lezer/common'

const INITIAL_BLOCK_PARSE_TARGET = 24_000
const INITIAL_BLOCK_PARSE_BUDGET_MS = 25

import { EditorSelection, StateField, type EditorState, type Text } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import type { SyntaxNode } from '@lezer/common'
import { liveFrontmatterField } from './frontmatterLive'
import { toggleCodeWrapEffect } from './livePreviewWidgets'
import { isReadMode } from './readModeState'

export function getFrontmatterBlockTo(state: EditorView['state']): number {
  const info = state.field(liveFrontmatterField, false)?.info
  return info && info.kind !== 'none' ? info.blockTo : 0
}

export const wrappedCodeBlocksField = StateField.define<Set<number>>({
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

export function getFencedCodeInfo(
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

export function isCursorInRange(state: { selection: EditorSelection; facet?: EditorState['facet'] }, from: number, to: number): boolean {
  if (isReadMode(state)) return false
  for (const range of state.selection.ranges) {
    if (range.from <= to && range.to >= from) return true
  }
  return false
}

export function isCursorOnLine(state: { doc: Text; selection: EditorSelection; facet?: EditorState['facet'] }, from: number, to: number): boolean {
  if (isReadMode(state)) return false
  const startLine = state.doc.lineAt(from).number
  const endLine = state.doc.lineAt(to).number
  for (const range of state.selection.ranges) {
    const selStart = state.doc.lineAt(range.from).number
    const selEnd = state.doc.lineAt(range.to).number
    if (selStart <= endLine && selEnd >= startLine) return true
  }
  return false
}


export function getBlockSyntaxTree(state: EditorView['state'], fromGrowth: boolean): Tree {
  if (fromGrowth) return syntaxTree(state)
  const target = Math.min(state.doc.length, INITIAL_BLOCK_PARSE_TARGET)
  return ensureSyntaxTree(state, target, INITIAL_BLOCK_PARSE_BUDGET_MS) ?? syntaxTree(state)
}

