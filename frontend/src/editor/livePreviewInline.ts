import { renderInlineFormatting } from './livePreviewFormatting'
import { renderInlineLink } from './livePreviewLinkRenderer'
import { renderBlockSyntax } from './livePreviewBlocks'
import {
  ensurePointerGestureController,
  isFormattingRangeSuppressed,
  isHeadingLineSuppressed,
  setRefreshEffectFactory,
} from './livePreviewSelection'
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import { Decoration, type DecorationSet, type EditorView } from '@codemirror/view'
import type { Range } from '@codemirror/state'
import type { SyntaxNode, Tree } from '@lezer/common'
import { isPdfAttachmentPath } from '../app/attachments'
import { isMarkdownNoteEmbedPath } from '../app/markdownNoteEmbeds'
import { isSupportedTextEmbedPath } from '../app/textEmbeds'
import { BulletWidget, CodeHeaderWidget, TaskCheckboxWidget } from './livePreviewWidgets'
import { getFrontmatterBlockTo, getFencedCodeInfo, isCursorInRange, isCursorOnLine, wrappedCodeBlocksField } from './livePreviewShared'
import { refreshHighlightsEffect, type LivePreviewOptions } from './livePreview'

setRefreshEffectFactory(() => refreshHighlightsEffect.of(null))

const HIDE_DECO = Decoration.replace({})
const taskTypingLineDeco = Decoration.line({ class: 'cm-lp-task-typing' })
function isTaskTypingLine(text: string): boolean { return /^[ \t]*[-+*][ \t]+\[[^\]]*\]?[ \t]*$/.test(text) }

export function parseImageSyntax(raw: string): { alt: string; src: string } | null {
  const match = /^!\[([^\]]*)\]\(\s*(?:<([^<>]+)>|([^\s<)"][^\s)"]*))(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)$/.exec(raw)
  if (!match) return null
  return { alt: match[1] ?? '', src: match[2] ?? match[3] ?? '' }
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

export function buildInlineDecorations(view: EditorView, options: LivePreviewOptions): DecorationSet {
  ensurePointerGestureController(view)
  const { state, visibleRanges } = view
  if (visibleRanges.length === 0) return Decoration.none
  const suppressHeading = (lineNumber: number) => isHeadingLineSuppressed(view, lineNumber)
  const suppressRange = (name: string, from: number, to: number) => isFormattingRangeSuppressed(view, name, from, to)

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

        const blockResult = renderBlockSyntax(name, from, to, node, state, visibleFirstLine, visibleLastLine, ranges, addHideOrSyntax, suppressHeading)
        if (blockResult === 'skip') return false
        if (blockResult === 'handled') return

        if (name === 'FencedCode') {
          const fence = getFencedCodeInfo(state, node, from, to)
          const { openLine, closeLine, hasClosingFence } = fence
          const wrapped = !(state.field(wrappedCodeBlocksField, false)?.has(from) ?? false)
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

        if (renderInlineFormatting(name, from, to, node, state, options, ranges, addHideOrSyntax, suppressRange)) return

        if (renderInlineLink(name, from, to, node, state, options, ranges, addHideOrSyntax)) return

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

