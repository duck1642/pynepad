import { ViewPlugin, type EditorView } from '@codemirror/view'

interface Rect {
  left: number
  top: number
  right: number
  bottom: number
}

interface Point {
  x: number
  y: number
}

interface GridEdge {
  x0: number
  y0: number
  x1: number
  y1: number
  dir: 0 | 1 | 2 | 3 // 0: right, 1: down, 2: left, 3: up
}

const CORNER_RADIUS = 3
const X_SNAP_TOLERANCE = 0.5
const Y_SNAP_TOLERANCE = 1
const EPS = 0.01

function uniqueSorted(values: number[], tol: number): number[] {
  const sorted = [...values].sort((a, b) => a - b)
  const out: number[] = []
  for (const v of sorted) {
    if (out.length === 0 || v - out[out.length - 1] > tol) out.push(v)
  }
  return out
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

function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(2)
}

function turnPriority(inDir: number, outDir: number): number {
  // In screen Y-down coords with interior on the right, preferring the sharpest right turn
  // keeps kiss-corner loops tight and non-self-crossing.
  const delta = (outDir - inDir + 4) % 4
  if (delta === 1) return 0 // right turn
  if (delta === 0) return 1 // straight
  if (delta === 3) return 2 // left turn
  return 3
}

function simplifyLoop(pts: Point[]): Point[] {
  if (pts.length < 4) return pts
  const out: Point[] = []
  const n = pts.length
  for (let i = 0; i < n; i++) {
    const prev = pts[(i - 1 + n) % n]
    const curr = pts[i]
    const next = pts[(i + 1) % n]
    const sameX = Math.abs(prev.x - curr.x) < EPS && Math.abs(curr.x - next.x) < EPS
    const sameY = Math.abs(prev.y - curr.y) < EPS && Math.abs(curr.y - next.y) < EPS
    if (!sameX && !sameY) out.push(curr)
  }
  return out
}

function loopToRoundedPath(pts: Point[], radius: number): string {
  const n = pts.length
  if (n < 3) return ''
  let d = ''
  for (let i = 0; i < n; i++) {
    const prev = pts[(i - 1 + n) % n]
    const curr = pts[i]
    const next = pts[(i + 1) % n]
    const dx1 = prev.x - curr.x
    const dy1 = prev.y - curr.y
    const dx2 = next.x - curr.x
    const dy2 = next.y - curr.y
    const len1 = Math.hypot(dx1, dy1)
    const len2 = Math.hypot(dx2, dy2)
    if (len1 < EPS || len2 < EPS) continue
    const r = Math.min(radius, len1 / 2, len2 / 2)
    const inX = curr.x + (dx1 / len1) * r
    const inY = curr.y + (dy1 / len1) * r
    const outX = curr.x + (dx2 / len2) * r
    const outY = curr.y + (dy2 / len2) * r
    d += i === 0 ? `M${fmt(inX)} ${fmt(inY)}` : `L${fmt(inX)} ${fmt(inY)}`
    d += `Q${fmt(curr.x)} ${fmt(curr.y)} ${fmt(outX)} ${fmt(outY)}`
  }
  return d ? `${d}Z` : ''
}

function buildMergedSelectionPath(rects: Rect[], radius = CORNER_RADIUS): string {
  if (rects.length === 0) return ''
  if (rects.length === 1) {
    const r = rects[0]
    return loopToRoundedPath(
      [
        { x: r.left, y: r.top },
        { x: r.right, y: r.top },
        { x: r.right, y: r.bottom },
        { x: r.left, y: r.bottom },
      ],
      radius,
    )
  }

  const rawX: number[] = []
  const rawY: number[] = []
  for (const r of rects) {
    rawX.push(r.left, r.right)
    rawY.push(r.top, r.bottom)
  }
  const xs = uniqueSorted(rawX, X_SNAP_TOLERANCE)
  const ys = uniqueSorted(rawY, Y_SNAP_TOLERANCE)
  const w = xs.length - 1
  const h = ys.length - 1
  if (w <= 0 || h <= 0) return ''

  const filled: Uint8Array[] = Array.from({ length: h }, () => new Uint8Array(w))
  for (const r of rects) {
    const ix0 = snapIndex(xs, r.left)
    const ix1 = snapIndex(xs, r.right)
    const iy0 = snapIndex(ys, r.top)
    const iy1 = snapIndex(ys, r.bottom)
    for (let iy = iy0; iy < iy1; iy++) {
      const row = filled[iy]
      for (let ix = ix0; ix < ix1; ix++) row[ix] = 1
    }
  }

  const outgoing = new Map<string, GridEdge[]>()
  const addEdge = (edge: GridEdge) => {
    const key = `${edge.x0},${edge.y0}`
    let list = outgoing.get(key)
    if (!list) {
      list = []
      outgoing.set(key, list)
    }
    list.push(edge)
  }

  for (let iy = 0; iy < h; iy++) {
    for (let ix = 0; ix < w; ix++) {
      if (!filled[iy][ix]) continue
      if (iy === 0 || !filled[iy - 1][ix]) addEdge({ x0: ix, y0: iy, x1: ix + 1, y1: iy, dir: 0 })
      if (ix === w - 1 || !filled[iy][ix + 1]) addEdge({ x0: ix + 1, y0: iy, x1: ix + 1, y1: iy + 1, dir: 1 })
      if (iy === h - 1 || !filled[iy + 1][ix]) addEdge({ x0: ix + 1, y0: iy + 1, x1: ix, y1: iy + 1, dir: 2 })
      if (ix === 0 || !filled[iy][ix - 1]) addEdge({ x0: ix, y0: iy + 1, x1: ix, y1: iy, dir: 3 })
    }
  }

  let path = ''
  while (outgoing.size > 0) {
    const firstKey = outgoing.keys().next().value
    if (firstKey === undefined) break
    const firstList = outgoing.get(firstKey)!
    let edge = firstList.shift()!
    if (firstList.length === 0) outgoing.delete(firstKey)

    const startX = edge.x0
    const startY = edge.y0
    const rawPts: Point[] = [{ x: xs[startX], y: ys[startY] }]

    let guard = 0
    while (edge.x1 !== startX || edge.y1 !== startY) {
      if (++guard > 10_000) break
      rawPts.push({ x: xs[edge.x1], y: ys[edge.y1] })
      const nextKey = `${edge.x1},${edge.y1}`
      const candidates = outgoing.get(nextKey)
      if (!candidates || candidates.length === 0) break
      let bestIdx = 0
      if (candidates.length > 1) {
        let bestPrio = turnPriority(edge.dir, candidates[0].dir)
        for (let i = 1; i < candidates.length; i++) {
          const prio = turnPriority(edge.dir, candidates[i].dir)
          if (prio < bestPrio) {
            bestPrio = prio
            bestIdx = i
          }
        }
      }
      const nextEdge = candidates.splice(bestIdx, 1)[0]
      if (candidates.length === 0) outgoing.delete(nextKey)
      edge = nextEdge
    }

    const simplified = simplifyLoop(rawPts)
    path += loopToRoundedPath(simplified, radius)
  }
  return path
}

function parsePx(value: string): number {
  const n = Number.parseFloat(value)
  return Number.isFinite(n) ? n : 0
}

export function mergedSelection() {
  return ViewPlugin.fromClass(
    class {
      private readonly layerDom: HTMLDivElement
      private readonly svgDom: SVGSVGElement
      private readonly pathDom: SVGPathElement
      private observer: MutationObserver | null = null
      private observedLayer: HTMLElement | null = null
      private lastPath = ''
      private scheduled = false

      constructor(private readonly view: EditorView) {
        this.layerDom = document.createElement('div')
        this.layerDom.className = 'cm-layer cm-merged-selection-layer'
        this.layerDom.setAttribute('aria-hidden', 'true')

        const ns = 'http://www.w3.org/2000/svg'
        this.svgDom = document.createElementNS(ns, 'svg')
        this.svgDom.setAttribute('class', 'cm-merged-selection-svg')
        this.pathDom = document.createElementNS(ns, 'path')
        this.pathDom.setAttribute('class', 'cm-merged-selection-path')
        this.svgDom.appendChild(this.pathDom)
        this.layerDom.appendChild(this.svgDom)

        view.dom.classList.add('cm-has-merged-selection')
        view.scrollDOM.appendChild(this.layerDom)
        this.attachObserver()
        this.sync()
      }

      update() {
        this.attachObserver()
        this.scheduleSync()
      }

      private attachObserver() {
        const layer = this.view.scrollDOM.querySelector<HTMLElement>('.cm-selectionLayer')
        if (!layer || layer === this.observedLayer) return
        this.observer?.disconnect()
        this.observedLayer = layer
        this.observer = new MutationObserver(() => this.sync())
        this.observer.observe(layer, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['style', 'class'],
        })
      }

      private scheduleSync() {
        if (this.scheduled) return
        this.scheduled = true
        queueMicrotask(() => {
          this.scheduled = false
          if (this.layerDom.isConnected) this.sync()
        })
      }

      private sync() {
        const layer = this.observedLayer ?? this.view.scrollDOM.querySelector<HTMLElement>('.cm-selectionLayer')
        if (!layer) {
          if (this.lastPath !== '') {
            this.lastPath = ''
            this.pathDom.setAttribute('d', '')
          }
          return
        }
        this.layerDom.style.zIndex = layer.style.zIndex || '-1'
        this.layerDom.style.transform = layer.style.transform || ''

        const nodes = layer.querySelectorAll<HTMLElement>('.cm-selectionBackground')
        const rects: Rect[] = []
        for (let i = 0; i < nodes.length; i++) {
          const st = nodes[i].style
          const left = parsePx(st.left)
          const top = parsePx(st.top)
          const width = parsePx(st.width)
          const height = parsePx(st.height)
          if (width > EPS && height > EPS) {
            rects.push({ left, top, right: left + width, bottom: top + height })
          }
        }
        const nextPath = buildMergedSelectionPath(rects)
        if (nextPath !== this.lastPath) {
          this.lastPath = nextPath
          this.pathDom.setAttribute('d', nextPath)
        }
      }

      destroy() {
        this.observer?.disconnect()
        this.observer = null
        this.observedLayer = null
        this.view.dom.classList.remove('cm-has-merged-selection')
        this.layerDom.remove()
      }
    },
  )
}
