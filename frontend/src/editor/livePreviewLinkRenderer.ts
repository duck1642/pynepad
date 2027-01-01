import { Decoration } from '@codemirror/view'
import type { EditorState, Range } from '@codemirror/state'
import type { SyntaxNode } from '@lezer/common'
import { isCursorInRange } from './livePreviewShared'
import { isReadMode } from './readModeState'
import type { LivePreviewOptions } from './livePreview'

function extractLinkHref(state: EditorState, node: SyntaxNode): string {
  const urlNode = node.getChild('URL')
  if (urlNode) return state.sliceDoc(urlNode.from, urlNode.to).trim()
  const raw = state.sliceDoc(node.from, node.to)
  const match = /\]\(([^)\s]+)/.exec(raw)
  return match?.[1] ?? ''
}

export function renderInlineLink(
  name: string, from: number, to: number, node: SyntaxNode, state: EditorState,
  options: LivePreviewOptions, ranges: Range<Decoration>[],
  addHideOrSyntax: (from: number, to: number, active: boolean) => void,
): boolean {
  if (name === 'Link') {
    const marks = node.getChildren('LinkMark')
    if (marks.length < 3) return true
    const active = isCursorInRange(state, from, to)
    const href = extractLinkHref(state, node)
    const labelFrom = marks[0].to
    const labelTo = marks[1].from
    if (labelFrom < labelTo) {
      const readMode = isReadMode(state)
      const attributes: Record<string, string> = { 'data-lp-href': href, role: 'link' }
      if (href) {
        attributes.title = readMode ? href : `${href} (Ctrl+Click to open)`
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
    return true
  }

  return false
}
