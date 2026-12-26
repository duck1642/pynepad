import assert from 'node:assert/strict'
import fs from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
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

const textEmbedsSource = fs.readFileSync(new URL('../src/app/textEmbeds.ts', import.meta.url), 'utf8')
const textEmbedsFnSource = stripTypeScriptTypes(
  textEmbedsSource.replace(/^import[^\n]*\n/m, '').replace(/\bexport /g, ''),
  { mode: 'transform' },
)
const { boundTextEmbedPreview } = new Function(`${textEmbedsFnSource}; return { boundTextEmbedPreview };`)()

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
assert.equal(attachmentKindForFile('.png', 'image/png'), 'image')
assert.equal(attachmentKindForFile('.png', 'image/png; charset=binary'), 'image')
assert.equal(attachmentKindForFile('.md', 'text/markdown'), null)
assert.equal(attachmentKindForFile('blob', 'image/svg+xml'), null)
assert.equal(attachmentKindForFile('foo.bar', 'image/png'), null)
assert.equal(isPdfAttachmentPath('../assets/Rel%20notes.pdf'), true)
assert.equal(isPdfAttachmentPath('https://example.test/notes.pdf'), false)

const crOnly = boundTextEmbedPreview('a\r'.repeat(600))
assert.equal(crOnly.truncated, true)
assert.equal(crOnly.content.length, 1000)
const crlf = boundTextEmbedPreview('a\r\n'.repeat(501))
assert.equal(crlf.truncated, true)
assert.equal(crlf.content.length, 1500)
const crExact500 = boundTextEmbedPreview('a\r'.repeat(500))
assert.equal(crExact500.truncated, false)
assert.equal(crExact500.content.length, 1000)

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
