import type { EditorView } from '@codemirror/view'

export type ModeAnchor = { pos: number; top: number }

export function* modeTables(editor: EditorView) {
  for (const block of editor.contentDOM.querySelectorAll<HTMLElement>(':scope > .cm-lp-table-block')) {
    const table = block.querySelector('table')
    if (!table) continue
    const pos = editor.posAtDOM(block)
    if (!Number.isInteger(pos) || pos < 0 || pos > editor.state.doc.length) continue
    yield { table, header: editor.state.doc.lineAt(pos).number }
  }
}

// The Markdown delimiter line has no rendered row. Map it to the header.
export function renderedRow(editor: EditorView, pos: number) {
  const line = editor.state.doc.lineAt(pos).number
  for (const { table, header } of modeTables(editor)) {
    if (line < header) break
    const row = table.rows[Math.max(0, line - header - 1)]
    if (row) return row
  }
}

// Capture the current layout before switching between Source and Live/Read.
// Keep the visible caret line pinned at its exact viewport Y offset; if the
// caret is offscreen, preserve the top visible line at its current Y offset.
export function captureModeAnchor(editor: EditorView): ModeAnchor | undefined {
  const scroll = editor.scrollDOM
  const origin = scroll.getBoundingClientRect().top
  const caretPos = editor.state.selection.main.head
  const caretLine = editor.state.doc.lineAt(caretPos)
  const start = editor.documentTop - origin
  const caretBlock = editor.lineBlockAt(caretLine.from)
  const top = caretBlock.top + start
  const bottom = caretBlock.bottom + start
  if (top >= 0 && bottom <= scroll.clientHeight) {
    const row = renderedRow(editor, caretLine.from)
    const pinnedTop = row ? row.getBoundingClientRect().top - origin : top
    return { pos: caretLine.from, top: pinnedTop }
  }
  if (!scroll.scrollTop) return
  for (const { table, header } of modeTables(editor)) {
    const bounds = table.getBoundingClientRect()
    if (bounds.top > origin || bounds.bottom <= origin) continue
    for (const row of table.rows) {
      const rect = row.getBoundingClientRect()
      if (rect.top < origin && rect.bottom <= origin + scroll.clientHeight) continue
      const line = header + row.rowIndex + (row.rowIndex ? 1 : 0)
      if (line > editor.state.doc.lines) break
      return { pos: editor.state.doc.line(line).from, top: rect.top - origin }
    }
  }
  const doc = editor.state.doc
  const block = editor.lineBlockAtHeight(-start)
  let line = doc.lineAt(block.from)
  if (block.top + start < 0 && block.bottom + start < scroll.clientHeight && line.number < doc.lines)
    line = doc.line(line.number + 1)
  while (!line.text.trim() && line.number < doc.lines) line = doc.line(line.number + 1)
  return { pos: line.from, top: editor.lineBlockAt(line.from).top + start }
}

export function restoreModeAnchor(editor: EditorView, anchor: ModeAnchor | undefined): void {
  const scroll = editor.scrollDOM
  if (!anchor) {
    editor.coordsAtPos(0)
    scroll.scrollTop = 0
    return
  }
  const alignAnchor = () => {
    editor.coordsAtPos(anchor.pos)
    const row = renderedRow(editor, anchor.pos)
    const block = editor.lineBlockAt(anchor.pos)
    const top = row?.getBoundingClientRect().top ?? editor.documentTop + block.top
    const delta = top - scroll.getBoundingClientRect().top - anchor.top
    if (Math.abs(delta) > 0.5) scroll.scrollTop += delta
  }
  alignAnchor()
  alignAnchor()
}
