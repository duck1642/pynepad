import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import {
  EditorSelection,
  StateEffect,
  StateField,
  type Extension,
  type Range,
  type Text,
  type Transaction,
} from '@codemirror/state'
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type ViewUpdate,
} from '@codemirror/view'
import type { SyntaxNode, Tree } from '@lezer/common'
import { icons } from './icons'
import {
  parseFrontmatter,
  parseFrontmatterInlineSegments,
  type FrontmatterField,
  type FrontmatterParseResult,
  type FrontmatterValue,
} from './frontmatter'
import {
  inspectEditableFrontmatter,
  planAddListItem,
  planAddProperty,
  planEditListItem,
  planEditScalarField,
  planRemoveListItem,
  type EditableFrontmatterField,
  type EditableFrontmatterItem,
} from './frontmatterEdits'

export type LivePreviewOptions = {
  resolveImageSrc: (src: string) => string | null
  onOpenLink: (href: string, options: { newTab: boolean }) => void
}

const HIDE_DECO = Decoration.replace({})
const FREEZE_RELEASE_MS = 100
const TREE_TICK_BUDGET_MS = 30
const TREE_GROWTH_THRESHOLD = 8192

const INITIAL_BLOCK_PARSE_TARGET = 24_000
const INITIAL_BLOCK_PARSE_BUDGET_MS = 25

const setFrozenEffect = StateEffect.define<boolean>()
const treeGrowthEffect = StateEffect.define<null>()
const toggleCodeWrapEffect = StateEffect.define<number>()
const toggleFrontmatterRawEffect = StateEffect.define<null>()
export const refreshImagesEffect = StateEffect.define<null>()

const frontmatterDocCache = new WeakMap<Text, FrontmatterParseResult>()

export function extractFrontmatterPrefix(doc: Text): string | null {
  if (doc.lines < 2) return null
  const firstLine = doc.line(1)
  const openText = firstLine.text.startsWith('\uFEFF') ? firstLine.text.slice(1) : firstLine.text
  if (!/^---[ \t]*$/.test(openText)) return null
  for (let n = 2; n <= doc.lines; n++) {
    const line = doc.line(n)
    if (/^---[ \t]*$/.test(line.text)) {
      const end = n < doc.lines ? doc.line(n + 1).from : line.to
      return doc.sliceString(0, end)
    }
  }
  return null
}

function parseDocFrontmatter(doc: Text): FrontmatterParseResult {
  const cached = frontmatterDocCache.get(doc)
  if (cached) return cached
  const prefix = extractFrontmatterPrefix(doc)
  const parsed: FrontmatterParseResult = prefix ? parseFrontmatter(prefix) : { kind: 'none', bodyStart: 0 }
  frontmatterDocCache.set(doc, parsed)
  return parsed
}

const frontmatterRawOpenField = StateField.define<boolean>({
  create: () => false,
  update(open, tr) {
    for (const effect of tr.effects) {
      if (effect.is(toggleFrontmatterRawEffect)) return !open
    }
    return open
  },
})

const wrappedCodeBlocksField = StateField.define<Set<number>>({
  create: () => new Set<number>(),
  update(wrapped, tr) {
    let next = wrapped
    if (tr.docChanged && wrapped.size > 0) {
      const mapped = new Set<number>()
      for (const pos of wrapped) mapped.add(tr.changes.mapPos(pos, 1))
      next = mapped
    }
    for (const effect of tr.effects) {
      if (effect.is(toggleCodeWrapEffect)) {
        const updated = new Set(next)
        if (updated.has(effect.value)) updated.delete(effect.value)
        else updated.add(effect.value)
        next = updated
      }
    }
    return next
  },
})

const previewFrozenField = StateField.define<boolean>({
  create: () => false,
  update(frozen, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setFrozenEffect)) return effect.value
    }
    return frozen
  },
})

function isCursorInRange(state: { selection: EditorSelection }, from: number, to: number): boolean {
  for (const range of state.selection.ranges) {
    if (range.from <= to && range.to >= from) return true
  }
  return false
}

function isCursorOnLine(state: { doc: Text; selection: EditorSelection }, from: number, to: number): boolean {
  const startLine = state.doc.lineAt(from).number
  const endLine = state.doc.lineAt(to).number
  for (const range of state.selection.ranges) {
    const selStart = state.doc.lineAt(range.from).number
    const selEnd = state.doc.lineAt(range.to).number
    if (selStart <= endLine && selEnd >= startLine) return true
  }
  return false
}

function makeIconSvg(name: keyof typeof icons, size = 13): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.9')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  // Static SVG paths from ./icons, never workspace data.
  svg.innerHTML = icons[name]
  return svg
}

class BulletWidget extends WidgetType {
  eq(): boolean { return true }
  toDOM(): HTMLElement {
    const span = document.createElement('span')
    span.className = 'cm-lp-bullet'
    span.textContent = '•'
    span.setAttribute('aria-hidden', 'true')
    return span
  }
}

class TaskCheckboxWidget extends WidgetType {
  private dom?: HTMLInputElement

  constructor(readonly checked: boolean, readonly fallbackPos: number) {
    super()
  }

  eq(other: TaskCheckboxWidget): boolean {
    return other.checked === this.checked && other.fallbackPos === this.fallbackPos
  }

  toDOM(view: EditorView): HTMLElement {
    const input = document.createElement('input')
    input.type = 'checkbox'
    input.className = 'cm-lp-checkbox'
    input.checked = this.checked
    input.setAttribute('aria-label', this.checked ? 'Completed task' : 'Incomplete task')
    input.addEventListener('mousedown', (event) => {
      event.preventDefault()
      event.stopPropagation()
    })
    input.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      if (view.state.readOnly) return
      let pos = this.fallbackPos
      try {
        pos = view.posAtDOM(input, 0)
      } catch {
        // Fall back to captured marker position if DOM lookup is unavailable.
      }
      const docSlice = view.state.sliceDoc(pos, pos + 3)
      if (!/^\[[ xX]\]$/.test(docSlice)) return
      const next = docSlice[1] === ' ' ? '[x]' : '[ ]'
      view.dispatch({ changes: { from: pos, to: pos + 3, insert: next } })
    })
    this.dom = input
    return input
  }

  ignoreEvent(): boolean { return true }
}

class CodeHeaderWidget extends WidgetType {
  constructor(
    readonly lang: string,
    readonly code: string,
    readonly blockFrom: number,
    readonly wrapped: boolean,
  ) {
    super()
  }

  eq(other: CodeHeaderWidget): boolean {
    return (
      other.lang === this.lang
      && other.code === this.code
      && other.blockFrom === this.blockFrom
      && other.wrapped === this.wrapped
    )
  }

  toDOM(view: EditorView): HTMLElement {
    const bar = document.createElement('span')
    bar.className = 'cm-lp-code-header'
    const label = document.createElement('span')
    label.className = 'cm-lp-code-lang'
    label.textContent = this.lang || 'code'

    const actions = document.createElement('span')
    actions.className = 'cm-lp-code-actions'

    const wrapButton = document.createElement('button')
    wrapButton.type = 'button'
    wrapButton.className = this.wrapped ? 'cm-lp-code-wrap active' : 'cm-lp-code-wrap'
    wrapButton.setAttribute('aria-label', 'Toggle word wrap')
    wrapButton.setAttribute('aria-pressed', String(this.wrapped))
    wrapButton.title = 'Toggle word wrap'
    wrapButton.appendChild(makeIconSvg('wrap-text', 14))
    wrapButton.addEventListener('mousedown', (event) => {
      event.preventDefault()
      event.stopPropagation()
    })
    wrapButton.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      view.dispatch({ effects: toggleCodeWrapEffect.of(this.blockFrom) })
    })

    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'cm-lp-code-copy'
    button.setAttribute('aria-label', 'Copy code')
    button.title = 'Copy'
    button.appendChild(makeIconSvg('copy', 13))
    button.addEventListener('mousedown', (event) => {
      event.preventDefault()
      event.stopPropagation()
    })
    button.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      void navigator.clipboard?.writeText(this.code).then(() => {
        if (!button.isConnected) return
        button.replaceChildren(makeIconSvg('check', 13))
        button.classList.add('copied')
        window.setTimeout(() => {
          if (!button.isConnected) return
          button.replaceChildren(makeIconSvg('copy', 13))
          button.classList.remove('copied')
        }, 1500)
      }).catch(console.error)
    })

    actions.append(wrapButton, button)
    bar.append(label, actions)
    return bar
  }

  ignoreEvent(): boolean { return true }
}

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
}

const tableWidgetStates = new WeakMap<HTMLElement, TableWidgetState>()
const activeTableMenus = new WeakMap<HTMLElement, () => void>()
let dismissActiveTableMenu: (() => void) | null = null

class TableBlockWidget extends WidgetType {
  constructor(
    readonly raw: string,
    readonly from: number,
    readonly to: number,
  ) {
    super()
  }

  eq(other: TableBlockWidget): boolean {
    return other.raw === this.raw && other.from === this.from && other.to === this.to
  }

  updateDOM(dom: HTMLElement): boolean {
    const state = tableWidgetStates.get(dom)
    if (!state) return false
    if (this.raw === state.raw && !state.needsRebuild) {
      state.from = this.from
      state.to = this.to
      return true
    }
    return false
  }

  destroy(dom: HTMLElement): void {
    activeTableMenus.get(dom)?.()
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

    const commit = (rebuild = false) => {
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
      view.dispatch({
        changes: {
          from: prevFrom + prefix,
          to: prevTo - suffix,
          insert: nextRaw.slice(prefix, nextRaw.length - suffix),
        },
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

    const focusCell = (rIdx: number, cIdx: number) => {
      const target = cellElements[rIdx]?.[cIdx]
      if (!target) return
      target.focus()
      const sel = window.getSelection()
      if (sel) {
        const range = document.createRange()
        range.selectNodeContents(target)
        range.collapse(false)
        sel.removeAllRanges()
        sel.addRange(range)
      }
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

      const addMenuItem = (label: string, disabled: boolean, onAction: () => void) => {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.className = 'cm-lp-table-menu-item'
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
          commit(true)
        })
      }
      addMenuItem('Delete column', headers.length <= 1, () => {
        if (headers.length <= 1 || colIdx < 0 || colIdx >= headers.length) return
        headers.splice(colIdx, 1)
        alignments.splice(colIdx, 1)
        for (const row of rows) row.splice(colIdx, 1)
        commit(true)
      })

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
      cell.contentEditable = 'true'
      cell.spellcheck = true
      const align = alignments[colIdx]
      if (align) cell.style.textAlign = align

      cell.addEventListener('contextmenu', (event) => {
        openContextMenu(event, isHeader, rowIdx, colIdx)
      })

      cell.addEventListener('input', () => {
        const value = (cell.textContent ?? '').replace(/\u00a0/g, ' ')
        if (isHeader) headers[colIdx] = value
        else rows[rowIdx][colIdx] = value
        commit(false)
      })

      cell.addEventListener('keydown', (event) => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
          event.preventDefault()
          event.stopPropagation()
          const sel = window.getSelection()
          if (sel) {
            const range = document.createRange()
            range.selectNodeContents(cell)
            sel.removeAllRanges()
            sel.addRange(range)
          }
          return
        }
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
          commit(false)
          return
        }
        if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault()
          const flatRow = isHeader ? 0 : rowIdx + 1
          if (flatRow + 1 < cellElements.length) {
            focusCell(flatRow + 1, colIdx)
          } else {
            cell.blur()
          }
          return
        }
        if (event.key === 'Tab') {
          event.preventDefault()
          const flatRow = isHeader ? 0 : rowIdx + 1
          const totalCols = headers.length
          if (event.shiftKey) {
            if (colIdx > 0) focusCell(flatRow, colIdx - 1)
            else if (flatRow > 0) focusCell(flatRow - 1, totalCols - 1)
          } else {
            if (colIdx + 1 < totalCols) focusCell(flatRow, colIdx + 1)
            else if (flatRow + 1 < cellElements.length) focusCell(flatRow + 1, 0)
            else {
              rows.push(Array(headers.length).fill(''))
              commit(true)
            }
          }
        }
      })

      cell.addEventListener('blur', (event) => {
        const nextTarget = event.relatedTarget
        if (nextTarget instanceof Node && table.contains(nextTarget)) return
        commit(false)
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

    block.append(rowWrap, addRowZone)
    return block
  }

  ignoreEvent(): boolean { return true }
}

function stopWidgetEvent(el: HTMLElement): void {
  const stop = (event: Event) => {
    event.stopPropagation()
  }
  const stopKeyDown = (event: KeyboardEvent) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') return
    event.stopPropagation()
  }
  el.addEventListener('pointerdown', stop)
  el.addEventListener('mousedown', stop)
  el.addEventListener('click', stop)
  el.addEventListener('dblclick', stop)
  el.addEventListener('keydown', stopKeyDown)
}

function makePencilIcon(size = 11): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  // Static Lucide pencil SVG path, never workspace data.
  svg.innerHTML = '<path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" /><path d="m15 5 4 4" />'
  return svg
}

function createInlineEditButton(onTrigger: () => void): HTMLButtonElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.className = 'cm-lp-fm-item-edit'
  btn.setAttribute('aria-label', 'Edit value')
  btn.title = 'Edit value'
  btn.appendChild(makePencilIcon(11))
  btn.addEventListener('mousedown', (event) => {
    event.preventDefault()
    event.stopPropagation()
  })
  btn.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    onTrigger()
  })
  return btn
}

type ActiveFrontmatterEditor = {
  commit: () => boolean
}

function frontmatterValueHasLinks(val: FrontmatterValue): boolean {
  return val.kind === 'text' && parseFrontmatterInlineSegments(val.text).some((seg) => seg.kind === 'link')
}

function applyFrontmatterEdit(view: EditorView, plan: (docPrefix: string) => { from: number; to: number; insert: string } | null): boolean {
  if (view.state.readOnly) return false
  const prefix = extractFrontmatterPrefix(view.state.doc)
  if (!prefix) return false
  const edit = plan(prefix)
  if (!edit || edit.from < 0 || edit.to > view.state.doc.length) return false
  view.dispatch({ changes: edit })
  return true
}

class FrontmatterCardWidget extends WidgetType {
  constructor(
    readonly rawBlock: string,
    readonly fields: FrontmatterField[],
    readonly options: LivePreviewOptions,
    readonly readOnly: boolean,
  ) {
    super()
  }

  eq(other: FrontmatterCardWidget): boolean {
    return other.rawBlock === this.rawBlock && other.readOnly === this.readOnly
  }

  private createValueNode(val: FrontmatterValue): HTMLElement {
    if (val.kind === 'null' || val.kind === 'empty') {
      const span = document.createElement('span')
      span.className = 'cm-lp-fm-muted'
      span.textContent = val.kind === 'null' ? 'null' : '""'
      return span
    }
    const item = document.createElement('span')
    item.className = 'cm-lp-fm-item'
    for (const seg of parseFrontmatterInlineSegments(val.text)) {
      if (seg.kind === 'text') {
        const span = document.createElement('span')
        span.className = 'cm-lp-fm-text'
        span.textContent = seg.text
        item.appendChild(span)
        continue
      }
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'cm-lp-fm-link'
      btn.textContent = seg.label
      btn.title = seg.href
      btn.addEventListener('mousedown', (event) => {
        if (event.button === 0 || event.button === 1) {
          event.preventDefault()
        }
        event.stopPropagation()
      })
      btn.addEventListener('click', (event) => {
        event.stopPropagation()
        if (event.button === 0) {
          event.preventDefault()
          this.options.onOpenLink(seg.href, { newTab: event.ctrlKey || event.metaKey || event.shiftKey })
        }
      })
      btn.addEventListener('auxclick', (event) => {
        if (event.button !== 1) return
        event.preventDefault()
        event.stopPropagation()
        this.options.onOpenLink(seg.href, { newTab: true })
      })
      item.appendChild(btn)
    }
    return item
  }

  private openInlineInput(
    activeState: { current: ActiveFrontmatterEditor | null },
    initialValue: string,
    ariaLabel: string,
    extraClass: string,
    mount: (input: HTMLInputElement) => void,
    restore: () => void,
    onCommit: (nextValue: string) => boolean,
  ): void {
    if (activeState.current?.commit()) return

    const input = document.createElement('input')
    input.type = 'text'
    input.className = extraClass ? `cm-lp-fm-input ${extraClass}` : 'cm-lp-fm-input'
    input.value = initialValue
    input.setAttribute('aria-label', ariaLabel)
    stopWidgetEvent(input)

    let finished = false
    const controller: ActiveFrontmatterEditor = {
      commit: () => finish(true),
    }
    const finish = (shouldCommit: boolean): boolean => {
      if (finished) return false
      finished = true
      if (activeState.current === controller) activeState.current = null
      if (shouldCommit) {
        const committed = onCommit(input.value)
        if (committed) {
          if (input.isConnected) restore()
          return true
        }
      }
      restore()
      return false
    }
    activeState.current = controller

    input.addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        finish(true)
        return
      }
      if (event.key === 'Enter') {
        event.preventDefault()
        finish(true)
      } else if (event.key === 'Escape') {
        event.preventDefault()
        finish(false)
      }
    })
    input.addEventListener('blur', () => {
      finish(true)
    })

    mount(input)
    input.focus()
    input.select()
  }

  toDOM(view: EditorView): HTMLElement {
    const card = document.createElement('div')
    card.className = 'cm-lp-fm-card'
    const editableByKey = new Map<string, EditableFrontmatterField>()
    for (const meta of inspectEditableFrontmatter(this.rawBlock)) {
      editableByKey.set(meta.key, meta)
    }
    const readOnly = this.readOnly
    const activeState: { current: ActiveFrontmatterEditor | null } = { current: null }

    const toggle = document.createElement('button')
    toggle.type = 'button'
    toggle.className = 'cm-lp-fm-toggle'
    toggle.textContent = 'frontmatter'
    toggle.title = 'Edit raw YAML'
    toggle.addEventListener('mousedown', (event) => {
      event.preventDefault()
      event.stopPropagation()
    })
    toggle.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      activeState.current?.commit()
      const fm = parseDocFrontmatter(view.state.doc)
      if (
        fm.kind !== 'none' &&
        view.state.selection.ranges.some((range) => range.from <= fm.blockTo && range.to >= fm.blockFrom)
      ) {
        const safePos = Math.min(fm.bodyStart, view.state.doc.length)
        view.dispatch({
          effects: toggleFrontmatterRawEffect.of(null),
          selection: EditorSelection.cursor(safePos),
        })
        return
      }
      view.dispatch({ effects: toggleFrontmatterRawEffect.of(null) })
    })
    card.appendChild(toggle)

    const grid = document.createElement('div')
    grid.className = 'cm-lp-fm-grid'
    for (const field of this.fields) {
      const meta = editableByKey.get(field.key)
      const keyEl = document.createElement('div')
      keyEl.className = 'cm-lp-fm-key'
      keyEl.textContent = field.key

      const valEl = document.createElement('div')
      valEl.className = field.kind === 'list' ? 'cm-lp-fm-val cm-lp-fm-list' : 'cm-lp-fm-val'
      if (field.kind === 'scalar') {
        const displayNode = this.createValueNode(field.value)
        valEl.appendChild(displayNode)
        if (!meta?.editable) {
          valEl.classList.add('cm-lp-fm-readonly')
          valEl.title = 'Edit in raw YAML'
        } else if (!readOnly) {
          const hasLinks = frontmatterValueHasLinks(field.value)
          let editBtn: HTMLButtonElement | null = null
          valEl.classList.add('cm-lp-fm-editable')
          if (hasLinks) valEl.classList.add('cm-lp-fm-has-links')
          valEl.title = hasLinks ? 'Double-click to edit' : 'Click to edit'
          const startScalarEdit = () => {
            this.openInlineInput(
              activeState,
              meta.rawText,
              `Edit ${field.key}`,
              '',
              (input) => valEl.replaceChildren(input),
              () => {
                if (!valEl.isConnected) return
                valEl.replaceChildren(displayNode)
                if (editBtn) valEl.appendChild(editBtn)
              },
              (nextValue) => {
                if (nextValue === meta.rawText) return false
                return applyFrontmatterEdit(view, (prefix) => planEditScalarField(prefix, field.key, nextValue))
              },
            )
          }
          if (hasLinks) {
            editBtn = createInlineEditButton(startScalarEdit)
            valEl.appendChild(editBtn)
          }
          valEl.addEventListener(hasLinks ? 'dblclick' : 'click', (event: MouseEvent) => {
            if (event.target instanceof Element && event.target.closest('.cm-lp-fm-link, .cm-lp-fm-input, .cm-lp-fm-item-edit')) return
            event.stopPropagation()
            startScalarEdit()
          })
        }
      } else {
        if (field.items.length === 0) {
          const emptyList = document.createElement('span')
          emptyList.className = 'cm-lp-fm-muted'
          emptyList.textContent = '[]'
          valEl.appendChild(emptyList)
        } else {
          field.items.forEach((item, itemIdx) => {
            const itemMeta: EditableFrontmatterItem | undefined = meta?.items?.[itemIdx]
            const itemWrap = document.createElement('span')
            itemWrap.className = 'cm-lp-fm-list-item'
            const displayNode = this.createValueNode(item)
            itemWrap.appendChild(displayNode)

            let editBtn: HTMLButtonElement | null = null
            let removeBtn: HTMLButtonElement | null = null
            if (!itemMeta?.editable) {
              displayNode.classList.add('cm-lp-fm-readonly')
              displayNode.title = 'Edit in raw YAML'
            } else if (!readOnly) {
              const hasLinks = frontmatterValueHasLinks(item)
              displayNode.classList.add('cm-lp-fm-editable')
              displayNode.title = hasLinks ? 'Double-click to edit' : 'Click to edit'
              const startItemEdit = () => {
                this.openInlineInput(
                  activeState,
                  itemMeta.rawText,
                  `Edit ${field.key} item ${itemIdx + 1}`,
                  'cm-lp-fm-input-inline',
                  (input) => itemWrap.replaceChildren(input),
                  () => {
                    if (!itemWrap.isConnected) return
                    itemWrap.replaceChildren(displayNode)
                    if (editBtn) itemWrap.appendChild(editBtn)
                    if (removeBtn) itemWrap.appendChild(removeBtn)
                  },
                  (nextValue) => {
                    if (nextValue === itemMeta.rawText) return false
                    return applyFrontmatterEdit(view, (prefix) => planEditListItem(prefix, field.key, itemIdx, nextValue))
                  },
                )
              }
              if (hasLinks) {
                editBtn = createInlineEditButton(startItemEdit)
                itemWrap.appendChild(editBtn)
              }
              displayNode.addEventListener(hasLinks ? 'dblclick' : 'click', (event: MouseEvent) => {
                if (event.target instanceof Element && event.target.closest('.cm-lp-fm-link, .cm-lp-fm-input, .cm-lp-fm-item-edit, .cm-lp-fm-item-remove')) return
                event.stopPropagation()
                startItemEdit()
              })
            }

            if (itemMeta?.canRemoveItem && !readOnly) {
              removeBtn = document.createElement('button')
              removeBtn.type = 'button'
              removeBtn.className = 'cm-lp-fm-item-remove'
              removeBtn.setAttribute('aria-label', 'Remove item')
              removeBtn.title = 'Remove item'
              removeBtn.textContent = '×'
              removeBtn.addEventListener('mousedown', (event) => {
                event.preventDefault()
                event.stopPropagation()
              })
              removeBtn.addEventListener('click', (event) => {
                event.preventDefault()
                event.stopPropagation()
                activeState.current?.commit()
                applyFrontmatterEdit(view, (prefix) => planRemoveListItem(prefix, field.key, itemIdx))
              })
              itemWrap.appendChild(removeBtn)
            }
            valEl.appendChild(itemWrap)
          })
        }

        if (meta?.canAddItem && !readOnly) {
          const addBtn = document.createElement('button')
          addBtn.type = 'button'
          addBtn.className = 'cm-lp-fm-item-add'
          addBtn.setAttribute('aria-label', 'Add item')
          addBtn.title = 'Add item'
          addBtn.textContent = '+'
          addBtn.addEventListener('mousedown', (event) => {
            event.preventDefault()
            event.stopPropagation()
          })
          addBtn.addEventListener('click', (event) => {
            event.preventDefault()
            event.stopPropagation()
            let createdInput: HTMLInputElement | null = null
            this.openInlineInput(
              activeState,
              '',
              `Add item to ${field.key}`,
              'cm-lp-fm-input-inline',
              (input) => {
                createdInput = input
                input.placeholder = 'New item'
                addBtn.replaceWith(input)
              },
              () => {
                if (createdInput?.isConnected) createdInput.replaceWith(addBtn)
              },
              (nextValue) => {
                if (nextValue.trim() === '') return false
                return applyFrontmatterEdit(view, (prefix) => planAddListItem(prefix, field.key, nextValue))
              },
            )
          })
          valEl.appendChild(addBtn)
        }
      }
      grid.append(keyEl, valEl)
    }
    card.appendChild(grid)

    if (!readOnly) {
      const footer = document.createElement('div')
      footer.className = 'cm-lp-fm-footer'
      const addPropBtn = document.createElement('button')
      addPropBtn.type = 'button'
      addPropBtn.className = 'cm-lp-fm-add-prop'
      addPropBtn.textContent = '+ Property'
      addPropBtn.addEventListener('mousedown', (event) => {
        event.preventDefault()
        event.stopPropagation()
      })
      addPropBtn.addEventListener('click', (event) => {
        event.preventDefault()
        event.stopPropagation()
        if (activeState.current?.commit()) return
        const form = document.createElement('div')
        form.className = 'cm-lp-fm-add-form'
        stopWidgetEvent(form)

        const keyInput = document.createElement('input')
        keyInput.type = 'text'
        keyInput.className = 'cm-lp-fm-input cm-lp-fm-add-key'
        keyInput.placeholder = 'Key'
        keyInput.setAttribute('aria-label', 'Property key')

        const valueInput = document.createElement('input')
        valueInput.type = 'text'
        valueInput.className = 'cm-lp-fm-input cm-lp-fm-add-value'
        valueInput.placeholder = 'Value'
        valueInput.setAttribute('aria-label', 'Property value')

        const submitBtn = document.createElement('button')
        submitBtn.type = 'button'
        submitBtn.className = 'cm-lp-fm-add-submit'
        submitBtn.textContent = 'Add'

        const cancelBtn = document.createElement('button')
        cancelBtn.type = 'button'
        cancelBtn.className = 'cm-lp-fm-add-cancel'
        cancelBtn.textContent = 'Cancel'

        const errorEl = document.createElement('span')
        errorEl.className = 'cm-lp-fm-add-error'
        errorEl.setAttribute('role', 'alert')
        errorEl.hidden = true

        const showError = (msg: string) => {
          errorEl.textContent = msg
          errorEl.hidden = false
        }

        const cancel = () => {
          if (footer.isConnected) footer.replaceChildren(addPropBtn)
        }

        const submit = () => {
          const key = keyInput.value.trim()
          if (!key) {
            showError('Key cannot be empty.')
            keyInput.focus()
            return
          }
          if (this.fields.some((f) => f.key === key)) {
            showError(`Property "${key}" already exists.`)
            keyInput.focus()
            return
          }
          const ok = applyFrontmatterEdit(view, (prefix) => planAddProperty(prefix, key, valueInput.value))
          if (!ok) {
            showError('Could not add property.')
            return
          }
          if (form.isConnected) cancel()
        }

        const handleKey = (keyEvent: KeyboardEvent) => {
          if (keyEvent.key === 'Enter') {
            keyEvent.preventDefault()
            submit()
          } else if (keyEvent.key === 'Escape') {
            keyEvent.preventDefault()
            cancel()
          }
        }
        keyInput.addEventListener('keydown', handleKey)
        valueInput.addEventListener('keydown', handleKey)
        keyInput.addEventListener('input', () => {
          errorEl.hidden = true
        })
        submitBtn.addEventListener('click', (clickEvent) => {
          clickEvent.preventDefault()
          submit()
        })
        cancelBtn.addEventListener('click', (clickEvent) => {
          clickEvent.preventDefault()
          cancel()
        })

        form.append(keyInput, valueInput, submitBtn, cancelBtn, errorEl)
        footer.replaceChildren(form)
        keyInput.focus()
      })
      footer.appendChild(addPropBtn)
      card.appendChild(footer)
    }

    return card
  }

  ignoreEvent(): boolean { return true }
}

class FrontmatterRawBarWidget extends WidgetType {
  eq(): boolean { return true }

  toDOM(view: EditorView): HTMLElement {
    const bar = document.createElement('div')
    bar.className = 'cm-lp-fm-raw-bar'
    const toggle = document.createElement('button')
    toggle.type = 'button'
    toggle.className = 'cm-lp-fm-toggle'
    toggle.textContent = 'frontmatter'
    toggle.title = 'Show formatted frontmatter'
    toggle.addEventListener('mousedown', (event) => {
      event.preventDefault()
      event.stopPropagation()
    })
    toggle.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      const fm = parseDocFrontmatter(view.state.doc)
      if (
        fm.kind !== 'none' &&
        view.state.selection.ranges.some((range) => range.from <= fm.blockTo && range.to >= fm.blockFrom)
      ) {
        const safePos = Math.min(fm.bodyStart, view.state.doc.length)
        view.dispatch({
          effects: toggleFrontmatterRawEffect.of(null),
          selection: EditorSelection.cursor(safePos),
        })
        return
      }
      view.dispatch({ effects: toggleFrontmatterRawEffect.of(null) })
    })
    bar.appendChild(toggle)
    return bar
  }

  ignoreEvent(): boolean { return true }
}

class FrontmatterInvalidWidget extends WidgetType {
  constructor(readonly error: string) {
    super()
  }

  eq(other: FrontmatterInvalidWidget): boolean {
    return other.error === this.error
  }

  toDOM(): HTMLElement {
    const banner = document.createElement('div')
    banner.className = 'cm-lp-fm-invalid-banner'
    banner.title = this.error
    banner.textContent = 'Invalid YAML'
    return banner
  }

  ignoreEvent(): boolean { return true }
}

const IMAGE_HEIGHT_CACHE = new Map<string, number>()

class ImageWidget extends WidgetType {
  constructor(readonly src: string, readonly alt: string) {
    super()
  }

  eq(other: ImageWidget): boolean {
    return other.src === this.src && other.alt === this.alt
  }

  override get estimatedHeight(): number {
    return IMAGE_HEIGHT_CACHE.get(this.src) ?? 180
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('div')
    wrap.className = 'cm-lp-image-block'
    const img = document.createElement('img')
    img.src = this.src
    img.alt = this.alt
    img.loading = 'lazy'
    img.addEventListener('load', () => {
      if (img.naturalHeight > 0 && img.clientHeight > 0) {
        IMAGE_HEIGHT_CACHE.set(this.src, img.clientHeight)
        if (IMAGE_HEIGHT_CACHE.size > 100) {
          const first = IMAGE_HEIGHT_CACHE.keys().next().value
          if (first) IMAGE_HEIGHT_CACHE.delete(first)
        }
        view.requestMeasure()
      }
    })
    img.addEventListener('error', () => {
      wrap.classList.add('broken')
      img.remove()
      const fallback = document.createElement('span')
      fallback.className = 'cm-lp-image-fallback'
      fallback.textContent = this.alt ? `Image unavailable: ${this.alt}` : 'Image unavailable'
      wrap.appendChild(fallback)
    })
    wrap.appendChild(img)
    return wrap
  }

  ignoreEvent(): boolean { return true }
}

const freezeMousePlugin = ViewPlugin.fromClass(
  class {
    private releaseTimer: number | null = null

    private readonly onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0 || this.view.state.readOnly) return
      const target = event.target
      if (!(target instanceof Node) || !this.view.contentDOM.contains(target)) return
      if (target instanceof Element && target.closest('.cm-lp-checkbox, .cm-lp-code-copy, .cm-lp-code-wrap, .cm-lp-table-block, .cm-lp-fm-card, .cm-lp-fm-raw-bar, .cm-lp-fm-invalid-banner, .cm-lp-link:not(.cm-lp-link-editing)')) return
      if (this.releaseTimer !== null) {
        window.clearTimeout(this.releaseTimer)
        this.releaseTimer = null
      }
      if (!this.view.state.field(previewFrozenField, false)) {
        this.view.dispatch({ effects: setFrozenEffect.of(true) })
      }
    }

    private readonly onPointerUp = () => {
      if (!this.view.state.field(previewFrozenField, false)) return
      if (this.releaseTimer !== null) window.clearTimeout(this.releaseTimer)
      this.releaseTimer = window.setTimeout(() => {
        this.releaseTimer = null
        if (this.view.dom.isConnected && this.view.state.field(previewFrozenField, false)) {
          this.view.dispatch({ effects: setFrozenEffect.of(false) })
        }
      }, FREEZE_RELEASE_MS)
    }

    constructor(readonly view: EditorView) {
      view.dom.addEventListener('pointerdown', this.onPointerDown, { capture: true })
      window.addEventListener('pointerup', this.onPointerUp)
      window.addEventListener('pointercancel', this.onPointerUp)
    }

    destroy() {
      this.view.dom.removeEventListener('pointerdown', this.onPointerDown, { capture: true })
      window.removeEventListener('pointerup', this.onPointerUp)
      window.removeEventListener('pointercancel', this.onPointerUp)
      if (this.releaseTimer !== null) window.clearTimeout(this.releaseTimer)
    }
  },
)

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

function parseImageSyntax(raw: string): { alt: string; src: string } | null {
  const match = /^!\[([^\]]*)\]\(([^\s)"']+)(?:\s+["'][^)]*["'])?\)$/.exec(raw)
  if (!match) return null
  return { alt: match[1] ?? '', src: match[2] ?? '' }
}

function extractLinkHref(state: EditorView['state'], node: SyntaxNode): string {
  const urlNode = node.getChild('URL')
  if (urlNode) return state.sliceDoc(urlNode.from, urlNode.to).trim()
  const raw = state.sliceDoc(node.from, node.to)
  const match = /\]\(([^)\s]+)/.exec(raw)
  return match?.[1] ?? ''
}

function isInsideCodeContext(tree: Tree, pos: number): boolean {
  for (const bias of [-1, 1] as const) {
    let cur: SyntaxNode | null = tree.resolveInner(pos, bias)
    while (cur) {
      if (cur.name === 'FencedCode' || cur.name === 'CodeBlock') return true
      if (
        (cur.name === 'InlineCode' || cur.name === 'CodeText' || cur.name === 'URL' || cur.name === 'HTMLBlock') &&
        pos > cur.from &&
        pos < cur.to
      ) {
        return true
      }
      cur = cur.parent
    }
  }
  return false
}

function findPairedDelimiterSpan(
  text: string,
  offset: number,
  marker: string,
): { from: number; to: number } | null {
  const positions: number[] = []
  let i = 0
  while (i < text.length) {
    if (text[i] === '\\') {
      i += 2
      continue
    }
    if (text[i] === '`') {
      let run = 0
      while (i + run < text.length && text[i + run] === '`') run++
      let j = i + run
      let closedAt = -1
      while (j < text.length) {
        if (text[j] === '`') {
          let closeRun = 0
          while (j + closeRun < text.length && text[j + closeRun] === '`') closeRun++
          if (closeRun === run) {
            closedAt = j + closeRun
            break
          }
          j += closeRun
        } else {
          j++
        }
      }
      i = closedAt !== -1 ? closedAt : i + run
      continue
    }
    if (text.startsWith(marker, i)) {
      if (marker.length === 1 && (text[i - 1] === marker || text[i + 1] === marker)) {
        i++
        continue
      }
      positions.push(i)
      i += marker.length
      continue
    }
    i++
  }

  for (let idx = 0; idx + 1 < positions.length; idx += 2) {
    const innerFrom = positions[idx] + marker.length
    const innerTo = positions[idx + 1]
    if (innerFrom < innerTo && offset >= innerFrom && offset <= innerTo) {
      return { from: innerFrom, to: innerTo }
    }
  }
  return null
}

function supplementMidTypingEmphasis(
  state: EditorView['state'],
  tree: Tree,
  visibleRanges: readonly { from: number; to: number }[],
  ranges: Range<Decoration>[],
): void {
  const seenLines = new Set<number>()
  for (const sel of state.selection.ranges) {
    if (!visibleRanges.some((r) => sel.head >= r.from && sel.head <= r.to)) continue
    if (isInsideCodeContext(tree, sel.head)) continue
    const line = state.doc.lineAt(sel.head)
    if (seenLines.has(line.number)) continue
    seenLines.add(line.number)
    const text = line.text
    const offset = sel.head - line.from
    for (const [marker, cls] of [
      ['**', 'cm-lp-strong'],
      ['__', 'cm-lp-strong'],
      ['~~', 'cm-lp-strike'],
      ['*', 'cm-lp-em'],
    ] as const) {
      const span = findPairedDelimiterSpan(text, offset, marker)
      if (!span) continue
      const inner = text.slice(span.from, span.to)
      if (!inner || inner.includes('\n')) continue
      ranges.push(Decoration.mark({ class: cls }).range(line.from + span.from, line.from + span.to))
    }
  }
}

function buildInlineDecorations(view: EditorView, options: LivePreviewOptions): DecorationSet {
  const { state, visibleRanges } = view
  if (visibleRanges.length === 0) return Decoration.none

  const ranges: Range<Decoration>[] = []
  const maxVisibleTo = visibleRanges.reduce((max, r) => Math.max(max, r.to), 0)
  const tree = ensureSyntaxTree(state, maxVisibleTo, 50) ?? syntaxTree(state)
  const visibleFirstLine = state.doc.lineAt(visibleRanges[0].from).number
  const visibleLastLine = state.doc.lineAt(maxVisibleTo).number
  const seenNodes = new Set<string>()
  const fm = parseDocFrontmatter(state.doc)
  const rawOpen = state.field(frontmatterRawOpenField, false)

  if (fm.kind === 'invalid' || (fm.kind === 'valid' && rawOpen)) {
    const fmFirst = Math.max(state.doc.lineAt(fm.blockFrom).number, visibleFirstLine)
    const fmLast = Math.min(state.doc.lineAt(fm.blockTo).number, visibleLastLine)
    for (let n = fmFirst; n <= fmLast; n++) {
      ranges.push(Decoration.line({ class: 'cm-lp-fm-raw-line' }).range(state.doc.line(n).from))
    }
  }

  const addHideOrSyntax = (from: number, to: number, active: boolean) => {
    if (from >= to) return
    ranges.push((active ? Decoration.mark({ class: 'cm-lp-syntax' }) : HIDE_DECO).range(from, to))
  }

  for (const { from: rangeFrom, to: rangeTo } of visibleRanges) {
    tree.iterate({
      from: rangeFrom,
      to: rangeTo,
      enter(nodeRef) {
        const { name, from, to, node } = nodeRef
        if (fm.kind !== 'none' && to <= fm.blockTo) {
          return false
        }
        const nodeKey = `${name}:${from}:${to}`
        if (seenNodes.has(nodeKey)) {
          if (name === 'FencedCode' && !isCursorInRange(state, from, to)) return false
          return
        }
        seenNodes.add(nodeKey)

        if (name.startsWith('ATXHeading')) {
          const level = Number(name.slice(10))
          if (level >= 1 && level <= 6) {
            const firstLine = Math.max(state.doc.lineAt(from).number, visibleFirstLine)
            const lastLine = Math.min(state.doc.lineAt(to).number, visibleLastLine)
            for (let n = firstLine; n <= lastLine; n++) {
              ranges.push(Decoration.line({ class: `cm-lp-heading cm-lp-h${level}` }).range(state.doc.line(n).from))
            }
            const mark = node.getChild('HeaderMark')
            if (mark) {
              const active = isCursorOnLine(state, from, to)
              const trail = state.sliceDoc(mark.to, mark.to + 1) === ' ' ? 1 : 0
              addHideOrSyntax(mark.from, mark.to + trail, active)
            }
          }
          return
        }

        if (name === 'SetextHeading1' || name === 'SetextHeading2') {
          const level = name === 'SetextHeading1' ? 1 : 2
          const firstLine = Math.max(state.doc.lineAt(from).number, visibleFirstLine)
          const lastLine = Math.min(state.doc.lineAt(to).number, visibleLastLine)
          for (let n = firstLine; n <= lastLine; n++) {
            ranges.push(Decoration.line({ class: `cm-lp-heading cm-lp-h${level}` }).range(state.doc.line(n).from))
          }
          return
        }

        if (name === 'Blockquote') {
          const firstLine = Math.max(state.doc.lineAt(from).number, visibleFirstLine)
          const lastLine = Math.min(state.doc.lineAt(to).number, visibleLastLine)
          for (let n = firstLine; n <= lastLine; n++) {
            ranges.push(Decoration.line({ class: 'cm-lp-blockquote' }).range(state.doc.line(n).from))
          }
          return
        }

        if (name === 'QuoteMark') {
          const active = isCursorOnLine(state, from, to)
          const trail = state.sliceDoc(to, to + 1) === ' ' ? 1 : 0
          addHideOrSyntax(from, to + trail, active)
          return
        }

        if (name === 'HorizontalRule') {
          const active = isCursorOnLine(state, from, to)
          ranges.push(Decoration.line({ class: 'cm-lp-hr' }).range(state.doc.lineAt(from).from))
          addHideOrSyntax(from, to, active)
          return false
        }

        if (name === 'Table') {
          return false
        }

        if (name === 'FencedCode') {
          const openLine = state.doc.lineAt(from)
          const closeLine = state.doc.lineAt(to)
          const closeMark = node.getChildren('CodeMark').find((mark) => state.doc.lineAt(mark.from).number > openLine.number)
          const hasClosingFence = closeMark !== undefined
          const wrapped = state.field(wrappedCodeBlocksField, false)?.has(from) ?? false
          const firstVisible = Math.max(openLine.number, visibleFirstLine)
          const lastVisible = Math.min(closeLine.number, visibleLastLine)
          for (let n = firstVisible; n <= lastVisible; n++) {
            const lineFrom = state.doc.line(n).from
            const cls = [
              'cm-lp-codeblock',
              wrapped ? 'cm-lp-codeblock-wrapped' : '',
              n === openLine.number ? 'cm-lp-codeblock-start' : '',
              n === closeLine.number ? 'cm-lp-codeblock-end' : '',
            ].filter(Boolean).join(' ')
            ranges.push(Decoration.line({ class: cls }).range(lineFrom))
          }

          const active = isCursorInRange(state, from, to)
          if (!active) {
            const infoNode = node.getChild('CodeInfo')
            const lang = infoNode ? state.sliceDoc(infoNode.from, infoNode.to).trim() : ''
            const bodyStart = openLine.to < to ? openLine.to + 1 : openLine.to
            const bodyEnd = hasClosingFence ? (closeLine.from > bodyStart ? closeLine.from - 1 : bodyStart) : to
            const codeBody = bodyEnd > bodyStart ? state.sliceDoc(bodyStart, bodyEnd) : ''
            if (openLine.number >= visibleFirstLine && openLine.number <= visibleLastLine) {
              ranges.push(
                Decoration.replace({ widget: new CodeHeaderWidget(lang, codeBody, from, wrapped) }).range(openLine.from, openLine.to),
              )
            }
            if (hasClosingFence && closeLine.number >= visibleFirstLine && closeLine.number <= visibleLastLine) {
              ranges.push(Decoration.line({ class: 'cm-lp-codeblock-end-hidden' }).range(closeLine.from))
              ranges.push(HIDE_DECO.range(closeLine.from, closeLine.to))
            }
            return false
          }
          for (const mark of node.getChildren('CodeMark')) {
            ranges.push(Decoration.mark({ class: 'cm-lp-syntax' }).range(mark.from, mark.to))
          }
          if (node.getChild('CodeInfo')) {
            const info = node.getChild('CodeInfo')!
            ranges.push(Decoration.mark({ class: 'cm-lp-syntax' }).range(info.from, info.to))
          }
          return
        }

        if (name === 'StrongEmphasis' || name === 'Emphasis' || name === 'Strikethrough') {
          const active = isCursorInRange(state, from, to)
          const markName = name === 'Strikethrough' ? 'StrikethroughMark' : 'EmphasisMark'
          const cls = name === 'StrongEmphasis' ? 'cm-lp-strong' : name === 'Emphasis' ? 'cm-lp-em' : 'cm-lp-strike'
          ranges.push(Decoration.mark({ class: cls }).range(from, to))
          for (const mark of node.getChildren(markName)) {
            addHideOrSyntax(mark.from, mark.to, active)
          }
          return
        }

        if (name === 'InlineCode') {
          const active = isCursorInRange(state, from, to)
          ranges.push(Decoration.mark({ class: 'cm-lp-inline-code' }).range(from, to))
          for (const mark of node.getChildren('CodeMark')) {
            addHideOrSyntax(mark.from, mark.to, active)
          }
          return
        }

        if (name === 'Escape') {
          const active = isCursorInRange(state, from, to)
          addHideOrSyntax(from, from + 1, active)
          return
        }

        if (name === 'Link') {
          const marks = node.getChildren('LinkMark')
          if (marks.length < 3) return
          const active = isCursorInRange(state, from, to)
          const href = extractLinkHref(state, node)
          const labelFrom = marks[0].to
          const labelTo = marks[1].from
          if (labelFrom < labelTo) {
            const attributes: Record<string, string> = { 'data-lp-href': href }
            if (href) {
              attributes.title = active ? `${href} (Ctrl+Click to open)` : href
            }
            ranges.push(
              Decoration.mark({
                class: active ? 'cm-lp-link cm-lp-link-editing' : 'cm-lp-link',
                attributes,
              }).range(labelFrom, labelTo),
            )
          }
          addHideOrSyntax(marks[0].from, marks[0].to, active)
          addHideOrSyntax(marks[1].from, to, active)
          return
        }

        if (name === 'Image') {
          const parsed = parseImageSyntax(state.sliceDoc(from, to))
          if (!parsed || !options.resolveImageSrc(parsed.src)) return
          if (!isCursorOnLine(state, from, to)) {
            ranges.push(HIDE_DECO.range(from, to))
            return false
          }
          ranges.push(Decoration.mark({ class: 'cm-lp-syntax' }).range(from, to))
          return false
        }

        if (name === 'ListMark') {
          const parent = node.parent
          const raw = state.sliceDoc(from, to)
          if (!/^[-+*]$/.test(raw)) return
          const hasTaskSibling = parent?.name === 'ListItem' && parent.getChild('Task') !== null
          if (hasTaskSibling) {
            if (!isCursorOnLine(state, from, to)) {
              const trail = state.sliceDoc(to, to + 1) === ' ' ? 1 : 0
              ranges.push(HIDE_DECO.range(from, to + trail))
            }
            return
          }
          if (!isCursorInRange(state, from, to)) {
            ranges.push(Decoration.replace({ widget: new BulletWidget() }).range(from, to))
          }
          return
        }

        if (name === 'TaskMarker') {
          const markerText = state.sliceDoc(from, to)
          const checked = /^\[[xX]\]$/.test(markerText)
          if (checked) {
            ranges.push(Decoration.line({ class: 'cm-lp-task-done' }).range(state.doc.lineAt(from).from))
          }
          if (!isCursorInRange(state, from, to)) {
            ranges.push(Decoration.replace({ widget: new TaskCheckboxWidget(checked, from) }).range(from, to))
          } else {
            ranges.push(Decoration.mark({ class: 'cm-lp-syntax' }).range(from, to))
          }
        }
      },
    })
  }

  supplementMidTypingEmphasis(state, tree, visibleRanges, ranges)
  return Decoration.set(ranges, true)
}

function getBlockSyntaxTree(state: EditorView['state'], fromGrowth: boolean): Tree {
  if (fromGrowth) return syntaxTree(state)
  const target = Math.min(state.doc.length, INITIAL_BLOCK_PARSE_TARGET)
  return ensureSyntaxTree(state, target, INITIAL_BLOCK_PARSE_BUDGET_MS) ?? syntaxTree(state)
}

function buildImageBlocks(state: EditorView['state'], options: LivePreviewOptions, fromGrowth = false): DecorationSet {
  const ranges: Range<Decoration>[] = []
  const tree = getBlockSyntaxTree(state, fromGrowth)
  tree.iterate({
    enter(nodeRef) {
      if (nodeRef.name !== 'Image') return
      const parsed = parseImageSyntax(state.sliceDoc(nodeRef.from, nodeRef.to))
      if (!parsed) return
      const resolved = options.resolveImageSrc(parsed.src)
      if (!resolved) return
      const line = state.doc.lineAt(nodeRef.from)
      ranges.push(
        Decoration.widget({
          widget: new ImageWidget(resolved, parsed.alt),
          block: true,
          side: 1,
        }).range(line.to),
      )
    },
  })
  return Decoration.set(ranges, true)
}

function changeAffectsImages(tr: Transaction, existing: DecorationSet): boolean {
  let affected = false
  tr.changes.iterChanges((fromA, toA) => {
    if (affected) return
    existing.between(fromA, toA, () => {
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
      if (tr.state.doc.line(n).text.includes('![')) {
        affected = true
        break
      }
    }
  })
  return affected
}

function buildTableBlocks(state: EditorView['state'], fromGrowth = false): DecorationSet {
  const ranges: Range<Decoration>[] = []
  const tree = getBlockSyntaxTree(state, fromGrowth)
  tree.iterate({
    enter(nodeRef) {
      if (nodeRef.name !== 'Table') return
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

function changeAffectsTables(tr: Transaction, existing: DecorationSet): boolean {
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

function buildFrontmatterBlocks(state: EditorView['state'], options: LivePreviewOptions): DecorationSet {
  const fm = parseDocFrontmatter(state.doc)
  if (fm.kind === 'none') return Decoration.none
  const rawOpen = state.field(frontmatterRawOpenField, false)
  if (fm.kind === 'valid') {
    if (!rawOpen) {
      return Decoration.set([
        Decoration.replace({
          widget: new FrontmatterCardWidget(fm.rawBlock, fm.fields, options, state.readOnly),
          block: true,
        }).range(fm.blockFrom, fm.blockTo),
      ])
    }
    return Decoration.set([
      Decoration.widget({
        widget: new FrontmatterRawBarWidget(),
        block: true,
        side: -1,
      }).range(fm.blockFrom),
    ])
  }
  return Decoration.set([
    Decoration.widget({
      widget: new FrontmatterInvalidWidget(fm.error),
      block: true,
      side: -1,
    }).range(fm.blockFrom),
  ])
}

function changeAffectsFrontmatter(tr: Transaction, existing: DecorationSet): boolean {
  let oldEnd = tr.startState.doc.line(1).to
  const hasExisting = existing !== Decoration.none
  if (hasExisting) {
    existing.between(0, tr.startState.doc.length, (from, to) => {
      const lineEnd = tr.startState.doc.lineAt(to).to
      if (lineEnd > oldEnd) oldEnd = lineEnd
      if (from === to && from <= 1) {
        // Widget decoration at blockFrom (0, or 1 after BOM) has zero length; check the prefix end on startState.
        const oldPrefix = extractFrontmatterPrefix(tr.startState.doc)
        if (oldPrefix && oldPrefix.length > oldEnd) oldEnd = oldPrefix.length
      }
      return false
    })
  }
  const newFirstLine = tr.state.doc.line(1)
  const newOpenText = newFirstLine.text.startsWith('\uFEFF') ? newFirstLine.text.slice(1) : newFirstLine.text
  const newStartsWithFence = /^---[ \t]*$/.test(newOpenText)
  let touched = false
  tr.changes.iterChanges((fromA, _toA, fromB, toB) => {
    if (touched) return
    if (fromA <= oldEnd || fromB <= newFirstLine.to) {
      touched = true
      return
    }
    if (!hasExisting && newStartsWithFence) {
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

export function createLivePreviewExtensions(options: LivePreviewOptions): Extension[] {
  const inlinePlugin = ViewPlugin.fromClass(
    class {
      decorations: DecorationSet

      constructor(view: EditorView) {
        this.decorations = buildInlineDecorations(view, options)
      }

      update(update: ViewUpdate) {
        if (update.transactions.some((tr) => tr.isUserEvent('input.type.compose'))) {
          if (update.docChanged) this.decorations = this.decorations.map(update.changes)
          return
        }
        if (update.state.field(previewFrozenField, false)) {
          if (update.docChanged) this.decorations = this.decorations.map(update.changes)
          return
        }
        const treeGrew = update.transactions.some((tr) => tr.effects.some((e) => e.is(treeGrowthEffect)))
        const imagesRefreshed = update.transactions.some((tr) => tr.effects.some((e) => e.is(refreshImagesEffect)))
        const wrapToggled = update.transactions.some((tr) => tr.effects.some((e) => e.is(toggleCodeWrapEffect)))
        const fmToggled = update.transactions.some((tr) => tr.effects.some((e) => e.is(toggleFrontmatterRawEffect)))
        const unfroze =
          update.startState.field(previewFrozenField, false) && !update.state.field(previewFrozenField, false)
        if (update.docChanged || update.selectionSet || update.focusChanged || update.viewportChanged || treeGrew || imagesRefreshed || wrapToggled || fmToggled || unfroze) {
          this.decorations = buildInlineDecorations(update.view, options)
        }
      }
    },
    { decorations: (plugin) => plugin.decorations },
  )

  const imageBlocksField = StateField.define<DecorationSet>({
    create: (state) => buildImageBlocks(state, options),
    update(deco, tr) {
      if (tr.effects.some((e) => e.is(treeGrowthEffect) || e.is(refreshImagesEffect))) {
        return buildImageBlocks(tr.state, options, tr.effects.some((e) => e.is(treeGrowthEffect)))
      }
      if (!tr.docChanged) return deco
      const mapped = deco.map(tr.changes)
      if (!changeAffectsImages(tr, deco)) return mapped
      return buildImageBlocks(tr.state, options)
    },
    provide: (field) => EditorView.decorations.from(field),
  })

  const tableBlocksField = StateField.define<DecorationSet>({
    create: (state) => buildTableBlocks(state),
    update(deco, tr) {
      if (tr.effects.some((e) => e.is(treeGrowthEffect))) return buildTableBlocks(tr.state, true)
      if (!tr.docChanged) return deco
      const mapped = deco.map(tr.changes)
      if (!changeAffectsTables(tr, deco)) return mapped
      return buildTableBlocks(tr.state)
    },
    provide: (field) => EditorView.decorations.from(field),
  })

  const frontmatterBlocksField = StateField.define<DecorationSet>({
    create: (state) => buildFrontmatterBlocks(state, options),
    update(deco, tr) {
      if (
        tr.effects.some((e) => e.is(toggleFrontmatterRawEffect)) ||
        tr.state.readOnly !== tr.startState.readOnly
      ) {
        return buildFrontmatterBlocks(tr.state, options)
      }
      if (!tr.docChanged) return deco
      if (!changeAffectsFrontmatter(tr, deco)) return deco
      return buildFrontmatterBlocks(tr.state, options)
    },
    provide: (field) => EditorView.decorations.from(field),
  })

  const linkClickHandlers = EditorView.domEventHandlers({
    mousedown(event) {
      if (!(event.target instanceof Element)) return false
      const linkEl = event.target.closest<HTMLElement>('.cm-lp-link')
      if (!linkEl) return false
      const editing = linkEl.classList.contains('cm-lp-link-editing')
      if (event.button === 1 || (event.button === 0 && (!editing || event.ctrlKey || event.metaKey))) {
        event.preventDefault()
        return true
      }
      return false
    },
    click(event) {
      if (!(event.target instanceof Element)) return false
      const linkEl = event.target.closest<HTMLElement>('.cm-lp-link')
      if (!linkEl || event.button !== 0) return false
      const editing = linkEl.classList.contains('cm-lp-link-editing')
      if (editing && !event.ctrlKey && !event.metaKey) return false
      const href = linkEl.getAttribute('data-lp-href') ?? ''
      if (!href) return false
      event.preventDefault()
      options.onOpenLink(href, { newTab: event.ctrlKey || event.metaKey || event.shiftKey })
      return true
    },
    auxclick(event) {
      if (event.button !== 1 || !(event.target instanceof Element)) return false
      const linkEl = event.target.closest<HTMLElement>('.cm-lp-link')
      if (!linkEl) return false
      const href = linkEl.getAttribute('data-lp-href') ?? ''
      if (!href) return false
      event.preventDefault()
      options.onOpenLink(href, { newTab: true })
      return true
    },
  })

  return [
    previewFrozenField,
    frontmatterRawOpenField,
    wrappedCodeBlocksField,
    freezeMousePlugin,
    treeProgressPlugin,
    inlinePlugin,
    frontmatterBlocksField,
    imageBlocksField,
    tableBlocksField,
    linkClickHandlers,
  ]
}
