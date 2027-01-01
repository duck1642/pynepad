import type { GraphSubgraph, GraphTheme } from './types'

export interface LabelRenderOptions {
  subgraph: GraphSubgraph
  theme: GraphTheme
  positions: Float32Array | null
  pointSizes?: Float32Array | null
  pointColors?: Float32Array | null
  sampledIndices?: number[]
  sampledPositions?: number[]
  spaceToScreen: (pos: [number, number]) => [number, number]
  hoveredIndex: number | undefined
  hoveredNeighbors: Set<number> | null
  hoverBlend: number
  drawOverlayNodes: boolean
  width: number
  height: number
  zoomLevel: number
  textFadeThreshold: number
}

const MAX_LABELS = 160
const HALO_PAD_X = 4
const HALO_PAD_Y = 2
const OVERLAP_GAP_X = 6
const OVERLAP_GAP_Y = 3

interface Rect {
  x1: number
  y1: number
  x2: number
  y2: number
}

interface FontMetricsCache {
  key: string
  ascent: number
  descent: number
  inkHeight: number
}

function clamp01(value: number): number {
  if (value <= 0) return 0
  if (value >= 1) return 1
  return value
}

function computeZoomLabelAlpha(zoomLevel: number, threshold: number): number {
  const scale = Math.pow(2, threshold)
  const fadeStart = 0.65 * scale
  const fadeFull = 1.15 * scale
  return clamp01((zoomLevel - fadeStart) / (fadeFull - fadeStart))
}

function rectsOverlap(a: Rect, b: Rect): boolean {
  return !(
    a.x2 + OVERLAP_GAP_X < b.x1
    || b.x2 + OVERLAP_GAP_X < a.x1
    || a.y2 + OVERLAP_GAP_Y < b.y1
    || b.y2 + OVERLAP_GAP_Y < a.y1
  )
}

export class GraphLabelOverlay {
  private canvas: HTMLCanvasElement
  private ctx: CanvasRenderingContext2D | null
  private lastWidth = 0
  private lastHeight = 0
  private lastDpr = 0
  private metricsCache = new Map<string, FontMetricsCache>()
  private labelCache = new Map<string, { text: string; width: number }>()

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas
    this.ctx = canvas.getContext('2d')
  }

  private getFontMetrics(ctx: CanvasRenderingContext2D, font: string, fallbackSize: number): FontMetricsCache {
    const cached = this.metricsCache.get(font)
    if (cached) return cached
    ctx.font = font
    const ref = ctx.measureText('Hg')
    const rawAscent = ref.actualBoundingBoxAscent
    const rawDescent = ref.actualBoundingBoxDescent
    const hasBoxMetrics = Number.isFinite(rawAscent) && Number.isFinite(rawDescent) && rawAscent + rawDescent > 0
    const ascent = hasBoxMetrics ? rawAscent : fallbackSize * 0.4
    const descent = hasBoxMetrics ? rawDescent : fallbackSize * 0.4
    const entry: FontMetricsCache = {
      key: font,
      ascent,
      descent,
      inkHeight: ascent + descent,
    }
    this.metricsCache.set(font, entry)
    return entry
  }

  resize(width: number, height: number) {
    const dpr = Math.min(2, window.devicePixelRatio || 1)
    const pixelW = Math.max(1, Math.round(width * dpr))
    const pixelH = Math.max(1, Math.round(height * dpr))
    if (pixelW === this.lastWidth && pixelH === this.lastHeight && dpr === this.lastDpr) return
    this.lastWidth = pixelW
    this.lastHeight = pixelH
    this.lastDpr = dpr
    this.canvas.width = pixelW
    this.canvas.height = pixelH
  }

  clear() {
    const ctx = this.ctx
    if (!ctx) return
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height)
  }

  render(opts: LabelRenderOptions) {
    const ctx = this.ctx
    const {
      subgraph,
      theme,
      positions,
      pointSizes,
      pointColors,
      width,
      height,
      zoomLevel,
      textFadeThreshold,
      hoveredIndex,
      hoveredNeighbors,
      hoverBlend,
      drawOverlayNodes,
    } = opts
    if (!ctx || width <= 0 || height <= 0) return

    this.resize(width, height)
    const dpr = this.lastDpr || 1
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, width, height)

    if (subgraph.nodeCount === 0) return

    const hasSample = Boolean(opts.sampledIndices && opts.sampledPositions && opts.sampledIndices.length > 0)
    const hasPositions = Boolean(positions && positions.length >= subgraph.nodeCount * 2)
    if (!hasPositions && !hasSample) return

    const normalZoomAlpha = computeZoomLabelAlpha(zoomLevel, textFadeThreshold)
    const showNormalLabels = normalZoomAlpha > 0.02

    // Collect candidate nodes: priority 3 (hovered), 2 (active), 1 (neighbor), 0 (normal by degree).
    const candidates: Array<{ idx: number; priority: number; degree: number; x: number; y: number }> = []
    const added = new Set<number>()

    const tryAdd = (idx: number, sx: number, sy: number, priority: number) => {
      if (idx < 0 || idx >= subgraph.nodeCount || added.has(idx)) return
      if (!Number.isFinite(sx) || !Number.isFinite(sy)) return
      if (sx < -60 || sx > width + 60 || sy < -30 || sy > height + 30) return
      added.add(idx)
      candidates.push({ idx, priority, degree: subgraph.degrees[idx], x: sx, y: sy })
    }

    if (hasPositions && positions) {
      if (hoveredIndex !== undefined) {
        const [sx, sy] = opts.spaceToScreen([positions[hoveredIndex * 2], positions[hoveredIndex * 2 + 1]])
        tryAdd(hoveredIndex, sx, sy, 3)
      }
      if (subgraph.activeIndex >= 0) {
        const ai = subgraph.activeIndex
        const [sx, sy] = opts.spaceToScreen([positions[ai * 2], positions[ai * 2 + 1]])
        tryAdd(ai, sx, sy, 2)
      }
      if (hoveredNeighbors) {
        for (const nb of hoveredNeighbors) {
          const [sx, sy] = opts.spaceToScreen([positions[nb * 2], positions[nb * 2 + 1]])
          tryAdd(nb, sx, sy, 1)
        }
      }
    }

    // For very large graphs with a cosmos sample, use the sampled points; otherwise scan visible nodes.
    if (showNormalLabels) {
      if (hasSample && subgraph.nodeCount > 1500 && opts.sampledIndices && opts.sampledPositions) {
        const sIdx = opts.sampledIndices
        const sPos = opts.sampledPositions
        for (let i = 0; i < sIdx.length; i++) {
          const idx = sIdx[i]
          const [sx, sy] = opts.spaceToScreen([sPos[i * 2], sPos[i * 2 + 1]])
          tryAdd(idx, sx, sy, 0)
        }
      } else if (hasPositions && positions) {
        // Scale minimum degree gently when heavily zoomed out so dense graphs stay calm.
        const densityLimit = subgraph.nodeCount > 400 && zoomLevel < 0.45 ? 1 : 0
        for (let i = 0; i < subgraph.nodeCount; i++) {
          if (added.has(i)) continue
          if (densityLimit > 0 && subgraph.degrees[i] < densityLimit) continue
          const [sx, sy] = opts.spaceToScreen([positions[i * 2], positions[i * 2 + 1]])
          tryAdd(i, sx, sy, 0)
        }
      }
    }

    if (candidates.length === 0) return

    candidates.sort((a, b) => {
      if (a.priority !== b.priority) return b.priority - a.priority
      return b.degree - a.degree
    })

    const fontStack = theme.fontUi || "'Segoe UI', system-ui, sans-serif"
    const baseFontSize = zoomLevel < 0.6 ? 11 : 12
    const zoomPointScale = Math.min(5, Math.max(1, zoomLevel * 0.01))
    const blend = clamp01(hoverBlend)
    const hasHoverFocus = hoveredIndex !== undefined && blend > 0.01

    // Optional crisp hover node scale + static ring on the 2D overlay (only when positions are frame-synced).
    if (drawOverlayNodes && hasHoverFocus && hasPositions && positions) {
      const drawDot = (idx: number, scaleMult: number, withRing: boolean) => {
        if (idx < 0 || idx >= subgraph.nodeCount) return
        const [sx, sy] = opts.spaceToScreen([positions[idx * 2], positions[idx * 2 + 1]])
        if (!Number.isFinite(sx) || !Number.isFinite(sy)) return
        if (sx < -40 || sx > width + 40 || sy < -40 || sy > height + 40) return
        const rawSize = pointSizes && idx < pointSizes.length ? pointSizes[idx] : 5
        const baseR = Math.max(2.5, (rawSize * zoomPointScale) / 2)
        const r = baseR * (1 + (scaleMult - 1) * blend)

        if (withRing) {
          ctx.globalAlpha = 0.92 * blend
          ctx.strokeStyle = theme.accent
          ctx.lineWidth = 1.4
          ctx.beginPath()
          ctx.arc(sx, sy, r + 3, 0, Math.PI * 2)
          ctx.stroke()
        }

        if (idx === hoveredIndex || idx === subgraph.activeIndex) {
          ctx.fillStyle = theme.accent
        } else if (pointColors && idx * 4 + 3 < pointColors.length) {
          const cr = Math.round(pointColors[idx * 4] * 255)
          const cg = Math.round(pointColors[idx * 4 + 1] * 255)
          const cb = Math.round(pointColors[idx * 4 + 2] * 255)
          const ca = pointColors[idx * 4 + 3]
          ctx.fillStyle = `rgba(${cr}, ${cg}, ${cb}, ${ca})`
        } else {
          ctx.fillStyle = theme.accent
        }
        ctx.globalAlpha = 1
        ctx.beginPath()
        ctx.arc(sx, sy, r, 0, Math.PI * 2)
        ctx.fill()
      }

      if (hoveredNeighbors) {
        for (const nb of hoveredNeighbors) {
          drawDot(nb, 1.09, false)
        }
      }
      if (hoveredIndex !== undefined) {
        drawDot(hoveredIndex, 1.24, true)
      }
      ctx.globalAlpha = 1
    }

    const placed: Rect[] = []
    const drawList: Array<{
      c: (typeof candidates)[number]
      text: string
      font: string
      pillX: number
      pillY: number
      pillW: number
      pillH: number
      textX: number
      textY: number
      isStrong: boolean
      isNeighbor: boolean
    }> = []
    let drawn = 0

    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'

    let lastFont = ''
    for (const c of candidates) {
      if (drawn >= MAX_LABELS && c.priority === 0) break

      const isStrong = c.priority >= 2
      const isNeighbor = c.priority === 1
      const fontSize = isStrong ? 12.5 : baseFontSize
      const font = `${isStrong ? 600 : 500} ${fontSize}px ${fontStack}`
      if (!this.metricsCache.has(font)) lastFont = font
      const boxMetrics = this.getFontMetrics(ctx, font, fontSize)

      const rawLabel = subgraph.labels[c.idx]
      const cacheKey = `${font}\0${rawLabel}`
      let cachedLabel = this.labelCache.get(cacheKey)
      if (!cachedLabel) {
        if (lastFont !== font) {
          ctx.font = font
          lastFont = font
        }
        const text = rawLabel.length > 34 ? `${rawLabel.slice(0, 33)}...` : rawLabel
        cachedLabel = { text, width: ctx.measureText(text).width }
        if (this.labelCache.size >= 2000) this.labelCache.clear()
        this.labelCache.set(cacheKey, cachedLabel)
      }
      const { text, width: measuredWidth } = cachedLabel
      const boxW = Math.round(Math.min(220, Math.ceil(measuredWidth) + HALO_PAD_X * 2))
      const boxH = Math.round(Math.ceil(boxMetrics.inkHeight) + HALO_PAD_Y * 2)

      const rawSize = pointSizes && c.idx < pointSizes.length ? pointSizes[c.idx] : 5
      const baseRadius = Math.max(2.5, (rawSize * zoomPointScale) / 2)
      const scaleFactor = drawOverlayNodes && hasHoverFocus
        ? (c.idx === hoveredIndex ? 1 + 0.24 * blend : isNeighbor ? 1 + 0.09 * blend : 1)
        : 1
      const dotRadius = baseRadius * scaleFactor
      const topGap = isStrong ? 9 : 5
      const pillY = Math.round(c.y + dotRadius + topGap)
      if (pillY + boxH > height - 4 || pillY < -6) continue

      const pillX = Math.round(c.x - boxW / 2)
      const rect: Rect = { x1: pillX, y1: pillY, x2: pillX + boxW, y2: pillY + boxH }

      // Always keep hovered and active labels; skip lower-priority labels that overlap placed ones.
      if (c.priority < 2 && placed.some((r) => rectsOverlap(r, rect))) continue
      placed.push(rect)

      const pillCenterY = pillY + boxH / 2
      const textY = Math.round((pillCenterY + (boxMetrics.ascent - boxMetrics.descent) / 2) * dpr) / dpr
      const textX = Math.round((pillX + boxW / 2) * dpr) / dpr

      drawList.push({ c, text, font, pillX, pillY, pillW: boxW, pillH: boxH, textX, textY, isStrong, isNeighbor })
      drawn += 1
    }

    // Paint lowest priority first so active and hovered labels always sit cleanly on top.
    ctx.lineJoin = 'round'
    ctx.miterLimit = 2
    for (let i = drawList.length - 1; i >= 0; i--) {
      const item = drawList[i]
      const { c, text, font, textX, textY, isStrong, isNeighbor } = item
      const restAlpha = c.priority >= 2 ? 1 : subgraph.existing[c.idx] ? 0.92 : 0.68
      const baseAlpha = hasHoverFocus
        ? (isStrong ? 1 : isNeighbor ? restAlpha + (0.96 - restAlpha) * blend : restAlpha * (1 - 0.82 * blend))
        : restAlpha
      const alpha = c.priority === 0 ? baseAlpha * normalZoomAlpha : baseAlpha
      if (alpha <= 0.01) continue

      if (lastFont !== font) {
        ctx.font = font
        lastFont = font
      }
      ctx.globalAlpha = alpha
      ctx.lineWidth = isStrong ? 3 : 2.5
      ctx.strokeStyle = theme.bgPaper
      ctx.strokeText(text, textX, textY, 210)

      ctx.fillStyle = isStrong ? theme.ink : subgraph.existing[c.idx] ? theme.ink : theme.inkMuted
      ctx.fillText(text, textX, textY, 210)
    }

    ctx.globalAlpha = 1
  }
}
