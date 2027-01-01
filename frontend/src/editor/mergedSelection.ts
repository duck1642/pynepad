import { layer, RectangleMarker, type EditorView, type LayerMarker, type ViewUpdate } from '@codemirror/view'

export interface SelectionRect {
  left: number
  top: number
  right: number
  bottom: number
}

export type SelectionCorner = 'external' | 'internal' | 'flat'

export interface StyledSelectionRect extends SelectionRect {
  topLeft: SelectionCorner
  topRight: SelectionCorner
  bottomLeft: SelectionCorner
  bottomRight: SelectionCorner
}

const CORNER_RADIUS = 3
const X_SNAP_TOLERANCE = 0.75
const Y_SNAP_TOLERANCE = 1.25
const ROW_ADJACENCY_TOLERANCE = 2
const EPS = 0.01

interface Point {
  x: number
  y: number
}

interface GridEdge {
  x0: number
  y0: number
  x1: number
  y1: number
  dir: 0 | 1 | 2 | 3
}

export interface SelectionClipShape {
  left: number
  top: number
  width: number
  height: number
  path: string
}

function formatCoordinate(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2)
}

function uniqueSorted(values: number[], tolerance: number): number[] {
  const sorted = [...values].sort((a, b) => a - b)
  const unique: number[] = []
  for (const value of sorted) {
    if (unique.length === 0 || value - unique[unique.length - 1] > tolerance) unique.push(value)
  }
  return unique
}

function snapIndex(sorted: number[], value: number): number {
  let lo = 0
  let hi = sorted.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (sorted[mid] < value) lo = mid + 1
    else hi = mid
  }
  if (lo > 0 && Math.abs(sorted[lo - 1] - value) <= Math.abs(sorted[lo] - value)) return lo - 1
  return lo
}

function turnPriority(inDirection: number, outDirection: number): number {
  const delta = (outDirection - inDirection + 4) % 4
  if (delta === 1) return 0
  if (delta === 0) return 1
  if (delta === 3) return 2
  return 3
}

function simplifyLoop(points: Point[]): Point[] {
  if (points.length < 4) return points
  const simplified: Point[] = []
  for (let index = 0; index < points.length; index++) {
    const previous = points[(index - 1 + points.length) % points.length]
    const current = points[index]
    const next = points[(index + 1) % points.length]
    const sameX = Math.abs(previous.x - current.x) < EPS && Math.abs(current.x - next.x) < EPS
    const sameY = Math.abs(previous.y - current.y) < EPS && Math.abs(current.y - next.y) < EPS
    if (!sameX && !sameY) simplified.push(current)
  }
  return simplified
}

function roundedLoopPath(points: Point[], radius: number): string {
  if (points.length < 3) return ''
  if (radius <= EPS) {
    return `M${formatCoordinate(points[0].x)} ${formatCoordinate(points[0].y)}`
      + points.slice(1).map(point => `L${formatCoordinate(point.x)} ${formatCoordinate(point.y)}`).join('')
      + 'Z'
  }
  let path = ''
  for (let index = 0; index < points.length; index++) {
    const previous = points[(index - 1 + points.length) % points.length]
    const current = points[index]
    const next = points[(index + 1) % points.length]
    const inX = previous.x - current.x
    const inY = previous.y - current.y
    const outX = next.x - current.x
    const outY = next.y - current.y
    const inLength = Math.hypot(inX, inY)
    const outLength = Math.hypot(outX, outY)
    if (inLength < EPS || outLength < EPS) continue
    const cornerRadius = Math.min(radius, inLength / 2, outLength / 2)
    const startX = current.x + (inX / inLength) * cornerRadius
    const startY = current.y + (inY / inLength) * cornerRadius
    const endX = current.x + (outX / outLength) * cornerRadius
    const endY = current.y + (outY / outLength) * cornerRadius
    path += index === 0
      ? `M${formatCoordinate(startX)} ${formatCoordinate(startY)}`
      : `L${formatCoordinate(startX)} ${formatCoordinate(startY)}`
    path += `Q${formatCoordinate(current.x)} ${formatCoordinate(current.y)} ${formatCoordinate(endX)} ${formatCoordinate(endY)}`
  }
  return path ? `${path}Z` : ''
}

function mergedRectanglesPath(rects: readonly SelectionRect[], radius: number): string {
  if (rects.length === 0) return ''
  const xs = uniqueSorted(rects.flatMap(rect => [rect.left, rect.right]), X_SNAP_TOLERANCE)
  const ys = uniqueSorted(rects.flatMap(rect => [rect.top, rect.bottom]), Y_SNAP_TOLERANCE)
  const width = xs.length - 1
  const height = ys.length - 1
  if (width <= 0 || height <= 0) return ''

  const filled = Array.from({ length: height }, () => new Uint8Array(width))
  for (const rect of rects) {
    const left = snapIndex(xs, rect.left)
    const right = snapIndex(xs, rect.right)
    const top = snapIndex(ys, rect.top)
    const bottom = snapIndex(ys, rect.bottom)
    for (let y = top; y < bottom; y++) {
      for (let x = left; x < right; x++) filled[y][x] = 1
    }
  }

  const outgoing = new Map<string, GridEdge[]>()
  const addEdge = (edge: GridEdge) => {
    const key = `${edge.x0},${edge.y0}`
    const edges = outgoing.get(key) ?? []
    edges.push(edge)
    outgoing.set(key, edges)
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!filled[y][x]) continue
      if (y === 0 || !filled[y - 1][x]) addEdge({ x0: x, y0: y, x1: x + 1, y1: y, dir: 0 })
      if (x === width - 1 || !filled[y][x + 1]) addEdge({ x0: x + 1, y0: y, x1: x + 1, y1: y + 1, dir: 1 })
      if (y === height - 1 || !filled[y + 1][x]) addEdge({ x0: x + 1, y0: y + 1, x1: x, y1: y + 1, dir: 2 })
      if (x === 0 || !filled[y][x - 1]) addEdge({ x0: x, y0: y + 1, x1: x, y1: y, dir: 3 })
    }
  }

  let path = ''
  while (outgoing.size > 0) {
    const startKey = outgoing.keys().next().value
    if (startKey === undefined) break
    const firstEdges = outgoing.get(startKey)!
    let edge = firstEdges.shift()!
    if (firstEdges.length === 0) outgoing.delete(startKey)
    const startX = edge.x0
    const startY = edge.y0
    const points: Point[] = [{ x: xs[startX], y: ys[startY] }]
    let guard = 0
    while (edge.x1 !== startX || edge.y1 !== startY) {
      if (++guard > 10_000) break
      points.push({ x: xs[edge.x1], y: ys[edge.y1] })
      const nextKey = `${edge.x1},${edge.y1}`
      const candidates = outgoing.get(nextKey)
      if (!candidates?.length) break
      let nextIndex = 0
      if (candidates.length > 1) {
        let priority = turnPriority(edge.dir, candidates[0].dir)
        for (let index = 1; index < candidates.length; index++) {
          const candidatePriority = turnPriority(edge.dir, candidates[index].dir)
          if (candidatePriority < priority) {
            priority = candidatePriority
            nextIndex = index
          }
        }
      }
      edge = candidates.splice(nextIndex, 1)[0]
      if (candidates.length === 0) outgoing.delete(nextKey)
    }
    path += roundedLoopPath(simplifyLoop(points), radius)
  }
  return path
}

export function buildSelectionClipShape(rects: readonly StyledSelectionRect[]): SelectionClipShape | null {
  if (rects.length === 0) return null
  const left = Math.min(...rects.map(rect => rect.left))
  const top = Math.min(...rects.map(rect => rect.top))
  const right = Math.max(...rects.map(rect => rect.right))
  const bottom = Math.max(...rects.map(rect => rect.bottom))
  if (right - left <= EPS || bottom - top <= EPS) return null
  const relativeRects = rects.map(rect => ({
    left: rect.left - left,
    top: rect.top - top,
    right: rect.right - left,
    bottom: rect.bottom - top,
  }))
  const isComplex = rects.every(rect =>
    rect.topLeft === 'flat' && rect.topRight === 'flat'
      && rect.bottomLeft === 'flat' && rect.bottomRight === 'flat')
  const path = mergedRectanglesPath(relativeRects, isComplex ? 0 : CORNER_RADIUS)
  return path ? { left, top, width: right - left, height: bottom - top, path } : null
}

function adjacentRows(upper: SelectionRect, lower: SelectionRect): boolean {
  return Math.abs(upper.bottom - lower.top) <= ROW_ADJACENCY_TOLERANCE
}

function square(rect: SelectionRect): StyledSelectionRect {
  return {
    ...rect,
    topLeft: 'flat',
    topRight: 'flat',
    bottomLeft: 'flat',
    bottomRight: 'flat',
  }
}

/**
 * Apply the VS Code selection-overlay corner rules to CodeMirror's measured
 * visual-line rectangles. Disjoint pieces on the same visual line are kept
 * square, because rounding them independently would bridge an unselected gap.
 */
export function styleSelectionRects(rects: readonly SelectionRect[]): StyledSelectionRect[] {
  const valid = rects
    .filter(rect => rect.right - rect.left > EPS && rect.bottom - rect.top > EPS)
    .map(rect => ({ ...rect }))
    .sort((a, b) => a.top - b.top || a.left - b.left || a.bottom - b.bottom)
  if (valid.length === 0) return []

  const rows: SelectionRect[][] = []
  for (const rect of valid) {
    const row = rows[rows.length - 1]
    if (row && Math.abs(row[0].top - rect.top) <= Y_SNAP_TOLERANCE
      && Math.abs(row[0].bottom - rect.bottom) <= Y_SNAP_TOLERANCE) {
      row.push(rect)
    } else {
      rows.push([rect])
    }
  }

  // Bidi text can produce multiple horizontal ranges on one visual line. Keep
  // the whole selection range square in that case instead of rounding across
  // gaps whose filled/unfilled relationship is ambiguous.
  if (rows.some(row => row.length > 1)) return valid.map(square)

  const styled: StyledSelectionRect[] = []
  for (let index = 0; index < rows.length; index++) {
    const rect = rows[index][0]
    const previous = index > 0 && adjacentRows(rows[index - 1][0], rect) ? rows[index - 1][0] : null
    const next = index + 1 < rows.length && adjacentRows(rect, rows[index + 1][0]) ? rows[index + 1][0] : null

    let topLeft: SelectionCorner = 'external'
    let topRight: SelectionCorner = 'external'
    let bottomLeft: SelectionCorner = 'external'
    let bottomRight: SelectionCorner = 'external'

    if (previous) {
      if (Math.abs(rect.left - previous.left) < X_SNAP_TOLERANCE) topLeft = 'flat'
      else if (rect.left > previous.left && rect.left < previous.right) topLeft = 'internal'

      if (Math.abs(rect.right - previous.right) < X_SNAP_TOLERANCE) topRight = 'flat'
      else if (previous.left < rect.right && rect.right < previous.right) topRight = 'internal'
    }

    if (next) {
      if (Math.abs(rect.left - next.left) < X_SNAP_TOLERANCE) bottomLeft = 'flat'
      else if (next.left < rect.left && rect.left < next.right) bottomLeft = 'internal'

      if (Math.abs(rect.right - next.right) < X_SNAP_TOLERANCE) bottomRight = 'flat'
      else if (rect.right < next.right) bottomRight = 'internal'
    }

    styled.push({ ...rect, topLeft, topRight, bottomLeft, bottomRight })
  }
  return styled
}

class MergedSelectionMarker implements LayerMarker {
  private readonly signature: string
  private readonly shape: SelectionClipShape | null

  constructor(rects: readonly StyledSelectionRect[]) {
    this.shape = buildSelectionClipShape(rects)
    this.signature = rects.map(rect => [
      rect.left, rect.top, rect.right, rect.bottom,
      rect.topLeft, rect.topRight, rect.bottomLeft, rect.bottomRight,
    ].join(',')).join(';')
  }

  eq(other: LayerMarker): boolean {
    return other instanceof MergedSelectionMarker && this.signature === other.signature
  }

  draw(): HTMLElement {
    const root = document.createElement('div')
    root.className = 'cm-merged-selection-shape'
    if (!this.shape) return root
    root.style.left = `${this.shape.left}px`
    root.style.top = `${this.shape.top}px`
    root.style.width = `${this.shape.width}px`
    root.style.height = `${this.shape.height}px`
    // The transparent path exposes the editor's real surface at inward corners.
    root.style.clipPath = `path("${this.shape.path}")`
    root.dataset.selectionPath = this.shape.path
    return root
  }
}

function selectionMarker(view: EditorView, range: EditorView['state']['selection']['main']): LayerMarker | null {
  if (range.empty) return null
  const measured = RectangleMarker.forRange(view, 'cm-merged-selection-measure', range)
  const rects: SelectionRect[] = measured.flatMap(marker => {
    if (marker.width == null) return []
    const rect = {
      left: marker.left,
      top: marker.top,
      right: marker.left + marker.width,
      bottom: marker.top + marker.height,
    }
    return rect.right - rect.left > EPS && rect.bottom - rect.top > EPS ? [rect] : []
  })
  const styled = styleSelectionRects(rects)
  return styled.length > 0 ? new MergedSelectionMarker(styled) : null
}

function selectionLayerNeedsUpdate(update: ViewUpdate): boolean {
  return update.docChanged || update.selectionSet || update.viewportChanged
}

export function mergedSelection() {
  return layer({
    above: false,
    class: 'cm-merged-selection-layer',
    markers(view) {
      return view.state.selection.ranges
        .map(range => selectionMarker(view, range))
        .filter((marker): marker is LayerMarker => marker !== null)
    },
    update: selectionLayerNeedsUpdate,
  })
}
