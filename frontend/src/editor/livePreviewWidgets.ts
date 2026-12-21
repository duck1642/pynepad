import { isolateHistory } from '@codemirror/commands'
import { StateEffect } from '@codemirror/state'
import { EditorView, WidgetType } from '@codemirror/view'
import { icons } from '../components/icons'

export const toggleCodeWrapEffect = StateEffect.define<number>()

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
  private dom?: HTMLInputElement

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
    this.dom = input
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

const IMAGE_HEIGHT_CACHE = new Map<string, number>()

export class ImageWidget extends WidgetType {
  constructor(readonly src: string, readonly alt: string) {
    super()
  }

  eq(other: ImageWidget): boolean {
    return other.src === this.src && other.alt === this.alt
  }

  override get estimatedHeight(): number {
    return IMAGE_HEIGHT_CACHE.get(this.src) ?? 180
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('div')
    wrap.className = 'cm-lp-image-block'
    const img = document.createElement('img')
    img.src = this.src
    img.alt = this.alt
    img.loading = 'lazy'
    img.addEventListener('load', () => {
      if (img.naturalHeight > 0 && img.clientHeight > 0) {
        IMAGE_HEIGHT_CACHE.set(this.src, img.clientHeight)
        if (IMAGE_HEIGHT_CACHE.size > 100) {
          const first = IMAGE_HEIGHT_CACHE.keys().next().value
          if (first) IMAGE_HEIGHT_CACHE.delete(first)
        }
        view.requestMeasure()
      }
    })
    img.addEventListener('error', () => {
      wrap.classList.add('broken')
      img.remove()
      const fallback = document.createElement('span')
      fallback.className = 'cm-lp-image-fallback'
      fallback.textContent = this.alt ? `Image unavailable: ${this.alt}` : 'Image unavailable'
      wrap.appendChild(fallback)
    })
    wrap.appendChild(img)
    return wrap
  }

  ignoreEvent(): boolean { return true }
}
