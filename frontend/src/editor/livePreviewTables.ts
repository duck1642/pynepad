import { defaultKeymap, redo, undo } from '@codemirror/commands'
import { EditorState, Transaction, type Range } from '@codemirror/state'
import { Decoration, drawSelection, EditorView, keymap, WidgetType, type DecorationSet, type Rect } from '@codemirror/view'
import type { Tree } from '@lezer/common'
import { makeIconSvg } from './livePreviewWidgets'

type TableAlignment = 'left' | 'center' | 'right' | null

interface ParsedMarkdownTable {
  headers: string[]
  alignments: TableAlignment[]
  rows: string[][]
}

function splitMarkdownTableRow(line: string): string[] {
  let trimmed = line.trim()
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1)
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1)
  const cells: string[] = []
  let current = ''
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]
    if (ch === '\\' && i + 1 < trimmed.length && trimmed[i + 1] === '|') {
      current += '|'
      i++
      continue
    }
    if (ch === '|') {
      cells.push(current.trim())
      current = ''
      continue
    }
    current += ch
  }
  cells.push(current.trim())
  return cells
}

function parseTableAlignment(cell: string): TableAlignment | undefined {
  const trimmed = cell.trim()
  if (!/^:?-{1,}:?$/.test(trimmed)) return undefined
  const left = trimmed.startsWith(':')
  const right = trimmed.endsWith(':')
  if (left && right) return 'center'
  if (right) return 'right'
  if (left) return 'left'
  return null
}

function parseMarkdownTable(raw: string): ParsedMarkdownTable | null {
  const lines = raw.split(/\r?\n/).filter((line) => line.trim().length > 0)
  if (lines.length < 2) return null
  const headers = splitMarkdownTableRow(lines[0])
  if (headers.length === 0) return null
  const delimCells = splitMarkdownTableRow(lines[1])
  if (delimCells.length !== headers.length) return null
  const alignments: TableAlignment[] = []
  for (const cell of delimCells) {
    const align = parseTableAlignment(cell)
    if (align === undefined) return null
    alignments.push(align)
  }
  const rows: string[][] = []
  for (const line of lines.slice(2)) {
    const parsed = splitMarkdownTableRow(line)
    if (parsed.length > headers.length) return null
    rows.push(Array.from({ length: headers.length }, (_, idx) => parsed[idx] ?? ''))
  }
  return { headers, alignments, rows }
}

function serializeTableCell(text: string): string {
  return text.replace(/\r?\n+/g, ' ').replace(/(?<!\\)\|/g, '\\|').trim()
}

function serializeMarkdownTable(
  headers: string[],
  alignments: TableAlignment[],
  rows: string[][],
): string {
  const headerLine = `| ${headers.map(serializeTableCell).join(' | ')} |`
  const delimLine = `| ${alignments
    .map((align) => {
      if (align === 'center') return ':---:'
      if (align === 'right') return '---:'
      if (align === 'left') return ':---'
      return '---'
    })
    .join(' | ')} |`
  const bodyLines = rows.map(
    (row) => `| ${Array.from({ length: headers.length }, (_, i) => serializeTableCell(row[i] ?? '')).join(' | ')} |`,
  )
  return [headerLine, delimLine, ...bodyLines].join('\n')
}

interface TableWidgetState {
  from: number
  to: number
  raw: string
  needsRebuild: boolean
  syncFromRaw?: (raw: string) => boolean
  destroy?: () => void
  focusCell?: (rowIdx: number, colIdx: number, toEnd: boolean) => void
}

const tableWidgetStates = new WeakMap<HTMLElement, TableWidgetState>()
const activeTableMenus = new WeakMap<HTMLElement, () => void>()
let dismissActiveTableMenu: (() => void) | null = null

const TABLE_HEIGHT_CACHE = new (class {
  private readonly cache = new Map<string, number>()
  private readonly maxSize = 100

  get(key: string): number | undefined {
    const value = this.cache.get(key)
    if (value !== undefined) {
      this.cache.delete(key)
      this.cache.set(key, value)
    }
    return value
  }

  set(key: string, value: number): void {
    if (this.cache.has(key)) {
      this.cache.delete(key)
    } else if (this.cache.size === this.maxSize) {
      const first = this.cache.keys().next().value
      if (first !== undefined) this.cache.delete(first)
    }
    this.cache.set(key, value)
  }
})()

const tableSubviewTheme = EditorView.theme({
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
  '.cm-cursor, .cm-dropCursor': {
    borderLeftColor: 'var(--caret-color, var(--ink))',
    borderLeftWidth: '1.2px',
    marginLeft: '-0.6px',
  },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, & > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-content ::selection': {
    backgroundColor: 'var(--bg-selection)',
  },
})

function computeCellSpan(raw: string, rIdx: number, cIdx: number): { from: number; to: number } {
  const lineIdx = rIdx === 0 ? 0 : rIdx + 1
  const rawLines = raw.split(/\r?\n/)
  const line = rawLines[lineIdx] ?? ''
  let lineStart = 0
  for (let index = 0; index < lineIdx; index++) {
    const lineBreak = raw.indexOf('\n', lineStart)
    if (lineBreak < 0) return { from: 0, to: 0 }
    lineStart = lineBreak + 1
  }
  let cursor = line.indexOf('|')
  if (cursor < 0) return { from: lineStart, to: lineStart }
  cursor++
  for (let cellIndex = 0; cellIndex <= cIdx; cellIndex++) {
    while (cursor < line.length && /[ \t]/.test(line[cursor])) cursor++
    const contentStart = cursor
    while (cursor < line.length) {
      if (line[cursor] === '\\' && line[cursor + 1] === '|') {
        cursor += 2
        continue
      }
      if (line[cursor] === '|') break
      cursor++
    }
    if (cellIndex === cIdx) {
      let contentEnd = cursor
      while (contentEnd > contentStart && /[ \t]/.test(line[contentEnd - 1])) contentEnd--
      return { from: lineStart + contentStart, to: lineStart + contentEnd }
    }
    cursor++
  }
  return { from: lineStart, to: lineStart }
}

const DEFAULT_MEAN_ROW_HEIGHT = 60

export class TableBlockWidget extends WidgetType {
  constructor(
    readonly raw: string,
    readonly from: number,
    readonly to: number,
  ) {
    super()
  }

  private get cacheKey(): string {
    return String(this.from)
  }

  get estimatedHeight(): number {
    const cached = TABLE_HEIGHT_CACHE.get(this.cacheKey)
    if (cached !== undefined && cached > 0) return cached
    const lineCount = this.raw.split(/\r?\n/).filter((line) => line.trim().length > 0).length
    const visualRows = Math.max(1, lineCount - 1)
    return visualRows * DEFAULT_MEAN_ROW_HEIGHT
  }

  eq(other: TableBlockWidget): boolean {
    return other.raw === this.raw && other.from === this.from && other.to === this.to
  }

  updateDOM(dom: HTMLElement, view: EditorView): boolean {
    const state = tableWidgetStates.get(dom)
    if (!state) return false
    if (state.needsRebuild) return false
    if (this.raw !== state.raw && state.syncFromRaw && !state.syncFromRaw(this.raw)) return false
    if (this.raw !== state.raw) state.raw = this.raw
    state.from = this.from
    state.to = this.to
    const cacheKey = this.cacheKey
    const prevHeight = TABLE_HEIGHT_CACHE.get(cacheKey) ?? 0
    const nextHeight = dom.getBoundingClientRect().height
    if (nextHeight > 0 && prevHeight !== nextHeight) {
      view.requestMeasure({
        read() {
          if (!dom.isConnected) return
          const measured = dom.getBoundingClientRect().height
          if (measured > 0) TABLE_HEIGHT_CACHE.set(cacheKey, measured)
        },
        key: cacheKey,
      })
    }
    return true
  }

  coordsAt(dom: HTMLElement, pos: number, _side: number): Rect | null {
    const cells = dom.querySelectorAll<HTMLElement>('th, td')
    for (const cell of cells) {
      const from = Number(cell.dataset.cellFrom)
      const to = Number(cell.dataset.cellTo)
      if (!Number.isFinite(from) || !Number.isFinite(to)) continue
      if ((from <= pos && pos <= to) || pos < from) {
        const subviewEl = cell.querySelector<HTMLElement>('.cm-editor')
        const subview = subviewEl ? EditorView.findFromDOM(subviewEl) : null
        if (subview && from <= pos && pos <= to) {
          const innerPos = Math.max(0, Math.min(subview.state.doc.length, pos - from))
          const subCoords = subview.coordsAtPos(innerPos)
          if (subCoords) return subCoords
        }
        const rect = cell.getBoundingClientRect()
        const style = getComputedStyle(cell)
        const padLeft = parseFloat(style.paddingLeft) || 0
        const padTop = parseFloat(style.paddingTop) || 0
        const padBottom = parseFloat(style.paddingBottom) || 0
        const left = rect.left + padLeft
        const top = rect.top + padTop
        const bottom = Math.max(top, rect.bottom - padBottom)
        return { left, right: left, top, bottom }
      }
    }
    return dom.getBoundingClientRect()
  }

  destroy(dom: HTMLElement): void {
    activeTableMenus.get(dom)?.()
    tableWidgetStates.get(dom)?.destroy?.()
    tableWidgetStates.delete(dom)
  }

  toDOM(view: EditorView): HTMLElement {
    const parsed = parseMarkdownTable(this.raw)
    const block = document.createElement('div')
    block.className = 'cm-lp-table-block'
    block.contentEditable = 'false'
    if (!parsed) {
      const fallback = document.createElement('pre')
      fallback.textContent = this.raw
      block.appendChild(fallback)
      return block
    }

    const fit = document.createElement('div')
    fit.className = 'cm-lp-table-fit'
    // Clicking the empty gutter beside the table must not let the browser focus cm-content at a block boundary.
    block.addEventListener('mousedown', (event) => {
      if (event.target !== block) return
      const active = document.activeElement
      if (active instanceof HTMLElement && fit.contains(active)) active.blur()
      event.preventDefault()
      event.stopPropagation()
    })

    const widgetState: TableWidgetState = {
      from: this.from,
      to: this.to,
      raw: this.raw,
      needsRebuild: false,
    }
    tableWidgetStates.set(block, widgetState)

    const headers = [...parsed.headers]
    const alignments = [...parsed.alignments]
    const rows = parsed.rows.map((r) => [...r])
    let activeCell: { element: HTMLElement; view: EditorView; rowIdx: number; colIdx: number } | null = null
    let syncingSubview = false

    const commit = (rebuild = false, moveCaretToTableEnd = false) => {
      const nextRaw = serializeMarkdownTable(headers, alignments, rows)
      if (nextRaw === widgetState.raw) return
      if (widgetState.from < 0 || widgetState.to > view.state.doc.length) return
      const prevRaw = widgetState.raw
      const prevFrom = widgetState.from
      const prevTo = widgetState.to
      let prefix = 0
      const minLen = Math.min(prevRaw.length, nextRaw.length)
      while (prefix < minLen && prevRaw[prefix] === nextRaw[prefix]) prefix++
      let suffix = 0
      while (
        suffix < minLen - prefix &&
        prevRaw[prevRaw.length - 1 - suffix] === nextRaw[nextRaw.length - 1 - suffix]
      ) {
        suffix++
      }
      widgetState.raw = nextRaw
      widgetState.to = prevFrom + nextRaw.length
      widgetState.needsRebuild = rebuild
      if (!rebuild) updateCellOffsets()
      view.dispatch({
        changes: {
          from: prevFrom + prefix,
          to: prevTo - suffix,
          insert: nextRaw.slice(prefix, nextRaw.length - suffix),
        },
        ...(moveCaretToTableEnd ? { selection: { anchor: prevFrom + nextRaw.length } } : {}),
      })
    }

    const rowWrap = document.createElement('div')
    rowWrap.className = 'cm-lp-table-row-wrap'

    const scrollBox = document.createElement('div')
    scrollBox.className = 'cm-lp-table-scroll'

    const table = document.createElement('table')
    table.className = 'cm-lp-table'

    const thead = document.createElement('thead')
    const headRow = document.createElement('tr')
    const cellElements: HTMLElement[][] = []
    const headCells: HTMLElement[] = []

    const cellValue = (rIdx: number, cIdx: number) => rIdx === 0 ? headers[cIdx] ?? '' : rows[rIdx - 1]?.[cIdx] ?? ''
    let stopInitialDrag: (() => void) | null = null
    const setCellValue = (rIdx: number, cIdx: number, value: string) => {
      if (rIdx === 0) headers[cIdx] = value
      else if (rows[rIdx - 1]) rows[rIdx - 1][cIdx] = value
    }

    const sourceCellStart = (rIdx: number, cIdx: number) => {
      return widgetState.from + computeCellSpan(widgetState.raw, rIdx, cIdx).from
    }

    const updateCellOffsets = () => {
      for (let rIdx = 0; rIdx < cellElements.length; rIdx++) {
        for (let cIdx = 0; cIdx < cellElements[rIdx].length; cIdx++) {
          const span = computeCellSpan(widgetState.raw, rIdx, cIdx)
          const cell = cellElements[rIdx][cIdx]
          cell.dataset.cellFrom = String(span.from)
          cell.dataset.cellTo = String(span.to)
        }
      }
    }

    const focusCell = (rIdx: number, cIdx: number, toEnd = true) => {
      const target = cellElements[rIdx]?.[cIdx]
      if (!target || view.state.readOnly) return
      if (activeCell?.element === target) {
        activeCell.view.dispatch({ selection: { anchor: toEnd ? activeCell.view.state.doc.length : 0 } })
        activeCell.view.focus()
        return
      }

      stopInitialDrag?.()
      stopInitialDrag = null
      if (activeCell) {
        const previous = activeCell
        previous.view.destroy()
        previous.element.classList.remove('cm-lp-table-cell-editing')
        previous.element.textContent = cellValue(previous.rowIdx, previous.colIdx)
      }
      view.dispatch({ selection: { anchor: sourceCellStart(rIdx, cIdx) } })
      target.replaceChildren()
      target.classList.add('cm-lp-table-cell-editing')

      const subview = new EditorView({
        state: EditorState.create({
          doc: cellValue(rIdx, cIdx),
          extensions: [
            tableSubviewTheme,
            drawSelection({ drawRangeCursor: false, cursorBlinkRate: 1000 }),
            EditorView.lineWrapping,
            keymap.of([
              { key: 'Mod-z', run: () => undo({ state: view.state, dispatch: (tr) => view.dispatch(tr) }) },
              { key: 'Mod-y', run: () => redo({ state: view.state, dispatch: (tr) => view.dispatch(tr) }) },
              { key: 'Mod-Shift-z', run: () => redo({ state: view.state, dispatch: (tr) => view.dispatch(tr) }) },
              {
                key: 'Enter',
                run: () => {
                  const nextRow = rIdx + 1
                  if (nextRow < cellElements.length) focusCell(nextRow, cIdx, true)
                  else view.focus()
                  return true
                },
              },
              {
                key: 'Shift-Enter',
                run: (cellView) => {
                  cellView.dispatch(cellView.state.replaceSelection(' '))
                  return true
                },
              },
              {
                key: 'Tab',
                run: () => {
                  if (cIdx + 1 < headers.length) focusCell(rIdx, cIdx + 1, true)
                  else if (rIdx + 1 < cellElements.length) focusCell(rIdx + 1, 0, true)
                  else {
                    rows.push(Array(headers.length).fill(''))
                    commit(true)
                    view.focus()
                    focusRebuiltCell(rows.length - 1, 0, true)
                  }
                  return true
                },
              },
              {
                key: 'Shift-Tab',
                run: () => {
                  if (cIdx > 0) focusCell(rIdx, cIdx - 1, true)
                  else if (rIdx > 0) focusCell(rIdx - 1, headers.length - 1, true)
                  return true
                },
              },
              ...defaultKeymap,
            ]),
          ],
        }),
        parent: target,
        dispatchTransactions: (transactions, cellView) => {
          cellView.update(transactions)
          if (syncingSubview || view.state.readOnly) return
          let value = cellView.state.doc.toString()
          const singleLineValue = value.replace(/\r?\n+/g, ' ')
          if (singleLineValue !== value) {
            const anchor = Math.min(cellView.state.selection.main.head, singleLineValue.length)
            syncingSubview = true
            try {
              cellView.dispatch({
                changes: { from: 0, to: value.length, insert: singleLineValue },
                selection: { anchor },
                annotations: Transaction.addToHistory.of(false),
              })
            } finally {
              syncingSubview = false
            }
            value = singleLineValue
          }
          setCellValue(rIdx, cIdx, value)
          commit(false)
        },
      })
      subview.contentDOM.spellcheck = false
      subview.contentDOM.setAttribute('aria-label', rIdx === 0 ? 'Edit table header cell' : 'Edit table cell')
      activeCell = { element: target, view: subview, rowIdx: rIdx, colIdx: cIdx }
      subview.dispatch({ selection: { anchor: toEnd ? subview.state.doc.length : 0 } })
      subview.focus()
      subview.requestMeasure()
    }

    const focusRebuiltCell = (bodyRow: number, colIdx: number, toEnd = false) => {
      const expectedDoc = view.state.doc
      const expectedFrom = widgetState.from
      setTimeout(() => {
        if (!view.dom.isConnected || view.state.doc !== expectedDoc || document.activeElement !== view.contentDOM) return
        const rebuiltBlock = Array.from(view.contentDOM.querySelectorAll<HTMLElement>('.cm-lp-table-block')).find((candidate) => {
          try {
            return view.posAtDOM(candidate) === expectedFrom
          } catch {
            return false
          }
        })
        const cell = rebuiltBlock?.querySelectorAll('tbody tr')[bodyRow]?.querySelectorAll('td')[colIdx]
        const rebuiltState = rebuiltBlock ? tableWidgetStates.get(rebuiltBlock) : undefined
        if (!(cell instanceof HTMLElement) || !rebuiltState?.focusCell) return
        rebuiltState.focusCell(bodyRow + 1, colIdx, toEnd)
      }, 0)
    }

    widgetState.focusCell = focusCell
    widgetState.destroy = () => {
      stopInitialDrag?.()
      stopInitialDrag = null
      activeCell?.view.destroy()
      activeCell?.element.classList.remove('cm-lp-table-cell-editing')
      activeCell = null
    }
    widgetState.syncFromRaw = (nextRaw) => {
      const next = parseMarkdownTable(nextRaw)
      if (!next || next.headers.length !== headers.length || next.rows.length !== rows.length) return false
      for (let cIdx = 0; cIdx < headers.length; cIdx++) {
        headers[cIdx] = next.headers[cIdx]
        alignments[cIdx] = next.alignments[cIdx]
      }
      for (let rIdx = 0; rIdx < rows.length; rIdx++) {
        for (let cIdx = 0; cIdx < headers.length; cIdx++) rows[rIdx][cIdx] = next.rows[rIdx][cIdx]
      }
      for (let rIdx = 0; rIdx < cellElements.length; rIdx++) {
        for (let cIdx = 0; cIdx < cellElements[rIdx].length; cIdx++) {
          const span = computeCellSpan(nextRaw, rIdx, cIdx)
          const cell = cellElements[rIdx][cIdx]
          cell.dataset.cellFrom = String(span.from)
          cell.dataset.cellTo = String(span.to)
          cell.style.textAlign = alignments[cIdx] ?? ''
          if (activeCell?.element === cell) {
            const nextValue = cellValue(rIdx, cIdx)
            const current = activeCell.view.state.doc.toString()
            if (current !== nextValue) {
              const anchor = Math.min(activeCell.view.state.selection.main.head, nextValue.length)
              syncingSubview = true
              try {
                activeCell.view.dispatch({
                  changes: { from: 0, to: current.length, insert: nextValue },
                  selection: { anchor },
                  annotations: Transaction.addToHistory.of(false),
                })
              } finally {
                syncingSubview = false
              }
            }
          } else {
            cell.textContent = cellValue(rIdx, cIdx)
          }
        }
      }
      return true
    }

    const openContextMenu = (event: MouseEvent, isHeader: boolean, rowIdx: number, colIdx: number) => {
      if (view.state.readOnly) return
      event.preventDefault()
      event.stopPropagation()
      dismissActiveTableMenu?.()

      const menu = document.createElement('div')
      menu.className = 'cm-lp-table-menu'
      menu.setAttribute('role', 'menu')
      menu.tabIndex = -1
      let closed = false

      const getEnabledItems = () =>
        Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'))

      const close = () => {
        if (closed) return
        closed = true
        document.removeEventListener('pointerdown', onOutsidePointerDown, true)
        document.removeEventListener('contextmenu', onOutsideContextMenu, true)
        document.removeEventListener('keydown', onKeyDown, true)
        window.removeEventListener('blur', close)
        window.removeEventListener('scroll', close, true)
        window.removeEventListener('resize', close)
        menu.remove()
        if (dismissActiveTableMenu === close) dismissActiveTableMenu = null
        if (activeTableMenus.get(block) === close) activeTableMenus.delete(block)
      }

      const onOutsidePointerDown = (pointerEvent: PointerEvent) => {
        if (pointerEvent.target instanceof Node && menu.contains(pointerEvent.target)) return
        close()
      }

      const onOutsideContextMenu = (ctxEvent: MouseEvent) => {
        if (ctxEvent.target instanceof Node && menu.contains(ctxEvent.target)) return
        close()
      }

      const onKeyDown = (keyEvent: KeyboardEvent) => {
        if (keyEvent.key === 'Escape') {
          keyEvent.preventDefault()
          keyEvent.stopPropagation()
          close()
          return
        }
        if (
          keyEvent.key === 'ArrowDown'
          || keyEvent.key === 'ArrowUp'
          || keyEvent.key === 'Home'
          || keyEvent.key === 'End'
        ) {
          keyEvent.preventDefault()
          keyEvent.stopPropagation()
          const items = getEnabledItems()
          if (items.length === 0) return
          const activeIdx = items.indexOf(document.activeElement as HTMLButtonElement)
          if (keyEvent.key === 'Home') {
            items[0].focus()
          } else if (keyEvent.key === 'End') {
            items[items.length - 1].focus()
          } else if (keyEvent.key === 'ArrowDown') {
            items[activeIdx === -1 ? 0 : (activeIdx + 1) % items.length].focus()
          } else {
            items[activeIdx === -1 ? items.length - 1 : (activeIdx - 1 + items.length) % items.length].focus()
          }
        }
      }

      const addMenuItem = (label: string, disabled: boolean, onAction: () => void, danger = false) => {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.className = danger ? 'cm-lp-table-menu-item danger' : 'cm-lp-table-menu-item'
        btn.setAttribute('role', 'menuitem')
        btn.textContent = label
        btn.disabled = disabled
        btn.addEventListener('mousedown', (mouseEvent) => {
          mouseEvent.preventDefault()
          mouseEvent.stopPropagation()
        })
        btn.addEventListener('click', (clickEvent) => {
          clickEvent.preventDefault()
          clickEvent.stopPropagation()
          if (disabled) return
          close()
          if (!block.isConnected || view.state.readOnly) return
          onAction()
          view.focus()
        })
        menu.appendChild(btn)
      }

      if (!isHeader) {
        addMenuItem('Delete row', false, () => {
          if (rowIdx < 0 || rowIdx >= rows.length) return
          rows.splice(rowIdx, 1)
          if (rows.length > 0) {
            commit(true)
            focusRebuiltCell(Math.min(rowIdx, rows.length - 1), colIdx)
          } else {
            commit(true, true) // With no body row left, place the source caret after the table.
          }
        }, true)
      }
      addMenuItem('Delete column', headers.length <= 1, () => {
        if (headers.length <= 1 || colIdx < 0 || colIdx >= headers.length) return
        headers.splice(colIdx, 1)
        alignments.splice(colIdx, 1)
        for (const row of rows) row.splice(colIdx, 1)
        commit(true)
      }, true)

      menu.style.left = `${event.clientX}px`
      menu.style.top = `${event.clientY}px`
      document.body.appendChild(menu)
      const rect = menu.getBoundingClientRect()
      const maxLeft = Math.max(8, window.innerWidth - rect.width - 8)
      const maxTop = Math.max(8, window.innerHeight - rect.height - 8)
      menu.style.left = `${Math.max(8, Math.min(event.clientX, maxLeft))}px`
      menu.style.top = `${Math.max(8, Math.min(event.clientY, maxTop))}px`

      document.addEventListener('pointerdown', onOutsidePointerDown, true)
      document.addEventListener('contextmenu', onOutsideContextMenu, true)
      document.addEventListener('keydown', onKeyDown, true)
      window.addEventListener('blur', close)
      window.addEventListener('scroll', close, true)
      window.addEventListener('resize', close)
      dismissActiveTableMenu = close
      activeTableMenus.set(block, close)
      const firstEnabled = getEnabledItems()[0]
      if (firstEnabled) firstEnabled.focus()
      else menu.focus()
    }

    const bindCellEvents = (cell: HTMLElement, isHeader: boolean, rowIdx: number, colIdx: number) => {
      const align = alignments[colIdx]
      if (align) cell.style.textAlign = align

      cell.addEventListener('contextmenu', (event) => {
        openContextMenu(event, isHeader, rowIdx, colIdx)
      })

      cell.addEventListener('mousedown', (event) => {
        if (event.button !== 0 || activeCell?.element === cell || view.state.readOnly) return
        event.preventDefault()
        event.stopPropagation()
        focusCell(isHeader ? 0 : rowIdx + 1, colIdx, false)
        const subview = activeCell?.view
        const position = subview?.posAtCoords({ x: event.clientX, y: event.clientY })
        if (subview && position !== null && position !== undefined) {
          subview.dispatch({ selection: { anchor: position } })
          subview.focus()
          let finished = false
          let finishDrag = () => {}
          const onMove = (moveEvent: MouseEvent) => {
            if ((moveEvent.buttons & 1) === 0) {
              finishDrag()
              return
            }
            const head = subview.posAtCoords({ x: moveEvent.clientX, y: moveEvent.clientY })
            if (head !== null) subview.dispatch({ selection: { anchor: position, head } })
          }
          finishDrag = () => {
            if (finished) return
            finished = true
            document.removeEventListener('mousemove', onMove, true)
            document.removeEventListener('mouseup', finishDrag, true)
            if (stopInitialDrag === finishDrag) stopInitialDrag = null
          }
          stopInitialDrag = finishDrag
          document.addEventListener('mousemove', onMove, true)
          document.addEventListener('mouseup', finishDrag, true)
        }
      })
    }

    headers.forEach((text, cIdx) => {
      const th = document.createElement('th')
      th.textContent = text
      bindCellEvents(th, true, 0, cIdx)
      headRow.appendChild(th)
      headCells.push(th)
    })
    cellElements.push(headCells)
    thead.appendChild(headRow)
    table.appendChild(thead)

    const tbody = document.createElement('tbody')
    rows.forEach((row, rIdx) => {
      const tr = document.createElement('tr')
      const bodyCells: HTMLElement[] = []
      row.forEach((text, cIdx) => {
        const td = document.createElement('td')
        td.textContent = text
        bindCellEvents(td, false, rIdx, cIdx)
        tr.appendChild(td)
        bodyCells.push(td)
      })
      cellElements.push(bodyCells)
      tbody.appendChild(tr)
    })
    table.appendChild(tbody)

    scrollBox.appendChild(table)

    const addColZone = document.createElement('div')
    addColZone.className = 'cm-lp-table-add-col-zone'
    const addColBtn = document.createElement('button')
    addColBtn.type = 'button'
    addColBtn.className = 'cm-lp-table-add-col'
    addColBtn.setAttribute('aria-label', 'Add column')
    addColBtn.title = 'Add column'
    addColBtn.appendChild(makeIconSvg('plus', 14))
    addColBtn.addEventListener('mousedown', (event) => {
      event.preventDefault()
      event.stopPropagation()
    })
    addColBtn.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      headers.push(`Column ${headers.length + 1}`)
      alignments.push(null)
      for (const row of rows) row.push('')
      commit(true)
    })
    addColZone.appendChild(addColBtn)

    rowWrap.append(scrollBox, addColZone)

    const addRowZone = document.createElement('div')
    addRowZone.className = 'cm-lp-table-add-row-zone'
    const addRowBtn = document.createElement('button')
    addRowBtn.type = 'button'
    addRowBtn.className = 'cm-lp-table-add-row'
    addRowBtn.setAttribute('aria-label', 'Add row')
    addRowBtn.title = 'Add row'
    addRowBtn.appendChild(makeIconSvg('plus', 14))
    addRowBtn.addEventListener('mousedown', (event) => {
      event.preventDefault()
      event.stopPropagation()
    })
    addRowBtn.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      rows.push(Array(headers.length).fill(''))
      commit(true)
    })
    addRowZone.appendChild(addRowBtn)

    fit.append(rowWrap, addRowZone)
    block.appendChild(fit)
    updateCellOffsets()
    const cacheKey = this.cacheKey
    view.requestMeasure({
      read() {
        if (!block.isConnected) return
        const measured = block.getBoundingClientRect().height
        if (measured > 0) TABLE_HEIGHT_CACHE.set(cacheKey, measured)
      },
      key: cacheKey,
    })
    return block
  }

  ignoreEvent(): boolean { return true }
}

export function buildTableBlocks(
  state: EditorView['state'],
  tree: Tree,
  fmBlockTo: number,
): DecorationSet {
  const ranges: Range<Decoration>[] = []
  tree.iterate({
    enter(nodeRef) {
      if (nodeRef.name !== 'Table') return
      if (fmBlockTo > 0 && nodeRef.from < fmBlockTo) return false
      const raw = state.sliceDoc(nodeRef.from, nodeRef.to)
      if (!parseMarkdownTable(raw)) return false
      ranges.push(
        Decoration.replace({
          widget: new TableBlockWidget(raw, nodeRef.from, nodeRef.to),
          block: true,
        }).range(nodeRef.from, nodeRef.to),
      )
      return false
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

export function changeAffectsTables(tr: Transaction, existing: DecorationSet): boolean {
  if (changeTouchesFence(tr)) return true
  let affected = false
  tr.changes.iterChanges((fromA, toA) => {
    if (affected) return
    existing.between(Math.max(0, fromA - 1), toA + 1, () => {
      affected = true
      return false
    })
  })
  if (affected) return true
  tr.changes.iterChanges((_fromA, _toA, fromB, toB) => {
    if (affected) return
    const startLine = tr.state.doc.lineAt(fromB)
    const endLine = toB > startLine.to ? tr.state.doc.lineAt(toB) : startLine
    for (let n = startLine.number; n <= endLine.number; n++) {
      if (tr.state.doc.line(n).text.includes('|')) {
        affected = true
        break
      }
    }
  })
  return affected
}
