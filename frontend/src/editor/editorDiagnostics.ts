/**
 * Opt-in, passive Editor Diagnostic Mode (#21).
 *
 * Strictly dev/test-only: NoteEditor.svelte only dynamically imports this
 * module behind `import.meta.env.DEV` when explicitly enabled via
 * `window.__PYNEPAD_EDITOR_DIAGNOSTICS__?.enabled === true` or
 * `import.meta.env.VITE_EDITOR_DIAGNOSTICS === '1'`.
 *
 * Phase 1 invariants:
 * - NEVER calls coordsAtPos, requestMeasure, dispatch, focus, scroll,
 *   selection mutation, style writes, or forced repaints.
 * - NEVER records keys, input.data, composition.data, document text,
 *   selected text, HTML, filenames, file paths, or clipboard content.
 * - Batches writes and swallows logging errors so editing is never disrupted.
 *
 * Phase 2 overlay (default OFF):
 * - Two thin `pointer-events: none` lines outside text layout:
 *   green = independent DOM Range reference, red = drawn `.cm-cursor`.
 */

import { syntaxTree } from '@codemirror/language'
import type { EditorView, ViewUpdate } from '@codemirror/view'

export interface EditorDiagnosticsConfig {
  enabled?: boolean
  endpoint?: string
  overlay?: boolean
  appVersion?: string
  revision?: string
  buildLabel?: string
  flushIntervalMs?: number
  onRecords?: (records: DiagnosticRecord[]) => void
}

export interface DiagnosticRect {
  left: number
  top: number
  right: number
  bottom: number
  width: number
  height: number
}

export interface DiagnosticDeltas {
  dx: number
  dtop: number
  dbottom: number
  dheight: number
}

export interface DiagnosticRecord {
  type: 'session_start' | 'event' | 'sample' | 'anomaly' | 'session_summary'
  seq: number
  t_ms: number
  tx_id: number
  editor_id: string
  event?: string
  phase?: 'immediate' | 'raf_1' | 'raf_2' | 'raf_3' | 'settled_500ms'
  frame_index?: number
  input_type?: string
  inserted_count?: number
  deleted_count?: number
  is_composing?: boolean
  has_focus?: boolean
  mode?: string
  surface?: string
  node_type?: string
  prev_node_type?: string
  next_node_type?: string
  anchor?: number
  head?: number
  line?: number
  col?: number
  line_count?: number
  selection_empty?: boolean
  selection_ranges?: number
  active_line_classes?: string[]
  syntax_visibility?: 'visible' | 'hidden' | 'mixed' | 'unknown'
  deco_changed?: boolean
  doc_changed?: boolean
  selection_set?: boolean
  focus_changed?: boolean
  font_family?: string
  font_size?: string
  font_weight?: string
  line_height?: string
  padding?: string
  scroll_top?: number
  scroll_left?: number
  cursor_rect?: DiagnosticRect
  ref_rect?: DiagnosticRect
  deltas?: DiagnosticDeltas
  reliable?: boolean
  ambiguity_reasons?: string[]
  anomaly?: boolean
  anomaly_kind?: 'transient' | 'persisting_500ms'
  superseded?: boolean
  dpr?: number
  zoom?: number
  viewport_w?: number
  viewport_h?: number
  prefers_reduced_motion?: boolean
  webview_ua?: string
  fonts?: string[]
  app_version?: string
  revision?: string
  build_label?: string
  ring_count?: number
  ring_before_count?: number
  ring_after_count?: number
  summary?: {
    total_events: number
    total_samples: number
    reliable_samples: number
    ambiguous_samples: number
    transient_anomalies: number
    persisting_anomalies: number
    last_tx_id: number
  }
}

export interface EditorDiagnosticsHandle {
  onUpdate: (update: ViewUpdate) => void
  destroy: () => void
}

declare global {
  interface Window {
    __PYNEPAD_EDITOR_DIAGNOSTICS__?: EditorDiagnosticsConfig
  }
}

const ANOMALY_THRESHOLD_PX = 2
const RING_WINDOW_MS = 2000
const RING_MAX_SIZE = 240
const MAX_BATCH_SIZE = 40
const DEFAULT_FLUSH_INTERVAL_MS = 1000
const SETTLE_DELAY_MS = 500

let nextEditorNum = 1

function round3(n: number): number {
  return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : 0
}

function toRect(r: DOMRect | DOMRectReadOnly): DiagnosticRect {
  return {
    left: round3(r.left),
    top: round3(r.top),
    right: round3(r.right),
    bottom: round3(r.bottom),
    width: round3(r.width),
    height: round3(r.height),
  }
}

export function resolveDiagnosticsConfig(): EditorDiagnosticsConfig | null {
  try {
    const winCfg = window.__PYNEPAD_EDITOR_DIAGNOSTICS__
    if (winCfg?.enabled === true) {
      return winCfg
    }
    if (import.meta.env.DEV && import.meta.env.VITE_EDITOR_DIAGNOSTICS === '1') {
      const endpoint = (import.meta.env.VITE_EDITOR_DIAGNOSTICS_URL as string | undefined) || undefined
      const overlay = import.meta.env.VITE_EDITOR_DIAGNOSTICS_OVERLAY === '1'
      return {
        enabled: true,
        endpoint,
        overlay,
        buildLabel: 'dev-diagnostics',
      }
    }
    return null
  } catch {
    return null
  }
}

function classifyStructuralNode(view: EditorView, pos: number, lineClasses: string[]): string {
  for (const cls of lineClasses) {
    if (cls === 'cm-lp-fm-line') return 'frontmatter'
    if (cls === 'cm-lp-codeblock' || cls === 'cm-lp-codeblock-start' || cls === 'cm-lp-codeblock-end') return 'codeblock'
    if (cls === 'cm-lp-hr') return 'hr'
    if (cls === 'cm-lp-blockquote') return 'blockquote'
    if (cls === 'cm-lp-heading' || /^cm-lp-h[1-6]$/.test(cls)) return 'heading'
  }
  try {
    const clamped = Math.max(0, Math.min(view.state.doc.length, pos))
    const tree = syntaxTree(view.state)
    let node: ReturnType<typeof tree.resolveInner> | null = tree.resolveInner(clamped, -1)
    while (node) {
      const name = node.name
      if (name === 'ATXHeading1' || name === 'ATXHeading2' || name === 'ATXHeading3' || name === 'ATXHeading4' || name === 'ATXHeading5' || name === 'ATXHeading6' || name === 'SetextHeading1' || name === 'SetextHeading2') {
        return 'heading'
      }
      if (name === 'FencedCode' || name === 'CodeBlock') return 'codeblock'
      if (name === 'Table' || name === 'TableHeader' || name === 'TableRow' || name === 'TableCell') return 'table'
      if (name === 'Blockquote') return 'blockquote'
      if (name === 'BulletList' || name === 'OrderedList' || name === 'ListItem' || name === 'Task') return 'list'
      if (name === 'HorizontalRule') return 'hr'
      if (name === 'InlineCode') return 'inline_code'
      if (name === 'StrongEmphasis') return 'strong'
      if (name === 'Emphasis') return 'emphasis'
      if (name === 'Link' || name === 'Image') return 'link_or_image'
      if (name === 'Paragraph') return 'paragraph'
      node = node.parent
    }
  } catch {
    // Structural classification is best-effort.
  }
  return 'paragraph'
}

function getLineClassesFromElement(el: Element | null): string[] {
  if (!el) return []
  return Array.from(el.classList).filter((c) => c.startsWith('cm-')).slice(0, 24)
}

function detectSyntaxVisibility(lineEl: Element | null): 'visible' | 'hidden' | 'mixed' | 'unknown' {
  if (!lineEl) return 'unknown'
  const syntaxMarks = lineEl.querySelectorAll('.cm-lp-syntax')
  const hiddenCount = lineEl.querySelectorAll('.cm-widgetBuffer').length
  if (syntaxMarks.length > 0 && hiddenCount > 0) return 'mixed'
  if (syntaxMarks.length > 0) return 'visible'
  if (hiddenCount > 0) return 'hidden'
  return 'unknown'
}

function isInsideWidget(node: Node, lineEl: Element): boolean {
  let cur: Node | null = node
  while (cur && cur !== lineEl) {
    if (cur instanceof Element) {
      if (
        cur.getAttribute('contenteditable') === 'false' ||
        cur.classList.contains('cm-widgetBuffer') ||
        cur.classList.contains('cm-lp-code-widget') ||
        cur.classList.contains('cm-table-widget')
      ) {
        return true
      }
    }
    cur = cur.parentNode
  }
  return false
}

interface RefMeasurement {
  rect: DiagnosticRect | null
  ambiguities: string[]
}

function measureIndependentDomRange(
  lineEl: Element,
  targetOffset: number,
  lineLength: number,
): RefMeasurement {
  const ambiguities: string[] = []
  if (lineLength === 0) {
    ambiguities.push('empty_line')
    return { rect: null, ambiguities }
  }
  if (lineEl.querySelector('.cm-lp-syntax') && lineEl.querySelector('.cm-widgetBuffer')) {
    ambiguities.push('hidden_syntax')
  }
  if (lineEl.querySelector('[contenteditable="false"]')) {
    ambiguities.push('widget_present')
  }

  // Walk text nodes in the line to map UTF-16 offset independently of CM coordsAtPos.
  const walker = document.createTreeWalker(lineEl, NodeFilter.SHOW_TEXT)
  let remaining = targetOffset
  let targetNode: Text | null = null
  let targetNodeOffset = 0
  let lastTextNode: Text | null = null
  let totalTextLen = 0
  let current = walker.nextNode()
  while (current) {
    const textNode = current as Text
    if (!isInsideWidget(textNode, lineEl)) {
      const len = textNode.data.length
      totalTextLen += len
      lastTextNode = textNode
      if (targetNode === null && remaining <= len) {
        targetNode = textNode
        targetNodeOffset = remaining
      }
      remaining -= len
    }
    current = walker.nextNode()
  }

  if (targetNode === null) {
    if (lastTextNode && targetOffset === totalTextLen) {
      targetNode = lastTextNode
      targetNodeOffset = lastTextNode.data.length
    } else if (lastTextNode && targetOffset > totalTextLen) {
      ambiguities.push('hidden_syntax')
      ambiguities.push('offset_unmapped')
      return { rect: null, ambiguities }
    } else {
      ambiguities.push('offset_unmapped')
      return { rect: null, ambiguities }
    }
  }

  if (targetNodeOffset !== targetNode.data.length && targetOffset !== lineLength) {
    // Check if the offset sits inside a zero-width widget buffer or hidden mark.
  }

  try {
    const range = document.createRange()
    range.setStart(targetNode, targetNodeOffset)
    range.collapse(true)
    const clientRects = range.getClientRects()
    if (clientRects.length > 1) {
      ambiguities.push('wrap_boundary')
    }
    const r = clientRects.length > 0 ? clientRects[0] : range.getBoundingClientRect()
    if (r.width === 0 && r.height === 0 && r.top === 0 && r.left === 0) {
      ambiguities.push('empty_range_rect')
      return { rect: null, ambiguities }
    }
    return { rect: toRect(r), ambiguities }
  } catch {
    ambiguities.push('range_error')
    return { rect: null, ambiguities }
  }
}

class OverlayController {
  private root: HTMLDivElement | null = null
  private refLine: HTMLDivElement | null = null
  private cursorLine: HTMLDivElement | null = null

  private ensureElements(): boolean {
    if (this.root && this.root.isConnected) return true
    try {
      const root = document.createElement('div')
      root.setAttribute('data-editor-diagnostics-overlay', 'true')
      root.style.position = 'fixed'
      root.style.inset = '0'
      root.style.pointerEvents = 'none'
      root.style.zIndex = '2147483647'
      root.style.overflow = 'hidden'

      const makeLine = (color: string): HTMLDivElement => {
        const line = document.createElement('div')
        line.style.position = 'fixed'
        line.style.width = '1px'
        line.style.pointerEvents = 'none'
        line.style.background = color
        line.style.display = 'none'
        return line
      }

      this.refLine = makeLine('rgba(34, 197, 94, 0.9)')
      this.cursorLine = makeLine('rgba(239, 68, 68, 0.9)')
      root.appendChild(this.refLine)
      root.appendChild(this.cursorLine)
      document.body.appendChild(root)
      this.root = root
      return true
    } catch {
      return false
    }
  }

  update(refRect: DiagnosticRect | null, cursorRect: DiagnosticRect | null): void {
    try {
      if (!this.ensureElements() || !this.refLine || !this.cursorLine) return
      const apply = (el: HTMLDivElement, rect: DiagnosticRect | null) => {
        if (!rect || rect.height <= 0) {
          el.style.display = 'none'
          return
        }
        el.style.left = `${rect.left}px`
        el.style.top = `${rect.top}px`
        el.style.height = `${rect.height}px`
        el.style.display = 'block'
      }
      apply(this.refLine, refRect)
      apply(this.cursorLine, cursorRect)
    } catch {
      // Visual overlay must never disrupt editing.
    }
  }

  destroy(): void {
    try {
      this.root?.remove()
    } catch {
      // Ignore cleanup failures.
    }
    this.root = null
    this.refLine = null
    this.cursorLine = null
  }
}

export function attachEditorDiagnostics(
  view: EditorView,
  context: { getMode: () => string; getSurface: () => string },
  explicitConfig?: EditorDiagnosticsConfig,
): EditorDiagnosticsHandle | null {
  const config = explicitConfig ?? resolveDiagnosticsConfig()
  if (!config?.enabled) return null

  const editorId = `ed-${nextEditorNum++}`
  let seq = 0
  let txId = 0
  let destroyed = false
  let pendingRafId: number | null = null
  let pendingSettleTimer: ReturnType<typeof setTimeout> | null = null
  let pendingRafFramesRemaining = 0
  let pendingRafTxId = 0
  let pendingSettleTxId = 0
  let pendingImmediateQueued = false
  let pendingImmediateTxId = 0
  let activeTxHadEarlyAnomaly = false
  let activeTxHadSettledAnomaly = false

  const flushIntervalMs = config.flushIntervalMs ?? DEFAULT_FLUSH_INTERVAL_MS
  let queue: DiagnosticRecord[] = []
  let ring: DiagnosticRecord[] = []
  let flushTimer: ReturnType<typeof setInterval> | null = null
  let overlay = config.overlay === true ? new OverlayController() : null

  let totalEvents = 0
  let totalSamples = 0
  let reliableSamples = 0
  let ambiguousSamples = 0
  let transientAnomalies = 0
  let persistingAnomalies = 0
  let lastTxId = 0

  const nowMs = () => round3(performance.now())

  const pushToRing = (record: DiagnosticRecord) => {
    const cutoff = record.t_ms - RING_WINDOW_MS
    ring.push(record)
    while (ring.length > RING_MAX_SIZE || (ring.length > 0 && ring[0].t_ms < cutoff)) {
      ring.shift()
    }
  }

  const enqueue = (record: DiagnosticRecord) => {
    if (destroyed) return
    try {
      pushToRing(record)
      queue.push(record)
      if (queue.length >= MAX_BATCH_SIZE) {
        flush(false)
      }
    } catch {
      // Never break editing.
    }
  }

  const makeBase = (type: DiagnosticRecord['type'], overrideTxId?: number): DiagnosticRecord => {
    seq += 1
    return {
      type,
      seq,
      t_ms: nowMs(),
      tx_id: overrideTxId ?? txId,
      editor_id: editorId,
    }
  }

  const flush = (useBeacon: boolean) => {
    if (!queue.length) return
    const batch = queue
    queue = []
    try {
      config.onRecords?.(batch)
    } catch {
      // Ignore callback errors.
    }
    const endpoint = config.endpoint
    if (!endpoint) return
    try {
      const payload = JSON.stringify({ records: batch })
      if (useBeacon && typeof navigator.sendBeacon === 'function') {
        navigator.sendBeacon(endpoint, new Blob([payload], { type: 'text/plain' }))
      } else {
        void fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: payload,
          keepalive: useBeacon,
        }).catch(() => {
          // Swallow transport failures completely.
        })
      }
    } catch {
      // Swallow serialization/transport failures completely.
    }
  }

  const collectLoadedFonts = (): string[] => {
    try {
      const families = new Set<string>()
      document.fonts.forEach((f) => {
        if (f.status === 'loaded' && f.family) {
          families.add(f.family.replace(/^["']|["']$/g, '').slice(0, 64))
        }
      })
      return Array.from(families).slice(0, 24)
    } catch {
      return []
    }
  }

  const measureGeometry = (phase: DiagnosticRecord['phase'], targetTxId: number, frameIndex?: number) => {
    if (destroyed || !view.dom.isConnected) return
    try {
      const state = view.state
      const sel = state.selection
      const main = sel.main
      const head = main.head
      const line = state.doc.lineAt(head)
      const col = head - line.from + 1
      const ambiguities: string[] = []

      if (sel.ranges.length > 1) ambiguities.push('multi_cursor')
      if (!main.empty) ambiguities.push('non_empty_selection')

      // Batch DOM reads together in one pass without calling coordsAtPos or requestMeasure.
      const contentDOM = view.contentDOM
      const scrollDOM = view.scrollDOM
      const cursors = view.dom.querySelectorAll<HTMLElement>('.cm-cursor')
      const cursorRectRaw = cursors.length === 1 ? cursors[0].getBoundingClientRect() : null
      if (cursors.length === 0) ambiguities.push('no_cursor_element')
      if (cursors.length > 1) ambiguities.push('multi_cursor')

      let lineEl: Element | null = contentDOM.querySelector('.cm-activeLine')
      if (!lineEl) {
        try {
          const domPos = view.domAtPos(head)
          const baseEl = domPos.node instanceof Element ? domPos.node : domPos.node.parentElement
          lineEl = baseEl?.closest('.cm-line') ?? null
        } catch {
          lineEl = null
        }
      }
      if (!lineEl) ambiguities.push('line_dom_missing')

      const activeLineClasses = getLineClassesFromElement(lineEl)
      const syntaxVisibility = detectSyntaxVisibility(lineEl)
      const lineStyle = lineEl ? getComputedStyle(lineEl) : getComputedStyle(contentDOM)

      const cursorRect = cursorRectRaw ? toRect(cursorRectRaw) : undefined
      let refRect: DiagnosticRect | undefined
      if (lineEl) {
        const ref = measureIndependentDomRange(lineEl, head - line.from, line.length)
        if (ref.rect) refRect = ref.rect
        for (const reason of ref.ambiguities) {
          if (!ambiguities.includes(reason)) ambiguities.push(reason)
        }
      }

      const prevLine = line.number > 1 ? state.doc.line(line.number - 1) : null
      const nextLine = line.number < state.doc.lines ? state.doc.line(line.number + 1) : null
      const nodeType = classifyStructuralNode(view, head, activeLineClasses)
      const prevNodeType = prevLine ? classifyStructuralNode(view, prevLine.from, []) : 'none'
      const nextNodeType = nextLine ? classifyStructuralNode(view, nextLine.from, []) : 'none'

      const reliable = ambiguities.length === 0 && Boolean(cursorRect) && Boolean(refRect)
      let deltas: DiagnosticDeltas | undefined
      let anomaly = false
      let anomalyKind: DiagnosticRecord['anomaly_kind']

      if (cursorRect && refRect) {
        deltas = {
          dx: round3(cursorRect.left - refRect.left),
          dtop: round3(cursorRect.top - refRect.top),
          dbottom: round3(cursorRect.bottom - refRect.bottom),
          dheight: round3(cursorRect.height - refRect.height),
        }
        if (reliable) {
          // Height/font difference alone does not trigger an anomaly.
          const exceeds =
            Math.abs(deltas.dx) > ANOMALY_THRESHOLD_PX ||
            Math.abs(deltas.dtop) > ANOMALY_THRESHOLD_PX ||
            Math.abs(deltas.dbottom) > ANOMALY_THRESHOLD_PX
          if (exceeds) {
            anomaly = true
            if (phase === 'settled_500ms') {
              anomalyKind = 'persisting_500ms'
              activeTxHadSettledAnomaly = true
              persistingAnomalies += 1
            } else {
              anomalyKind = 'transient'
              activeTxHadEarlyAnomaly = true
            }
          }
        }
      }

      if (overlay) {
        overlay.update(refRect ?? null, cursorRect ?? null)
      }

      totalSamples += 1
      if (reliable) reliableSamples += 1
      else ambiguousSamples += 1

      const record: DiagnosticRecord = {
        ...makeBase('sample', targetTxId),
        phase,
        frame_index: frameIndex,
        mode: context.getMode(),
        surface: context.getSurface(),
        has_focus: view.hasFocus,
        anchor: main.anchor,
        head,
        line: line.number,
        col,
        line_count: state.doc.lines,
        selection_empty: main.empty,
        selection_ranges: sel.ranges.length,
        active_line_classes: activeLineClasses,
        syntax_visibility: syntaxVisibility,
        node_type: nodeType,
        prev_node_type: prevNodeType,
        next_node_type: nextNodeType,
        font_family: lineStyle.fontFamily.slice(0, 128),
        font_size: lineStyle.fontSize,
        font_weight: lineStyle.fontWeight,
        line_height: lineStyle.lineHeight,
        padding: `${lineStyle.paddingTop} ${lineStyle.paddingRight} ${lineStyle.paddingBottom} ${lineStyle.paddingLeft}`,
        scroll_top: round3(scrollDOM.scrollTop),
        scroll_left: round3(scrollDOM.scrollLeft),
        cursor_rect: cursorRect,
        ref_rect: refRect,
        deltas,
        reliable,
        ambiguity_reasons: ambiguities,
        anomaly,
        anomaly_kind: anomalyKind,
        dpr: round3(window.devicePixelRatio || 1),
        viewport_w: window.innerWidth,
        viewport_h: window.innerHeight,
      }
      enqueue(record)

      if (anomaly) {
        const beforeCount = ring.filter((item) => item.t_ms >= record.t_ms - RING_WINDOW_MS && item.seq < record.seq).length
        enqueue({
          ...makeBase('anomaly', targetTxId),
          phase,
          mode: record.mode,
          surface: record.surface,
          node_type: nodeType,
          deltas,
          cursor_rect: cursorRect,
          ref_rect: refRect,
          reliable: true,
          anomaly: true,
          anomaly_kind: anomalyKind,
          ring_count: ring.length,
          ring_before_count: beforeCount,
          ring_after_count: 0,
        })
      }

      if (phase === 'settled_500ms' && activeTxHadEarlyAnomaly && !activeTxHadSettledAnomaly && targetTxId === pendingSettleTxId) {
        transientAnomalies += 1
      }
    } catch {
      // Never disrupt editing.
    }
  }

  const cancelPendingMeasurements = () => {
    if (pendingSettleTimer !== null) {
      clearTimeout(pendingSettleTimer)
      pendingSettleTimer = null
    }
  }

  const scheduleMeasurementsForTx = (targetTxId: number) => {
    if (destroyed) return
    cancelPendingMeasurements()
    activeTxHadEarlyAnomaly = false
    activeTxHadSettledAnomaly = false

    // Batch immediate reads on microtask so same-turn events coalesce.
    pendingImmediateTxId = targetTxId
    if (!pendingImmediateQueued) {
      pendingImmediateQueued = true
      queueMicrotask(() => {
        pendingImmediateQueued = false
        if (destroyed) return
        measureGeometry('immediate', pendingImmediateTxId, 0)
      })
    }

    // Coalesce next 3 animation frames; always attributed to the latest active txId.
    pendingRafTxId = targetTxId
    pendingRafFramesRemaining = 3
    if (pendingRafId === null) {
      const step = () => {
        pendingRafId = null
        if (destroyed || pendingRafFramesRemaining <= 0) return
        const idx = 4 - pendingRafFramesRemaining
        pendingRafFramesRemaining -= 1
        measureGeometry(`raf_${idx}` as DiagnosticRecord['phase'], pendingRafTxId, idx)
        if (pendingRafFramesRemaining > 0 && !destroyed) {
          pendingRafId = requestAnimationFrame(step)
        }
      }
      pendingRafId = requestAnimationFrame(step)
    }

    // 500ms settled check for this exact transaction.
    pendingSettleTxId = targetTxId
    pendingSettleTimer = setTimeout(() => {
      pendingSettleTimer = null
      if (destroyed || pendingSettleTxId !== targetTxId) return
      measureGeometry('settled_500ms', targetTxId)
    }, SETTLE_DELAY_MS)
  }

  const recordDomEvent = (eventName: string, extra?: Partial<DiagnosticRecord>) => {
    if (destroyed) return
    txId += 1
    lastTxId = txId
    totalEvents += 1
    const rec: DiagnosticRecord = {
      ...makeBase('event', txId),
      event: eventName,
      mode: context.getMode(),
      surface: context.getSurface(),
      has_focus: view.hasFocus,
      ...extra,
    }
    enqueue(rec)
    scheduleMeasurementsForTx(txId)
  }

  const onBeforeInput = (e: Event) => {
    const ie = e as InputEvent
    // Privacy: NEVER read ie.data or key values.
    recordDomEvent('beforeinput', {
      input_type: typeof ie.inputType === 'string' ? ie.inputType.slice(0, 64) : 'unknown',
      is_composing: Boolean(ie.isComposing),
    })
  }

  const onInput = (e: Event) => {
    const ie = e as InputEvent
    // Privacy: NEVER read ie.data.
    recordDomEvent('input', {
      input_type: typeof ie.inputType === 'string' ? ie.inputType.slice(0, 64) : 'unknown',
      is_composing: Boolean(ie.isComposing),
    })
  }

  const onCompositionStart = () => {
    recordDomEvent('compositionstart', { is_composing: true })
  }
  const onCompositionUpdate = () => {
    // Privacy: NEVER read CompositionEvent.data.
    recordDomEvent('compositionupdate', { is_composing: true })
  }
  const onCompositionEnd = () => {
    // Privacy: NEVER read CompositionEvent.data.
    recordDomEvent('compositionend', { is_composing: false })
  }

  const onBeforeUnload = () => {
    emitSummary()
    flush(true)
  }

  const emitSummary = () => {
    enqueue({
      ...makeBase('session_summary', lastTxId),
      mode: context.getMode(),
      surface: context.getSurface(),
      ring_count: ring.length,
      summary: {
        total_events: totalEvents,
        total_samples: totalSamples,
        reliable_samples: reliableSamples,
        ambiguous_samples: ambiguousSamples,
        transient_anomalies: transientAnomalies,
        persisting_anomalies: persistingAnomalies,
        last_tx_id: lastTxId,
      },
    })
  }

  const contentDOM = view.contentDOM
  contentDOM.addEventListener('beforeinput', onBeforeInput, { passive: true })
  contentDOM.addEventListener('input', onInput, { passive: true })
  contentDOM.addEventListener('compositionstart', onCompositionStart, { passive: true })
  contentDOM.addEventListener('compositionupdate', onCompositionUpdate, { passive: true })
  contentDOM.addEventListener('compositionend', onCompositionEnd, { passive: true })
  window.addEventListener('beforeunload', onBeforeUnload)
  window.addEventListener('pagehide', onBeforeUnload)

  flushTimer = setInterval(() => flush(false), flushIntervalMs)

  // Session start metadata record.
  enqueue({
    ...makeBase('session_start', 0),
    app_version: config.appVersion ?? 'dev',
    revision: config.revision ?? 'unknown',
    build_label: config.buildLabel ?? 'dev-diagnostics',
    webview_ua: navigator.userAgent.slice(0, 256),
    dpr: round3(window.devicePixelRatio || 1),
    zoom: round3(window.visualViewport?.scale ?? 1),
    viewport_w: window.innerWidth,
    viewport_h: window.innerHeight,
    prefers_reduced_motion: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
    mode: context.getMode(),
    surface: context.getSurface(),
    fonts: collectLoadedFonts(),
  })

  const onUpdate = (update: ViewUpdate) => {
    if (destroyed) return
    if (!update.docChanged && !update.selectionSet && !update.focusChanged && !update.geometryChanged) {
      return
    }
    try {
      let insertedCount = 0
      let deletedCount = 0
      if (update.docChanged) {
        update.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
          deletedCount += toA - fromA
          insertedCount += inserted.length
        })
      }
      const sel = update.state.selection.main
      const line = update.state.doc.lineAt(sel.head)
      txId += 1
      lastTxId = txId
      totalEvents += 1
      const eventName = update.docChanged
        ? 'cm_doc_change'
        : update.focusChanged
          ? 'cm_focus_change'
          : update.selectionSet
            ? 'cm_selection'
            : 'cm_geometry'

      enqueue({
        ...makeBase('event', txId),
        event: eventName,
        doc_changed: update.docChanged,
        selection_set: update.selectionSet,
        focus_changed: update.focusChanged,
        deco_changed: update.viewportChanged || update.docChanged || update.selectionSet,
        inserted_count: insertedCount,
        deleted_count: deletedCount,
        anchor: sel.anchor,
        head: sel.head,
        line: line.number,
        col: sel.head - line.from + 1,
        line_count: update.state.doc.lines,
        selection_empty: sel.empty,
        selection_ranges: update.state.selection.ranges.length,
        has_focus: update.view.hasFocus,
        mode: context.getMode(),
        surface: context.getSurface(),
      })
      scheduleMeasurementsForTx(txId)
    } catch {
      // Never break editing.
    }
  }

  const destroy = () => {
    if (destroyed) return
    emitSummary()
    flush(true)
    destroyed = true
    cancelPendingMeasurements()
    if (pendingRafId !== null) {
      cancelAnimationFrame(pendingRafId)
      pendingRafId = null
    }
    if (flushTimer !== null) {
      clearInterval(flushTimer)
      flushTimer = null
    }
    contentDOM.removeEventListener('beforeinput', onBeforeInput)
    contentDOM.removeEventListener('input', onInput)
    contentDOM.removeEventListener('compositionstart', onCompositionStart)
    contentDOM.removeEventListener('compositionupdate', onCompositionUpdate)
    contentDOM.removeEventListener('compositionend', onCompositionEnd)
    window.removeEventListener('beforeunload', onBeforeUnload)
    window.removeEventListener('pagehide', onBeforeUnload)
    overlay?.destroy()
    overlay = null
  }

  return { onUpdate, destroy }
}
