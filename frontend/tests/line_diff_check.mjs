import assert from 'node:assert/strict'
import { diffLines } from '../src/app/lineDiff.ts'

const kinds = (before, after) => diffLines(before, after).map((row) => row.kind)

assert.deepEqual(kinds('a\nb\nc', 'a\nb\nc'), ['equal', 'equal', 'equal'])
assert.deepEqual(kinds('a\nb\nc', 'a\nx\nc'), ['equal', 'delete', 'insert', 'equal'])
assert.deepEqual(kinds('a\nc', 'a\nb\nc'), ['equal', 'insert', 'equal'])
assert.deepEqual(kinds('a\nb\nc', 'a\nc'), ['equal', 'delete', 'equal'])
assert.deepEqual(kinds('same\nold\nend', 'same\nnew\nend'), ['equal', 'delete', 'insert', 'equal'])

const changed = diffLines('a\nb', 'a\nx\nb')
assert.deepEqual(changed.map((row) => row.kind === 'insert' ? row.newNumber : row.kind === 'equal' ? row.newNumber : row.oldNumber), [1, 2, 3])

const count = (rows) => rows.reduce((acc, row) => {
  acc[row.kind] = (acc[row.kind] || 0) + 1
  return acc
}, { equal: 0, delete: 0, insert: 0 })

const makeLines = (n) => Array.from({ length: n }, (_, i) => `line ${i + 1}: the quick brown fox`)
const before1000 = makeLines(1000)
const after1000 = [...before1000]
after1000[0] += ' [A]'
after1000[999] += ' [B]'
assert.deepEqual(count(diffLines(before1000.join('\n'), after1000.join('\n'))), { equal: 998, delete: 2, insert: 2 })

const beforeMove = makeLines(1005)
const afterMove = [...beforeMove]
const [moved] = afterMove.splice(0, 1)
afterMove.push(moved)
assert.deepEqual(count(diffLines(beforeMove.join('\n'), afterMove.join('\n'))), { equal: 1004, delete: 1, insert: 1 })

assert.deepEqual(count(diffLines('a\nb\nc', 'a\r\nb\r\nc')), { equal: 3, delete: 0, insert: 0 })
assert.deepEqual(diffLines('', ''), [{ kind: 'equal', oldLine: '', newLine: '', oldNumber: 1, newNumber: 1 }])

// Verify fallback beyond MAX_EDIT_DISTANCE produces valid line numbers and grouped remove/add
const hugeA = Array.from({ length: 1200 }, (_, i) => `old ${i}`)
const hugeB = Array.from({ length: 1200 }, (_, i) => `new ${i}`)
const hugeOut = diffLines(hugeA.join('\n'), hugeB.join('\n'))
assert.deepEqual(count(hugeOut), { equal: 0, delete: 1200, insert: 1200 })

console.log('line diff checks passed')
