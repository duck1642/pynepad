import assert from 'node:assert/strict'
import { parser } from '@lezer/markdown'
import { Marked } from 'marked'
import {
  DEFAULT_HIGHLIGHT_COLORS,
  createHighlightMarked,
  highlightMarkdown,
} from '../src/editor/highlightSyntax.ts'

const lezer = parser.configure(highlightMarkdown)
const marked = new Marked(createHighlightMarked(() => [
  ...DEFAULT_HIGHLIGHT_COLORS,
  { id: 'urgent', hex: '#e08f6a' },
]))

assert.match(lezer.parse('before ==highlight== after').toString(), /AcornHighlight/)
assert.match(marked.parse('before ==highlight== after'), /<mark class="note-highlight" style="--hl-color: #e2c968">highlight<\/mark>/)
assert.match(marked.parse('==blue:blue note=='), /<mark class="note-highlight" data-highlight="blue" style="--hl-color: #89bce5">blue note<\/mark>/)
assert.match(marked.parse('==urgent:fix now=='), /<mark class="note-highlight" data-highlight="urgent" style="--hl-color: #e08f6a">fix now<\/mark>/)
assert.doesNotMatch(lezer.parse('`==code==`').toString(), /AcornHighlight/)
assert.doesNotMatch(marked.parse('`==code==`'), /<mark/)
assert.doesNotMatch(lezer.parse('\\==escaped==').toString(), /AcornHighlight/)
assert.doesNotMatch(marked.parse('\\==escaped=='), /<mark/)
assert.doesNotMatch(marked.parse('==blue:=='), /<mark/)
assert.doesNotMatch(marked.parse('==blue: =='), /<mark/)

// Runs of 3+ '=' must not trigger highlights in either parser.
for (const sample of ['===not===', '====four====', '=====five=====', '===a==', '==a===', '====a==', '==a====']) {
  assert.doesNotMatch(lezer.parse(sample).toString(), /AcornHighlight/, `lezer rejected ${sample}`)
  assert.doesNotMatch(marked.parse(sample), /<mark/, `marked rejected ${sample}`)
}
assert.equal((lezer.parse('==a== === ==b==').toString().match(/AcornHighlight\(/g) ?? []).length, 2)
assert.equal((marked.parse('==a== === ==b==').match(/<mark /g) ?? []).length, 2)
assert.equal((lezer.parse('==a====b==').toString().match(/AcornHighlight\(/g) ?? []).length, 1)
assert.match(marked.parse('==a====b=='), /<mark class="note-highlight" style="--hl-color: #e2c968">a====b<\/mark>/)

// Escapes and inline code spans inside highlights keep precedence.
assert.doesNotMatch(lezer.parse('==escaped\\==').toString(), /AcornHighlight/)
assert.doesNotMatch(marked.parse('==escaped\\=='), /<mark/)
assert.match(lezer.parse('==a\\==b==').toString(), /AcornHighlight/)
assert.match(marked.parse('==a\\==b=='), /<mark class="note-highlight" style="--hl-color: #e2c968">a==b<\/mark>/)
assert.match(lezer.parse('==`a==b`==').toString(), /AcornHighlight/)
assert.match(marked.parse('==`a==b`=='), /<mark class="note-highlight" style="--hl-color: #e2c968"><code>a==b<\/code><\/mark>/)
assert.match(lezer.parse('\\\\==not escaped==').toString(), /AcornHighlight/)
assert.match(marked.parse('\\\\==not escaped=='), /<mark class="note-highlight" style="--hl-color: #e2c968">not escaped<\/mark>/)

// Case-insensitive prefixes, colons, whitespace, Unicode, and multiline content.
assert.match(marked.parse('==BLUE:text=='), /<mark class="note-highlight" data-highlight="blue" style="--hl-color: #89bce5">text<\/mark>/)
assert.match(marked.parse('==blue:şğıöü😀=='), /<mark class="note-highlight" data-highlight="blue" style="--hl-color: #89bce5">şğıöü😀<\/mark>/)
assert.match(marked.parse('==blue: text=='), /<mark class="note-highlight" data-highlight="blue" style="--hl-color: #89bce5"> text<\/mark>/)
assert.match(marked.parse('==unknown:text=='), /<mark class="note-highlight" style="--hl-color: #e2c968">unknown:text<\/mark>/)
assert.match(marked.parse('==12:30=='), /<mark class="note-highlight" style="--hl-color: #e2c968">12:30<\/mark>/)
assert.match(marked.parse('==line1\nline2=='), /<mark class="note-highlight" style="--hl-color: #e2c968">line1\nline2<\/mark>/)
assert.doesNotMatch(marked.parse('== leading=='), /<mark/)
assert.doesNotMatch(marked.parse('==trailing =='), /<mark/)
assert.doesNotMatch(lezer.parse('== leading==').toString(), /AcornHighlight/)
assert.doesNotMatch(lezer.parse('==trailing ==').toString(), /AcornHighlight/)
assert.match(marked.parse('==**bold**=='), /<mark class="note-highlight" style="--hl-color: #e2c968"><strong>bold<\/strong><\/mark>/)
assert.match(marked.parse('**==bold==**'), /<strong><mark class="note-highlight" style="--hl-color: #e2c968">bold<\/mark><\/strong>/)
assert.match(marked.parse('==~~del~~=='), /<mark class="note-highlight" style="--hl-color: #e2c968"><del>del<\/del><\/mark>/)
assert.match(marked.parse('==a== ==b=='), /<mark class="note-highlight" style="--hl-color: #e2c968">a<\/mark> <mark class="note-highlight" style="--hl-color: #e2c968">b<\/mark>/)
console.log('highlight parsing checks passed')
