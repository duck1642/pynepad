import assert from 'node:assert/strict'
import {
  parseFrontmatter,
  parseFrontmatterInlineSegments,
  parseFrontmatterLink,
} from '../src/editor/frontmatter.ts'

// 1. Valid YAML frontmatter with scalars, flow list, block list, links, and dates
{
  const doc = [
    '---',
    'type: ["[Note](types/note.md)"]',
    'topics:',
    '  - "[Python](topics/python.md)"',
    '  - "[Desktop Apps](topics/desktop-apps.md)"',
    'creation_date: 2026-04-12',
    'nested: { a: 1, b: two }',
    '---',
    '',
    '# Heading One',
  ].join('\n')
  const res = parseFrontmatter(doc)
  assert.equal(res.kind, 'valid')
  assert.equal(res.fields.length, 4)
  assert.deepEqual(res.fields[0], {
    key: 'type',
    kind: 'list',
    items: [{ kind: 'text', text: '[Note](types/note.md)' }],
  })
  assert.deepEqual(res.fields[1], {
    key: 'topics',
    kind: 'list',
    items: [
      { kind: 'text', text: '[Python](topics/python.md)' },
      { kind: 'text', text: '[Desktop Apps](topics/desktop-apps.md)' },
    ],
  })
  assert.deepEqual(res.fields[2], {
    key: 'creation_date',
    kind: 'scalar',
    value: { kind: 'text', text: '2026-04-12' },
  })
  assert.deepEqual(res.fields[3], {
    key: 'nested',
    kind: 'scalar',
    value: { kind: 'text', text: '{"a":1,"b":"two"}' },
  })
  assert.equal(doc.slice(res.bodyStart), '\n# Heading One')
}

// 2. BOM + CRLF support and exact offsets
{
  const doc = '\uFEFF---\r\ntitle: Hello\r\n---\r\n\r\n# Body'
  const res = parseFrontmatter(doc)
  assert.equal(res.kind, 'valid')
  assert.equal(res.blockFrom, 1)
  assert.equal(doc.slice(res.blockFrom, res.blockTo), '---\r\ntitle: Hello\r\n---')
  assert.equal(doc.slice(res.bodyStart), '\r\n# Body')
}

// 3. Unclosed --- must never be treated as frontmatter
{
  const doc = '---\ntitle: Unclosed\n\n# Heading'
  const res = parseFrontmatter(doc)
  assert.equal(res.kind, 'none')
  assert.equal(res.bodyStart, 0)
}

// 4. Invalid YAML without or with blank lines -> both invalid when closed by ---
{
  const compactInvalid = [
    '---',
    'type: [[Note](types/note.md)]',
    'creation_date: 2026-04-12',
    '---',
    '',
    '# Heading',
  ].join('\n')
  const res1 = parseFrontmatter(compactInvalid)
  assert.equal(res1.kind, 'invalid')
  assert.equal(compactInvalid.slice(res1.bodyStart), '\n# Heading')

  const blankLineInvalid = [
    '---',
    'title: Example',
    '',
    'topics: [math',
    '---',
    '',
    '# Heading',
  ].join('\n')
  const res2 = parseFrontmatter(blankLineInvalid)
  assert.equal(res2.kind, 'invalid')
  assert.equal(blankLineInvalid.slice(res2.bodyStart), '\n# Heading')
}

// 5. Duplicate keys and non-mapping top-level YAML -> invalid
{
  const dupKeys = '---\ntitle: One\ntitle: Two\n---\n'
  assert.equal(parseFrontmatter(dupKeys).kind, 'invalid')

  const topLevelList = '---\n- one\n- two\n---\n'
  assert.equal(parseFrontmatter(topLevelList).kind, 'invalid')
}

// 6. Indented --- inside block scalar is not treated as closing fence
{
  const doc = [
    '---',
    'note: |',
    '  line one',
    '  ---',
    '  line two',
    '---',
    '',
    '# After',
  ].join('\n')
  const res = parseFrontmatter(doc)
  assert.equal(res.kind, 'valid')
  assert.equal(res.fields[0].kind, 'scalar')
  assert.equal(res.fields[0].value.kind, 'text')
  assert.match(res.fields[0].value.text, /line one --- line two/)
  assert.equal(doc.slice(res.bodyStart), '\n# After')
}

// 7. Distinct null, empty string, and empty list representations
{
  const doc = [
    '---',
    'a: null',
    'b: ""',
    'c: []',
    '---',
  ].join('\n')
  const res = parseFrontmatter(doc)
  assert.equal(res.kind, 'valid')
  assert.deepEqual(res.fields[0], { key: 'a', kind: 'scalar', value: { kind: 'null' } })
  assert.deepEqual(res.fields[1], { key: 'b', kind: 'scalar', value: { kind: 'empty' } })
  assert.deepEqual(res.fields[2], { key: 'c', kind: 'list', items: [] })
}

// 8. Frontmatter link and mixed inline segment helpers
{
  assert.deepEqual(parseFrontmatterLink('[Python](topics/python.md)'), {
    label: 'Python',
    href: 'topics/python.md',
  })
  assert.equal(parseFrontmatterLink('plain text'), null)

  assert.deepEqual(parseFrontmatterInlineSegments('First read [Sets](topics/sets.md) carefully'), [
    { kind: 'text', text: 'First read ' },
    { kind: 'link', label: 'Sets', href: 'topics/sets.md' },
    { kind: 'text', text: ' carefully' },
  ])

  // Parenthesized and angle-bracketed targets
  assert.deepEqual(parseFrontmatterLink('[X](a(b).md)'), {
    label: 'X',
    href: 'a(b).md',
  })
  assert.deepEqual(parseFrontmatterInlineSegments('First read [X](a(b).md) now'), [
    { kind: 'text', text: 'First read ' },
    { kind: 'link', label: 'X', href: 'a(b).md' },
    { kind: 'text', text: ' now' },
  ])
  assert.deepEqual(parseFrontmatterLink('[X](<a (b).md>)'), {
    label: 'X',
    href: 'a (b).md',
  })
}

// 9. Empty frontmatter (---\n---\n) -> invalid
{
  const emptyFm = '---\n---\n\n# Body'
  const res = parseFrontmatter(emptyFm)
  assert.equal(res.kind, 'invalid')
  assert.equal(emptyFm.slice(res.bodyStart), '\n# Body')
}

// 10. Excessive alias count in doc.toJS() -> invalid instead of throwing
{
  const aliases = Array.from({ length: 120 }, (_, i) => `  - *base`).join('\n')
  const doc = [
    '---',
    'base: &base value',
    'items:',
    aliases,
    '---',
  ].join('\n')
  const res = parseFrontmatter(doc)
  assert.equal(res.kind, 'invalid')
}

console.log('Frontmatter unit checks passed')
