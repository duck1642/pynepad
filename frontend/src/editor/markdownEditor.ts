import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { ensureSyntaxTree, foldNodeProp, syntaxTree } from '@codemirror/language'
import type { MarkdownExtension } from '@lezer/markdown'
import { countColumn, EditorSelection, EditorState, Prec, RangeSetBuilder, StateEffect, StateField, Transaction, type Extension, type Range } from '@codemirror/state'
import { Decoration, EditorView, gutterLineClass, GutterMarker, keymap, ViewPlugin, type DecorationSet, type KeyBinding, type ViewUpdate } from '@codemirror/view'
import type { SyntaxNode } from '@lezer/common'
import { classHighlighter, highlightTree } from '@lezer/highlight'
import {
  createBaseEditorExtensions,
  lineNumbersExtension,
  resolveCodeLanguage,
  tabSizeExtension,
  wordWrapExtension,
} from './editorCore'
import { findFrontmatterBounds } from './frontmatter'
import { highlightMarkdown } from './highlightSyntax'

export { lineNumbersExtension, tabSizeExtension, wordWrapExtension }

type MarkerPositions = { opening: number; closing: number }

function resolveItalicMarkers(
  state: EditorState,
  from: number,
  to: number,
  markers: MarkerPositions,
): MarkerPositions | null {
  const { opening, closing } = markers
  if (opening + 1 === closing) return markers
  const isStar = (pos: number) => pos >= 0 && pos < state.doc.length && state.sliceDoc(pos, pos + 1) === '*'
  if (![opening - 1, opening + 1, closing - 1, closing + 1].some(isStar)) return markers

  // Markdown can assign adjacent stars to distinct emphasis and strong emphasis nodes.
  const tree = ensureSyntaxTree(state, to)
  for (let node = tree?.resolveInner(from, 1) ?? null; node; node = node.parent) {
    if (node.name !== 'Emphasis') continue
    const open = node.firstChild
    const close = node.lastChild
    if (open?.name !== 'EmphasisMark' || close?.name !== 'EmphasisMark') continue
    if (!isStar(open.from) || !isStar(close.from)) continue
    const includesMarkers = open.from === from && close.to === to
    const betweenMarkers = open.to <= from && to <= close.from
      && /^\**$/.test(state.sliceDoc(open.to, from)) && /^\**$/.test(state.sliceDoc(to, close.from))
    if (includesMarkers || betweenMarkers) return { opening: open.from, closing: close.from }
  }
  return null
}

export function wrapSelection(marker: string): (view: EditorView) => boolean {
  return (view) => {
    if (view.state.readOnly) return false
    const length = marker.length
    const { state } = view
    const changes = state.changeByRange((range) => {
      const before = state.sliceDoc(Math.max(0, range.from - length), range.from)
      const after = state.sliceDoc(range.to, Math.min(state.doc.length, range.to + length))
      let markers: MarkerPositions | null = null
      if (before === marker && after === marker) {
        markers = { opening: range.from - length, closing: range.to }
      } else if (range.to - range.from >= length * 2) {
        const start = state.sliceDoc(range.from, range.from + length)
        const end = state.sliceDoc(range.to - length, range.to)
        if (start === marker && end === marker) {
          markers = { opening: range.from, closing: range.to - length }
        }
      }
      if (markers && marker === '*' && !range.empty) {
        markers = resolveItalicMarkers(state, range.from, range.to, markers)
      }
      if (markers) {
        const { opening, closing } = markers
        const changes = state.changes([
          { from: opening, to: opening + length },
          { from: closing, to: closing + length },
        ])
        return {
          changes,
          range: EditorSelection.range(changes.mapPos(range.from), changes.mapPos(range.to)),
        }
      }
      if (range.empty) {
        return {
          changes: { from: range.from, to: range.to, insert: `${marker}${marker}` },
          range: EditorSelection.cursor(range.from + length),
        }
      }
      return {
        changes: [
          { from: range.from, insert: marker },
          { from: range.to, insert: marker },
        ],
        range: EditorSelection.range(range.from + length, range.to + length),
      }
    })
    view.dispatch(changes)
    return true
  }
}

export function insertLink(view: EditorView): boolean {
  if (view.state.readOnly) return false
  const changes = view.state.changeByRange((range) => {
    if (range.empty) {
      const urlStart = range.from + 7
      return {
        changes: { from: range.from, to: range.to, insert: '[link](url)' },
        range: EditorSelection.range(urlStart, urlStart + 3),
      }
    }
    const urlStart = range.to + 3
    return {
      changes: [
        { from: range.from, insert: '[' },
        { from: range.to, insert: '](url)' },
      ],
      range: EditorSelection.range(urlStart, urlStart + 3),
    }
  })
  view.dispatch(changes)
  return true
}

const markdownShortcuts = [
  { key: 'Mod-b', run: wrapSelection('**') },
  { key: 'Mod-i', run: wrapSelection('*') },
  { key: 'Mod-e', run: wrapSelection('`') },
  { key: 'Mod-k', run: insertLink },
]

class HeadingGutterMarker extends GutterMarker {
  elementClass: string
  constructor(level: 1 | 2 | 3) {
    super()
    this.elementClass = `cm-gutter-heading-${level}`
  }
}

class FrontmatterGutterMarker extends GutterMarker {
  elementClass = 'cm-gutter-frontmatter'
}

const frontmatterGutterMarker = new FrontmatterGutterMarker()

const headingGutterMarkers: Record<1 | 2 | 3, HeadingGutterMarker> = {
  1: new HeadingGutterMarker(1),
  2: new HeadingGutterMarker(2),
  3: new HeadingGutterMarker(3),
}

const HEADING_NODE_LEVELS: Record<string, 1 | 2 | 3> = {
  ATXHeading1: 1,
  SetextHeading1: 1,
  ATXHeading2: 2,
  SetextHeading2: 2,
  ATXHeading3: 3,
}

const yamlLine = Decoration.line({ class: 'cm-yaml-line' })
const listLine = Decoration.line({ class: 'cm-list-item' })
const listItemStart = Decoration.line({ class: 'cm-list-item-start' })
const listIndent = Decoration.mark({ class: 'cm-list-indent' })

function buildMarkdownLineStyles(state: EditorState) {
  const builder = new RangeSetBuilder<GutterMarker>()
  const tree = syntaxTree(state)
  // A closing YAML fence can make the Markdown highlighter style the entire
  // mapping as a Setext heading. Scope the typography reset to bounded YAML.
  const fm = findFrontmatterBounds(state.doc.toString())
  const styleRanges: Range<Decoration>[] = []
  const listContentStarts = new Map<number, number>()
  let lastLineFrom = -1
  if (fm) {
    const firstFrom = state.doc.line(1).from
    builder.add(firstFrom, firstFrom, frontmatterGutterMarker)
    lastLineFrom = firstFrom
    const last = state.doc.lineAt(fm.closeFrom).number
    for (let n = 1; n <= last; n++) {
      const { from } = state.doc.line(n)
      styleRanges.push(yamlLine.range(from))
    }
  }
  const styledListLines = new Set<number>()
  const listLineNumbers = new Set<number>()
  const ancestorColsByLine = new Map<number, { cols: number[]; indent: number }>()
  const activeLineNum = state.doc.lineAt(state.selection.main.head).number

  const recordListLine = (
    line: { from: number; number: number; text: string },
    wsEnd: number,
    startParent: SyntaxNode | null,
    isMarkerLine: boolean,
  ) => {
    if (styledListLines.has(line.from)) return
    styledListLines.add(line.from)
    listLineNumbers.add(line.number)
    styleRanges.push(listLine.range(line.from))
    if (isMarkerLine && listLineNumbers.has(line.number - 1)) {
      styleRanges.push(listItemStart.range(line.from))
    }
    const prefix = line.text.slice(0, wsEnd - line.from)
    if (!prefix || !/^[ \t]+$/.test(prefix)) return
    const indent = countColumn(prefix, state.tabSize)
    const columns = new Set<number>()
    for (let parent = startParent; parent; parent = parent.parent) {
      if (parent.name !== 'ListItem') continue
      const marker = parent.getChild('ListMark')
      if (!marker) continue
      const start = state.doc.lineAt(marker.from)
      const column = countColumn(start.text, state.tabSize, marker.from - start.from)
      if (column < indent) columns.add(column)
    }
    if (columns.size) {
      const sorted = [...columns].sort((a, b) => a - b)
      ancestorColsByLine.set(line.number, { cols: sorted, indent })
    }
    styleRanges.push(listIndent.range(line.from, wsEnd))
  }

  const listEntries: Array<{
    line: { from: number; to: number; number: number; text: string }
    wsEnd: number
    parent: SyntaxNode | null
    isMarker: boolean
    contentStart: number | null
  }> = []

  tree.iterate({
    enter(node) {
      if (fm && node.to <= fm.blockTo) return false
      if (node.name === 'ListMark') {
        const line = state.doc.lineAt(node.from)
        const prefix = line.text.slice(0, node.from - line.from)
        if (!/^[ \t]*$/.test(prefix)) return
        const listItem = node.node.parent
        const taskMarker = listItem?.getChild('Task')?.getChild('TaskMarker')
        const markerEnd = taskMarker && taskMarker.to <= line.to ? taskMarker.to : node.to
        const afterWs = line.text.slice(markerEnd - line.from).match(/^[ \t]*/)?.[0].length ?? 0
        const contentStart = markerEnd + afterWs
        listEntries.push({
          line,
          wsEnd: node.from,
          parent: listItem?.parent ?? null,
          isMarker: true,
          contentStart: contentStart > line.from && contentStart < line.to ? contentStart : null,
        })
        return
      }
      if ((node.name === 'Paragraph' || node.name === 'Task') && node.node.parent?.name === 'ListItem') {
        const listItem = node.node.parent
        const firstLine = state.doc.lineAt(node.from).number
        const lastLine = state.doc.lineAt(node.to).number
        for (let n = firstLine; n <= lastLine; n++) {
          const line = state.doc.line(n)
          const wsLen = line.text.match(/^[ \t]+/)?.[0].length ?? 0
          if (wsLen > 0 && wsLen < line.text.length) {
            listEntries.push({
              line,
              wsEnd: line.from + wsLen,
              parent: listItem.parent,
              isMarker: false,
              contentStart: line.from + wsLen,
            })
          }
        }
        return
      }
      const level = HEADING_NODE_LEVELS[node.name]
      if (!level) return
      const firstLine = state.doc.lineAt(node.from).number
      const lastLine = state.doc.lineAt(node.to).number
      for (let number = firstLine; number <= lastLine; number++) {
        const line = state.doc.line(number)
        if (line.from <= lastLineFrom) continue
        builder.add(line.from, line.from, headingGutterMarkers[level])
        styleRanges.push(Decoration.line({ class: `cm-md-h${level}` }).range(line.from))
        lastLineFrom = line.from
      }
      return false
    },
  })

  listEntries.sort((a, b) => a.line.from - b.line.from || (a.isMarker ? -1 : 1))
  for (const entry of listEntries) {
    if (styledListLines.has(entry.line.from)) continue
    recordListLine(entry.line, entry.wsEnd, entry.parent, entry.isMarker)
    if (entry.contentStart !== null && entry.contentStart > entry.line.from && entry.contentStart < entry.line.to) {
      listContentStarts.set(entry.line.from, entry.contentStart)
    }
  }

  const activeMeta = ancestorColsByLine.get(activeLineNum)
  const activeGuideCol = activeMeta && activeMeta.cols.length > 0
    ? activeMeta.cols[activeMeta.cols.length - 1]
    : null

  let activeGuideStartLine = -1
  let activeGuideEndLine = -1
  if (activeGuideCol !== null) {
    activeGuideStartLine = activeLineNum
    while (activeGuideStartLine > 1) {
      const prev = ancestorColsByLine.get(activeGuideStartLine - 1)
      if (!prev || !prev.cols.includes(activeGuideCol)) break
      activeGuideStartLine--
    }
    activeGuideEndLine = activeLineNum
    while (activeGuideEndLine < state.doc.lines) {
      const next = ancestorColsByLine.get(activeGuideEndLine + 1)
      if (!next || !next.cols.includes(activeGuideCol)) break
      activeGuideEndLine++
    }
  }

  for (const [lineNum, meta] of ancestorColsByLine) {
    const line = state.doc.line(lineNum)
    const guides = meta.cols.map((column) => {
      const isActiveCol = activeGuideCol !== null
        && column === activeGuideCol
        && lineNum >= activeGuideStartLine
        && lineNum <= activeGuideEndLine
      const color = isActiveCol ? 'var(--guide-active)' : 'var(--guide)'
      return `linear-gradient(${color}, ${color}) ${column}ch 0 / 1px 100% no-repeat`
    })
    styleRanges.push(Decoration.line({
      class: 'cm-list-guide',
      attributes: { style: `--list-guides: ${guides.join(',')}` },
    }).range(line.from))
  }

  return { gutter: builder.finish(), styles: Decoration.set(styleRanges, true), listContentStarts }
}

const setListWrapIndents = StateEffect.define<Map<number, number>>()

const listWrapIndentField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setListWrapIndents)) {
        const ranges: Range<Decoration>[] = []
        for (const [lineFrom, px] of effect.value) {
          if (px > 0 && lineFrom >= 0 && lineFrom <= tr.state.doc.length) {
            ranges.push(Decoration.line({ attributes: { style: `--list-wrap-indent: ${px}px` } }).range(lineFrom))
          }
        }
        return Decoration.set(ranges, true)
      }
    }
    return tr.docChanged ? value.map(tr.changes) : value
  },
  provide: (field) => EditorView.decorations.from(field),
})

function indentMapsEqual(a: Map<number, number>, b: Map<number, number>): boolean {
  if (a.size !== b.size) return false
  for (const [k, v] of a) {
    const other = b.get(k)
    if (other === undefined || Math.abs(v - other) > 0.5) return false
  }
  return true
}

function findLineElement(view: EditorView, pos: number): HTMLElement | null {
  try {
    const dom = view.domAtPos(pos).node
    const el = dom instanceof HTMLElement ? dom : dom.parentElement
    return el?.closest('.cm-line') as HTMLElement | null
  } catch {
    return null
  }
}

const listHangingIndentPlugin = ViewPlugin.fromClass(class {
  lastMeasured = new Map<number, number>()
  scheduled = false
  pendingDispatch = false
  forceDispatch = false
  destroyed = false

  constructor(view: EditorView) {
    this.schedule(view)
  }

  destroy() {
    this.destroyed = true
  }

  update(update: ViewUpdate) {
    const reconfigured = update.transactions.some((tr) => tr.reconfigured)
    if (reconfigured) {
      this.forceDispatch = true
    }
    if (
      update.docChanged
      || update.viewportChanged
      || update.geometryChanged
      || update.selectionSet
      || reconfigured
      || update.startState.tabSize !== update.state.tabSize
      || syntaxTree(update.startState) !== syntaxTree(update.state)
    ) {
      this.schedule(update.view)
    }
  }

  schedule(view: EditorView) {
    if (this.scheduled || this.destroyed) return
    this.scheduled = true
    view.requestMeasure({
      key: 'list-hanging-indent',
      read: (currentView) => {
        this.scheduled = false
        const measured = new Map<number, number>()
        if (this.destroyed || !currentView.contentDOM.classList.contains('cm-lineWrapping')) return measured
        const contentStarts = currentView.state.field(markdownLineStyles).listContentStarts
        if (!contentStarts.size) return measured
        const seen = new Set<number>()
        for (const range of currentView.visibleRanges) {
          let line = currentView.state.doc.lineAt(range.from)
          while (line.from <= range.to) {
            if (!seen.has(line.from)) {
              seen.add(line.from)
              const contentStart = contentStarts.get(line.from)
              if (contentStart !== undefined) {
                const lineEl = findLineElement(currentView, line.from)
                const contentCoords = currentView.coordsAtPos(contentStart, 1)
                if (lineEl && contentCoords) {
                  const lineRect = lineEl.getBoundingClientRect()
                  const rawIndent = contentCoords.left - (lineRect.left + 2)
                  if (Number.isFinite(rawIndent) && rawIndent > 0.5) {
                    const available = Math.max(0, lineEl.clientWidth - 4)
                    const maxIndent = Math.max(0, Math.min(available - 120, available * 0.65))
                    const capped = rawIndent > maxIndent
                      ? (maxIndent >= 24 ? Math.floor(maxIndent) : 0)
                      : Math.round(rawIndent * 10) / 10
                    if (capped > 0.5) measured.set(line.from, capped)
                  }
                }
              }
            }
            if (line.to >= range.to || line.to >= currentView.state.doc.length) break
            line = currentView.state.doc.lineAt(line.to + 1)
          }
        }
        return measured
      },
      write: (measured, currentView) => {
        if (this.destroyed) return
        if (!this.forceDispatch && indentMapsEqual(measured, this.lastMeasured)) return
        this.forceDispatch = false
        this.lastMeasured = measured
        if (this.pendingDispatch) return
        this.pendingDispatch = true
        queueMicrotask(() => {
          this.pendingDispatch = false
          if (this.destroyed) return
          currentView.dispatch({
            effects: setListWrapIndents.of(this.lastMeasured),
            annotations: Transaction.addToHistory.of(false),
          })
        })
      },
    })
  }
})

export const markdownLineStyles = StateField.define<ReturnType<typeof buildMarkdownLineStyles>>({
  create: buildMarkdownLineStyles,
  update(value, tr) {
    const lineChanged = tr.selection !== undefined
      && tr.startState.doc.lineAt(tr.startState.selection.main.head).number
        !== tr.state.doc.lineAt(tr.state.selection.main.head).number
    if (
      !tr.docChanged
      && !lineChanged
      && !tr.reconfigured
      && tr.startState.tabSize === tr.state.tabSize
      && syntaxTree(tr.startState) === syntaxTree(tr.state)
    ) {
      return value
    }
    return buildMarkdownLineStyles(tr.state)
  },
  provide: (field) => [
    gutterLineClass.from(field, value => value.gutter),
    EditorView.decorations.from(field, value => value.styles),
  ],
})

function createSmartListKeymap(): KeyBinding[] {
  const getListLineInfo = (lineText: string) => {
    const taskMatch = /^([ \t]*)([-+*])([ \t]+)(\[[ xX]\])([ \t]+)?(.*)$/.exec(lineText)
    if (taskMatch) {
      return {
        kind: 'task' as const,
        indent: taskMatch[1],
        marker: taskMatch[2],
        afterMarker: taskMatch[3],
        checkbox: taskMatch[4],
        afterCheckbox: taskMatch[5] ?? ' ',
        content: taskMatch[6] ?? '',
        prefixLen: taskMatch[1].length + taskMatch[2].length + taskMatch[3].length + taskMatch[4].length + (taskMatch[5]?.length ?? 0),
      }
    }
    const bulletMatch = /^([ \t]*)([-+*])([ \t]+)(.*)$/.exec(lineText)
    if (bulletMatch) {
      return {
        kind: 'bullet' as const,
        indent: bulletMatch[1],
        marker: bulletMatch[2],
        afterMarker: bulletMatch[3],
        content: bulletMatch[4] ?? '',
        prefixLen: bulletMatch[1].length + bulletMatch[2].length + bulletMatch[3].length,
      }
    }
    const ordMatch = /^([ \t]*)(\d+)([.)])([ \t]+)(.*)$/.exec(lineText)
    if (ordMatch) {
      return {
        kind: 'ordered' as const,
        indent: ordMatch[1],
        num: Number(ordMatch[2]),
        punct: ordMatch[3],
        afterMarker: ordMatch[4],
        content: ordMatch[5] ?? '',
        prefixLen: ordMatch[1].length + ordMatch[2].length + ordMatch[3].length + ordMatch[4].length,
      }
    }
    return null
  }

  const outdentOne = (indent: string, tabSize: number): string => {
    if (indent.endsWith('\t')) return indent.slice(0, -1)
    const take = Math.min(indent.length, tabSize)
    return indent.slice(0, indent.length - take)
  }

  const countBlockquotePrefix = (line: string): { depth: number; rest: string } => {
    let depth = 0
    let i = 0
    while (i < line.length) {
      let j = i
      let spaces = 0
      while (j < line.length && (line[j] === ' ' || line[j] === '\t')) {
        spaces += line[j] === '\t' ? 4 - (spaces % 4) : 1
        j++
        if (spaces > 3) break
      }
      if (spaces <= 3 && line[j] === '>') {
        depth++
        j++
        if (line[j] === ' ' || line[j] === '\t') j++
        i = j
      } else {
        break
      }
    }
    return { depth, rest: line.slice(i) }
  }

  const isInsideFencedCodeFallback = (state: EditorState, pos: number): boolean => {
    const targetLineNum = state.doc.lineAt(pos).number
    let open: { char: string; len: number; quoteDepth: number } | null = null
    const iter = state.doc.iterLines(1, targetLineNum)
    while (!iter.next().done) {
      const line = iter.value
      if (!open && !line.includes('```') && !line.includes('~~~')) continue
      if (open && open.quoteDepth === 0 && !line.includes(open.char === '`' ? '```' : '~~~')) continue

      const { depth, rest } = countBlockquotePrefix(line)
      if (open && depth < open.quoteDepth) open = null

      const match = /^([ \t]*)(`{3,}|~{3,})(.*)$/.exec(rest)
      if (!match) continue
      const marker = match[2]
      const info = match[3]
      const char = marker[0]
      if (!open) {
        if (char === '`' && info.includes('`')) continue
        open = { char, len: marker.length, quoteDepth: depth }
      } else if (depth === open.quoteDepth && char === open.char && marker.length >= open.len && /^[ \t]*$/.test(info)) {
        open = null
      }
    }
    if (!open) return false
    if (open.quoteDepth > 0 && countBlockquotePrefix(state.doc.line(targetLineNum).text).depth < open.quoteDepth) {
      return false
    }
    return true
  }

  const isInsideFencedCode = (state: EditorState, pos: number): boolean => {
    const tree = ensureSyntaxTree(state, pos, 50)
    if (tree) {
      for (let node: SyntaxNode | null = tree.resolveInner(pos, -1); node; node = node.parent) {
        if (node.name === 'FencedCode') return true
      }
      return false
    }
    return isInsideFencedCodeFallback(state, pos)
  }

  const selectedUniqueListLines = (state: EditorState) => {
    const lineNums = new Set<number>()
    const lines = []
    for (const range of state.selection.ranges) {
      const first = state.doc.lineAt(range.from)
      let last = state.doc.lineAt(range.to)
      if (range.to > range.from && range.to === last.from) last = state.doc.line(last.number - 1)
      for (let n = first.number; n <= last.number; n++) {
        if (!lineNums.has(n)) {
          lineNums.add(n)
          lines.push(state.doc.line(n))
        }
      }
    }
    lines.sort((a, b) => a.number - b.number)
    const nonBlank = lines.filter(line => line.text.trim() !== '')
    if (!nonBlank.length) return null
    const entries = nonBlank.map(line => ({ line, info: getListLineInfo(line.text) }))
    if (entries.some(entry => !entry.info)) return null
    return entries as Array<{ line: typeof nonBlank[number]; info: NonNullable<ReturnType<typeof getListLineInfo>> }>
  }

  return [
    {
      key: 'Enter',
      run(view) {
        if (view.state.readOnly) return false
        const { state } = view
        const sel = state.selection.main
        if (!sel.empty) return false
        if (isInsideFencedCode(state, sel.head)) return false
        const line = state.doc.lineAt(sel.head)
        const info = getListLineInfo(line.text)
        if (!info) return false
        if (sel.head - line.from < info.prefixLen) return false

        if (info.content.trim() === '') {
          if (info.indent.length > 0) {
            const nextIndent = outdentOne(info.indent, state.tabSize)
            const delta = info.indent.length - nextIndent.length
            view.dispatch({
              changes: { from: line.from, to: line.from + info.indent.length, insert: nextIndent },
              selection: EditorSelection.cursor(sel.head - delta),
              userEvent: 'input',
            })
            return true
          }
          view.dispatch({
            changes: { from: line.from, to: line.to, insert: '' },
            selection: EditorSelection.cursor(line.from),
            userEvent: 'delete',
          })
          return true
        }

        let nextPrefix = ''
        if (info.kind === 'task') {
          nextPrefix = `${info.indent}${info.marker}${info.afterMarker}[ ] `
        } else if (info.kind === 'bullet') {
          nextPrefix = `${info.indent}${info.marker}${info.afterMarker}`
        } else {
          nextPrefix = `${info.indent}${info.num + 1}${info.punct}${info.afterMarker}`
        }
        view.dispatch({
          changes: { from: sel.head, to: sel.head, insert: `\n${nextPrefix}` },
          selection: EditorSelection.cursor(sel.head + 1 + nextPrefix.length),
          scrollIntoView: true,
          userEvent: 'input',
        })
        return true
      },
    },
    {
      key: 'Tab',
      run(view) {
        if (view.state.readOnly) return false
        const { state } = view
        const entries = selectedUniqueListLines(state)
        if (!entries) return false
        const unit = ' '.repeat(state.tabSize)
        const changes = entries.map(({ line }) => ({ from: line.from, insert: unit }))
        const changeSet = state.changes(changes)
        const nextRanges = state.selection.ranges.map(range =>
          EditorSelection.range(changeSet.mapPos(range.anchor, 1), changeSet.mapPos(range.head, 1)),
        )
        view.dispatch({
          changes: changeSet,
          selection: EditorSelection.create(nextRanges, state.selection.mainIndex),
          userEvent: 'input.indent',
        })
        return true
      },
    },
    {
      key: 'Shift-Tab',
      run(view) {
        if (view.state.readOnly) return false
        const { state } = view
        const entries = selectedUniqueListLines(state)
        if (!entries || entries.every(({ info }) => info.indent.length === 0)) return false
        const changes = entries.flatMap(({ line, info }) => {
          if (!info.indent.length) return []
          const nextIndent = outdentOne(info.indent, state.tabSize)
          return [{ from: line.from, to: line.from + info.indent.length, insert: nextIndent }]
        })
        const changeSet = state.changes(changes)
        const nextRanges = state.selection.ranges.map(range =>
          EditorSelection.range(changeSet.mapPos(range.anchor, 1), changeSet.mapPos(range.head, 1)),
        )
        view.dispatch({
          changes: changeSet,
          selection: EditorSelection.create(nextRanges, state.selection.mainIndex),
          userEvent: 'delete.dedent',
        })
        return true
      },
    },
    {
      key: 'Backspace',
      run(view) {
        if (view.state.readOnly) return false
        const { state } = view
        const sel = state.selection.main
        if (!sel.empty) return false
        const line = state.doc.lineAt(sel.head)
        const info = getListLineInfo(line.text)
        if (!info) return false
        if (sel.head - line.from === info.prefixLen && info.content === '') {
          view.dispatch({
            changes: { from: line.from, to: line.to, insert: info.indent },
            selection: EditorSelection.cursor(line.from + info.indent.length),
            userEvent: 'delete',
          })
          return true
        }
        return false
      },
    },
  ]
}

const frontmatterMarkdownExtension: MarkdownExtension = {
  defineNodes: [{ name: 'Frontmatter', block: true }],
  props: [
    foldNodeProp.add({
      Frontmatter: (node, state) => {
        const openLine = state.doc.lineAt(node.from)
        return node.to > openLine.to ? { from: openLine.to, to: node.to } : null
      },
    }),
  ],
  parseBlock: [
    {
      name: 'Frontmatter',
      before: 'HorizontalRule',
      parse(cx, line) {
        if (cx.lineStart !== 0 && cx.lineStart !== 1) return false
        const input = (cx as unknown as { input?: { read(from: number, to: number): string; length: number } }).input
        if (!input || typeof input.read !== 'function') return false
        if (cx.lineStart === 1 && input.read(0, 1) !== '\uFEFF') return false
        const openText = cx.lineStart === 0 && line.text.startsWith('\uFEFF') ? line.text.slice(1) : line.text
        if (!/^---[ \t]*$/.test(openText)) return false

        const openFrom = cx.lineStart === 0 && line.text.startsWith('\uFEFF') ? 1 : cx.lineStart
        const maxScan = Math.min(input.length, openFrom + 65_536)
        const slice = input.read(openFrom, maxScan)
        const bounds = findFrontmatterBounds(slice)
        if (!bounds) return false

        const closeTo = openFrom + bounds.blockTo
        const bodyStart = openFrom + bounds.bodyStart
        cx.addElement(cx.elt('Frontmatter', openFrom, closeTo))
        while (cx.lineStart < bodyStart) {
          if (!cx.nextLine()) break
        }
        return true
      },
    },
  ],
}

export function createMarkdownEditorExtensions(extra: Extension[]): Extension[] {
  return createBaseEditorExtensions(
    [
      // Keep structural folding while treating ordinary multiline paragraphs as text.
      markdown({
        base: markdownLanguage,
        codeLanguages: resolveCodeLanguage,
        extensions: [
          frontmatterMarkdownExtension,
          highlightMarkdown,
          { props: [foldNodeProp.add({ Paragraph: () => null })] },
        ],
      }),
      Prec.highest(keymap.of(createSmartListKeymap())),
      markdownLineStyles,
      listWrapIndentField,
      listHangingIndentPlugin,
      ...extra,
    ],
    markdownShortcuts,
  )
}

export async function highlightCodeElement(codeEl: HTMLElement, langName: string): Promise<void> {
  const desc = resolveCodeLanguage(langName)
  if (!desc) return
  const source = codeEl.textContent ?? ''
  if (!source) return
  const support = await desc.load()
  if (!codeEl.isConnected || codeEl.textContent !== source) return
  const tree = support.language.parser.parse(source)
  const fragment = document.createDocumentFragment()
  let pos = 0
  highlightTree(tree, classHighlighter, (from, to, classes) => {
    if (from > pos) fragment.appendChild(document.createTextNode(source.slice(pos, from)))
    const span = document.createElement('span')
    span.className = classes
    span.textContent = source.slice(from, to)
    fragment.appendChild(span)
    pos = to
  })
  if (pos < source.length) fragment.appendChild(document.createTextNode(source.slice(pos)))
  codeEl.replaceChildren(fragment)
}
