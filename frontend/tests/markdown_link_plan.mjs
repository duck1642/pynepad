import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createServer } from 'vite'

import { isMap, parseDocument } from 'yaml'

const server = await createServer({ server: { middlewareMode: true }, appType: 'custom' })
const { applyMarkdownTargetReplacements, applyMarkdownTargetReplacementsWithReport, planMoveLinks } = await server.ssrLoadModule('/src/editor/markdownLinkPlan.ts')
const { markdownLinkRanges } = await server.ssrLoadModule('/src/editor/markdownLinkRanges.ts')
await server.close()

const source = '😀 [first](a.md#part) ![image](<some file.png>)\r\n\r\n[ref][id]\r\n\r\n[id]: a.md "Title"\r\n\r\n`[code](a.md)`\r\n'
const ranges = markdownLinkRanges(source)
assert.deepEqual(ranges.map(({ target }) => target), ['a.md#part', '<some file.png>', 'a.md'])
assert.equal(
  applyMarkdownTargetReplacements(source, ranges, ['../new.md#part', null, '../new.md']),
  '😀 [first](../new.md#part) ![image](<some file.png>)\r\n\r\n[ref][id]\r\n\r\n[id]: ../new.md "Title"\r\n\r\n`[code](a.md)`\r\n',
)
assert.equal(applyMarkdownTargetReplacements(source, ranges, [null, null, null]), source)
assert.throws(() => applyMarkdownTargetReplacements(source, ranges, [null]), /count/)
assert.throws(() => applyMarkdownTargetReplacements(source.replace('a.md#part', 'b.md#part'), ranges, [null, null, null]), /stale/)
assert.throws(() => applyMarkdownTargetReplacements(source, [ranges[0], ranges[0]], ['x', 'y']), /range/)
assert.throws(() => applyMarkdownTargetReplacements(source, ranges, [null, 123, null]), /replacement/)
const python = `import json, sys, tempfile
from pathlib import Path
from backend.app.bridge import Bridge
with tempfile.TemporaryDirectory() as tmp:
    bridge = Bridge()
    try:
        workspace = bridge.open_workspace(tmp)['workspace_id']
        print(json.dumps(bridge.plan_link_targets(workspace, 'note.md', 'a.md', 'new.md', json.load(sys.stdin))))
    finally:
        bridge._close()
`
const planned = spawnSync('python', ['-c', python], {
  cwd: new URL('../..', import.meta.url),
  input: JSON.stringify(ranges.map(range => range.target)),
  encoding: 'utf8',
})
assert.equal(planned.status, 0, planned.stderr)
assert.equal(
  applyMarkdownTargetReplacements(source, ranges, JSON.parse(planned.stdout)),
  '😀 [first](new.md#part) ![image](<some file.png>)\r\n\r\n[ref][id]\r\n\r\n[id]: new.md "Title"\r\n\r\n`[code](a.md)`\r\n',
)
const bridge = {
  list_plan_notes: async () => ['note.md'],
  read_plan_notes: async () => ({ notes: [{ path: 'note.md', content: source, version: 'v1' }], next_index: 1 }),
  plan_link_targets_batch: async (_id, _from, _to, notes) => notes.map(({ targets }) => targets.map(target => target.startsWith('a.md') ? target.replace('a.md', 'new.md') : null)),
}
const { rewrites, snapshots, skipped } = await planMoveLinks(bridge, 'workspace', 'a.md', 'new.md')
assert.equal(rewrites.length, 1)
assert.deepEqual(snapshots, [{ path: 'note.md', version: 'v1' }])
assert.deepEqual(skipped, [])
assert.equal(rewrites[0].version, 'v1')
assert.ok(rewrites[0].content.includes('[first](new.md#part)'))
const controller = new AbortController()
controller.abort()
await assert.rejects(planMoveLinks(bridge, 'workspace', 'a.md', 'new.md', controller.signal), { name: 'AbortError' })

// YAML frontmatter rewriting: plain, single-quoted, double-quoted, escaping, comments, BOM, CRLF, multi-link, and multi-line skip.
const fmNote = [
  '\uFEFF---',
  'plain_safe: See [p](old.md) # keep comment',
  'plain_hash: See [h](old.md) # trailing',
  'plain_colon: See [c](old.md)',
  "single: 'Read [s](old.md)' # single comment",
  'double: "Open [d](old.md)" # double comment',
  'multi: "First [one](old.md) and [two](keep.md)"',
  'escaped_paren: "File [ep](old.md)"',
  'block: |',
  '  [blk](block.md)',
  '---',
  '',
  'Body [b](old.md)',
  '',
].join('\r\n')

const fmRanges = markdownLinkRanges(fmNote)
assert.deepEqual(
  fmRanges.map(range => range.target),
  ['old.md', 'old.md', 'old.md', 'old.md', 'old.md', 'old.md', 'keep.md', 'old.md', 'block.md', 'old.md'],
)
const fmReplacements = [
  'new.md',
  'a #b.md',
  'dir/a: b.md',
  "it's.md",
  'a\\(1\\).md',
  'updated.md',
  null,
  'a\\(1\\).md',
  null,
  'new.md',
]
const fmResult = applyMarkdownTargetReplacementsWithReport(fmNote, fmRanges, fmReplacements)
assert.deepEqual(fmResult.skippedReasons, [])
assert.ok(fmResult.content.startsWith('\uFEFF---\r\n'))
assert.ok(fmResult.content.includes('\r\n'))
assert.ok(fmResult.content.includes('plain_safe: See [p](new.md) # keep comment\r\n'))
assert.ok(fmResult.content.includes('plain_hash: "See [h](a #b.md)" # trailing\r\n'))
assert.ok(fmResult.content.includes('plain_colon: "See [c](dir/a: b.md)"\r\n'))
assert.ok(fmResult.content.includes("single: 'Read [s](it''s.md)' # single comment\r\n"))
assert.ok(fmResult.content.includes('double: "Open [d](a\\\\(1\\\\).md)" # double comment\r\n'))
assert.ok(fmResult.content.includes('multi: "First [one](updated.md) and [two](keep.md)"\r\n'))
assert.ok(fmResult.content.includes('escaped_paren: "File [ep](a\\\\(1\\\\).md)"\r\n'))
assert.ok(fmResult.content.includes('block: |\r\n  [blk](block.md)\r\n'))
assert.ok(fmResult.content.includes('Body [b](new.md)\r\n'))

const innerYaml = fmResult.content.replace(/^\uFEFF---\r\n/, '').split('\r\n---\r\n')[0].replace(/\r\n/g, '\n')
const reparsed = parseDocument(innerYaml, { schema: 'core', uniqueKeys: true })
assert.equal(reparsed.errors.length, 0)
assert.ok(isMap(reparsed.contents))
assert.equal(reparsed.toJS().plain_safe, 'See [p](new.md)')
assert.equal(reparsed.toJS().plain_hash, 'See [h](a #b.md)')
assert.equal(reparsed.toJS().plain_colon, 'See [c](dir/a: b.md)')
assert.equal(reparsed.toJS().single, "Read [s](it's.md)")
assert.equal(reparsed.toJS().double, 'Open [d](a\\(1\\).md)')
assert.equal(reparsed.toJS().multi, 'First [one](updated.md) and [two](keep.md)')
assert.equal(reparsed.toJS().escaped_paren, 'File [ep](a\\(1\\).md)')
assert.equal(reparsed.toJS().block, '[blk](block.md)\n')

// Multi-line block scalar: untouched when unrelated, skipped with warning when target changes.
const untouchedBlock = applyMarkdownTargetReplacementsWithReport(
  fmNote,
  fmRanges,
  fmRanges.map(() => null),
)
assert.equal(untouchedBlock.content, fmNote)
assert.deepEqual(untouchedBlock.skippedReasons, [])

const blockBridge = {
  list_plan_notes: async () => ['fm.md'],
  read_plan_notes: async () => ({ notes: [{ path: 'fm.md', content: fmNote, version: 'v2' }], next_index: 1 }),
  plan_link_targets_batch: async (_id, _from, _to, notes) =>
    notes.map(({ targets }) => targets.map(target => target === 'block.md' ? 'moved-block.md' : null)),
}
const blockPlan = await planMoveLinks(blockBridge, 'workspace', 'block.md', 'moved-block.md')
assert.equal(blockPlan.rewrites.length, 0)
assert.deepEqual(blockPlan.skipped, [{ path: 'fm.md', reason: 'multi-line YAML frontmatter value' }])

// Validation guards: mismatched scalar range / overlapping inner range.
assert.throws(
  () => applyMarkdownTargetReplacementsWithReport(fmNote.replace('old.md', 'other.md'), fmRanges, fmRanges.map(() => null)),
  /stale/,
)
assert.throws(
  () => applyMarkdownTargetReplacementsWithReport(fmNote, [fmRanges[5], fmRanges[5]], ['x.md', 'y.md']),
  /range/,
)

// Unicode YAML 1.1 line breaks (U+0085, U+2028, U+2029) are escaped in plain, single-, and double-quoted scalars.
const uniNote = [
  '---',
  'plain: See [p](old.md)',
  'double: "Open [d](old.md)"',
  "single: 'Read [s](old.md)'",
  '---',
  '',
].join('\n')
const uniRanges = markdownLinkRanges(uniNote)
const uniTarget = 'a\u0085b\u2028c\u2029d.md'
const uniResult = applyMarkdownTargetReplacementsWithReport(
  uniNote,
  uniRanges,
  [uniTarget, uniTarget, uniTarget],
)
assert.deepEqual(uniResult.skippedReasons, [])
assert.equal(
  uniResult.content,
  [
    '---',
    'plain: "See [p](a\\u0085b\\u2028c\\u2029d.md)"',
    'double: "Open [d](a\\u0085b\\u2028c\\u2029d.md)"',
    'single: "Read [s](a\\u0085b\\u2028c\\u2029d.md)"',
    '---',
    '',
  ].join('\n'),
)
const uniInner = uniResult.content.replace(/^---\n/, '').split('\n---\n')[0]
const uniReparsed = parseDocument(uniInner, { schema: 'core', uniqueKeys: true })
assert.equal(uniReparsed.errors.length, 0)
assert.deepEqual(uniReparsed.toJS(), {
  plain: `See [p](${uniTarget})`,
  double: `Open [d](${uniTarget})`,
  single: `Read [s](${uniTarget})`,
})
const uniPy = spawnSync('python', ['-c', 'import json, sys, yaml; print(json.dumps(yaml.safe_load(sys.stdin.read())))'], {
  input: uniInner,
  encoding: 'utf8',
})
assert.equal(uniPy.status, 0, uniPy.stderr)
assert.deepEqual(JSON.parse(uniPy.stdout), {
  plain: `See [p](${uniTarget})`,
  double: `Open [d](${uniTarget})`,
  single: `Read [s](${uniTarget})`,
})

console.log('Markdown link plan checks passed')
