import { closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete'
import { defaultKeymap, history, historyField, historyKeymap, indentWithTab } from '@codemirror/commands'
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
import {
  closeSearchPanel,
  findNext,
  findPrevious,
  getSearchQuery,
  highlightSelectionMatches,
  openSearchPanel,
  replaceAll,
  replaceNext,
  selectMatches,
  search,
  searchKeymap,
  SearchQuery,
  setSearchQuery,
} from '@codemirror/search'
import { Compartment, EditorSelection, EditorState, Facet, Transaction, type Extension } from '@codemirror/state'
import {
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  runScopeHandlers,
  ViewPlugin,
  type KeyBinding,
  type Panel,
  type ViewUpdate,
} from '@codemirror/view'
import { tags } from '@lezer/highlight'
import { icons } from '../components/icons'

const inNoteReplaceFacet = Facet.define<boolean, boolean>({
  combine: (values) => values.length ? values[values.length - 1] : true,
})

export function inNoteReplaceExtension(enabled: boolean): Extension {
  return inNoteReplaceFacet.of(enabled)
}

const searchCount = ViewPlugin.fromClass(class {
  private timer = 0
  private lastDoc?: EditorState['doc']
  private lastQuery?: SearchQuery
  private matches: number[] = []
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
    const counter = panel.querySelector<HTMLElement>('.cm-search-count')
    if (!counter) return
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
  destroy() { clearTimeout(this.timer) }
})

class CompactSearchPanel implements Panel {
  readonly dom: HTMLElement
  readonly top = true
  private readonly searchField: HTMLInputElement
  private readonly replaceField: HTMLInputElement
  private readonly caseField: HTMLInputElement
  private readonly regexField: HTMLInputElement
  private readonly wordField: HTMLInputElement
  private readonly replaceToggle: HTMLButtonElement
  private readonly menuReplaceToggle: HTMLButtonElement
  private readonly menuPrevious: HTMLButtonElement
  private readonly menuNext: HTMLButtonElement
  private readonly moreToggle: HTMLButtonElement
  private readonly moreMenu: HTMLDivElement
  private readonly replaceRow: HTMLDivElement
  private query: SearchQuery
  private showReplace = false
  private replaceEnabled: boolean

  constructor(private view: EditorView) {
    this.query = getSearchQuery(view.state)
    this.replaceEnabled = view.state.facet(inNoteReplaceFacet)
    this.dom = document.createElement('div')
    this.dom.className = 'cm-search pyne-find-panel'
    this.dom.setAttribute('role', 'search')
    this.dom.setAttribute('aria-label', 'Find in note')

    const mainRow = document.createElement('div')
    mainRow.className = 'pyne-find-main'
    const queryControls = document.createElement('div')
    queryControls.className = 'pyne-find-query-controls'
    const actionControls = document.createElement('div')
    actionControls.className = 'pyne-find-actions'
    const toolRow = document.createElement('div')
    toolRow.className = 'pyne-find-tools'
    this.replaceToggle = this.button('Show replace', 'chevron-right', () => this.toggleReplace())
    this.replaceToggle.classList.add('pyne-find-replace-toggle')
    this.replaceToggle.setAttribute('aria-expanded', 'false')
    this.searchField = document.createElement('input')
    this.searchField.type = 'search'
    this.searchField.name = 'search'
    this.searchField.className = 'pyne-find-input'
    this.searchField.placeholder = 'Find'
    this.searchField.setAttribute('aria-label', 'Find in note')
    this.searchField.setAttribute('main-field', 'true')
    this.searchField.value = this.query.search
    const counter = document.createElement('span')
    counter.className = 'cm-search-count'
    counter.setAttribute('role', 'status')
    queryControls.append(this.replaceToggle, this.searchField, counter)
    const previous = this.button('Previous match', 'chevron-down', () => findPrevious(view), 'pyne-find-previous')
    const next = this.button('Next match', 'chevron-down', () => findNext(view), 'pyne-find-next')
    const close = this.button('Close find', 'x', () => closeSearchPanel(view), 'pyne-find-close')
    actionControls.append(previous, next, close)

    const options = document.createElement('div')
    options.className = 'pyne-find-options'
    options.setAttribute('role', 'group')
    options.setAttribute('aria-label', 'Find options')
    this.caseField = this.option(options, 'Match case', 'match-case', this.query.caseSensitive)
    this.wordField = this.option(options, 'Whole word', 'whole-word', this.query.wholeWord)
    this.regexField = this.option(options, 'Use regular expression', 'regex', this.query.regexp)
    const selectAll = this.button('Select all matches', 'select-all', () => selectMatches(view), 'pyne-find-select-all')
    const more = document.createElement('div')
    more.className = 'pyne-find-more'
    this.moreToggle = this.button('More find options', 'ellipsis', () => this.toggleMenu(), 'pyne-find-more-toggle')
    this.moreToggle.setAttribute('aria-expanded', 'false')
    this.moreMenu = document.createElement('div')
    this.moreMenu.className = 'pyne-find-more-menu'
    this.moreMenu.id = `pyne-find-menu-${Math.random().toString(36).slice(2)}`
    this.moreToggle.setAttribute('aria-controls', this.moreMenu.id)
    this.menuReplaceToggle = this.button('Show replace', 'chevron-right', () => this.toggleReplace(), 'pyne-find-menu-replace-toggle')
    this.menuPrevious = this.button('Previous match', 'chevron-down', () => findPrevious(view), 'pyne-find-menu-previous')
    this.menuNext = this.button('Next match', 'chevron-down', () => findNext(view), 'pyne-find-menu-next')
    const addActionLabel = (button: HTMLButtonElement, text: string) => {
      const label = document.createElement('span')
      label.className = 'pyne-find-action-label'
      label.textContent = text
      button.append(label)
    }
    addActionLabel(this.menuReplaceToggle, 'Replace')
    addActionLabel(this.menuPrevious, 'Previous match')
    addActionLabel(this.menuNext, 'Next match')
    addActionLabel(selectAll, 'Select all matches')
    this.moreMenu.append(this.menuReplaceToggle, this.menuPrevious, this.menuNext, options, selectAll)
    more.append(this.moreToggle, this.moreMenu)
    toolRow.append(more, actionControls)
    mainRow.append(queryControls, toolRow)

    this.replaceRow = document.createElement('div')
    this.replaceRow.className = 'pyne-find-replace-row'
    this.replaceRow.hidden = true
    this.replaceField = document.createElement('input')
    this.replaceField.type = 'text'
    this.replaceField.name = 'replace'
    this.replaceField.className = 'pyne-find-input'
    this.replaceField.placeholder = 'Replace'
    this.replaceField.setAttribute('aria-label', 'Replace in note')
    this.replaceField.value = this.query.replace
    this.replaceRow.append(this.replaceField)
    const replaceNextButton = this.button('Replace next match', 'replace-next', () => {
      if (this.replaceEnabled && !view.state.readOnly) replaceNext(view)
    }, 'pyne-find-replace-next')
    const replaceAllButton = this.button('Replace all matches', 'replace-all', () => {
      if (this.replaceEnabled && !view.state.readOnly) replaceAll(view)
    }, 'pyne-find-replace-all')
    addActionLabel(replaceNextButton, 'Replace')
    addActionLabel(replaceAllButton, 'Replace all')
    this.replaceRow.append(replaceNextButton, replaceAllButton)
    this.setQuery(this.query)
    this.moreMenu.addEventListener('click', event => {
      if (event.target instanceof Element && event.target.closest('button') && this.moreMenu.classList.contains('is-open')) {
        this.toggleMenu()
        if (this.moreMenu.contains(document.activeElement)) this.searchField.focus()
      }
    })
    this.syncReplaceVisibility(view.state.readOnly)
    this.dom.append(mainRow, this.replaceRow)

    this.searchField.addEventListener('input', this.commit)
    this.replaceField.addEventListener('input', this.commit)
    this.caseField.addEventListener('change', this.commit)
    this.wordField.addEventListener('change', this.commit)
    this.regexField.addEventListener('change', this.commit)
    this.dom.addEventListener('keydown', this.keydown)
    document.addEventListener('pointerdown', this.closeMenuOutside)
    document.addEventListener('focusin', this.closeMenuOutside)
  }

  private icon(name: keyof typeof icons): SVGSVGElement {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    svg.setAttribute('width', '16')
    svg.setAttribute('height', '16')
    svg.setAttribute('viewBox', '0 0 24 24')
    svg.setAttribute('fill', 'none')
    svg.setAttribute('stroke', 'currentColor')
    svg.setAttribute('stroke-width', '1.9')
    svg.setAttribute('stroke-linecap', 'round')
    svg.setAttribute('stroke-linejoin', 'round')
    svg.setAttribute('aria-hidden', 'true')
    svg.setAttribute('focusable', 'false')
    svg.innerHTML = icons[name]
    return svg
  }

  private button(label: string, icon: keyof typeof icons, action: () => unknown, className = ''): HTMLButtonElement {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'pyne-find-button'
    if (className) button.classList.add(className)
    button.setAttribute('aria-label', label)
    button.title = label
    button.append(this.icon(icon))
    button.addEventListener('click', action)
    return button
  }

  private option(parent: HTMLElement, label: string, icon: keyof typeof icons, checked: boolean): HTMLInputElement {
    const wrapper = document.createElement('label')
    wrapper.className = 'pyne-find-option'
    const field = document.createElement('input')
    field.type = 'checkbox'
    field.setAttribute('aria-label', label)
    field.checked = checked
    wrapper.title = label
    const text = document.createElement('span')
    text.className = 'pyne-find-option-label'
    text.textContent = label
    wrapper.append(field, this.icon(icon), text)
    parent.append(wrapper)
    return field
  }

  private toggleReplace() {
    if (!this.replaceEnabled || this.view.state.readOnly) return
    this.setReplaceOpen(!this.showReplace)
    if (this.showReplace) this.replaceField.focus()
  }

  private setReplaceOpen(open: boolean) {
    this.showReplace = open
    this.replaceRow.hidden = !open
    for (const button of [this.replaceToggle, this.menuReplaceToggle]) {
      button.setAttribute('aria-expanded', String(open))
      button.title = open ? 'Hide replace' : 'Show replace'
      button.setAttribute('aria-label', button.title)
      button.querySelector('svg')?.replaceWith(this.icon(open ? 'chevron-down' : 'chevron-right'))
    }
  }

  private toggleMenu() {
    const open = !this.moreMenu.classList.contains('is-open')
    this.moreMenu.classList.toggle('is-open', open)
    this.moreToggle.setAttribute('aria-expanded', String(open))
  }

  private closeMenuOutside = (event: Event) => {
    if (!this.moreMenu.classList.contains('is-open') || this.moreMenu.parentElement?.contains(event.target as Node)) return
    this.moreMenu.classList.remove('is-open')
    this.moreToggle.setAttribute('aria-expanded', 'false')
  }

  private syncReplaceVisibility(readOnly: boolean) {
    const unavailable = readOnly || !this.replaceEnabled
    this.replaceToggle.hidden = unavailable
    this.menuReplaceToggle.hidden = unavailable
    if (unavailable && this.showReplace) this.setReplaceOpen(false)
  }

  private commit = () => {
    const query = new SearchQuery({
      search: this.searchField.value,
      replace: this.replaceField.value,
      caseSensitive: this.caseField.checked,
      wholeWord: this.wordField.checked,
      regexp: this.regexField.checked,
      literal: this.query.literal,
    })
    if (query.eq(this.query)) return
    this.query = query
    this.view.dispatch({ effects: setSearchQuery.of(query) })
  }

  private keydown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && this.moreMenu.classList.contains('is-open')) {
      event.preventDefault()
      event.stopPropagation()
      this.moreMenu.classList.remove('is-open')
      this.moreToggle.setAttribute('aria-expanded', 'false')
      this.moreToggle.focus()
      return
    }
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'f') {
      event.preventDefault()
      event.stopPropagation()
      this.searchField.focus()
      this.searchField.select()
      return
    }
    if (runScopeHandlers(this.view, event, 'search-panel')) {
      event.preventDefault()
      return
    }
    if (event.key === 'Enter' && event.target === this.searchField) {
      event.preventDefault()
      if (event.shiftKey) findPrevious(this.view)
      else findNext(this.view)
    } else if (event.key === 'Enter' && event.target === this.replaceField && this.replaceEnabled && !this.view.state.readOnly) {
      event.preventDefault()
      replaceNext(this.view)
    }
  }

  update(update: ViewUpdate) {
    const effect = update.transactions.flatMap(transaction => transaction.effects).find(effect => effect.is(setSearchQuery))
    if (effect?.is(setSearchQuery)) this.setQuery(effect.value)
    const editable = !update.state.readOnly
    const replaceEnabled = update.state.facet(inNoteReplaceFacet)
    if (replaceEnabled !== this.replaceEnabled) this.replaceEnabled = replaceEnabled
    this.syncReplaceVisibility(!editable)
  }

  private setQuery(query: SearchQuery) {
    this.query = query
    if (this.searchField.value !== query.search) this.searchField.value = query.search
    if (this.replaceField.value !== query.replace) this.replaceField.value = query.replace
    this.caseField.checked = query.caseSensitive
    this.wordField.checked = query.wholeWord
    this.regexField.checked = query.regexp
    const active = query.caseSensitive || query.wholeWord || query.regexp
    this.moreToggle.classList.toggle('has-active-options', active)
  }

  mount() { this.searchField.select() }

  destroy() {
    this.searchField.removeEventListener('input', this.commit)
    this.replaceField.removeEventListener('input', this.commit)
    this.caseField.removeEventListener('change', this.commit)
    this.wordField.removeEventListener('change', this.commit)
    this.regexField.removeEventListener('change', this.commit)
    this.dom.removeEventListener('keydown', this.keydown)
    document.removeEventListener('pointerdown', this.closeMenuOutside)
    document.removeEventListener('focusin', this.closeMenuOutside)
  }
}

export function openFindInEditor(view: EditorView): boolean {
  const state = view.state
  const previous = getSearchQuery(state)
  const selection = state.selection.main
  let searchText = previous.search
  if (!selection.empty) {
    if (state.doc.lineAt(selection.from).to >= selection.to) searchText = state.sliceDoc(selection.from, selection.to)
  } else {
    const word = state.wordAt(selection.head)
    if (word) searchText = state.sliceDoc(word.from, word.to)
  }
  openSearchPanel(view)
  const current = getSearchQuery(view.state)
  const query = new SearchQuery({ ...current, search: searchText })
  if (!query.eq(current)) view.dispatch({ effects: setSearchQuery.of(query) })
  const input = view.dom.querySelector<HTMLInputElement>('.cm-search input[name="search"]')
  input?.focus()
  input?.select()
  return true
}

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

export function captureEditorHistoryJson(view: EditorView): unknown {
  return view.state.toJSON({ history: historyField }).history
}

export function restoreEditorTransferState(
  view: EditorView,
  content: string,
  extensions: Extension,
  historyJson: unknown,
  selection?: { anchor: number; head: number },
  scrollTop?: number,
): boolean {
  const normalizedDoc = content.replace(/\r\n?/g, '\n')
  const clampedSelection = selection
    ? {
        anchor: Math.max(0, Math.min(normalizedDoc.length, selection.anchor)),
        head: Math.max(0, Math.min(normalizedDoc.length, selection.head)),
      }
    : { anchor: 0, head: 0 }
  try {
    const nextState = EditorState.fromJSON(
      {
        doc: normalizedDoc,
        selection: { ranges: [clampedSelection], main: 0 },
        history: historyJson,
      },
      { extensions },
      { history: historyField },
    )
    view.setState(nextState)
    if (typeof scrollTop === 'number' && Number.isFinite(scrollTop) && scrollTop >= 0) {
      view.scrollDOM.scrollTop = scrollTop
    }
    return true
  } catch {
    return false
  }
}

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
    EditorView.clickAddsSelectionRange.of(
      (event) => event.button === 0 && event.altKey && !event.ctrlKey && !event.metaKey,
    ),
    indentOnInput(),
    bracketMatching(),
    closeBrackets(),
    highlightActiveLine(),
    highlightSelectionMatches(),
    ...(showFoldGutter ? [foldGutter({ markerDOM: createFoldMarker })] : []),
    search({ top: true, createPanel: view => new CompactSearchPanel(view) }),
    searchCount,
    syntaxHighlighting(pyneHighlightStyle),
    pyneEditorTheme,
    typographySyncExtension(),
    preserveSelectionOnFocus(),
    keymap.of([
      { key: 'Mod-f', run: openFindInEditor, scope: 'editor search-panel' },
      indentWithTab,
      ...extraKeymap,
      ...closeBracketsKeymap,
      ...defaultKeymap,
      ...searchKeymap.filter(binding => binding.key !== 'Mod-f'),
      ...historyKeymap,
      ...foldKeymap,
    ]),
    ...extra,
  ]
}
