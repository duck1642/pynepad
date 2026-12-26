<script lang="ts">
  import { onMount, tick, untrack } from 'svelte'
  import { Compartment, EditorState } from '@codemirror/state'
  import { EditorView } from '@codemirror/view'
  import { Marked } from 'marked'
  import { createHighlightMarked, DEFAULT_HIGHLIGHT_COLORS, type HighlightColor } from './highlightSyntax'
  import { selectionToolbarExtension, type SelectionToolbarOptions } from './selectionToolbar'
  import DOMPurify from 'dompurify'
  import Icon from '../components/Icon.svelte'
  import { icons } from '../components/icons'
  import PopupMenu from '../components/PopupMenu.svelte'
  import { isClickOnScrollbar, replaceEditorDocument, type DocumentLoadReason } from './editorCore'
  import EditorDrafts from '../components/EditorDrafts.svelte'
  import { FileSession } from '../app/fileSession.svelte'
  import { createLivePreviewExtensions, extractFrontmatterPrefix, refreshHighlightsEffect, refreshImagesEffect } from './livePreview'
  import { parseFrontmatter, parseFrontmatterInlineSegments, type FrontmatterValue } from './frontmatter'
  import { extractOutlineFromMarkdown, slugifyHeading } from './markdownOutline'
  import { readNoteFast, readTextFileResultFast } from '../app/fastFileRead'
  import {
    boundMarkdownNotePreview,
    isMarkdownNoteEmbedPath,
    sameWorkspaceNotePath,
    type MarkdownNoteEmbedData,
  } from '../app/markdownNoteEmbeds'
  import {
    attachmentKindForFile,
    createAttachmentInsertion,
    isPdfAttachmentPath,
    MAX_ATTACHMENT_BYTES,
    MAX_TEXT_ATTACHMENT_BYTES,
    markdownAttachmentReference,
  } from '../app/attachments'
  import { localMediaKind } from '../app/media'
  import { boundTextEmbedPreview, isSupportedTextEmbedPath, textEmbedLanguageName } from '../app/textEmbeds'
  import { createTemplateInsertion } from '../app/templates'
  import {
    createMarkdownEditorExtensions,
    highlightCodeElement,
    lineNumbersExtension,
    tabSizeExtension,
    wordWrapExtension,
  } from './markdownEditor'
  import { noteLineEndings, noteText } from './noteLineEndings'
  import { createTextEmbedView, type TextEmbedViewData } from './textEmbedView'
  import { documentCounts, editorCursor } from './documentInfo'
  import type {
    EditorPreferences,
    EditorStatus,
    FlatOutlineHeading,
    LoadedFileSnapshot,
    NoteMode,
    PageWidthPreset,
    SearchSnapshot,
    SurfaceMode,
  } from '../sharedTypes'

  const markdownParser = new Marked(createHighlightMarked(() => highlightColors))

  function extractCodeLanguage(codeEl: Element | null): string {
    const className = codeEl?.getAttribute('class') ?? ''
    return className.match(/(?:^|\s)language-(\S+)/)?.[1] ?? ''
  }

  import type { DocumentInfo } from '../sharedTypes'

  let {
    workspaceId,
    workspaceName = '',
    workspaceMediaUrl = '',
    workspaceFileReadUrl = '',
    tabKey,
    notePath,
    takeInitialSnapshot,
    active,
    freezeEditors = false,
    editorPreferences,
    showLineNumbers = false,
    wordWrap = true,
    tabSize = 4,
    selectionToolbar = { mode: 'off', delay: 500 },
    highlightColors = DEFAULT_HIGHLIGHT_COLORS,
    readSurface = 'seamless',
    defaultMode = 'live',
    onSetReadSurface,
    pageWidth = '96ch',
    pageWidthPresets = [],
    onSetPageWidth,
    canGoBack = false,
    canGoForward = false,
    onNavigateBack,
    onNavigateForward,
    onRename,
    onOpenFile,
    onStatusChange,
    onDocumentInfo,
    onOutlineChange,
  }: {
    workspaceId: string
    workspaceName?: string
    workspaceMediaUrl?: string
    workspaceFileReadUrl?: string
    tabKey: string
    notePath: string
    takeInitialSnapshot?: () => LoadedFileSnapshot | undefined
    active: boolean
    freezeEditors?: boolean
    editorPreferences: EditorPreferences
    showLineNumbers?: boolean
    wordWrap?: boolean
    tabSize?: number
    selectionToolbar?: SelectionToolbarOptions
    highlightColors?: HighlightColor[]
    readSurface?: SurfaceMode
    defaultMode?: NoteMode
    onSetReadSurface?: (surface: SurfaceMode) => void | Promise<void>
    pageWidth?: string
    pageWidthPresets?: { value: PageWidthPreset; label: string; title: string }[]
    onSetPageWidth?: (width: PageWidthPreset) => void | Promise<void>
    canGoBack?: boolean
    canGoForward?: boolean
    onNavigateBack?: () => void
    onNavigateForward?: () => void
    onRename?: () => void
    onOpenFile: (path: string, fragment?: string, options?: { newTab?: boolean }) => void | Promise<void>
    onStatusChange: (key: string, status: EditorStatus) => void
    onDocumentInfo: (key: string, info: DocumentInfo) => void
    onOutlineChange?: (key: string, headings: FlatOutlineHeading[]) => void
  } = $props()

  let host: HTMLDivElement
  let panel: HTMLElement
  let readSurfaceEl = $state<HTMLElement | undefined>()
  let view: EditorView
  let cursor = $state<DocumentInfo['cursor']>(null)
  const editableCompartment = new Compartment()
  const readOnlyCompartment = new Compartment()
  const lineNumbersCompartment = new Compartment()
  const wordWrapCompartment = new Compartment()
  const tabSizeCompartment = new Compartment()
  const livePreviewCompartment = new Compartment()
  const textEmbedInFlight = new Map<string, Promise<TextEmbedViewData>>()
  const markdownNoteEmbedInFlight = new Map<string, Promise<MarkdownNoteEmbedData>>()

  let mode = $state<NoteMode>(untrack(() => defaultMode))
  let lastEditMode = $state<'live' | 'source'>(untrack(() => (defaultMode === 'source' ? 'source' : 'live')))
  let moreMenuOpen = $state(false)
  let outlineReady = $state(false)
  let fetchedMediaUrl = $state('')
  let effectiveMediaUrl = $derived(workspaceMediaUrl || fetchedMediaUrl)
  let outline = $state<FlatOutlineHeading[]>([])
  let outlineTimer: ReturnType<typeof setTimeout> | undefined
  let lastOutlinePath: string | null = null
  let prevReadOnly: boolean | undefined
  let prevLineNumbers: boolean | undefined
  let prevWordWrap: boolean | undefined
  let prevMode: NoteMode | undefined
  let prevMediaUrl: string | undefined
  let prevHighlightKey: string | undefined
  let prevMediaMode: NoteMode | undefined
  let prevMediaActive: boolean | undefined

  const session = new FileSession({
    entityLabel: 'note',
    draftId: untrack(() => workspaceId),
    getDraft: (id, path) => window.pywebview?.api?.get_drafts?.(id, path) ?? Promise.resolve([]),
    saveDraft: (id, path, text, version) => window.pywebview?.api?.save_draft?.(id, path, text, version) ?? Promise.reject(new Error('Draft storage unavailable')),
    discardDraft: (id, path, revision) => window.pywebview?.api?.discard_draft?.(id, path, revision) ?? Promise.reject(new Error('Draft storage unavailable')),
    initialPath: untrack(() => notePath),
    initialSnapshot: untrack(() => takeInitialSnapshot?.()),
    read: async (targetPath) => {
      const api = window.pywebview?.api
      if (!api) throw new Error('Backend unavailable')
      const note = await readNoteFast(workspaceFileReadUrl, workspaceId, targetPath, () => api.read_note(workspaceId, targetPath))
      return { ok: true, file: note }
    },
    save: async (targetPath, content, expectedVersion, hasBom) => {
      const api = window.pywebview?.api
      if (!api) throw new Error('Backend unavailable')
      return await api.save_note(workspaceId, targetPath, content, expectedVersion, hasBom)
    },
    getPreferences: () => editorPreferences,
    getFreezeEditors: () => freezeEditors,
    onDocumentLoaded: (content, reason) => {
      setDocument(content, reason)
    },
    onInitialLoadFinished: () => {
      outlineReady = true
    },
  })
  const editorReadOnly = $derived(session.prompt || freezeEditors || session.draftRecoveryPending || session.draftRecovery.status === 'available')

  let rendered = $derived(mode === 'read' ? renderMarkdown(session.text, session.path, effectiveMediaUrl) : '')

  function refreshOutlineNow(text: string) {
    if (outlineTimer !== undefined) {
      clearTimeout(outlineTimer)
      outlineTimer = undefined
    }
    outline = extractOutlineFromMarkdown(text)
  }

  $effect(() => {
    const ready = outlineReady
    const path = session.path
    const text = session.text
    const currentMode = mode
    if (!ready) return
    if (path !== lastOutlinePath || currentMode === 'read' || text.length < 32_768) {
      lastOutlinePath = path
      refreshOutlineNow(text)
      return
    }
    if (outlineTimer !== undefined) clearTimeout(outlineTimer)
    outlineTimer = setTimeout(() => {
      outlineTimer = undefined
      if (!session.isDisposed) outline = extractOutlineFromMarkdown(text)
    }, 150)
  })

  $effect(() => {
    const key = tabKey
    const status = { dirty: session.dirty, saving: session.saving, conflict: session.conflict }
    untrack(() => onStatusChange(key, status))
  })

  $effect(() => {
    const key = tabKey
    const headings = outline
    if (outlineReady) untrack(() => onOutlineChange?.(key, headings))
  })

  let counts = $derived(documentCounts(session.text))

  $effect(() => {
    if (!session.path) return
    const info: DocumentInfo = { ...counts, encoding: session.hasBom ? 'UTF-8 BOM' : 'UTF-8', language: 'Markdown', cursor: mode !== 'read' ? cursor : null }
    untrack(() => onDocumentInfo(tabKey, info))
  })

  $effect(() => {
    session.syncAutosave()
  })

  $effect(() => {
    const readOnly = editorReadOnly
    const currentView = view
    if (!currentView || prevReadOnly === undefined || prevReadOnly === readOnly) return
    prevReadOnly = readOnly
    currentView.dispatch({ effects: [
      editableCompartment.reconfigure(EditorView.editable.of(!readOnly)),
      readOnlyCompartment.reconfigure(EditorState.readOnly.of(readOnly)),
    ] })
  })

  $effect(() => {
    const enabled = showLineNumbers
    const currentView = view
    if (!currentView || prevLineNumbers === undefined || prevLineNumbers === enabled) return
    prevLineNumbers = enabled
    currentView.dispatch({ effects: lineNumbersCompartment.reconfigure(lineNumbersExtension(enabled)) })
  })

  $effect(() => {
    const enabled = wordWrap
    const currentView = view
    if (!currentView || prevWordWrap === undefined || prevWordWrap === enabled) return
    prevWordWrap = enabled
    currentView.dispatch({ effects: wordWrapCompartment.reconfigure(wordWrapExtension(enabled)) })
  })

  $effect(() => {
    const size = tabSize
    const currentView = view
    if (!currentView) return
    currentView.dispatch({ effects: tabSizeCompartment.reconfigure(tabSizeExtension(size)) })
  })

  $effect(() => {
    const currentMode = mode
    const currentView = view
    if (!currentView || prevMode === undefined || prevMode === currentMode) return
    prevMode = currentMode
    currentView.dispatch({
      effects: livePreviewCompartment.reconfigure(currentMode === 'live' ? livePreviewExtensions() : []),
    })
  })

  export function jumpToHeading(id: string) {
    if (mode === 'read') {
      panel.querySelector('.note-read')?.querySelector(`#${CSS.escape(id)}`)?.scrollIntoView({ block: 'start' })
      return
    }
    const heading = outline.find((item) => item.id === id)
    if (!heading) return
    const positions: number[] = []
    // Use the same parser as Read so both modes agree on where a heading starts.
    // CodeMirror positions count normalized line breaks as one character.
    const docText = view.state.doc.toString()
    const fm = parseFrontmatter(docText)
    const body = fm.kind === 'none' ? docText : docText.slice(fm.bodyStart)
    const tokens = markdownParser.lexer(body)
    let offset = fm.kind === 'none' ? 0 : fm.bodyStart
    for (const token of tokens) {
      if (token.type === 'heading') {
        const template = document.createElement('template')
        template.innerHTML = DOMPurify.sanitize(markdownParser.parser([token]))
        const parsed = template.content.querySelector('h1,h2,h3,h4,h5,h6')
        if (parsed?.textContent?.trim() === heading.label && Number(parsed.tagName.slice(1)) === heading.level) positions.push(offset)
      }
      offset += token.raw.length
    }
    const matches = outline.filter((item) => item.label === heading.label && item.level === heading.level)
    // Avoid jumping to the wrong heading if raw HTML produced an indistinguishable entry.
    if (matches.length !== positions.length) return
    const position = positions[matches.findIndex((item) => item.id === id)]
    if (position === undefined) return
    view.dispatch({ selection: { anchor: position }, effects: EditorView.scrollIntoView(position, { y: 'start' }) })
    view.focus()
  }

  $effect(() => {
    const url = effectiveMediaUrl
    const currentView = view
    if (!currentView || prevMediaUrl === undefined || prevMediaUrl === url) return
    prevMediaUrl = url
    if (url && untrack(() => mode === 'live' && session.text.includes('!['))) {
      currentView.dispatch({ effects: refreshImagesEffect.of(null) })
    }
  })

  function highlightPaletteKey(colors: HighlightColor[]): string {
    return colors.map((item) => `${item.id}\0${item.hex}`).join('\n')
  }

  $effect(() => {
    const key = highlightPaletteKey(highlightColors)
    const currentView = view
    if (!currentView || prevHighlightKey === undefined || prevHighlightKey === key) return
    prevHighlightKey = key
    if (untrack(() => mode === 'live' && session.text.includes('=='))) {
      currentView.dispatch({ effects: refreshHighlightsEffect.of(null) })
    }
  })

  $effect.pre(() => {
    const currentMode = mode
    const currentActive = active
    const currentPanel = panel
    const shouldPause =
      (prevMediaMode !== undefined && prevMediaMode !== currentMode)
      || (prevMediaActive === true && !currentActive)
    prevMediaMode = currentMode
    prevMediaActive = currentActive
    if (!shouldPause || !currentPanel) return
    currentPanel.querySelectorAll<HTMLMediaElement>('audio, video').forEach((media) => media.pause())
  })

  export async function navigateToFragment(fragment: string) {
    if (!fragment) return
    await session.waitForLoad()
    if (session.isDisposed) return
    mode = 'read'
    await tick()
    if (session.isDisposed) return
    panel?.querySelector('.note-read')?.querySelector(`#${CSS.escape(fragment)}`)?.scrollIntoView({ block: 'start' })
  }

  export async function navigateToLocation(line: number, column: number) {
    await session.waitForLoad()
    if (session.isDisposed || !view) return
    if (mode === 'read') {
      mode = 'live'
      await tick()
    }
    const clampedLine = Math.max(1, Math.min(view.state.doc.lines, Math.trunc(line) || 1))
    const docLine = view.state.doc.line(clampedLine)
    const offset = Math.max(0, Math.min(docLine.length, (Math.trunc(column) || 1) - 1))
    const pos = docLine.from + offset
    view.dispatch({
      selection: { anchor: pos },
      effects: EditorView.scrollIntoView(pos, { y: 'center' }),
    })
    view.focus()
  }

  function resolveMediaSrc(src: string, note: string | null = session.path, endpoint: string = effectiveMediaUrl): string | null {
    if (!src) return null
    if (/^https?:\/\//i.test(src)) return src
    if (!note || !endpoint || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(src)) return null
    const params = new URLSearchParams({ workspace: workspaceId, note, src })
    return `${endpoint}?${params}`
  }

  async function loadTextEmbed(source: string, label: string, note: string): Promise<TextEmbedViewData> {
    if (!isSupportedTextEmbedPath(source)) {
      return { ok: false, label, message: 'This file type does not support text previews.' }
    }
    const api = window.pywebview?.api
    if (!api?.resolve_note_link || !api.read_text_file) {
      return { ok: false, label, message: 'Text preview is unavailable.' }
    }
    let targetPath: string | undefined
    try {
      const target = await api.resolve_note_link(workspaceId, note, source)
      targetPath = target.path
      if (target.fragment) {
        return { ok: false, path: targetPath, label, message: 'Text previews do not support fragments.' }
      }
      if (!isSupportedTextEmbedPath(targetPath)) {
        return { ok: false, path: targetPath, label, message: 'This file type does not support text previews.' }
      }
      const result = await readTextFileResultFast(
        workspaceFileReadUrl,
        workspaceId,
        targetPath,
        () => api.read_text_file!(workspaceId, targetPath!),
      )
      if (!result.ok) {
        const message = result.reason === 'too_large'
          ? `Text preview is limited to ${Math.round(result.max_bytes / (1024 * 1024))} MB.`
          : result.reason === 'binary'
            ? 'This file contains binary data and cannot be previewed as text.'
            : 'This file uses an unsupported text encoding.'
        return { ok: false, path: targetPath, label, message }
      }
      const bounded = boundTextEmbedPreview(result.content.replace(/^\uFEFF/, ''))
      return {
        ok: true,
        path: targetPath,
        label,
        language: textEmbedLanguageName(targetPath),
        ...bounded,
      }
    } catch {
      return {
        ok: false,
        path: targetPath,
        label,
        message: 'Could not load this text preview. The file may be missing or outside this workspace.',
      }
    }
  }

  function loadTextEmbedInFlight(source: string, label: string, note: string): Promise<TextEmbedViewData> {
    const key = `${workspaceId}\0${note}\0${source}\0${label}`
    const existing = textEmbedInFlight.get(key)
    if (existing) return existing
    const pending = loadTextEmbed(source, label, note)
    textEmbedInFlight.set(key, pending)
    const removeIfCurrent = () => {
      if (textEmbedInFlight.get(key) === pending) textEmbedInFlight.delete(key)
    }
    void pending.then(removeIfCurrent, removeIfCurrent)
    return pending
  }

  async function loadMarkdownNoteEmbed(source: string, label: string, note: string): Promise<MarkdownNoteEmbedData> {
    if (!isMarkdownNoteEmbedPath(source)) {
      return { ok: false, label, message: 'This file is not a supported Markdown note.' }
    }
    const api = window.pywebview?.api
    if (!api?.resolve_note_link || !api.read_text_file) {
      return { ok: false, label, message: 'Markdown preview is unavailable.' }
    }
    let targetPath: string | undefined
    try {
      const target = await api.resolve_note_link(workspaceId, note, source)
      targetPath = target.path
      if (target.fragment) {
        return { ok: false, path: targetPath, label, message: 'Note previews do not support section fragments.' }
      }
      if (!isMarkdownNoteEmbedPath(targetPath)) {
        return { ok: false, path: targetPath, label, message: 'This file is not a supported Markdown note.' }
      }
      if (sameWorkspaceNotePath(targetPath, note)) {
        return { ok: false, path: targetPath, label, message: 'A note cannot embed itself.' }
      }
      const result = await readTextFileResultFast(
        workspaceFileReadUrl,
        workspaceId,
        targetPath,
        () => api.read_text_file!(workspaceId, targetPath!),
      )
      if (!result.ok) {
        const message = result.reason === 'too_large'
          ? `Markdown preview is limited to ${Math.round(result.max_bytes / (1024 * 1024))} MB.`
          : result.reason === 'binary'
            ? 'This note contains binary data and cannot be previewed as Markdown.'
            : 'This note uses an unsupported text encoding.'
        return { ok: false, path: targetPath, label, message }
      }
      const frontmatter = parseFrontmatter(result.content)
      const body = (frontmatter.kind === 'none' ? result.content : result.content.slice(frontmatter.bodyStart)).replace(/^\uFEFF/, '')
      return { ok: true, path: targetPath, label, ...boundMarkdownNotePreview(body) }
    } catch {
      return {
        ok: false,
        path: targetPath,
        label,
        message: 'Could not load this note preview. The note may be missing or outside this workspace.',
      }
    }
  }

  function loadMarkdownNoteEmbedInFlight(source: string, label: string, note: string): Promise<MarkdownNoteEmbedData> {
    const key = `${workspaceId}\0${note}\0${source}\0${label}`
    const existing = markdownNoteEmbedInFlight.get(key)
    if (existing) return existing
    const pending = loadMarkdownNoteEmbed(source, label, note)
    markdownNoteEmbedInFlight.set(key, pending)
    const removeIfCurrent = () => {
      if (markdownNoteEmbedInFlight.get(key) === pending) markdownNoteEmbedInFlight.delete(key)
    }
    void pending.then(removeIfCurrent, removeIfCurrent)
    return pending
  }

  function makeIconSvg(name: keyof typeof icons, size = 14): SVGSVGElement {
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

  function renderMarkdown(
    content: string,
    note: string | null,
    endpoint: string,
    options: { showFrontmatter?: boolean; embeddedNote?: boolean; nestedNoteEmbed?: boolean } = {},
  ): string {
    const fm = options.showFrontmatter === false ? null : parseFrontmatter(content)
    const body = fm && fm.kind !== 'none' ? content.slice(fm.bodyStart) : content
    const template = document.createElement('template')
    template.innerHTML = DOMPurify.sanitize(markdownParser.parse(body, { async: false }))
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
      const resolved = resolveMediaSrc(source, note, endpoint)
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
      table.parentNode?.insertBefore(wrap, table)
      wrap.appendChild(table)
    }
    if (fm?.kind === 'valid') {
      const card = document.createElement('div')
      card.className = 'read-fm-card'
      const label = document.createElement('span')
      label.className = 'read-fm-label'
      label.textContent = 'frontmatter'
      card.appendChild(label)

      const grid = document.createElement('div')
      grid.className = 'read-fm-grid'
      const createReadValue = (val: FrontmatterValue): HTMLElement => {
        if (val.kind === 'null' || val.kind === 'empty') {
          const span = document.createElement('span')
          span.className = 'read-fm-muted'
          span.textContent = val.kind === 'null' ? 'null' : '""'
          return span
        }
        const item = document.createElement('span')
        item.className = 'read-fm-item'
        for (const seg of parseFrontmatterInlineSegments(val.text)) {
          if (seg.kind === 'text') {
            const span = document.createElement('span')
            span.className = 'read-fm-text'
            span.textContent = seg.text
            item.appendChild(span)
            continue
          }
          const link = document.createElement('a')
          link.className = 'read-fm-link'
          link.href = seg.href
          link.title = seg.href
          link.textContent = seg.label
          item.appendChild(link)
        }
        return item
      }
      for (const field of fm.fields) {
        const keyEl = document.createElement('div')
        keyEl.className = 'read-fm-key'
        keyEl.textContent = field.key
        const valEl = document.createElement('div')
        valEl.className = field.kind === 'list' ? 'read-fm-val read-fm-list' : 'read-fm-val'
        if (field.kind === 'scalar') {
          valEl.appendChild(createReadValue(field.value))
        } else if (field.items.length === 0) {
          const emptyList = document.createElement('span')
          emptyList.className = 'read-fm-muted'
          emptyList.textContent = '[]'
          valEl.appendChild(emptyList)
        } else {
          for (const item of field.items) {
            valEl.appendChild(createReadValue(item))
          }
        }
        grid.append(keyEl, valEl)
      }
      card.appendChild(grid)
      template.content.prepend(card)
    } else if (fm?.kind === 'invalid') {
      const invalidBox = document.createElement('div')
      invalidBox.className = 'read-fm-invalid'
      const notice = document.createElement('div')
      notice.className = 'read-fm-invalid-banner'
      notice.textContent = 'Invalid YAML'
      notice.title = fm.error
      const pre = document.createElement('pre')
      pre.className = 'read-fm-raw'
      pre.textContent = fm.rawBlock
      invalidBox.append(notice, pre)
      template.content.prepend(invalidBox)
    }
    return template.innerHTML
  }

  function createMarkdownNoteEmbedView(data: MarkdownNoteEmbedData, mode: 'live' | 'read'): HTMLElement {
    const prefix = mode === 'live' ? 'cm-lp' : 'read'
    const wrapper = document.createElement('section')
    wrapper.className = `${prefix}-note-embed`
    if (data.path) wrapper.dataset.notePath = data.path
    const header = document.createElement('header')
    header.className = `${prefix}-note-embed-header`
    const title = document.createElement('span')
    title.className = `${prefix}-note-embed-title`
    title.textContent = data.label || data.path?.replace(/\\/g, '/').split('/').pop() || 'Note preview'
    header.appendChild(title)
    if (data.path) {
      const open = document.createElement('button')
      open.type = 'button'
      open.className = `${prefix}-note-embed-open`
      open.textContent = 'Open note'
      open.title = `Open ${data.path}`
      open.setAttribute('aria-label', `Open embedded note ${data.path}`)
      open.addEventListener('mousedown', (event) => event.preventDefault())
      open.addEventListener('click', (event) => {
        event.preventDefault()
        event.stopPropagation()
        if (open.isConnected) void Promise.resolve(onOpenFile(data.path!)).catch(() => {
          const status = wrapper.querySelector<HTMLElement>(`.${prefix}-note-embed-status`)
          if (status) status.textContent = 'Could not open this note.'
        })
      })
      header.appendChild(open)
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
    body.className = `${prefix}-note-embed-body`
    body.innerHTML = renderMarkdown(data.content, data.path, effectiveMediaUrl, {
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
      if (href) void openNoteOrExternalLink(href, isMiddle || event.ctrlKey || event.metaKey, link.dataset.noteBase)
    }
    wrapper.addEventListener('click', activateLink)
    wrapper.addEventListener('auxclick', activateLink)
    if (mode === 'live') {
      wrapper.addEventListener('click', (event) => {
        const target = event.target as Element | null
        if (target?.closest('.read-code-wrap, .read-code-copy')) void handleReadClick(event)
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

  async function openNoteOrExternalLink(href: string, newTab: boolean, baseNotePath: string | null = session.path) {
    if (!baseNotePath) return
    const api = window.pywebview?.api
    if (!api) return
    session.error = ''
    try {
      if (/^https?:\/\//i.test(href)) await api.open_external_link(href)
      else {
        const target = await api.resolve_note_link(workspaceId, baseNotePath, href)
        if (session.isDisposed) return
        if (!target.path.toLowerCase().endsWith('.md') && target.fragment) {
          session.error = 'Opening a specific section of this file is not supported.'
          return
        }
        if (target.path !== session.path) await onOpenFile(target.path, target.fragment, { newTab })
        else if (target.fragment) await navigateToFragment(target.fragment)
      }
    } catch (reason) { session.error = 'Could not open the link.'; console.error(reason) }
  }

  async function handleReadClick(event: MouseEvent) {
    const element = event.target as Element
    const wrapButton = element.closest<HTMLButtonElement>('.read-code-wrap')
    if (wrapButton && event.type === 'click') {
      event.preventDefault()
      const block = wrapButton.closest('.read-code-block')
      const wrapped = block ? block.classList.toggle('wrapped') : false
      wrapButton.classList.toggle('active', wrapped)
      wrapButton.setAttribute('aria-pressed', String(wrapped))
      return
    }
    const copyButton = element.closest<HTMLButtonElement>('.read-code-copy')
    if (copyButton && event.type === 'click') {
      event.preventDefault()
      const pre = copyButton.closest('.read-code-block')?.querySelector('pre')
      const code = pre?.querySelector('code')
      const textToCopy = code ? (code.textContent ?? '').replace(/\r?\n$/, '') : (pre?.textContent ?? '')
      try {
        await navigator.clipboard.writeText(textToCopy)
        copyButton.replaceChildren(makeIconSvg('check', 13))
        copyButton.classList.add('copied')
        setTimeout(() => {
          if (!copyButton.isConnected) return
          copyButton.replaceChildren(makeIconSvg('copy', 13))
          copyButton.classList.remove('copied')
        }, 1500)
      } catch (reason) { console.error(reason) }
      return
    }
    if (event.type === 'auxclick' && event.button !== 1) return
    const link = element.closest('a')
    if (!link || !session.path) return
    event.preventDefault()
    const newTab = event.button === 1 || event.ctrlKey || event.metaKey
    const href = link.getAttribute('href') ?? ''
    await openNoteOrExternalLink(href, newTab, link.dataset.noteBase || session.path)
  }

  function linkMousedown(event: MouseEvent) {
    if (event.button === 1 && (event.target as Element).closest('a')) event.preventDefault()
  }

  function observeReadCodeBlocks(node: HTMLElement): IntersectionObserver | null {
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

  function startReadMedia(node: HTMLElement) {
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

  function startReadTextEmbeds(node: HTMLElement) {
    for (const placeholder of node.querySelectorAll<HTMLElement>('.read-text-embed-placeholder[data-embed-source]')) {
      if (placeholder.dataset.embedLoading === 'true') continue
      const source = placeholder.dataset.embedSource ?? ''
      const note = placeholder.dataset.embedNote ?? ''
      const label = placeholder.dataset.embedLabel ?? ''
      if (!source || !note) continue
      placeholder.dataset.embedLoading = 'true'
      void loadTextEmbedInFlight(source, label, note).then((result) => {
        if (!placeholder.isConnected || placeholder.dataset.embedSource !== source) return
        const owningNote = placeholder.closest<HTMLElement>('.read-note-embed[data-note-path], .cm-lp-note-embed[data-note-path]')?.dataset.notePath
          ?? placeholder.closest('.note-panel')?.getAttribute('data-note-path')
        if (owningNote !== note) return
        const mode = placeholder.closest('.cm-lp-note-embed') ? 'live' : 'read'
        placeholder.replaceWith(createTextEmbedView(result, mode, (path) => onOpenFile(path)))
      }).catch(() => {
        if (!placeholder.isConnected) return
        placeholder.replaceWith(createTextEmbedView({
          ok: false,
          label,
          message: 'Could not load this text preview.',
        }, 'read', (path) => onOpenFile(path)))
      })
    }
  }

  function startReadMarkdownEmbeds(node: HTMLElement, codeObservers: IntersectionObserver[]) {
    for (const placeholder of node.querySelectorAll<HTMLElement>('.read-note-embed-placeholder[data-embed-source]')) {
      if (placeholder.dataset.embedLoading === 'true') continue
      const source = placeholder.dataset.embedSource ?? ''
      const note = placeholder.dataset.embedNote ?? ''
      const label = placeholder.dataset.embedLabel ?? ''
      if (!source || !note) continue
      placeholder.dataset.embedLoading = 'true'
      void loadMarkdownNoteEmbedInFlight(source, label, note).then((result) => {
        if (!placeholder.isConnected || placeholder.dataset.embedSource !== source) return
        if (placeholder.closest('.note-panel')?.getAttribute('data-note-path') !== note) return
        const view = createMarkdownNoteEmbedView(result, 'read')
        placeholder.replaceWith(view)
        if (result.ok) {
          startReadMedia(view)
          startReadTextEmbeds(view)
          const observer = observeReadCodeBlocks(view)
          if (observer) codeObservers.push(observer)
        }
      }).catch(() => {
        if (!placeholder.isConnected) return
        placeholder.replaceWith(createMarkdownNoteEmbedView({
          ok: false,
          label,
          message: 'Could not load this note preview.',
        }, 'read'))
      })
    }
  }

  function stopReadMedia(node: HTMLElement) {
    node.querySelectorAll<HTMLMediaElement>('audio, video').forEach((media) => {
      media.pause()
      media.removeAttribute('src')
      media.load()
    })
  }

  function linkHandler(node: HTMLElement, _html: string) {
    node.addEventListener('click', handleReadClick)
    node.addEventListener('auxclick', handleReadClick)
    node.addEventListener('mousedown', linkMousedown)
    startReadMedia(node)
    startReadTextEmbeds(node)
    const embedCodeObservers: IntersectionObserver[] = []
    startReadMarkdownEmbeds(node, embedCodeObservers)
    let codeObserver = observeReadCodeBlocks(node)
    return {
      update() {
        codeObserver?.disconnect()
        while (embedCodeObservers.length) embedCodeObservers.pop()?.disconnect()
        startReadMedia(node)
        startReadTextEmbeds(node)
        startReadMarkdownEmbeds(node, embedCodeObservers)
        codeObserver = observeReadCodeBlocks(node)
      },
      destroy: () => {
        codeObserver?.disconnect()
        codeObserver = null
        while (embedCodeObservers.length) embedCodeObservers.pop()?.disconnect()
        stopReadMedia(node)
        node.removeEventListener('click', handleReadClick)
        node.removeEventListener('auxclick', handleReadClick)
        node.removeEventListener('mousedown', linkMousedown)
      },
    }
  }

  function handleSheetMousedown(event: MouseEvent) {
    if (event.button !== 0 || mode === 'read' || !session.path || !view || freezeEditors || session.prompt) return
    const target = event.target as HTMLElement | null
    if (!target) return
    const scroller = target.closest<HTMLElement>('.cm-scroller') ?? (event.currentTarget as HTMLElement | null)
    if (scroller && isClickOnScrollbar(event, scroller)) return
    if (target.closest('.cm-content') || target.closest('.cm-gutters') || target.closest('.cm-panels') || target.closest('button, a, input, summary')) return
    event.preventDefault()
    const end = view.state.doc.length
    view.dispatch({ selection: { anchor: end } })
    view.focus()
  }

  function setDocument(content: string, reason: DocumentLoadReason) {
    const outerScroller = panel?.querySelector<HTMLElement>('.note-scroll') ?? null
    replaceEditorDocument(view, content, extensions(content), reason, outerScroller)
    if (reason === 'initial' && mode === 'live') {
      const prefix = extractFrontmatterPrefix(view.state.doc)
      const fm = prefix ? parseFrontmatter(prefix) : null
      if (fm && fm.kind === 'valid' && fm.bodyStart > fm.blockTo && fm.bodyStart <= view.state.doc.length) {
        view.dispatch({ selection: { anchor: fm.bodyStart } })
      }
    }
    cursor = editorCursor(view.state)
  }

  function livePreviewExtensions() {
    return createLivePreviewExtensions({
      resolveImageSrc: (src) => resolveMediaSrc(src),
      getMediaUrl: () => effectiveMediaUrl,
      getHighlightColors: () => highlightColors,
      onOpenLink: (href, options) => { void openNoteOrExternalLink(href, options.newTab) },
      notePath: session.path ?? notePath,
      loadTextEmbed: loadTextEmbedInFlight,
      onOpenTextFile: (path) => onOpenFile(path),
      loadMarkdownNoteEmbed: loadMarkdownNoteEmbedInFlight,
      renderMarkdownNoteEmbed: (data) => createMarkdownNoteEmbedView(data, 'live'),
      onMarkdownNoteEmbedMounted: (node) => {
        startReadMedia(node)
        startReadTextEmbeds(node)
        const codeObserver = observeReadCodeBlocks(node)
        return () => codeObserver?.disconnect()
      },
    })
  }

  function attachmentFilesFromTransfer(transfer: DataTransfer | null): { files: File[]; unsupportedCount: number } {
    if (!transfer) return { files: [], unsupportedCount: 0 }
    const fromItems = Array.from(transfer.items)
      .filter((item) => item.kind === 'file')
      .map((item) => item.getAsFile())
      .filter((file): file is File => Boolean(file))
    const files = [...fromItems, ...Array.from(transfer.files)]
    const seen = new Set<string>()
    const supported: File[] = []
    let unsupportedCount = 0
    for (const file of files) {
      const key = `${file.name}\u0000${file.size}\u0000${file.type}`
      if (seen.has(key)) continue
      seen.add(key)
      if (!attachmentKindForFile(file.name, file.type)) unsupportedCount += 1
      else supported.push(file)
    }
    return { files: supported, unsupportedCount }
  }

  function transferHasFiles(transfer: DataTransfer | null): boolean {
    return Boolean(transfer && (
      Array.from(transfer.types).includes('Files')
      || Array.from(transfer.items).some((item) => item.kind === 'file')
    ))
  }

  async function encodeAttachment(file: File): Promise<string> {
    const kind = attachmentKindForFile(file.name, file.type)
    if (kind === 'text' && file.size > MAX_TEXT_ATTACHMENT_BYTES) {
      throw new Error('Text attachments must be 2 MiB or smaller.')
    }
    if (file.size > MAX_ATTACHMENT_BYTES) throw new Error('Attachments must be 20 MiB or smaller.')
    const bytes = new Uint8Array(await file.arrayBuffer())
    let binary = ''
    for (let offset = 0; offset < bytes.length; offset += 32_768) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 32_768))
    }
    return btoa(binary)
  }

  function attachmentContextIsCurrent(sourceView: EditorView, sourcePath: string, sourceTabKey: string): boolean {
    return !session.isDisposed
      && view === sourceView
      && session.path === sourcePath
      && tabKey === sourceTabKey
      && active
      && mode !== 'read'
      && !editorReadOnly
  }

  async function addAttachmentFiles(
    files: File[],
    sourceView: EditorView,
    userEvent: 'input.paste' | 'input.drop',
    dropPosition?: number,
    unsupportedCount = 0,
  ) {
    const sourcePath = session.path
    const sourceTabKey = tabKey
    const originalState = sourceView.state
    const originalSelection = originalState.selection.main
    const insertionRange = dropPosition === undefined
      ? { from: originalSelection.from, to: originalSelection.to }
      : { from: dropPosition, to: dropPosition }
    const api = window.pywebview?.api
    if (!sourcePath || !attachmentContextIsCurrent(sourceView, sourcePath, sourceTabKey)) return
    if (!api?.save_attachment) {
      session.error = 'Attachments are unavailable because the workspace backend is not connected.'
      return
    }

    const references: string[] = []
    const errors: string[] = []
    for (const file of files.slice(0, 10)) {
      try {
        const saved = await api.save_attachment(
          workspaceId,
          sourcePath,
          file.name || 'attachment',
          file.type.toLowerCase(),
          await encodeAttachment(file),
        )
        const reference = markdownAttachmentReference(saved.name, saved.relative_href)
        if (!attachmentContextIsCurrent(sourceView, sourcePath, sourceTabKey)) {
          if (!session.isDisposed && view === sourceView && tabKey === sourceTabKey) {
            session.error = `The attachment was saved at ${saved.path}, but the editor changed before its link could be inserted.`
          }
          return
        }
        references.push(reference)
      } catch (reason) {
        errors.push(reason instanceof Error ? reason.message : 'Could not save an attachment.')
      }
    }

    if (!attachmentContextIsCurrent(sourceView, sourcePath, sourceTabKey)) return
    if (references.length && !sourceView.state.doc.eq(originalState.doc)) {
      session.error = `The attachment was saved, but the note changed before its link could be inserted. Add this link manually: ${references.join(' ')}`
      return
    }
    const transaction = createAttachmentInsertion(sourceView.state, references, userEvent, insertionRange)
    if (transaction) {
      sourceView.dispatch(transaction)
      sourceView.focus()
    }
    const notices: string[] = []
    if (files.length > 10) {
      notices.push('Only the first 10 supported files were added. Paste or drop the remaining files separately.')
    }
    if (unsupportedCount > 0) {
      notices.push(`Skipped ${unsupportedCount} unsupported file${unsupportedCount === 1 ? '' : 's'}. Supported files include images, audio, video, PDF, Markdown, and text/code.`)
    }
    if (errors.length) {
      const message = errors[0] ?? ''
      if (message.includes('20 MiB') || message.includes('2 MiB')) notices.push(message)
      else if (message.includes('not supported')) notices.push('This attachment file type is not supported.')
      else if (message.includes('MIME type') || message.includes('does not match')) {
        notices.push('The file contents or declared type do not match its filename.')
      } else if (message.includes('UTF-8') || message.includes('NUL')) {
        notices.push('Text and Markdown attachments must be UTF-8 text without binary data.')
      } else if (message.includes('empty')) notices.push('Empty files cannot be added as attachments.')
      else notices.push('Could not save an attachment. Check the file and workspace attachment folder.')
    }
    if (notices.length) session.error = notices.join(' ')
  }

  function attachmentInputExtensions() {
    return EditorView.domEventHandlers({
      paste(event, currentView) {
        if (mode === 'read' || editorReadOnly || !active) return false
        if (!transferHasFiles(event.clipboardData)) return false
        const { files, unsupportedCount } = attachmentFilesFromTransfer(event.clipboardData)
        if (!files.length) {
          event.preventDefault()
          session.error = 'This file type cannot be added as an attachment.'
          return true
        }
        event.preventDefault()
        void addAttachmentFiles(files, currentView, 'input.paste', undefined, unsupportedCount)
        return true
      },
      dragover(event, currentView) {
        if (mode === 'read' || editorReadOnly || !active) return false
        if (!transferHasFiles(event.dataTransfer)) return false
        event.preventDefault()
        if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
        return true
      },
      drop(event, currentView) {
        if (mode === 'read' || editorReadOnly || !active) return false
        const { files, unsupportedCount } = attachmentFilesFromTransfer(event.dataTransfer)
        if (!files.length) {
          if (!transferHasFiles(event.dataTransfer)) return false
          event.preventDefault()
          session.error = 'This file type cannot be added as an attachment. Supported files include images, audio, video, PDF, Markdown, and text/code.'
          return true
        }
        event.preventDefault()
        const position = currentView.posAtCoords({ x: event.clientX, y: event.clientY })
        void addAttachmentFiles(files, currentView, 'input.drop', position ?? currentView.state.selection.main.head, unsupportedCount)
        return true
      },
    })
  }

  function extensions(content = '') {
    return createMarkdownEditorExtensions([
      noteLineEndings(content),
      lineNumbersCompartment.of(lineNumbersExtension(showLineNumbers)),
      wordWrapCompartment.of(wordWrapExtension(wordWrap)),
      tabSizeCompartment.of(tabSizeExtension(tabSize)),
      livePreviewCompartment.of(mode === 'live' ? livePreviewExtensions() : []),
      editableCompartment.of(EditorView.editable.of(!editorReadOnly)),
      readOnlyCompartment.of(EditorState.readOnly.of(editorReadOnly)),
      attachmentInputExtensions(),
      selectionToolbarExtension(() => selectionToolbar, () => highlightColors),
      EditorView.updateListener.of((update) => {
        if (update.docChanged || update.selectionSet) cursor = editorCursor(update.state)
        if (update.docChanged) {
          session.onEditorTextChange(noteText(update.state))
        }
      }),
    ])
  }

  onMount(() => {
    if (!workspaceMediaUrl) {
      void window.pywebview?.api?.media_url?.(workspaceId).then((url) => {
        if (session.isDisposed) return
        fetchedMediaUrl = url
      }).catch(console.error)
    }
    prevReadOnly = editorReadOnly
    prevLineNumbers = showLineNumbers
    prevWordWrap = wordWrap
    prevMode = mode
    prevMediaUrl = effectiveMediaUrl
    prevHighlightKey = highlightPaletteKey(highlightColors)
    view = new EditorView({ state: EditorState.create({ extensions: extensions() }), parent: host })
    cursor = editorCursor(view.state)
    session.start()
    return () => {
      if (outlineTimer !== undefined) clearTimeout(outlineTimer)
      panel?.querySelectorAll<HTMLMediaElement>('audio, video').forEach((media) => media.pause())
      textEmbedInFlight.clear()
      markdownNoteEmbedInFlight.clear()
      session.dispose()
      view.destroy()
    }
  })

  export function prepareClose(): Promise<boolean> { return session.prepareClose() }
  export function waitForLoad(): Promise<void> { return session.waitForLoad() }
  export function waitForSave(): Promise<boolean> { return session.waitForSave() }
  export function resumeAfterFailedClose() { session.resumeAfterFailedClose() }
  export function save(expected?: string): Promise<boolean> { return session.save(expected) }
  export function scheduleExternalCheck() { session.scheduleExternalCheck() }
  export function checkExternalNow(): Promise<void> { return session.checkExternalNow() }
  export function hasUnsavedWork(): boolean { return session.hasUnsavedWork() }
  export function getDirtySnapshot(): SearchSnapshot | null {
    return session.dirty && session.path ? { path: session.path, content: session.text } : null
  }
  export function getCompareSnapshot() {
    return {
      path: session.path ?? '',
      version: session.version,
      currentText: session.text,
      savedText: session.savedText,
      diskText: session.conflict ? session.diskText : undefined,
      conflict: session.conflict,
    }
  }
  export function canRestoreSavedVersion(): boolean { return session.canRestoreSavedVersion() }
  export function closeStatus(): EditorStatus { return session.closeStatus() }
  export function discardForClose(): Promise<boolean> { return session.discardForClose() }
  export function relocatePath(newPath: string) { session.relocate(newPath) }
  export function reloadAfterMove(expectedContent?: string): Promise<void> { return session.reloadAfterMove(expectedContent) }
  export function toggleReadMode() {
    if (mode === 'read') {
      mode = lastEditMode
    } else {
      lastEditMode = mode
      mode = 'read'
    }
  }
  export function toggleSourceLiveMode() {
    if (mode === 'source') {
      mode = 'live'
      lastEditMode = 'live'
    } else {
      mode = 'source'
      lastEditMode = 'source'
    }
  }
  export function insertTextAtCursor(text: string): boolean {
    if (!view || mode === 'read' || editorReadOnly || !text) return false
    const transaction = createTemplateInsertion(view.state, text)
    if (!transaction) return false
    view.dispatch(transaction)
    view.focus()
    return true
  }
  export function focusEditor() {
    if (mode === 'read') {
      readSurfaceEl?.focus()
      return
    }
    if (view && !editorReadOnly) view.focus()
  }
</script>

<svelte:window onfocus={() => { if (active && !document.querySelector('dialog[open]')) void session.refreshDraftChoices() }} />

<section class="note-panel" class:inactive={!active} aria-label="Markdown editor" aria-hidden={!active} inert={!active} bind:this={panel} data-note-path={notePath} data-editor-kind="markdown">
  <div class="note-toolbar">
    <div class="note-nav-buttons">
      <button class="icon-button note-nav-btn" onclick={() => onNavigateBack?.()} disabled={!canGoBack || freezeEditors} aria-label="Navigate back" title="Navigate back"><Icon name="arrow-left" size={14} /></button>
      <button class="icon-button note-nav-btn" onclick={() => onNavigateForward?.()} disabled={!canGoForward || freezeEditors} aria-label="Navigate forward" title="Navigate forward"><Icon name="arrow-right" size={14} /></button>
    </div>
    {#if session.path}
      <div class="note-toolbar-actions">
        <div class="note-mode-group" role="group" aria-label="Editor mode">
          <button onclick={() => { mode = 'source'; lastEditMode = 'source' }} aria-pressed={mode === 'source'} aria-label="Source" title="Source mode (Ctrl+Shift+E)"><Icon name="source-code" size={14} /></button>
          <button onclick={() => { mode = 'live'; lastEditMode = 'live' }} aria-pressed={mode === 'live'} aria-label="Live" title="Live preview (Ctrl+Shift+E)"><Icon name="rich-page" size={14} /></button>
          <button onclick={() => mode = 'read'} aria-pressed={mode === 'read'} aria-label="Read" title="Read mode (Ctrl+Shift+M)"><Icon name="book-open" size={14} /></button>
        </div>
        <button onclick={() => session.save()} disabled={!session.dirty || session.saving || session.conflict || freezeEditors || session.prompt} aria-label="Save" title="Save"><Icon name="save" size={14} /></button>
        <details class="note-more-menu" bind:open={moreMenuOpen}>
          <summary aria-label="More note actions" title="More note actions"><Icon name="ellipsis" size={14} /></summary>
          <PopupMenu class="note-more-content">
            <button class="popup-menu-item note-more-compact-only" disabled={!canGoBack || freezeEditors} onclick={() => { moreMenuOpen = false; onNavigateBack?.() }}>Back</button>
            <button class="popup-menu-item note-more-compact-only" disabled={!canGoForward || freezeEditors} onclick={() => { moreMenuOpen = false; onNavigateForward?.() }}>Forward</button>
            <div class="popup-menu-divider note-more-compact-only"></div>
            <button class="popup-menu-item note-more-compact-only" aria-pressed={mode === 'source'} onclick={() => { moreMenuOpen = false; mode = 'source'; lastEditMode = 'source' }}>Source{#if mode === 'source'}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}</button>
            <button class="popup-menu-item note-more-compact-only" aria-pressed={mode === 'live'} onclick={() => { moreMenuOpen = false; mode = 'live'; lastEditMode = 'live' }}>Live{#if mode === 'live'}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}</button>
            <button class="popup-menu-item note-more-compact-only" aria-pressed={mode === 'read'} onclick={() => { moreMenuOpen = false; mode = 'read' }}>Read{#if mode === 'read'}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}</button>
            <div class="popup-menu-divider note-more-compact-only"></div>
            <button class="popup-menu-item note-more-compact-only" disabled={!session.dirty || session.saving || session.conflict || freezeEditors || session.prompt} onclick={() => { moreMenuOpen = false; session.save() }}>Save</button>
            <div class="popup-menu-divider note-more-compact-only"></div>
            <button class="popup-menu-item" disabled={!onRename || freezeEditors || session.prompt} onclick={() => { moreMenuOpen = false; onRename?.() }}>Rename</button>
            <button class="popup-menu-item" disabled title="Not available yet">Copy</button>
            <div class="popup-menu-divider"></div>
            <strong>Read surface</strong>
            <button class="popup-menu-item" aria-pressed={readSurface === 'framed'} onclick={() => { moreMenuOpen = false; void onSetReadSurface?.('framed') }}>Framed{#if readSurface === 'framed'}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}</button>
            <button class="popup-menu-item" aria-pressed={readSurface === 'seamless'} onclick={() => { moreMenuOpen = false; void onSetReadSurface?.('seamless') }}>Seamless{#if readSurface === 'seamless'}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}</button>
            {#if pageWidthPresets.length}
              <div class="popup-menu-divider"></div>
              <strong>Page width</strong>
              {#each pageWidthPresets as preset (preset.value)}
                <button class="popup-menu-item" aria-pressed={pageWidth === preset.value} title={preset.title} onclick={() => { moreMenuOpen = false; void onSetPageWidth?.(preset.value) }}>{preset.label}{#if pageWidth === preset.value}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}</button>
              {/each}
            {/if}
          </PopupMenu>
        </details>
      </div>
    {/if}
  </div>
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="note-scroll" onmousedown={handleSheetMousedown}>
    <div class="note-sheet">
      {#if !session.path}
        <div class="note-empty-state">
          <h2>No note selected</h2>
          <p>Choose a Markdown file from the workspace tree.</p>
        </div>
      {/if}
      <div class="note-content" class:live-preview={mode === 'live'} hidden={!session.path || mode === 'read'} bind:this={host}></div>
      {#if session.path && mode === 'read'}<article class="note-content note-read" tabindex="-1" bind:this={readSurfaceEl} use:linkHandler={rendered}>{@html rendered}</article>{/if}
    </div>
  </div>
  {#if session.message || session.error || session.draftError || session.otherDrafts.length || session.conflict || session.prompt}
    <div class="note-notices">
      {#if session.message && !session.conflict}<p role="status" class="status-notice">{session.message}</p>{/if}
      {#if session.error}<p role="alert" class="note-error">{session.error}</p>{/if}
      {#if session.draftError}<p role="alert" class="note-error">{session.draftError}</p>{/if}
      {#if session.otherDrafts.length}
        <EditorDrafts {session} {freezeEditors} label="note" />
      {/if}
      {#if session.conflict}
        <div role="alert" class="note-conflict">
          <span>{session.message || (session.missing ? 'The note is missing or cannot be read.' : 'The note changed outside acornwiki.')}</span>
          {#if !session.missing}
            <button disabled={session.saving || freezeEditors || session.prompt} onclick={() => session.loadDisk()}>Load disk version</button>
            {#if session.dirty}<button disabled={session.saving || freezeEditors || session.prompt} onclick={() => { if (window.confirm('Replace the disk version with the editor content?')) void session.save(session.diskVersion) }}>Overwrite with editor version</button>{/if}
          {/if}
          <button disabled={session.saving || freezeEditors || session.prompt} onclick={() => void session.checkExternal()}>Check again</button>
        </div>
      {/if}
      {#if session.prompt}
        <div role="alert" class="note-conflict">You have unsaved changes.
          <button onclick={() => session.resolveClose('save')}>Save</button>
          <button onclick={() => session.resolveClose('discard')}>Discard</button>
          <button onclick={() => session.resolveClose('cancel')}>Cancel</button>
        </div>
      {/if}
    </div>
  {/if}
</section>
