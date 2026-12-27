import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import {
  bracketMatching,
  foldGutter,
  foldKeymap,
  HighlightStyle,
  indentOnInput,
  indentUnit,
  LanguageDescription,
  syntaxHighlighting,
} from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { getSearchQuery, highlightSelectionMatches, search, searchKeymap, SearchQuery, setSearchQuery } from '@codemirror/search'
import { Compartment, EditorSelection, EditorState, Transaction, type Extension } from '@codemirror/state'
import {
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  ViewPlugin,
  type KeyBinding,
  type ViewUpdate,
} from '@codemirror/view'
import { tags } from '@lezer/highlight'
import { icons } from '../components/icons'

const searchCount = ViewPlugin.fromClass(class {
  private timer = 0
  private input?: HTMLInputElement
  private lastDoc?: EditorState['doc']
  private lastQuery?: SearchQuery
  private matches: number[] = []
  private onInput = () => {
    if (!this.input) return
    const previous = getSearchQuery(this.view.state)
    this.view.dispatch({ effects: setSearchQuery.of(new SearchQuery({
      search: this.input.value, replace: previous.replace, caseSensitive: previous.caseSensitive,
      regexp: previous.regexp, wholeWord: previous.wholeWord, literal: previous.literal,
    })) })
  }
  constructor(private view: EditorView) { this.schedule() }
  update(update: ViewUpdate) {
    if (update.docChanged || update.selectionSet || update.transactions.some(transaction => transaction.effects.length)) this.schedule()
  }
  private schedule() {
    clearTimeout(this.timer)
    this.timer = window.setTimeout(() => this.refresh(), 0)
  }
  private refresh() {
    const panel = this.view.dom.querySelector<HTMLElement>('.cm-search')
    if (!panel) return
    const input = panel.querySelector<HTMLInputElement>('input[name="search"]')
    if (input && input !== this.input) {
      this.input?.removeEventListener('input', this.onInput)
      this.input = input
      input.addEventListener('input', this.onInput)
    }
    if (input && input.value !== getSearchQuery(this.view.state).search) {
      this.onInput()
      return
    }
    let counter = panel.querySelector<HTMLElement>('.cm-search-count')
    if (!counter) {
      counter = document.createElement('span')
      counter.className = 'cm-search-count'
      counter.setAttribute('role', 'status')
      panel.querySelector('[name="search"]')?.after(counter)
    }
    const query = getSearchQuery(this.view.state)
    if (!query.search) { counter.textContent = ''; return }
    if (!query.valid) { counter.textContent = 'Invalid search'; return }
    if (!this.lastQuery?.eq(query) || this.lastDoc !== this.view.state.doc) {
      this.lastDoc = this.view.state.doc
      this.lastQuery = query
      this.matches = []
      const cursor = query.getCursor(this.view.state)
      for (let match = cursor.next(); !match.done; match = cursor.next()) this.matches.push(match.value.from)
    }
    const selection = this.view.state.selection.main
    const total = this.matches.length
    const current = this.matches.findIndex(from => from >= selection.from) + 1
    counter.textContent = total ? `${current || 1} of ${total}` : '0 results'
  }
  destroy() { clearTimeout(this.timer); this.input?.removeEventListener('input', this.onInput) }
})

export function createFoldMarker(open: boolean): HTMLElement {
  const wrapper = document.createElement('span')
  wrapper.className = `cm-fold-chevron${open ? ' open' : ''}`
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('width', '13')
  svg.setAttribute('height', '13')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2.1')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  // Static SVG paths from ./icons, never workspace data.
  svg.innerHTML = open ? icons['chevron-down'] : icons['chevron-right']
  wrapper.appendChild(svg)
  return wrapper
}

export const pyneHighlightStyle = HighlightStyle.define([
  { tag: tags.heading1, color: 'var(--ink)', fontWeight: '700', fontSize: 'var(--live-h1-size, 1.58em)', lineHeight: '1.375' },
  { tag: tags.heading2, color: 'var(--ink)', fontWeight: '700', fontSize: 'var(--live-h2-size, 1.3em)', lineHeight: '1.4' },
  { tag: tags.heading3, color: 'var(--ink)', fontWeight: '650', fontSize: 'var(--live-h3-size, 1.14em)', lineHeight: '1.45' },
  { tag: [tags.heading4, tags.heading5, tags.heading6, tags.heading], color: 'var(--ink-muted)', fontWeight: '650', fontSize: '1.04em' },
  { tag: tags.strong, color: 'var(--ink)', fontWeight: '700' },
  { tag: tags.emphasis, color: 'var(--ink)', fontStyle: 'italic' },
  { tag: tags.strikethrough, color: 'var(--ink-muted)', textDecoration: 'line-through' },
  { tag: tags.link, color: 'var(--link)', textDecoration: 'underline', textUnderlineOffset: '3px' },
  { tag: tags.url, color: 'color-mix(in srgb, var(--link) 82%, var(--ink-muted))' },
  { tag: tags.quote, color: 'var(--md-blockquote-color, var(--ink-muted))', fontStyle: 'var(--md-blockquote-style, normal)' },
  { tag: tags.monospace, color: 'var(--accent)', fontFamily: 'var(--font-mono)' },
  { tag: [tags.processingInstruction, tags.punctuation, tags.meta, tags.contentSeparator, tags.brace, tags.squareBracket, tags.paren], color: 'var(--ink-faint)', fontWeight: '400' },
  { tag: [tags.keyword, tags.operator, tags.controlKeyword, tags.definitionKeyword, tags.moduleKeyword], color: 'var(--warn)' },
  { tag: [tags.typeName, tags.className, tags.namespace, tags.labelName], color: 'var(--link)' },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], color: 'var(--accent)' },
  { tag: [tags.comment], color: 'var(--ink-faint)', fontStyle: 'italic' },
  { tag: [tags.number, tags.bool, tags.atom, tags.null], color: 'var(--link)' },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: 'var(--ink)', fontWeight: '600' },
  { tag: [tags.tagName], color: 'var(--warn)' },
  { tag: [tags.attributeName, tags.propertyName], color: 'var(--link)' },
  { tag: [tags.variableName, tags.attributeValue], color: 'var(--ink)' },
  { tag: [tags.invalid], color: 'var(--error)' },
])

export const pyneEditorTheme = EditorView.theme({
  '&': {
    color: 'var(--ink)',
    backgroundColor: 'transparent',
    fontFamily: 'var(--font-mono)',
    fontSize: 'var(--font-size-mono, 14px)',
    fontWeight: 'var(--font-weight-mono, 400)',
    lineHeight: '1.7',
  },
  '&.cm-focused': {
    outline: 'none',
  },
  '.cm-scroller': {
    overflow: 'visible',
    fontFamily: 'inherit',
    fontWeight: 'inherit',
    lineHeight: 'inherit',
  },
  '.cm-content': {
    padding: '2px 0 96px',
  },
  '.cm-line': {
    padding: '1px 2px',
  },
  '.cm-cursor, .cm-dropCursor': {
    borderLeftColor: 'var(--caret-color, var(--ink))',
    borderLeftWidth: '1.2px',
    marginLeft: '-0.6px',
  },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
    backgroundColor: 'var(--bg-selection)',
  },
  '.cm-activeLine': {
    backgroundColor: 'color-mix(in srgb, var(--ink) 3.5%, transparent)',
    borderRadius: '3px',
  },
  '.cm-gutters': {
    backgroundColor: 'var(--bg-paper)',
    color: 'var(--ink-faint)',
    borderRight: '0',
    marginRight: '6px',
    userSelect: 'none',
  },
  '.cm-lineNumbers': {
    minWidth: '2.4ch',
    paddingTop: '1px',
    paddingRight: '2px',
    fontSize: '0.88em',
    lineHeight: 'calc(1.7 / 0.88)',
    fontVariantNumeric: 'tabular-nums',
  },
  '.cm-lineNumbers .cm-gutterElement': {
    padding: '0 4px',
    cursor: 'pointer',
  },
  '.cm-lineNumbers .cm-gutter-heading-1': {
    lineHeight: 'calc(var(--live-h1-height, 2.133) / 0.88)',
  },
  '.cm-lineNumbers .cm-gutter-heading-2': {
    lineHeight: 'calc(var(--live-h2-height, 1.84) / 0.88)',
  },
  '.cm-lineNumbers .cm-gutter-heading-3': {
    lineHeight: 'calc(var(--live-h3-height, 1.77) / 0.88)',
  },
  '.cm-foldGutter': {
    width: '16px',
  },
  '.cm-foldGutter .cm-gutterElement': {
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'center',
    padding: '0',
    color: 'var(--ink-faint)',
    cursor: 'pointer',
  },
  '.cm-fold-chevron': {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    height: '1.7em',
    opacity: '0',
  },
  '.cm-foldGutter .cm-gutter-heading-1 .cm-fold-chevron': {
    height: 'calc(var(--live-h1-height, 2.133) * 1em)',
  },
  '.cm-foldGutter .cm-gutter-heading-2 .cm-fold-chevron': {
    height: 'calc(var(--live-h2-height, 1.84) * 1em)',
  },
  '.cm-foldGutter .cm-gutter-heading-3 .cm-fold-chevron': {
    height: 'calc(var(--live-h3-height, 1.77) * 1em)',
  },
  '.cm-gutters:hover .cm-fold-chevron.open': {
    opacity: '0.6',
  },
  '.cm-fold-chevron:not(.open)': {
    opacity: '0.9',
    color: 'var(--ink-muted)',
  },
  '.cm-foldGutter .cm-gutterElement:hover .cm-fold-chevron': {
    color: 'var(--ink)',
    opacity: '1',
  },
  '.cm-activeLineGutter': {
    backgroundColor: 'transparent',
    color: 'var(--ink)',
    fontWeight: '600',
  },
  '.cm-selectionMatch': {
    backgroundColor: 'color-mix(in srgb, var(--accent) 18%, transparent)',
    borderRadius: '2px',
  },
  '&.cm-focused .cm-matchingBracket, &.cm-focused .cm-nonmatchingBracket': {
    backgroundColor: 'rgb(128 128 128 / 12%)',
    outline: '1px solid rgb(128 128 128 / 30%)',
    borderRadius: '2px',
  },
  '.cm-foldPlaceholder': {
    backgroundColor: 'transparent',
    border: '0',
    color: 'var(--ink-faint)',
    fontSize: '0.8571rem',
    fontWeight: '400',
    letterSpacing: '0.08em',
    marginLeft: '6px',
    padding: '0 4px',
    borderRadius: '3px',
    verticalAlign: 'middle',
  },
  '.cm-foldPlaceholder:hover': {
    backgroundColor: 'var(--bg-hover)',
    color: 'var(--ink)',
  },
  '.cm-panels': {
    backgroundColor: 'var(--bg-panel)',
    color: 'var(--ink)',
    borderColor: 'var(--border)',
    borderRadius: '6px',
    marginBottom: '12px',
  },
  '.cm-panels.cm-panels-top': {
    borderBottom: '1px solid var(--border)',
  },
  '.cm-panels.cm-panels-bottom': {
    borderTop: '1px solid var(--border)',
  },
  '& .cm-panel.cm-search': {
    position: 'relative',
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '6px',
    padding: '8px 32px 8px 10px',
    fontFamily: 'var(--font-ui)',
    fontSize: '0.9231rem',
  },
  '& .cm-panel.cm-search input, & .cm-panel.cm-search button, & .cm-panel.cm-search label': {
    margin: '0',
  },
  '& .cm-panel.cm-search input, & .cm-panel.cm-search button': {
    fontFamily: 'var(--font-ui)',
    fontSize: '0.9231rem',
  },
  '& .cm-panel.cm-search .cm-textfield': {
    padding: '4px 8px',
    border: '1px solid var(--border)',
    borderRadius: '4px',
    backgroundColor: 'var(--bg-app)',
    color: 'var(--ink)',
  },
  '& .cm-panel.cm-search .cm-button': {
    padding: '4px 9px',
    border: '1px solid var(--border)',
    borderRadius: '4px',
    backgroundImage: 'none',
    backgroundColor: 'var(--bg-paper)',
    color: 'var(--ink)',
    cursor: 'pointer',
  },
  '& .cm-panel.cm-search .cm-button:hover': {
    borderColor: 'var(--accent)',
    color: 'var(--accent)',
  },
  '& .cm-panel.cm-search label': {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    color: 'var(--ink-muted)',
    fontSize: '0.8462rem',
  },
  '& .cm-panel.cm-search input[type="checkbox"]': {
    accentColor: 'var(--accent)',
    margin: '0',
  },
  '& .cm-panel.cm-search [name="close"]': {
    position: 'absolute',
    top: '6px',
    right: '8px',
    margin: '0',
    padding: '2px 5px',
    color: 'var(--ink-muted)',
    backgroundColor: 'transparent',
    border: '0',
    fontSize: '1.2308rem',
    lineHeight: '1',
    cursor: 'pointer',
  },
  '& .cm-panel.cm-search [name="close"]:hover': {
    color: 'var(--ink)',
  },
})

function selectLineRange(view: EditorView, anchorFrom: number, targetFrom: number): void {
  const doc = view.state.doc
  const anchorLine = doc.lineAt(Math.max(0, Math.min(anchorFrom, doc.length)))
  const targetLine = doc.lineAt(Math.max(0, Math.min(targetFrom, doc.length)))
  const lineEnd = (line: { number: number; to: number }) => (line.number < doc.lines ? line.to + 1 : line.to)
  const selection = targetLine.from >= anchorLine.from
    ? EditorSelection.single(anchorLine.from, lineEnd(targetLine))
    : EditorSelection.single(lineEnd(anchorLine), targetLine.from)
  view.dispatch({ selection })
}

const interactiveLineNumbers = lineNumbers({
  domEventHandlers: {
    mousedown(view, block, event) {
      if (!(event instanceof MouseEvent) || event.button !== 0) return false
      event.preventDefault()
      const anchorPos = event.shiftKey ? view.state.selection.main.anchor : block.from
      selectLineRange(view, anchorPos, block.from)
      view.focus()

      const onMove = (moveEvent: MouseEvent) => {
        if (!view.dom.isConnected) { cleanup(); return }
        const hovered = view.lineBlockAtHeight(moveEvent.clientY - view.documentTop)
        selectLineRange(view, anchorPos, hovered.from)
      }
      const cleanup = () => {
        window.removeEventListener('mousemove', onMove)
        window.removeEventListener('mouseup', cleanup)
      }
      window.addEventListener('mousemove', onMove)
      window.addEventListener('mouseup', cleanup)
      return true
    },
  },
})

export function lineNumbersExtension(enabled: boolean): Extension {
  return enabled ? [interactiveLineNumbers, highlightActiveLineGutter()] : []
}

export function wordWrapExtension(enabled: boolean): Extension {
  return enabled ? EditorView.lineWrapping : []
}

export function foldGutterExtension(enabled: boolean): Extension {
  return enabled ? foldGutter({ markerDOM: createFoldMarker }) : []
}

const PLAIN_CODE_LANGUAGES = new Set(['text', 'plaintext', 'plain', 'txt', 'none', 'raw', 'log'])

export function resolveCodeLanguage(info: string): LanguageDescription | null {
  const token = info.trim().split(/\s+/)[0]
  if (!token) return null
  if (PLAIN_CODE_LANGUAGES.has(token.toLowerCase())) return null
  return LanguageDescription.matchLanguageName(languages, token, false)
    ?? (!token.includes('.') ? LanguageDescription.matchFilename(languages, `file.${token}`) : null)
}

export function resolveLanguageByFilename(filePath: string): LanguageDescription | null {
  const name = filePath.replace(/\\/g, '/').split('/').pop() ?? ''
  if (!name) return null
  // Match explicit filename patterns (e.g. CMakeLists.txt, Dockerfile, Makefile) before plain-text filters.
  const byFilename = languages.find((desc) => desc.filename?.test(name))
  if (byFilename) return byFilename
  const lower = name.toLowerCase()
  const dot = lower.lastIndexOf('.')
  if (dot > 0 && PLAIN_CODE_LANGUAGES.has(lower.slice(dot + 1))) return null
  return LanguageDescription.matchFilename(languages, name)
    ?? LanguageDescription.matchFilename(languages, lower)
}

export function isClickOnScrollbar(event: MouseEvent, container: HTMLElement): boolean {
  const rect = container.getBoundingClientRect()
  const onVertical = container.scrollHeight > container.clientHeight
    && event.clientX >= rect.left + container.clientWidth
  const onHorizontal = container.scrollWidth > container.clientWidth
    && event.clientY >= rect.top + container.clientHeight
  return onVertical || onHorizontal
}

export type DocumentLoadReason = 'initial' | 'reload'

export function replaceEditorDocument(
  view: EditorView,
  content: string,
  extensions: Extension,
  reason: DocumentLoadReason,
  outerScrollContainer?: HTMLElement | null,
): void {
  if (reason === 'initial') {
    view.setState(EditorState.create({ doc: content, extensions }))
    return
  }
  // External reloads intentionally create a fresh EditorState so undo history resets,
  // while preserving cursor line/column (clamped to the new document) and scroll position.
  const prevDoc = view.state.doc
  const prevMain = view.state.selection.main
  const anchorLine = prevDoc.lineAt(prevMain.anchor)
  const headLine = prevDoc.lineAt(prevMain.head)
  const anchorPos = { line: anchorLine.number, col: prevMain.anchor - anchorLine.from }
  const headPos = { line: headLine.number, col: prevMain.head - headLine.from }
  const viewScrollTop = view.scrollDOM.scrollTop
  const viewScrollLeft = view.scrollDOM.scrollLeft
  const outerScrollTop = outerScrollContainer?.scrollTop ?? 0
  const outerScrollLeft = outerScrollContainer?.scrollLeft ?? 0

  const nextState = EditorState.create({ doc: content, extensions })
  const clampLineCol = (pos: { line: number; col: number }) => {
    const line = nextState.doc.line(Math.min(pos.line, nextState.doc.lines))
    return Math.min(line.from + pos.col, line.to)
  }
  const selection = EditorSelection.single(clampLineCol(anchorPos), clampLineCol(headPos))
  view.setState(nextState.update({ selection }).state)

  const restoreScroll = () => {
    if (!view.dom.isConnected) return
    view.scrollDOM.scrollTop = viewScrollTop
    view.scrollDOM.scrollLeft = viewScrollLeft
    if (outerScrollContainer && outerScrollContainer !== view.scrollDOM) {
      outerScrollContainer.scrollTop = outerScrollTop
      outerScrollContainer.scrollLeft = outerScrollLeft
    }
  }
  restoreScroll()
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(restoreScroll)
}

const typographyRefreshThemes: [Extension, Extension] = [
  EditorView.theme({}),
  EditorView.theme({}),
]

function syncMonoChRatio(): void {
  if (typeof document === 'undefined' || !document.body) return
  const probe = document.createElement('span')
  probe.textContent = '0'.repeat(100)
  probe.style.cssText = 'position:fixed;top:-9999px;left:-9999px;visibility:hidden;white-space:pre;font-family:var(--font-mono);font-size:100px;line-height:1;'
  document.body.appendChild(probe)
  const w = probe.getBoundingClientRect().width / 100
  probe.remove()
  const ratio = w / 100
  if (Number.isFinite(ratio) && ratio > 0.3 && ratio < 0.9) {
    document.documentElement.style.setProperty('--mono-ch-ratio', ratio.toFixed(4))
  }
}

function readMonoTypographyKey(): string {
  if (typeof document === 'undefined') return ''
  const style = document.documentElement.style
  return `${style.getPropertyValue('--font-mono')}|${style.getPropertyValue('--font-size-mono')}|${style.getPropertyValue('--font-weight-mono')}|${style.getPropertyValue('--font-size-body')}`
}

function typographySyncExtension(): Extension {
  const compartment = new Compartment()
  const plugin = ViewPlugin.fromClass(class {
    private observer: MutationObserver | null = null
    private lastKey = readMonoTypographyKey()
    private toggle = 0

    constructor(view: EditorView) {
      if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') return
      syncMonoChRatio()
      this.observer = new MutationObserver(() => {
        const nextKey = readMonoTypographyKey()
        if (nextKey === this.lastKey) return
        this.lastKey = nextKey
        syncMonoChRatio()
        if (!view.dom.isConnected) return
        this.toggle = this.toggle === 0 ? 1 : 0
        view.dispatch({ effects: compartment.reconfigure(typographyRefreshThemes[this.toggle]) })
      })
      this.observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style'] })
    }

    destroy() {
      this.observer?.disconnect()
      this.observer = null
    }
  })
  return [compartment.of(typographyRefreshThemes[0]), plugin]
}

export function tabSizeExtension(size: number): Extension {
  const safeSize = Math.max(2, Math.min(8, Math.round(size)))
  return [EditorState.tabSize.of(safeSize), indentUnit.of(' '.repeat(safeSize))]
}

function preserveSelectionOnFocus(): Extension {
  return ViewPlugin.fromClass(class {
    private pointerDownInContent = false

    private readonly onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && this.view.contentDOM.contains(event.target)) {
        this.pointerDownInContent = true
      }
    }

    private readonly onPointerEnd = () => {
      queueMicrotask(() => {
        this.pointerDownInContent = false
      })
    }

    private readonly onFocus = () => {
      if (this.pointerDownInContent) return
      // Non-pointer focus (e.g. programmatic content.focus() or keyboard focus after
      // a blurred Live Preview decoration rebuild) can find a stale browser DOMSelection
      // reset to offset 0. Re-assert CodeMirror's authoritative selection synchronously
      // without touching scrollTop or recording history.
      this.view.dispatch({
        selection: this.view.state.selection,
        scrollIntoView: false,
        annotations: Transaction.addToHistory.of(false),
      })
    }

    constructor(readonly view: EditorView) {
      view.contentDOM.addEventListener('pointerdown', this.onPointerDown, { capture: true })
      view.contentDOM.addEventListener('focus', this.onFocus, { capture: true })
      window.addEventListener('pointerup', this.onPointerEnd, { capture: true })
      window.addEventListener('pointercancel', this.onPointerEnd, { capture: true })
    }

    destroy() {
      this.view.contentDOM.removeEventListener('pointerdown', this.onPointerDown, { capture: true })
      this.view.contentDOM.removeEventListener('focus', this.onFocus, { capture: true })
      window.removeEventListener('pointerup', this.onPointerEnd, { capture: true })
      window.removeEventListener('pointercancel', this.onPointerEnd, { capture: true })
    }
  })
}

export function createBaseEditorExtensions(
  extra: Extension[],
  extraKeymap: readonly KeyBinding[] = [],
  options: { foldGutter?: boolean } = {},
): Extension[] {
  const showFoldGutter = options.foldGutter ?? true
  return [
    history(),
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    indentOnInput(),
    bracketMatching(),
    closeBrackets(),
    highlightActiveLine(),
    highlightSelectionMatches(),
    ...(showFoldGutter ? [foldGutter({ markerDOM: createFoldMarker })] : []),
    search({ top: true }),
    searchCount,
    syntaxHighlighting(pyneHighlightStyle),
    pyneEditorTheme,
    typographySyncExtension(),
    preserveSelectionOnFocus(),
    keymap.of([
      indentWithTab,
      ...extraKeymap,
      ...closeBracketsKeymap,
      ...defaultKeymap,
      ...searchKeymap,
      ...historyKeymap,
      ...foldKeymap,
    ]),
    ...extra,
  ]
}
