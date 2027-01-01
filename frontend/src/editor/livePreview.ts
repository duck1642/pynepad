import { ambiguousSetextLinesField } from './livePreviewBlocks'
import { buildImageBlocks, changeAffectsImages, embedSelectionPlugin } from './livePreviewImages'
import { livePreviewBackdropLayer } from './livePreviewBackdrop'
import { buildCodeBlocks } from './livePreviewCode'
import { createLinkHandlers } from './livePreviewLinks'
import { buildInlineDecorations } from './livePreviewInline'
import { getBlockSyntaxTree, getFrontmatterBlockTo, wrappedCodeBlocksField } from './livePreviewShared'
import { invertedEffects } from '@codemirror/commands'
import { ensureSyntaxTree, foldEffect, syntaxTree, unfoldEffect } from '@codemirror/language'
import {
  EditorSelection,
  EditorState,
  StateEffect,
  StateField,
  Transaction,
  type Extension,
} from '@codemirror/state'
import {
  EditorView,
  ViewPlugin,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view'
import type { HighlightColor } from './highlightSyntax'
import type { MarkdownNoteEmbedData } from '../app/markdownNoteEmbeds'
import type { TextEmbedViewData } from './textEmbedView'
import {
  extractFrontmatterPrefix,
  frontmatterWrappedField,
  liveFrontmatterField,
} from './frontmatterLive'
import {
  enterEmptyFenceEffect,
  toggleCodeWrapEffect,
} from './livePreviewWidgets'
import {
  buildTableBlocks,
  changeAffectsTables,
  tableSelectionPlugin,
} from './livePreviewTables'
export { extractFrontmatterPrefix }

export type LivePreviewOptions = {
  resolveImageSrc: (src: string) => string | null
  onOpenLink: (href: string, options: { newTab: boolean }) => void
  notePath: string
  getNotePath?: () => string
  loadTextEmbed: (src: string, label: string, notePath: string) => Promise<TextEmbedViewData>
  onOpenTextFile: (path: string) => void | Promise<void>
  loadMarkdownNoteEmbed: (src: string, label: string, notePath: string) => Promise<MarkdownNoteEmbedData>
  renderMarkdownNoteEmbed: (data: MarkdownNoteEmbedData) => HTMLElement
  onMarkdownNoteEmbedMounted: (node: HTMLElement) => void | (() => void)
  getMediaUrl?: () => string
  getHighlightColors?: () => HighlightColor[]
  isLinkUnresolved?: (href: string) => boolean
  onHighlightCode?: (codeEl: HTMLElement, lang: string) => void
  nestedNoteEmbed?: boolean
}

const TREE_TICK_BUDGET_MS = 30
const TREE_GROWTH_THRESHOLD = 8192

const treeGrowthEffect = StateEffect.define<null>()
const refreshInlineAfterComposeEffect = StateEffect.define<null>()
export const refreshImagesEffect = StateEffect.define<null>()
export const refreshHighlightsEffect = StateEffect.define<null>()
export const refreshLinksEffect = StateEffect.define<null>()

type EmptyFenceInsertTarget = { openLineTo: number; closeLineFrom: number }

const setRedoCaretEffect = StateEffect.define<number | null>()

const emptyFenceInsertField = StateField.define<EmptyFenceInsertTarget | null>({
  create: () => null,
  update(target, tr) {
    for (const effect of tr.effects) {
      if (effect.is(enterEmptyFenceEffect)) return effect.value
    }
    if (!target) return null
    if (tr.docChanged) return null
    if (tr.selection) {
      const sel = tr.state.selection.main
      if (!sel.empty || sel.anchor !== target.closeLineFrom) return null
    }
    return target
  },
})

const pendingRedoCaretField = StateField.define<number | null>({
  create: () => null,
  update(pos, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setRedoCaretEffect)) return effect.value
    }
    if (pos !== null && (tr.docChanged || tr.selection)) return null
    return pos
  },
})

const emptyFenceInvertedEffects = invertedEffects.of((tr) => {
  if (!tr.docChanged) return []
  const prev = tr.startState.field(emptyFenceInsertField, false) ?? null
  const next = tr.state.field(emptyFenceInsertField, false) ?? null
  if (!prev && !next) return []
  if (prev && next && prev.openLineTo === next.openLineTo && prev.closeLineFrom === next.closeLineFrom) return []
  const effects: StateEffect<unknown>[] = [enterEmptyFenceEffect.of(prev)]
  if (tr.isUserEvent('undo') && !prev && next && tr.startState.selection.main.empty) {
    const prevAnchor = tr.startState.selection.main.anchor
    if (prevAnchor >= next.closeLineFrom && prevAnchor < tr.startState.doc.length) {
      effects.push(setRedoCaretEffect.of(prevAnchor))
    }
  }
  return effects
})

const emptyFenceRedoCaretPlugin = ViewPlugin.fromClass(
  class {
    update(update: ViewUpdate) {
      const target = update.state.field(pendingRedoCaretField, false)
      if (target === null || target === undefined) return
      const view = update.view
      queueMicrotask(() => {
        if (!view.dom.isConnected) return
        const pending = view.state.field(pendingRedoCaretField, false)
        if (pending !== target) return
        const clamped = Math.max(0, Math.min(view.state.doc.length, pending))
        view.dispatch({
          selection: EditorSelection.cursor(clamped),
          effects: setRedoCaretEffect.of(null),
          annotations: Transaction.addToHistory.of(false),
          scrollIntoView: true,
        })
      })
    }
  },
)

const emptyFenceTransactionFilter = EditorState.transactionFilter.of((tr) => {
  const target = tr.startState.field(emptyFenceInsertField, false)
  if (!target || !tr.docChanged) return tr
  if (!tr.isUserEvent('input') || tr.isUserEvent('input.type.compose')) return tr
  const sel = tr.startState.selection.main
  if (!sel.empty || sel.anchor !== target.closeLineFrom) return tr
  let count = 0
  let fromA = -1
  let toA = -1
  let inserted = ''
  tr.changes.iterChanges((changeFrom, changeTo, _fromB, _toB, text) => {
    count++
    fromA = changeFrom
    toA = changeTo
    inserted = text.toString()
  })
  if (count !== 1 || fromA !== target.closeLineFrom || toA !== target.closeLineFrom || !inserted) return tr
  if (inserted === '\n') {
    return {
      changes: { from: target.closeLineFrom, to: target.closeLineFrom, insert: '\n' },
      selection: EditorSelection.cursor(target.closeLineFrom),
      effects: enterEmptyFenceEffect.of(null),
      userEvent: tr.annotation(Transaction.userEvent),
      scrollIntoView: true,
    }
  }
  const needsNewline = !inserted.endsWith('\n')
  const caretOffset = needsNewline ? inserted.length : inserted.length - 1
  return {
    changes: {
      from: target.closeLineFrom,
      to: target.closeLineFrom,
      insert: needsNewline ? `${inserted}\n` : inserted,
    },
    selection: EditorSelection.cursor(target.closeLineFrom + caretOffset),
    effects: enterEmptyFenceEffect.of(null),
    userEvent: tr.annotation(Transaction.userEvent),
    scrollIntoView: true,
  }
})

const treeProgressPlugin = ViewPlugin.fromClass(
  class {
    private lastLen: number
    private timerId: number | null = null
    private destroyed = false

    constructor(readonly view: EditorView) {
      this.lastLen = syntaxTree(view.state).length
      this.schedule()
    }

    update(update: ViewUpdate) {
      if (update.docChanged) {
        this.lastLen = syntaxTree(update.state).length
        this.schedule()
      }
    }

    destroy() {
      this.destroyed = true
      if (this.timerId !== null) window.clearTimeout(this.timerId)
    }

    private schedule() {
      if (this.timerId !== null || this.lastLen >= this.view.state.doc.length) return
      this.timerId = window.setTimeout(() => {
        this.timerId = null
        if (this.destroyed) return
        const docLen = this.view.state.doc.length
        if (this.lastLen >= docLen) return
        const tree = ensureSyntaxTree(this.view.state, docLen, TREE_TICK_BUDGET_MS) ?? syntaxTree(this.view.state)
        if (tree.length - this.lastLen >= TREE_GROWTH_THRESHOLD || tree.length >= docLen) {
          this.lastLen = tree.length
          this.view.dispatch({ effects: treeGrowthEffect.of(null) })
        }
        if (this.lastLen < docLen) this.schedule()
      }, 40)
    }
  },
)

export function createLivePreviewExtensions(options: LivePreviewOptions): Extension[] {
  const inlinePlugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet
      private composeRafId: number | null = null
      private destroyed = false
      private readonly onCompositionStart = () => {
        this.cancelComposeRefresh()
      }
      private readonly onCompositionEnd = () => {
        this.scheduleComposeRefresh()
      }

      constructor(readonly view: EditorView) {
        this.decorations = buildInlineDecorations(view, options)
        this.view.contentDOM.addEventListener('compositionstart', this.onCompositionStart)
        this.view.contentDOM.addEventListener('compositionend', this.onCompositionEnd)
      }

      private cancelComposeRefresh() {
        if (this.composeRafId !== null) {
          window.cancelAnimationFrame(this.composeRafId)
          this.composeRafId = null
        }
      }

      private scheduleComposeRefresh() {
        this.cancelComposeRefresh()
        if (this.destroyed) return
        this.composeRafId = window.requestAnimationFrame(() => {
          this.composeRafId = null
          if (this.destroyed || !this.view.dom.isConnected || this.view.composing) return
          this.view.dispatch({
            effects: refreshInlineAfterComposeEffect.of(null),
            annotations: Transaction.addToHistory.of(false),
          })
        })
      }

      update(update: ViewUpdate) {
        if (update.transactions.some((tr) => tr.isUserEvent('input.type.compose'))) {
          if (update.docChanged) this.decorations = this.decorations.map(update.changes)
          if (!update.view.composing) this.scheduleComposeRefresh()
          return
        }
        const treeGrew = update.transactions.some((tr) => tr.effects.some((e) => e.is(treeGrowthEffect)))
        const imagesRefreshed = update.transactions.some((tr) => tr.effects.some((e) => e.is(refreshImagesEffect)))
        const highlightsRefreshed = update.transactions.some((tr) => tr.effects.some((e) => e.is(refreshHighlightsEffect)))
        const linksRefreshed = update.transactions.some((tr) => tr.effects.some((e) => e.is(refreshLinksEffect)))
        const wrapToggled = update.transactions.some((tr) => tr.effects.some((e) => e.is(toggleCodeWrapEffect)))
        const composeRefreshed = update.transactions.some((tr) => tr.effects.some((e) => e.is(refreshInlineAfterComposeEffect)))
        const reconfigured = update.transactions.some((tr) => tr.reconfigured)
        if (update.docChanged || update.selectionSet || update.focusChanged || update.viewportChanged || treeGrew || imagesRefreshed || highlightsRefreshed || linksRefreshed || wrapToggled || composeRefreshed || reconfigured) {
          this.decorations = buildInlineDecorations(update.view, options)
        }
      }

      destroy() {
        this.destroyed = true
        this.cancelComposeRefresh()
        this.view.contentDOM.removeEventListener('compositionstart', this.onCompositionStart)
        this.view.contentDOM.removeEventListener('compositionend', this.onCompositionEnd)
      }
    },
    { decorations: (plugin) => plugin.decorations },
  )

  const imageBlocksField = StateField.define<DecorationSet>({
    create: (state) => buildImageBlocks(state, options),
    update(deco, tr) {
      if (tr.reconfigured || tr.effects.some((e) => e.is(treeGrowthEffect) || e.is(refreshImagesEffect))) {
        return buildImageBlocks(tr.state, options, tr.effects.some((e) => e.is(treeGrowthEffect)))
      }
      const foldChanged = tr.effects.some((e) => e.is(foldEffect) || e.is(unfoldEffect))
      if (!tr.docChanged && !foldChanged && !tr.selection) return deco
      if (!tr.docChanged) {
        if (foldChanged) return buildImageBlocks(tr.state, options)
        // Rebuild only when a selection change enters or leaves a line containing an embed/image.
        const prevRanges = tr.startState.selection.ranges
        const nextRanges = tr.state.selection.ranges
        let touched = false
        const touchesImageLine = (selRanges: readonly { from: number; to: number }[]) => {
          for (const r of selRanges) {
            const fromLine = tr.state.doc.lineAt(Math.min(r.from, tr.state.doc.length))
            const toLine = tr.state.doc.lineAt(Math.min(r.to, tr.state.doc.length))
            if (tr.state.sliceDoc(fromLine.from, toLine.to).includes('![')) return true
          }
          return false
        }
        if (touchesImageLine(prevRanges) || touchesImageLine(nextRanges)) touched = true
        return touched ? buildImageBlocks(tr.state, options) : deco
      }
      const mapped = deco.map(tr.changes)
      if (!changeAffectsImages(tr, deco)) return mapped
      return buildImageBlocks(tr.state, options)
    },
    provide: (field) => EditorView.decorations.from(field),
  })

  const tableBlocksField = StateField.define<DecorationSet>({
    create: (state) => buildTableBlocks(state, getBlockSyntaxTree(state, false), getFrontmatterBlockTo(state)),
    update(deco, tr) {
      if (tr.reconfigured || tr.effects.some((e) => e.is(treeGrowthEffect))) return buildTableBlocks(tr.state, getBlockSyntaxTree(tr.state, tr.effects.some((e) => e.is(treeGrowthEffect))), getFrontmatterBlockTo(tr.state))
      if (!tr.docChanged) return deco
      const mapped = deco.map(tr.changes)
      if (!changeAffectsTables(tr, deco)) return mapped
      return buildTableBlocks(tr.state, getBlockSyntaxTree(tr.state, false), getFrontmatterBlockTo(tr.state))
    },
    provide: (field) => EditorView.decorations.from(field),
  })


  const codeBlocksField = StateField.define<DecorationSet>({
    create: (state) => buildCodeBlocks(state, getBlockSyntaxTree(state, false), getFrontmatterBlockTo(state), options),
    update(deco, tr) {
      const treeGrew = tr.effects.some((e) => e.is(treeGrowthEffect))
      const wrapToggled = tr.effects.some((e) => e.is(toggleCodeWrapEffect))
      if (tr.docChanged || tr.selection || tr.reconfigured || treeGrew || wrapToggled) {
        return buildCodeBlocks(tr.state, getBlockSyntaxTree(tr.state, treeGrew), getFrontmatterBlockTo(tr.state), options)
      }
      return deco
    },
    provide: (field) => EditorView.decorations.from(field),
  })

  return [
    wrappedCodeBlocksField,
    emptyFenceInsertField,
    pendingRedoCaretField,
    emptyFenceInvertedEffects,
    emptyFenceRedoCaretPlugin,
    emptyFenceTransactionFilter,
    treeProgressPlugin,
    frontmatterWrappedField,
    liveFrontmatterField,
    ambiguousSetextLinesField,
    inlinePlugin,
    imageBlocksField,
    embedSelectionPlugin,
    tableBlocksField,
    tableSelectionPlugin(),
    codeBlocksField,
    livePreviewBackdropLayer(),
    createLinkHandlers(options),
  ]
}
