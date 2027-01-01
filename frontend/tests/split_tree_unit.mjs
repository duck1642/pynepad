import assert from 'node:assert/strict'
import {
  activateTab,
  createSplitTree,
  findLeaf,
  findTabLeaf,
  focusLeaf,
  fromLegacySplitLayout,
  fromSessionTree,
  getAllLeaves,
  moveTabToLeaf,
  normalizeSizes,
  openTabInFocusedLeaf,
  removeTabs,
  splitLeaf,
  toSessionTree,
  updateBranchSizes,
} from '../src/app/splitLayoutTree.ts'

function assertClose(actual, expected, message) {
  assert.ok(
    Math.abs(actual - expected) < 1e-6,
    `${message ?? 'values not close'}: expected ${expected}, got ${actual}`,
  )
}

function assertTreeInvariants(state) {
  const leaves = getAllLeaves(state)
  assert.ok(leaves.length >= 1, 'tree must have at least one leaf')
  assert.ok(findLeaf(state, state.focusedLeafId), 'focusedLeafId must reference an existing leaf')

  const seenTabs = new Set()
  const seenIds = new Set()

  const walk = (node) => {
    assert.ok(!seenIds.has(node.id), `duplicate node id: ${node.id}`)
    seenIds.add(node.id)
    if (node.type === 'leaf') {
      for (const key of node.tabKeys) {
        assert.ok(!seenTabs.has(key), `tab uniqueness violated for key: ${key}`)
        seenTabs.add(key)
      }
      if (node.activeKey !== null) {
        assert.ok(node.tabKeys.includes(node.activeKey), `activeKey ${node.activeKey} missing from leaf ${node.id}`)
      }
      return
    }
    assert.ok(node.nodes.length >= 2, `branch ${node.id} must have at least 2 children`)
    assert.equal(node.sizes.length, node.nodes.length, `branch ${node.id} sizes length mismatch`)
    const sum = node.sizes.reduce((acc, value) => acc + value, 0)
    assertClose(sum, 100, `branch ${node.id} sizes must sum to 100`)
    for (const child of node.nodes) walk(child)
  }
  walk(state.root)
}

// 1. Initial tree starts with one empty focused leaf.
let state = createSplitTree()
assert.equal(state.root.type, 'leaf')
assert.equal(state.focusedLeafId, state.root.id)
assert.deepEqual(getAllLeaves(state)[0].tabKeys, [])
assertTreeInvariants(state)

// 2. Opening tabs in focused leaf preserves uniqueness.
state = openTabInFocusedLeaf(state, 'a')
state = openTabInFocusedLeaf(state, 'b')
state = openTabInFocusedLeaf(state, 'c')
assert.deepEqual(findLeaf(state, state.focusedLeafId).tabKeys, ['a', 'b', 'c'])
assert.equal(findLeaf(state, state.focusedLeafId).activeKey, 'c')
// Opening an existing tab activates it without duplicating.
state = openTabInFocusedLeaf(state, 'a')
assert.deepEqual(findLeaf(state, state.focusedLeafId).tabKeys, ['a', 'b', 'c'])
assert.equal(findLeaf(state, state.focusedLeafId).activeKey, 'a')
assertTreeInvariants(state)

// 3. Split root horizontally (after) with existing tab 'b' moves 'b' to new leaf.
const firstLeafId = state.root.id
state = splitLeaf(state, firstLeafId, 'horizontal', 'after', 'b')
assert.equal(state.root.type, 'branch')
assert.equal(state.root.direction, 'horizontal')
assert.equal(state.root.nodes.length, 2)
assertClose(state.root.sizes[0], 50)
assertClose(state.root.sizes[1], 50)
assert.deepEqual(findLeaf(state, firstLeafId).tabKeys, ['a', 'c'])
const secondLeafId = state.focusedLeafId
assert.notEqual(secondLeafId, firstLeafId)
assert.deepEqual(findLeaf(state, secondLeafId).tabKeys, ['b'])
assert.equal(findTabLeaf(state, 'b').id, secondLeafId)
assertTreeInvariants(state)

// 4. Same-direction split appends/inserts sibling leaf inside the same branch (no extra nesting).
state = splitLeaf(state, secondLeafId, 'horizontal', 'before', 'c')
assert.equal(state.root.type, 'branch')
assert.equal(state.root.nodes.length, 3)
assert.equal(state.root.nodes.every((n) => n.type === 'leaf'), true)
const thirdLeafId = state.focusedLeafId
assert.equal(state.root.nodes[0].id, firstLeafId)
assert.equal(state.root.nodes[1].id, thirdLeafId)
assert.equal(state.root.nodes[2].id, secondLeafId)
assert.deepEqual(findLeaf(state, firstLeafId).tabKeys, ['a'])
assert.deepEqual(findLeaf(state, thirdLeafId).tabKeys, ['c'])
assert.deepEqual(findLeaf(state, secondLeafId).tabKeys, ['b'])
assertTreeInvariants(state)

// 5. Cross-direction split wraps target leaf in a new nested branch (vertical inside horizontal).
state = openTabInFocusedLeaf(state, 'd')
state = splitLeaf(state, thirdLeafId, 'vertical', 'after', 'd')
assert.equal(state.root.type, 'branch')
assert.equal(state.root.direction, 'horizontal')
assert.equal(state.root.nodes.length, 3)
const nestedBranch = state.root.nodes[1]
assert.equal(nestedBranch.type, 'branch')
assert.equal(nestedBranch.direction, 'vertical')
assert.equal(nestedBranch.nodes.length, 2)
assert.equal(nestedBranch.nodes[0].id, thirdLeafId)
const fourthLeafId = state.focusedLeafId
assert.equal(nestedBranch.nodes[1].id, fourthLeafId)
assert.deepEqual(findLeaf(state, fourthLeafId).tabKeys, ['d'])
assert.equal(getAllLeaves(state).length, 4)
assertTreeInvariants(state)

// 6. Splitting a single-tab leaf moves the tab out and leaves source empty (matching splitLayout behavior).
{
  let single = createSplitTree()
  const singleId = single.root.id
  single = openTabInFocusedLeaf(single, 'only')
  single = splitLeaf(single, singleId, 'horizontal', 'after', 'only')
  assert.equal(single.root.type, 'branch')
  assert.deepEqual(findLeaf(single, singleId).tabKeys, [])
  assert.deepEqual(findLeaf(single, single.focusedLeafId).tabKeys, ['only'])
  assertTreeInvariants(single)
}

// 7. updateBranchSizes normalizes sizes to sum to 100 and ignores invalid inputs.
const resized = updateBranchSizes(state, state.root.id, [2, 3, 5])
assertClose(resized.root.sizes[0], 20)
assertClose(resized.root.sizes[1], 30)
assertClose(resized.root.sizes[2], 50)
assert.equal(updateBranchSizes(state, 'missing', [50, 50]), state)
assert.equal(updateBranchSizes(state, state.root.id, [50, 50]), state)
assertTreeInvariants(resized)

// 8. Moving tabs across leaves auto-collapses empty leaves & single-child branches.
// Move 'd' from fourthLeafId into thirdLeafId -> vertical nestedBranch collapses to thirdLeafId.
state = moveTabToLeaf(resized, 'd', thirdLeafId)
assert.equal(state.root.type, 'branch')
assert.equal(state.root.nodes.length, 3)
assert.equal(state.root.nodes[1].type, 'leaf')
assert.equal(state.root.nodes[1].id, thirdLeafId)
assert.deepEqual(findLeaf(state, thirdLeafId).tabKeys, ['c', 'd'])
assert.equal(state.focusedLeafId, thirdLeafId)
assertTreeInvariants(state)

// Move 'b' from secondLeafId into thirdLeafId -> root drops to 2 children and normalizes [20, 30] -> [40, 60].
state = moveTabToLeaf(state, 'b', thirdLeafId, 0)
assert.equal(state.root.nodes.length, 2)
assertClose(state.root.sizes[0], 40)
assertClose(state.root.sizes[1], 60)
assert.deepEqual(findLeaf(state, thirdLeafId).tabKeys, ['b', 'c', 'd'])
assertTreeInvariants(state)

// Same-leaf reorder works without losing focus.
state = moveTabToLeaf(state, 'd', thirdLeafId, 0)
assert.deepEqual(findLeaf(state, thirdLeafId).tabKeys, ['d', 'b', 'c'])
assert.equal(findLeaf(state, thirdLeafId).activeKey, 'd')
assertTreeInvariants(state)

// 9. focusLeaf & activateTab & openTabInFocusedLeaf replaceKey.
state = focusLeaf(state, firstLeafId)
assert.equal(state.focusedLeafId, firstLeafId)
state = openTabInFocusedLeaf(state, 'a2', 'a')
assert.deepEqual(findLeaf(state, firstLeafId).tabKeys, ['a2'])
state = activateTab(state, 'b')
assert.equal(state.focusedLeafId, thirdLeafId)
assert.equal(findLeaf(state, thirdLeafId).activeKey, 'b')
assertTreeInvariants(state)

// 10. removeTabs collapses emptied leaves and keeps a valid empty root when all tabs close.
state = removeTabs(state, new Set(['a2']))
assert.equal(state.root.type, 'leaf')
assert.equal(state.root.id, thirdLeafId)
assert.deepEqual(state.root.tabKeys, ['d', 'b', 'c'])
assertTreeInvariants(state)

state = removeTabs(state, new Set(['d', 'b', 'c']))
assert.equal(state.root.type, 'leaf')
assert.deepEqual(state.root.tabKeys, [])
assert.equal(state.root.activeKey, null)
assertTreeInvariants(state)

// 11. fromLegacySplitLayout single pane and split pane with ratio.
const legacySingle = fromLegacySplitLayout({
  splitOpen: false,
  focusedPane: 'left',
  panes: {
    left: { tabKeys: ['t1', 't2'], activeKey: 't2' },
    right: { tabKeys: [], activeKey: null },
  },
})
assert.equal(legacySingle.root.type, 'leaf')
assert.deepEqual(legacySingle.root.tabKeys, ['t1', 't2'])
assert.equal(legacySingle.root.activeKey, 't2')
assertTreeInvariants(legacySingle)

const legacySplit = fromLegacySplitLayout({
  splitOpen: true,
  focusedPane: 'right',
  panes: {
    left: { tabKeys: ['t1'], activeKey: 't1' },
    right: { tabKeys: ['t2', 't3'], activeKey: 't3' },
  },
}, 0.35)
assert.equal(legacySplit.root.type, 'branch')
assert.equal(legacySplit.root.direction, 'horizontal')
assertClose(legacySplit.root.sizes[0], 35)
assertClose(legacySplit.root.sizes[1], 65)
assert.equal(legacySplit.focusedLeafId, 'leaf-right')
assertTreeInvariants(legacySplit)

// 12. toSessionTree / fromSessionTree round-trip for nested multi-pane tree.
const tabs = [
  { key: 'k1', path: '/notes/one.md' },
  { key: 'k2', path: '/notes/two.md' },
  { key: 'k3', path: '/notes/three.md' },
  { key: 'k4', path: '/notes/four.md' },
]
const pathKey = (p) => p.toLowerCase()

let multi = createSplitTree()
const m1 = multi.root.id
multi = openTabInFocusedLeaf(multi, 'k1')
multi = openTabInFocusedLeaf(multi, 'k2')
multi = openTabInFocusedLeaf(multi, 'k3')
multi = openTabInFocusedLeaf(multi, 'k4')
multi = splitLeaf(multi, m1, 'horizontal', 'after', 'k2')
const m2 = multi.focusedLeafId
multi = splitLeaf(multi, m2, 'vertical', 'after', 'k3')
const m3 = multi.focusedLeafId
multi = moveTabToLeaf(multi, 'k4', m3)
multi = updateBranchSizes(multi, multi.root.id, [30, 70])
assertTreeInvariants(multi)

const serialized = toSessionTree(multi, tabs)
assert.deepEqual(Object.keys(serialized).sort(), ['focusedPane', 'root'])
assert.equal('version' in serialized, false)
assert.equal('focusedLeafId' in serialized, false)
assert.equal(serialized.root.type, 'branch')
assertClose(serialized.root.sizes[0], 30)
assertClose(serialized.root.sizes[1], 70)

const restored = fromSessionTree(serialized, tabs, pathKey)
assert.equal(restored.root.type, 'branch')
assert.equal(restored.root.direction, 'horizontal')
assertClose(restored.root.sizes[0], 30)
assertClose(restored.root.sizes[1], 70)
assert.equal(getAllLeaves(restored).length, 3)
assert.deepEqual(findTabLeaf(restored, 'k1').tabKeys, ['k1'])
assert.deepEqual(findTabLeaf(restored, 'k2').tabKeys, ['k2'])
assert.deepEqual(findTabLeaf(restored, 'k3').tabKeys, ['k3', 'k4'])
assert.equal(restored.focusedLeafId, m3)
assertTreeInvariants(restored)

// Corrupted session with duplicate path across two leaves is deduplicated.
const corruptedSession = {
  focusedPane: 'dup-2',
  root: {
    type: 'branch',
    id: 'b-dup',
    direction: 'horizontal',
    sizes: [40, 60],
    nodes: [
      { type: 'leaf', id: 'dup-1', paths: ['/notes/one.md', '/notes/two.md'], activePath: '/notes/one.md' },
      { type: 'leaf', id: 'dup-2', paths: ['/notes/two.md'], activePath: '/notes/two.md' },
    ],
  },
}
const deduped = fromSessionTree(corruptedSession, tabs, pathKey)
assert.equal(deduped.root.type, 'leaf')
assert.deepEqual(deduped.root.tabKeys, ['k1', 'k2'])
assertTreeInvariants(deduped)

// 13. fromSessionTree imports legacy v1 WorkspaceSession.
const legacySession = {
  splitOpen: true,
  focusedPane: 'right',
  splitRatio: 0.4,
  panes: {
    left: { paths: ['/notes/one.md'], activePath: '/notes/one.md' },
    right: { paths: ['/notes/two.md', '/notes/three.md'], activePath: '/notes/three.md' },
  },
}
const fromV1 = fromSessionTree(legacySession, tabs, pathKey)
assert.equal(fromV1.root.type, 'branch')
assert.equal(fromV1.root.direction, 'horizontal')
assertClose(fromV1.root.sizes[0], 40)
assertClose(fromV1.root.sizes[1], 60)
assert.equal(fromV1.focusedLeafId, 'leaf-right')
assert.deepEqual(findLeaf(fromV1, 'leaf-left').tabKeys, ['k1'])
assert.deepEqual(findLeaf(fromV1, 'leaf-right').tabKeys, ['k2', 'k3'])
assertTreeInvariants(fromV1)

// normalizeSizes handles degenerate inputs safely.
assert.deepEqual(normalizeSizes([], 0), [])
assert.deepEqual(normalizeSizes([30], 1), [100])
assert.deepEqual(normalizeSizes([-5, Number.NaN], 2), [50, 50])

console.log('split tree unit checks passed')
