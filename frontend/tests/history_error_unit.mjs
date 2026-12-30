import assert from 'node:assert/strict'
import { parseHistoryError } from '../src/app/historyError.ts'

// Non-history errors return null.
assert.equal(parseHistoryError(new Error('Permission denied')), null)
assert.equal(parseHistoryError(new Error('Note is read-only and could not be saved')), null)
assert.equal(parseHistoryError(new Error('Note changed on disk')), null)
assert.equal(parseHistoryError('plain string'), null)
assert.equal(parseHistoryError(new Error('broken [pynepad-history-error:{not-json}]')), null)

// Valid structured marker parses cleanly.
const categories = [
  ['path_too_long', 'too long'],
  ['disk_full', 'disk is full'],
  ['permission_denied', 'access was denied'],
  ['file_locked', 'locked'],
  ['collision_exhausted', 'unique snapshot'],
  ['outside_workspace', 'outside the workspace'],
  ['symlink_rejected', 'link or junction'],
  ['damaged_snapshot', 'damaged'],
  ['unknown', 'Could not save Local History'],
]

for (const [category, expectedText] of categories) {
  const payload = JSON.stringify({
    category,
    operation: 'publish_snapshot',
    error_code: `code_${category}`,
    path: `C:\\Users\\test\\pynepad\\history\\a\\b`,
    message: `Raw error for ${category}`,
  })
  const parsed = parseHistoryError(
    new Error(`Could not save local history for note.md: detail [pynepad-history-error:${payload}]`),
  )
  assert.ok(parsed, `Expected parsed error for ${category}`)
  assert.equal(parsed.category, category)
  assert.equal(parsed.operation, 'publish_snapshot')
  assert.equal(parsed.errorCode, `code_${category}`)
  assert.equal(parsed.path, 'C:\\Users\\test\\pynepad\\history\\a\\b')
  assert.ok(parsed.message.includes(expectedText), `Expected "${expectedText}" in "${parsed.message}"`)
}

// Unknown category falls back to 'unknown'.
const fallback = parseHistoryError(
  new Error('err [pynepad-history-error:{"category":"something_new","operation":"stage_snapshot","error_code":"errno=99","path":"x/y"}]'),
)
assert.ok(fallback)
assert.equal(fallback.category, 'unknown')
assert.equal(fallback.operation, 'stage_snapshot')
assert.equal(fallback.errorCode, 'errno=99')
assert.equal(fallback.path, 'x/y')

console.log('history_error_unit: OK')
