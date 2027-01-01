import { Transaction, type Range } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type Rect, type ViewUpdate } from '@codemirror/view'
import type { Tree } from '@lezer/common'
import { makeIconSvg } from '../livePreviewWidgets'
import { dismissTableMenu, openTableContextMenu } from './contextMenu'
import {
  cellMarkdownOffsetToPlain,
  cellPlainOffsetToMarkdown,
  computeCellSpan,
  computeTableCellSpans,
  parseMarkdownTable,
  serializeMarkdownTable,
} from './markdownTable'
import { createCellSubview, syncSubviewDoc } from './subview'

export type CellSelectionTarget = boolean | { anchor: number; head: number }

interface TableWidgetState {
  from: number
  to: number
  raw: string
  needsRebuild: boolean
  syncFromRaw?: (raw: string) => boolean
  destroy?: () => void
  focusCell?: (rowIdx: number, colIdx: number, targetSel?: CellSelectionTarget) => void
  closeActiveCell?: () => boolean
  focusCellAtSelection?: () => boolean
}

const tableWidgetStates = new WeakMap<HTMLElement, TableWidgetState>()

export function closeActiveTableCell(view: EditorView): boolean {
  let closed = false
  for (const el of view.contentDOM.querySelectorAll<HTMLElement>('.cm-lp-table-block')) {
    if (tableWidgetStates.get(el)?.closeActiveCell?.()) closed = true
  }
  return closed
}

export function focusTableCellAtSelection(view: EditorView): boolean {
  if (view.state.readOnly) return false
  for (const el of view.contentDOM.querySelectorAll<HTMLElement>('.cm-lp-table-block')) {
    if (tableWidgetStates.get(el)?.focusCellAtSelection?.()) return true
  }
  return false
}

export const TABLE_HEIGHT_CACHE = new (class {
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
    if (view.state.readOnly) state.closeActiveCell?.()
    if (this.raw !== state.raw && state.syncFromRaw && !state.syncFromRaw(this.raw)) return false
    if (this.raw !== state.raw) state.raw = this.raw
    state.from = this.from
    state.to = this.to
    dom.dataset.tableFrom = String(this.from)
    dom.dataset.tableTo = String(this.to)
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
    dismissTableMenu(dom)
    tableWidgetStates.get(dom)?.destroy?.()
    tableWidgetStates.delete(dom)
  }

  toDOM(view: EditorView): HTMLElement {
    const parsed = parseMarkdownTable(this.raw)
    const block = document.createElement('div')
    block.className = 'cm-lp-table-block'
    block.contentEditable = 'false'
    block.dataset.tableFrom = String(this.from)
    block.dataset.tableTo = String(this.to)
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

    const withSyncGuard = (fn: () => void) => {
      syncingSubview = true
      try {
        fn()
      } finally {
        syncingSubview = false
      }
    }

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

    const updateCellOffsets = () => {
      const allSpans = computeTableCellSpans(widgetState.raw)
      for (let rIdx = 0; rIdx < cellElements.length; rIdx++) {
        const rowSpans = allSpans[rIdx]
        for (let cIdx = 0; cIdx < cellElements[rIdx].length; cIdx++) {
          const span = rowSpans?.[cIdx] ?? computeCellSpan(widgetState.raw, rIdx, cIdx)
          const cell = cellElements[rIdx][cIdx]
          cell.dataset.cellFrom = String(span.from)
          cell.dataset.cellTo = String(span.to)
        }
      }
    }

    const syncSelectionToParent = (rIdx: number, cIdx: number, cellAnchor: number, cellHead: number) => {
      if (view.state.readOnly || syncingSubview) return
      const span = computeCellSpan(widgetState.raw, rIdx, cIdx)
      const rawCell = widgetState.raw.slice(span.from, span.to)
      const parentAnchor = widgetState.from + span.from + cellPlainOffsetToMarkdown(rawCell, cellAnchor)
      const parentHead = widgetState.from + span.from + cellPlainOffsetToMarkdown(rawCell, cellHead)
      const cur = view.state.selection.main
      if (cur.anchor === parentAnchor && cur.head === parentHead) return
      if (
        parentAnchor < 0
        || parentHead < 0
        || parentAnchor > view.state.doc.length
        || parentHead > view.state.doc.length
      ) {
        return
      }
      view.dispatch({
        selection: { anchor: parentAnchor, head: parentHead },
        scrollIntoView: false,
        annotations: Transaction.addToHistory.of(false),
      })
    }

    const closeActiveCell = (): boolean => {
      dismissTableMenu(block)
      stopInitialDrag?.()
      stopInitialDrag = null
      if (!activeCell) return false
      const previous = activeCell
      if (!view.state.readOnly) {
        const main = previous.view.state.selection.main
        syncSelectionToParent(previous.rowIdx, previous.colIdx, main.anchor, main.head)
      }
      previous.view.destroy()
      previous.element.classList.remove('cm-lp-table-cell-editing')
      previous.element.textContent = cellValue(previous.rowIdx, previous.colIdx)
      activeCell = null
      return true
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

    const focusCell = (rIdx: number, cIdx: number, targetSel: CellSelectionTarget = true) => {
      const target = cellElements[rIdx]?.[cIdx]
      if (!target || view.state.readOnly) return
      const resolveSel = (docLen: number) => {
        if (typeof targetSel === 'boolean') {
          const pos = targetSel ? docLen : 0
          return { anchor: pos, head: pos }
        }
        return {
          anchor: Math.max(0, Math.min(docLen, targetSel.anchor)),
          head: Math.max(0, Math.min(docLen, targetSel.head)),
        }
      }
      if (activeCell?.element === target) {
        const nextSel = resolveSel(activeCell.view.state.doc.length)
        activeCell.view.dispatch({ selection: nextSel })
        syncSelectionToParent(rIdx, cIdx, nextSel.anchor, nextSel.head)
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
        activeCell = null
      }
      const initialDoc = cellValue(rIdx, cIdx)
      const initialSel = resolveSel(initialDoc.length)
      syncSelectionToParent(rIdx, cIdx, initialSel.anchor, initialSel.head)
      target.replaceChildren()
      target.classList.add('cm-lp-table-cell-editing')

      const subview = createCellSubview({
        hostView: view,
        target,
        doc: initialDoc,
        rowIdx: rIdx,
        colIdx: cIdx,
        rowCount: cellElements.length,
        colCount: headers.length,
        isSyncing: () => syncingSubview,
        withSyncGuard,
        onFocusCell: focusCell,
        onAddRowAndFocus: () => {
          if (view.state.readOnly) return
          rows.push(Array(headers.length).fill(''))
          commit(true)
          view.focus()
          focusRebuiltCell(rows.length - 1, 0, true)
        },
        onChange: (value) => {
          if (value === cellValue(rIdx, cIdx)) return
          setCellValue(rIdx, cIdx, value)
          commit(false)
        },
        onSelectionChange: (anchor, head) => {
          syncSelectionToParent(rIdx, cIdx, anchor, head)
        },
      })
      activeCell = { element: target, view: subview, rowIdx: rIdx, colIdx: cIdx }
      subview.dispatch({ selection: initialSel })
      subview.focus()
      subview.requestMeasure()
    }

    const focusCellAtSelection = (): boolean => {
      if (view.state.readOnly) return false
      const sel = view.state.selection.main
      const tableFrom = widgetState.from
      const tableTo = widgetState.to
      if (sel.head < tableFrom || sel.head > tableTo) return false
      const allSpans = computeTableCellSpans(widgetState.raw)
      for (let rIdx = 0; rIdx < cellElements.length; rIdx++) {
        const rowSpans = allSpans[rIdx]
        if (!rowSpans) continue
        for (let cIdx = 0; cIdx < cellElements[rIdx].length; cIdx++) {
          const span = rowSpans[cIdx]
          if (!span) continue
          const cellDocFrom = tableFrom + span.from
          const cellDocTo = tableFrom + span.to
          if (sel.head >= cellDocFrom && sel.head <= cellDocTo) {
            const rawCell = widgetState.raw.slice(span.from, span.to)
            const clampedAnchor = Math.max(cellDocFrom, Math.min(cellDocTo, sel.anchor))
            const plainAnchor = cellMarkdownOffsetToPlain(rawCell, clampedAnchor - cellDocFrom)
            const plainHead = cellMarkdownOffsetToPlain(rawCell, sel.head - cellDocFrom)
            focusCell(rIdx, cIdx, { anchor: plainAnchor, head: plainHead })
            return true
          }
        }
      }
      return false
    }

    widgetState.focusCell = focusCell
    widgetState.closeActiveCell = closeActiveCell
    widgetState.focusCellAtSelection = focusCellAtSelection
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
      const allSpans = computeTableCellSpans(nextRaw)
      for (let rIdx = 0; rIdx < cellElements.length; rIdx++) {
        const rowSpans = allSpans[rIdx]
        for (let cIdx = 0; cIdx < cellElements[rIdx].length; cIdx++) {
          const span = rowSpans?.[cIdx] ?? computeCellSpan(nextRaw, rIdx, cIdx)
          const cell = cellElements[rIdx][cIdx]
          cell.dataset.cellFrom = String(span.from)
          cell.dataset.cellTo = String(span.to)
          cell.style.textAlign = alignments[cIdx] ?? ''
          if (activeCell?.element === cell && !view.state.readOnly) {
            syncSubviewDoc(activeCell.view, cellValue(rIdx, cIdx), withSyncGuard)
          } else {
            if (activeCell?.element === cell && view.state.readOnly) closeActiveCell()
            cell.textContent = cellValue(rIdx, cIdx)
          }
        }
      }
      return true
    }

    const bindCellEvents = (cell: HTMLElement, isHeader: boolean, rowIdx: number, colIdx: number) => {
      const align = alignments[colIdx]
      if (align) cell.style.textAlign = align

      cell.addEventListener('contextmenu', (event) => {
        openTableContextMenu({
          block,
          view,
          event,
          isHeader,
          canDeleteColumn: headers.length > 1,
          onDeleteRow: () => {
            if (rowIdx < 0 || rowIdx >= rows.length) return
            rows.splice(rowIdx, 1)
            if (rows.length > 0) {
              commit(true)
              focusRebuiltCell(Math.min(rowIdx, rows.length - 1), colIdx)
            } else {
              commit(true, true) // With no body row left, place the source caret after the table.
            }
          },
          onDeleteColumn: () => {
            if (headers.length <= 1 || colIdx < 0 || colIdx >= headers.length) return
            headers.splice(colIdx, 1)
            alignments.splice(colIdx, 1)
            for (const row of rows) row.splice(colIdx, 1)
            commit(true)
          },
        })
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
      if (view.state.readOnly) return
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
      if (view.state.readOnly) return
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

export function tableSelectionPlugin() {
  const sync = (view: EditorView) => {
    const ranges = view.state.selection.ranges
    for (const el of view.contentDOM.querySelectorAll<HTMLElement>('.cm-lp-table-block')) {
      const from = Number(el.dataset.tableFrom)
      const to = Number(el.dataset.tableTo)
      const selected = Number.isFinite(from) && Number.isFinite(to) && to > from
        && ranges.some((r) => !r.empty && r.from < to && r.to > from)
      el.classList.toggle('cm-lp-table-selected', selected)
    }
  }
  return ViewPlugin.fromClass(
    class {
      constructor(view: EditorView) {
        sync(view)
      }
      update(update: ViewUpdate) {
        if (update.state.readOnly && update.view.contentDOM.querySelector('.cm-lp-table-cell-editing')) {
          closeActiveTableCell(update.view)
        }
        if (update.selectionSet || update.docChanged || update.viewportChanged) sync(update.view)
      }
    },
  )
}
