import { highlightCodeElement } from './markdownEditor'

export type TextEmbedViewData =
  | { ok: true; path: string; label: string; language: string; content: string; truncated: boolean }
  | { ok: false; path?: string; label: string; message: string }

export function createTextEmbedView(
  data: TextEmbedViewData,
  mode: 'live' | 'read',
  onOpen: (path: string) => void | Promise<void>,
): HTMLElement {
  const wrapper = document.createElement('section')
  wrapper.className = `${mode === 'live' ? 'cm-lp' : 'read'}-text-embed`

  const header = document.createElement('header')
  header.className = `${mode === 'live' ? 'cm-lp' : 'read'}-text-embed-header`
  const title = document.createElement('span')
  title.className = `${mode === 'live' ? 'cm-lp' : 'read'}-text-embed-title`
  title.textContent = data.label || data.path?.replace(/\\/g, '/').split('/').pop() || 'Text preview'
  header.appendChild(title)

  const actions = document.createElement('span')
  actions.className = `${mode === 'live' ? 'cm-lp' : 'read'}-text-embed-actions`
  if (data.ok) {
    const copy = document.createElement('button')
    copy.type = 'button'
    copy.className = `${mode === 'live' ? 'cm-lp' : 'read'}-text-embed-copy`
    copy.textContent = 'Copy preview'
    copy.title = 'Copy preview text'
    copy.setAttribute('aria-label', 'Copy preview text')
    copy.addEventListener('mousedown', (event) => event.preventDefault())
    copy.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      void (async () => {
        try {
          if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable')
          await navigator.clipboard.writeText(data.content)
          if (copy.isConnected) copy.textContent = 'Copied'
        } catch {
          if (copy.isConnected) copy.textContent = 'Copy failed'
          const status = wrapper.querySelector<HTMLElement>(`.${mode === 'live' ? 'cm-lp' : 'read'}-text-embed-status`)
          if (status) status.textContent = 'Could not copy this preview.'
        }
      })()
    })
    actions.appendChild(copy)
  }
  if (data.path) {
    const open = document.createElement('button')
    open.type = 'button'
    open.className = `${mode === 'live' ? 'cm-lp' : 'read'}-text-embed-open`
    open.textContent = 'Open file'
    open.title = `Open ${data.path}`
    open.setAttribute('aria-label', `Open ${data.path}`)
    open.addEventListener('mousedown', (event) => event.preventDefault())
    open.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      if (open.isConnected) void Promise.resolve(onOpen(data.path!)).catch(() => {
        const status = wrapper.querySelector<HTMLElement>(`.${mode === 'live' ? 'cm-lp' : 'read'}-text-embed-status`)
        if (status) status.textContent = 'Could not open this file.'
      })
    })
    actions.appendChild(open)
  }
  header.appendChild(actions)
  wrapper.appendChild(header)

  const status = document.createElement('div')
  status.className = `${mode === 'live' ? 'cm-lp' : 'read'}-text-embed-status`
  status.setAttribute('role', 'status')
  wrapper.appendChild(status)

  if (!data.ok) {
    status.textContent = data.message
    return wrapper
  }

  const pre = document.createElement('pre')
  pre.className = `${mode === 'live' ? 'cm-lp' : 'read'}-text-embed-code`
  const code = document.createElement('code')
  if (data.language) code.className = `language-${data.language}`
  code.textContent = data.content
  pre.appendChild(code)
  wrapper.appendChild(pre)
  if (data.language) void highlightCodeElement(code, data.language).catch(() => {})

  if (data.truncated) {
    const truncated = document.createElement('p')
    truncated.className = `${mode === 'live' ? 'cm-lp' : 'read'}-text-embed-truncated`
    truncated.textContent = 'Preview truncated. Open the file to see the rest.'
    wrapper.appendChild(truncated)
  }
  return wrapper
}
