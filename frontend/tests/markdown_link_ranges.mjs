import assert from 'node:assert/strict'
import { markdownLinkRanges } from '../src/editor/markdownLinkRanges.ts'

const source = `😀 [link](a(b).md "Title") ![alt](<image file.png>)
[![nested](pic.png)](target.md#section)

[reference][id]

[id]: folder/file.md "Reference"

\\[escaped](skip.md)

    [indented](skip.md)

~~~md
[fenced](skip.md)
~~~

\`[inline](skip.md)\`
`
const ranges = markdownLinkRanges(source)
assert.deepEqual(ranges.map(range => range.target), [
  'a(b).md', '<image file.png>', 'pic.png', 'target.md#section', 'folder/file.md',
])
for (const range of ranges) assert.equal(source.slice(range.from, range.to), range.target)

const attachmentReferences = [
  '![Raster](../attachments/%C3%A7ay%20%231.png)',
  '![Audio](../attachments/voice%20%231.mp3)',
  '![Video](../attachments/clip%20%231.mp4)',
  '![PDF](../attachments/Report%20%231.pdf)',
  '![Text](../attachments/%C4%B0%C5%9Flem%20%231.py)',
  '![Markdown note](../attachments/Embedded%20note.md#section%20one)',
  '[Ordinary note](../attachments/Ordinary%20note.md)',
].join('\r\n')
const attachmentRanges = markdownLinkRanges(attachmentReferences)
assert.deepEqual(attachmentRanges.map(range => range.target), [
  '../attachments/%C3%A7ay%20%231.png',
  '../attachments/voice%20%231.mp3',
  '../attachments/clip%20%231.mp4',
  '../attachments/Report%20%231.pdf',
  '../attachments/%C4%B0%C5%9Flem%20%231.py',
  '../attachments/Embedded%20note.md#section%20one',
  '../attachments/Ordinary%20note.md',
])
for (const range of attachmentRanges) assert.equal(attachmentReferences.slice(range.from, range.to), range.target)

assert.deepEqual(markdownLinkRanges('[x](a\\(b\\).md)').map(range => range.target), ['a\\(b\\).md'])
assert.deepEqual(markdownLinkRanges('[x](old.md)\n\n```\n[skip](no.md)').map(range => range.target), ['old.md'])
assert.deepEqual(markdownLinkRanges('data\r\r    [code](old.md)\r\r[working](old.md)').map(range => range.target), ['old.md'])
assert.throws(() => markdownLinkRanges('https://host/[name](old.md)'), /automatic web address/)
assert.deepEqual(markdownLinkRanges('xwww.example.com/[name](old.md)').map(range => range.target), ['old.md'])

// Frontmatter: valid mapping values only; comments, keys, and aliases ignored.
const fmSource = [
  '---',
  '# [comment](skip-comment.md)',
  '"[key](skip-key.md)": value',
  'plain: See [plain](plain.md) # [trailing-comment](skip-inline.md)',
  'quoted: "[double](double.md)"',
  "single: '[single](single.md)'",
  'indented: "    [ind](ind.md)"',
  'escaped_crlf: "[c1](c1.md)\\r\\n[c2](c2.md)"',
  'anchor: &ref "[anchored](anchored.md)"',
  'alias: *ref',
  'nested:',
  '  list:',
  '    - "[nested](nested.md)"',
  '  flow: ["[flow](flow.md)"]',
  'block: |',
  '  [block](block.md)',
  'folded: >',
  '  [folded](folded.md)',
  'wrapped: See',
  '  [wrapped](wrapped.md)',
  '---',
  '',
  '    [body-code](skip-body-code.md)',
  '',
  '[body](body.md)',
].join('\n')

const fmRanges = markdownLinkRanges(fmSource)
assert.deepEqual(fmRanges.map(range => range.target), [
  'plain.md',
  'double.md',
  'single.md',
  'ind.md',
  'c1.md',
  'c2.md',
  'anchored.md',
  'nested.md',
  'flow.md',
  'block.md',
  'folded.md',
  'wrapped.md',
  'body.md',
])

const byTarget = new Map(fmRanges.map(range => [range.target, range]))
assert.equal(byTarget.get('plain.md').frontmatter.scalarType, 'PLAIN')
assert.equal(byTarget.get('plain.md').frontmatter.isMultiline, false)
assert.equal(byTarget.get('plain.md').frontmatter.inFlow, false)
assert.equal(byTarget.get('double.md').frontmatter.scalarType, 'QUOTE_DOUBLE')
assert.equal(byTarget.get('single.md').frontmatter.scalarType, 'QUOTE_SINGLE')
assert.equal(byTarget.get('ind.md').frontmatter.decodedScalar.slice(
  byTarget.get('ind.md').frontmatter.innerFrom,
  byTarget.get('ind.md').frontmatter.innerTo,
), 'ind.md')
assert.equal(byTarget.get('c2.md').frontmatter.decodedScalar.slice(
  byTarget.get('c2.md').frontmatter.innerFrom,
  byTarget.get('c2.md').frontmatter.innerTo,
), 'c2.md')
assert.equal(byTarget.get('c2.md').frontmatter.isMultiline, false)
assert.equal(byTarget.get('flow.md').frontmatter.inFlow, true)
assert.equal(byTarget.get('nested.md').frontmatter.inFlow, false)
assert.equal(byTarget.get('block.md').frontmatter.isMultiline, true)
assert.equal(byTarget.get('folded.md').frontmatter.isMultiline, true)
assert.equal(byTarget.get('wrapped.md').frontmatter.isMultiline, true)
assert.equal(byTarget.get('body.md').frontmatter, undefined)
for (const range of fmRanges) {
  if (range.frontmatter) {
    assert.equal(fmSource.slice(range.from, range.to), range.frontmatter.rawScalar)
    assert.equal(
      range.frontmatter.decodedScalar.slice(range.frontmatter.innerFrom, range.frontmatter.innerTo),
      range.target,
    )
  } else {
    assert.equal(fmSource.slice(range.from, range.to), range.target)
  }
}

// Invalid, duplicate-key, and non-mapping frontmatter yield 0 frontmatter links while still parsing body.
assert.deepEqual(
  markdownLinkRanges('---\nbad: [unclosed\n---\n\n[body](body.md)').map(range => range.target),
  ['body.md'],
)
assert.deepEqual(
  markdownLinkRanges('---\na: "[one](1.md)"\na: "[two](2.md)"\n---\n\n[body](body.md)').map(range => range.target),
  ['body.md'],
)
assert.deepEqual(
  markdownLinkRanges('---\n- "[item](skip.md)"\n---\n\n[body](body.md)').map(range => range.target),
  ['body.md'],
)

// Unclosed --- is normal Markdown, not frontmatter.
assert.deepEqual(
  markdownLinkRanges('---\ntitle: "[open](open.md)"\n\n[body](body.md)').map(range => range.target),
  ['open.md', 'body.md'],
)

// Bare CR line endings are not treated as frontmatter delimiters (backend split_frontmatter parity).
const bareCrSource = '---\rtitle: "[a](a.md)"\r---\r[b](B.md)'
const bareCrRanges = markdownLinkRanges(bareCrSource)
assert.deepEqual(bareCrRanges.map(range => range.target), ['a.md', 'B.md'])
for (const range of bareCrRanges) {
  assert.equal(range.frontmatter, undefined)
  assert.equal(bareCrSource.slice(range.from, range.to), range.target)
}

// Custom YAML tags are skipped; explicit !!str tags are kept (backend tag parity).
const taggedSource = '---\ncustom: !foo "[x](X.md)"\nexplicit: !!str "[y](Y.md)"\n---\n\n[body](body.md)\n'
const taggedRanges = markdownLinkRanges(taggedSource)
assert.deepEqual(taggedRanges.map(range => range.target), ['Y.md', 'body.md'])
assert.ok(taggedRanges[0].frontmatter)
assert.equal(taggedSource.slice(taggedRanges[0].from, taggedRanges[0].to), taggedRanges[0].frontmatter.rawScalar)
assert.equal(taggedRanges[1].frontmatter, undefined)

// Automatic web address guard also applies inside frontmatter scalars.
assert.throws(() => markdownLinkRanges('---\ntitle: "https://host/[name](old.md)"\n---\n'), /automatic web address/)

console.log('Markdown link source range checks passed')
