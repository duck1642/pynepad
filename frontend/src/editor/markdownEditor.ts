import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { ensureSyntaxTree, foldNodeProp, syntaxTree } from '@codemirror/language'
import { countColumn, EditorSelection, EditorState, RangeSetBuilder, StateEffect, StateField, type Extension, type Range } from '@codemirror/state'
import { Decoration, EditorView, gutterLineClass, GutterMarker, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view'
import { classHighlighter, highlightTree } from '@lezer/highlight'
import {
  createBaseEditorExtensions,
  lineNumbersExtension,
  resolveCodeLanguage,
  tabSizeExtension,
  wordWrapExtension,
} from './editorCore'
import { findFrontmatterBounds } from './frontmatter'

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

function wrapSelection(marker: string): (view: EditorView) => boolean {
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

function insertLink(view: EditorView): boolean {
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
const listIndent = Decoration.mark({ class: 'cm-list-indent' })

function buildMarkdownLineStyles(state: EditorState) {
  const builder = new RangeSetBuilder<GutterMarker>()
  const tree = syntaxTree(state)
  // A closing YAML fence can make the Markdown highlighter style the entire
  // mapping as a Setext heading. Scope the typography reset to bounded YAML.
  const fm = findFrontmatterBounds(state.doc.toString())
  const styleRanges: Range<Decoration>[] = []
  const listContentStarts = new Map<number, number>()
  if (fm) {
    const last = state.doc.lineAt(fm.closeFrom).number
    for (let n = 1; n <= last; n++) {
      const { from } = state.doc.line(n)
      styleRanges.push(yamlLine.range(from))
    }
  }
  let lastLineFrom = -1
  const styledListLines = new Set<number>()
  const addListIndentAndGuides = (line: { from: number; text: string }, wsEnd: number, startParent: typeof tree.topNode | null) => {
    if (styledListLines.has(line.from)) return
    styledListLines.add(line.from)
    styleRanges.push(listLine.range(line.from))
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
      const guides = [...columns].map(column =>
        `linear-gradient(var(--guide), var(--guide)) ${column + 0.5}ch 0 / 1px 100% no-repeat`,
      )
      styleRanges.push(Decoration.line({
        class: 'cm-list-guide',
        attributes: { style: `--list-guides: ${guides.join(',')}` },
      }).range(line.from))
    }
    styleRanges.push(listIndent.range(line.from, wsEnd))
  }
  tree.iterate({
    enter(node) {
      if (fm && node.to <= fm.blockTo) return false
      if (node.name === 'ListMark') {
        const line = state.doc.lineAt(node.from)
        const prefix = line.text.slice(0, node.from - line.from)
        if (!/^[ \t]*$/.test(prefix)) return
        addListIndentAndGuides(line, node.from, node.node.parent?.parent ?? null)
        const listItem = node.node.parent
        const taskMarker = listItem?.getChild('Task')?.getChild('TaskMarker')
        const markerEnd = taskMarker && taskMarker.to <= line.to ? taskMarker.to : node.to
        const afterWs = line.text.slice(markerEnd - line.from).match(/^[ \t]*/)?.[0].length ?? 0
        const contentStart = markerEnd + afterWs
        if (contentStart > line.from && contentStart < line.to) {
          listContentStarts.set(line.from, contentStart)
        }
        return
      }
      if ((node.name === 'Paragraph' || node.name === 'Task') && node.node.parent?.name === 'ListItem') {
        const listItem = node.node.parent
        const firstLine = state.doc.lineAt(node.from).number
        const lastLine = state.doc.lineAt(node.to).number
        for (let n = firstLine; n <= lastLine; n++) {
          const line = state.doc.line(n)
          if (styledListLines.has(line.from)) continue
          const wsLen = line.text.match(/^[ \t]+/)?.[0].length ?? 0
          if (wsLen > 0 && wsLen < line.text.length) {
            addListIndentAndGuides(line, line.from + wsLen, listItem.parent)
            listContentStarts.set(line.from, line.from + wsLen)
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
        lastLineFrom = line.from
      }
      return false
    },
  })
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
  destroyed = false

  constructor(view: EditorView) {
    this.schedule(view)
  }

  destroy() {
    this.destroyed = true
  }

  update(update: ViewUpdate) {
    if (
      update.docChanged
      || update.viewportChanged
      || update.geometryChanged
      || update.selectionSet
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
        if (this.destroyed || indentMapsEqual(measured, this.lastMeasured)) return
        this.lastMeasured = measured
        if (this.pendingDispatch) return
        this.pendingDispatch = true
        queueMicrotask(() => {
          this.pendingDispatch = false
          if (this.destroyed) return
          currentView.dispatch({ effects: setListWrapIndents.of(this.lastMeasured) })
        })
      },
    })
  }
})

const markdownLineStyles = StateField.define<ReturnType<typeof buildMarkdownLineStyles>>({
  create: buildMarkdownLineStyles,
  update(value, tr) {
    if (!tr.docChanged && tr.startState.tabSize === tr.state.tabSize && syntaxTree(tr.startState) === syntaxTree(tr.state)) return value
    return buildMarkdownLineStyles(tr.state)
  },
  provide: (field) => [
    gutterLineClass.from(field, value => value.gutter),
    EditorView.decorations.from(field, value => value.styles),
  ],
})

export function createMarkdownEditorExtensions(extra: Extension[]): Extension[] {
  return createBaseEditorExtensions(
    [
      // Keep structural folding while treating ordinary multiline paragraphs as text.
      markdown({ base: markdownLanguage, codeLanguages: resolveCodeLanguage, extensions: { props: [foldNodeProp.add({ Paragraph: () => null })] } }),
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
