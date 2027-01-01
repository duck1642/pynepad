import type { SplitLayoutState } from './splitLayout'
import type { SessionTab, WorkspaceSession } from './sessionLayout'

export type SplitDirection = 'horizontal' | 'vertical'
export type SplitInsertion = 'before' | 'after'

export type LeafNode = {
  type: 'leaf'
  id: string
  tabKeys: string[]
  activeKey: string | null
}

export type BranchNode = {
  type: 'branch'
  id: string
  direction: SplitDirection
  sizes: number[]
  nodes: SplitNode[]
}

export type SplitNode = BranchNode | LeafNode

export type SplitTreeState = {
  root: SplitNode
  focusedLeafId: string
}

export type SessionLeafNode = {
  type: 'leaf'
  id: string
  paths: string[]
  activePath: string | null
}

export type SessionBranchNode = {
  type: 'branch'
  id: string
  direction: SplitDirection
  sizes: number[]
  nodes: SessionTreeNode[]
}

export type SessionTreeNode = SessionBranchNode | SessionLeafNode

export type WorkspaceSessionTree = {
  root: SessionTreeNode
  focusedPane: string
}

let idCounter = 1

function collectIds(node: SplitNode, out: Set<string> = new Set()): Set<string> {
  out.add(node.id)
  if (node.type === 'branch') {
    for (const child of node.nodes) {
      collectIds(child, out)
    }
  }
  return out
}

function createUniqueId(prefix: string, existing: ReadonlySet<string>): string {
  while (true) {
    const candidate = `${prefix}-${idCounter++}`
    if (!existing.has(candidate)) return candidate
  }
}

function createLeaf(id: string, tabKeys: string[] = [], activeKey: string | null = null): LeafNode {
  return {
    type: 'leaf',
    id,
    tabKeys,
    activeKey: activeKey && tabKeys.includes(activeKey) ? activeKey : (tabKeys[tabKeys.length - 1] ?? null),
  }
}

export function createSplitTree(): SplitTreeState {
  const leaf = createLeaf(`leaf-${idCounter++}`)
  return {
    root: leaf,
    focusedLeafId: leaf.id,
  }
}

export function normalizeSizes(sizes: readonly number[], count: number): number[] {
  if (count <= 0) return []
  if (count === 1) return [100]

  const valid = sizes.length === count && sizes.every((value) => Number.isFinite(value) && value > 0)
  const base = valid ? sizes.map((value) => value) : Array.from({ length: count }, () => 100 / count)
  const total = base.reduce((sum, value) => sum + value, 0)
  if (!Number.isFinite(total) || total <= 0) {
    return normalizeSizes([], count)
  }

  const normalized: number[] = []
  let running = 0
  for (let i = 0; i < count - 1; i++) {
    const scaled = (base[i] / total) * 100
    normalized.push(scaled)
    running += scaled
  }
  normalized.push(Math.max(0, 100 - running))
  return normalized
}

function insertSizeIntoBranch(sizes: readonly number[], insertIndex: number): number[] {
  const count = sizes.length
  if (count === 0) return [100]
  const current = normalizeSizes(sizes, count)
  const newSize = 100 / (count + 1)
  const scale = count / (count + 1)
  const scaled = current.map((value) => value * scale)
  const clamped = Math.max(0, Math.min(count, insertIndex))
  const next = [...scaled.slice(0, clamped), newSize, ...scaled.slice(clamped)]
  return normalizeSizes(next, count + 1)
}

function findLeafInNode(node: SplitNode, leafId: string): LeafNode | null {
  if (node.type === 'leaf') {
    return node.id === leafId ? node : null
  }
  for (const child of node.nodes) {
    const found = findLeafInNode(child, leafId)
    if (found) return found
  }
  return null
}

function findTabLeafInNode(node: SplitNode, key: string): LeafNode | null {
  if (node.type === 'leaf') {
    return node.tabKeys.includes(key) ? node : null
  }
  for (const child of node.nodes) {
    const found = findTabLeafInNode(child, key)
    if (found) return found
  }
  return null
}

function collectLeaves(node: SplitNode, out: LeafNode[]): void {
  if (node.type === 'leaf') {
    out.push(node)
    return
  }
  for (const child of node.nodes) {
    collectLeaves(child, out)
  }
}

export function findLeaf(state: SplitTreeState, leafId: string): LeafNode | null {
  return findLeafInNode(state.root, leafId)
}

export function findTabLeaf(state: SplitTreeState, key: string): LeafNode | null {
  return findTabLeafInNode(state.root, key)
}

export function getAllLeaves(state: SplitTreeState): LeafNode[] {
  const out: LeafNode[] = []
  collectLeaves(state.root, out)
  return out
}

export function isSplitOpen(state: SplitTreeState): boolean {
  return getAllLeaves(state).length > 1
}

export function activeKeyOfFocusedLeaf(state: SplitTreeState): string | null {
  const focused = findLeaf(state, state.focusedLeafId) ?? getAllLeaves(state)[0]
  return focused?.activeKey ?? null
}

export function getOtherLeafId(state: SplitTreeState, leafId: string): string | null {
  const leaves = getAllLeaves(state)
  if (leaves.length < 2) return null
  const index = leaves.findIndex((leaf) => leaf.id === leafId)
  if (index === -1) return leaves[0].id
  return leaves[(index + 1) % leaves.length].id
}

export function collapseAllToSingleLeaf(state: SplitTreeState): SplitTreeState {
  const leaves = getAllLeaves(state)
  if (leaves.length <= 1) return state
  const seen = new Set<string>()
  const mergedKeys: string[] = []
  for (const leaf of leaves) {
    for (const key of leaf.tabKeys) {
      if (!seen.has(key)) {
        seen.add(key)
        mergedKeys.push(key)
      }
    }
  }
  const focusedLeaf = findLeaf(state, state.focusedLeafId)
  const preferredActive = focusedLeaf?.activeKey
    ?? leaves.find((leaf) => leaf.activeKey)?.activeKey
    ?? null
  const nextActive = preferredActive && mergedKeys.includes(preferredActive)
    ? preferredActive
    : (mergedKeys[mergedKeys.length - 1] ?? null)
  const keepId = focusedLeaf?.id ?? leaves[0].id
  return {
    root: createLeaf(keepId, mergedKeys, nextActive),
    focusedLeafId: keepId,
  }
}

function pickNextActiveKey(
  remainingKeys: string[],
  previousKeys: string[],
  previousActive: string | null,
  preferred?: string | null,
): string | null {
  if (preferred && remainingKeys.includes(preferred)) return preferred
  if (previousActive && remainingKeys.includes(previousActive)) return previousActive
  if (remainingKeys.length === 0) return null
  if (previousActive) {
    const oldIndex = previousKeys.indexOf(previousActive)
    if (oldIndex >= 0) {
      return remainingKeys[Math.min(oldIndex, remainingKeys.length - 1)] ?? null
    }
  }
  return remainingKeys[remainingKeys.length - 1] ?? null
}

function mapLeaves(node: SplitNode, transform: (leaf: LeafNode) => LeafNode): SplitNode {
  if (node.type === 'leaf') return transform(node)
  let changed = false
  const nextNodes = node.nodes.map((child) => {
    const next = mapLeaves(child, transform)
    if (next !== child) changed = true
    return next
  })
  return changed ? { ...node, nodes: nextNodes } : node
}

function collapseEmptyLeaves(node: SplitNode): SplitNode | null {
  if (node.type === 'leaf') {
    return node.tabKeys.length === 0 ? null : node
  }

  const keptNodes: SplitNode[] = []
  const keptSizes: number[] = []
  let changed = false

  for (let i = 0; i < node.nodes.length; i++) {
    const child = node.nodes[i]
    const collapsed = collapseEmptyLeaves(child)
    if (collapsed === null) {
      changed = true
      continue
    }
    if (collapsed !== child) changed = true
    keptNodes.push(collapsed)
    keptSizes.push(node.sizes[i] ?? 100 / node.nodes.length)
  }

  if (keptNodes.length === 0) return null
  if (keptNodes.length === 1) return keptNodes[0]

  const nextSizes = normalizeSizes(keptSizes, keptNodes.length)
  const sizesChanged =
    nextSizes.length !== node.sizes.length ||
    nextSizes.some((size, index) => Math.abs(size - (node.sizes[index] ?? 0)) > 1e-9)

  if (!changed && !sizesChanged) return node
  return {
    ...node,
    nodes: keptNodes,
    sizes: nextSizes,
  }
}

function finalizeCollapsedRoot(
  root: SplitNode,
  preferredFocusedLeafId: string,
  fallbackId: string,
): SplitTreeState {
  const collapsed = collapseEmptyLeaves(root)
  const nextRoot = collapsed ?? createLeaf(fallbackId)
  const nextFocus = findLeafInNode(nextRoot, preferredFocusedLeafId)
    ? preferredFocusedLeafId
    : (collectFirstLeafId(nextRoot) ?? nextRoot.id)
  return {
    root: nextRoot,
    focusedLeafId: nextFocus,
  }
}

function collectFirstLeafId(node: SplitNode): string | null {
  if (node.type === 'leaf') return node.id
  for (const child of node.nodes) {
    const id = collectFirstLeafId(child)
    if (id) return id
  }
  return null
}

function insertSiblingInNode(
  node: SplitNode,
  targetLeafId: string,
  newLeaf: LeafNode,
  direction: SplitDirection,
  insertion: SplitInsertion,
  newBranchId: string,
): { node: SplitNode; inserted: boolean } {
  if (node.type === 'leaf') {
    if (node.id !== targetLeafId) return { node, inserted: false }
    const nodes = insertion === 'before' ? [newLeaf, node] : [node, newLeaf]
    return {
      node: {
        type: 'branch',
        id: newBranchId,
        direction,
        sizes: [50, 50],
        nodes,
      },
      inserted: true,
    }
  }

  const directIndex = node.nodes.findIndex((child) => child.type === 'leaf' && child.id === targetLeafId)
  if (directIndex >= 0 && node.direction === direction) {
    const insertIndex = insertion === 'before' ? directIndex : directIndex + 1
    const nextNodes = [
      ...node.nodes.slice(0, insertIndex),
      newLeaf,
      ...node.nodes.slice(insertIndex),
    ]
    const nextSizes = insertSizeIntoBranch(node.sizes, insertIndex)
    return {
      node: {
        ...node,
        nodes: nextNodes,
        sizes: nextSizes,
      },
      inserted: true,
    }
  }

  for (let i = 0; i < node.nodes.length; i++) {
    const child = node.nodes[i]
    const result = insertSiblingInNode(child, targetLeafId, newLeaf, direction, insertion, newBranchId)
    if (result.inserted) {
      const nextNodes = node.nodes.map((item, idx) => (idx === i ? result.node : item))
      return {
        node: { ...node, nodes: nextNodes },
        inserted: true,
      }
    }
  }

  return { node, inserted: false }
}

export function splitLeaf(
  state: SplitTreeState,
  leafId: string,
  direction: SplitDirection,
  insertion: SplitInsertion,
  tabKey?: string,
): SplitTreeState {
  const targetLeaf = findLeaf(state, leafId)
  if (!targetLeaf) return state

  const existingIds = collectIds(state.root)
  const newLeafId = createUniqueId('leaf', existingIds)
  existingIds.add(newLeafId)
  const newBranchId = createUniqueId('branch', existingIds)

  let rootAfterRemoval = state.root
  let sourceLeafId: string | null = null

  if (tabKey !== undefined) {
    const sourceLeaf = findTabLeaf(state, tabKey)
    if (sourceLeaf) {
      sourceLeafId = sourceLeaf.id
      rootAfterRemoval = mapLeaves(state.root, (leaf) => {
        if (leaf.id !== sourceLeaf.id) return leaf
        const remaining = leaf.tabKeys.filter((item) => item !== tabKey)
        const nextActive = pickNextActiveKey(remaining, leaf.tabKeys, leaf.activeKey)
        return { ...leaf, tabKeys: remaining, activeKey: nextActive }
      })
    }
  }

  const newLeaf = createLeaf(
    newLeafId,
    tabKey !== undefined ? [tabKey] : [],
    tabKey ?? null,
  )

  const result = insertSiblingInNode(
    rootAfterRemoval,
    leafId,
    newLeaf,
    direction,
    insertion,
    newBranchId,
  )

  if (!result.inserted) return state

  let nextRoot = result.node
  // If tabKey was moved from a *different* leaf than the one being split,
  // auto-collapse that emptied source leaf while keeping the explicitly split target leaf.
  if (sourceLeafId && sourceLeafId !== leafId) {
    const sourceNow = findLeafInNode(nextRoot, sourceLeafId)
    if (sourceNow && sourceNow.tabKeys.length === 0) {
      nextRoot = removeEmptyLeafById(nextRoot, sourceLeafId) ?? nextRoot
    }
  }

  return {
    root: nextRoot,
    focusedLeafId: newLeaf.id,
  }
}

function removeEmptyLeafById(node: SplitNode, targetLeafId: string): SplitNode | null {
  if (node.type === 'leaf') {
    return node.id === targetLeafId && node.tabKeys.length === 0 ? null : node
  }
  const keptNodes: SplitNode[] = []
  const keptSizes: number[] = []
  let changed = false

  for (let i = 0; i < node.nodes.length; i++) {
    const child = node.nodes[i]
    const next = removeEmptyLeafById(child, targetLeafId)
    if (next === null) {
      changed = true
      continue
    }
    if (next !== child) changed = true
    keptNodes.push(next)
    keptSizes.push(node.sizes[i] ?? 100 / node.nodes.length)
  }

  if (keptNodes.length === 0) return null
  if (keptNodes.length === 1) return keptNodes[0]
  if (!changed) return node

  return {
    ...node,
    nodes: keptNodes,
    sizes: normalizeSizes(keptSizes, keptNodes.length),
  }
}

export function focusLeaf(state: SplitTreeState, leafId: string): SplitTreeState {
  if (state.focusedLeafId === leafId) return state
  if (!findLeaf(state, leafId)) return state
  return { ...state, focusedLeafId: leafId }
}

export function activateTab(state: SplitTreeState, key: string): SplitTreeState {
  const leaf = findTabLeaf(state, key)
  if (!leaf) return state
  if (leaf.activeKey === key && state.focusedLeafId === leaf.id) return state

  const nextRoot = mapLeaves(state.root, (item) => {
    if (item.id !== leaf.id) return item
    if (item.activeKey === key) return item
    return { ...item, activeKey: key }
  })

  return {
    root: nextRoot,
    focusedLeafId: leaf.id,
  }
}

export function openTabInFocusedLeaf(
  state: SplitTreeState,
  key: string,
  replaceKey?: string | null,
): SplitTreeState {
  const existingLeaf = findTabLeaf(state, key)
  if (existingLeaf) return activateTab(state, key)

  const targetLeaf = findLeaf(state, state.focusedLeafId) ?? getAllLeaves(state)[0]
  if (!targetLeaf) return state

  const replaceIndex = replaceKey ? targetLeaf.tabKeys.indexOf(replaceKey) : -1
  const nextKeys = replaceIndex >= 0
    ? targetLeaf.tabKeys.map((item, index) => (index === replaceIndex ? key : item))
    : [...targetLeaf.tabKeys, key]

  const nextRoot = mapLeaves(state.root, (leaf) =>
    leaf.id === targetLeaf.id
      ? { ...leaf, tabKeys: nextKeys, activeKey: key }
      : leaf,
  )

  return {
    root: nextRoot,
    focusedLeafId: targetLeaf.id,
  }
}

export function moveTabToLeaf(
  state: SplitTreeState,
  key: string,
  targetLeafId: string,
  insertIndex?: number,
): SplitTreeState {
  const sourceLeaf = findTabLeaf(state, key)
  const targetLeaf = findLeaf(state, targetLeafId)
  if (!sourceLeaf || !targetLeaf) return state

  if (sourceLeaf.id === targetLeaf.id) {
    if (insertIndex === undefined) {
      return activateTab(state, key)
    }
    const fromIndex = sourceLeaf.tabKeys.indexOf(key)
    if (fromIndex === -1) return state
    const without = sourceLeaf.tabKeys.filter((item) => item !== key)
    const bounded = Math.max(0, Math.min(without.length, insertIndex > fromIndex ? insertIndex - 1 : insertIndex))
    if (bounded === fromIndex && sourceLeaf.activeKey === key && state.focusedLeafId === sourceLeaf.id) {
      return state
    }
    const nextKeys = [...without.slice(0, bounded), key, ...without.slice(bounded)]
    const nextRoot = mapLeaves(state.root, (leaf) =>
      leaf.id === sourceLeaf.id
        ? { ...leaf, tabKeys: nextKeys, activeKey: key }
        : leaf,
    )
    return {
      root: nextRoot,
      focusedLeafId: sourceLeaf.id,
    }
  }

  const nextSourceKeys = sourceLeaf.tabKeys.filter((item) => item !== key)
  const nextSourceActive = pickNextActiveKey(nextSourceKeys, sourceLeaf.tabKeys, sourceLeaf.activeKey)

  const baseTargetKeys = targetLeaf.tabKeys.filter((item) => item !== key)
  const clampedInsert = insertIndex === undefined
    ? baseTargetKeys.length
    : Math.max(0, Math.min(baseTargetKeys.length, insertIndex))
  const nextTargetKeys = [
    ...baseTargetKeys.slice(0, clampedInsert),
    key,
    ...baseTargetKeys.slice(clampedInsert),
  ]

  const updatedRoot = mapLeaves(state.root, (leaf) => {
    if (leaf.id === sourceLeaf.id) {
      return { ...leaf, tabKeys: nextSourceKeys, activeKey: nextSourceActive }
    }
    if (leaf.id === targetLeaf.id) {
      return { ...leaf, tabKeys: nextTargetKeys, activeKey: key }
    }
    return leaf
  })

  return finalizeCollapsedRoot(updatedRoot, targetLeaf.id, targetLeaf.id)
}

export function removeTabs(
  state: SplitTreeState,
  keysToRemove: ReadonlySet<string>,
  preferredActiveKey?: string | null,
): SplitTreeState {
  if (keysToRemove.size === 0) return state

  const nextRoot = mapLeaves(state.root, (leaf) => {
    const remaining = leaf.tabKeys.filter((key) => !keysToRemove.has(key))
    if (remaining.length === leaf.tabKeys.length) return leaf
    const active = pickNextActiveKey(remaining, leaf.tabKeys, leaf.activeKey, preferredActiveKey)
    return { ...leaf, tabKeys: remaining, activeKey: active }
  })

  if (nextRoot === state.root) return state

  const fallbackId = collectFirstLeafId(state.root) ?? state.focusedLeafId
  return finalizeCollapsedRoot(nextRoot, state.focusedLeafId, fallbackId)
}

function updateBranchSizesInNode(
  node: SplitNode,
  branchId: string,
  sizes: readonly number[],
): { node: SplitNode; updated: boolean } {
  if (node.type === 'leaf') return { node, updated: false }
  if (node.id === branchId) {
    if (sizes.length !== node.nodes.length) return { node, updated: false }
    const clamped = sizes.map((size) => (Number.isFinite(size) && size > 0 ? size : 1))
    const nextSizes = normalizeSizes(clamped, node.nodes.length)
    return {
      node: { ...node, sizes: nextSizes },
      updated: true,
    }
  }
  for (let i = 0; i < node.nodes.length; i++) {
    const child = node.nodes[i]
    const result = updateBranchSizesInNode(child, branchId, sizes)
    if (result.updated) {
      return {
        node: {
          ...node,
          nodes: node.nodes.map((item, idx) => (idx === i ? result.node : item)),
        },
        updated: true,
      }
    }
  }
  return { node, updated: false }
}

export function updateBranchSizes(
  state: SplitTreeState,
  branchId: string,
  sizes: readonly number[],
): SplitTreeState {
  const result = updateBranchSizesInNode(state.root, branchId, sizes)
  if (!result.updated) return state
  return { ...state, root: result.node }
}

export function fromLegacySplitLayout(
  legacy: SplitLayoutState,
  ratio?: number,
): SplitTreeState {
  const leftLeaf = createLeaf('leaf-left', [...legacy.panes.left.tabKeys], legacy.panes.left.activeKey)
  if (!legacy.splitOpen) {
    return {
      root: leftLeaf,
      focusedLeafId: leftLeaf.id,
    }
  }

  const rightLeaf = createLeaf('leaf-right', [...legacy.panes.right.tabKeys], legacy.panes.right.activeKey)
  const clampedRatio = typeof ratio === 'number' && Number.isFinite(ratio)
    ? Math.max(0.1, Math.min(0.9, ratio))
    : 0.5
  const leftPct = clampedRatio * 100
  const sizes = normalizeSizes([leftPct, 100 - leftPct], 2)

  return {
    root: {
      type: 'branch',
      id: 'branch-root',
      direction: 'horizontal',
      sizes,
      nodes: [leftLeaf, rightLeaf],
    },
    focusedLeafId: legacy.focusedPane === 'right' ? rightLeaf.id : leftLeaf.id,
  }
}

function toSessionTreeNode(
  node: SplitNode,
  tabsByKey: ReadonlyMap<string, SessionTab>,
): SessionTreeNode | null {
  if (node.type === 'leaf') {
    const paths = node.tabKeys.flatMap((key) => {
      const tab = tabsByKey.get(key)
      return tab ? [tab.path] : []
    })
    if (paths.length === 0) return null
    const activeTab = node.activeKey ? tabsByKey.get(node.activeKey) : undefined
    const activePath = activeTab && paths.includes(activeTab.path)
      ? activeTab.path
      : paths[paths.length - 1]
    return {
      type: 'leaf',
      id: node.id,
      paths,
      activePath,
    }
  }

  const keptNodes: SessionTreeNode[] = []
  const keptSizes: number[] = []
  for (let i = 0; i < node.nodes.length; i++) {
    const converted = toSessionTreeNode(node.nodes[i], tabsByKey)
    if (!converted) continue
    keptNodes.push(converted)
    keptSizes.push(node.sizes[i] ?? 100 / node.nodes.length)
  }

  if (keptNodes.length === 0) return null
  if (keptNodes.length === 1) return keptNodes[0]

  return {
    type: 'branch',
    id: node.id,
    direction: node.direction,
    sizes: normalizeSizes(keptSizes, keptNodes.length),
    nodes: keptNodes,
  }
}

function findSessionLeafId(node: SessionTreeNode, leafId: string): boolean {
  if (node.type === 'leaf') return node.id === leafId
  return node.nodes.some((child) => findSessionLeafId(child, leafId))
}

function firstSessionLeafId(node: SessionTreeNode): string | null {
  if (node.type === 'leaf') return node.id
  for (const child of node.nodes) {
    const id = firstSessionLeafId(child)
    if (id) return id
  }
  return null
}

export function toSessionTree(
  state: SplitTreeState,
  tabs: readonly SessionTab[],
): WorkspaceSessionTree {
  const tabsByKey = new Map(tabs.map((tab) => [tab.key, tab]))
  const converted = toSessionTreeNode(state.root, tabsByKey)
  const fallbackId = collectFirstLeafId(state.root) ?? state.focusedLeafId
  const root: SessionTreeNode = converted ?? {
    type: 'leaf',
    id: fallbackId,
    paths: [],
    activePath: null,
  }
  const focusedPane = findSessionLeafId(root, state.focusedLeafId)
    ? state.focusedLeafId
    : (firstSessionLeafId(root) ?? root.id)
  return {
    root,
    focusedPane,
  }
}

function restoreSessionTreeNode(
  node: SessionTreeNode,
  tabsByPath: ReadonlyMap<string, SessionTab>,
  pathKey: (path: string) => string,
  assignedKeys: Set<string>,
  usedIds: Set<string>,
): SplitNode | null {
  const ensureId = (rawId: string, prefix: string): string => {
    const trimmed = typeof rawId === 'string' && rawId.length > 0 ? rawId : ''
    if (trimmed && !usedIds.has(trimmed)) {
      usedIds.add(trimmed)
      return trimmed
    }
    const generated = createUniqueId(prefix, usedIds)
    usedIds.add(generated)
    return generated
  }

  if (node.type === 'leaf') {
    const leafTabs = (Array.isArray(node.paths) ? node.paths : []).flatMap((path) => {
      const tab = tabsByPath.get(pathKey(path))
      if (!tab || assignedKeys.has(tab.key)) return []
      assignedKeys.add(tab.key)
      return [tab]
    })
    if (leafTabs.length === 0) return null
    const activeTab = node.activePath ? tabsByPath.get(pathKey(node.activePath)) : undefined
    const activeKey = activeTab && leafTabs.some((tab) => tab.key === activeTab.key)
      ? activeTab.key
      : leafTabs[leafTabs.length - 1].key
    return {
      type: 'leaf',
      id: ensureId(node.id, 'leaf'),
      tabKeys: leafTabs.map((tab) => tab.key),
      activeKey,
    }
  }

  if (node.type !== 'branch' || !Array.isArray(node.nodes)) return null
  const direction: SplitDirection = node.direction === 'vertical' ? 'vertical' : 'horizontal'
  const keptNodes: SplitNode[] = []
  const keptSizes: number[] = []

  for (let i = 0; i < node.nodes.length; i++) {
    const restored = restoreSessionTreeNode(node.nodes[i], tabsByPath, pathKey, assignedKeys, usedIds)
    if (!restored) continue
    keptNodes.push(restored)
    const size = Array.isArray(node.sizes) ? node.sizes[i] : undefined
    keptSizes.push(typeof size === 'number' && Number.isFinite(size) && size > 0 ? size : 100 / node.nodes.length)
  }

  if (keptNodes.length === 0) return null
  if (keptNodes.length === 1) return keptNodes[0]

  return {
    type: 'branch',
    id: ensureId(node.id, 'branch'),
    direction,
    sizes: normalizeSizes(keptSizes, keptNodes.length),
    nodes: keptNodes,
  }
}

export function fromSessionTree(
  session: WorkspaceSessionTree | WorkspaceSession,
  tabs: readonly SessionTab[],
  pathKey: (path: string) => string,
): SplitTreeState {
  const tabsByPath = new Map(tabs.map((tab) => [pathKey(tab.path), tab]))
  const assignedKeys = new Set<string>()
  const usedIds = new Set<string>()

  if ('root' in session && session.root) {
    const restored = restoreSessionTreeNode(session.root, tabsByPath, pathKey, assignedKeys, usedIds)
    const fallbackId = createUniqueId('leaf', usedIds)
    const root = restored ?? createLeaf(fallbackId)
    const rawFocused = (session as WorkspaceSessionTree).focusedPane
    const focusedLeafId =
      typeof rawFocused === 'string' && findLeafInNode(root, rawFocused)
        ? rawFocused
        : (collectFirstLeafId(root) ?? root.id)
    return { root, focusedLeafId }
  }

  const legacy = session as WorkspaceSession
  const restoreLegacyPane = (paneId: 'left' | 'right', leafId: string): LeafNode => {
    const paneSession = legacy.panes?.[paneId]
    const paneTabs = (paneSession?.paths ?? []).flatMap((path) => {
      const tab = tabsByPath.get(pathKey(path))
      if (!tab || assignedKeys.has(tab.key)) return []
      assignedKeys.add(tab.key)
      return [tab]
    })
    const activeTab = paneSession?.activePath
      ? tabsByPath.get(pathKey(paneSession.activePath))
      : undefined
    const activeKey = activeTab && paneTabs.some((tab) => tab.key === activeTab.key)
      ? activeTab.key
      : (paneTabs[paneTabs.length - 1]?.key ?? null)
    return createLeaf(leafId, paneTabs.map((tab) => tab.key), activeKey)
  }

  const leftLeaf = restoreLegacyPane('left', 'leaf-left')
  const rightLeaf = restoreLegacyPane('right', 'leaf-right')
  const hasLeft = leftLeaf.tabKeys.length > 0
  const hasRight = rightLeaf.tabKeys.length > 0

  if (!legacy.splitOpen || !hasLeft || !hasRight) {
    const mergedKeys = [...leftLeaf.tabKeys, ...rightLeaf.tabKeys]
    const mergedActive = (hasLeft ? leftLeaf.activeKey : rightLeaf.activeKey)
      ?? mergedKeys[mergedKeys.length - 1]
      ?? null
    return {
      root: createLeaf('leaf-left', mergedKeys, mergedActive),
      focusedLeafId: 'leaf-left',
    }
  }

  const ratio = typeof legacy.splitRatio === 'number' && Number.isFinite(legacy.splitRatio)
    ? Math.max(0.1, Math.min(0.9, legacy.splitRatio))
    : 0.5
  const leftPct = ratio * 100

  return {
    root: {
      type: 'branch',
      id: 'branch-root',
      direction: 'horizontal',
      sizes: normalizeSizes([leftPct, 100 - leftPct], 2),
      nodes: [leftLeaf, rightLeaf],
    },
    focusedLeafId: legacy.focusedPane === 'right' ? rightLeaf.id : leftLeaf.id,
  }
}
