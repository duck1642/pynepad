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
console.log('highlight parsing checks passed')
