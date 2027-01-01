import { Decoration } from '@codemirror/view'
import type { EditorState, Range } from '@codemirror/state'
import type { SyntaxNode } from '@lezer/common'
import { isCursorInRange } from './livePreviewShared'
import type { LivePreviewOptions } from './livePreview'
import { DEFAULT_HIGHLIGHT_COLORS, buildHighlightColorMap, parseHighlightBody } from './highlightSyntax'

export function renderInlineFormatting(
  name: string, from: number, to: number, node: SyntaxNode, state: EditorState,
  options: LivePreviewOptions, ranges: Range<Decoration>[],
  addHideOrSyntax: (from: number, to: number, active: boolean) => void,
  suppressRange?: (name: string, from: number, to: number) => boolean,
): boolean {
  if (name === 'StrongEmphasis' || name === 'Emphasis' || name === 'Strikethrough' || name === 'PyneHighlight') {
    const active = isCursorInRange(state, from, to) && !(suppressRange?.(name, from, to) ?? false)
    const markName = name === 'PyneHighlight' ? 'PyneHighlightMark' : name === 'Strikethrough' ? 'StrikethroughMark' : 'EmphasisMark'
    if (name === 'PyneHighlight') {
      const colorMap = buildHighlightColorMap(options.getHighlightColors?.() ?? DEFAULT_HIGHLIGHT_COLORS)
      // Skip nested PyneHighlight nodes inside an already valid highlight so decorations don't double-apply.
      let ancestor = node.parent
      while (ancestor) {
        if (ancestor.name === 'PyneHighlight') {
          const ancestorBody = state.sliceDoc(ancestor.from + 2, ancestor.to - 2)
          if (parseHighlightBody(ancestorBody, colorMap)) return true
        }
        ancestor = ancestor.parent
      }
      const body = state.sliceDoc(from + 2, to - 2)
      const parsed = parseHighlightBody(body, colorMap)
      if (!parsed) return true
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
        return true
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
      return true
    } else {
      const cls = name === 'StrongEmphasis' ? 'cm-lp-strong' : name === 'Emphasis' ? 'cm-lp-em' : 'cm-lp-strike'
      ranges.push(Decoration.mark({ class: cls }).range(from, to))
    }
    for (const mark of node.getChildren(markName)) {
      addHideOrSyntax(mark.from, mark.to, active)
    }
    return true
  }

  if (name === 'InlineCode') {
    const active = isCursorInRange(state, from, to) && !(suppressRange?.(name, from, to) ?? false)
    const isSelected = (rangeFrom: number, rangeTo: number) =>
      state.selection.ranges.some((r) => !r.empty && r.from < rangeTo && r.to > rangeFrom)
    const marks = node.getChildren('CodeMark')
    if (marks.length >= 2) {
      const openMark = marks[0]
      const closeMark = marks[marks.length - 1]
      if (openMark.to < closeMark.from) {
        // Keep backticks outside the pill so partial selections never leave a dark trailing cap inside its border.
        addHideOrSyntax(openMark.from, openMark.to, active)
        const cls = isSelected(openMark.to, closeMark.from)
          ? 'cm-lp-inline-code cm-lp-inline-code-selected'
          : 'cm-lp-inline-code'
        ranges.push(Decoration.mark({ class: cls }).range(openMark.to, closeMark.from))
        addHideOrSyntax(closeMark.from, closeMark.to, active)
        return true
      }
    }
    const cls = isSelected(from, to)
      ? 'cm-lp-inline-code cm-lp-inline-code-selected'
      : 'cm-lp-inline-code'
    ranges.push(Decoration.mark({ class: cls }).range(from, to))
    for (const mark of marks) {
      addHideOrSyntax(mark.from, mark.to, active)
    }
    return true
  }

  if (name === 'Escape') {
    const active = isCursorInRange(state, from, to)
    addHideOrSyntax(from, from + 1, active)
    return true
  }

  return false
}
