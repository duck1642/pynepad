import DOMPurify from 'dompurify'
import type { Marked, Tokens } from 'marked'
import { isPdfAttachmentPath } from '../app/attachments'
import { isMarkdownNoteEmbedPath, type MarkdownNoteEmbedData } from '../app/markdownNoteEmbeds'
import { localMediaKind } from '../app/media'
import { isSupportedTextEmbedPath } from '../app/textEmbeds'
import { icons } from '../components/icons'
import { Text } from '@codemirror/state'
import { parseFrontmatter } from './frontmatter'
import { buildPassiveFrameLine, inspectLiveFrontmatter } from './frontmatterLive'
import { highlightCodeElement } from './markdownEditor'
import { slugifyHeading } from './markdownOutline'
import { createTextEmbedView, type TextEmbedViewData } from './textEmbedView'

export interface RenderMarkdownHtmlOptions {
  markdownParser: Marked
  resolveMediaSrc: (src: string, note: string | null, endpoint: string) => string | null
  showFrontmatter?: boolean
  embeddedNote?: boolean
  nestedNoteEmbed?: boolean
}

export interface MarkdownNoteEmbedViewDeps {
  getMediaUrl: () => string
  renderHtml: (
    content: string,
    note: string | null,
    endpoint: string,
    options: { showFrontmatter?: boolean; embeddedNote?: boolean; nestedNoteEmbed?: boolean },
  ) => string
  onOpenFile: (path: string, fragment?: string, options?: { newTab?: boolean }) => void | Promise<void>
  onOpenLink: (href: string, newTab: boolean, baseNotePath?: string | null) => void | Promise<void>
  onCodeAction: (event: MouseEvent) => void | Promise<void>
  mountBody?: (body: HTMLElement, data: Extract<MarkdownNoteEmbedData, { ok: true }>) => (() => void)
}

export interface ReadTextEmbedDeps {
  loadTextEmbed: (source: string, label: string, note: string) => Promise<TextEmbedViewData>
  onOpenFile: (path: string) => void | Promise<void>
}

export interface ReadMarkdownEmbedDeps extends ReadTextEmbedDeps {
  loadMarkdownNoteEmbed: (source: string, label: string, note: string) => Promise<MarkdownNoteEmbedData>
  createNoteEmbedView: (data: MarkdownNoteEmbedData, mode: 'live' | 'read') => HTMLElement
}

export function extractCodeLanguage(codeEl: Element | null): string {
  const className = codeEl?.getAttribute('class') ?? ''
  return className.match(/(?:^|\s)language-(\S+)/)?.[1] ?? ''
}

export function makeIconSvg(name: keyof typeof icons, size = 14): SVGSVGElement {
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
  svg.innerHTML = icons[name]
  return svg
}

export function renderMarkdownHtml(
  content: string,
  note: string | null,
  endpoint: string,
  options: RenderMarkdownHtmlOptions,
): string {
  const fm = options.showFrontmatter === false ? null : parseFrontmatter(content)
  const body = fm && fm.kind !== 'none' ? content.slice(fm.bodyStart) : content
  const template = document.createElement('template')
  // Keep block positions in CodeMirror's normalized document coordinates.
  const parser = options.markdownParser
  let offset = content.slice(0, content.length - body.length).replace(/\r\n?/g, '\n').length
  const normalized = body.replace(/\r\n?/g, '\n')
  const listOffsets = new Map<number, number[]>()
  const bodyStart = offset
  const html = options.embeddedNote ? parser.parse(body, { async: false }) :
    parser.lexer(body).map(token => {
      const start = offset
      offset += token.raw.length
      const blank = normalized.endsWith('\n\n', start - bodyStart)
      if (token.type === 'list') {
        let pos = start
        listOffsets.set(start, token.items.map((item: Tokens.ListItem) => {
          const itemStart = pos
          pos += item.raw.length
          return itemStart
        }))
      }
      const block = parser.parser([token])
      return token.type === 'html' ? block : block.replace(/^<(\w+)/, `<$1 data-note-pos="${start}"${blank ? ' data-blank-before' : ''}`)
    }).join('')
  template.innerHTML = DOMPurify.sanitize(html)
  // A list is one Markdown block, but any of its items can be the first visible line.
  for (const list of template.content.querySelectorAll<HTMLElement>('ul[data-note-pos], ol[data-note-pos]')) {
    const offsets = listOffsets.get(Number(list.dataset.notePos))
    if (!offsets) continue
    list.querySelectorAll<HTMLElement>(':scope > li').forEach((item, i) => {
      if (offsets[i] !== undefined) item.dataset.notePos = String(offsets[i])
    })
  }
  // Limit completion styling to the task label, especially for nested lists.
  for (const checkbox of template.content.querySelectorAll('li > input[type="checkbox"]:checked, li > p > input[type="checkbox"]:checked')) {
    const label = document.createElement('span')
    label.className = 'task-done'
    while (checkbox.nextSibling && !['UL', 'OL', 'P', 'BLOCKQUOTE', 'PRE'].includes(checkbox.nextSibling.nodeName)) {
      label.append(checkbox.nextSibling)
    }
    checkbox.after(label)
  }
  const headings = new Map<string, number>()
  const usedIds = new Set<string>()
  for (const heading of template.content.querySelectorAll('h1,h2,h3,h4,h5,h6')) {
    const slug = slugifyHeading(heading.textContent ?? '')
    let count = headings.get(slug) ?? 0
    let id = count ? `${slug}-${count}` : slug
    while (usedIds.has(id)) {
      count += 1
      id = `${slug}-${count}`
    }
    usedIds.add(id)
    headings.set(slug, count + 1)
    heading.id = id
  }
  for (const image of template.content.querySelectorAll('img')) {
    const source = image.getAttribute('src') ?? ''
    if (isMarkdownNoteEmbedPath(source)) {
      if (options.nestedNoteEmbed) {
        const link = document.createElement('a')
        link.className = 'note-embed-nested-link'
        link.href = source
        link.textContent = image.alt || source.split(/[\\/]/).pop() || 'Open linked note'
        image.replaceWith(link)
        continue
      }
      const embed = document.createElement('section')
      embed.className = 'read-note-embed-placeholder'
      embed.dataset.embedSource = source
      embed.dataset.embedNote = note ?? ''
      embed.dataset.embedLabel = image.alt
      embed.textContent = 'Loading note preview…'
      image.replaceWith(embed)
      continue
    }
    if (isSupportedTextEmbedPath(source)) {
      const embed = document.createElement('section')
      embed.className = 'read-text-embed-placeholder'
      embed.dataset.embedSource = source
      embed.dataset.embedNote = note ?? ''
      embed.dataset.embedLabel = image.alt
      embed.textContent = 'Loading text preview…'
      image.replaceWith(embed)
      continue
    }
    if (isPdfAttachmentPath(source)) {
      const link = document.createElement('a')
      link.className = 'read-pdf-attachment'
      link.href = source
      link.setAttribute('aria-label', `Open PDF: ${image.alt || source.split(/[\\/]/).pop() || 'attachment'}`)
      link.textContent = `PDF: ${image.alt || source.split(/[\\/]/).pop() || 'attachment'}`
      image.replaceWith(link)
      continue
    }
    const resolved = options.resolveMediaSrc(source, note, endpoint)
    if (!resolved) {
      image.removeAttribute('src')
      continue
    }
    const mediaKind = localMediaKind(source)
    if (mediaKind) {
      const media = document.createElement(mediaKind)
      media.className = `read-media read-${mediaKind}`
      media.controls = true
      media.preload = 'metadata'
      media.setAttribute('aria-label', image.alt || `${mediaKind} attachment`)
      if (mediaKind === 'video') media.setAttribute('playsinline', '')
      media.dataset.readMediaSrc = resolved
      image.replaceWith(media)
      continue
    }
    if (options.embeddedNote) image.loading = 'lazy'
    image.setAttribute('src', resolved)
  }
  if (options.embeddedNote && note) {
    for (const link of template.content.querySelectorAll<HTMLAnchorElement>('a')) {
      link.dataset.noteBase = note
    }
  }
  for (const pre of template.content.querySelectorAll('pre')) {
    const code = pre.querySelector('code')
    const lang = extractCodeLanguage(code)
    const wrapper = document.createElement('div')
    wrapper.className = 'read-code-block'
    if (pre.dataset.notePos) wrapper.dataset.notePos = pre.dataset.notePos
    const header = document.createElement('div')
    header.className = 'read-code-header'
    const label = document.createElement('span')
    label.className = 'read-code-lang'
    label.textContent = lang || 'code'
    const actions = document.createElement('span')
    actions.className = 'read-code-actions'
    const wrapButton = document.createElement('button')
    wrapButton.type = 'button'
    wrapButton.className = 'read-code-wrap'
    wrapButton.setAttribute('aria-label', 'Toggle word wrap')
    wrapButton.setAttribute('aria-pressed', 'false')
    wrapButton.title = 'Toggle word wrap'
    wrapButton.appendChild(makeIconSvg('wrap-text', 14))
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'read-code-copy'
    button.setAttribute('aria-label', 'Copy code')
    button.title = 'Copy'
    button.appendChild(makeIconSvg('copy', 13))
    actions.append(wrapButton, button)
    header.append(label, actions)
    pre.parentNode?.insertBefore(wrapper, pre)
    wrapper.append(header, pre)
  }
  for (const table of template.content.querySelectorAll('table')) {
    if (table.parentElement?.classList.contains('read-table-wrap')) continue
    const wrap = document.createElement('div')
    wrap.className = 'read-table-wrap'
    if (table.dataset.notePos) wrap.dataset.notePos = table.dataset.notePos
    table.parentNode?.insertBefore(wrap, table)
    wrap.appendChild(table)
  }
  const makeReadFrontmatterHeader = (): HTMLElement => {
    const bar = document.createElement('div')
    bar.className = 'read-code-header read-fm-header'
    const label = document.createElement('span')
    label.className = 'read-code-lang'
    label.textContent = 'Frontmatter'
    const actions = document.createElement('span')
    actions.className = 'read-code-actions'
    const wrapBtn = document.createElement('button')
    wrapBtn.type = 'button'
    wrapBtn.className = 'read-code-wrap read-fm-wrap'
    wrapBtn.setAttribute('aria-label', 'Toggle word wrap')
    wrapBtn.setAttribute('aria-pressed', 'false')
    wrapBtn.title = 'Toggle word wrap'
    wrapBtn.appendChild(makeIconSvg('wrap-text', 14))
    const copyBtn = document.createElement('button')
    copyBtn.type = 'button'
    copyBtn.className = 'read-code-copy read-fm-copy'
    copyBtn.setAttribute('aria-label', 'Copy frontmatter')
    copyBtn.title = 'Copy'
    copyBtn.appendChild(makeIconSvg('copy', 13))
    actions.append(wrapBtn, copyBtn)
    bar.append(label, actions)
    return bar
  }

  const fmEndOffset = fm && fm.kind !== 'none' ? content.slice(0, content.length - body.length).replace(/\r\n?/g, '\n').length : 0
  if (fm?.kind === 'valid') {
    const card = document.createElement('div')
    card.className = 'read-fm-card'
    card.dataset.notePos = '0'
    card.dataset.notePosEnd = String(fmEndOffset)
    card.appendChild(makeReadFrontmatterHeader())

    const scroll = document.createElement('div')
    scroll.className = 'read-fm-scroll'
    const pre = document.createElement('pre')
    pre.className = 'read-fm-raw'
    const fmDoc = Text.of(fm.rawBlock.replace(/\r\n?/g, '\n').split('\n'))
    const info = inspectLiveFrontmatter(fmDoc)
    if (info.kind === 'valid' && info.endLine > info.startLine + 1) {
      const lineCount = info.endLine - info.startLine - 1
      for (let i = 0; i < lineCount; i++) {
        const lineNumber = info.startLine + 1 + i
        const line = fmDoc.line(lineNumber)
        const frameLine = buildPassiveFrameLine(line.from, line.to, line.text, info, lineNumber)
        const row = document.createElement('span')
        row.className = 'read-fm-scroll-line'
        for (const seg of frameLine.segments) {
          if (seg.href) {
            const link = document.createElement('a')
            link.className = 'read-fm-link'
            link.href = seg.href
            link.title = seg.href
            link.textContent = seg.text
            row.appendChild(link)
            continue
          }
          const el = document.createElement('span')
          if (seg.cls) el.className = seg.cls
          el.textContent = seg.text
          row.appendChild(el)
        }
        if (i < lineCount - 1) row.appendChild(document.createTextNode('\n'))
        pre.appendChild(row)
      }
    } else if (info.kind !== 'valid') {
      pre.textContent = fm.rawBlock
    }
    scroll.appendChild(pre)
    card.appendChild(scroll)
    template.content.prepend(card)
  } else if (fm?.kind === 'invalid') {
    const invalidBox = document.createElement('div')
    invalidBox.className = 'read-fm-invalid'
    invalidBox.dataset.notePos = '0'
    invalidBox.dataset.notePosEnd = String(fmEndOffset)
    invalidBox.appendChild(makeReadFrontmatterHeader())
    const notice = document.createElement('div')
    notice.className = 'read-fm-invalid-banner'
    notice.textContent = 'Invalid YAML'
    notice.title = fm.error
    const scroll = document.createElement('div')
    scroll.className = 'read-fm-scroll'
    const pre = document.createElement('pre')
    pre.className = 'read-fm-raw'
    pre.textContent = fm.rawBlock
    scroll.appendChild(pre)
    invalidBox.append(notice, scroll)
    template.content.prepend(invalidBox)
  }
  return template.innerHTML
}

function makeNoteEmbedIcon(name: keyof typeof icons): SVGSVGElement {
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

export function createMarkdownNoteEmbedView(
  data: MarkdownNoteEmbedData,
  mode: 'live' | 'read',
  deps: MarkdownNoteEmbedViewDeps,
): HTMLElement {
  const prefix = mode === 'live' ? 'cm-lp' : 'read'
  const wrapper = document.createElement('section')
  wrapper.className = `${prefix}-note-embed`
  if (data.path) wrapper.dataset.notePath = data.path
  const header = document.createElement('header')
  header.className = `${prefix}-note-embed-header`
  const heading = document.createElement('div')
  heading.className = `${prefix}-note-embed-heading`
  const title = document.createElement('span')
  title.className = `${prefix}-note-embed-title`
  const fileName = data.path?.replace(/\\/g, '/').split('/').pop()
  title.textContent = data.label || fileName || 'Note preview'
  heading.appendChild(title)
  if (data.path && data.path !== title.textContent) {
    const pathEl = document.createElement('span')
    pathEl.className = `${prefix}-note-embed-path`
    pathEl.textContent = data.path
    pathEl.title = data.path
    heading.appendChild(pathEl)
  }
  header.appendChild(heading)
  if (data.path) {
    const actions = document.createElement('span')
    actions.className = `${prefix}-note-embed-actions`
    const open = document.createElement('button')
    open.type = 'button'
    open.className = `${prefix}-note-embed-open cm-lp-code-copy`
    open.title = 'Open file'
    open.setAttribute('aria-label', 'Open file')
    open.appendChild(makeNoteEmbedIcon('external-link'))
    open.addEventListener('mousedown', (event) => event.preventDefault())
    open.addEventListener('click', (event) => {
      event.preventDefault()
      event.stopPropagation()
      if (open.isConnected) void Promise.resolve(deps.onOpenFile(data.path!)).catch(() => {
        const status = wrapper.querySelector<HTMLElement>(`.${prefix}-note-embed-status`)
        if (status) status.textContent = 'Could not open this note.'
      })
    })
    actions.appendChild(open)
    header.appendChild(actions)
  }
  wrapper.appendChild(header)

  const status = document.createElement('div')
  status.className = `${prefix}-note-embed-status`
  status.setAttribute('role', 'status')
  wrapper.appendChild(status)
  if (!data.ok) {
    status.textContent = data.message
    return wrapper
  }

  const body = document.createElement('div')
  body.className = `${prefix}-note-embed-body${deps.mountBody ? '' : ' note-read'}`
  if (deps.mountBody) {
    const cleanup = deps.mountBody(body, data)
    wrapper.appendChild(body)
    ;(wrapper as HTMLElement & { __pyneEmbedCleanup?: () => void }).__pyneEmbedCleanup = cleanup
    return wrapper
  }
  body.innerHTML = deps.renderHtml(data.content, data.path, deps.getMediaUrl(), {
    showFrontmatter: false,
    embeddedNote: true,
    nestedNoteEmbed: true,
  })
  wrapper.appendChild(body)

  const activateLink = (event: MouseEvent) => {
    const link = (event.target as Element | null)?.closest<HTMLAnchorElement>('a[data-note-base]')
    if (!link || !wrapper.contains(link)) return
    const isMiddle = event.type === 'auxclick' && event.button === 1
    const isReadClick = mode === 'read' && event.type === 'click' && event.button === 0
    const isLiveClick = mode === 'live' && event.type === 'click' && event.button === 0 && (event.ctrlKey || event.metaKey)
    if (!isMiddle && !isReadClick && !isLiveClick) return
    event.preventDefault()
    event.stopPropagation()
    const href = link.getAttribute('href') ?? ''
    if (href) void deps.onOpenLink(href, isMiddle || event.ctrlKey || event.metaKey, link.dataset.noteBase)
  }
  wrapper.addEventListener('click', activateLink)
  wrapper.addEventListener('auxclick', activateLink)
  if (mode === 'live') {
    wrapper.addEventListener('click', (event) => {
      const target = event.target as Element | null
      if (target?.closest('.read-code-wrap, .read-code-copy')) void deps.onCodeAction(event)
    })
  }
  wrapper.addEventListener('mousedown', (event) => {
    const link = (event.target as Element | null)?.closest('a[data-note-base]')
    if (link && wrapper.contains(link) && (event.button === 1 || (mode === 'live' && (event.ctrlKey || event.metaKey)))) {
      event.preventDefault()
    }
  })

  if (data.truncated) {
    const truncated = document.createElement('p')
    truncated.className = `${prefix}-note-embed-truncated`
    truncated.textContent = 'Preview truncated. Open the note to see the rest.'
    wrapper.appendChild(truncated)
  }
  return wrapper
}

export function observeReadCodeBlocks(node: HTMLElement): IntersectionObserver | null {
  const codeElements = Array.from(node.querySelectorAll<HTMLElement>('.read-code-block pre code'))
  if (codeElements.length === 0) return null
  if (typeof IntersectionObserver === 'undefined') {
    for (const codeEl of codeElements) {
      const lang = extractCodeLanguage(codeEl)
      if (lang) void highlightCodeElement(codeEl, lang).catch(console.error)
    }
    return null
  }
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue
        const codeEl = entry.target as HTMLElement
        observer.unobserve(codeEl)
        const lang = extractCodeLanguage(codeEl)
        if (lang) void highlightCodeElement(codeEl, lang).catch(console.error)
      }
    },
    { root: node.closest('.note-scroll'), rootMargin: '400px 0px' },
  )
  for (const codeEl of codeElements) {
    const lang = extractCodeLanguage(codeEl)
    if (lang) observer.observe(codeEl)
  }
  return observer
}

export function startReadMedia(node: HTMLElement): void {
  for (const media of node.querySelectorAll<HTMLMediaElement>('audio[data-read-media-src], video[data-read-media-src]')) {
    const src = media.dataset.readMediaSrc
    if (!src) continue
    delete media.dataset.readMediaSrc
    const kind = media.tagName.toLowerCase()
    media.addEventListener('error', () => {
      const fallback = document.createElement('span')
      fallback.className = 'read-media-fallback'
      fallback.setAttribute('role', 'status')
      fallback.textContent = `${kind === 'audio' ? 'Audio' : 'Video'} unavailable: file missing or format unsupported.`
      media.replaceWith(fallback)
    }, { once: true })
    media.src = src
  }
}

export function stopReadMedia(node: HTMLElement): void {
  node.querySelectorAll<HTMLMediaElement>('audio, video').forEach((media) => {
    media.pause()
    media.removeAttribute('src')
    media.load()
  })
}

export function startReadTextEmbeds(node: HTMLElement, deps: ReadTextEmbedDeps): void {
  for (const placeholder of node.querySelectorAll<HTMLElement>('.read-text-embed-placeholder[data-embed-source]')) {
    if (placeholder.dataset.embedLoading === 'true') continue
    const source = placeholder.dataset.embedSource ?? ''
    const note = placeholder.dataset.embedNote ?? ''
    const label = placeholder.dataset.embedLabel ?? ''
    if (!source || !note) continue
    placeholder.dataset.embedLoading = 'true'
    void deps.loadTextEmbed(source, label, note).then((result) => {
      if (!placeholder.isConnected || placeholder.dataset.embedSource !== source) return
      const owningNote = placeholder.closest<HTMLElement>('.read-note-embed[data-note-path], .cm-lp-note-embed[data-note-path]')?.dataset.notePath
        ?? placeholder.closest('.note-panel')?.getAttribute('data-note-path')
      if (owningNote !== note) return
      const mode = placeholder.closest('.cm-lp-note-embed') ? 'live' : 'read'
      placeholder.replaceWith(createTextEmbedView(result, mode, (path) => deps.onOpenFile(path)))
    }).catch(() => {
      if (!placeholder.isConnected) return
      placeholder.replaceWith(createTextEmbedView({
        ok: false,
        label,
        message: 'Could not load this text preview.',
      }, 'read', (path) => deps.onOpenFile(path)))
    })
  }
}

export function startReadMarkdownEmbeds(
  node: HTMLElement,
  codeObservers: IntersectionObserver[],
  deps: ReadMarkdownEmbedDeps,
): void {
  for (const placeholder of node.querySelectorAll<HTMLElement>('.read-note-embed-placeholder[data-embed-source]')) {
    if (placeholder.dataset.embedLoading === 'true') continue
    const source = placeholder.dataset.embedSource ?? ''
    const note = placeholder.dataset.embedNote ?? ''
    const label = placeholder.dataset.embedLabel ?? ''
    if (!source || !note) continue
    placeholder.dataset.embedLoading = 'true'
    void deps.loadMarkdownNoteEmbed(source, label, note).then((result) => {
      if (!placeholder.isConnected || placeholder.dataset.embedSource !== source) return
      if (placeholder.closest('.note-panel')?.getAttribute('data-note-path') !== note) return
      const view = deps.createNoteEmbedView(result, 'read')
      placeholder.replaceWith(view)
      if (result.ok) {
        startReadMedia(view)
        startReadTextEmbeds(view, deps)
        const observer = observeReadCodeBlocks(view)
        if (observer) codeObservers.push(observer)
      }
    }).catch(() => {
      if (!placeholder.isConnected) return
      placeholder.replaceWith(deps.createNoteEmbedView({
        ok: false,
        label,
        message: 'Could not load this note preview.',
      }, 'read'))
    })
  }
}
