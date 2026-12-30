import assert from 'node:assert/strict'
import { history, redo, undo } from '@codemirror/commands'
import { EditorState } from '@codemirror/state'
import { createTemplateInsertion, formatTemplateDate, interpolateTemplate, validateTemplateDateFormat } from '../src/app/templates.ts'
import { noteLineEndings, noteText } from '../src/editor/noteLineEndings.ts'

const now = new Date(2026, 5, 16, 20, 31, 41)
assert.equal(formatTemplateDate(now, 'YYYY-MM-DD HH:mm:ss'), '2026-06-16 20:31:41')
assert.equal(formatTemplateDate(now, 'YYYYMMDDHHmmss'), '20260616203141')
assert.equal(formatTemplateDate(now, 'YY/M/D H:m:s'), '26/6/16 20:31:41')
assert.equal(formatTemplateDate(now, 'MMmm'), '0631')
assert.equal(formatTemplateDate(now, 'mmMM'), '3106')
assert.equal(formatTemplateDate(now, 'Mm'), '631')
assert.equal(formatTemplateDate(now, 'mM'), '316')
assert.equal(formatTemplateDate(now, 'YYYY-MMmm-DD'), '2026-0631-16')
assert.equal(validateTemplateDateFormat('YYYYMMDDHHmmss'), null)
for (const whitespace of ['', '   ', '\t']) {
  assert.match(validateTemplateDateFormat(whitespace) ?? '', /1 to 100 characters/)
  assert.throws(() => formatTemplateDate(now, whitespace), /1 to 100 characters/)
}
for (const format of ['Do', 'MMM', 'MMMM', 'dddd', '[YYYY]']) {
  assert.match(validateTemplateDateFormat(format) ?? '', /Unsupported template date\/time format/)
  assert.throws(() => formatTemplateDate(now, format), /Unsupported template date\/time format/)
  assert.throws(
    () => interpolateTemplate('{{date:FORMAT}}'.replace('FORMAT', format), {
      title: 'Daily note', dateFormat: 'YYYY-MM-DD', timeFormat: 'HH:mm', now,
    }),
    /Unsupported template date\/time format/,
  )
}

const rendered = interpolateTemplate(
  '# {{title}}\n{{date}} {{time}}\n{{date:YYYYMMDDHHmmss}} {{time:H:mm}}\n{{unknown}}',
  { title: 'Daily note', dateFormat: 'YYYY-MM-DD', timeFormat: 'HH:mm', now },
)
assert.equal(rendered, '# Daily note\n2026-06-16 20:31\n20260616203141 20:31\n{{unknown}}')
assert.equal(
  interpolateTemplate('# {{title}}', {
    title: '20261230-155230', dateFormat: 'YYYY-MM-DD', timeFormat: 'HH:mm', now,
  }),
  '# 20261230-155230',
)

let state = EditorState.create({ doc: 'before after', selection: { anchor: 7 }, extensions: [history()] })
const insertion = createTemplateInsertion(state, 'template\ncontent')
assert.ok(insertion)
state = insertion.state
assert.equal(state.doc.toString(), 'before template\ncontentafter')
assert.equal(state.selection.main.head, 'before template\ncontent'.length)
assert.equal(undo({ state, dispatch: (transaction) => { state = transaction.state } }), true)
assert.equal(state.doc.toString(), 'before after')
assert.equal(redo({ state, dispatch: (transaction) => { state = transaction.state } }), true)
assert.equal(state.doc.toString(), 'before template\ncontentafter')
assert.equal(createTemplateInsertion(state, ''), null)

state = EditorState.create({ doc: 'draft', selection: { anchor: 5 }, extensions: [history(), noteLineEndings('draft\r\n')] })
state = state.update({
  changes: { from: state.doc.length, insert: ' typed' },
  selection: { anchor: state.doc.length + ' typed'.length },
  userEvent: 'input.type',
}).state
const crlfInsertion = createTemplateInsertion(state, '\r\nTemplate\r\nbody')
assert.ok(crlfInsertion)
state = crlfInsertion.state
assert.equal(state.doc.toString(), 'draft typed\nTemplate\nbody')
assert.equal(state.selection.main.head, state.doc.length, 'CRLF insertion leaves the cursor at the real document end')
assert.equal(noteText(state), 'draft typed\r\nTemplate\r\nbody', 'new template lines follow the note preferred line ending')
assert.equal(undo({ state, dispatch: (transaction) => { state = transaction.state } }), true)
assert.equal(state.doc.toString(), 'draft typed', 'template insertion has a separate undo group from the preceding typing')
assert.equal(undo({ state, dispatch: (transaction) => { state = transaction.state } }), true)
assert.equal(state.doc.toString(), 'draft')

console.log('template interpolation and single-undo insertion checks passed')
