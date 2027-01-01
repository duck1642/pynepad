import type { GraphSnapshot, GraphSubgraph, SubgraphOptions } from './types'

const PYNG_MAGIC = [0x50, 0x59, 0x4e, 0x47] as const // "PYNG"
const PYNL_MAGIC = [0x50, 0x59, 0x4e, 0x4c] as const // "PYNL"
const FORMAT_VERSION_V1 = 1
const FORMAT_VERSION_V2 = 2
const EMPTY_TAGS: string[] = []
const MAX_ARRAY_BYTES = 256 * 1024 * 1024
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5))
const DEFAULT_CENTER = 2048

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1
const utf8Decoder = new TextDecoder('utf-8', { fatal: true })
const utf8Encoder = new TextEncoder()

export function normalizeGraphPath(raw: string): string {
  return raw.trim().replace(/\\/g, '/').replace(/^(?:\.\/|\/)+/, '')
}

export function noteLabelFromPath(raw: string): string {
  const normalized = normalizeGraphPath(raw)
  const slash = normalized.lastIndexOf('/')
  const base = slash >= 0 ? normalized.slice(slash + 1) : normalized
  return base.toLowerCase().endsWith('.md') ? base.slice(0, -3) : base
}

function readUint32ArrayLE(view: DataView, buffer: ArrayBuffer, byteOffset: number, count: number): Uint32Array {
  if (count === 0) return new Uint32Array(0)
  if (IS_LITTLE_ENDIAN && (byteOffset & 3) === 0) {
    return new Uint32Array(buffer.slice(byteOffset, byteOffset + count * 4))
  }
  const out = new Uint32Array(count)
  for (let i = 0; i < count; i++) {
    out[i] = view.getUint32(byteOffset + i * 4, true)
  }
  return out
}

function readFloat32ArrayLE(view: DataView, buffer: ArrayBuffer, byteOffset: number, count: number): Float32Array {
  if (count === 0) return new Float32Array(0)
  if (IS_LITTLE_ENDIAN && (byteOffset & 3) === 0) {
    return new Float32Array(buffer.slice(byteOffset, byteOffset + count * 4))
  }
  const out = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    out[i] = view.getFloat32(byteOffset + i * 4, true)
  }
  return out
}

function hasMagic(bytes: Uint8Array, magic: readonly number[]): boolean {
  if (bytes.byteLength < magic.length) return false
  for (let i = 0; i < magic.length; i++) {
    if (bytes[i] !== magic[i]) return false
  }
  return true
}

export function buildCsrAdjacency(
  nodeCount: number,
  edges: Uint32Array,
): { adjOffsets: Uint32Array; adjTargets: Uint32Array } {
  const counts = new Uint32Array(nodeCount)
  const pairCount = edges.length >>> 1
  for (let e = 0; e < pairCount; e++) {
    const src = edges[e * 2]
    const dst = edges[e * 2 + 1]
    if (src === dst || src >= nodeCount || dst >= nodeCount) continue
    counts[src] += 1
    counts[dst] += 1
  }

  const adjOffsets = new Uint32Array(nodeCount + 1)
  for (let i = 0; i < nodeCount; i++) {
    adjOffsets[i + 1] = adjOffsets[i] + counts[i]
  }

  const adjTargets = new Uint32Array(adjOffsets[nodeCount])
  const cursor = adjOffsets.slice(0, nodeCount)
  for (let e = 0; e < pairCount; e++) {
    const src = edges[e * 2]
    const dst = edges[e * 2 + 1]
    if (src === dst || src >= nodeCount || dst >= nodeCount) continue
    adjTargets[cursor[src]++] = dst
    adjTargets[cursor[dst]++] = src
  }

  return { adjOffsets, adjTargets }
}

export function buildEdgeCsr(
  nodeCount: number,
  links: Uint32Array,
): { edgeAdjOffsets: Uint32Array; edgeAdjLinks: Uint32Array } {
  const counts = new Uint32Array(nodeCount)
  const edgeCount = links.length >>> 1
  for (let e = 0; e < edgeCount; e++) {
    const src = links[e * 2]
    const dst = links[e * 2 + 1]
    if (src >= nodeCount || dst >= nodeCount) continue
    counts[src] += 1
    if (dst !== src) counts[dst] += 1
  }

  const edgeAdjOffsets = new Uint32Array(nodeCount + 1)
  for (let i = 0; i < nodeCount; i++) {
    edgeAdjOffsets[i + 1] = edgeAdjOffsets[i] + counts[i]
  }

  const edgeAdjLinks = new Uint32Array(edgeAdjOffsets[nodeCount])
  const cursor = edgeAdjOffsets.slice(0, nodeCount)
  for (let e = 0; e < edgeCount; e++) {
    const src = links[e * 2]
    const dst = links[e * 2 + 1]
    if (src >= nodeCount || dst >= nodeCount) continue
    edgeAdjLinks[cursor[src]++] = e
    if (dst !== src) edgeAdjLinks[cursor[dst]++] = e
  }

  return { edgeAdjOffsets, edgeAdjLinks }
}

export function parseGraphBinary(buffer: ArrayBuffer): GraphSnapshot {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 20) {
    throw new Error('Invalid graph payload: buffer too short.')
  }
  const bytes = new Uint8Array(buffer)
  if (!hasMagic(bytes, PYNG_MAGIC)) {
    throw new Error('Invalid graph payload: unexpected magic header.')
  }

  const view = new DataView(buffer)
  const version = view.getUint32(4, true)
  if (version !== FORMAT_VERSION_V1 && version !== FORMAT_VERSION_V2) {
    throw new Error(`Unsupported graph payload version: ${version}.`)
  }

  const nodeCount = view.getUint32(8, true)
  const edgeCount = view.getUint32(12, true)
  const metaLen = view.getUint32(16, true)

  const edgesBytes = edgeCount * 8
  const degreesBytes = nodeCount * 4
  const existingBytes = nodeCount
  if (edgesBytes > MAX_ARRAY_BYTES || degreesBytes > MAX_ARRAY_BYTES || metaLen > MAX_ARRAY_BYTES) {
    throw new Error('Invalid graph payload: declared section size exceeds limit.')
  }

  const edgesOffset = 20
  const degreesOffset = edgesOffset + edgesBytes
  const existingOffset = degreesOffset + degreesBytes
  const metaOffset = (existingOffset + existingBytes + 3) & ~3
  const expectedTotal = metaOffset + metaLen

  if (!Number.isSafeInteger(expectedTotal) || expectedTotal > buffer.byteLength) {
    throw new Error('Invalid graph payload: truncated body.')
  }

  const edges = readUint32ArrayLE(view, buffer, edgesOffset, edgeCount * 2)
  const degrees = readUint32ArrayLE(view, buffer, degreesOffset, nodeCount)
  const existing = bytes.slice(existingOffset, existingOffset + nodeCount)

  let parsedMeta: unknown
  try {
    const metaJson = utf8Decoder.decode(bytes.subarray(metaOffset, metaOffset + metaLen))
    parsedMeta = JSON.parse(metaJson)
  } catch {
    throw new Error('Invalid graph payload: malformed metadata JSON.')
  }

  let rawPaths: unknown
  let nodeTags: string[][] = new Array<string[]>(nodeCount).fill(EMPTY_TAGS)

  if (version === FORMAT_VERSION_V1) {
    if (!Array.isArray(parsedMeta) || parsedMeta.length !== nodeCount) {
      throw new Error('Invalid graph payload: metadata length mismatch.')
    }
    rawPaths = parsedMeta
  } else {
    if (!parsedMeta || typeof parsedMeta !== 'object' || Array.isArray(parsedMeta)) {
      throw new Error('Invalid graph payload: v2 metadata must be an object.')
    }
    const metaObj = parsedMeta as { paths?: unknown; tags?: unknown; node_tags?: unknown }
    if (!Array.isArray(metaObj.paths) || metaObj.paths.length !== nodeCount) {
      throw new Error('Invalid graph payload: metadata length mismatch.')
    }
    if (!Array.isArray(metaObj.tags) || !metaObj.tags.every((t) => typeof t === 'string')) {
      throw new Error('Invalid graph payload: v2 tags must be an array of strings.')
    }
    if (!Array.isArray(metaObj.node_tags) || metaObj.node_tags.length !== nodeCount) {
      throw new Error('Invalid graph payload: v2 node_tags length mismatch.')
    }
    const tagDict = metaObj.tags.map((t) => t.toLowerCase())
    nodeTags = new Array<string[]>(nodeCount)
    for (let i = 0; i < nodeCount; i++) {
      const ids = metaObj.node_tags[i]
      if (!Array.isArray(ids)) {
        throw new Error(`Invalid graph payload: node_tags[${i}] must be an array.`)
      }
      if (ids.length === 0) {
        nodeTags[i] = EMPTY_TAGS
        continue
      }
      const resolved = new Array<string>(ids.length)
      for (let j = 0; j < ids.length; j++) {
        const tagId = ids[j]
        if (typeof tagId !== 'number' || !Number.isInteger(tagId) || tagId < 0 || tagId >= tagDict.length) {
          throw new Error(`Invalid graph payload: tag index ${String(tagId)} out of bounds.`)
        }
        resolved[j] = tagDict[tagId]
      }
      nodeTags[i] = resolved
    }
    rawPaths = metaObj.paths
  }

  const pathsList = rawPaths as unknown[]
  const paths = new Array<string>(nodeCount)
  const labels = new Array<string>(nodeCount)
  const pathToIndex = new Map<string, number>()

  for (let i = 0; i < nodeCount; i++) {
    const entry = pathsList[i]
    if (typeof entry !== 'string') {
      throw new Error(`Invalid graph payload: path at index ${i} is not a string.`)
    }
    const normalized = normalizeGraphPath(entry)
    paths[i] = normalized
    labels[i] = noteLabelFromPath(normalized)
    pathToIndex.set(normalized.toLowerCase(), i)
  }

  // Validate edge indices strictly so downstream typed arrays stay in bounds.
  for (let i = 0; i < edges.length; i++) {
    if (edges[i] >= nodeCount) {
      throw new Error(`Invalid graph payload: edge index ${edges[i]} out of bounds for ${nodeCount} nodes.`)
    }
  }

  const { adjOffsets, adjTargets } = buildCsrAdjacency(nodeCount, edges)

  return {
    nodeCount,
    edgeCount,
    edges,
    degrees,
    existing,
    paths,
    labels,
    tags: nodeTags,
    pathToIndex,
    adjOffsets,
    adjTargets,
  }
}

export function encodeLayoutBinary(paths: string[], positions: Float32Array): ArrayBuffer {
  const count = paths.length
  if (positions.length < count * 2) {
    throw new Error('Layout positions array is shorter than paths * 2.')
  }
  const metaBytes = utf8Encoder.encode(JSON.stringify(paths))
  const posBytes = count * 8
  const totalBytes = 16 + posBytes + metaBytes.byteLength
  const buffer = new ArrayBuffer(totalBytes)
  const bytes = new Uint8Array(buffer)
  const view = new DataView(buffer)

  for (let i = 0; i < PYNL_MAGIC.length; i++) {
    bytes[i] = PYNL_MAGIC[i]
  }
  view.setUint32(4, FORMAT_VERSION_V1, true)
  view.setUint32(8, count, true)
  view.setUint32(12, metaBytes.byteLength, true)

  if (IS_LITTLE_ENDIAN) {
    const posView = new Float32Array(buffer, 16, count * 2)
    for (let i = 0; i < count * 2; i++) {
      const value = positions[i]
      posView[i] = Number.isFinite(value) ? value : DEFAULT_CENTER
    }
  } else {
    for (let i = 0; i < count * 2; i++) {
      const value = positions[i]
      view.setFloat32(16 + i * 4, Number.isFinite(value) ? value : DEFAULT_CENTER, true)
    }
  }

  bytes.set(metaBytes, 16 + posBytes)
  return buffer
}

export function decodeLayoutBinary(buffer: ArrayBuffer): Map<string, [number, number]> | null {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 16) return null
  const bytes = new Uint8Array(buffer)
  if (!hasMagic(bytes, PYNL_MAGIC)) return null

  const view = new DataView(buffer)
  const version = view.getUint32(4, true)
  if (version !== FORMAT_VERSION_V1) return null

  const count = view.getUint32(8, true)
  const metaLen = view.getUint32(12, true)
  const posBytes = count * 8
  if (posBytes > MAX_ARRAY_BYTES || metaLen > MAX_ARRAY_BYTES) return null

  const metaOffset = 16 + posBytes
  const totalBytes = metaOffset + metaLen
  if (!Number.isSafeInteger(totalBytes) || totalBytes > buffer.byteLength) return null

  let parsedMeta: unknown
  try {
    const metaJson = utf8Decoder.decode(bytes.subarray(metaOffset, metaOffset + metaLen))
    parsedMeta = JSON.parse(metaJson)
  } catch {
    return null
  }
  if (!Array.isArray(parsedMeta) || parsedMeta.length !== count) return null

  const positions = readFloat32ArrayLE(view, buffer, 16, count * 2)
  const map = new Map<string, [number, number]>()
  for (let i = 0; i < count; i++) {
    const entry = parsedMeta[i]
    if (typeof entry !== 'string') continue
    const x = positions[i * 2]
    const y = positions[i * 2 + 1]
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    map.set(normalizeGraphPath(entry).toLowerCase(), [x, y])
  }
  return map
}

function emptySubgraph(): GraphSubgraph {
  return {
    nodeCount: 0,
    edgeCount: 0,
    links: new Uint32Array(0),
    degrees: new Uint32Array(0),
    existing: new Uint8Array(0),
    paths: [],
    labels: [],
    tags: [],
    nodeIds: new Uint32Array(0),
    adjOffsets: new Uint32Array(1),
    adjTargets: new Uint32Array(0),
    edgeAdjOffsets: new Uint32Array(1),
    edgeAdjLinks: new Uint32Array(0),
    activeIndex: -1,
  }
}

export interface ParsedGraphToken {
  sign: 'include' | 'exclude'
  raw: string
  kind: 'text' | 'path' | 'name' | 'tag' | 'orphan' | 'unresolved'
  value: string
}

export function parseGraphQuery(raw: string): ParsedGraphToken[] {
  const trimmed = raw.trim()
  if (!trimmed) return []
  const tokens: ParsedGraphToken[] = []
  for (const part of trimmed.split(/\s+/)) {
    if (!part) continue
    let sign: 'include' | 'exclude' = 'include'
    let body = part
    if (body.startsWith('-')) {
      sign = 'exclude'
      body = body.slice(1)
    } else if (body.startsWith('+')) {
      sign = 'include'
      body = body.slice(1)
    }
    if (!body) continue
    const lower = body.toLowerCase()
    if (lower === 'orphans' || lower === 'orphan' || lower === 'is:orphan') {
      tokens.push({ sign, raw: part, kind: 'orphan', value: '' })
    } else if (lower === 'unresolved' || lower === 'is:unresolved') {
      tokens.push({ sign, raw: part, kind: 'unresolved', value: '' })
    } else if (lower.startsWith('path:')) {
      const value = lower.slice(5)
      if (value) tokens.push({ sign, raw: part, kind: 'path', value })
    } else if (lower.startsWith('name:')) {
      const value = lower.slice(5)
      if (value) tokens.push({ sign, raw: part, kind: 'name', value })
    } else if (lower.startsWith('tag:')) {
      const value = lower.slice(4).replace(/^#+/, '')
      if (value) tokens.push({ sign, raw: part, kind: 'tag', value })
    } else if (lower.startsWith('#')) {
      const value = lower.slice(1)
      if (value) tokens.push({ sign, raw: part, kind: 'tag', value })
    } else {
      tokens.push({ sign, raw: part, kind: 'text', value: lower })
    }
  }
  return tokens
}

export function matchesGraphToken(
  token: ParsedGraphToken,
  pathLower: string,
  labelLower: string,
  isExisting: boolean,
  isOrphan: boolean,
  nodeTags: readonly string[] = EMPTY_TAGS,
): boolean {
  switch (token.kind) {
    case 'orphan':
      return isOrphan
    case 'unresolved':
      return !isExisting
    case 'path':
      return pathLower.includes(token.value)
    case 'name':
      return labelLower.includes(token.value)
    case 'tag':
      return nodeTags.some((tag) => tag === token.value || tag.startsWith(`${token.value}/`))
    default:
      return pathLower.includes(token.value) || labelLower.includes(token.value)
  }
}

export function matchesGraphColorQuery(
  query: string,
  path: string,
  label: string,
  isExisting: boolean,
  degree: number,
  nodeTags: readonly string[] = EMPTY_TAGS,
): boolean {
  const tokens = parseGraphQuery(query)
  if (tokens.length === 0) return false
  const pathLower = path.toLowerCase()
  const labelLower = label.toLowerCase()
  const isOrphan = degree === 0
  for (const tok of tokens) {
    const matched = matchesGraphToken(tok, pathLower, labelLower, isExisting, isOrphan, nodeTags)
    if (tok.sign === 'exclude' && matched) return false
    if (tok.sign === 'include' && !matched) return false
  }
  return true
}

export function buildSubgraph(snapshot: GraphSnapshot, options: SubgraphOptions): GraphSubgraph {
  const { scope, activePath, filters } = options
  const N = snapshot.nodeCount
  if (N === 0) return emptySubgraph()

  const activeKey = activePath ? normalizeGraphPath(activePath).toLowerCase() : null
  const anchorSnapshotIdx = activeKey ? (snapshot.pathToIndex.get(activeKey) ?? -1) : -1

  if (scope === 'local' && anchorSnapshotIdx < 0) {
    return emptySubgraph()
  }

  const candidate = new Uint8Array(N)
  if (scope === 'local') {
    const maxDepth = Math.max(1, Math.min(3, Math.round(options.depth)))
    const dist = new Int32Array(N)
    dist.fill(-1)
    const queue = new Uint32Array(N)
    let head = 0
    let tail = 0
    dist[anchorSnapshotIdx] = 0
    candidate[anchorSnapshotIdx] = 1
    queue[tail++] = anchorSnapshotIdx

    while (head < tail) {
      const u = queue[head++]
      const nextDist = dist[u] + 1
      if (nextDist > maxDepth) continue
      const start = snapshot.adjOffsets[u]
      const end = snapshot.adjOffsets[u + 1]
      for (let idx = start; idx < end; idx++) {
        const v = snapshot.adjTargets[idx]
        if (dist[v] !== -1) continue
        if (!filters.showUnresolved && snapshot.existing[v] === 0) continue
        dist[v] = nextDist
        candidate[v] = 1
        queue[tail++] = v
      }
    }
  } else {
    candidate.fill(1)
  }

  // Filter unresolved nodes and Danbooru-style +/- query tokens. Keep anchor pinned in local mode.
  const queryTokens = parseGraphQuery(filters.query)
  const staticIncludes = queryTokens.filter((t) => t.sign === 'include' && t.kind !== 'orphan')
  const staticExcludes = queryTokens.filter((t) => t.sign === 'exclude' && t.kind !== 'orphan')
  const requireOrphan = queryTokens.some((t) => t.sign === 'include' && t.kind === 'orphan')
  const excludeOrphan = queryTokens.some((t) => t.sign === 'exclude' && t.kind === 'orphan')

  for (let i = 0; i < N; i++) {
    if (!candidate[i]) continue
    if (scope === 'local' && i === anchorSnapshotIdx) continue
    const isExisting = snapshot.existing[i] === 1
    if (!filters.showUnresolved && !isExisting) {
      candidate[i] = 0
      continue
    }
    if (staticIncludes.length > 0 || staticExcludes.length > 0) {
      const pathLower = snapshot.paths[i].toLowerCase()
      const labelLower = snapshot.labels[i].toLowerCase()
      const nodeTags = snapshot.tags[i] ?? EMPTY_TAGS
      if (staticExcludes.some((tok) => matchesGraphToken(tok, pathLower, labelLower, isExisting, false, nodeTags))) {
        candidate[i] = 0
        continue
      }
      if (staticIncludes.some((tok) => !matchesGraphToken(tok, pathLower, labelLower, isExisting, false, nodeTags))) {
        candidate[i] = 0
        continue
      }
    }
  }

  // Filter orphans against surviving edges.
  if (!filters.showOrphans || requireOrphan || excludeOrphan) {
    const connected = new Uint8Array(N)
    const E = snapshot.edgeCount
    for (let e = 0; e < E; e++) {
      const src = snapshot.edges[e * 2]
      const dst = snapshot.edges[e * 2 + 1]
      if (candidate[src] && candidate[dst] && src !== dst) {
        connected[src] = 1
        connected[dst] = 1
      }
    }
    for (let i = 0; i < N; i++) {
      if (!candidate[i]) continue
      if (scope === 'local' && i === anchorSnapshotIdx) continue
      const isOrphan = connected[i] === 0
      if ((!filters.showOrphans || excludeOrphan) && isOrphan) candidate[i] = 0
      else if (requireOrphan && !isOrphan) candidate[i] = 0
    }
  }

  // Dense remap surviving nodes 0..K-1.
  const remap = new Int32Array(N)
  remap.fill(-1)
  const paths: string[] = []
  const labels: string[] = []
  const tags: string[][] = []
  const nodeIdsList: number[] = []
  for (let i = 0; i < N; i++) {
    if (!candidate[i]) continue
    remap[i] = nodeIdsList.length
    nodeIdsList.push(i)
    paths.push(snapshot.paths[i])
    labels.push(snapshot.labels[i])
    tags.push(snapshot.tags[i] ?? EMPTY_TAGS)
  }

  const K = nodeIdsList.length
  if (K === 0) return emptySubgraph()

  const nodeIds = new Uint32Array(nodeIdsList)
  const existing = new Uint8Array(K)
  for (let k = 0; k < K; k++) {
    existing[k] = snapshot.existing[nodeIds[k]]
  }

  // Collect dense links and compute subgraph degrees.
  const edgeBuf: number[] = []
  const degrees = new Uint32Array(K)
  const E = snapshot.edgeCount
  for (let e = 0; e < E; e++) {
    const src = remap[snapshot.edges[e * 2]]
    const dst = remap[snapshot.edges[e * 2 + 1]]
    if (src < 0 || dst < 0) continue
    edgeBuf.push(src, dst)
    if (src !== dst) {
      degrees[src] += 1
      degrees[dst] += 1
    }
  }

  const links = new Uint32Array(edgeBuf)
  const { adjOffsets, adjTargets } = buildCsrAdjacency(K, links)
  const { edgeAdjOffsets, edgeAdjLinks } = buildEdgeCsr(K, links)
  const activeIndex = anchorSnapshotIdx >= 0 ? remap[anchorSnapshotIdx] : -1

  return {
    nodeCount: K,
    edgeCount: links.length >>> 1,
    links,
    degrees,
    existing,
    paths,
    labels,
    tags,
    nodeIds,
    adjOffsets,
    adjTargets,
    edgeAdjOffsets,
    edgeAdjLinks,
    activeIndex,
  }
}

function hashString(value: string): number {
  let h = 2166136261
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

export function computeInitialPositions(
  subgraph: GraphSubgraph,
  cache: Map<string, [number, number]> | null | undefined,
  center: number = DEFAULT_CENTER,
): Float32Array {
  const K = subgraph.nodeCount
  const positions = new Float32Array(K * 2)
  if (K === 0) return positions

  const placed = new Uint8Array(K)
  let cachedCount = 0
  let sumX = 0
  let sumY = 0

  // Pass 1: reuse cached positions by path.
  if (cache && cache.size > 0) {
    for (let i = 0; i < K; i++) {
      const path = subgraph.paths[i]
      const hit = cache.get(path.toLowerCase()) ?? cache.get(path)
      if (!hit) continue
      const [x, y] = hit
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue
      positions[i * 2] = x
      positions[i * 2 + 1] = y
      placed[i] = 1
      cachedCount += 1
      sumX += x
      sumY += y
    }
  }

  const originX = cachedCount > 0 ? sumX / cachedCount : center
  const originY = cachedCount > 0 ? sumY / cachedCount : center

  // Pass 2: seed uncached nodes near the mean position of their cached neighbors.
  if (cachedCount > 0) {
    for (let i = 0; i < K; i++) {
      if (placed[i]) continue
      const start = subgraph.adjOffsets[i]
      const end = subgraph.adjOffsets[i + 1]
      let nx = 0
      let ny = 0
      let nCount = 0
      for (let idx = start; idx < end; idx++) {
        const nb = subgraph.adjTargets[idx]
        if (!placed[nb]) continue
        nx += positions[nb * 2]
        ny += positions[nb * 2 + 1]
        nCount += 1
      }
      if (nCount > 0) {
        const h = hashString(subgraph.paths[i])
        const angle = ((h & 0xffff) / 0xffff) * Math.PI * 2
        const jitter = 6 + ((h >>> 16) / 0xffff) * 18
        positions[i * 2] = nx / nCount + Math.cos(angle) * jitter
        positions[i * 2 + 1] = ny / nCount + Math.sin(angle) * jitter
        placed[i] = 1
      }
    }
  }

  // Pass 3: place remaining nodes right near the connected cluster's outer rim
  // (falling back to all placed nodes), with a hash-based angle offset so a
  // single newly added node does not always spawn strictly on the +x axis.
  let maxClusterDist = 0
  let maxPlacedDist = 0
  if (cachedCount > 0) {
    for (let i = 0; i < K; i++) {
      if (!placed[i]) continue
      const d = Math.hypot(positions[i * 2] - originX, positions[i * 2 + 1] - originY)
      if (d > maxPlacedDist) maxPlacedDist = d
      if (subgraph.degrees[i] > 0 && d > maxClusterDist) maxClusterDist = d
    }
  }
  const refRadius = maxClusterDist > 0 ? maxClusterDist : maxPlacedDist
  const baseRadius = cachedCount > 0 ? Math.max(36, refRadius > 0 ? refRadius * 1.02 : Math.sqrt(K) * 14) : 0
  const spacing = K > 400 ? 14 : 18
  let spiralIdx = 0
  for (let i = 0; i < K; i++) {
    if (placed[i]) continue
    const r = baseRadius + spacing * Math.sqrt(spiralIdx)
    const h = hashString(subgraph.paths[i])
    const angleOffset = ((h & 0xffff) / 0xffff) * Math.PI * 2
    const theta = angleOffset + spiralIdx * GOLDEN_ANGLE
    positions[i * 2] = originX + Math.cos(theta) * r
    positions[i * 2 + 1] = originY + Math.sin(theta) * r
    placed[i] = 1
    spiralIdx += 1
  }

  return positions
}
