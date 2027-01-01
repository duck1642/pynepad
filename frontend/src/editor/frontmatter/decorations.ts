import { foldEffect, foldedRanges, unfoldEffect } from '@codemirror/language'
import {
  EditorSelection,
  Prec,
  StateEffect,
  StateField,
  type EditorState,
  type Range,
  type Text,
  type Transaction,
} from '@codemirror/state'
import {
  Decoration,
  EditorView,
  keymap,
  type DecorationSet,
} from '@codemirror/view'
import { isReadMode } from '../readModeState.ts'
import {
  buildPassiveFrameLine,
  inspectLiveFrontmatter,
  type FrameLineData,
  type LiveFrontmatterInfo,
} from './analysis.ts'
import { FrontmatterFrameWidget, FrontmatterHeaderWidget } from './widgets.ts'

const HIDE_DECO = Decoration.replace({})

export const toggleFrontmatterWrapEffect = StateEffect.define<boolean | null>()

export const frontmatterWrappedField = StateField.define<boolean>({
  create: () => false,
  update(wrapped, tr) {
    for (const effect of tr.effects) {
      if (effect.is(toggleFrontmatterWrapEffect)) {
        return effect.value === null ? !wrapped : effect.value
      }
    }
    return wrapped
  },
})

export function selectionTouches(selection: EditorSelection, from: number, to: number): boolean {
  for (const range of selection.ranges) {
    if (range.from <= to && range.to >= from) return true
  }
  return false
}

export function buildLiveFrontmatterDecorations(
  state: { doc: Text; selection: EditorSelection; field?: <T>(f: StateField<T>, require?: false) => T | undefined; facet?: EditorState['facet'] },
  info: LiveFrontmatterInfo,
  wrapped = false,
  folded = false,
): DecorationSet {
  if (info.kind === 'none') return Decoration.none

  const { doc, selection } = state
  const ranges: Range<Decoration>[] = []
  const readOnlyMode = isReadMode(state)
  const isActive = (from: number, to: number) => !readOnlyMode && selectionTouches(selection, from, to)
  const blockActive = isActive(info.blockFrom, info.blockTo)

  // Inactive + unfolded (both wrapped and unwrapped): render single frame widget
  // with stationary header, fold toggle, clean text selection, and zero ghost --- rows.
  // Never emit FrontmatterFrameWidget while folded, otherwise Decoration.replace(blockFrom..blockTo) collides with the fold.
  if (!blockActive && !folded) {
    if (info.kind === 'invalid') {
      const rawBlock = doc.sliceString(info.blockFrom, info.blockTo)
      ranges.push(
        Decoration.replace({
          block: true,
          widget: new FrontmatterFrameWidget(rawBlock, info.blockFrom, info.blockTo, true, info.error, [], wrapped),
        }).range(info.blockFrom, info.blockTo),
      )
      return Decoration.set(ranges, true)
    }
    const openLine = doc.line(info.startLine)
    const bodyStartPos = info.endLine > info.startLine + 1 ? doc.line(info.startLine + 1).from : openLine.to
    const bodyEndPos = info.endLine > info.startLine + 1 ? Math.max(bodyStartPos, doc.line(info.endLine).from - 1) : openLine.to
    const rawInner = bodyEndPos > bodyStartPos ? doc.sliceString(bodyStartPos, bodyEndPos) : ''
    const frameLines: FrameLineData[] = []
    if (info.endLine > info.startLine + 1) {
      for (let n = info.startLine + 1; n < info.endLine; n++) {
        const line = doc.line(n)
        frameLines.push(buildPassiveFrameLine(line.from, line.to, line.text, info, n))
      }
    }
    ranges.push(
      Decoration.replace({
        block: true,
        widget: new FrontmatterFrameWidget(rawInner, bodyStartPos, bodyEndPos, false, '', frameLines, wrapped),
      }).range(info.blockFrom, info.blockTo),
    )
    return Decoration.set(ranges, true)
  }

  // Active OR folded: stationary header above editable/folded CodeMirror lines.
  ranges.push(
    Decoration.widget({
      widget: new FrontmatterHeaderWidget(wrapped, info.kind === 'invalid' ? info.error : '', folded),
      block: true,
      side: -1,
    }).range(info.blockFrom),
  )

  if (info.kind === 'invalid') {
    for (let n = info.startLine; n <= info.endLine; n++) {
      const line = doc.line(n)
      const classes = ['cm-lp-fm-line', 'cm-lp-fm-raw-line', 'cm-lp-fm-with-header']
      if (wrapped) classes.push('cm-lp-fm-wrapped')
      if (n === info.startLine) classes.push('cm-lp-fm-top')
      if (folded && n === info.startLine) classes.push('cm-lp-fm-folded-line')
      if (n === info.endLine || (folded && n === info.startLine)) classes.push('cm-lp-fm-bottom')
      if (isActive(line.from, line.to)) classes.push('cm-lp-fm-active-line')
      ranges.push(Decoration.line({ class: classes.join(' ') }).range(line.from))
    }
    return Decoration.set(ranges, true)
  }

  for (let n = info.startLine; n <= info.endLine; n++) {
    const line = doc.line(n)
    const active = isActive(line.from, line.to)
    const classes = ['cm-lp-fm-line', 'cm-lp-fm-with-header']
    if (wrapped) classes.push('cm-lp-fm-wrapped')
    if (n === info.startLine) classes.push('cm-lp-fm-top')
    if (folded && n === info.startLine) classes.push('cm-lp-fm-folded-line')
    if (n === info.endLine || (folded && n === info.startLine)) classes.push('cm-lp-fm-bottom')
    if (active) classes.push('cm-lp-fm-active-line')
    ranges.push(Decoration.line({ class: classes.join(' ') }).range(line.from))

    if (n === info.startLine || n === info.endLine) {
      const fenceFrom = n === info.startLine ? info.blockFrom : line.from
      if (line.to > fenceFrom) {
        const showFence = blockActive && !folded
        ranges.push((showFence ? Decoration.mark({ class: 'cm-lp-fm-punct' }) : HIDE_DECO).range(fenceFrom, line.to))
      }
    } else if (!info.multilineScalarLines.has(n)) {
      const dash = /^(\s*)-(?:\s|$)/.exec(line.text)
      if (dash) {
        const dashFrom = line.from + dash[1].length
        ranges.push(Decoration.mark({ class: 'cm-lp-fm-punct' }).range(dashFrom, dashFrom + 1))
      }
    }
  }

  for (const mark of info.marks) {
    if (mark.to > mark.from) {
      ranges.push(Decoration.mark({ class: mark.cls }).range(mark.from, mark.to))
    }
  }

  for (const scalar of info.scalars) {
    const { from, to, innerFrom, innerTo, canHideQuotes, links } = scalar
    if (canHideQuotes) {
      const line = doc.lineAt(from)
      const hasClosingQuoteAtEol = to === line.to && innerTo < to
      const showQuotes = isActive(from, to) || (hasClosingQuoteAtEol && isActive(line.from, line.to))
      if (showQuotes) {
        ranges.push(Decoration.mark({ class: 'cm-lp-fm-syntax' }).range(from, innerFrom))
        ranges.push(Decoration.mark({ class: 'cm-lp-fm-syntax' }).range(innerTo, to))
      } else {
        ranges.push(HIDE_DECO.range(from, innerFrom))
        ranges.push(HIDE_DECO.range(innerTo, to))
      }
    }

    for (const link of links) {
      const wholeQuotedLink = canHideQuotes && link.from === innerFrom && link.to === innerTo
      const linkActive = isActive(link.from, link.to) || (wholeQuotedLink && isActive(from, to))
      const linkAttrs: Record<string, string> = {
        'data-lp-href': link.href,
        title: `${link.href} (Ctrl+Click to open)`,
      }
      if (link.labelTo > link.labelFrom) {
        ranges.push(
          Decoration.mark({
            class: 'cm-lp-fm-link',
            attributes: linkAttrs,
          }).range(link.labelFrom, link.labelTo),
        )
      }
      if (linkActive) {
        if (link.labelFrom > link.from) {
          ranges.push(Decoration.mark({ class: 'cm-lp-fm-syntax', attributes: linkAttrs }).range(link.from, link.labelFrom))
        }
        if (link.urlFrom > link.labelTo) {
          ranges.push(Decoration.mark({ class: 'cm-lp-fm-syntax', attributes: linkAttrs }).range(link.labelTo, link.urlFrom))
        }
        if (link.urlTo > link.urlFrom) {
          ranges.push(Decoration.mark({ class: 'cm-lp-fm-dest', attributes: linkAttrs }).range(link.urlFrom, link.urlTo))
        }
        if (link.to > link.urlTo) {
          ranges.push(Decoration.mark({ class: 'cm-lp-fm-syntax', attributes: linkAttrs }).range(link.urlTo, link.to))
        }
      } else {
        if (link.labelFrom > link.from) {
          ranges.push(HIDE_DECO.range(link.from, link.labelFrom))
        }
        if (link.to > link.labelTo) {
          ranges.push(HIDE_DECO.range(link.labelTo, link.to))
        }
      }
    }
  }

  return Decoration.set(ranges, true)
}

function changeAffectsLiveFrontmatter(tr: Transaction, oldInfo: LiveFrontmatterInfo): boolean {
  const newFirstLine = tr.state.doc.line(1)
  const newOpenText = newFirstLine.text.startsWith('\uFEFF') ? newFirstLine.text.slice(1) : newFirstLine.text
  const newStartsWithFence = /^---[ \t]*$/.test(newOpenText)
  const oldEnd = oldInfo.kind === 'none' ? tr.startState.doc.line(1).to : oldInfo.blockTo

  let touched = false
  tr.changes.iterChanges((fromA, _toA, fromB, toB) => {
    if (touched) return
    if (fromA <= oldEnd || fromB <= newFirstLine.to) {
      touched = true
      return
    }
    if (oldInfo.kind === 'none' && newStartsWithFence) {
      const startLine = tr.state.doc.lineAt(fromB).number
      const endLine = tr.state.doc.lineAt(toB).number
      for (let n = startLine; n <= endLine; n++) {
        if (/^---[ \t]*$/.test(tr.state.doc.line(n).text)) {
          touched = true
          return
        }
      }
    }
  })
  return touched
}

type LiveFrontmatterState = {
  info: LiveFrontmatterInfo
  folded: boolean
  decos: DecorationSet
}

function isFrontmatterFolded(
  state: { field?: <T>(f: StateField<T>, require?: false) => T | undefined },
  info: LiveFrontmatterInfo,
): boolean {
  if (info.kind === 'none' || typeof state.field !== 'function') return false
  const ranges = foldedRanges(state as EditorState)
  let folded = false
  ranges.between(info.blockFrom, info.blockTo, () => {
    folded = true
    return false
  })
  return folded
}

const frontmatterArrowUpKeymap = Prec.highest(keymap.of([
  {
    key: 'ArrowUp',
    run(view) {
      const fmState = view.state.field(liveFrontmatterField, false)
      if (!fmState || fmState.info.kind === 'none' || fmState.folded) return false
      const wrapped = view.state.field(frontmatterWrappedField, false) ?? false
      if (wrapped) return false
      const sel = view.state.selection
      if (sel.ranges.length !== 1 || !sel.main.empty) return false
      const { info } = fmState
      if (selectionTouches(sel, info.blockFrom, info.blockTo)) return false

      const head = sel.main.head
      const curLine = view.state.doc.lineAt(head)
      if (curLine.number !== info.endLine + 1) return false

      const targetLine = view.state.doc.line(info.endLine)
      const col = head - curLine.from
      const targetPos = Math.min(targetLine.to, targetLine.from + col)
      view.dispatch({
        selection: { anchor: targetPos },
        scrollIntoView: true,
      })
      return true
    },
  },
  {
    key: 'End',
    run(view) {
      const fmState = view.state.field(liveFrontmatterField, false)
      if (!fmState || fmState.info.kind !== 'valid' || fmState.folded) return false
      const sel = view.state.selection
      if (sel.ranges.length !== 1) return false
      const { info } = fmState
      if (!selectionTouches(sel, info.blockFrom, info.blockTo)) return false

      const line = view.state.doc.lineAt(sel.main.head)
      if (line.number < info.startLine || line.number > info.endLine) return false
      const hasClosingQuoteAtEol = info.scalars.some(
        (s) => s.canHideQuotes && s.to === line.to && s.innerTo < s.to,
      )
      if (!hasClosingQuoteAtEol) return false
      if (sel.main.empty && sel.main.head === line.to) return false

      view.dispatch({
        selection: { anchor: line.to },
        scrollIntoView: true,
      })
      return true
    },
  },
]))

export const liveFrontmatterField = StateField.define<LiveFrontmatterState>({
  create(state) {
    const info = inspectLiveFrontmatter(state.doc)
    const wrapped = state.field(frontmatterWrappedField, false) ?? false
    const folded = isFrontmatterFolded(state, info)
    return {
      info,
      folded,
      decos: buildLiveFrontmatterDecorations(state, info, wrapped, folded),
    }
  },
  update(value, tr) {
    const wrapToggled = tr.effects.some((e) => e.is(toggleFrontmatterWrapEffect))
    const foldToggled = tr.effects.some((e) => e.is(foldEffect) || e.is(unfoldEffect))
    const readModeChanged = isReadMode(tr.startState) !== isReadMode(tr.state)
    const wrapped = tr.state.field(frontmatterWrappedField, false) ?? false
    if (!tr.docChanged && !tr.selection && !wrapToggled && !foldToggled && !readModeChanged) return value
    if (wrapToggled || readModeChanged) {
      const folded = isFrontmatterFolded(tr.state, value.info)
      return {
        info: value.info,
        folded,
        decos: buildLiveFrontmatterDecorations(tr.state, value.info, wrapped, folded),
      }
    }
    if (tr.docChanged) {
      const nextInfo = changeAffectsLiveFrontmatter(tr, value.info)
        ? inspectLiveFrontmatter(tr.state.doc)
        : value.info
      const folded = isFrontmatterFolded(tr.state, nextInfo)
      if (nextInfo !== value.info || folded !== value.folded || foldToggled) {
        return {
          info: nextInfo,
          folded,
          decos: buildLiveFrontmatterDecorations(tr.state, nextInfo, wrapped, folded),
        }
      }
      if (!tr.selection) return value
      if (nextInfo.kind === 'none') return value
      const oldTouched = selectionTouches(tr.startState.selection, nextInfo.blockFrom, nextInfo.blockTo)
      const newTouched = selectionTouches(tr.state.selection, nextInfo.blockFrom, nextInfo.blockTo)
      if (!oldTouched && !newTouched) return value
      return {
        info: nextInfo,
        folded,
        decos: buildLiveFrontmatterDecorations(tr.state, nextInfo, wrapped, folded),
      }
    }
    const { info } = value
    if (info.kind === 'none') return value
    const folded = isFrontmatterFolded(tr.state, info)
    if (foldToggled || folded !== value.folded) {
      return {
        info,
        folded,
        decos: buildLiveFrontmatterDecorations(tr.state, info, wrapped, folded),
      }
    }
    const oldTouched = selectionTouches(tr.startState.selection, info.blockFrom, info.blockTo)
    const newTouched = selectionTouches(tr.state.selection, info.blockFrom, info.blockTo)
    if (!oldTouched && !newTouched) return value
    return {
      info,
      folded,
      decos: buildLiveFrontmatterDecorations(tr.state, info, wrapped, folded),
    }
  },
  provide: (field) => [
    EditorView.decorations.from(field, (v) => v.decos),
    frontmatterArrowUpKeymap,
  ],
})
