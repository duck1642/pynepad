import assert from 'node:assert/strict'
import { GFM, parser } from '@lezer/markdown'
import { Marked } from 'marked'
import {
  DEFAULT_HIGHLIGHT_COLORS,
  buildHighlightColorMap,
  createHighlightMarked,
  highlightMarkdown,
  parseHighlightBody,
} from '../src/editor/highlightSyntax.ts'

const lezer = parser.configure([GFM, highlightMarkdown])
const testColors = [
  ...DEFAULT_HIGHLIGHT_COLORS,
  { id: 'urgent', hex: '#e08f6a' },
]
const testColorMap = buildHighlightColorMap(testColors)
const marked = new Marked(createHighlightMarked(() => testColors))

assert.match(lezer.parse('before ==highlight== after').toString(), /PyneHighlight/)
assert.match(marked.parse('before ==highlight== after'), /<mark class="note-highlight" style="--hl-color: #e2c968">highlight<\/mark>/)
assert.match(marked.parse('==blue:blue note=='), /<mark class="note-highlight" data-highlight="blue" style="--hl-color: #89bce5">blue note<\/mark>/)
assert.match(marked.parse('==urgent:fix now=='), /<mark class="note-highlight" data-highlight="urgent" style="--hl-color: #e08f6a">fix now<\/mark>/)
assert.doesNotMatch(lezer.parse('`==code==`').toString(), /PyneHighlight/)
assert.doesNotMatch(marked.parse('`==code==`'), /<mark/)
assert.doesNotMatch(lezer.parse('\\==escaped==').toString(), /PyneHighlight/)
assert.doesNotMatch(marked.parse('\\==escaped=='), /<mark/)
assert.doesNotMatch(marked.parse('==blue:=='), /<mark/)
assert.doesNotMatch(marked.parse('==blue: =='), /<mark/)

// Runs of 3+ '=' must not trigger highlights in either parser.
for (const sample of ['===not===', '====four====', '=====five=====', '===a==', '==a===', '====a==', '==a====']) {
  assert.doesNotMatch(lezer.parse(sample).toString(), /PyneHighlight/, `lezer rejected ${sample}`)
  assert.doesNotMatch(marked.parse(sample), /<mark/, `marked rejected ${sample}`)
}
assert.equal((lezer.parse('==a== === ==b==').toString().match(/PyneHighlight\(/g) ?? []).length, 2)
assert.equal((marked.parse('==a== === ==b==').match(/<mark /g) ?? []).length, 2)
assert.equal((lezer.parse('==a====b==').toString().match(/PyneHighlight\(/g) ?? []).length, 1)
assert.match(marked.parse('==a====b=='), /<mark class="note-highlight" style="--hl-color: #e2c968">a====b<\/mark>/)

// Escapes and inline code spans inside highlights keep precedence.
assert.doesNotMatch(lezer.parse('==escaped\\==').toString(), /PyneHighlight/)
assert.doesNotMatch(marked.parse('==escaped\\=='), /<mark/)
assert.match(lezer.parse('==a\\==b==').toString(), /PyneHighlight/)
assert.match(marked.parse('==a\\==b=='), /<mark class="note-highlight" style="--hl-color: #e2c968">a==b<\/mark>/)
assert.match(lezer.parse('==`a==b`==').toString(), /PyneHighlight/)
assert.match(marked.parse('==`a==b`=='), /<mark class="note-highlight" style="--hl-color: #e2c968"><code>a==b<\/code><\/mark>/)
assert.match(lezer.parse('\\\\==not escaped==').toString(), /PyneHighlight/)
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
assert.doesNotMatch(lezer.parse('== leading==').toString(), /PyneHighlight/)
assert.doesNotMatch(lezer.parse('==trailing ==').toString(), /PyneHighlight/)
assert.match(marked.parse('==**bold**=='), /<mark class="note-highlight" style="--hl-color: #e2c968"><strong>bold<\/strong><\/mark>/)
assert.match(marked.parse('**==bold==**'), /<strong><mark class="note-highlight" style="--hl-color: #e2c968">bold<\/mark><\/strong>/)
assert.match(marked.parse('==~~del~~=='), /<mark class="note-highlight" style="--hl-color: #e2c968"><del>del<\/del><\/mark>/)
assert.match(marked.parse('==a== ==b=='), /<mark class="note-highlight" style="--hl-color: #e2c968">a<\/mark> <mark class="note-highlight" style="--hl-color: #e2c968">b<\/mark>/)

// Link, table, strikethrough, backslash, and blank-line parity checks.
assert.equal((lezer.parse('[==a==](https://example.com)').toString().match(/PyneHighlight\(/g) ?? []).length, 1)
assert.match(marked.parse('[==a==](https://example.com)'), /<a href="https:\/\/example\.com"><mark class="note-highlight" style="--hl-color: #e2c968">a<\/mark><\/a>/)
assert.equal((lezer.parse('==[a](https://example.com)==').toString().match(/PyneHighlight\(/g) ?? []).length, 1)
assert.match(marked.parse('==[a](https://example.com)=='), /<mark class="note-highlight" style="--hl-color: #e2c968"><a href="https:\/\/example\.com">a<\/a><\/mark>/)
assert.doesNotMatch(lezer.parse('[a](https://example.com/==b==)').toString(), /PyneHighlight/)
assert.doesNotMatch(marked.parse('[a](https://example.com/==b==)'), /<mark/)
assert.equal((lezer.parse('==[a==b](https://example.com)==').toString().match(/PyneHighlight\(/g) ?? []).length, 1)
assert.match(marked.parse('==[a==b](https://example.com)=='), /<mark class="note-highlight" style="--hl-color: #e2c968"><a href="https:\/\/example\.com">a==b<\/a><\/mark>/)
assert.match(marked.parse('| ==a== | b |'), /<mark class="note-highlight" style="--hl-color: #e2c968">a<\/mark>/)
assert.match(marked.parse('| ==a | b== |'), /<mark class="note-highlight" style="--hl-color: #e2c968">a | b<\/mark>/)
assert.doesNotMatch(lezer.parse('==a\n\nb==').toString(), /PyneHighlight/)
assert.doesNotMatch(marked.parse('==a\n\nb=='), /<mark/)
assert.doesNotMatch(lezer.parse('~~==a~~ b==').toString(), /PyneHighlight/)
assert.doesNotMatch(marked.parse('~~==a~~ b=='), /<mark/)
assert.equal((lezer.parse('==~~a~~ b==').toString().match(/PyneHighlight\(/g) ?? []).length, 1)
assert.match(marked.parse('==~~a~~ b=='), /<mark class="note-highlight" style="--hl-color: #e2c968"><del>a<\/del> b<\/mark>/)
assert.match(marked.parse('==a\\\\== b'), /<mark class="note-highlight" style="--hl-color: #e2c968">a\\<\/mark> b/)
assert.match(marked.parse('==a\\\\\\==b=='), /<mark class="note-highlight" style="--hl-color: #e2c968">a\\==b<\/mark>/)
assert.equal(parseHighlightBody('blue:', testColorMap), null)
assert.equal(parseHighlightBody('blue: ', testColorMap), null)
console.log('highlight parsing checks passed')
