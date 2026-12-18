import assert from 'node:assert/strict'
import { extractOutlineFromMarkdown, slugifyHeading } from '../src/markdownOutline.ts'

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

console.log('Markdown outline unit checks passed')
