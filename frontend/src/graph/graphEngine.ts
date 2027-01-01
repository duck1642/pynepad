import { Graph, type GraphConfig } from '@cosmos.gl/graph'
import { computeInitialPositions } from './graphData'
import {
  DRAG_WAKE_ALPHA,
  advanceHoverBlend,
  computeGreyoutOpacities,
  computeHoverHighlights,
  extractDragScreenCoords,
  isPointerDragThresholdExceeded,
  writeDragPositionToCache,
} from './graphInteraction'
import { GraphLabelOverlay } from './graphLabels'
import {
  computeAppearanceArrays,
  getDefaultLinkColor,
  parseCssColorToRgba,
  readGraphThemeFromDom,
} from './graphTheme'
import type { GraphColorGroup, GraphForces, GraphStats, GraphSubgraph, GraphTheme } from './types'

export { parseCssColorToRgba, readGraphThemeFromDom }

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

function clampFps(fps: number): number {
  if (!Number.isFinite(fps)) return 60
  return Math.max(30, Math.min(144, Math.round(fps)))
}

function getDevicePixelRatio(): number {
  if (typeof window === 'undefined') return 1
  const dpr = window.devicePixelRatio
  return Number.isFinite(dpr) && dpr > 0 ? Math.max(1, dpr) : 1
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
  private releasingDrag = false
  private pixelRatio = 1
  private dprMediaQuery: MediaQueryList | null = null

  private resizeObserver: ResizeObserver | null = null
  private settleEmitted = false
  private needsResizeRedraw = false
  private pendingFit = false
  private pendingReheat = true
  private pendingAllCached = false

  private onPointerDownBound: (e: PointerEvent) => void
  private onPointerMoveBound: (e: PointerEvent) => void
  private onPointerUpBound: () => void
  private onPointerCancelBound: () => void
  private onPointerLeaveBound: () => void
  private onWindowBlurBound: () => void
  private onVisibilityChangeBound: () => void
  private onDprChangeBound: () => void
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
      if (this.pointerDown && isPointerDragThresholdExceeded(this.pointerStartX, this.pointerStartY, e.clientX, e.clientY)) {
        this.didDrag = true
      }
      this.hoverDirty = true
      this.wake(false)
    }
    this.onPointerUpBound = () => {
      this.pointerDown = false
      this.wake(false)
    }
    this.onPointerCancelBound = () => {
      this.releaseDragState(false)
    }
    this.onPointerLeaveBound = () => {
      this.pointerDown = false
      if (this.hoveredIndex !== undefined) {
        this.applyHover(undefined)
      }
    }
    this.onWindowBlurBound = () => {
      this.releaseDragState(true)
    }
    this.onVisibilityChangeBound = () => {
      if (document.hidden) {
        this.releaseDragState(true)
      }
    }
    this.onDprChangeBound = () => {
      this.watchDevicePixelRatio()
      this.syncPixelRatio()
    }
    this.onWheelBound = () => {
      this.transitionUntil = Math.max(this.transitionUntil, performance.now() + 260)
      this.wake(true)
    }

    this.pixelRatio = getDevicePixelRatio()
    this.initGraph()
  }

  private watchDevicePixelRatio() {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    if (this.dprMediaQuery) {
      this.dprMediaQuery.removeEventListener('change', this.onDprChangeBound)
      this.dprMediaQuery = null
    }
    const mq = window.matchMedia(`(resolution: ${getDevicePixelRatio()}dppx)`)
    mq.addEventListener('change', this.onDprChangeBound)
    this.dprMediaQuery = mq
  }

  private syncPixelRatio() {
    const next = getDevicePixelRatio()
    if (Math.abs(next - this.pixelRatio) < 0.001) return
    this.pixelRatio = next
    if (this.graph && this.ready) {
      this.graph.setConfigPartial({ pixelRatio: next })
      this.graph.renderOneFrame()
      this.drawLabels()
      this.graceFrames = Math.max(this.graceFrames, 2)
      this.wake(true)
    }
  }

  private releaseDragState(clearHover: boolean) {
    if (this.releasingDrag) return
    this.releasingDrag = true
    try {
      const wasDragging = this.pointerDown || this.interacting || this.draggedIndex !== undefined
      this.pointerDown = false
      this.didDrag = false
      this.interacting = false
      this.draggedIndex = undefined
      this.pendingDragSpacePos = null
      this.appliedDragSpacePos = null
      if (clearHover && this.hoveredIndex !== undefined) {
        this.applyHover(undefined)
      }
      if (wasDragging && typeof window !== 'undefined') {
        // End any active d3-drag / cosmos.gl drag gesture whose pointerup was swallowed by blur/tab switch.
        window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: window }))
        this.graceFrames = Math.max(this.graceFrames, 2)
        this.refreshPositions(true)
        this.wake(true)
      }
    } finally {
      this.releasingDrag = false
    }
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
    window.addEventListener('pointercancel', this.onPointerCancelBound, { passive: true })
    this.container.addEventListener('pointerleave', this.onPointerLeaveBound, { passive: true })
    window.addEventListener('blur', this.onWindowBlurBound)
    document.addEventListener('visibilitychange', this.onVisibilityChangeBound)
    this.container.addEventListener('wheel', this.onWheelBound, { passive: true })
    this.watchDevicePixelRatio()

    this.resizeObserver = new ResizeObserver(() => {
      if (this.destroyed) return
      this.syncPixelRatio()
      // Resize clears the 2D canvas immediately; redraw synchronously so labels do not flicker blank while resizing.
      if (this.graph && this.ready) {
        this.needsResizeRedraw = false
        this.lastFrameAt = performance.now()
        this.graph.renderOneFrame()
        if (this.draggedIndex !== undefined) {
          if (this.subgraph && this.subgraph.nodeCount <= SYNC_POSITION_READ_MAX_NODES) {
            this.syncPositionsNow()
          } else {
            this.applyActiveDragPositionToCache()
          }
        }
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
      pixelRatio: this.pixelRatio,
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
      linkDefaultColor: getDefaultLinkColor(this.theme),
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
          const coords = extractDragScreenCoords(event)
          if (coords) {
            const spacePos = this.graph.screenToSpacePosition(coords)
            if (Number.isFinite(spacePos[0]) && Number.isFinite(spacePos[1])) {
              this.pendingDragSpacePos = spacePos
              if (!this.appliedDragSpacePos) {
                this.appliedDragSpacePos = spacePos
              }
            }
          }
          // Keep neighbors responsive throughout long drags instead of decaying to a stop.
          if (this.subgraph && this.subgraph.nodeCount <= SYNC_POSITION_READ_MAX_NODES) {
            this.settleEmitted = false
            this.simActive = true
            this.graph.start(DRAG_WAKE_ALPHA)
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
    const shouldReheat = options?.reheat ?? !allCached
    const reheatAlpha = options?.reheat === true ? 0.85 : (mostlyCached ? 0.2 : 0.85)
    this.pendingFit = options?.fit ?? true
    this.pendingReheat = shouldReheat
    this.pendingAllCached = allCached

    if (this.graph && this.ready) {
      this.uploadSubgraph(subgraph, initialPositions, this.pendingFit, shouldReheat, allCached, reheatAlpha)
    }
  }

  private uploadSubgraph(
    subgraph: GraphSubgraph,
    positions: Float32Array | null,
    fit: boolean,
    reheat = true,
    allCached = false,
    reheatAlpha = 0.85,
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
      const alpha = reheat ? reheatAlpha : 0.08
      this.settleEmitted = false
      this.simActive = true
      graph.render(alpha, 0)
      graph.unpause()
      // Only force a pre-fit frame when we are about to fit immediately.
      if (fit) graph.renderOneFrame()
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

    const { colors, sizes, linkColors } = computeAppearanceArrays(subgraph, this.theme, this.colorGroups)
    this.pointSizes = sizes
    this.pointColors = colors
    graph.setPointColors(colors)
    graph.setPointSizes(sizes)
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
      const { neighbors, highlightedPoints, highlightedLinks } = computeHoverHighlights(subgraph, index)
      this.hoveredNeighbors = neighbors
      this.focusIndex = index
      this.focusNeighbors = neighbors

      graph.setConfigPartial({
        highlightedPointIndices: highlightedPoints,
        highlightedLinkIndices: highlightedLinks,
        ...computeGreyoutOpacities(this.hoverBlend),
      })
    }

    // Hover transitions redraw smoothly without reheating the simulation.
    this.graceFrames = Math.max(this.graceFrames, 2)
    this.wake(true)
  }

  private stepHoverTransition(now: number): boolean {
    const target = this.hoveredIndex !== undefined ? 1 : 0
    if (this.hoverAnimLastAt === 0) this.hoverAnimLastAt = now
    const dt = now - this.hoverAnimLastAt
    this.hoverAnimLastAt = now

    const { blend, settled } = advanceHoverBlend(this.hoverBlend, target, dt)
    if (settled) {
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

    this.hoverBlend = blend
    this.applyHoverGreyoutUniforms()
    return this.hoverBlend !== target
  }

  private applyHoverGreyoutUniforms() {
    if (!this.graph || !this.ready || this.focusIndex === undefined) return
    this.graph.setConfigPartial(computeGreyoutOpacities(this.hoverBlend))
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
      linkDefaultColor: getDefaultLinkColor(theme),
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
    writeDragPositionToCache(this.draggedIndex, this.appliedDragSpacePos, this.positionsCache)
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

      const dragMoved = this.draggedIndex !== undefined
        && this.pendingDragSpacePos !== null
        && (
          !this.appliedDragSpacePos
          || this.appliedDragSpacePos[0] !== this.pendingDragSpacePos[0]
          || this.appliedDragSpacePos[1] !== this.pendingDragSpacePos[1]
        )
      const isSyncGraph = Boolean(this.subgraph && this.subgraph.nodeCount <= SYNC_POSITION_READ_MAX_NODES)

      // In cosmos.gl, points.drag() writes store.mousePosition to currentPositionFbo AFTER drawToRenderPass().
      // Re-draw once without advancing physics when dragging moved so WebGL and the 2D overlay share the exact same
      // post-drag node position and camera transform in this frame.
      if (dragMoved && isSyncGraph) {
        const wasSimActive = this.simActive
        if (wasSimActive) this.graph.pause()
        this.graph.renderOneFrame()
        if (wasSimActive) this.graph.unpause()
      }

      if (this.draggedIndex !== undefined && this.pendingDragSpacePos) {
        this.appliedDragSpacePos = this.pendingDragSpacePos
      }

      if (this.simActive || (this.draggedIndex !== undefined && isSyncGraph)) {
        if (isSyncGraph) {
          this.syncPositionsNow()
        } else {
          this.refreshPositionsAsync(false)
        }
        if (this.simActive && (!this.graph.isSimulationRunning || this.graph.progress >= 0.99)) {
          this.finishSimulation()
        }
      }

      if (this.draggedIndex !== undefined && !isSyncGraph) {
        this.applyActiveDragPositionToCache()
      }

      if (needsLabelDraw || this.dirty || this.graceFrames > 0) {
        this.drawLabels()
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
    if (this.dprMediaQuery) {
      this.dprMediaQuery.removeEventListener('change', this.onDprChangeBound)
      this.dprMediaQuery = null
    }
    this.container.removeEventListener('pointerdown', this.onPointerDownBound)
    this.container.removeEventListener('pointermove', this.onPointerMoveBound)
    window.removeEventListener('pointerup', this.onPointerUpBound)
    window.removeEventListener('pointercancel', this.onPointerCancelBound)
    this.container.removeEventListener('pointerleave', this.onPointerLeaveBound)
    window.removeEventListener('blur', this.onWindowBlurBound)
    document.removeEventListener('visibilitychange', this.onVisibilityChangeBound)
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
