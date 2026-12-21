import assert from 'node:assert/strict'
import { extractOutlineFromMarkdown, slugifyHeading } from '../src/editor/markdownOutline.ts'

// 1. Frontmatter exclusion (Setext-like date lines inside YAML must not become headings)
{
  const doc = [
    '---',
    'title: Example',
    'update_date: 2026-12-18',
    '---',
    '',
    '# Heading One',
    '',
    'Paragraph text.',
  ].join('\n')
  assert.deepEqual(extractOutlineFromMarkdown(doc), [
    { id: 'heading-one', label: 'Heading One', level: 1 },
  ])
}

// 2. Duplicate headings keep stable slug numbering; headings inside blockquote/list are excluded
//    while still advancing the slug counter to match Read mode DOM heading IDs.
{
  const doc = [
    '# Section',
    '',
    '> # Section',
    '',
    '- # Section',
    '',
    '## Section',
  ].join('\n')
  assert.deepEqual(extractOutlineFromMarkdown(doc), [
    { id: 'section', label: 'Section', level: 1 },
    { id: 'section-3', label: 'Section', level: 2 },
  ])
}

// 3. Inline Markdown stripping and Turkish characters
{
  const doc = [
    '# **Kalın** ve *İtalik* `kod` [Bağlantı](note.md)',
    '',
    '## Çözüm Özeti & Notlar',
    '',
    '### !!!',
  ].join('\n')
  const outline = extractOutlineFromMarkdown(doc)
  assert.deepEqual(outline, [
    { id: 'kalın-ve-i-talik-kod-bağlantı'.replace('i-talik', 'italik'), label: 'Kalın ve İtalik kod Bağlantı', level: 1 },
    { id: 'çözüm-özeti--notlar', label: 'Çözüm Özeti & Notlar', level: 2 },
    { id: 'section', label: '!!!', level: 3 },
  ])
}

// 4. Empty and whitespace-only documents
assert.deepEqual(extractOutlineFromMarkdown(''), [])
assert.deepEqual(extractOutlineFromMarkdown('Just a paragraph.\n'), [])

// 5. slugifyHeading fallback
assert.equal(slugifyHeading('   '), 'section')
assert.equal(slugifyHeading('Hello World!'), 'hello-world')

// 6. Out-of-range numeric entities must NOT throw RangeError
assert.deepEqual(extractOutlineFromMarkdown('# Bad &#99999999;'), [
  { id: 'bad-99999999', label: 'Bad &#99999999;', level: 1 },
])
assert.deepEqual(extractOutlineFromMarkdown('# `&#x110000;`'), [
  { id: 'x110000', label: '&#x110000;', level: 1 },
])

// 7. Read DOM parity: no double-unescape, named entities, literal codespan, images/br stripped
assert.deepEqual(extractOutlineFromMarkdown('# A &amp;lt; B'), [
  { id: 'a-lt-b', label: 'A &lt; B', level: 1 },
])
assert.deepEqual(extractOutlineFromMarkdown('# A &mdash; B'), [
  { id: 'a--b', label: 'A \u2014 B', level: 1 },
])
assert.deepEqual(extractOutlineFromMarkdown('# `&amp;`'), [
  { id: 'amp', label: '&amp;', level: 1 },
])
assert.deepEqual(extractOutlineFromMarkdown('# Logo ![alt](img.png)'), [
  { id: 'logo', label: 'Logo', level: 1 },
])
assert.deepEqual(extractOutlineFromMarkdown('foo  \nbar\n==='), [
  { id: 'foobar', label: 'foobar', level: 1 },
])

// 8. Semicolon-less legacy entities stay literal, uppercase invalid named entities stay literal,
//    and codespan normalizes newlines before trimming outer spaces (CommonMark order).
assert.deepEqual(extractOutlineFromMarkdown('# A &copy B'), [
  { id: 'a-copy-b', label: 'A &copy B', level: 1 },
])
assert.deepEqual(extractOutlineFromMarkdown('# A &amp B'), [
  { id: 'a-amp-b', label: 'A &amp B', level: 1 },
])
assert.deepEqual(extractOutlineFromMarkdown('# A &MDASH; B'), [
  { id: 'a-mdash-b', label: 'A &MDASH; B', level: 1 },
])
assert.deepEqual(extractOutlineFromMarkdown('x `\na ` y\n==='), [
  { id: 'x-a-y', label: 'x a y', level: 1 },
])

console.log('Markdown outline unit checks passed')
