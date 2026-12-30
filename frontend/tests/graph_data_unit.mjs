import assert from 'node:assert/strict'
import {
  buildCsrAdjacency,
  buildEdgeCsr,
  buildSubgraph,
  computeInitialPositions,
  decodeLayoutBinary,
  encodeLayoutBinary,
  matchesGraphColorQuery,
  normalizeGraphPath,
  noteLabelFromPath,
  parseGraphBinary,
  parseGraphQuery,
} from '../src/graph/graphData.ts'

function makePyngBuffer({ paths, edges, degrees, existing, version = 1, magic = 'PYNG', tags, node_tags }) {
  const N = paths.length
  const E = edges.length / 2
  const encoder = new TextEncoder()
  const metaPayload = version === 2
    ? { paths, tags: tags ?? [], node_tags: node_tags ?? paths.map(() => []) }
    : paths
  const metaBytes = encoder.encode(JSON.stringify(metaPayload))
  const edgesOffset = 20
  const degreesOffset = edgesOffset + E * 8
  const existingOffset = degreesOffset + N * 4
  const metaOffset = (existingOffset + N + 3) & ~3
  const totalBytes = metaOffset + metaBytes.byteLength

  const buffer = new ArrayBuffer(totalBytes)
  const bytes = new Uint8Array(buffer)
  const view = new DataView(buffer)

  for (let i = 0; i < 4; i++) bytes[i] = magic.charCodeAt(i)
  view.setUint32(4, version, true)
  view.setUint32(8, N, true)
  view.setUint32(12, E, true)
  view.setUint32(16, metaBytes.byteLength, true)

  for (let i = 0; i < edges.length; i++) {
    view.setUint32(edgesOffset + i * 4, edges[i], true)
  }
  for (let i = 0; i < N; i++) {
    view.setUint32(degreesOffset + i * 4, degrees[i], true)
    bytes[existingOffset + i] = existing[i]
  }
  bytes.set(metaBytes, metaOffset)
  return buffer
}

// 1. Path and label helpers
assert.equal(normalizeGraphPath('./notes\\Hub.md'), 'notes/Hub.md')
assert.equal(normalizeGraphPath('/daily/2026-01-01.MD'), 'daily/2026-01-01.MD')
assert.equal(noteLabelFromPath('folder/sub/My Note.md'), 'My Note')
assert.equal(noteLabelFromPath('README'), 'README')

// 2. PYNG v1 parsing with non-multiple-of-4 nodeCount (tests padding alignment)
const paths = [
  'hub.md',        // 0: hub (existing)
  'a.md',          // 1: existing, connected to hub and b
  'b.md',          // 2: existing, connected to a and c
  'c.md',          // 3: existing, connected to b
  'ghost.md',      // 4: unresolved, connected to hub
  'orphan.md',     // 5: existing, isolated
  'sub/deep.md',   // 6: existing, connected to c
] // N = 7 -> requires 1 byte padding to align metaOffset to 4 bytes
const edges = [
  0, 1,
  1, 2,
  2, 3,
  0, 4,
  3, 6,
]
const degrees = [2, 2, 2, 2, 1, 0, 1]
const existing = [1, 1, 1, 1, 0, 1, 1]

const pyng = makePyngBuffer({ paths, edges, degrees, existing })
const snapshot = parseGraphBinary(pyng)

assert.equal(snapshot.nodeCount, 7)
assert.equal(snapshot.edgeCount, 5)
assert.deepEqual(snapshot.paths, paths)
assert.deepEqual(snapshot.labels, ['hub', 'a', 'b', 'c', 'ghost', 'orphan', 'deep'])
assert.deepEqual(Array.from(snapshot.existing), existing)
assert.deepEqual(Array.from(snapshot.degrees), degrees)
assert.deepEqual(Array.from(snapshot.edges), edges)
assert.equal(snapshot.pathToIndex.get('sub/deep.md'), 6)
assert.equal(snapshot.pathToIndex.get('HUB.md'.toLowerCase()), 0)

// 3. Invalid PYNG rejections
assert.throws(() => parseGraphBinary(new ArrayBuffer(10)), /too short/i)
assert.throws(
  () => parseGraphBinary(makePyngBuffer({ paths, edges, degrees, existing, magic: 'NOPE' })),
  /magic/i,
)
assert.throws(
  () => parseGraphBinary(makePyngBuffer({ paths, edges, degrees, existing, version: 3 })),
  /version/i,
)

// 3b. PYNG v2 tag dictionary + nested #tag / +#tag / -#tag / tag: filtering + color groups
const pyngV2 = makePyngBuffer({
  paths,
  edges,
  degrees,
  existing,
  version: 2,
  tags: ['arch', 'work', 'work/urgent'],
  node_tags: [
    [0, 1], // hub.md -> arch, work
    [2],    // a.md -> work/urgent
    [1],    // b.md -> work
    [],     // c.md
    [],     // ghost.md (unresolved)
    [0],    // orphan.md -> arch
    [2],    // sub/deep.md -> work/urgent
  ],
})
const snapV2 = parseGraphBinary(pyngV2)
assert.deepEqual(snapV2.tags[0], ['arch', 'work'])
assert.deepEqual(snapV2.tags[1], ['work/urgent'])
assert.deepEqual(snapV2.tags[3], [])
assert.deepEqual(snapshot.tags[0], []) // v1 fallback stays empty
assert.throws(
  () => parseGraphBinary(makePyngBuffer({
    paths, edges, degrees, existing, version: 2, tags: ['only-one'], node_tags: [[9], [], [], [], [], [], []],
  })),
  /out of bounds/i,
)
const workSub = buildSubgraph(snapV2, {
  scope: 'global',
  activePath: null,
  depth: 2,
  filters: { showOrphans: true, showUnresolved: true, showArrows: false, query: '+#work -#arch' },
})
assert.deepEqual(workSub.paths, ['a.md', 'b.md', 'sub/deep.md'])
const tagColorSub = buildSubgraph(snapV2, {
  scope: 'global',
  activePath: null,
  depth: 2,
  filters: { showOrphans: true, showUnresolved: true, showArrows: false, query: 'tag:#work' },
})
assert.deepEqual(tagColorSub.paths, ['hub.md', 'a.md', 'b.md', 'sub/deep.md'])
assert.equal(matchesGraphColorQuery('#work -#arch', 'a.md', 'a', true, 2, ['work/urgent']), true)
assert.equal(matchesGraphColorQuery('#work -#arch', 'hub.md', 'hub', true, 2, ['arch', 'work']), false)
assert.equal(matchesGraphColorQuery('-#work', 'c.md', 'c', true, 2, []), true)
assert.throws(
  () => parseGraphBinary(makePyngBuffer({ paths: ['a.md'], edges: [0, 5], degrees: [1], existing: [1] })),
  /out of bounds/i,
)
assert.throws(() => parseGraphBinary(pyng.slice(0, pyng.byteLength - 4)), /truncated/i)

// 4. CSR adjacency and edge CSR checks
const csr = buildCsrAdjacency(4, new Uint32Array([0, 1, 1, 2, 2, 2])) // includes self-loop 2->2
assert.deepEqual(
  Array.from(csr.adjTargets.subarray(csr.adjOffsets[1], csr.adjOffsets[2])).sort(),
  [0, 2],
)
assert.deepEqual(
  Array.from(csr.adjTargets.subarray(csr.adjOffsets[2], csr.adjOffsets[3])),
  [1],
)
const eCsr = buildEdgeCsr(4, new Uint32Array([0, 1, 1, 2]))
assert.deepEqual(
  Array.from(eCsr.edgeAdjLinks.subarray(eCsr.edgeAdjOffsets[1], eCsr.edgeAdjOffsets[2])).sort(),
  [0, 1],
)

// 5. Global subgraph filtering
const globalAll = buildSubgraph(snapshot, {
  scope: 'global',
  activePath: 'hub.md',
  depth: 2,
  filters: { showOrphans: true, showUnresolved: true, showArrows: false, query: '' },
})
assert.equal(globalAll.nodeCount, 7)
assert.equal(globalAll.edgeCount, 5)
assert.equal(globalAll.activeIndex, 0)

const globalNoOrphans = buildSubgraph(snapshot, {
  scope: 'global',
  activePath: null,
  depth: 2,
  filters: { showOrphans: false, showUnresolved: true, showArrows: false, query: '' },
})
assert.equal(globalNoOrphans.nodeCount, 6)
assert.ok(!globalNoOrphans.paths.includes('orphan.md'))

const globalNoUnresolved = buildSubgraph(snapshot, {
  scope: 'global',
  activePath: null,
  depth: 2,
  filters: { showOrphans: true, showUnresolved: false, showArrows: false, query: '' },
})
assert.equal(globalNoUnresolved.nodeCount, 6)
assert.equal(globalNoUnresolved.edgeCount, 4)
assert.ok(!globalNoUnresolved.paths.includes('ghost.md'))

const globalQuery = buildSubgraph(snapshot, {
  scope: 'global',
  activePath: null,
  depth: 2,
  filters: { showOrphans: true, showUnresolved: true, showArrows: false, query: 'sub/' },
})
assert.deepEqual(globalQuery.paths, ['sub/deep.md'])
assert.equal(globalQuery.edgeCount, 0)

// 6. Local graph BFS depth 1..3 (case-insensitive activePath lookup)
const localD1 = buildSubgraph(snapshot, {
  scope: 'local',
  activePath: 'HUB.MD',
  depth: 1,
  filters: { showOrphans: true, showUnresolved: true, showArrows: false, query: '' },
})
assert.deepEqual(localD1.paths.slice().sort(), ['a.md', 'ghost.md', 'hub.md'])
assert.equal(localD1.edgeCount, 2)
assert.equal(localD1.paths[localD1.activeIndex], 'hub.md')

const localD1NoUnresolved = buildSubgraph(snapshot, {
  scope: 'local',
  activePath: 'hub.md',
  depth: 1,
  filters: { showOrphans: false, showUnresolved: false, showArrows: false, query: '' },
})
assert.deepEqual(localD1NoUnresolved.paths.slice().sort(), ['a.md', 'hub.md'])

const localD2 = buildSubgraph(snapshot, {
  scope: 'local',
  activePath: 'hub.md',
  depth: 2,
  filters: { showOrphans: true, showUnresolved: true, showArrows: false, query: '' },
})
assert.deepEqual(localD2.paths.slice().sort(), ['a.md', 'b.md', 'ghost.md', 'hub.md'])

const localD3 = buildSubgraph(snapshot, {
  scope: 'local',
  activePath: 'hub.md',
  depth: 3,
  filters: { showOrphans: true, showUnresolved: true, showArrows: false, query: '' },
})
assert.deepEqual(localD3.paths.slice().sort(), ['a.md', 'b.md', 'c.md', 'ghost.md', 'hub.md'])

// Local graph keeps activePath anchored even if query doesn't match it
const localQueryAnchored = buildSubgraph(snapshot, {
  scope: 'local',
  activePath: 'hub.md',
  depth: 2,
  filters: { showOrphans: false, showUnresolved: true, showArrows: false, query: 'zzz-no-match' },
})
assert.deepEqual(localQueryAnchored.paths, ['hub.md'])
assert.equal(localQueryAnchored.activeIndex, 0)

// Missing activePath yields empty local graph
const localMissing = buildSubgraph(snapshot, {
  scope: 'local',
  activePath: 'missing.md',
  depth: 2,
  filters: { showOrphans: true, showUnresolved: true, showArrows: false, query: '' },
})
assert.equal(localMissing.nodeCount, 0)
assert.equal(localMissing.activeIndex, -1)

// 7. PYNL v1 encode/decode round-trip and invalid handling
const layoutPaths = ['hub.md', 'a.md', 'b.md']
const layoutPositions = new Float32Array([2000.5, 2010.25, 2050, 2040, 1980, 2100])
const encodedLayout = encodeLayoutBinary(layoutPaths, layoutPositions)
const decodedLayout = decodeLayoutBinary(encodedLayout)
assert.ok(decodedLayout instanceof Map)
assert.equal(decodedLayout.size, 3)
assert.deepEqual(decodedLayout.get('hub.md'), [2000.5, 2010.25])
assert.deepEqual(decodedLayout.get('b.md'), [1980, 2100])
assert.equal(decodeLayoutBinary(new ArrayBuffer(8)), null)
assert.equal(decodeLayoutBinary(pyng), null) // wrong magic

// 8. computeInitialPositions: cached reuse + neighbor seeding + spiral fallback
const seeded = computeInitialPositions(globalAll, decodedLayout, 2048)
assert.equal(seeded.length, globalAll.nodeCount * 2)
assert.equal(seeded[0], 2000.5)
assert.equal(seeded[1], 2010.25)
// Node 'c.md' (idx 3) is neighbor of cached 'b.md' (idx 2 at 1980, 2100): must be seeded nearby
const cx = seeded[3 * 2]
const cy = seeded[3 * 2 + 1]
assert.ok(Math.hypot(cx - 1980, cy - 2100) < 30, `Expected c.md near b.md, got (${cx}, ${cy})`)
// All coordinates finite
for (let i = 0; i < seeded.length; i++) {
  assert.ok(Number.isFinite(seeded[i]), `Position at ${i} is not finite`)
}

// Deterministic uncached spiral layout
const spiralA = computeInitialPositions(globalAll, null, 2048)
const spiralB = computeInitialPositions(globalAll, null, 2048)
assert.deepEqual(Array.from(spiralA), Array.from(spiralB))
assert.notEqual(spiralA[0], spiralA[2])

// 9. Danbooru-style +/- query parsing, filtering, and color-group matching
const parsed = parseGraphQuery('+path:docs/ -orphans name:alpha -unresolved')
assert.equal(parsed.length, 4)
assert.deepEqual(parsed.map((t) => [t.sign, t.kind, t.value]), [
  ['include', 'path', 'docs/'],
  ['exclude', 'orphan', ''],
  ['include', 'name', 'alpha'],
  ['exclude', 'unresolved', ''],
])
const filteredExclude = buildSubgraph(snapshot, {
  scope: 'global',
  activePath: null,
  depth: 2,
  filters: { showOrphans: true, showUnresolved: true, showArrows: false, query: '-orphans -unresolved' },
})
assert.ok(filteredExclude.paths.every((p) => p !== 'orphan.md' && p !== 'ghost.md'))
assert.equal(matchesGraphColorQuery('path:folder/ -orphans', 'folder/a.md', 'a', true, 2), true)
assert.equal(matchesGraphColorQuery('path:folder/ -orphans', 'folder/a.md', 'a', true, 0), false)
assert.equal(matchesGraphColorQuery('is:unresolved', 'missing.md', 'missing', false, 1), true)

console.log('graph_data_unit.mjs: all assertions passed')
