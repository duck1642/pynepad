import { Decoration, type DecorationSet, type EditorView } from '@codemirror/view'
import type { Range } from '@codemirror/state'
import type { Tree } from '@lezer/common'
import { CodeBlockWidget } from './livePreviewWidgets'
import { getFencedCodeInfo, isCursorInRange, wrappedCodeBlocksField } from './livePreviewShared'
import type { LivePreviewOptions } from './livePreview'

const WRAPPED_CODE_LINE_DECO = Decoration.line({ class: 'cm-lp-codeblock-wrapped' })
const PLAIN_PRE_RE = /^<pre(?:\s[^>]*)?>([\s\S]*?)<\/pre>\s*$/i

function parsePlainPreHtmlBlock(raw: string): { body: string; bodyStartOffset: number; bodyEndOffset: number } | null {
  const match = PLAIN_PRE_RE.exec(raw)
  if (!match) return null
  const body = match[1] ?? ''
  if (body.includes('<')) return null
  const bodyStartOffset = raw.indexOf('>') + 1
  return { body, bodyStartOffset, bodyEndOffset: bodyStartOffset + body.length }
}

class DefaultWrappedCodeBlockWidget extends CodeBlockWidget {
  readonly wrapped = true

  override eq(other: CodeBlockWidget): boolean {
    return other instanceof DefaultWrappedCodeBlockWidget && super.eq(other)
  }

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
        : new CodeBlockWidget(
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

