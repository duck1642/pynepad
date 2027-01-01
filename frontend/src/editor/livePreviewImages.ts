import { foldedRanges } from '@codemirror/language'
import { Decoration, ViewPlugin, type DecorationSet, type EditorView, type ViewUpdate } from '@codemirror/view'
import type { Range, Transaction } from '@codemirror/state'
import { isPdfAttachmentPath } from '../app/attachments'
import { localMediaKind } from '../app/media'
import { isMarkdownNoteEmbedPath } from '../app/markdownNoteEmbeds'
import { isSupportedTextEmbedPath } from '../app/textEmbeds'
import { AttachmentLinkWidget, ImageWidget, MediaWidget, MarkdownNoteEmbedWidget, TextEmbedWidget } from './livePreviewWidgets'
import { getBlockSyntaxTree, getFrontmatterBlockTo, isCursorOnLine } from './livePreviewShared'
import { parseImageSyntax } from './livePreviewInline'
import type { LivePreviewOptions } from './livePreview'

export function buildImageBlocks(state: EditorView['state'], options: LivePreviewOptions, fromGrowth = false): DecorationSet {
  const ranges: Range<Decoration>[] = []
  const currentNotePath = options.getNotePath?.() ?? options.notePath
  const fmBlockTo = getFrontmatterBlockTo(state)
  const folds = foldedRanges(state)
  const isFolded = (pos: number) => {
    let hit = false
    folds.between(pos, pos, (from, to) => {
      if (pos >= from && pos <= to) {
        hit = true
        return false
      }
    })
    return hit
  }
  const tree = getBlockSyntaxTree(state, fromGrowth)
  tree.iterate({
    enter(nodeRef) {
      if (nodeRef.name !== 'Image') return
      if (fmBlockTo > 0 && nodeRef.from < fmBlockTo) return false
      const parsed = parseImageSyntax(state.sliceDoc(nodeRef.from, nodeRef.to))
      if (!parsed) return
      const line = state.doc.lineAt(nodeRef.from)
      if (isFolded(line.to)) return
      const mediaKind = localMediaKind(parsed.src)
      let widget: ImageWidget | MediaWidget | TextEmbedWidget | MarkdownNoteEmbedWidget | AttachmentLinkWidget
      if (isMarkdownNoteEmbedPath(parsed.src)) {
        if (options.nestedNoteEmbed) {
          widget = new AttachmentLinkWidget(parsed.src, parsed.alt, (source) => options.onOpenLink(source, { newTab: false }))
        } else {
          widget = new MarkdownNoteEmbedWidget(
            parsed.src,
            parsed.alt,
            currentNotePath,
            () => options.loadMarkdownNoteEmbed(parsed.src, parsed.alt, currentNotePath),
            options.renderMarkdownNoteEmbed,
            options.onMarkdownNoteEmbedMounted,
            options.getMediaUrl?.() ?? '',
          )
        }
      } else if (isSupportedTextEmbedPath(parsed.src)) {
        widget = new TextEmbedWidget(
          parsed.src,
          parsed.alt,
          currentNotePath,
          () => options.loadTextEmbed(parsed.src, parsed.alt, currentNotePath),
          options.onOpenTextFile,
        )
      } else if (isPdfAttachmentPath(parsed.src)) {
        widget = new AttachmentLinkWidget(parsed.src, parsed.alt, (source) => options.onOpenLink(source, { newTab: false }))
      } else {
        const resolved = options.resolveImageSrc(parsed.src)
        if (!resolved) return
        widget = mediaKind
          ? new MediaWidget(resolved, parsed.alt, mediaKind)
          : new ImageWidget(resolved, parsed.alt, state.sliceDoc(nodeRef.from, nodeRef.to), nodeRef.from - line.from)
      }
      const isStandalone = state.sliceDoc(line.from, nodeRef.from).trim() === ''
        && state.sliceDoc(nodeRef.to, line.to).trim() === ''
      const active = isCursorOnLine(state, nodeRef.from, nodeRef.to)
      if (isStandalone) {
        if (active) {
          ranges.push(Decoration.widget({ widget, block: true, side: 1 }).range(line.to))
        } else {
          ranges.push(Decoration.replace({ widget }).range(nodeRef.from, nodeRef.to))
        }
      } else if (!active) {
        ranges.push(Decoration.replace({ widget }).range(nodeRef.from, nodeRef.to))
      } else {
        ranges.push(Decoration.widget({ widget, block: true, side: 1 }).range(line.to))
      }
    },
  })
  return Decoration.set(ranges, true)
}

function changeTouchesFence(tr: Transaction): boolean {
  let touched = false
  const lineHasFence = (doc: Transaction['state']['doc'], pos: number, endPos: number) => {
    const startLine = doc.lineAt(Math.min(pos, doc.length))
    const endLine = endPos > startLine.to ? doc.lineAt(Math.min(endPos, doc.length)) : startLine
    for (let n = startLine.number; n <= endLine.number; n++) {
      if (/^[ \t]{0,3}(?:`{3,}|~{3,})/.test(doc.line(n).text)) return true
    }
    return false
  }
  tr.changes.iterChanges((fromA, toA, fromB, toB) => {
    if (touched) return
    if (lineHasFence(tr.startState.doc, fromA, toA) || lineHasFence(tr.state.doc, fromB, toB)) {
      touched = true
    }
  })
  return touched
}

function lineRangeAffectsImages(
  doc: Transaction['state']['doc'],
  pos: number,
  endPos: number,
  existing?: DecorationSet,
): boolean {
  const startLine = doc.lineAt(Math.min(pos, doc.length))
  const endLine = endPos > startLine.to ? doc.lineAt(Math.min(endPos, doc.length)) : startLine
  if (existing) {
    let hit = false
    existing.between(startLine.from, endLine.to, () => {
      hit = true
      return false
    })
    if (hit) return true
  }
  for (let n = startLine.number; n <= endLine.number; n++) {
    if (doc.line(n).text.includes('![')) return true
  }
  return false
}

export function changeAffectsImages(tr: Transaction, existing: DecorationSet): boolean {
  if (changeTouchesFence(tr)) return true
  let affected = false
  tr.changes.iterChanges((fromA, toA, fromB, toB) => {
    if (affected) return
    if (
      lineRangeAffectsImages(tr.startState.doc, fromA, toA, existing)
      || lineRangeAffectsImages(tr.state.doc, fromB, toB)
    ) {
      affected = true
    }
  })
  return affected
}

const EMBED_SHELL_SELECTOR = '.cm-lp-text-embed-shell, .cm-lp-note-embed-shell, .cm-lp-image-block, .cm-lp-media-block'

function syncEmbedSelectionClasses(view: EditorView): void {
  const shells = view.contentDOM.querySelectorAll<HTMLElement>(EMBED_SHELL_SELECTOR)
  if (shells.length === 0) return
  const ranges = view.state.selection.ranges.filter((range) => !range.empty)
  for (const shell of shells) {
    let selected = false
    if (ranges.length > 0) {
      try {
        const pos = view.posAtDOM(shell)
        selected = ranges.some((range) => range.from < pos && range.to > pos)
      } catch {
        selected = false
      }
    }
    shell.classList.toggle('cm-lp-embed-selected', selected)
  }
}

export const embedSelectionPlugin = ViewPlugin.fromClass(class {
  constructor(view: EditorView) {
    syncEmbedSelectionClasses(view)
  }

  update(update: ViewUpdate) {
    if (update.docChanged || update.selectionSet || update.viewportChanged || update.focusChanged) {
      syncEmbedSelectionClasses(update.view)
    }
  }
})


