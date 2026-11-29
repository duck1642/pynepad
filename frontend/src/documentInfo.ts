import type { EditorState } from '@codemirror/state'
import type { DocumentInfo } from './sharedTypes'

// Count Unicode code points, including the actual line-ending characters on disk.
export function documentCounts(text: string): Pick<DocumentInfo, 'characters' | 'lines' | 'lineEnding'> {
  let characters = 0
  for (const _character of text) characters += 1
  const endings = new Set<string>()
  let lines = 1
  for (const match of text.matchAll(/\r\n|\r|\n/g)) {
    endings.add(match[0])
    lines += 1
  }
  const first = endings.values().next().value
  const lineEnding = endings.size > 1 ? 'Mixed' : first === '\r\n' ? 'CRLF' : first === '\r' ? 'CR' : first === '\n' ? 'LF' : null
  return { characters, lines, lineEnding }
}

export function editorCursor(state: EditorState): NonNullable<DocumentInfo['cursor']> {
  const selection = state.selection.main
  const line = state.doc.lineAt(selection.head)
  const column = Array.from(state.doc.sliceString(line.from, selection.head)).length + 1
  const selected = Array.from(state.doc.sliceString(selection.from, selection.to)).length
  return { line: line.number, column, selected }
}
