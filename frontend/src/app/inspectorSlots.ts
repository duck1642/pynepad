export type InspectorPanelId = 'contents' | 'links' | 'graph'

export interface InspectorSlot {
  id: string
  tabs: InspectorPanelId[]
  active: InspectorPanelId
  weight: number
  collapsed: boolean
}

export type InspectorDropPosition = 'top' | 'center' | 'bottom'

export const ALL_INSPECTOR_PANELS: readonly InspectorPanelId[] = ['contents', 'links', 'graph'] as const
export const MAX_INSPECTOR_SLOTS = 3
export const MIN_INSPECTOR_HEIGHT = 120
export const INSPECTOR_SLOTS_STORAGE_KEY = 'pynepad.inspectorSlots.v1'

let nextSlotSeq = 2
function makeSlotId(existing?: readonly InspectorSlot[]): string {
  const taken = existing ? new Set(existing.map((s) => s.id)) : null
  let id = `slot-${nextSlotSeq++}`
  while (taken && taken.has(id)) {
    id = `slot-${nextSlotSeq++}`
  }
  return id
}

export function createDefaultInspectorSlots(): InspectorSlot[] {
  return [
    {
      id: 'slot-1',
      tabs: ['contents', 'links', 'graph'],
      active: 'contents',
      weight: 1,
      collapsed: false,
    },
  ]
}

function isPanelId(value: unknown): value is InspectorPanelId {
  return value === 'contents' || value === 'links' || value === 'graph'
}

export function normalizeInspectorSlots(raw: unknown): InspectorSlot[] {
  if (!Array.isArray(raw) || raw.length === 0) return createDefaultInspectorSlots()

  const seen = new Set<InspectorPanelId>()
  const slots: InspectorSlot[] = []

  for (const entry of raw) {
    if (slots.length >= MAX_INSPECTOR_SLOTS) break
    if (!entry || typeof entry !== 'object') continue
    const candidate = entry as Record<string, unknown>
    const rawTabs = Array.isArray(candidate.tabs) ? candidate.tabs : []
    const tabs: InspectorPanelId[] = []
    for (const tab of rawTabs) {
      if (!isPanelId(tab) || seen.has(tab)) continue
      seen.add(tab)
      tabs.push(tab)
    }
    if (tabs.length === 0) continue

    const active = isPanelId(candidate.active) && tabs.includes(candidate.active)
      ? candidate.active
      : tabs[0]
    const weightNum = typeof candidate.weight === 'number' && Number.isFinite(candidate.weight) && candidate.weight > 0
      ? Math.max(0.1, Math.min(10, candidate.weight))
      : 1
    const id = typeof candidate.id === 'string' && candidate.id.trim()
      ? candidate.id.trim()
      : makeSlotId(slots)
    const collapsed = Boolean(candidate.collapsed)
    slots.push({ id, tabs, active, weight: weightNum, collapsed })
  }

  if (slots.length === 0) return createDefaultInspectorSlots()

  // Guarantee every known panel exists in exactly one slot.
  const missing = ALL_INSPECTOR_PANELS.filter((panel) => !seen.has(panel))
  if (missing.length > 0) {
    slots[0] = {
      ...slots[0],
      tabs: [...slots[0].tabs, ...missing],
    }
  }

  // Ensure unique IDs so keyed Svelte loops never collide.
  const usedIds = new Set<string>()
  for (let i = 0; i < slots.length; i++) {
    if (usedIds.has(slots[i].id)) {
      let nextId = makeSlotId(slots)
      while (usedIds.has(nextId)) nextId = makeSlotId(slots)
      slots[i] = { ...slots[i], id: nextId }
    }
    usedIds.add(slots[i].id)
  }

  return normalizeWeights(slots)
}

export function normalizeWeights(slots: InspectorSlot[]): InspectorSlot[] {
  if (slots.length === 0) return slots
  const total = slots.reduce((sum, s) => sum + (s.weight > 0 ? s.weight : 1), 0)
  if (total <= 0) {
    const even = 1 / slots.length
    return slots.map((s) => ({ ...s, weight: even }))
  }
  return slots.map((s) => ({ ...s, weight: (s.weight > 0 ? s.weight : 1) / total }))
}

export function setSlotActiveTab(
  slots: InspectorSlot[],
  slotId: string,
  panel: InspectorPanelId,
): InspectorSlot[] {
  return slots.map((slot) => {
    if (slot.id !== slotId || !slot.tabs.includes(panel)) return slot
    return { ...slot, active: panel, collapsed: false }
  })
}

export function toggleSlotCollapsed(
  slots: InspectorSlot[],
  slotId: string,
): InspectorSlot[] {
  return slots.map((slot) => (
    slot.id === slotId ? { ...slot, collapsed: !slot.collapsed } : slot
  ))
}

export function splitActiveTabOut(
  slots: InspectorSlot[],
  slotId: string,
): InspectorSlot[] {
  if (slots.length >= MAX_INSPECTOR_SLOTS) return slots
  const idx = slots.findIndex((s) => s.id === slotId)
  if (idx < 0) return slots
  const source = slots[idx]
  if (source.tabs.length <= 1) return slots

  const moved = source.active
  return movePanelToSlot(slots, moved, source.id, 'bottom')
}

export function mergeSlotIntoNeighbor(
  slots: InspectorSlot[],
  slotId: string,
): InspectorSlot[] {
  if (slots.length <= 1) return slots
  const idx = slots.findIndex((s) => s.id === slotId)
  if (idx < 0) return slots
  const targetIdx = idx > 0 ? idx - 1 : idx + 1
  const source = slots[idx]
  const target = slots[targetIdx]

  const mergedTabs = [...target.tabs]
  for (const tab of source.tabs) {
    if (!mergedTabs.includes(tab)) mergedTabs.push(tab)
  }

  const next: InspectorSlot[] = []
  for (let i = 0; i < slots.length; i++) {
    if (i === idx) continue
    if (i === targetIdx) {
      next.push({
        ...target,
        tabs: mergedTabs,
        active: source.active,
        weight: target.weight + source.weight,
        collapsed: false,
      })
    } else {
      next.push(slots[i])
    }
  }
  return normalizeWeights(next)
}

export function movePanelToSlot(
  slots: InspectorSlot[],
  panel: InspectorPanelId,
  targetSlotId: string,
  position: InspectorDropPosition,
  insertAtTab?: number,
): InspectorSlot[] {
  const sourceIdx = slots.findIndex((s) => s.tabs.includes(panel))
  const targetIdx = slots.findIndex((s) => s.id === targetSlotId)
  if (sourceIdx < 0 || targetIdx < 0) return slots

  const source = slots[sourceIdx]
  const target = slots[targetIdx]

  if (source.id === target.id && position === 'center') {
    if (insertAtTab !== undefined) {
      const tabs = source.tabs.filter(t => t !== panel)
      tabs.splice(insertAtTab, 0, panel)
      return slots.map(s => s === source ? { ...s, tabs, active: panel, collapsed: false } : s)
    }
    return setSlotActiveTab(slots, target.id, panel)
  }

  // No-op when trying to split a single-tab slot relative to itself.
  if (source.id === target.id && source.tabs.length === 1) {
    return slots
  }

  // Cannot create a 4th slot when splitting from a multi-tab slot.
  if (position !== 'center' && source.tabs.length > 1 && slots.length >= MAX_INSPECTOR_SLOTS) {
    return slots
  }

  // Work on shallow clones so the reducer stays pure.
  const working = slots.map((s) => ({ ...s, tabs: [...s.tabs] }))
  const workSource = working[sourceIdx]
  const workTarget = working[targetIdx]

  // Remove panel from source.
  workSource.tabs = workSource.tabs.filter((t) => t !== panel)
  const sourceBecomesEmpty = workSource.tabs.length === 0
  if (!sourceBecomesEmpty && workSource.active === panel) {
    workSource.active = workSource.tabs[0]
  }

  if (position === 'center') {
    if (!workTarget.tabs.includes(panel)) {
      workTarget.tabs.splice(insertAtTab ?? workTarget.tabs.length, 0, panel)
    }
    workTarget.active = panel
    workTarget.collapsed = false
    if (sourceBecomesEmpty) {
      workTarget.weight += workSource.weight
      working.splice(sourceIdx, 1)
    }
    return normalizeWeights(working)
  }

  // Splitting top or bottom relative to target.
  const insertSlot: InspectorSlot = {
    id: makeSlotId(working),
    tabs: [panel],
    active: panel,
    weight: sourceBecomesEmpty ? workSource.weight : workTarget.weight * 0.45,
    collapsed: false,
  }

  if (!sourceBecomesEmpty) {
    workTarget.weight = Math.max(0.1, workTarget.weight * 0.55)
  }

  const targetInsertIdx = working.findIndex((s) => s.id === targetSlotId)
  const insertAt = position === 'top' ? targetInsertIdx : targetInsertIdx + 1
  working.splice(insertAt, 0, insertSlot)

  const cleaned = working.filter((s) => s.tabs.length > 0)
  return normalizeWeights(cleaned)
}

export function resizeAdjacentSlots(
  slots: InspectorSlot[],
  upperSlotId: string,
  lowerSlotId: string,
  deltaPx: number,
  containerHeightPx: number,
  minSlotHeightPx: number = MIN_INSPECTOR_HEIGHT,
): InspectorSlot[] {
  const upperIdx = slots.findIndex((s) => s.id === upperSlotId)
  const lowerIdx = slots.findIndex((s) => s.id === lowerSlotId)
  if (upperIdx < 0 || lowerIdx < 0 || upperIdx === lowerIdx) return slots
  if (containerHeightPx <= 0 || !Number.isFinite(deltaPx)) return slots

  const expandedWeightSum = slots.reduce((sum, s) => sum + (s.collapsed ? 0 : s.weight), 0)
  if (expandedWeightSum <= 0) return slots

  const deltaWeight = (deltaPx / containerHeightPx) * expandedWeightSum
  const minWeight = (minSlotHeightPx / containerHeightPx) * expandedWeightSum
  const pairSum = slots[upperIdx].weight + slots[lowerIdx].weight
  const safeMin = Math.min(minWeight, pairSum / 2)

  const nextUpper = Math.max(safeMin, Math.min(pairSum - safeMin, slots[upperIdx].weight + deltaWeight))
  const nextLower = pairSum - nextUpper

  return normalizeWeights(slots.map((slot, i) => {
    if (i === upperIdx) return { ...slot, weight: nextUpper }
    if (i === lowerIdx) return { ...slot, weight: nextLower }
    return slot
  }))
}

export function loadInspectorSlots(): InspectorSlot[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return createDefaultInspectorSlots()
    }
    const raw = window.localStorage.getItem(INSPECTOR_SLOTS_STORAGE_KEY)
    if (!raw) return createDefaultInspectorSlots()
    return normalizeInspectorSlots(JSON.parse(raw))
  } catch {
    return createDefaultInspectorSlots()
  }
}

export function saveInspectorSlots(slots: InspectorSlot[]) {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return
    window.localStorage.setItem(INSPECTOR_SLOTS_STORAGE_KEY, JSON.stringify(slots))
  } catch {
    // Persistence is best-effort.
  }
}
