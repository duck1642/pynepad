import type { GraphSubgraph } from './types'

export const HOVER_FADE_MS = 180
export const POINT_GREYOUT_TARGET = 0.16
export const LINK_GREYOUT_TARGET = 0.06
export const DRAG_WAKE_ALPHA = 0.32

export interface HoverHighlightSelection {
  neighbors: Set<number>
  highlightedPoints: number[]
  highlightedLinks: number[]
}

export function computeHoverHighlights(
  subgraph: GraphSubgraph,
  index: number,
): HoverHighlightSelection {
  const neighbors = new Set<number>()
  const highlightedPoints: number[] = [index]
  const start = subgraph.adjOffsets[index]
  const end = subgraph.adjOffsets[index + 1]
  for (let i = start; i < end; i++) {
    const nb = subgraph.adjTargets[i]
    if (!neighbors.has(nb)) {
      neighbors.add(nb)
      highlightedPoints.push(nb)
    }
  }

  const highlightedLinks: number[] = []
  const lStart = subgraph.edgeAdjOffsets[index]
  const lEnd = subgraph.edgeAdjOffsets[index + 1]
  for (let i = lStart; i < lEnd; i++) {
    highlightedLinks.push(subgraph.edgeAdjLinks[i])
  }

  return { neighbors, highlightedPoints, highlightedLinks }
}

export function computeGreyoutOpacities(hoverBlend: number): {
  pointGreyoutOpacity: number
  linkGreyoutOpacity: number
} {
  return {
    pointGreyoutOpacity: 1 - (1 - POINT_GREYOUT_TARGET) * hoverBlend,
    linkGreyoutOpacity: 1 - (1 - LINK_GREYOUT_TARGET) * hoverBlend,
  }
}

export function advanceHoverBlend(
  current: number,
  target: number,
  dtMs: number,
): { blend: number; settled: boolean } {
  const dt = Math.min(64, Math.max(0, dtMs))
  if (Math.abs(target - current) <= 0.005) {
    return { blend: target, settled: true }
  }
  // Ease-out exponential convergence (~180 ms perceived settle).
  const step = 1 - Math.exp((-dt * 4.2) / HOVER_FADE_MS)
  const next = current + (target - current) * step
  if (Math.abs(target - next) <= 0.005) {
    return { blend: target, settled: true }
  }
  return { blend: next, settled: false }
}

export function writeDragPositionToCache(
  draggedIndex: number | undefined,
  appliedDragSpacePos: [number, number] | null,
  positionsCache: Float32Array | null,
): void {
  if (draggedIndex === undefined || !appliedDragSpacePos || !positionsCache) return
  const offset = draggedIndex * 2
  if (offset + 1 >= positionsCache.length) return
  positionsCache[offset] = appliedDragSpacePos[0]
  positionsCache[offset + 1] = appliedDragSpacePos[1]
}

export function extractDragScreenCoords(
  event: unknown,
): [number, number] | null {
  if (!event || typeof event !== 'object') return null
  const rawEvent = event as { offsetX?: number; offsetY?: number; x?: number; y?: number }
  const sx = rawEvent.offsetX ?? rawEvent.x
  const sy = rawEvent.offsetY ?? rawEvent.y
  if (typeof sx === 'number' && typeof sy === 'number' && Number.isFinite(sx) && Number.isFinite(sy)) {
    return [sx, sy]
  }
  return null
}

export function isPointerDragThresholdExceeded(
  startX: number,
  startY: number,
  clientX: number,
  clientY: number,
): boolean {
  return Math.hypot(clientX - startX, clientY - startY) > 5
}
