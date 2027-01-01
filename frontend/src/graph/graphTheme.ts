import { matchesGraphColorQuery } from './graphData'
import type { GraphColorGroup, GraphSubgraph, GraphTheme } from './types'

export type Rgba = [number, number, number, number]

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

export function mixRgba(a: Rgba, b: Rgba, t: number, alpha?: number): Rgba {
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

export function getDefaultLinkColor(theme: GraphTheme): Rgba {
  return theme.isDark ? [0.75, 0.72, 0.66, 0.38] : [0.22, 0.2, 0.17, 0.32]
}

export interface GraphAppearanceArrays {
  colors: Float32Array
  sizes: Float32Array
  linkColors: Float32Array
}

export function computeAppearanceArrays(
  subgraph: GraphSubgraph,
  theme: GraphTheme,
  colorGroups: GraphColorGroup[],
): GraphAppearanceArrays {
  const K = subgraph.nodeCount
  const colors = new Float32Array(K * 4)
  const sizes = new Float32Array(K)

  const inkMuted = parseCssColorToRgba(theme.inkMuted, [0.66, 0.62, 0.56, 1])
  const ink = parseCssColorToRgba(theme.ink, [0.91, 0.89, 0.84, 1])
  const accent = parseCssColorToRgba(theme.accent, [0.52, 0.73, 0.58, 1])
  const linkTint = parseCssColorToRgba(theme.link, [0.56, 0.8, 0.82, 1])

  const baseNode = mixRgba(inkMuted, ink, theme.isDark ? 0.35 : 0.25, 0.94)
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
      if (colorGroups.length > 0) {
        const path = subgraph.paths[i]
        const label = subgraph.labels[i]
        const nodeTags = subgraph.tags[i]
        for (const group of colorGroups) {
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

  const linkColor = theme.isDark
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

  return { colors, sizes, linkColors }
}
