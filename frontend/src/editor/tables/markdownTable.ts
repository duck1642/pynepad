export type TableAlignment = 'left' | 'center' | 'right' | null

export interface ParsedMarkdownTable {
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

export function parseMarkdownTable(raw: string): ParsedMarkdownTable | null {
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

export function serializeMarkdownTable(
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

function isEscapedPipe(line: string, pipeIdx: number): boolean {
  let backslashes = 0
  for (let i = pipeIdx - 1; i >= 0 && line[i] === '\\'; i--) backslashes++
  return (backslashes & 1) === 1
}

export interface CellSpan {
  from: number
  to: number
}

/**
 * Compute exact trimmed source spans `{ from, to }` relative to `line` for each
 * cell in a single pass. Supports optional leading/trailing `|`, padding,
 * escaped `\|`, and empty cells while keeping all offsets within line bounds.
 */
export function computeRowCellSpans(line: string): CellSpan[] {
  let start = 0
  let end = line.length
  while (start < end && (line[start] === ' ' || line[start] === '\t')) start++
  while (end > start && (line[end - 1] === ' ' || line[end - 1] === '\t')) end--
  if (start < end && line[start] === '|') start++
  if (end > start && line[end - 1] === '|' && !isEscapedPipe(line, end - 1)) end--

  const spans: CellSpan[] = []
  let cursor = start
  while (true) {
    while (cursor < end && (line[cursor] === ' ' || line[cursor] === '\t')) cursor++
    const contentStart = cursor
    while (cursor < end) {
      if (line[cursor] === '\\' && cursor + 1 < end && line[cursor + 1] === '|') {
        cursor += 2
        continue
      }
      if (line[cursor] === '|') break
      cursor++
    }
    let contentEnd = cursor
    while (contentEnd > contentStart && (line[contentEnd - 1] === ' ' || line[contentEnd - 1] === '\t')) {
      contentEnd--
    }
    spans.push({ from: contentStart, to: contentEnd })
    if (cursor < end && line[cursor] === '|') {
      cursor++
      continue
    }
    break
  }
  return spans
}

/**
 * Compute source spans for all header and body cells relative to `raw` in a
 * single pass over the table lines (index 0 = header, 1+ = body rows).
 */
export function computeTableCellSpans(raw: string): CellSpan[][] {
  const rows: CellSpan[][] = []
  let lineStart = 0
  let logicalLineIdx = 0
  while (lineStart <= raw.length) {
    const lineBreak = raw.indexOf('\n', lineStart)
    const rawEnd = lineBreak < 0 ? raw.length : lineBreak
    const lineEnd = rawEnd > lineStart && raw[rawEnd - 1] === '\r' ? rawEnd - 1 : rawEnd
    const line = raw.slice(lineStart, lineEnd)
    if (line.trim().length > 0) {
      if (logicalLineIdx !== 1) {
        const spans = computeRowCellSpans(line)
        rows.push(spans.map((span) => ({ from: lineStart + span.from, to: lineStart + span.to })))
      }
      logicalLineIdx++
    }
    if (lineBreak < 0) break
    lineStart = lineBreak + 1
  }
  return rows
}

/**
 * Convert an offset inside an unescaped cell plain value to its corresponding
 * offset inside the raw Markdown cell slice (accounting for escaped `\|`).
 */
export function cellPlainOffsetToMarkdown(rawCell: string, plainOffset: number): number {
  const target = Math.max(0, plainOffset)
  let rawIdx = 0
  let plainIdx = 0
  while (rawIdx < rawCell.length) {
    if (plainIdx >= target) return rawIdx
    if (rawCell[rawIdx] === '\\' && rawIdx + 1 < rawCell.length && rawCell[rawIdx + 1] === '|') {
      rawIdx += 2
      plainIdx += 1
      continue
    }
    rawIdx += 1
    plainIdx += 1
  }
  return rawIdx
}

/**
 * Convert an offset inside the raw Markdown cell slice to its corresponding
 * offset inside the unescaped cell plain value (accounting for escaped `\|`).
 */
export function cellMarkdownOffsetToPlain(rawCell: string, mdOffset: number): number {
  const target = Math.max(0, Math.min(rawCell.length, mdOffset))
  let rawIdx = 0
  let plainIdx = 0
  while (rawIdx < target) {
    if (rawCell[rawIdx] === '\\' && rawIdx + 1 < rawCell.length && rawCell[rawIdx + 1] === '|') {
      if (rawIdx + 2 <= target) {
        rawIdx += 2
        plainIdx += 1
        continue
      }
      return plainIdx
    }
    rawIdx += 1
    plainIdx += 1
  }
  return plainIdx
}

export function computeCellSpan(raw: string, rIdx: number, cIdx: number): CellSpan {
  const targetLogicalIdx = rIdx === 0 ? 0 : rIdx + 1
  let lineStart = 0
  let logicalLineIdx = 0
  while (lineStart <= raw.length) {
    const lineBreak = raw.indexOf('\n', lineStart)
    const rawEnd = lineBreak < 0 ? raw.length : lineBreak
    const lineEnd = rawEnd > lineStart && raw[rawEnd - 1] === '\r' ? rawEnd - 1 : rawEnd
    const line = raw.slice(lineStart, lineEnd)
    if (line.trim().length > 0) {
      if (logicalLineIdx === targetLogicalIdx) {
        const spans = computeRowCellSpans(line)
        const span = spans[cIdx]
        if (span) return { from: lineStart + span.from, to: lineStart + span.to }
        const fallback = Math.min(lineEnd, lineStart + line.length)
        return { from: fallback, to: fallback }
      }
      logicalLineIdx++
    }
    if (lineBreak < 0) break
    lineStart = lineBreak + 1
  }
  return { from: 0, to: 0 }
}
