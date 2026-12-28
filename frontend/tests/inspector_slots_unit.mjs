import assert from 'node:assert/strict'
import {
  ALL_INSPECTOR_PANELS,
  createDefaultInspectorSlots,
  mergeSlotIntoNeighbor,
  movePanelToSlot,
  normalizeInspectorSlots,
  resizeAdjacentSlots,
  setSlotActiveTab,
  splitActiveTabOut,
  toggleSlotCollapsed,
} from '../src/app/inspectorSlots.ts'

function assertInvariant(slots) {
  assert.ok(slots.length >= 1 && slots.length <= 3, `slot count out of range: ${slots.length}`)
  const seen = new Set()
  const ids = new Set()
  for (const s of slots) {
    assert.ok(!ids.has(s.id), `duplicate slot id: ${s.id}`)
    ids.add(s.id)
    assert.ok(s.tabs.length >= 1, `empty slot: ${s.id}`)
    assert.ok(s.tabs.includes(s.active), `active tab ${s.active} missing from slot ${s.id}`)
    assert.ok(Number.isFinite(s.weight) && s.weight > 0, `invalid weight: ${s.weight}`)
    for (const t of s.tabs) {
      assert.ok(!seen.has(t), `duplicate panel: ${t}`)
      seen.add(t)
    }
  }
  assert.equal(seen.size, ALL_INSPECTOR_PANELS.length, 'missing panel(s)')
}

// 1. Default state
let slots = createDefaultInspectorSlots()
assertInvariant(slots)
assert.equal(slots.length, 1)
assert.equal(slots[0].active, 'contents')

// 2. Split Graph out below
slots = setSlotActiveTab(slots, slots[0].id, 'graph')
slots = splitActiveTabOut(slots, slots[0].id)
assertInvariant(slots)
assert.equal(slots.length, 2)
assert.deepEqual(slots[0].tabs, ['contents', 'links'])
assert.deepEqual(slots[1].tabs, ['graph'])

// 3. Split Links out above Graph (now 3 slots)
slots = movePanelToSlot(slots, 'links', slots[1].id, 'top')
assertInvariant(slots)
assert.equal(slots.length, 3)
assert.deepEqual(slots.map((s) => s.tabs[0]), ['contents', 'links', 'graph'])

// 4. Reorder single-tab slot (move Graph to top of Contents)
slots = movePanelToSlot(slots, 'graph', slots[0].id, 'top')
assertInvariant(slots)
assert.equal(slots.length, 3)
assert.deepEqual(slots.map((s) => s.tabs[0]), ['graph', 'contents', 'links'])

// 5. No-op dropping single-tab slot on itself
const beforeSelf = JSON.stringify(slots)
slots = movePanelToSlot(slots, 'graph', slots[0].id, 'bottom')
assert.equal(JSON.stringify(slots), beforeSelf)

// 6. Collapse & expand
slots = toggleSlotCollapsed(slots, slots[0].id)
assert.equal(slots[0].collapsed, true)
slots = setSlotActiveTab(slots, slots[0].id, 'graph')
assert.equal(slots[0].collapsed, false)

// 7. Resize adjacent slots stays clamped
const resized = resizeAdjacentSlots(slots, slots[0].id, slots[1].id, 1000, 600, 92)
assertInvariant(resized)
assert.ok(resized[1].weight > 0.05)

// 8. Merge slots back to 2 then 1
slots = mergeSlotIntoNeighbor(slots, slots[2].id)
assertInvariant(slots)
assert.equal(slots.length, 2)
slots = mergeSlotIntoNeighbor(slots, slots[0].id)
assertInvariant(slots)
assert.equal(slots.length, 1)

// 9. Corrupt / partial normalization recovers all panels safely
assertInvariant(normalizeInspectorSlots(null))
assertInvariant(normalizeInspectorSlots([]))
const recovered = normalizeInspectorSlots([
  { id: 'a', tabs: ['contents', 'contents', 'bogus'], active: 'bogus', weight: -5 },
])
assertInvariant(recovered)
assert.equal(recovered[0].active, 'contents')
assert.equal(recovered[0].tabs.length, 3)

console.log('inspector_slots_unit.mjs: all assertions passed')
