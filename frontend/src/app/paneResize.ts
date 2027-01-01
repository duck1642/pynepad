export const DEFAULT_FILES_WIDTH = 264
export const DEFAULT_CONTENTS_WIDTH = 224
export const ACTIVITY_WIDTH = 36
export const LAYOUT_CHROME_GAP = 4
export const LAYOUT_HORIZONTAL_PADDING = 10
export const MINIMUM_EDITOR_WIDTH = 300
export const MINIMUM_SPLIT_EDITOR_WIDTH = 368
export const MINIMUM_FILES_WIDTH = 180
export const MINIMUM_CONTENTS_WIDTH = 160
export const MIN_SPLIT_RATIO = 0.2
export const MAX_SPLIT_RATIO = 0.8

export function visiblePanels(width: number, editor: number, files: boolean, contents: boolean, reveal?: 'left' | 'right') {
  const budget = width - ACTIVITY_WIDTH - LAYOUT_HORIZONTAL_PADDING - LAYOUT_CHROME_GAP - editor
  const left = MINIMUM_FILES_WIDTH + LAYOUT_CHROME_GAP
  const right = MINIMUM_CONTENTS_WIDTH + LAYOUT_CHROME_GAP
  if (files && contents && budget >= left + right) return { files, contents }
  if (reveal === 'right' && contents) return { files: false, contents: true }
  const showFiles = files && (budget >= left || reveal === 'left')
  return { files: showFiles, contents: !showFiles && contents && budget >= right && !files }
}

export interface PanelWidths {
  files: number
  contents: number
}

export function clampSplitRatio(ratio: number): number {
  return Math.min(MAX_SPLIT_RATIO, Math.max(MIN_SPLIT_RATIO, ratio))
}

export function computePanelWidths(params: {
  layoutWidth: number
  filePanelOpen: boolean
  showRightPanel: boolean
  filesWidth: number
  contentsWidth: number
  overhead: number
  minEditorWidth: number
}): PanelWidths {
  const { layoutWidth, filePanelOpen, showRightPanel, filesWidth, contentsWidth, overhead, minEditorWidth } = params
  const available = Math.max(0, layoutWidth - overhead - minEditorWidth)
  const files = filePanelOpen
    ? Math.max(0, Math.min(filesWidth, available - (showRightPanel ? MINIMUM_CONTENTS_WIDTH : 0)))
    : 0
  const contents = showRightPanel ? Math.max(0, Math.min(contentsWidth, available - files)) : 0
  return { files, contents }
}

export function clampPanelWidth(params: {
  side: 'left' | 'right'
  width: number
  layoutWidth: number
  overhead: number
  minEditorWidth: number
  currentWidths: PanelWidths
}): number {
  const available = Math.max(0, params.layoutWidth - params.overhead - params.minEditorWidth)
  if (params.side === 'left') {
    return Math.max(MINIMUM_FILES_WIDTH, Math.min(params.width, available - params.currentWidths.contents))
  }
  return Math.max(MINIMUM_CONTENTS_WIDTH, Math.min(params.width, available - params.currentWidths.files))
}

export function beginSplitResize(
  event: PointerEvent,
  host: HTMLElement | null,
  onRatioChange: (ratio: number) => void,
  onDraggingChange: (dragging: boolean) => void,
): void {
  if (event.button !== 0 || !host) return
  event.preventDefault()
  onDraggingChange(true)
  let pendingRatio: number | null = null
  let rafId = 0
  const flush = () => {
    rafId = 0
    if (pendingRatio !== null) {
      const next = pendingRatio
      pendingRatio = null
      onRatioChange(next)
    }
  }
  const onMove = (moveEvent: PointerEvent) => {
    const rect = host.getBoundingClientRect()
    if (rect.width <= 0) return
    const ratio = (moveEvent.clientX - rect.left) / rect.width
    pendingRatio = clampSplitRatio(ratio)
    if (rafId === 0) rafId = requestAnimationFrame(flush)
  }
  const onStop = () => {
    if (rafId !== 0) {
      cancelAnimationFrame(rafId)
      rafId = 0
    }
    flush()
    onDraggingChange(false)
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onStop)
    window.removeEventListener('pointercancel', onStop)
    window.removeEventListener('blur', onStop)
  }
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onStop)
  window.addEventListener('pointercancel', onStop)
  window.addEventListener('blur', onStop)
}

export function handleSplitResizeKeydown(
  event: KeyboardEvent,
  currentRatio: number,
  onRatioChange: (ratio: number) => void,
): void {
  if (event.key === 'ArrowLeft') {
    event.preventDefault()
    onRatioChange(Math.max(MIN_SPLIT_RATIO, +(currentRatio - 0.05).toFixed(2)))
  } else if (event.key === 'ArrowRight') {
    event.preventDefault()
    onRatioChange(Math.min(MAX_SPLIT_RATIO, +(currentRatio + 0.05).toFixed(2)))
  }
}
