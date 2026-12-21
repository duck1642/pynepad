import type { EditorState } from '@codemirror/state'
import type { DocumentInfo } from '../sharedTypes'

// Count Unicode code points, including the actual line-ending characters on disk.
export function documentCounts(text: string): Pick<DocumentInfo, 'characters' | 'lines' | 'lineEnding'> {
  let characters = 0
  let lines = 1
  let hasCrlf = false
  let hasCr = false
  let hasLf = false
  const len = text.length
  for (let i = 0; i < len; i++) {
    const code = text.charCodeAt(i)
    characters += 1
    if (code === 13) {
      lines += 1
      if (i + 1 < len && text.charCodeAt(i + 1) === 10) {
        hasCrlf = true
        characters += 1
        i += 1
      } else {
        hasCr = true
      }
      continue
    }
    if (code === 10) {
      hasLf = true
      lines += 1
      continue
    }
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < len) {
      const next = text.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) i += 1
    }
  }
  const kindCount = (hasCrlf ? 1 : 0) + (hasCr ? 1 : 0) + (hasLf ? 1 : 0)
  const lineEnding = kindCount > 1 ? 'Mixed' : hasCrlf ? 'CRLF' : hasCr ? 'CR' : hasLf ? 'LF' : null
  return { characters, lines, lineEnding }
}

export function editorCursor(state: EditorState): NonNullable<DocumentInfo['cursor']> {
  const selection = state.selection.main
  const line = state.doc.lineAt(selection.head)
  const column = Array.from(state.doc.sliceString(line.from, selection.head)).length + 1
  const selected = Array.from(state.doc.sliceString(selection.from, selection.to)).length
  return { line: line.number, column, selected }
}
