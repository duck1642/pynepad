import assert from 'node:assert/strict'
import { EditorState } from '@codemirror/state'
import { documentCounts, editorCursor } from '../src/editor/documentInfo.ts'

assert.deepEqual(documentCounts(''), { characters: 0, lines: 1, lineEnding: null })
assert.deepEqual(documentCounts('😀a\r\nb\n'), { characters: 6, lines: 3, lineEnding: 'Mixed' })
assert.deepEqual(documentCounts('a\r\nb'), { characters: 4, lines: 2, lineEnding: 'CRLF' })
assert.deepEqual(documentCounts('a\rb'), { characters: 3, lines: 2, lineEnding: 'CR' })
// Large document regression: surrogate pairs + CRLF across 50k lines
const largeChunk = '😀abc\r\n'
const largeDoc = largeChunk.repeat(20_000)
assert.deepEqual(documentCounts(largeDoc), {
  characters: 6 * 20_000,
  lines: 20_001,
  lineEnding: 'CRLF',
})
const mixedDoc = largeDoc + 'tail\n'
assert.deepEqual(documentCounts(mixedDoc), {
  characters: 6 * 20_000 + 5,
  lines: 20_002,
  lineEnding: 'Mixed',
})
const state = EditorState.create({ doc: '😀abc\nnext', selection: { anchor: 2, head: 4 } })
assert.deepEqual(editorCursor(state), { line: 1, column: 4, selected: 2 })
console.log('document information checks passed')
