import assert from 'node:assert/strict'
import { EditorSelection, Text } from '@codemirror/state'
import {
  buildLiveFrontmatterDecorations,
  extractFrontmatterPrefix,
  inspectLiveFrontmatter,
} from '../src/editor/frontmatterLive.ts'

function collectDecos(docText, cursorRanges = [], wrapped = false, folded = false) {
  const doc = Text.of(docText.split('\n'))
  const info = inspectLiveFrontmatter(doc)
  const selection = cursorRanges.length
    ? EditorSelection.create(cursorRanges.map(([a, b]) => EditorSelection.range(a, b)))
    : EditorSelection.cursor(doc.length)
  const decoSet = buildLiveFrontmatterDecorations({ doc, selection }, info, wrapped, folded)
  const items = []
  decoSet.between(0, doc.length, (from, to, value) => {
    items.push({
      from,
      to,
      text: doc.sliceString(from, to),
      class: value.spec.class ?? null,
      replace: Boolean(value.spec.widget === undefined && value.spec.class === undefined),
      widget: value.spec.widget ? value.spec.widget.constructor.name : null,
      widgetObj: value.spec.widget ?? null,
      href: value.spec.attributes?.['data-lp-href'] ?? null,
    })
  })
  return { doc, info, items }
}

// 1. Block & flow lists, passive vs active link + outer quotes
const sample = [
  '---',
  'title: "russells_paradox"',
  'topics:',
  '  - "[matematik](../tags_as_notes/topics/matematik.md)"',
  '  - "[kumeler](../tags_as_notes/topics/kumeler.md)"',
  'tags: ["[one](one.md)", "[two](two.md)"]',
  'creation_date: 2026-06-16 # comment',
  'notes: |',
  '  line one',
  '  line two',
  '---',
  '',
  '# Heading',
].join('\n')

{
  // Passive + unwrapped uses single FrontmatterFrameWidget with full token/link segments
  const passive = collectDecos(sample, [[sample.indexOf('# Heading'), sample.indexOf('# Heading')]], false)
  assert.equal(passive.info.kind, 'valid')
  assert.equal(passive.info.startLine, 1)
  assert.equal(passive.info.endLine, 11)
  const frameItem = passive.items.find((d) => d.widget === 'FrontmatterFrameWidget')
  assert.ok(frameItem, 'Expected passive unwrapped frontmatter to render FrontmatterFrameWidget')
  const frameSegs = frameItem.widgetObj.lines.flatMap((l) => l.segments)
  assert.ok(frameSegs.some((s) => s.text === 'title' && s.cls === 'cm-lp-fm-key'))
  assert.ok(frameSegs.some((s) => s.text === 'topics' && s.cls === 'cm-lp-fm-key'))
  // Outer quotes and link syntax hidden inside passive frame
  assert.ok(!frameSegs.some((s) => s.text.includes('../tags_as_notes/topics/matematik.md')))
  const frameMathLink = frameSegs.find((s) => s.text === 'matematik' && s.cls === 'cm-lp-fm-link')
  assert.ok(frameMathLink)
  assert.equal(frameMathLink.href, '../tags_as_notes/topics/matematik.md')

  // Passive + wrapped uses real line decorations + FrontmatterHeaderWidget
  const wrappedPassive = collectDecos(sample, [[sample.indexOf('# Heading'), sample.indexOf('# Heading')]], true)
  assert.ok(wrappedPassive.items.some((d) => d.widget === 'FrontmatterHeaderWidget' && d.widgetObj.wrapped === true))
  // Both fences hidden passively
  assert.ok(wrappedPassive.items.some((d) => d.text === '---' && d.replace))
  // Keys marked
  assert.ok(wrappedPassive.items.some((d) => d.text === 'title' && d.class === 'cm-lp-fm-key'))
  assert.ok(wrappedPassive.items.some((d) => d.text === 'topics' && d.class === 'cm-lp-fm-key'))
  // Outer quotes hidden on title and link items
  assert.ok(wrappedPassive.items.some((d) => d.text === '"' && d.replace))
  // Links styled with cm-lp-fm-link and data-lp-href
  const mathLink = wrappedPassive.items.find((d) => d.text === 'matematik' && d.class === 'cm-lp-fm-link')
  assert.ok(mathLink)
  assert.equal(mathLink.href, '../tags_as_notes/topics/matematik.md')
  // Syntax hidden when cursor is in body
  assert.ok(!wrappedPassive.items.some((d) => d.class === 'cm-lp-fm-syntax'))

  // Cursor inside matematik label expands BOTH link syntax and outer quotes, leaves kumeler collapsed
  const pos = sample.indexOf('tematik')
  const active = collectDecos(sample, [[pos, pos]])
  assert.ok(active.items.some((d) => d.widget === 'FrontmatterHeaderWidget' && d.widgetObj.wrapped === false))
  assert.ok(active.items.some((d) => d.class === 'cm-lp-fm-dest' && d.text === '../tags_as_notes/topics/matematik.md'))
  assert.ok(!active.items.some((d) => d.class === 'cm-lp-fm-dest' && d.text === '../tags_as_notes/topics/kumeler.md'))
  const mathQuoteStart = sample.indexOf('"[matematik]')
  assert.ok(active.items.some((d) => d.from === mathQuoteStart && d.to === mathQuoteStart + 1 && d.class === 'cm-lp-fm-syntax'))

  // Cursor on outer quote boundary expands whole quoted link
  const activeBoundary = collectDecos(sample, [[mathQuoteStart, mathQuoteStart]])
  assert.ok(activeBoundary.items.some((d) => d.class === 'cm-lp-fm-dest' && d.text === '../tags_as_notes/topics/matematik.md'))
}

// 2. Mixed text with two links: only the touched link expands
{
  const mixed = [
    '---',
    'summary: "See [Alpha](alpha.md) and [Beta](beta(1).md)"',
    '---',
    'Body',
  ].join('\n')
  const pos = mixed.indexOf('lpha')
  const active = collectDecos(mixed, [[pos, pos]])
  assert.ok(active.items.some((d) => d.class === 'cm-lp-fm-dest' && d.text === 'alpha.md'))
  assert.ok(!active.items.some((d) => d.class === 'cm-lp-fm-dest' && d.text === 'beta(1).md'))
  // Parenthesized href still recognized passively on Beta
  const beta = active.items.find((d) => d.text === 'Beta' && d.class === 'cm-lp-fm-link')
  assert.ok(beta)
  assert.equal(beta.href, 'beta(1).md')
}

// 3. Escaped double quotes: never apply decoded offsets to raw YAML (quotes stay visible & safe)
{
  const escaped = [
    '---',
    'title: "hello \\"world\\" [Link](a.md)"',
    '---',
    'Body',
  ].join('\n')
  const res = collectDecos(escaped, [[escaped.indexOf('Body'), escaped.indexOf('Body')]])
  assert.equal(res.info.kind, 'valid')
  const scalar = res.info.scalars.find((s) => s.quoted)
  assert.ok(scalar)
  assert.equal(scalar.canHideQuotes, false)
  assert.equal(scalar.links.length, 0)
}

// 4. Nested map & sequence
{
  const nested = [
    '---',
    'meta:',
    '  author: "Ada"',
    '  refs:',
    '    - "[Note](note.md)"',
    '---',
    'Body',
  ].join('\n')
  const res = collectDecos(nested, [[nested.indexOf('Body'), nested.indexOf('Body')]], true)
  assert.equal(res.info.kind, 'valid')
  assert.ok(res.items.some((d) => d.text === 'author' && d.class === 'cm-lp-fm-key'))
  assert.ok(res.items.some((d) => d.text === 'refs' && d.class === 'cm-lp-fm-key'))
  assert.ok(res.items.some((d) => d.text === 'Note' && d.class === 'cm-lp-fm-link'))
}

// 5. BOM handling preserves pos 0
{
  const bom = '\uFEFF---\ntitle: "Test"\n---\nBody'
  const doc = Text.of(bom.split('\n'))
  assert.ok(extractFrontmatterPrefix(doc)?.startsWith('\uFEFF---'))
  const info = inspectLiveFrontmatter(doc)
  assert.equal(info.kind, 'valid')
  assert.equal(info.blockFrom, 1)
  const passive = collectDecos(bom, [[bom.indexOf('Body'), bom.indexOf('Body')]], false)
  // Replacement for opening --- must NOT swallow BOM at pos 0
  assert.ok(!passive.items.some((d) => d.from === 0))
  const wrappedPassive = collectDecos(bom, [[bom.indexOf('Body'), bom.indexOf('Body')]], true)
  assert.ok(!wrappedPassive.items.some((d) => d.from === 0 && d.replace))
}

// 6. Invalid YAML shows Invalid YAML banner on frame/header widget
{
  const invalid = '---\ntype: [[broken]\n---\nBody'
  const passive = collectDecos(invalid, [[invalid.indexOf('Body'), invalid.indexOf('Body')]], false)
  assert.equal(passive.info.kind, 'invalid')
  assert.ok(passive.items.some((d) => d.widget === 'FrontmatterFrameWidget' && d.widgetObj.isInvalid === true))
  const active = collectDecos(invalid, [[invalid.indexOf('broken'), invalid.indexOf('broken')]], false)
  assert.ok(active.items.some((d) => d.widget === 'FrontmatterHeaderWidget' && Boolean(d.widgetObj.error)))
}

// 7. Unclosed --- returns kind: 'none'
{
  const unclosed = '---\ntitle: Nope\n\n# Real Heading'
  const res = collectDecos(unclosed)
  assert.equal(res.info.kind, 'none')
  assert.equal(res.items.length, 0)
}

// 8. Live vs Read parity: leading 4-space/tab link, whitespace-only label, unresolved alias
{
  const leading = '---\ntitle: "    [Mat](mat.md)"\n---\nBody'
  const res = collectDecos(leading, [[leading.indexOf('Body'), leading.indexOf('Body')]], true)
  assert.ok(res.items.some((d) => d.text === 'Mat' && d.class === 'cm-lp-fm-link' && d.href === 'mat.md'))

  const wsLabel = '---\ntitle: "[   ](mat.md)"\n---\nBody'
  const resWs = collectDecos(wsLabel, [[wsLabel.indexOf('Body'), wsLabel.indexOf('Body')]], true)
  assert.ok(!resWs.items.some((d) => d.class === 'cm-lp-fm-link'))

  const badAlias = '---\na: *missing\n---\nBody'
  const resAlias = collectDecos(badAlias, [[badAlias.indexOf('Body'), badAlias.indexOf('Body')]], true)
  assert.equal(resAlias.info.kind, 'invalid')
}

// 9. Dash styling skips literal block scalars and styles EOL sequence dashes
{
  const dashes = [
    '---',
    'notes: |',
    '  - not a list item',
    'list:',
    '  -',
    '    a: 1',
    '---',
    'Body',
  ].join('\n')
  const res = collectDecos(dashes, [[dashes.indexOf('Body'), dashes.indexOf('Body')]], true)
  const punctDashes = res.items.filter((d) => d.class === 'cm-lp-fm-punct' && d.text === '-')
  assert.equal(punctDashes.length, 1)
  assert.equal(res.doc.lineAt(punctDashes[0].from).number, 5)
}

// 10. Full-line YAML comments get cm-lp-fm-comment, multiline scalar lines do not
{
  const commented = [
    '---',
    '# Top comment',
    'title: Test',
    '  # Indented comment',
    'notes: |',
    '  # Not a comment inside block scalar',
    '---',
    'Body',
  ].join('\n')
  const res = collectDecos(commented, [[commented.indexOf('Body'), commented.indexOf('Body')]], true)
  const comments = res.items.filter((d) => d.class === 'cm-lp-fm-comment')
  assert.equal(comments.length, 2)
  assert.deepEqual(
    comments.map((d) => res.doc.lineAt(d.from).number),
    [2, 4],
  )
}

// 11. Folded frontmatter in Live Preview never emits FrontmatterFrameWidget and keeps opening --- visible
{
  const bodyPos = sample.indexOf('# Heading')
  const folded = collectDecos(sample, [[bodyPos, bodyPos]], false, true)
  assert.ok(!folded.items.some((d) => d.widget === 'FrontmatterFrameWidget'), 'Folded frontmatter must not emit FrontmatterFrameWidget')
  assert.ok(folded.items.some((d) => d.widget === 'FrontmatterHeaderWidget'), 'Folded frontmatter must keep FrontmatterHeaderWidget')
  assert.ok(
    folded.items.some((d) => d.from === 0 && d.to === 3 && d.class === 'cm-lp-fm-punct'),
    'Folded frontmatter must keep opening --- visible with cm-lp-fm-punct',
  )
  assert.ok(
    folded.items.some((d) => d.from === 0 && d.class?.includes('cm-lp-fm-top') && d.class?.includes('cm-lp-fm-bottom')),
    'Folded frontmatter line 1 must carry both top and bottom card classes',
  )
}

console.log('frontmatter live unit checks passed')
