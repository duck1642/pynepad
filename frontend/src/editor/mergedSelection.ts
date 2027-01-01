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

function cssCorner(corner: SelectionCorner): string {
  return corner === 'external' ? `${CORNER_RADIUS}px` : '0'
}

function innerMaskCorner(corner: SelectionCorner): string {
  return corner === 'internal' ? `${CORNER_RADIUS}px` : '0'
}

class MergedSelectionMarker implements LayerMarker {
  private readonly signature: string
  private readonly rects: readonly StyledSelectionRect[]

  constructor(rects: readonly StyledSelectionRect[]) {
    this.rects = rects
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

    const addPiece = (
      left: number,
      top: number,
      width: number,
      height: number,
      kind: 'base' | 'inner-fill' | 'inner-cutout',
      radius: [string, string, string, string] = ['0', '0', '0', '0'],
    ) => {
      const piece = document.createElement('div')
      piece.className = `cm-merged-selection-piece cm-merged-selection-${kind}`
      piece.dataset.selectionPiece = kind
      piece.style.left = `${left}px`
      piece.style.top = `${top}px`
      piece.style.width = `${width}px`
      piece.style.height = `${height}px`
      piece.style.borderTopLeftRadius = radius[0]
      piece.style.borderTopRightRadius = radius[1]
      piece.style.borderBottomRightRadius = radius[2]
      piece.style.borderBottomLeftRadius = radius[3]
      root.appendChild(piece)
    }

    // Draw concave corner extensions first. A paper-colored corner mask leaves
    // the same small rounded notch as the VS Code overlay without changing the
    // editor selection or adding a DOM observer.
    for (const rect of this.rects) {
      const height = rect.bottom - rect.top
      if (rect.topLeft === 'internal' || rect.bottomLeft === 'internal') {
        const left = rect.left - CORNER_RADIUS
        const radius: [string, string, string, string] = [
          '0',
          innerMaskCorner(rect.topLeft),
          innerMaskCorner(rect.bottomLeft),
          '0',
        ]
        addPiece(left, rect.top, CORNER_RADIUS, height, 'inner-fill')
        addPiece(left, rect.top, CORNER_RADIUS, height, 'inner-cutout', radius)
      }
      if (rect.topRight === 'internal' || rect.bottomRight === 'internal') {
        const radius: [string, string, string, string] = [
          innerMaskCorner(rect.topRight),
          '0',
          '0',
          innerMaskCorner(rect.bottomRight),
        ]
        addPiece(rect.right, rect.top, CORNER_RADIUS, height, 'inner-fill')
        addPiece(rect.right, rect.top, CORNER_RADIUS, height, 'inner-cutout', radius)
      }
    }

    for (const rect of this.rects) {
      addPiece(
        rect.left,
        rect.top,
        rect.right - rect.left,
        rect.bottom - rect.top,
        'base',
        [
          cssCorner(rect.topLeft),
          cssCorner(rect.topRight),
          cssCorner(rect.bottomRight),
          cssCorner(rect.bottomLeft),
        ],
      )
    }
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
