import { layer, type EditorView, type LayerMarker, type ViewUpdate } from '@codemirror/view'

class BackdropMarker implements LayerMarker {
  constructor(
    readonly className: string,
    readonly left: number,
    readonly top: number,
    readonly width: number,
    readonly height: number,
  ) {}

  eq(other: LayerMarker): boolean {
    return other instanceof BackdropMarker
      && other.className === this.className
      && Math.abs(other.left - this.left) < 0.5
      && Math.abs(other.top - this.top) < 0.5
      && Math.abs(other.width - this.width) < 0.5
      && Math.abs(other.height - this.height) < 0.5
  }

  draw(): HTMLElement {
    const el = document.createElement('div')
    el.className = this.className
    el.style.left = `${this.left}px`
    el.style.top = `${this.top}px`
    el.style.width = `${this.width}px`
    el.style.height = `${this.height}px`
    return el
  }
}

function collectGroupMarkers(
  view: EditorView,
  lineSelector: string,
  markerClass: string,
  markers: LayerMarker[],
) {
  const scrollRect = view.scrollDOM.getBoundingClientRect()
  const offsetLeft = view.scrollDOM.scrollLeft - scrollRect.left
  const offsetTop = view.scrollDOM.scrollTop - scrollRect.top
  const lines = Array.from(view.contentDOM.children).filter(
    (el): el is HTMLElement => el instanceof HTMLElement && el.classList.contains(lineSelector),
  )
  let groupStart: HTMLElement | null = null
  let groupEnd: HTMLElement | null = null
  let groupLeft = 0
  let groupRight = 0
  let groupTop = 0
  let groupBottom = 0

  const flush = () => {
    if (!groupStart || !groupEnd) return
    const width = groupRight - groupLeft
    const height = groupBottom - groupTop
    if (width > 0.5 && height > 0.5) {
      markers.push(new BackdropMarker(markerClass, groupLeft + offsetLeft, groupTop + offsetTop, width, height))
    }
    groupStart = null
    groupEnd = null
  }

  for (const el of lines) {
    const prev = el.previousElementSibling
    const rect = el.getBoundingClientRect()
    if (groupStart && prev === groupEnd) {
      groupEnd = el
      groupLeft = Math.min(groupLeft, rect.left)
      groupRight = Math.max(groupRight, rect.right)
      groupBottom = Math.max(groupBottom, rect.bottom)
    } else {
      flush()
      groupStart = el
      groupEnd = el
      groupLeft = rect.left
      groupRight = rect.right
      groupTop = rect.top
      groupBottom = rect.bottom
    }
  }
  flush()
}

export function livePreviewBackdropLayer() {
  return layer({
    above: false,
    class: 'cm-lp-block-backdrop-layer',
    update(update: ViewUpdate) {
      return update.docChanged
        || update.selectionSet
        || update.viewportChanged
        || update.geometryChanged
        || update.heightChanged
        || update.focusChanged
    },
    markers(view: EditorView) {
      const markers: LayerMarker[] = []
      collectGroupMarkers(view, 'cm-lp-fm-line', 'cm-lp-backdrop cm-lp-backdrop-fm', markers)
      collectGroupMarkers(view, 'cm-lp-codeblock', 'cm-lp-backdrop cm-lp-backdrop-code', markers)
      return markers
    },
  })
}
