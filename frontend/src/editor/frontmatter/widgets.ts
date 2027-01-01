import { foldEffect, unfoldEffect } from '@codemirror/language'
import { EditorView, WidgetType } from '@codemirror/view'
import { extractRawFrontmatterBlock } from '../frontmatter.ts'
import { noteText } from '../noteLineEndings.ts'
import { isReadMode } from '../readModeState.ts'
import type { FrameLineData } from './analysis.ts'
import { liveFrontmatterField, selectionTouches, toggleFrontmatterWrapEffect } from './decorations.ts'

const SVG_WRAP = '<path d="M3 6h18"/><path d="M3 12h15a3 3 0 1 1 0 6h-4"/><polyline points="16 16 14 18 16 20"/><path d="M3 18h7"/>'
const SVG_COPY = '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>'
const SVG_CHECK = '<path d="M20 6 9 17l-5-5"/>'
const SVG_CHEVRON_DOWN = '<polyline points="6 9 12 15 18 9"/>'
const SVG_CHEVRON_RIGHT = '<polyline points="9 18 15 12 9 6"/>'

function makeHeaderIcon(markup: string, size: number): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.9')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  svg.innerHTML = markup
  return svg
}

function buildFrontmatterHeaderBar(view: EditorView, wrapped: boolean, folded: boolean): HTMLElement {
  const bar = document.createElement('div')
  bar.className = 'cm-lp-code-header cm-lp-fm-header'

  const foldBtn = document.createElement('button')
  foldBtn.type = 'button'
  foldBtn.className = 'cm-lp-fm-fold-btn'
  foldBtn.setAttribute('aria-expanded', String(!folded))
  foldBtn.setAttribute('aria-label', folded ? 'Expand frontmatter' : 'Collapse frontmatter')
  foldBtn.title = folded ? 'Expand frontmatter' : 'Collapse frontmatter'
  foldBtn.appendChild(makeHeaderIcon(folded ? SVG_CHEVRON_RIGHT : SVG_CHEVRON_DOWN, 13))
  const label = document.createElement('span')
  label.className = 'cm-lp-code-lang'
  label.textContent = 'Frontmatter'
  foldBtn.appendChild(label)
  foldBtn.addEventListener('mousedown', (event) => {
    event.preventDefault()
    event.stopPropagation()
  })
  foldBtn.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    const fmState = view.state.field(liveFrontmatterField, false)
    const info = fmState?.info
    if (!info || info.kind === 'none') return
    const openLine = view.state.doc.line(info.startLine)
    const from = openLine.to
    const to = info.blockTo
    if (to <= from) return
    if (fmState.folded) {
      view.dispatch({ effects: unfoldEffect.of({ from, to }) })
    } else {
      const targetAnchor = info.blockTo < view.state.doc.length ? Math.min(view.state.doc.length, info.blockTo + 1) : openLine.from
      const touchesFm = selectionTouches(view.state.selection, info.blockFrom, info.blockTo)
      view.dispatch({
        effects: foldEffect.of({ from, to }),
        selection: touchesFm ? { anchor: targetAnchor } : undefined,
      })
    }
  })

  const actions = document.createElement('span')
  actions.className = 'cm-lp-code-actions'

  const wrapBtn = document.createElement('button')
  wrapBtn.type = 'button'
  wrapBtn.className = `cm-lp-code-wrap cm-lp-fm-wrap${wrapped ? ' active' : ''}`
  wrapBtn.setAttribute('aria-label', 'Toggle word wrap')
  wrapBtn.setAttribute('aria-pressed', String(wrapped))
  wrapBtn.title = 'Toggle word wrap'
  wrapBtn.appendChild(makeHeaderIcon(SVG_WRAP, 14))
  wrapBtn.addEventListener('mousedown', (event) => {
    event.preventDefault()
    event.stopPropagation()
  })
  wrapBtn.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    view.dispatch({ effects: toggleFrontmatterWrapEffect.of(null) })
  })

  const copyBtn = document.createElement('button')
  copyBtn.type = 'button'
  copyBtn.className = 'cm-lp-code-copy cm-lp-fm-copy'
  copyBtn.setAttribute('aria-label', 'Copy frontmatter')
  copyBtn.title = 'Copy'
  copyBtn.appendChild(makeHeaderIcon(SVG_COPY, 13))
  copyBtn.addEventListener('mousedown', (event) => {
    event.preventDefault()
    event.stopPropagation()
  })
  copyBtn.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    const raw = extractRawFrontmatterBlock(noteText(view.state))
    if (raw === null) return
    void navigator.clipboard?.writeText(raw).then(() => {
      if (!copyBtn.isConnected) return
      copyBtn.replaceChildren(makeHeaderIcon(SVG_CHECK, 13))
      copyBtn.classList.add('copied')
      window.setTimeout(() => {
        if (!copyBtn.isConnected) return
        copyBtn.replaceChildren(makeHeaderIcon(SVG_COPY, 13))
        copyBtn.classList.remove('copied')
      }, 1500)
    }).catch(console.error)
  })

  actions.append(wrapBtn, copyBtn)
  bar.append(foldBtn, actions)
  return bar
}

export class FrontmatterHeaderWidget extends WidgetType {
  readonly wrapped: boolean
  readonly error: string
  readonly folded: boolean

  constructor(wrapped: boolean, error: string, folded = false) {
    super()
    this.wrapped = wrapped
    this.error = error
    this.folded = folded
  }

  eq(other: FrontmatterHeaderWidget): boolean {
    return other.wrapped === this.wrapped && other.error === this.error && other.folded === this.folded
  }

  toDOM(view: EditorView): HTMLElement {
    const shell = document.createElement('div')
    shell.className = `cm-lp-fm-header-shell${this.folded ? ' cm-lp-fm-header-folded' : ''}`
    shell.contentEditable = 'false'
    shell.appendChild(buildFrontmatterHeaderBar(view, this.wrapped, this.folded))
    if (this.error && !this.folded) {
      const banner = document.createElement('div')
      banner.className = 'cm-lp-fm-invalid-banner'
      banner.title = this.error
      banner.textContent = 'Invalid YAML'
      shell.appendChild(banner)
    }
    return shell
  }

  ignoreEvent(): boolean { return true }
}

const FM_DRAG_CLEANUP = new WeakMap<HTMLElement, () => void>()
const DRAG_THRESHOLD_PX = 4
const AUTOSCROLL_EDGE_PX = 28
const AUTOSCROLL_MAX_STEP_PX = 18

function isOutsideRect(rect: DOMRect, x: number, y: number): boolean {
  return x < rect.left || x > rect.right || y < rect.top || y > rect.bottom
}

function resolveOuterHeadPos(view: EditorView, clientX: number, clientY: number, fallbackPos: number): number {
  const direct = view.posAtCoords({ x: clientX, y: clientY }, false)
  if (direct !== null) return direct
  const rect = view.scrollDOM.getBoundingClientRect()
  const clampedX = Math.max(rect.left + 1, Math.min(rect.right - 1, clientX))
  const clampedY = Math.max(rect.top + 1, Math.min(rect.bottom - 1, clientY))
  const clamped = view.posAtCoords({ x: clampedX, y: clampedY }, false)
  if (clamped !== null) return clamped
  if (clientY < rect.top) return 0
  if (clientY > rect.bottom) return view.state.doc.length
  return fallbackPos
}

function caretPosInElement(root: HTMLElement, clientX: number, clientY: number): { node: Node; offset: number } | null {
  const doc = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null
  }
  let node: Node | null = null
  let offset = 0
  if (typeof doc.caretPositionFromPoint === 'function') {
    const pos = doc.caretPositionFromPoint(clientX, clientY)
    if (pos) { node = pos.offsetNode; offset = pos.offset }
  } else if (typeof document.caretRangeFromPoint === 'function') {
    const range = document.caretRangeFromPoint(clientX, clientY)
    if (range) { node = range.startContainer; offset = range.startOffset }
  }
  if (!node || !root.contains(node)) return null
  return { node, offset }
}

function resolveFrontmatterPos(
  pre: HTMLElement,
  isInvalid: boolean,
  bodyStartPos: number,
  bodyEndPos: number,
  clientX: number,
  clientY: number,
): number {
  const hit = caretPosInElement(pre, clientX, clientY)
  if (hit) {
    if (isInvalid) {
      try {
        const prefix = document.createRange()
        prefix.setStart(pre, 0)
        prefix.setEnd(hit.node, hit.offset)
        return Math.max(bodyStartPos, Math.min(bodyEndPos, bodyStartPos + prefix.toString().length))
      } catch {
        return bodyStartPos
      }
    }
    const el = hit.node instanceof Element ? hit.node : hit.node.parentElement
    const segEl = el?.closest<HTMLElement>('[data-fm-from]')
    if (segEl && segEl.dataset.fmFrom) {
      const base = Number(segEl.dataset.fmFrom)
      const delta = hit.node.nodeType === Node.TEXT_NODE ? hit.offset : 0
      return Math.max(bodyStartPos, Math.min(bodyEndPos, base + delta))
    }
    const rowEl = el?.closest<HTMLElement>('[data-fm-line-to]')
    if (rowEl && rowEl.dataset.fmLineTo) {
      return Math.max(bodyStartPos, Math.min(bodyEndPos, Number(rowEl.dataset.fmLineTo)))
    }
  }
  const rect = pre.getBoundingClientRect()
  if (rect.height > 0 && clientY >= rect.bottom - 4) return bodyEndPos
  return bodyStartPos
}

export class FrontmatterFrameWidget extends WidgetType {
  readonly rawInner: string
  readonly bodyStartPos: number
  readonly bodyEndPos: number
  readonly isInvalid: boolean
  readonly error: string
  readonly lines: FrameLineData[]
  readonly wrapped: boolean
  readonly signature: string

  constructor(
    rawInner: string,
    bodyStartPos: number,
    bodyEndPos: number,
    isInvalid: boolean,
    error: string,
    lines: FrameLineData[],
    wrapped = false,
  ) {
    super()
    this.rawInner = rawInner
    this.bodyStartPos = bodyStartPos
    this.bodyEndPos = bodyEndPos
    this.isInvalid = isInvalid
    this.error = error
    this.lines = lines
    this.wrapped = wrapped
    this.signature = lines
      .map((l) => `${l.lineFrom}:${l.segments.map((s) => `${s.from}-${s.to}:${s.cls ?? ''}:${s.href ?? ''}`).join(',')}`)
      .join('|')
  }

  eq(other: FrontmatterFrameWidget): boolean {
    return (
      other.rawInner === this.rawInner
      && other.bodyStartPos === this.bodyStartPos
      && other.bodyEndPos === this.bodyEndPos
      && other.isInvalid === this.isInvalid
      && other.error === this.error
      && other.wrapped === this.wrapped
      && other.signature === this.signature
    )
  }

  toDOM(view: EditorView): HTMLElement {
    const frame = document.createElement('div')
    frame.className = 'cm-lp-fm-frame'
    frame.contentEditable = 'false'
    frame.appendChild(buildFrontmatterHeaderBar(view, this.wrapped, false))

    if (this.isInvalid) {
      const banner = document.createElement('div')
      banner.className = 'cm-lp-fm-invalid-banner'
      banner.title = this.error
      banner.textContent = 'Invalid YAML'
      frame.appendChild(banner)
    }

    const pre = document.createElement('pre')
    pre.className = `cm-lp-fm-scroll${this.wrapped ? ' cm-lp-fm-wrapped' : ''}`
    pre.tabIndex = -1
    if (this.isInvalid) {
      pre.textContent = this.rawInner
    } else {
      for (let i = 0; i < this.lines.length; i++) {
        const line = this.lines[i]
        const row = document.createElement('span')
        row.className = 'cm-lp-fm-scroll-line'
        row.dataset.fmLineFrom = String(line.lineFrom)
        row.dataset.fmLineTo = String(line.lineTo)
        for (const seg of line.segments) {
          const el = document.createElement('span')
          el.dataset.fmFrom = String(seg.from)
          if (seg.cls) el.className = seg.cls
          if (seg.href) el.setAttribute('data-lp-href', seg.href)
          if (seg.title) el.title = seg.title
          el.textContent = seg.text
          row.appendChild(el)
        }
        if (i < this.lines.length - 1) row.appendChild(document.createTextNode('\n'))
        pre.appendChild(row)
      }
    }

    pre.addEventListener('mousedown', (event) => {
      if (event.button !== 0) return
      const onLink = event.target instanceof Element && Boolean(event.target.closest('[data-lp-href]'))
      const startReadMode = isReadMode(view.state)
      const readOnly = view.state.readOnly || startReadMode
      if (onLink && (readOnly || event.ctrlKey || event.metaKey)) {
        return
      }
      // Keep native text selection inside the passive widget without letting CodeMirror move its selection into the block.
      event.stopPropagation()

      FM_DRAG_CLEANUP.get(frame)?.()

      const startX = event.clientX
      const startY = event.clientY
      let lastX = startX
      let lastY = startY
      let dragging = false
      let handedOff = false
      let cleanedUp = false
      let suppressDestroyCleanup = false
      let lastHeadPos: number | null = null
      let autoScrollRaf = 0

      // Capture the Markdown anchor offset BEFORE any syntax reveal or handoff.
      const anchorPos = resolveFrontmatterPos(
        pre,
        this.isInvalid,
        this.bodyStartPos,
        this.bodyEndPos,
        startX,
        startY,
      )

      const clearNativeSelection = () => {
        const sel = window.getSelection()
        if (sel && sel.rangeCount > 0) sel.removeAllRanges()
      }

      // Clear any pre-existing selection before drag starts so Chromium does not hijack it as dragstart + pointercancel.
      if (!event.shiftKey) {
        const existing = window.getSelection()
        if (existing && !existing.isCollapsed) {
          existing.removeAllRanges()
        }
      }

      const stopAutoScroll = () => {
        if (autoScrollRaf) {
          cancelAnimationFrame(autoScrollRaf)
          autoScrollRaf = 0
        }
      }

      const cleanup = () => {
        if (cleanedUp) return
        cleanedUp = true
        stopAutoScroll()
        window.removeEventListener('pointermove', onPointerMove)
        window.removeEventListener('pointerup', onPointerUp)
        window.removeEventListener('mouseup', onPointerUp)
        window.removeEventListener('pointercancel', cleanup)
        window.removeEventListener('blur', cleanup)
        FM_DRAG_CLEANUP.delete(frame)
      }

      const applyOuterSelection = (headPos: number) => {
        if (!handedOff) {
          handedOff = true
          lastHeadPos = headPos
          clearNativeSelection()
          suppressDestroyCleanup = true
          try {
            view.dispatch({ selection: { anchor: anchorPos, head: headPos }, scrollIntoView: false })
          } finally {
            suppressDestroyCleanup = false
          }
          return
        }
        const sel = window.getSelection()
        if (sel && sel.rangeCount > 0 && !sel.isCollapsed) sel.removeAllRanges()
        if (headPos !== lastHeadPos) {
          lastHeadPos = headPos
          view.dispatch({ selection: { anchor: anchorPos, head: headPos }, scrollIntoView: false })
        }
      }

      const stepAutoScroll = () => {
        autoScrollRaf = 0
        if (cleanedUp || !handedOff) return
        if (!view.dom.isConnected || isReadMode(view.state) !== startReadMode) {
          cleanup()
          return
        }
        const scrollDOM = view.scrollDOM
        const rect = scrollDOM.getBoundingClientRect()
        let delta = 0
        if (lastY < rect.top + AUTOSCROLL_EDGE_PX && scrollDOM.scrollTop > 0) {
          delta = -Math.min(AUTOSCROLL_MAX_STEP_PX, Math.max(2, Math.ceil((rect.top + AUTOSCROLL_EDGE_PX - lastY) * 0.4)))
        } else if (
          lastY > rect.bottom - AUTOSCROLL_EDGE_PX
          && scrollDOM.scrollTop + scrollDOM.clientHeight < scrollDOM.scrollHeight
        ) {
          delta = Math.min(AUTOSCROLL_MAX_STEP_PX, Math.max(2, Math.ceil((lastY - (rect.bottom - AUTOSCROLL_EDGE_PX)) * 0.4)))
        }
        if (delta === 0) return
        scrollDOM.scrollTop += delta
        const headPos = resolveOuterHeadPos(view, lastX, lastY, lastHeadPos ?? anchorPos)
        applyOuterSelection(headPos)
        autoScrollRaf = requestAnimationFrame(stepAutoScroll)
      }

      const scheduleAutoScroll = () => {
        if (!handedOff || autoScrollRaf || cleanedUp) return
        const rect = view.scrollDOM.getBoundingClientRect()
        if (lastY < rect.top + AUTOSCROLL_EDGE_PX || lastY > rect.bottom - AUTOSCROLL_EDGE_PX) {
          autoScrollRaf = requestAnimationFrame(stepAutoScroll)
        }
      }

      const onPointerMove = (moveEvent: PointerEvent) => {
        if (cleanedUp) return
        if (!view.dom.isConnected || isReadMode(view.state) !== startReadMode) {
          cleanup()
          return
        }
        if (moveEvent.buttons === 0) {
          cleanup()
          return
        }
        lastX = moveEvent.clientX
        lastY = moveEvent.clientY
        if (!dragging) {
          if (Math.hypot(lastX - startX, lastY - startY) <= DRAG_THRESHOLD_PX) return
          dragging = true
        }
        if (!handedOff) {
          if (!isOutsideRect(frame.getBoundingClientRect(), lastX, lastY)) {
            return
          }
        }
        moveEvent.preventDefault()
        const headPos = resolveOuterHeadPos(view, lastX, lastY, lastHeadPos ?? anchorPos)
        applyOuterSelection(headPos)
        scheduleAutoScroll()
      }

      const onPointerUp = (upEvent: PointerEvent | MouseEvent) => {
        if (cleanedUp) return
        const wasHandedOff = handedOff
        const wasDragging = dragging
        cleanup()
        if (wasHandedOff) {
          upEvent.preventDefault()
          clearNativeSelection()
          if (!startReadMode && !view.hasFocus) view.focus()
          return
        }
        if (wasDragging) return
        if (readOnly) return
        const sel = window.getSelection()
        if (sel && sel.toString().length > 0) return
        upEvent.preventDefault()
        sel?.removeAllRanges()
        const pos = resolveFrontmatterPos(
          pre,
          this.isInvalid,
          this.bodyStartPos,
          this.bodyEndPos,
          upEvent.clientX,
          upEvent.clientY,
        )
        view.dispatch({ selection: { anchor: pos }, scrollIntoView: false })
        view.focus()
      }

      FM_DRAG_CLEANUP.set(frame, () => {
        if (!suppressDestroyCleanup) cleanup()
      })
      window.addEventListener('pointermove', onPointerMove)
      window.addEventListener('pointerup', onPointerUp)
      window.addEventListener('mouseup', onPointerUp)
      window.addEventListener('pointercancel', cleanup)
      window.addEventListener('blur', cleanup)
    })

    frame.appendChild(pre)
    return frame
  }

  override destroy(dom: HTMLElement): void {
    const stop = FM_DRAG_CLEANUP.get(dom)
    if (stop) {
      stop()
    }
  }

  ignoreEvent(event: Event): boolean {
    if (event.type === 'mousedown' || event.type === 'click' || event.type === 'auxclick') {
      const target = event.target
      if (target instanceof Element && target.closest('[data-lp-href]')) {
        const me = event as MouseEvent
        const inRead = Boolean(target.closest('.read-mode'))
        if (me.button === 1 || (me.button === 0 && (inRead || me.ctrlKey || me.metaKey))) return false
      }
    }
    return true
  }
}

export class FrontmatterInvalidWidget extends WidgetType {
  readonly error: string

  constructor(error: string) {
    super()
    this.error = error
  }

  eq(other: FrontmatterInvalidWidget): boolean {
    return other.error === this.error
  }

  toDOM(): HTMLElement {
    const banner = document.createElement('div')
    banner.className = 'cm-lp-fm-invalid-banner'
    banner.title = this.error
    banner.textContent = 'Invalid YAML'
    return banner
  }

  ignoreEvent(): boolean { return true }
}
