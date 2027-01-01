import { EditorView } from '@codemirror/view'
import type { LivePreviewOptions } from './livePreview'
import { isReadMode } from './readModeState'

export function createLinkHandlers(options: LivePreviewOptions) {
  return EditorView.domEventHandlers({
    mousedown(event, view) {
      if (!(event.target instanceof Element)) return false
      const readOnlyNav = isReadMode(view.state)
      const fmLinkEl = event.target.closest<HTMLElement>('.cm-lp-fm-line [data-lp-href], .cm-lp-fm-frame [data-lp-href]')
      if (fmLinkEl) {
        if (event.button === 1 || (event.button === 0 && (readOnlyNav || event.ctrlKey || event.metaKey))) {
          event.preventDefault()
          return true
        }
        return false
      }
      const linkEl = event.target.closest<HTMLElement>('.cm-lp-link')
      if (!linkEl) return false
      if (event.button === 1 || (event.button === 0 && (readOnlyNav || event.ctrlKey || event.metaKey))) {
        event.preventDefault()
        return true
      }
      return false
    },
    click(event, view) {
      if (!(event.target instanceof Element)) return false
      const readOnlyNav = isReadMode(view.state)
      const fmLinkEl = event.target.closest<HTMLElement>('.cm-lp-fm-line [data-lp-href], .cm-lp-fm-frame [data-lp-href]')
      if (fmLinkEl) {
        if (event.button !== 0 || (!readOnlyNav && !event.ctrlKey && !event.metaKey)) return false
        const href = fmLinkEl.getAttribute('data-lp-href') ?? ''
        if (!href) return false
        event.preventDefault()
        options.onOpenLink(href, { newTab: event.shiftKey || (readOnlyNav && (event.ctrlKey || event.metaKey)) })
        return true
      }
      const linkEl = event.target.closest<HTMLElement>('.cm-lp-link')
      if (!linkEl || event.button !== 0) return false
      if (!readOnlyNav && !event.ctrlKey && !event.metaKey) return false
      const href = linkEl.getAttribute('data-lp-href') ?? ''
      if (!href) return false
      event.preventDefault()
      options.onOpenLink(href, { newTab: event.shiftKey || (readOnlyNav && (event.ctrlKey || event.metaKey)) })
      return true
    },
    auxclick(event) {
      if (event.button !== 1 || !(event.target instanceof Element)) return false
      const fmLinkEl = event.target.closest<HTMLElement>('.cm-lp-fm-line [data-lp-href], .cm-lp-fm-frame [data-lp-href]')
      if (fmLinkEl) {
        const href = fmLinkEl.getAttribute('data-lp-href') ?? ''
        if (!href) return false
        event.preventDefault()
        options.onOpenLink(href, { newTab: true })
        return true
      }
      const linkEl = event.target.closest<HTMLElement>('.cm-lp-link')
      if (!linkEl) return false
      const href = linkEl.getAttribute('data-lp-href') ?? ''
      if (!href) return false
      event.preventDefault()
      options.onOpenLink(href, { newTab: true })
      return true
    },
  })
}
