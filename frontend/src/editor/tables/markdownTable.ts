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

export function computeCellSpan(raw: string, rIdx: number, cIdx: number): { from: number; to: number } {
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
