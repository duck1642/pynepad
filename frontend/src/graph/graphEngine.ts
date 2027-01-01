import { Graph, type GraphConfig } from '@cosmos.gl/graph'
import { computeInitialPositions, matchesGraphColorQuery } from './graphData'
import { GraphLabelOverlay } from './graphLabels'
import type { GraphColorGroup, GraphForces, GraphStats, GraphSubgraph, GraphTheme } from './types'

type Rgba = [number, number, number, number]

export interface GraphEngineCallbacks {
  onOpenNode: (index: number) => void
  onHoverNode?: (index: number | undefined) => void
  onStats?: (stats: GraphStats) => void
  onSettle?: (positions: Float32Array) => void
  onError?: (message: string) => void
}

export interface GraphEngineOptions {
  container: HTMLDivElement
  labelCanvas: HTMLCanvasElement
  theme: GraphTheme
  forces: GraphForces
  fpsCap: number
  showArrows: boolean
  textFadeThreshold: number
  callbacks: GraphEngineCallbacks
}

const DEFAULT_SPACE_CENTER = 2048
const SYNC_POSITION_READ_MAX_NODES = 1024
const LARGE_GRAPH_POS_READ_INTERVAL_MS = 110
const HOVER_FADE_MS = 180
const POINT_GREYOUT_TARGET = 0.16
const LINK_GREYOUT_TARGET = 0.06
const DRAG_WAKE_ALPHA = 0.32

function clampFps(fps: number): number {
  if (!Number.isFinite(fps)) return 60
  return Math.max(30, Math.min(144, Math.round(fps)))
}

export function parseCssColorToRgba(input: string, fallback: Rgba): Rgba {
  const s = input.trim().toLowerCase()
  if (!s) return fallback

  if (s.startsWith('#')) {
    const hex = s.slice(1)
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0] + hex[0], 16) / 255
      const g = parseInt(hex[1] + hex[1], 16) / 255
      const b = parseInt(hex[2] + hex[2], 16) / 255
      const a = hex.length === 4 ? parseInt(hex[3] + hex[3], 16) / 255 : 1
      return [r, g, b, a]
    }
    if (hex.length === 6 || hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16) / 255
      const g = parseInt(hex.slice(2, 4), 16) / 255
      const b = parseInt(hex.slice(4, 6), 16) / 255
      const a = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1
      return [r, g, b, a]
    }
  }

  const rgbMatch = s.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/)
  if (rgbMatch) {
    const r = Math.max(0, Math.min(1, Number(rgbMatch[1]) / 255))
    const g = Math.max(0, Math.min(1, Number(rgbMatch[2]) / 255))
    const b = Math.max(0, Math.min(1, Number(rgbMatch[3]) / 255))
    const a = rgbMatch[4] !== undefined ? Math.max(0, Math.min(1, Number(rgbMatch[4]))) : 1
    return [r, g, b, a]
  }

  return fallback
}

function mixRgba(a: Rgba, b: Rgba, t: number, alpha?: number): Rgba {
  const k = Math.max(0, Math.min(1, t))
  return [
    a[0] + (b[0] - a[0]) * k,
    a[1] + (b[1] - a[1]) * k,
    a[2] + (b[2] - a[2]) * k,
    alpha !== undefined ? alpha : a[3] + (b[3] - a[3]) * k,
  ]
}

export function readGraphThemeFromDom(): GraphTheme {
  const root = document.documentElement
  const style = getComputedStyle(root)
  const themeAttr = root.dataset.theme || ''
  const colorScheme = style.colorScheme || ''
  const isDark = colorScheme === 'dark' || (!colorScheme.includes('light') && !themeAttr.includes('paper') && !themeAttr.includes('light'))
  const read = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback
  return {
    isDark,
    bgApp: read('--bg-app', isDark ? '#141210' : '#ebe5d9'),
    bgPaper: read('--bg-paper', isDark ? '#211e1a' : '#fcfaf5'),
    bgElevated: read('--bg-panel', isDark ? '#2a2621' : '#f3eee4'),
    ink: read('--ink', isDark ? '#eae4d8' : '#26221c'),
    inkMuted: read('--ink-muted', isDark ? '#a89f91' : '#6d655a'),
    accent: read('--accent', isDark ? '#84ba93' : '#2d6a4d'),
    link: read('--link', isDark ? '#91cdd1' : '#275d82'),
    border: read('--border', isDark ? 'rgba(234, 228, 216, 0.12)' : 'rgba(38, 34, 28, 0.12)'),
    fontUi: read('--font-ui', "'Segoe UI', system-ui, sans-serif"),
  }
}

export class GraphEngine {
  private container: HTMLDivElement
  private graph: Graph | null = null
  private labels: GraphLabelOverlay
  private theme: GraphTheme
  private forces: GraphForces
  private fpsCap: number
  private showArrows: boolean
  private textFadeThreshold: number
  private colorGroups: GraphColorGroup[] = []
  private callbacks: GraphEngineCallbacks

  private subgraph: GraphSubgraph | null = null
  private totalNodes = 0
  private totalEdges = 0
  private positionsCache: Float32Array | null = null
  private pointSizes: Float32Array | null = null
  private pointColors: Float32Array | null = null
  private posReadInFlight = false
  private lastPosReadAt = 0

  private destroyed = false
  private ready = false
  private rafId = 0
  private lastFrameAt = 0
  private simActive = false
  private interacting = false
  private dirty = false
  private hoverDirty = false
  private graceFrames = 0
  private transitionUntil = 0

  private hoveredIndex: number | undefined = undefined
  private hoveredNeighbors: Set<number> | null = null
  private focusIndex: number | undefined = undefined
  private focusNeighbors: Set<number> | null = null
  private hoverBlend = 0
  private hoverAnimLastAt = 0

  private pointerDown = false
  private pointerStartX = 0
  private pointerStartY = 0
  private didDrag = false
  private draggedIndex: number | undefined = undefined
  private pendingDragSpacePos: [number, number] | null = null
  private appliedDragSpacePos: [number, number] | null = null

  private resizeObserver: ResizeObserver | null = null
  private settleEmitted = false
  private needsResizeRedraw = false
  private pendingFit = false
  private pendingReheat = true
  private pendingAllCached = false

  private onPointerDownBound: (e: PointerEvent) => void
  private onPointerMoveBound: (e: PointerEvent) => void
  private onPointerUpBound: () => void
  private onPointerLeaveBound: () => void
  private onWheelBound: () => void

  constructor(options: GraphEngineOptions) {
    this.container = options.container
    this.labels = new GraphLabelOverlay(options.labelCanvas)
    this.theme = options.theme
    this.forces = { ...options.forces }
    this.fpsCap = clampFps(options.fpsCap)
    this.showArrows = options.showArrows
    this.textFadeThreshold = Number.isFinite(options.textFadeThreshold) ? Math.max(-3, Math.min(3, options.textFadeThreshold)) : 0
    this.callbacks = options.callbacks

    this.onPointerDownBound = (e) => {
      if (e.button !== 0) return
      this.pointerDown = true
      this.pointerStartX = e.clientX
      this.pointerStartY = e.clientY
      this.didDrag = false
      this.wake(true)
    }
    this.onPointerMoveBound = (e) => {
      if (this.pointerDown && Math.hypot(e.clientX - this.pointerStartX, e.clientY - this.pointerStartY) > 5) {
        this.didDrag = true
      }
      this.hoverDirty = true
      this.wake(false)
    }
    this.onPointerUpBound = () => {
      this.pointerDown = false
      this.wake(false)
    }
    this.onPointerLeaveBound = () => {
      this.pointerDown = false
      if (this.hoveredIndex !== undefined) {
        this.applyHover(undefined)
      }
    }
    this.onWheelBound = () => {
      this.transitionUntil = Math.max(this.transitionUntil, performance.now() + 260)
      this.wake(true)
    }

    this.initGraph()
  }

  private initGraph() {
    if (typeof window === 'undefined') return
    try {
      const config = this.buildConfig()
      this.graph = new Graph(this.container, config)
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      this.callbacks.onError?.(`WebGL2 graph view could not initialize: ${msg}`)
      return
    }

    this.container.addEventListener('pointerdown', this.onPointerDownBound, { passive: true })
    this.container.addEventListener('pointermove', this.onPointerMoveBound, { passive: true })
    window.addEventListener('pointerup', this.onPointerUpBound, { passive: true })
    this.container.addEventListener('pointerleave', this.onPointerLeaveBound, { passive: true })
    this.container.addEventListener('wheel', this.onWheelBound, { passive: true })

    this.resizeObserver = new ResizeObserver(() => {
      if (this.destroyed) return
      // Resize clears the 2D canvas immediately; redraw synchronously so labels do not flicker blank while resizing.
      if (this.graph && this.ready) {
        this.needsResizeRedraw = false
        this.lastFrameAt = performance.now()
        this.graph.renderOneFrame()
        this.drawLabels()
        if (this.simActive || this.interacting || this.hoverBlend !== (this.hoveredIndex !== undefined ? 1 : 0)) {
          this.wake(true)
        }
      } else {
        this.needsResizeRedraw = true
        this.wake(true)
      }
    })
    this.resizeObserver.observe(this.container)

    this.graph.ready.then(() => {
      if (this.destroyed) return
      this.ready = true
      if (this.subgraph) {
        this.uploadSubgraph(this.subgraph, this.positionsCache, this.pendingFit, this.pendingReheat, this.pendingAllCached)
      } else {
        this.wake(true)
      }
    }).catch((error) => {
      if (this.destroyed) return
      const msg = error instanceof Error ? error.message : String(error)
      this.callbacks.onError?.(`WebGL2 context unavailable: ${msg}`)
    })
  }

  private buildConfig(): GraphConfig {
    return {
      enableRenderLoop: false,
      enableSimulation: true,
      enableDrag: true,
      enableZoom: true,
      enableSimulationDuringZoom: false,
      enableRightClickRepulsion: false,
      rescalePositions: false,
      fitViewOnInit: false,
      pixelRatio: Math.min(2, window.devicePixelRatio || 1),
      backgroundColor: this.theme.bgPaper,
      pointDefaultColor: this.theme.inkMuted,
      pointDefaultSize: 5,
      pointSizeScale: 1,
      pointOpacity: 1,
      pointGreyoutOpacity: 1,
      pointDefaultStrokeWidth: 0.75,
      pointDefaultStrokeColor: 'auto',
      pointStrokeContrast: 0.08,
      hoveredPointCursor: 'pointer',
      renderHoveredPointRing: false,
      hoveredPointRingColor: this.theme.accent,
      focusedPointRingColor: this.theme.accent,
      renderLinks: true,
      linkDefaultColor: this.theme.isDark ? [0.75, 0.72, 0.66, 0.38] : [0.22, 0.2, 0.17, 0.32],
      linkOpacity: 1,
      linkGreyoutOpacity: 1,
      linkDefaultWidth: 1,
      linkWidthScale: 1,
      linkDefaultArrows: this.showArrows,
      linkDefaultArrowPosition: 'target',
      linkArrowsSizeScale: 0.85,
      linkVisibilityDistanceRange: [30, 140],
      linkVisibilityMinTransparency: 0.45,
      simulationDecay: 420,
      simulationFriction: 0.84,
      simulationRepulsion: this.forces.repulsion,
      simulationLinkDistance: this.forces.linkDistance,
      simulationLinkSpring: this.forces.linkSpring,
      simulationGravity: this.forces.gravity,
      simulationCenter: 0.08,
      transitionDuration: 0,
      pointSamplingDistance: 84,
      onClick: (index, _pos, event) => {
        if (this.destroyed || this.didDrag || (event && event.button !== 0)) return
        if (index === undefined) {
          if (event?.detail === 2) this.fitView(250)
          return
        }
        this.callbacks.onOpenNode(index)
      },
      onPointMouseOver: (index) => {
        if (this.destroyed) return
        this.applyHover(index)
      },
      onPointMouseOut: () => {
        if (this.destroyed) return
        this.applyHover(undefined)
      },
      onDragStart: () => {
        this.interacting = true
        this.didDrag = false
        this.draggedIndex = this.hoveredIndex
        if (this.draggedIndex !== undefined && this.positionsCache && this.positionsCache.length > this.draggedIndex * 2 + 1) {
          const px = this.positionsCache[this.draggedIndex * 2]
          const py = this.positionsCache[this.draggedIndex * 2 + 1]
          if (Number.isFinite(px) && Number.isFinite(py)) {
            this.appliedDragSpacePos = [px, py]
            this.pendingDragSpacePos = [px, py]
          }
        }
        // Gently wake neighbors while dragging on small/medium graphs (Obsidian-like fluid feel).
        if (this.graph && this.ready && this.subgraph && this.subgraph.nodeCount <= SYNC_POSITION_READ_MAX_NODES) {
          this.settleEmitted = false
          this.simActive = true
          this.graph.start(DRAG_WAKE_ALPHA)
        }
        this.wake(true)
      },
      onDrag: (event) => {
        this.didDrag = true
        this.interacting = true
        if (this.draggedIndex !== undefined && this.graph && this.ready) {
          const rawEvent = event as unknown as { offsetX?: number; offsetY?: number; x?: number; y?: number }
          const sx = rawEvent.offsetX ?? rawEvent.x
          const sy = rawEvent.offsetY ?? rawEvent.y
          if (typeof sx === 'number' && typeof sy === 'number' && Number.isFinite(sx) && Number.isFinite(sy)) {
            const spacePos = this.graph.screenToSpacePosition([sx, sy])
            if (Number.isFinite(spacePos[0]) && Number.isFinite(spacePos[1])) {
              this.pendingDragSpacePos = spacePos
              if (!this.appliedDragSpacePos) {
                this.appliedDragSpacePos = spacePos
              }
            }
          }
        }
        this.wake(true)
      },
      onDragEnd: () => {
        this.interacting = false
        this.draggedIndex = undefined
        this.pendingDragSpacePos = null
        this.appliedDragSpacePos = null
        this.graceFrames = 3
        this.refreshPositions(true)
        this.wake(true)
      },
      onZoomStart: () => {
        this.interacting = true
        this.wake(true)
      },
      onZoom: () => {
        this.interacting = true
        this.wake(true)
      },
      onZoomEnd: () => {
        this.interacting = false
        this.graceFrames = 3
        this.wake(true)
      },
      onSimulationEnd: () => {
        if (this.destroyed) return
        this.finishSimulation()
      },
    }
  }

  setSubgraph(
    subgraph: GraphSubgraph,
    cache: Map<string, [number, number]> | null,
    totalNodes: number,
    totalEdges: number,
    options?: { fit?: boolean; reheat?: boolean },
  ) {
    this.subgraph = subgraph
    this.totalNodes = totalNodes
    this.totalEdges = totalEdges
    this.hoveredIndex = undefined
    this.hoveredNeighbors = null
    this.focusIndex = undefined
    this.focusNeighbors = null
    this.hoverBlend = 0
    this.hoverAnimLastAt = 0
    this.draggedIndex = undefined
    this.pendingDragSpacePos = null
    this.appliedDragSpacePos = null

    if (subgraph.nodeCount === 0) {
      this.positionsCache = new Float32Array(0)
      this.pointSizes = null
      this.pointColors = null
      this.simActive = false
      this.labels.clear()
      if (this.graph && this.ready) {
        this.graph.setPointPositions(new Float32Array(0), true)
        this.graph.setLinks(new Uint32Array(0))
        this.graph.setConfigPartial({
          highlightedPointIndices: undefined,
          highlightedLinkIndices: undefined,
          focusedPointIndex: undefined,
        })
        this.graph.render(0, 0)
        this.wake(true)
      }
      this.emitStats(true)
      return
    }

    const initialPositions = computeInitialPositions(subgraph, cache, DEFAULT_SPACE_CENTER)
    this.positionsCache = initialPositions

    // Decide whether we need simulation warmth: if most nodes are uncached or caller asked to reheat.
    let cachedHits = 0
    if (cache && cache.size > 0) {
      for (let i = 0; i < subgraph.nodeCount; i++) {
        if (cache.has(subgraph.paths[i].toLowerCase())) cachedHits += 1
      }
    }
    const allCached = subgraph.nodeCount > 0 && cachedHits === subgraph.nodeCount
    const mostlyCached = subgraph.nodeCount > 0 && cachedHits / subgraph.nodeCount >= 0.85
    const shouldReheat = options?.reheat ?? !mostlyCached
    this.pendingFit = options?.fit ?? true
    this.pendingReheat = shouldReheat
    this.pendingAllCached = allCached

    if (this.graph && this.ready) {
      this.uploadSubgraph(subgraph, initialPositions, this.pendingFit, shouldReheat, allCached)
    }
  }

  private uploadSubgraph(
    subgraph: GraphSubgraph,
    positions: Float32Array | null,
    fit: boolean,
    reheat = true,
    allCached = false,
  ) {
    const graph = this.graph
    if (!graph || this.destroyed) return

    const pos = positions && positions.length === subgraph.nodeCount * 2
      ? positions
      : new Float32Array(subgraph.nodeCount * 2)

    graph.setPointPositions(pos, true)
    graph.setLinks(subgraph.links)
    graph.setLinkArrows(new Array<boolean>(subgraph.edgeCount).fill(this.showArrows))
    this.applyAppearanceArrays(subgraph)

    graph.setConfigPartial({
      highlightedPointIndices: undefined,
      highlightedLinkIndices: undefined,
      pointGreyoutOpacity: 1,
      linkGreyoutOpacity: 1,
      renderHoveredPointRing: subgraph.nodeCount > SYNC_POSITION_READ_MAX_NODES,
      focusedPointIndex: subgraph.activeIndex >= 0 ? subgraph.activeIndex : undefined,
      linkDefaultArrows: this.showArrows,
    })

    const alreadyRendered = !reheat && allCached
    if (alreadyRendered) {
      this.settleEmitted = true
      this.simActive = false
      graph.render(0, 0)
      graph.pause()
      graph.renderOneFrame()
    } else {
      const alpha = reheat ? 0.85 : 0.08
      this.settleEmitted = false
      this.simActive = true
      graph.render(alpha, 0)
      graph.unpause()
      // Render one immediate frame so bounds and buffers exist before fitting.
      graph.renderOneFrame()
    }

    if (fit) {
      graph.fitView(0, 0.18, false)
      graph.renderOneFrame()
    }

    this.emitStats(!this.simActive)
    this.refreshPositions(true)
    if (alreadyRendered) {
      this.drawLabels()
    } else {
      this.wake(true)
    }
  }

  public setColorGroups(groups: GraphColorGroup[]) {
    this.colorGroups = groups.map((g) => ({ ...g }))
    if (this.subgraph && this.graph && this.ready) {
      this.applyAppearanceArrays(this.subgraph)
      this.wake(false)
    }
  }

  private applyAppearanceArrays(subgraph: GraphSubgraph) {
    const graph = this.graph
    if (!graph) return

    const K = subgraph.nodeCount
    const colors = new Float32Array(K * 4)
    const sizes = new Float32Array(K)

    const inkMuted = parseCssColorToRgba(this.theme.inkMuted, [0.66, 0.62, 0.56, 1])
    const ink = parseCssColorToRgba(this.theme.ink, [0.91, 0.89, 0.84, 1])
    const accent = parseCssColorToRgba(this.theme.accent, [0.52, 0.73, 0.58, 1])
    const linkTint = parseCssColorToRgba(this.theme.link, [0.56, 0.8, 0.82, 1])

    const baseNode = mixRgba(inkMuted, ink, this.theme.isDark ? 0.35 : 0.25, 0.94)
    const hubNode = mixRgba(accent, linkTint, 0.22, 1)
    const unresolvedNode: Rgba = [inkMuted[0], inkMuted[1], inkMuted[2], 0.48]

    let maxDeg = 1
    for (let i = 0; i < K; i++) {
      if (subgraph.degrees[i] > maxDeg) maxDeg = subgraph.degrees[i]
    }
    const logMax = Math.log1p(maxDeg)

    for (let i = 0; i < K; i++) {
      const deg = subgraph.degrees[i]
      const isExisting = subgraph.existing[i] === 1
      const isActive = i === subgraph.activeIndex
      const weight = logMax > 0 ? Math.log1p(deg) / logMax : 0

      let color: Rgba
      let size: number
      if (isActive) {
        color = accent
        size = 11.5
      } else {
        let matchedColor: Rgba | null = null
        if (this.colorGroups.length > 0) {
          const path = subgraph.paths[i]
          const label = subgraph.labels[i]
          const nodeTags = subgraph.tags[i]
          for (const group of this.colorGroups) {
            if (!group.query.trim()) continue
            if (matchesGraphColorQuery(group.query, path, label, isExisting, deg, nodeTags)) {
              matchedColor = parseCssColorToRgba(group.color, baseNode)
              break
            }
          }
        }
        if (matchedColor) {
          color = [matchedColor[0], matchedColor[1], matchedColor[2], isExisting ? 0.96 : 0.72]
          size = isExisting
            ? 4.8 + Math.min(9.5, Math.sqrt(deg) * 1.9)
            : 4.2 + Math.min(3.5, Math.sqrt(deg) * 0.8)
        } else if (!isExisting) {
          color = unresolvedNode
          size = 4.2 + Math.min(3.5, Math.sqrt(deg) * 0.8)
        } else {
          color = mixRgba(baseNode, hubNode, weight * 0.78, 0.96)
          size = 4.8 + Math.min(9.5, Math.sqrt(deg) * 1.9)
        }
      }

      colors[i * 4] = color[0]
      colors[i * 4 + 1] = color[1]
      colors[i * 4 + 2] = color[2]
      colors[i * 4 + 3] = color[3]
      sizes[i] = size
    }

    this.pointSizes = sizes
    this.pointColors = colors
    graph.setPointColors(colors)
    graph.setPointSizes(sizes)

    const linkColor = this.theme.isDark
      ? [inkMuted[0], inkMuted[1], inkMuted[2], 0.38]
      : [inkMuted[0], inkMuted[1], inkMuted[2], 0.32]
    const linkColors = new Float32Array(subgraph.edgeCount * 4)
    for (let e = 0; e < subgraph.edgeCount; e++) {
      const dst = subgraph.links[e * 2 + 1]
      const a = subgraph.existing[dst] === 1 ? linkColor[3] : linkColor[3] * 0.55
      linkColors[e * 4] = linkColor[0]
      linkColors[e * 4 + 1] = linkColor[1]
      linkColors[e * 4 + 2] = linkColor[2]
      linkColors[e * 4 + 3] = a
    }
    graph.setLinkColors(linkColors)
  }

  private applyHover(index: number | undefined) {
    if (this.hoveredIndex === index) return
    this.hoveredIndex = index
    this.callbacks.onHoverNode?.(index)

    const graph = this.graph
    const subgraph = this.subgraph
    if (!graph || !subgraph || !this.ready) return

    this.hoverAnimLastAt = performance.now()

    if (index === undefined || index < 0 || index >= subgraph.nodeCount) {
      this.hoveredNeighbors = null
      // Keep focusIndex/highlighted arrays active while hoverBlend eases back to 0.
      if (this.hoverBlend <= 0.01) {
        this.focusIndex = undefined
        this.focusNeighbors = null
        this.hoverBlend = 0
        graph.setConfigPartial({
          highlightedPointIndices: undefined,
          highlightedLinkIndices: undefined,
          pointGreyoutOpacity: 1,
          linkGreyoutOpacity: 1,
        })
      }
    } else {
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
      this.hoveredNeighbors = neighbors
      this.focusIndex = index
      this.focusNeighbors = neighbors

      const highlightedLinks: number[] = []
      const lStart = subgraph.edgeAdjOffsets[index]
      const lEnd = subgraph.edgeAdjOffsets[index + 1]
      for (let i = lStart; i < lEnd; i++) {
        highlightedLinks.push(subgraph.edgeAdjLinks[i])
      }

      graph.setConfigPartial({
        highlightedPointIndices: highlightedPoints,
        highlightedLinkIndices: highlightedLinks,
        pointGreyoutOpacity: 1 - (1 - POINT_GREYOUT_TARGET) * this.hoverBlend,
        linkGreyoutOpacity: 1 - (1 - LINK_GREYOUT_TARGET) * this.hoverBlend,
      })
    }

    // Hover transitions redraw smoothly without reheating the simulation.
    this.graceFrames = Math.max(this.graceFrames, 2)
    this.wake(true)
  }

  private stepHoverTransition(now: number): boolean {
    const target = this.hoveredIndex !== undefined ? 1 : 0
    if (this.hoverAnimLastAt === 0) this.hoverAnimLastAt = now
    const dt = Math.min(64, Math.max(0, now - this.hoverAnimLastAt))
    this.hoverAnimLastAt = now

    if (Math.abs(target - this.hoverBlend) <= 0.005) {
      if (this.hoverBlend !== target) {
        this.hoverBlend = target
        this.applyHoverGreyoutUniforms()
      }
      if (target === 0 && this.focusIndex !== undefined) {
        this.focusIndex = undefined
        this.focusNeighbors = null
        this.graph?.setConfigPartial({
          highlightedPointIndices: undefined,
          highlightedLinkIndices: undefined,
          pointGreyoutOpacity: 1,
          linkGreyoutOpacity: 1,
        })
      }
      return false
    }

    // Ease-out exponential convergence (~180 ms perceived settle).
    const step = 1 - Math.exp((-dt * 4.2) / HOVER_FADE_MS)
    this.hoverBlend += (target - this.hoverBlend) * step
    if (Math.abs(target - this.hoverBlend) <= 0.005) {
      this.hoverBlend = target
    }
    this.applyHoverGreyoutUniforms()
    if (target === 0 && this.hoverBlend === 0 && this.focusIndex !== undefined) {
      this.focusIndex = undefined
      this.focusNeighbors = null
      this.graph?.setConfigPartial({
        highlightedPointIndices: undefined,
        highlightedLinkIndices: undefined,
        pointGreyoutOpacity: 1,
        linkGreyoutOpacity: 1,
      })
      return false
    }
    return this.hoverBlend !== target
  }

  private applyHoverGreyoutUniforms() {
    if (!this.graph || !this.ready || this.focusIndex === undefined) return
    const pOpacity = 1 - (1 - POINT_GREYOUT_TARGET) * this.hoverBlend
    const lOpacity = 1 - (1 - LINK_GREYOUT_TARGET) * this.hoverBlend
    this.graph.setConfigPartial({
      pointGreyoutOpacity: pOpacity,
      linkGreyoutOpacity: lOpacity,
    })
  }

  setFpsCap(fps: number) {
    const next = clampFps(fps)
    if (next === this.fpsCap) return
    this.fpsCap = next
    this.emitStats(!this.simActive)
  }

  setForces(forces: GraphForces) {
    this.forces = { ...forces }
    if (!this.graph || !this.ready) return
    this.graph.setConfigPartial({
      simulationRepulsion: this.forces.repulsion,
      simulationLinkDistance: this.forces.linkDistance,
      simulationLinkSpring: this.forces.linkSpring,
      simulationGravity: this.forces.gravity,
    })
    this.reheat(0.65)
  }

  setTheme(theme: GraphTheme) {
    this.theme = theme
    if (!this.graph || !this.ready) return
    this.graph.setConfigPartial({
      backgroundColor: theme.bgPaper,
      pointDefaultColor: theme.inkMuted,
      hoveredPointRingColor: theme.accent,
      focusedPointRingColor: theme.accent,
      linkDefaultColor: theme.isDark ? [0.75, 0.72, 0.66, 0.38] : [0.22, 0.2, 0.17, 0.32],
    })
    if (this.subgraph && this.subgraph.nodeCount > 0) {
      this.applyAppearanceArrays(this.subgraph)
      this.graph.render(undefined, 0)
    }
    this.graceFrames = Math.max(this.graceFrames, 2)
    this.wake(true)
  }

  setShowArrows(show: boolean) {
    if (this.showArrows === show) return
    this.showArrows = show
    if (!this.graph || !this.ready || !this.subgraph) return
    this.graph.setLinkArrows(new Array<boolean>(this.subgraph.edgeCount).fill(show))
    this.graph.setConfigPartial({ linkDefaultArrows: show })
    this.graph.render(undefined, 0)
    this.graceFrames = Math.max(this.graceFrames, 2)
    this.wake(true)
  }

  setTextFadeThreshold(threshold: number) {
    const clamped = Number.isFinite(threshold) ? Math.max(-3, Math.min(3, threshold)) : 0
    if (clamped === this.textFadeThreshold) return
    this.textFadeThreshold = clamped
    this.graceFrames = Math.max(this.graceFrames, 2)
    this.wake(true)
  }

  fitView(duration = 250) {
    if (!this.graph || !this.ready || !this.subgraph || this.subgraph.nodeCount === 0) return
    this.graph.fitView(duration, 0.14, false)
    if (duration > 0) {
      this.transitionUntil = Math.max(this.transitionUntil, performance.now() + duration + 120)
    } else {
      this.graph.renderOneFrame()
    }
    this.graceFrames = Math.max(this.graceFrames, 2)
    this.wake(true)
  }

  reheat(alpha = 0.8) {
    if (!this.graph || !this.ready || !this.subgraph || this.subgraph.nodeCount === 0) return
    this.settleEmitted = false
    this.simActive = true
    this.graph.start(alpha)
    this.emitStats(false)
    this.wake(true)
  }

  getPositions(): Float32Array {
    if (this.graph && this.ready && this.subgraph && this.subgraph.nodeCount > 0) {
      try {
        const live = this.graph.getPointPositionsArray(
          this.positionsCache && this.positionsCache.length === this.subgraph.nodeCount * 2
            ? this.positionsCache
            : undefined,
        )
        if (live.length === this.subgraph.nodeCount * 2) {
          this.positionsCache = live
          return live
        }
      } catch {
        // Fall through to cached copy.
      }
    }
    return this.positionsCache ?? new Float32Array(0)
  }

  private syncPositionsNow(): boolean {
    if (!this.graph || !this.ready || !this.subgraph || this.subgraph.nodeCount === 0) return false
    const targetLen = this.subgraph.nodeCount * 2
    const dest = this.positionsCache && this.positionsCache.length === targetLen
      ? this.positionsCache
      : new Float32Array(targetLen)
    try {
      const filled = this.graph.getPointPositionsArray(dest)
      if (filled.length === targetLen) {
        this.positionsCache = filled
        this.lastPosReadAt = performance.now()
        return true
      }
    } catch {
      // Fall through to async readback on failure.
    }
    return false
  }

  private refreshPositions(force = false) {
    if (!this.graph || !this.ready || !this.subgraph || this.subgraph.nodeCount === 0) return
    if (this.subgraph.nodeCount <= SYNC_POSITION_READ_MAX_NODES) {
      if (this.syncPositionsNow()) return
    }
    this.refreshPositionsAsync(force)
  }

  private applyActiveDragPositionToCache() {
    if (this.draggedIndex === undefined || !this.appliedDragSpacePos || !this.positionsCache) return
    const offset = this.draggedIndex * 2
    if (offset + 1 >= this.positionsCache.length) return
    this.positionsCache[offset] = this.appliedDragSpacePos[0]
    this.positionsCache[offset + 1] = this.appliedDragSpacePos[1]
  }

  private refreshPositionsAsync(force = false) {
    if (!this.graph || !this.ready || !this.subgraph || this.subgraph.nodeCount === 0) return
    if (this.posReadInFlight) return
    const now = performance.now()
    const isLarge = this.subgraph.nodeCount > 1500
    if (!force && isLarge && now - this.lastPosReadAt < LARGE_GRAPH_POS_READ_INTERVAL_MS) return
    this.posReadInFlight = true
    this.lastPosReadAt = now
    const targetLen = this.subgraph.nodeCount * 2
    const dest = this.positionsCache && this.positionsCache.length === targetLen
      ? this.positionsCache
      : new Float32Array(targetLen)
    this.graph.getPointPositionsAsync(dest).then((filled) => {
      if (this.destroyed || !this.subgraph) return
      if (filled.length === this.subgraph.nodeCount * 2) {
        this.positionsCache = filled
        if (!this.simActive && !this.interacting && !this.dirty && this.graceFrames === 0 && this.rafId === 0) {
          this.drawLabels()
        }
      }
    }).catch(() => {
      // Ignore readback cancellations during teardown or data swap.
    }).finally(() => {
      this.posReadInFlight = false
    })
  }

  private finishSimulation() {
    this.simActive = false
    if (this.graph && this.ready) {
      this.graph.pause()
    }
    this.graceFrames = Math.max(this.graceFrames, 2)
    if (!this.settleEmitted) {
      this.settleEmitted = true
      this.emitStats(true)
      const finalPositions = this.getPositions()
      this.drawLabels()
      if (finalPositions.length > 0) {
        this.callbacks.onSettle?.(finalPositions.slice())
      }
    }
  }

  private emitStats(settled: boolean) {
    this.callbacks.onStats?.({
      nodeCount: this.subgraph?.nodeCount ?? 0,
      edgeCount: this.subgraph?.edgeCount ?? 0,
      totalNodes: this.totalNodes,
      totalEdges: this.totalEdges,
      settled,
      fpsCap: this.fpsCap,
    })
  }

  private drawLabels() {
    if (this.destroyed || !this.graph || !this.ready || !this.subgraph) return
    const rect = this.container.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return

    let sampledIndices: number[] | undefined
    let sampledPositions: number[] | undefined
    if (this.subgraph.nodeCount > 1500) {
      try {
        const sample = this.graph.getSampledPoints({ nonBlocking: true })
        sampledIndices = sample.indices
        sampledPositions = sample.positions
      } catch {
        // Optional acceleration only.
      }
    }

    this.labels.render({
      subgraph: this.subgraph,
      theme: this.theme,
      positions: this.positionsCache,
      pointSizes: this.pointSizes,
      pointColors: this.pointColors,
      sampledIndices,
      sampledPositions,
      spaceToScreen: (pos) => this.graph!.spaceToScreenPosition(pos),
      hoveredIndex: this.focusIndex,
      hoveredNeighbors: this.focusNeighbors,
      hoverBlend: this.hoverBlend,
      drawOverlayNodes: this.subgraph.nodeCount <= SYNC_POSITION_READ_MAX_NODES,
      width: rect.width,
      height: rect.height,
      zoomLevel: this.graph.getZoomLevel(),
      textFadeThreshold: this.textFadeThreshold,
    })
  }

  private wake(markDirty: boolean) {
    if (this.destroyed) return
    if (markDirty) this.dirty = true
    if (this.rafId !== 0) return
    this.rafId = requestAnimationFrame(this.loop)
  }

  private loop = (now: number) => {
    this.rafId = 0
    if (this.destroyed) return

    const minInterval = 1000 / this.fpsCap - 1.5
    const transitioning = now < this.transitionUntil
    const hoverAnimating = this.hoverBlend !== (this.hoveredIndex !== undefined ? 1 : 0)
    const activeWork = this.simActive || this.interacting || transitioning || hoverAnimating || this.dirty || this.hoverDirty || this.graceFrames > 0

    if (!activeWork) return

    if (!this.needsResizeRedraw && now - this.lastFrameAt < minInterval) {
      this.rafId = requestAnimationFrame(this.loop)
      return
    }

    this.needsResizeRedraw = false
    this.lastFrameAt = now
    const needsLabelDraw = this.simActive || this.interacting || transitioning || hoverAnimating || this.dirty || this.graceFrames > 0
    this.dirty = false
    this.hoverDirty = false
    if (this.graceFrames > 0) this.graceFrames -= 1

    const moreHoverFade = this.stepHoverTransition(now)

    if (this.graph && this.ready) {
      this.graph.renderOneFrame()

      if (this.simActive) {
        if (this.subgraph && this.subgraph.nodeCount <= SYNC_POSITION_READ_MAX_NODES) {
          this.syncPositionsNow()
        } else {
          this.refreshPositionsAsync(false)
        }
        if (!this.graph.isSimulationRunning || this.graph.progress >= 0.99) {
          this.finishSimulation()
        }
      }

      if (this.draggedIndex !== undefined) {
        this.applyActiveDragPositionToCache()
      }

      if (needsLabelDraw || this.dirty || this.graceFrames > 0) {
        this.drawLabels()
      }

      if (this.draggedIndex !== undefined && this.pendingDragSpacePos) {
        const changed = !this.appliedDragSpacePos
          || this.appliedDragSpacePos[0] !== this.pendingDragSpacePos[0]
          || this.appliedDragSpacePos[1] !== this.pendingDragSpacePos[1]
        this.appliedDragSpacePos = this.pendingDragSpacePos
        if (changed) {
          this.graceFrames = Math.max(this.graceFrames, 2)
        }
      }
    }

    const keepGoing = this.simActive || this.interacting || moreHoverFade || now < this.transitionUntil || this.dirty || this.hoverDirty || this.graceFrames > 0
    if (keepGoing && this.rafId === 0) {
      this.rafId = requestAnimationFrame(this.loop)
    }
  }

  destroy() {
    if (this.destroyed) return
    this.destroyed = true
    if (this.rafId !== 0) {
      cancelAnimationFrame(this.rafId)
      this.rafId = 0
    }
    this.resizeObserver?.disconnect()
    this.resizeObserver = null
    this.container.removeEventListener('pointerdown', this.onPointerDownBound)
    this.container.removeEventListener('pointermove', this.onPointerMoveBound)
    window.removeEventListener('pointerup', this.onPointerUpBound)
    this.container.removeEventListener('pointerleave', this.onPointerLeaveBound)
    this.container.removeEventListener('wheel', this.onWheelBound)
    this.labels.clear()
    try {
      this.graph?.destroy()
    } catch {
      // Ignore WebGL context teardown errors.
    }
    this.graph = null
  }
}
