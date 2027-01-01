import { Decoration, type DecorationSet, type EditorView } from '@codemirror/view'
import type { Range } from '@codemirror/state'
import type { Tree } from '@lezer/common'
import { CodeBlockWidget } from './livePreviewWidgets'
import { getFencedCodeInfo, isCursorInRange, wrappedCodeBlocksField } from './livePreviewShared'
import type { LivePreviewOptions } from './livePreview'

export function buildCodeBlocks(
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

