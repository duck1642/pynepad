import { icons } from '../components/icons'
import { highlightCodeElement } from './markdownEditor'

function makeEmbedIcon(name: keyof typeof icons): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('width', '15')
  svg.setAttribute('height', '15')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.8')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  svg.innerHTML = icons[name]
  return svg
}

export type TextEmbedViewData =
  | { ok: true; path: string; label: string; language: string; content: string; truncated: boolean }
  | { ok: false; path?: string; label: string; message: string }

export function createTextEmbedView(
  data: TextEmbedViewData,
  mode: 'live' | 'read',
  onOpen: (path: string) => void | Promise<void>,
): HTMLElement {
  const prefix = mode === 'live' ? 'cm-lp' : 'read'
  const wrapper = document.createElement('section')
  wrapper.className = `${prefix}-text-embed`

  const header = document.createElement('header')
  header.className = `${prefix}-text-embed-header`

  const heading = document.createElement('div')
  heading.className = `${prefix}-text-embed-heading`
  const title = document.createElement('span')
  title.className = `${prefix}-text-embed-title`
  const fileName = data.path?.replace(/\\/g, '/').split('/').pop()
  title.textContent = data.label || fileName || 'Text preview'
  heading.appendChild(title)

  if (data.path && data.path !== title.textContent) {
    const pathEl = document.createElement('span')
    pathEl.className = `${prefix}-text-embed-path`
    pathEl.textContent = data.path
    pathEl.title = data.path
    heading.appendChild(pathEl)
  }
  header.appendChild(heading)

  const actions = document.createElement('span')
  actions.className = `${prefix}-text-embed-actions`
  let pre: HTMLPreElement | null = null

  if (data.ok) {
    const wrap = document.createElement('button')
    wrap.type = 'button'
    wrap.className = `${prefix}-text-embed-wrap cm-lp-code-wrap active`
    wrap.title = 'Toggle word wrap'
    wrap.setAttribute('aria-label', 'Toggle word wrap')
    wrap.setAttribute('aria-pressed', 'true')
    wrap.appendChild(makeEmbedIcon('wrap-text'))
    wrap.addEventListener('mousedown', (event) => event.preventDefault())
    wrap.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      const next = wrap.getAttribute('aria-pressed') !== 'true'
      wrap.setAttribute('aria-pressed', String(next))
      wrap.classList.toggle('active', next)
      pre?.classList.toggle('wrapped', next)
    })
    actions.appendChild(wrap)

    const copy = document.createElement('button')
    copy.type = 'button'
    copy.className = `${prefix}-text-embed-copy cm-lp-code-copy`
    copy.title = 'Copy preview text'
    copy.setAttribute('aria-label', 'Copy preview text')
    copy.appendChild(makeEmbedIcon('copy'))
    copy.addEventListener('mousedown', (event) => event.preventDefault())
    copy.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      void (async () => {
        try {
          if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable')
          await navigator.clipboard.writeText(data.content)
          if (copy.isConnected) {
            copy.classList.add('copied')
            copy.replaceChildren(makeEmbedIcon('check'))
            setTimeout(() => {
              if (!copy.isConnected) return
              copy.classList.remove('copied')
              copy.replaceChildren(makeEmbedIcon('copy'))
            }, 1400)
          }
        } catch {
          const status = wrapper.querySelector<HTMLElement>(`.${prefix}-text-embed-status`)
          if (status) status.textContent = 'Could not copy this preview.'
        }
      })()
    })
    actions.appendChild(copy)
  }
  if (data.path) {
    const open = document.createElement('button')
    open.type = 'button'
    open.className = `${prefix}-text-embed-open cm-lp-code-copy`
    open.title = `Open ${data.path}`
    open.setAttribute('aria-label', `Open ${data.path}`)
    open.appendChild(makeEmbedIcon('external-link'))
    open.addEventListener('mousedown', (event) => event.preventDefault())
    open.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      if (open.isConnected) void Promise.resolve(onOpen(data.path!)).catch(() => {
        const status = wrapper.querySelector<HTMLElement>(`.${prefix}-text-embed-status`)
        if (status) status.textContent = 'Could not open this file.'
      })
    })
    actions.appendChild(open)
  }
  header.appendChild(actions)
  wrapper.appendChild(header)

  const status = document.createElement('div')
  status.className = `${prefix}-text-embed-status`
  status.setAttribute('role', 'status')
  wrapper.appendChild(status)

  if (!data.ok) {
    status.textContent = data.message
    return wrapper
  }

  pre = document.createElement('pre')
  pre.className = `${prefix}-text-embed-code wrapped`
  const code = document.createElement('code')
  if (data.language) code.className = `language-${data.language}`
  code.textContent = data.content
  pre.appendChild(code)
  wrapper.appendChild(pre)
  if (data.language) void highlightCodeElement(code, data.language).catch(() => {})

  if (data.truncated) {
    const truncated = document.createElement('p')
    truncated.className = `${prefix}-text-embed-truncated`
    truncated.textContent = 'Preview truncated. Open the file to see the rest.'
    wrapper.appendChild(truncated)
  }
  return wrapper
}
