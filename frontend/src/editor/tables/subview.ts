import { defaultKeymap, redo, undo } from '@codemirror/commands'
import { EditorState, Transaction } from '@codemirror/state'
import { drawSelection, EditorView, keymap } from '@codemirror/view'

export const tableSubviewTheme = EditorView.theme({
  '&': {
    backgroundColor: 'transparent',
    font: 'inherit',
    lineHeight: 'inherit',
    color: 'inherit',
    height: 'auto',
    minHeight: '0',
    maxWidth: 'none',
  },
  '&.cm-focused': {
    outline: 'none',
  },
  '.cm-scroller': {
    display: 'block',
    justifyContent: 'flex-start',
    overflow: 'hidden',
    padding: '0',
    maxWidth: '100%',
    fontFamily: 'inherit',
    fontWeight: 'inherit',
    lineHeight: 'inherit',
  },
  '.cm-content': {
    flex: 'none',
    width: '100%',
    minWidth: '0',
    maxWidth: '100%',
    boxSizing: 'border-box',
    minHeight: '1.5em',
    padding: '0',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
    caretColor: 'var(--caret-color, var(--ink))',
  },
  '.cm-line': {
    padding: '0',
  },
  // Table cell subview owns its caret and selection styling (marginLeft: '0' prevents left-edge clipping, #22).
  '.cm-cursor, .cm-dropCursor': {
    borderLeftColor: 'var(--caret-color, var(--ink))',
    borderLeftWidth: '1.2px',
    marginLeft: '0',
  },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, & > .cm-scroller > .cm-selectionLayer .cm-selectionBackground': {
    backgroundColor: 'var(--bg-selection)',
  },
  '&.cm-focused .cm-content ::selection, &.cm-focused .cm-content::selection': {
    backgroundColor: 'transparent',
    color: 'inherit',
  },
})

export function syncSubviewDoc(
  subview: EditorView,
  nextValue: string,
  withSyncGuard: (fn: () => void) => void,
): void {
  const current = subview.state.doc.toString()
  if (current === nextValue) return
  const anchor = Math.min(subview.state.selection.main.head, nextValue.length)
  withSyncGuard(() => {
    subview.dispatch({
      changes: { from: 0, to: current.length, insert: nextValue },
      selection: { anchor },
      annotations: Transaction.addToHistory.of(false),
    })
  })
}

export interface CreateCellSubviewOptions {
  hostView: EditorView
  target: HTMLElement
  doc: string
  rowIdx: number
  colIdx: number
  rowCount: number
  colCount: number
  isSyncing: () => boolean
  withSyncGuard: (fn: () => void) => void
  onFocusCell: (rowIdx: number, colIdx: number, toEnd: boolean) => void
  onAddRowAndFocus: () => void
  onChange: (value: string) => void
  onSelectionChange?: (anchor: number, head: number) => void
}

export function createCellSubview(options: CreateCellSubviewOptions): EditorView {
  const {
    hostView,
    target,
    doc,
    rowIdx,
    colIdx,
    rowCount,
    colCount,
    isSyncing,
    withSyncGuard,
    onFocusCell,
    onAddRowAndFocus,
    onChange,
    onSelectionChange,
  } = options

  const subview = new EditorView({
    state: EditorState.create({
      doc,
      extensions: [
        tableSubviewTheme,
        drawSelection({ drawRangeCursor: false, cursorBlinkRate: 1000 }),
        EditorView.lineWrapping,
        keymap.of([
          { key: 'Mod-z', run: () => (hostView.state.readOnly ? true : undo({ state: hostView.state, dispatch: (tr) => hostView.dispatch(tr) })) },
          { key: 'Mod-y', run: () => (hostView.state.readOnly ? true : redo({ state: hostView.state, dispatch: (tr) => hostView.dispatch(tr) })) },
          { key: 'Mod-Shift-z', run: () => (hostView.state.readOnly ? true : redo({ state: hostView.state, dispatch: (tr) => hostView.dispatch(tr) })) },
          {
            key: 'Enter',
            run: () => {
              if (hostView.state.readOnly) return true
              const nextRow = rowIdx + 1
              if (nextRow < rowCount) onFocusCell(nextRow, colIdx, true)
              else hostView.focus()
              return true
            },
          },
          {
            key: 'Shift-Enter',
            run: (cellView) => {
              if (hostView.state.readOnly) return true
              cellView.dispatch(cellView.state.replaceSelection(' '))
              return true
            },
          },
          {
            key: 'Tab',
            run: () => {
              if (hostView.state.readOnly) return true
              if (colIdx + 1 < colCount) onFocusCell(rowIdx, colIdx + 1, true)
              else if (rowIdx + 1 < rowCount) onFocusCell(rowIdx + 1, 0, true)
              else onAddRowAndFocus()
              return true
            },
          },
          {
            key: 'Shift-Tab',
            run: () => {
              if (hostView.state.readOnly) return true
              if (colIdx > 0) onFocusCell(rowIdx, colIdx - 1, true)
              else if (rowIdx > 0) onFocusCell(rowIdx - 1, colCount - 1, true)
              return true
            },
          },
          ...defaultKeymap,
        ]),
      ],
    }),
    parent: target,
    dispatchTransactions: (transactions, cellView) => {
      const syncing = isSyncing()
      const hasDocChange = transactions.some((tr) => tr.docChanged)
      const hasSelection = transactions.some((tr) => tr.selection !== undefined)
      if (!syncing && hostView.state.readOnly) {
        // Block user input, paste, undo/redo, and doc-mutating commands while parent is readOnly.
        if (hasDocChange) return
        cellView.update(transactions)
        return
      }
      cellView.update(transactions)
      if (syncing) return
      if (hasDocChange) {
        let value = cellView.state.doc.toString()
        const singleLineValue = value.replace(/\r?\n+/g, ' ')
        if (singleLineValue !== value) {
          syncSubviewDoc(cellView, singleLineValue, withSyncGuard)
          value = singleLineValue
        }
        onChange(value)
      }
      if (onSelectionChange && (hasDocChange || hasSelection)) {
        const main = cellView.state.selection.main
        onSelectionChange(main.anchor, main.head)
      }
    },
  })
  subview.contentDOM.spellcheck = false
  subview.contentDOM.setAttribute('aria-label', rowIdx === 0 ? 'Edit table header cell' : 'Edit table cell')
  return subview
}
