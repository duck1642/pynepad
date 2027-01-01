import { isolateHistory } from '@codemirror/commands'
import { isReadMode } from './readModeState'
import { StateEffect } from '@codemirror/state'
import { EditorView, WidgetType } from '@codemirror/view'
import { icons } from '../components/icons'
import type { LocalMediaKind } from '../app/media'
import type { MarkdownNoteEmbedData } from '../app/markdownNoteEmbeds'
import type { TextEmbedViewData } from './textEmbedView'
import { createTextEmbedView } from './textEmbedView'

export const toggleCodeWrapEffect = StateEffect.define<number>()
export const enterEmptyFenceEffect = StateEffect.define<{ openLineTo: number; closeLineFrom: number } | null>()

export function makeIconSvg(name: keyof typeof icons, size = 13): SVGSVGElement {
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
  // Static SVG paths from ./icons, never workspace data.
  svg.innerHTML = icons[name]
  return svg
}

export class BulletWidget extends WidgetType {
  eq(): boolean { return true }
  toDOM(): HTMLElement {
    const span = document.createElement('span')
    span.className = 'cm-lp-bullet'
    span.textContent = '•'
    span.setAttribute('aria-hidden', 'true')
    return span
  }
}

export class TaskCheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean, readonly fallbackPos: number) {
    super()
  }

  eq(other: TaskCheckboxWidget): boolean {
    return other.checked === this.checked && other.fallbackPos === this.fallbackPos
  }

  toDOM(view: EditorView): HTMLElement {
    const input = document.createElement('input')
    input.type = 'checkbox'
    input.className = 'cm-lp-checkbox'
    input.checked = this.checked
    input.setAttribute('aria-label', this.checked ? 'Completed task' : 'Incomplete task')
    input.addEventListener('mousedown', (event) => {
      event.preventDefault()
      event.stopPropagation()
    })
    input.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      if (view.state.readOnly) return
      let pos = this.fallbackPos
      try {
        pos = view.posAtDOM(input, 0)
      } catch {
        // Fall back to captured marker position if DOM lookup is unavailable.
      }
      const docSlice = view.state.sliceDoc(pos, pos + 3)
      if (!/^\[[ xX]\]$/.test(docSlice)) return
      const next = docSlice[1] === ' ' ? '[x]' : '[ ]'
      view.dispatch({
        changes: { from: pos, to: pos + 3, insert: next },
        annotations: isolateHistory.of('full'),
      })
      view.focus()
    })
    return input
  }

  ignoreEvent(): boolean { return true }
}

export class CodeHeaderWidget extends WidgetType {
  constructor(
    readonly lang: string,
    readonly code: string,
    readonly blockFrom: number,
    readonly wrapped: boolean,
  ) {
    super()
  }

  eq(other: CodeHeaderWidget): boolean {
    return (
      other.lang === this.lang
      && other.code === this.code
      && other.blockFrom === this.blockFrom
      && other.wrapped === this.wrapped
    )
  }

  toDOM(view: EditorView): HTMLElement {
    const bar = document.createElement('span')
    bar.className = 'cm-lp-code-header'
    const label = document.createElement('span')
    label.className = 'cm-lp-code-lang'
    label.textContent = this.lang || 'code'

    const actions = document.createElement('span')
    actions.className = 'cm-lp-code-actions'

    const wrapButton = document.createElement('button')
    wrapButton.type = 'button'
    wrapButton.className = this.wrapped ? 'cm-lp-code-wrap active' : 'cm-lp-code-wrap'
    wrapButton.setAttribute('aria-label', 'Toggle word wrap')
    wrapButton.setAttribute('aria-pressed', String(this.wrapped))
    wrapButton.title = 'Toggle word wrap'
    wrapButton.appendChild(makeIconSvg('wrap-text', 14))
    wrapButton.addEventListener('mousedown', (event) => {
      event.preventDefault()
      event.stopPropagation()
    })
    wrapButton.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      view.dispatch({ effects: toggleCodeWrapEffect.of(this.blockFrom) })
    })

    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'cm-lp-code-copy'
    button.setAttribute('aria-label', 'Copy code')
    button.title = 'Copy'
    button.appendChild(makeIconSvg('copy', 13))
    button.addEventListener('mousedown', (event) => {
      event.preventDefault()
      event.stopPropagation()
    })
    button.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      void navigator.clipboard?.writeText(this.code).then(() => {
        if (!button.isConnected) return
        button.replaceChildren(makeIconSvg('check', 13))
        button.classList.add('copied')
        window.setTimeout(() => {
          if (!button.isConnected) return
          button.replaceChildren(makeIconSvg('copy', 13))
          button.classList.remove('copied')
        }, 1500)
      }).catch(console.error)
    })

    actions.append(wrapButton, button)
    bar.append(label, actions)
    return bar
  }

  ignoreEvent(): boolean { return true }
}

function caretPointInCode(codeEl: HTMLElement, clientX: number, clientY: number): { node: Node; offset: number } | null {
  const doc = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null
  }
  let node: Node | null = null
  let offset = 0
  if (typeof doc.caretPositionFromPoint === 'function') {
    const pos = doc.caretPositionFromPoint(clientX, clientY)
    if (pos) {
      node = pos.offsetNode
      offset = pos.offset
    }
  } else if (typeof document.caretRangeFromPoint === 'function') {
    const range = document.caretRangeFromPoint(clientX, clientY)
    if (range) {
      node = range.startContainer
      offset = range.startOffset
    }
  }
  if (!node || !codeEl.contains(node)) return null
  return { node, offset }
}

export class CodeBlockWidget extends WidgetType {
  constructor(
    readonly lang: string,
    readonly code: string,
    readonly blockFrom: number,
    readonly bodyStart: number,
    readonly bodyEnd: number,
    readonly bodyLineFrom: number,
    readonly bodyLineCount: number,
    readonly hasClosingFence: boolean,
    readonly onHighlightCode?: (codeEl: HTMLElement, lang: string) => void,
  ) {
    super()
  }

  eq(other: CodeBlockWidget): boolean {
    return (
      other.lang === this.lang
      && other.code === this.code
      && other.blockFrom === this.blockFrom
      && other.bodyStart === this.bodyStart
      && other.bodyEnd === this.bodyEnd
      && other.bodyLineFrom === this.bodyLineFrom
      && other.bodyLineCount === this.bodyLineCount
      && other.hasClosingFence === this.hasClosingFence
    )
  }

  toDOM(view: EditorView): HTMLElement {
    const frame = document.createElement('div')
    frame.className = 'cm-lp-codeblock-frame'
    frame.contentEditable = 'false'
    frame.dataset.hasClosingFence = String(this.hasClosingFence)

    const bar = document.createElement('span')
    bar.className = 'cm-lp-code-header'
    const label = document.createElement('span')
    label.className = 'cm-lp-code-lang'
    label.textContent = this.lang || 'code'

    const actions = document.createElement('span')
    actions.className = 'cm-lp-code-actions'

    const wrapButton = document.createElement('button')
    wrapButton.type = 'button'
    wrapButton.className = 'cm-lp-code-wrap'
    wrapButton.setAttribute('aria-label', 'Toggle word wrap')
    wrapButton.setAttribute('aria-pressed', 'false')
    wrapButton.title = 'Toggle word wrap'
    wrapButton.appendChild(makeIconSvg('wrap-text', 14))
    wrapButton.addEventListener('mousedown', (event) => {
      event.preventDefault()
      event.stopPropagation()
    })
    wrapButton.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      view.dispatch({ effects: toggleCodeWrapEffect.of(this.blockFrom) })
    })

    const copyButton = document.createElement('button')
    copyButton.type = 'button'
    copyButton.className = 'cm-lp-code-copy'
    copyButton.setAttribute('aria-label', 'Copy code')
    copyButton.title = 'Copy'
    copyButton.appendChild(makeIconSvg('copy', 13))
    copyButton.addEventListener('mousedown', (event) => {
      event.preventDefault()
      event.stopPropagation()
    })
    copyButton.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      void navigator.clipboard?.writeText(this.code).then(() => {
        if (!copyButton.isConnected) return
        copyButton.replaceChildren(makeIconSvg('check', 13))
        copyButton.classList.add('copied')
        window.setTimeout(() => {
          if (!copyButton.isConnected) return
          copyButton.replaceChildren(makeIconSvg('copy', 13))
          copyButton.classList.remove('copied')
        }, 1500)
      }).catch(console.error)
    })

    actions.append(wrapButton, copyButton)
    bar.append(label, actions)

    const pre = document.createElement('pre')
    pre.className = 'cm-lp-codeblock cm-lp-codeblock-scroll'
    pre.tabIndex = -1
    const codeEl = document.createElement('code')
    codeEl.textContent = this.code
    pre.appendChild(codeEl)
    if (this.lang && this.onHighlightCode) {
      this.onHighlightCode(codeEl, this.lang)
    }

    pre.addEventListener('mousedown', (event) => {
      if (event.button !== 0) return
      event.stopPropagation()
      if (view.state.readOnly || isReadMode(view.state)) return
      const startX = event.clientX
      const startY = event.clientY
      const onMouseUp = (upEvent: MouseEvent) => {
        window.removeEventListener('mouseup', onMouseUp)
        const moved = Math.hypot(upEvent.clientX - startX, upEvent.clientY - startY)
        if (moved > 4) return
        const sel = window.getSelection()
        if (sel && sel.toString().length > 0) return
        upEvent.preventDefault()
        sel?.removeAllRanges()

        if (this.bodyLineCount === 0) {
          const openLine = view.state.doc.lineAt(this.blockFrom)
          if (this.hasClosingFence && openLine.number < view.state.doc.lines) {
            const closeLineFrom = view.state.doc.line(openLine.number + 1).from
            view.dispatch({
              selection: { anchor: closeLineFrom },
              effects: enterEmptyFenceEffect.of({ openLineTo: openLine.to, closeLineFrom }),
              scrollIntoView: false,
            })
          } else {
            view.dispatch({ selection: { anchor: openLine.to }, scrollIntoView: false })
          }
          view.focus()
          return
        }

        const clampedStart = Math.max(0, Math.min(view.state.doc.length, this.bodyStart))
        const clampedEnd = Math.max(clampedStart, Math.min(view.state.doc.length, this.bodyEnd))
        let pos: number | null = null
        const point = caretPointInCode(codeEl, upEvent.clientX, upEvent.clientY)
        if (point) {
          try {
            const prefix = document.createRange()
            prefix.setStart(codeEl, 0)
            prefix.setEnd(point.node, point.offset)
            const rawLen = prefix.toString().length
            if (rawLen >= 0 && rawLen <= this.code.length) {
              pos = Math.min(clampedEnd, Math.max(clampedStart, clampedStart + rawLen))
            }
          } catch {
            pos = null
          }
        }
        if (pos === null) {
          const rect = codeEl.getBoundingClientRect()
          const computed = getComputedStyle(pre)
          const lineHeight = parseFloat(computed.lineHeight) || 22
          const relY = Math.max(0, upEvent.clientY - rect.top)
          const lineOffset = Math.min(
            Math.max(0, this.bodyLineCount - 1),
            Math.floor(relY / lineHeight),
          )
          const targetLineNumber = Math.min(
            view.state.doc.lines,
            Math.max(1, this.bodyLineFrom + lineOffset),
          )
          const line = view.state.doc.line(targetLineNumber)
          const rawPos = upEvent.clientX > rect.right ? line.to : line.from
          pos = Math.min(clampedEnd, Math.max(clampedStart, rawPos))
        }
        view.dispatch({ selection: { anchor: pos }, scrollIntoView: false })
        view.focus()
      }
      window.addEventListener('mouseup', onMouseUp)
    })

    frame.append(bar, pre)
    return frame
  }

  ignoreEvent(): boolean { return true }
}

const IMAGE_HEIGHT_CACHE = new Map<string, number>()
const DEFAULT_IMAGE_HEIGHT = 180

export class ImageWidget extends WidgetType {
  constructor(readonly src: string, readonly alt: string, readonly source: string, readonly sourceOffset: number) {
    super()
  }

  eq(other: ImageWidget): boolean {
    return other.src === this.src && other.alt === this.alt && other.source === this.source && other.sourceOffset === this.sourceOffset
  }

  override get estimatedHeight(): number {
    return IMAGE_HEIGHT_CACHE.get(this.src) ?? DEFAULT_IMAGE_HEIGHT
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('div')
    wrap.className = 'cm-lp-image-block'
    wrap.addEventListener('mousedown', (event) => {
      if (event.button !== 0) return
      const line = view.state.doc.lineAt(view.posAtDOM(wrap))
      const offset = line.text.slice(this.sourceOffset, this.sourceOffset + this.source.length) === this.source
        ? this.sourceOffset : -1
      if (offset < 0) return
      event.preventDefault()
      view.dispatch({ selection: { anchor: line.from + offset, head: line.from + offset + this.source.length } })
      view.focus()
    })
    wrap.style.minHeight = `${IMAGE_HEIGHT_CACHE.get(this.src) ?? DEFAULT_IMAGE_HEIGHT}px`
    const img = document.createElement('img')
    img.src = this.src
    img.alt = this.alt
    img.loading = 'lazy'
    img.addEventListener('load', () => {
      wrap.style.minHeight = ''
      if (img.naturalHeight > 0 && img.clientHeight > 0) {
        IMAGE_HEIGHT_CACHE.set(this.src, img.clientHeight)
        if (IMAGE_HEIGHT_CACHE.size > 100) {
          const first = IMAGE_HEIGHT_CACHE.keys().next().value
          if (first) IMAGE_HEIGHT_CACHE.delete(first)
        }
      }
      view.requestMeasure()
    })
    img.addEventListener('error', () => {
      wrap.style.minHeight = ''
      wrap.classList.add('broken')
      img.remove()
      const fallback = document.createElement('span')
      fallback.className = 'cm-lp-image-fallback'
      fallback.textContent = this.alt ? `Image unavailable: ${this.alt}` : 'Image unavailable'
      wrap.appendChild(fallback)
      view.requestMeasure()
    })
    wrap.appendChild(img)
    return wrap
  }

  ignoreEvent(): boolean { return true }
}

export class MediaWidget extends WidgetType {
  constructor(readonly src: string, readonly alt: string, readonly kind: LocalMediaKind) {
    super()
  }

  eq(other: MediaWidget): boolean {
    return other.src === this.src && other.alt === this.alt && other.kind === this.kind
  }

  override get estimatedHeight(): number {
    return this.kind === 'video' ? 220 : 60
  }

  toDOM(): HTMLElement {
    const wrap = document.createElement('div')
    wrap.className = `cm-lp-media-block cm-lp-${this.kind}-block`
    const media = document.createElement(this.kind)
    media.className = `cm-lp-${this.kind}`
    media.controls = true
    media.preload = 'metadata'
    media.setAttribute('aria-label', this.alt || `${this.kind} attachment`)
    if (this.kind === 'video') media.setAttribute('playsinline', '')
    media.addEventListener('error', () => {
      const fallback = document.createElement('span')
      fallback.className = 'cm-lp-media-fallback'
      fallback.textContent = `${this.kind === 'audio' ? 'Audio' : 'Video'} unavailable: file missing or format unsupported.`
      wrap.replaceChildren(fallback)
    }, { once: true })
    media.src = this.src
    wrap.appendChild(media)
    return wrap
  }

  override destroy(dom: HTMLElement): void {
    const media = dom.querySelector<HTMLMediaElement>('audio,video')
    if (!media) return
    media.pause()
    media.removeAttribute('src')
    media.load()
  }

  ignoreEvent(): boolean { return true }
}

export class AttachmentLinkWidget extends WidgetType {
  constructor(
    readonly source: string,
    readonly label: string,
    readonly onOpen: (source: string) => void | Promise<void>,
  ) {
    super()
  }

  eq(other: AttachmentLinkWidget): boolean {
    return other.source === this.source && other.label === this.label
  }

  toDOM(): HTMLElement {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'cm-lp-attachment-link'
    button.setAttribute('aria-label', `Open PDF: ${this.label || this.source.split(/[\\/]/).pop() || 'attachment'}`)
    button.textContent = `PDF: ${this.label || this.source.split(/[\\/]/).pop() || 'attachment'}`
    button.addEventListener('mousedown', (event) => event.preventDefault())
    button.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      void this.onOpen(this.source)
    })
    return button
  }

  ignoreEvent(): boolean { return true }
}

export class TextEmbedWidget extends WidgetType {
  constructor(
    readonly source: string,
    readonly label: string,
    readonly notePath: string,
    readonly load: () => Promise<TextEmbedViewData>,
    readonly onOpen: (path: string) => void | Promise<void>,
  ) {
    super()
  }

  eq(other: TextEmbedWidget): boolean {
    return other.source === this.source && other.label === this.label && other.notePath === this.notePath
  }

  override get estimatedHeight(): number { return 190 }

  toDOM(): HTMLElement {
    const wrapper = document.createElement('div')
    wrapper.className = 'cm-lp-text-embed-shell'
    const loading = document.createElement('div')
    loading.className = 'cm-lp-text-embed-loading'
    loading.textContent = `Loading ${this.label || this.source}…`
    loading.setAttribute('role', 'status')
    wrapper.appendChild(loading)
    void this.load().then((result) => {
      if (!wrapper.isConnected) return
      wrapper.replaceChildren(createTextEmbedView(result, 'live', this.onOpen))
    }).catch(() => {
      if (!wrapper.isConnected) return
      wrapper.replaceChildren(createTextEmbedView({
        ok: false,
        label: this.label,
        message: 'Could not load this text preview.',
      }, 'live', this.onOpen))
    })
    return wrapper
  }

  ignoreEvent(): boolean { return true }
}

export class MarkdownNoteEmbedWidget extends WidgetType {
  private cleanup: (() => void) | null = null

  constructor(
    readonly source: string,
    readonly label: string,
    readonly notePath: string,
    readonly load: () => Promise<MarkdownNoteEmbedData>,
    readonly render: (data: MarkdownNoteEmbedData) => HTMLElement,
    readonly onMounted: (node: HTMLElement) => void,
    readonly mediaUrl = '',
  ) {
    super()
  }

  eq(other: MarkdownNoteEmbedWidget): boolean {
    return (
      other.source === this.source
      && other.label === this.label
      && other.notePath === this.notePath
      && other.mediaUrl === this.mediaUrl
    )
  }

  override get estimatedHeight(): number { return 260 }

  toDOM(): HTMLElement {
    const wrapper = document.createElement('div')
    wrapper.className = 'cm-lp-note-embed-shell'
    const loading = document.createElement('div')
    loading.className = 'cm-lp-note-embed-loading'
    loading.textContent = `Loading ${this.label || this.source}…`
    loading.setAttribute('role', 'status')
    wrapper.appendChild(loading)
    void this.load().then((result) => {
      if (!wrapper.isConnected) return
      const view = this.render(result)
      wrapper.replaceChildren(view)
      this.cleanup = this.onMounted(view) ?? null
    }).catch(() => {
      if (!wrapper.isConnected) return
      const view = this.render({
        ok: false,
        label: this.label,
        message: 'Could not load this note preview.',
      })
      wrapper.replaceChildren(view)
      this.cleanup = this.onMounted(view) ?? null
    })
    return wrapper
  }

  override destroy(dom: HTMLElement): void {
    this.cleanup?.()
    this.cleanup = null
    dom.querySelectorAll<HTMLMediaElement>('audio, video').forEach((media) => {
      media.pause()
      media.removeAttribute('src')
      media.load()
    })
  }

  ignoreEvent(): boolean { return true }
}
