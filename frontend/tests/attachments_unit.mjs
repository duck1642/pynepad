import assert from 'node:assert/strict'
import { history, undo } from '@codemirror/commands'
import { EditorSelection, EditorState } from '@codemirror/state'
import {
  attachmentKind,
  attachmentKindForFile,
  createAttachmentInsertion,
  isPdfAttachmentPath,
  markdownAttachmentReference,
  markdownImageReference,
} from '../src/app/attachments.ts'

assert.equal(
  markdownImageReference('Diagram #1 [final].png', '../assets/Diagram #1 [final].png'),
  '![Diagram #1 final.png](../assets/Diagram%20%231%20%5Bfinal%5D.png)',
)
assert.equal(
  markdownImageReference('Türkçe image.png', '../assets/Türkçe image (2026).png'),
  '![Türkçe image.png](../assets/T%C3%BCrk%C3%A7e%20image%20%282026%29.png)',
)
assert.equal(
  markdownAttachmentReference('Short clip.mp4', '../assets/Short clip.mp4'),
  '![Short clip.mp4](../assets/Short%20clip.mp4)',
)
assert.equal(attachmentKind('Türkçe code.py'), 'text')
assert.equal(attachmentKind('audio.MP3'), 'audio')
assert.equal(attachmentKind('report.PDF'), 'pdf')
assert.equal(attachmentKind('unsafe.exe'), null)
assert.equal(attachmentKindForFile('blob', 'image/png'), 'image')
assert.equal(attachmentKindForFile('blob', 'image/svg+xml'), null)
assert.equal(isPdfAttachmentPath('../assets/Rel%20notes.pdf'), true)
assert.equal(isPdfAttachmentPath('https://example.test/notes.pdf'), false)

const typed = EditorState.create({
  doc: 'note',
  selection: EditorSelection.cursor(4),
  extensions: [history()],
}).update({
  changes: { from: 4, insert: ' typed' },
  selection: { anchor: 10 },
  userEvent: 'input.type',
}).state
const transaction = createAttachmentInsertion(typed, ['![image](<../assets/image.png>)'], 'input.paste')
assert.ok(transaction)
assert.equal(typed.update(transaction).state.doc.toString(), 'note typed![image](<../assets/image.png>)')

let state = typed.update(transaction).state
const view = { get state() { return state }, dispatch: (spec) => { state = state.update(spec).state } }
assert.equal(undo(view), true)
assert.equal(view.state.doc.toString(), 'note typed', 'one undo removes the image reference only')
assert.equal(undo(view), true)
assert.equal(view.state.doc.toString(), 'note', 'the previous user typing remains a separate undo step')
assert.equal(createAttachmentInsertion(typed, [], 'input.drop'), null)

console.log('Attachment insertion checks passed')
