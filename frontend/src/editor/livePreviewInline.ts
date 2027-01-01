import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import { Decoration, type DecorationSet, type EditorView } from '@codemirror/view'
import type { Range } from '@codemirror/state'
import type { SyntaxNode, Tree } from '@lezer/common'
import { DEFAULT_HIGHLIGHT_COLORS, buildHighlightColorMap, parseHighlightBody } from './highlightSyntax'
import { isPdfAttachmentPath } from '../app/attachments'
import { isMarkdownNoteEmbedPath } from '../app/markdownNoteEmbeds'
import { isSupportedTextEmbedPath } from '../app/textEmbeds'
import { BulletWidget, CodeHeaderWidget, TaskCheckboxWidget } from './livePreviewWidgets'
import { getFrontmatterBlockTo, getFencedCodeInfo, isCursorInRange, isCursorOnLine, wrappedCodeBlocksField } from './livePreviewShared'
import type { LivePreviewOptions } from './livePreview'

const HIDE_DECO = Decoration.replace({})
const taskTypingLineDeco = Decoration.line({ class: 'cm-lp-task-typing' })
function isTaskTypingLine(text: string): boolean { return /^[ \t]*[-+*][ \t]+\[[^\]]*\]?[ \t]*$/.test(text) }

export function parseImageSyntax(raw: string): { alt: string; src: string } | null {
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

export function buildInlineDecorations(view: EditorView, options: LivePreviewOptions): DecorationSet {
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
          let block = node.parent
          while (block && block.name !== 'Blockquote') block = block.parent
          const active = block
            ? isCursorInRange(state, block.from, block.to)
            : isCursorOnLine(state, from, to)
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
              attributes.title = `${href} (Ctrl+Click to open)`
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

