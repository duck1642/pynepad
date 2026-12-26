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
console.log('line diff checks passed')
