import assert from 'node:assert/strict'
import { findFrontmatterBounds, parseFrontmatter } from '../src/frontmatter.ts'
import {
  encodeYamlScalar,
  inspectEditableFrontmatter,
  planAddListItem,
  planAddProperty,
  planEditListItem,
  planEditScalarField,
  planRemoveListItem,
} from '../src/frontmatterEdits.ts'

function apply(text, edit) {
  assert.ok(edit, 'Expected a non-null edit')
  return text.slice(0, edit.from) + edit.insert + text.slice(edit.to)
}

// 1. findFrontmatterBounds exposes closeFrom accurately (LF, CRLF, BOM)
{
  const lf = '---\ntitle: Hello\n---\n\n# Body'
  const b1 = findFrontmatterBounds(lf)
  assert.ok(b1)
  assert.equal(lf.slice(b1.closeFrom, b1.blockTo), '---')

  const crlf = '\uFEFF---\r\ntitle: Hello\r\n---\r\n\r\n# Body'
  const b2 = findFrontmatterBounds(crlf)
  assert.ok(b2)
  assert.equal(crlf.slice(b2.closeFrom, b2.blockTo), '---')
}

// 2. encodeYamlScalar rules (empty, quotes, special YAML tokens, Unicode line separators)
{
  assert.equal(encodeYamlScalar('', 'PLAIN', false), '""')
  assert.equal(encodeYamlScalar('', 'QUOTE_DOUBLE', false), '""')
  assert.equal(encodeYamlScalar('', 'QUOTE_SINGLE', false), '""')

  assert.equal(encodeYamlScalar('Hello', 'PLAIN', false), 'Hello')
  assert.equal(encodeYamlScalar('Hello', 'QUOTE_DOUBLE', false), '"Hello"')
  assert.equal(encodeYamlScalar("It's fine", 'QUOTE_SINGLE', false), "'It''s fine'")
  assert.equal(encodeYamlScalar('line1\nline2', 'QUOTE_SINGLE', false), '"line1\\nline2"')

  // Auto-quoting when plain would change semantics or break YAML
  assert.equal(encodeYamlScalar('a: b', 'PLAIN', false), '"a: b"')
  assert.equal(encodeYamlScalar('a:', 'PLAIN', false), '"a:"')
  assert.equal(encodeYamlScalar('foo # bar', 'PLAIN', false), '"foo # bar"')
  assert.equal(encodeYamlScalar('true', 'PLAIN', false), '"true"')
  assert.equal(encodeYamlScalar('42', 'PLAIN', false), '"42"')
  assert.equal(encodeYamlScalar('null', 'PLAIN', false), '"null"')
  assert.equal(encodeYamlScalar(' leading', 'PLAIN', false), '" leading"')
  assert.equal(encodeYamlScalar('[item]', 'PLAIN', false), '"[item]"')
  assert.equal(encodeYamlScalar('a, b', 'PLAIN', false), 'a, b')
  assert.equal(encodeYamlScalar('a, b', 'PLAIN', true), '"a, b"')
  assert.equal(encodeYamlScalar('a]b', 'PLAIN', true), '"a]b"')

  // U+0085, U+2028, U+2029 escaped in double-quoted output
  const unicodeSep = 'a\u0085b\u2028c\u2029d'
  assert.equal(encodeYamlScalar(unicodeSep, 'PLAIN', false), '"a\\u0085b\\u2028c\\u2029d"')
  assert.equal(encodeYamlScalar(unicodeSep, 'QUOTE_DOUBLE', false), '"a\\u0085b\\u2028c\\u2029d"')
  assert.equal(encodeYamlScalar(unicodeSep, 'QUOTE_SINGLE', false), '"a\\u0085b\\u2028c\\u2029d"')

  // C0 control chars and DEL are escaped (never raw in plain, single-quoted, or keys)
  assert.equal(encodeYamlScalar('a\x00b', 'PLAIN', false), '"a\\u0000b"')
  assert.equal(encodeYamlScalar('a\x00b', 'QUOTE_SINGLE', false), '"a\\u0000b"')
  assert.equal(encodeYamlScalar('a\x7fb', 'PLAIN', false), '"a\\u007fb"')
  const c0Doc = '---\ntitle: ok\n---\n'
  const c0Added = apply(c0Doc, planAddProperty(c0Doc, 'bad\x00key', 'v\x00w'))
  assert.ok(c0Added.includes('"bad\\u0000key": "v\\u0000w"'))
  assert.equal(c0Added.includes('\x00'), false)
  assert.equal(parseFrontmatter(c0Added).kind, 'valid')
}

// 3. Scalar editing preserves comments, blank lines, styles, and handles empty/null scalars
{
  const doc = [
    '---',
    'title: Hello # keep comment',
    '',
    'quoted: "Double Value"',
    "single: 'Single Value'",
    'empty_colon:',
    'empty_space: ',
    'empty_comment:  # keep this too',
    'nullable: null',
    '---',
    '',
    '# Body',
  ].join('\n')

  const afterPlain = apply(doc, planEditScalarField(doc, 'title', 'World: #1'))
  assert.ok(afterPlain.includes('title: "World: #1" # keep comment'))
  assert.ok(afterPlain.includes('\n\nquoted: "Double Value"'))

  const afterDouble = apply(doc, planEditScalarField(doc, 'quoted', 'Next Value'))
  assert.ok(afterDouble.includes('quoted: "Next Value"'))

  const afterSingle = apply(doc, planEditScalarField(doc, 'single', "Bob's note"))
  assert.ok(afterSingle.includes("single: 'Bob''s note'"))

  const afterEmptyColon = apply(doc, planEditScalarField(doc, 'empty_colon', 'Filled'))
  assert.ok(afterEmptyColon.includes('empty_colon: Filled\n'))

  const afterEmptySpace = apply(doc, planEditScalarField(doc, 'empty_space', 'Filled'))
  assert.ok(afterEmptySpace.includes('empty_space: Filled\n'))

  const afterEmptyComment = apply(doc, planEditScalarField(doc, 'empty_comment', 'Filled'))
  assert.ok(afterEmptyComment.includes('empty_comment:  Filled # keep this too'))

  const afterNull = apply(doc, planEditScalarField(doc, 'nullable', ''))
  assert.ok(afterNull.includes('nullable: ""'))
  assert.equal(parseFrontmatter(afterNull).kind, 'valid')
}

// 3b. Flow and block mapping scalar edits with comma in value
{
  const flowDoc = '---\n{title: old, other: keep}\n---\n# Body'
  const flowEdit = planEditScalarField(flowDoc, 'title', 'foo, bar')
  assert.ok(flowEdit, 'Expected flow mapping edit')
  assert.equal(flowDoc.slice(flowEdit.from, flowEdit.to), 'old')
  const flowNext = apply(flowDoc, flowEdit)
  assert.equal(flowNext, '---\n{title: "foo, bar", other: keep}\n---\n# Body')
  const flowParsed = parseFrontmatter(flowNext)
  assert.equal(flowParsed.kind, 'valid')
  assert.deepEqual(
    flowParsed.fields.map((f) => [f.key, f.value]),
    [['title', { kind: 'text', text: 'foo, bar' }], ['other', { kind: 'text', text: 'keep' }]],
  )

  const blockDoc = '---\ntitle: old\nother: keep\n---\n# Body'
  const blockEdit = planEditScalarField(blockDoc, 'title', 'foo, bar')
  assert.ok(blockEdit, 'Expected block mapping edit')
  assert.equal(blockDoc.slice(blockEdit.from, blockEdit.to), 'old')
  const blockNext = apply(blockDoc, blockEdit)
  assert.equal(blockNext, '---\ntitle: foo, bar\nother: keep\n---\n# Body')
  const blockParsed = parseFrontmatter(blockNext)
  assert.equal(blockParsed.kind, 'valid')
  assert.deepEqual(
    blockParsed.fields.map((f) => [f.key, f.value]),
    [['title', { kind: 'text', text: 'foo, bar' }], ['other', { kind: 'text', text: 'keep' }]],
  )
}

// 4. Scalar editing with CRLF + BOM preserves CRLF and offsets
{
  const doc = '\uFEFF---\r\ntitle: Old # c\r\nother: Keep\r\n---\r\n\r\n# Body'
  const next = apply(doc, planEditScalarField(doc, 'title', 'New'))
  assert.equal(next, '\uFEFF---\r\ntitle: New # c\r\nother: Keep\r\n---\r\n\r\n# Body')
}

// 5. Flow list edit / add / remove
{
  const doc = [
    '---',
    'empty: []',
    'spaced_empty: [ ]',
    'tags: [alpha, beta]',
    'trailing: [one, two,]',
    'spaced: [ a, b, c ]',
    'single: [only]',
    '---',
    '',
    '# Body',
  ].join('\n')

  assert.ok(apply(doc, planEditListItem(doc, 'tags', 1, 'b, c')).includes('tags: [alpha, "b, c"]'))
  assert.ok(apply(doc, planAddListItem(doc, 'empty', 'first')).includes('empty: [first]'))
  assert.ok(apply(doc, planAddListItem(doc, 'spaced_empty', 'first')).includes('spaced_empty: [first]'))
  assert.ok(apply(doc, planAddListItem(doc, 'tags', 'gamma')).includes('tags: [alpha, beta, gamma]'))
  assert.ok(apply(doc, planAddListItem(doc, 'trailing', 'three')).includes('trailing: [one, two, three]'))
  assert.ok(apply(doc, planAddListItem(doc, 'spaced', 'd')).includes('spaced: [ a, b, c, d ]'))

  assert.ok(apply(doc, planRemoveListItem(doc, 'spaced', 0)).includes('spaced: [ b, c ]'))
  assert.ok(apply(doc, planRemoveListItem(doc, 'spaced', 1)).includes('spaced: [ a, c ]'))
  assert.ok(apply(doc, planRemoveListItem(doc, 'spaced', 2)).includes('spaced: [ a, b ]'))
  assert.ok(apply(doc, planRemoveListItem(doc, 'single', 0)).includes('single: []'))

  // Multi-line and commented flow lists: canAddItem agrees with planAddListItem
  const flowEdgeDoc = [
    '---',
    'plain_flow: [a, b]',
    'hash_item: [a, "b # c"]',
    'multiline_flow: [',
    '  one,',
    '  two',
    ']',
    'commented_flow: [a # keep',
    ']',
    'commented_empty: [ # keep',
    ']',
    '---',
  ].join('\n')
  const flowInspected = new Map(inspectEditableFrontmatter(flowEdgeDoc).map((f) => [f.key, f]))
  for (const key of ['plain_flow', 'hash_item', 'multiline_flow', 'commented_flow', 'commented_empty']) {
    const field = flowInspected.get(key)
    assert.ok(field, `Missing field ${key}`)
    const edit = planAddListItem(flowEdgeDoc, key, 'next')
    assert.equal(field.canAddItem, edit !== null, `canAddItem mismatch for ${key}`)
    if (edit) assert.equal(parseFrontmatter(apply(flowEdgeDoc, edit)).kind, 'valid')
  }
  assert.equal(flowInspected.get('multiline_flow')?.canAddItem, false)
  assert.equal(flowInspected.get('commented_flow')?.canAddItem, false)
  assert.equal(flowInspected.get('commented_empty')?.canAddItem, false)
  assert.equal(flowInspected.get('plain_flow')?.canAddItem, true)
  assert.equal(flowInspected.get('hash_item')?.canAddItem, true)
}

// 6. Block list edit / add / remove (including last remaining item -> [])
{
  const doc = [
    '---',
    'topics:',
    '  - Python # lang',
    '  - Rust',
    'solo: # single item',
    '  - Only',
    'after: true',
    '---',
    '',
    '# Body',
  ].join('\n')

  const edited = apply(doc, planEditListItem(doc, 'topics', 0, 'TypeScript'))
  assert.ok(edited.includes('  - TypeScript # lang\n  - Rust'))

  const added = apply(doc, planAddListItem(doc, 'topics', 'Go: fast'))
  assert.ok(added.includes('  - Rust\n  - "Go: fast"\nsolo:'))

  const removedFirst = apply(doc, planRemoveListItem(doc, 'topics', 0))
  assert.ok(removedFirst.includes('topics:\n  - Rust\nsolo:'))

  const removedSecond = apply(doc, planRemoveListItem(doc, 'topics', 1))
  assert.ok(removedSecond.includes('topics:\n  - Python # lang\nsolo:'))

  const removedSolo = apply(doc, planRemoveListItem(doc, 'solo', 0))
  assert.ok(removedSolo.includes('solo: [] # single item\nafter: true'))

  // Block list at end of frontmatter (CRLF)
  const endList = '---\r\ntopics:\r\n  - A\r\n  - B # end\r\n---\r\n'
  const addedEnd = apply(endList, planAddListItem(endList, 'topics', 'C'))
  assert.equal(addedEnd, '---\r\ntopics:\r\n  - A\r\n  - B # end\r\n  - C\r\n---\r\n')
  const removedLast = apply(endList, planRemoveListItem(endList, 'topics', 1))
  assert.equal(removedLast, '---\r\ntopics:\r\n  - A\r\n---\r\n')

  // Solo block list without comment at end of frontmatter
  const soloEnd = '---\ntopics:\n  - Only\n---\n'
  assert.equal(apply(soloEnd, planRemoveListItem(soloEnd, 'topics', 0)), '---\ntopics: []\n---\n')

  // Editing an empty block list item before an inline comment preserves the comment
  const emptyBlockComment = '---\ntags:\n  - # c\n  -  # c2\n---\n'
  const editedEmpty1 = apply(emptyBlockComment, planEditListItem(emptyBlockComment, 'tags', 0, 'X'))
  assert.ok(editedEmpty1.includes('  - X # c\n'), `Expected "  - X # c", got:\n${editedEmpty1}`)
  const editedEmpty2 = apply(emptyBlockComment, planEditListItem(emptyBlockComment, 'tags', 1, 'Y'))
  assert.ok(editedEmpty2.includes('  -  Y # c2\n'), `Expected "  -  Y # c2", got:\n${editedEmpty2}`)

  // Removing a solo block list item preserves preceding comment lines, blank lines, and inline item comment
  const soloWithComment = '---\ntags: # key comment\n  # comment A\n  - only # item comment\nafter: true\n---\n'
  const removedSoloComment = apply(soloWithComment, planRemoveListItem(soloWithComment, 'tags', 0))
  assert.equal(removedSoloComment, '---\ntags: [] # key comment\n  # comment A\n  # item comment\nafter: true\n---\n')

  const soloWithBlankAndComment = '---\r\ntags:\r\n\r\n  # keep me\r\n  - only\r\nafter: true\r\n---\r\n'
  assert.equal(
    apply(soloWithBlankAndComment, planRemoveListItem(soloWithBlankAndComment, 'tags', 0)),
    '---\r\ntags: []\r\n\r\n  # keep me\r\nafter: true\r\n---\r\n',
  )
}

// 7. Add property (valid, quoting, CRLF, BOM, empty key rejected, duplicate key rejected)
{
  const doc = '---\ntitle: Hello\n\n---\n\n# Body'
  const added = apply(doc, planAddProperty(doc, 'status', 'draft'))
  assert.equal(added, '---\ntitle: Hello\n\nstatus: draft\n---\n\n# Body')

  const quoted = apply(doc, planAddProperty(doc, 'my: key', 'a # b'))
  assert.ok(quoted.includes('"my: key": "a # b"\n---\n'))

  assert.equal(planAddProperty(doc, '', 'val'), null)
  assert.equal(planAddProperty(doc, '   ', 'val'), null)
  assert.equal(planAddProperty(doc, 'title', 'dup'), null)

  const crlfBom = '\uFEFF---\r\ntitle: Hello\r\n---\r\n'
  assert.equal(apply(crlfBom, planAddProperty(crlfBom, 'author', 'Ada')), '\uFEFF---\r\ntitle: Hello\r\nauthor: Ada\r\n---\r\n')

  // Quoted duplicate key rejected (and existing duplicate quoted+plain rejected)
  const quotedTitle = '---\n"title": a\n---\n'
  assert.equal(planAddProperty(quotedTitle, 'title', 'b'), null)
  const dupQuotedDoc = '---\n"title": a\ntitle: b\n---\n'
  assert.equal(planAddProperty(dupQuotedDoc, 'other', 'c'), null)
}

// 8. Non-editable protection
{
  const doc = [
    '---',
    'plain: ok',
    'explicit_str: !!str yes',
    'block_lit: |',
    '  line one',
    '  line two',
    'block_fold: >',
    '  folded one',
    '  folded two',
    'anchor_val: &anc hello',
    'alias_val: *anc',
    'nested_map: { a: 1 }',
    'nested_list: [[1, 2]]',
    'custom_tag: !custom foo',
    'int_tag: !!int 42',
    'multiline_quoted: "line1',
    '  line2"',
    '---',
  ].join('\n')

  const inspected = inspectEditableFrontmatter(doc)
  const byKey = new Map(inspected.map((f) => [f.key, f]))

  assert.equal(byKey.get('plain')?.editable, true)
  assert.equal(byKey.get('explicit_str')?.editable, true)
  assert.equal(byKey.get('block_lit')?.editable, false)
  assert.equal(byKey.get('block_fold')?.editable, false)
  assert.equal(byKey.get('anchor_val')?.editable, false)
  assert.equal(byKey.get('alias_val')?.editable, false)
  assert.equal(byKey.get('nested_map')?.editable, false)
  assert.equal(byKey.get('nested_list')?.items?.[0]?.editable, false)
  assert.equal(byKey.get('custom_tag')?.editable, false)
  assert.equal(byKey.get('int_tag')?.editable, false)
  assert.equal(byKey.get('multiline_quoted')?.editable, false)

  assert.equal(planEditScalarField(doc, 'block_lit', 'nope'), null)
  assert.equal(planEditScalarField(doc, 'block_fold', 'nope'), null)
  assert.equal(planEditScalarField(doc, 'anchor_val', 'nope'), null)
  assert.equal(planEditScalarField(doc, 'alias_val', 'nope'), null)
  assert.equal(planEditScalarField(doc, 'nested_map', 'nope'), null)
  assert.equal(planEditScalarField(doc, 'custom_tag', 'nope'), null)
  assert.equal(planEditScalarField(doc, 'int_tag', 'nope'), null)
  assert.equal(planEditScalarField(doc, 'multiline_quoted', 'nope'), null)
  assert.equal(planEditListItem(doc, 'nested_list', 0, 'nope'), null)
}

console.log('Frontmatter edits unit checks passed')
