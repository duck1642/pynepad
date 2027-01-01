<script lang="ts">
  import { onMount, tick, untrack } from 'svelte'
  import { Compartment, EditorState } from '@codemirror/state'
  import { EditorView } from '@codemirror/view'
  import { Marked } from 'marked'
  import DOMPurify from 'dompurify'
  import { createHighlightMarked, DEFAULT_HIGHLIGHT_COLORS, type HighlightColor } from './highlightSyntax'
  import { selectionToolbarExtension, type SelectionToolbarOptions } from './selectionToolbar'
  import Icon from '../components/Icon.svelte'
  import PopupMenu from '../components/PopupMenu.svelte'
  import ReadSearch from './ReadSearch.svelte'
  import { captureEditorHistoryJson, inNoteReplaceExtension, isClickOnScrollbar, openFindInEditor, replaceEditorDocument, restoreEditorTransferState, type DocumentLoadReason } from './editorCore'
  import EditorDrafts from '../components/EditorDrafts.svelte'
  import HistoryErrorNotice from '../components/HistoryErrorNotice.svelte'
  import { FileSession, type SaveSource } from '../app/fileSession.svelte'
  import { createLivePreviewExtensions, extractFrontmatterPrefix, refreshHighlightsEffect, refreshImagesEffect, refreshLinksEffect } from './livePreview'
  import { extractRawFrontmatterBlock, parseFrontmatter } from './frontmatter'
  import { extractOutlineFromMarkdown } from './markdownOutline'
  import { readNoteFast } from '../app/fastFileRead'
  import type { MarkdownNoteEmbedData } from '../app/markdownNoteEmbeds'
  import { createTemplateInsertion } from '../app/templates'
  import {
    createMarkdownEditorExtensions,
    highlightCodeElement,
    lineNumbersExtension,
    tabSizeExtension,
    wordWrapExtension,
  } from './markdownEditor'
  import { noteLineEndings, noteText } from './noteLineEndings'
  import { documentCounts, editorCursor } from './documentInfo'
  import { createAttachmentInputExtensions } from './editorAttachments'
  import { createEmbedLoaders } from './embedLoaders'
  import {
    createMarkdownNoteEmbedView,
    makeIconSvg,
    observeReadCodeBlocks,
    renderMarkdownHtml,
    startReadMarkdownEmbeds,
    startReadMedia,
    startReadTextEmbeds,
    stopReadMedia,
  } from './readRenderer'
  import type {
    DocumentInfo,
    EditorPreferences,
    EditorStatus,
    FlatOutlineHeading,
    LoadedFileSnapshot,
    NoteMode,
    PageWidthPreset,
    SearchSnapshot,
  } from '../sharedTypes'
  import type { EditorTransferState } from '../app/bridgeTypes'

  const markdownParser = new Marked(createHighlightMarked(() => highlightColors))

  let {
    workspaceId,
    workspaceName = '',
    workspaceMediaUrl = '',
    workspaceFileReadUrl = '',
    tabKey,
    notePath,
    takeInitialSnapshot,
    takeInitialTransfer,
    active,
    freezeEditors = false,
    editorPreferences,
    showLineNumbers = false,
    wordWrap = true,
    tabSize = 4,
    selectionToolbar = { mode: 'off', delay: 500 },
    highlightColors = DEFAULT_HIGHLIGHT_COLORS,
    defaultMode = 'live',
    pageWidth = '96ch',
    pageWidthPresets = [],
    onSetPageWidth,
    canGoBack = false,
    canGoForward = false,
    onNavigateBack,
    onNavigateForward,
    onRename,
    onOpenFile,
    onFindMissingFile,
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
    takeInitialTransfer?: () => EditorTransferState | undefined
    active: boolean
    freezeEditors?: boolean
    editorPreferences: EditorPreferences
    showLineNumbers?: boolean
    wordWrap?: boolean
    tabSize?: number
    selectionToolbar?: SelectionToolbarOptions
    highlightColors?: HighlightColor[]
    defaultMode?: NoteMode
    pageWidth?: string
    pageWidthPresets?: { value: PageWidthPreset; label: string; title: string }[]
    onSetPageWidth?: (width: PageWidthPreset) => void | Promise<void>
    canGoBack?: boolean
    canGoForward?: boolean
    onNavigateBack?: () => void
    onNavigateForward?: () => void
    onRename?: () => void
    onOpenFile: (path: string, fragment?: string, options?: { newTab?: boolean }) => void | Promise<void>
    onFindMissingFile?: (query: string) => void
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
  const findReplaceCompartment = new Compartment()
  const livePreviewCompartment = new Compartment()
  const embedLoaders = createEmbedLoaders({
    getWorkspaceId: () => workspaceId,
    getWorkspaceFileReadUrl: () => workspaceFileReadUrl,
  })

  let mode = $state<NoteMode>(untrack(() => defaultMode))
  let lastEditMode = $state<'live' | 'source'>(untrack(() => (defaultMode === 'source' ? 'source' : 'live')))
  let moreMenuOpen = $state(false)
  let readSearchOpen = $state(false)
  let readFindQuery = $state('')
  $effect(() => { if (mode !== 'read') readSearchOpen = false })
  let outlineReady = $state(false)
  let fetchedMediaUrl = $state('')
  let effectiveMediaUrl = $derived(workspaceMediaUrl || fetchedMediaUrl)
  let outline = $state<FlatOutlineHeading[]>([])
  let outlineTimer: ReturnType<typeof setTimeout> | undefined
  let lastOutlinePath: string | null = null
  let prevReadOnly: boolean | undefined
  let prevFindReplace: boolean | undefined
  let prevLineNumbers: boolean | undefined
  let prevWordWrap: boolean | undefined
  let prevMode: NoteMode | undefined
  let prevEditMode: 'live' | 'source' | undefined
  let modeAnchor: { pos: number; top: number; center?: boolean } | undefined
  let prevMediaUrl: string | undefined
  let prevHighlightKey: string | undefined
  let prevMediaMode: NoteMode | undefined
  let prevMediaActive: boolean | undefined

  let pendingTransfer = untrack(() => takeInitialTransfer?.())
  const session = new FileSession({
    entityLabel: 'note',
    draftId: untrack(() => workspaceId),
    getDraft: (id, path) => window.pywebview?.api?.get_drafts?.(id, path) ?? Promise.resolve([]),
    saveDraft: (id, path, text, version) => window.pywebview?.api?.save_draft?.(id, path, text, version) ?? Promise.reject(new Error('Draft storage unavailable')),
    discardDraft: (id, path, revision) => window.pywebview?.api?.discard_draft?.(id, path, revision) ?? Promise.reject(new Error('Draft storage unavailable')),
    initialPath: untrack(() => notePath),
    initialSnapshot: pendingTransfer ? undefined : untrack(() => takeInitialSnapshot?.()),
    initialTransfer: pendingTransfer,
    read: async (targetPath) => {
      const api = window.pywebview?.api
      if (!api) throw new Error('Backend unavailable')
      const note = await readNoteFast(workspaceFileReadUrl, workspaceId, targetPath, () => api.read_note(workspaceId, targetPath))
      return { ok: true, file: note }
    },
    save: async (targetPath, content, expectedVersion, hasBom, source: SaveSource, skipHistory = false) => {
      const api = window.pywebview?.api
      if (!api) throw new Error('Backend unavailable')
      return await api.save_note(workspaceId, targetPath, content, expectedVersion, hasBom, source, skipHistory)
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

  let rendered = $state('')
  let renderedKey = ''
  let renderedPath = ''

  $effect.pre(() => {
    const path = session.path
    if (!path) {
      rendered = ''
      renderedKey = ''
      renderedPath = ''
      return
    }
    if (path !== renderedPath && mode !== 'read') {
      rendered = ''
      renderedKey = ''
      renderedPath = path
      return
    }
    if (mode !== 'read') return
    const text = session.text
    const mediaUrl = effectiveMediaUrl
    const key = `${path}\0${mediaUrl}\0${text}`
    if (key !== renderedKey) {
      renderedKey = key
      renderedPath = path
      rendered = renderMarkdown(text, path, mediaUrl)
    }
  })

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
    if (!ready) return
    if (path !== lastOutlinePath || untrack(() => mode) === 'read' || text.length < 32_768) {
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
    const enabled = editorPreferences.find_replace
    const currentView = view
    if (!currentView) return
    if (prevFindReplace === undefined) { prevFindReplace = enabled; return }
    if (prevFindReplace === enabled) return
    prevFindReplace = enabled
    currentView.dispatch({ effects: findReplaceCompartment.reconfigure(inNoteReplaceExtension(enabled)) })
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

  function* modeTables(editor: EditorView, article?: HTMLElement) {
    const root = article ?? editor.contentDOM
    const selector = article ? ':scope > .read-table-wrap[data-note-pos]' : ':scope > .cm-lp-table-block'
    for (const block of root.querySelectorAll<HTMLElement>(selector)) {
      const table = block.querySelector('table')
      if (!table) continue
      const pos = article ? Number(block.dataset.notePos) : editor.posAtDOM(block)
      if (!Number.isInteger(pos) || pos < 0 || pos > editor.state.doc.length) continue
      yield { table, header: editor.state.doc.lineAt(pos).number }
    }
  }

  // The Markdown delimiter line has no rendered row. Map it to the header.
  function renderedRow(editor: EditorView, pos: number, article?: HTMLElement) {
    const line = editor.state.doc.lineAt(pos).number
    for (const { table, header } of modeTables(editor, article)) {
      if (line < header) break
      const row = table.rows[Math.max(0, line - header - 1)]
      if (row) return row
    }
  }

  const readAnchors = ':scope > [data-note-pos]:not(ul,ol), :scope > :is(ul,ol) > li[data-note-pos]'

  // Capture the old layout before Svelte hides the editor or removes the article.
  // Hybrid anchor (C): if the caret line is visible in the viewport, center it
  // vertically in the target mode; otherwise preserve the top visible line.
  function captureModeAnchor(editor: EditorView, article?: HTMLElement): { pos: number; top: number; center?: boolean } | undefined {
    const scroll = article?.closest('.note-scroll') ?? editor.scrollDOM
    const origin = scroll.getBoundingClientRect().top
    const caretPos = editor.state.selection.main.head
    const caretLine = editor.state.doc.lineAt(caretPos)
    if (article) {
      let caretTarget: HTMLElement | undefined = renderedRow(editor, caretPos, article)
      if (!caretTarget) {
        for (const block of article.querySelectorAll<HTMLElement>(readAnchors)) {
          if (Number(block.dataset.notePos) > caretPos) break
          caretTarget = block
        }
      }
      if (caretTarget) {
        const fmEnd = Number(caretTarget.dataset.notePosEnd)
        const isTallFm = Number.isInteger(fmEnd) && fmEnd > 0 && caretTarget.getBoundingClientRect().height > scroll.clientHeight
        const rect = caretTarget.getBoundingClientRect()
        if (!isTallFm && rect.bottom > origin && rect.top < origin + scroll.clientHeight) {
          return { pos: caretLine.from, top: scroll.clientHeight / 2, center: true }
        }
      }
    } else {
      const start = editor.documentTop - origin
      const caretBlock = editor.lineBlockAt(caretLine.from)
      const top = caretBlock.top + start
      const bottom = caretBlock.bottom + start
      if (bottom > 0 && top < scroll.clientHeight) {
        return { pos: caretLine.from, top: Math.max(0, (scroll.clientHeight - caretBlock.height) / 2), center: true }
      }
    }
    if (!scroll.scrollTop) return
    for (const { table, header } of modeTables(editor, article)) {
      const bounds = table.getBoundingClientRect()
      if (bounds.top > origin || bounds.bottom <= origin) continue
      for (const row of table.rows) {
        const rect = row.getBoundingClientRect()
        if (rect.top < origin && rect.bottom <= origin + scroll.clientHeight) continue
        const line = header + row.rowIndex + (row.rowIndex ? 1 : 0)
        if (line > editor.state.doc.lines) break
        return { pos: editor.state.doc.line(line).from, top: rect.top - origin }
      }
    }
    if (article) {
      const blocks = article.querySelectorAll<HTMLElement>(readAnchors)
      for (const block of blocks) {
        const rect = block.getBoundingClientRect()
        const pos = Number(block.dataset.notePos)
        const fmEnd = Number(block.dataset.notePosEnd)
        if (Number.isInteger(fmEnd) && fmEnd > 0 && rect.top < origin && rect.bottom > origin + scroll.clientHeight && rect.height > 0) {
          const ratio = Math.min(1, Math.max(0, (origin - rect.top) / rect.height))
          return { pos: Math.min(editor.state.doc.length, Math.round(ratio * fmEnd)), top: 0 }
        }
        if ((rect.top >= origin || rect.bottom > origin + scroll.clientHeight) && Number.isInteger(pos) && pos >= 0 && pos <= editor.state.doc.length) {
          // A single trailing line of the previous section can reflow or disappear
          // in the other layout. Prefer the adjacent heading near the top edge.
          const next = block.nextElementSibling
          if (block.matches('p') && next instanceof HTMLElement && next.matches('h1,h2,h3,h4,h5,h6')) {
            const top = next.getBoundingClientRect().top - origin
            const heading = Number(next.dataset.notePos)
            const lineHeight = parseFloat(getComputedStyle(block).lineHeight)
            if (rect.height <= lineHeight + 1 && rect.top - origin < lineHeight &&
                Number.isInteger(heading) && heading >= pos && heading <= editor.state.doc.length)
              return { pos: heading, top }
          }
          return { pos, top: rect.top - origin }
        }
      }
      return
    }
    const doc = editor.state.doc
    const start = editor.documentTop - origin
    const block = editor.lineBlockAtHeight(-start)
    let line = doc.lineAt(block.from)
    // Keep a partially visible wrapped paragraph in place while it has a full
    // row left. Aligning to the following block shifts it when the text reflows.
    const keepParagraph = mode === 'read' && block.height > editor.defaultLineHeight * 1.5 &&
      block.bottom + start > editor.defaultLineHeight
    if (!keepParagraph && block.top + start < 0 && block.bottom + start < scroll.clientHeight && line.number < doc.lines)
      line = doc.line(line.number + 1)
    while (!line.text.trim() && line.number < doc.lines) line = doc.line(line.number + 1)
    return { pos: line.from, top: editor.lineBlockAt(line.from).top + start }
  }

  $effect.pre(() => {
    const next = mode
    if (prevMode === undefined || prevMode === next) return
    modeAnchor = untrack(() => captureModeAnchor(view, prevMode === 'read' ? readSurfaceEl : undefined))
  })

  $effect(() => {
    const currentMode = mode
    const currentView = view
    if (!currentView || prevMode === undefined || prevMode === currentMode) return
    prevMode = currentMode
    const anchor = modeAnchor
    if (currentMode === 'read') {
      const scroll = readSurfaceEl?.closest('.note-scroll')
      if (!scroll || !readSurfaceEl) return
      if (!anchor) {
        scroll.scrollTop = 0
        return
      }
      let target: HTMLElement | undefined = renderedRow(currentView, anchor.pos, readSurfaceEl)
      if (!target) {
        for (const block of readSurfaceEl.querySelectorAll<HTMLElement>(readAnchors)) {
          if (Number(block.dataset.notePos) > anchor.pos) break
          target = block
        }
      }
      if (target) {
        const targetRect = target.getBoundingClientRect()
        const scrollRect = scroll.getBoundingClientRect()
        const baseTop = scroll.scrollTop + (targetRect.top - scrollRect.top)
        const fmEnd = Number(target.dataset.notePosEnd)
        if (!anchor.center && Number.isInteger(fmEnd) && fmEnd > 0 && anchor.pos > 0 && anchor.pos < fmEnd) {
          const ratio = Math.min(1, Math.max(0, anchor.pos / fmEnd))
          scroll.scrollTop = Math.max(0, baseTop + ratio * targetRect.height)
        } else if (anchor.center) {
          scroll.scrollTop = Math.max(0, baseTop - Math.max(0, (scroll.clientHeight - targetRect.height) / 2))
        } else {
          scroll.scrollTop = Math.max(0, baseTop - anchor.top)
        }
      } else {
        scroll.scrollTop = 0
      }
      return
    }
    const pos = anchor?.pos ?? 0
    const effects = [
      anchor?.center
        ? EditorView.scrollIntoView(pos, { y: 'center' })
        : EditorView.scrollIntoView(pos, { y: 'start', yMargin: anchor?.top ?? 0 }),
    ]
    if (prevEditMode !== currentMode) {
      prevEditMode = currentMode
      effects.unshift(livePreviewCompartment.reconfigure(currentMode === 'live' ? livePreviewExtensions() : []))
    }
    currentView.dispatch({ effects })
    const scroll = currentView.scrollDOM
    // scrollIntoView aligns the text cursor, which can be inset from the line box.
    if (anchor) {
      // Force layout once after dispatch so block heights reflect the new mode,
      // then apply a single scroll compensation instead of double-measuring.
      const alignAnchor = () => {
        currentView.lineBlockAtHeight(0)
        const row = renderedRow(currentView, pos)
        const block = currentView.lineBlockAt(pos)
        const top = row?.getBoundingClientRect().top ?? currentView.documentTop + block.top
        const height = row?.getBoundingClientRect().height ?? block.height
        const targetTop = anchor.center ? Math.max(0, (scroll.clientHeight - height) / 2) : anchor.top
        const delta = top - scroll.getBoundingClientRect().top - targetTop
        if (Math.abs(delta) > 0.5) scroll.scrollTop += delta
      }
      alignAnchor()
      currentView.requestMeasure({
        read() {
          const row = renderedRow(currentView, pos)
          const block = currentView.lineBlockAt(pos)
          const top = row?.getBoundingClientRect().top ?? currentView.documentTop + block.top
          const height = row?.getBoundingClientRect().height ?? block.height
          const targetTop = anchor.center ? Math.max(0, (scroll.clientHeight - height) / 2) : anchor.top
          return top - scroll.getBoundingClientRect().top - targetTop
        },
        write(delta) {
          if (Math.abs(delta) > 0.5) scroll.scrollTop += delta
        },
      })
    } else {
      currentView.lineBlockAtHeight(0)
      scroll.scrollTop = 0
    }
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
    return colors.map((item) => `${item.id}\0${item.hex}\0${item.is_default}`).join('\n')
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

  function renderMarkdown(
    content: string,
    note: string | null,
    endpoint: string,
    options: { showFrontmatter?: boolean; embeddedNote?: boolean; nestedNoteEmbed?: boolean } = {},
  ): string {
    return renderMarkdownHtml(content, note, endpoint, {
      ...options,
      markdownParser,
      resolveMediaSrc,
    })
  }

  function makeMarkdownNoteEmbedView(data: MarkdownNoteEmbedData, embedMode: 'live' | 'read'): HTMLElement {
    return createMarkdownNoteEmbedView(data, embedMode, {
      getMediaUrl: () => effectiveMediaUrl,
      renderHtml: renderMarkdown,
      onOpenFile,
      onOpenLink: openNoteOrExternalLink,
      onCodeAction: handleReadClick,
    })
  }

  const readEmbedDeps = {
    loadTextEmbed: embedLoaders.loadTextEmbedInFlight,
    loadMarkdownNoteEmbed: embedLoaders.loadMarkdownNoteEmbedInFlight,
    createNoteEmbedView: makeMarkdownNoteEmbedView,
    onOpenFile: (path: string) => onOpenFile(path),
  }

  let missingLinkTarget = $state<{ path: string; fragment: string; canCreate: boolean; parentExists: boolean } | null>(null)
  let creatingMissingFile = $state(false)
  let unresolvedDestinations = new Set<string>()
  let unresolvedRefreshToken = 0

  function normalizeLinkKey(raw: string): string {
    const base = raw.split('#', 1)[0].trim().replace(/\\/g, '/')
    try {
      return decodeURIComponent(base).replace(/^\.\//, '').toLowerCase()
    } catch {
      return base.replace(/^\.\//, '').toLowerCase()
    }
  }

  function isHrefUnresolved(href: string): boolean {
    if (!href || /^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(href)) return false
    return unresolvedDestinations.has(normalizeLinkKey(href))
  }

  function applyReadUnresolvedLinks() {
    if (mode !== 'read' || !panel) return
    const links = panel.querySelectorAll<HTMLAnchorElement>('.note-read a[href]')
    for (const anchor of links) {
      const href = anchor.getAttribute('href') ?? ''
      anchor.classList.toggle('read-link-unresolved', isHrefUnresolved(href))
    }
  }

  function notifyUnresolvedLinksChanged() {
    if (view && mode === 'live') {
      view.dispatch({ effects: refreshLinksEffect.of(null) })
    }
    applyReadUnresolvedLinks()
  }

  async function refreshUnresolvedLinks() {
    const api = window.pywebview?.api
    const path = session.path
    if (!api?.get_unresolved_links || !workspaceId || !path) return
    const token = ++unresolvedRefreshToken
    try {
      const items = await api.get_unresolved_links(workspaceId, path)
      if (session.isDisposed || token !== unresolvedRefreshToken || session.path !== path) return
      const next = new Set<string>()
      for (const item of items) {
        if (item.destination) next.add(normalizeLinkKey(item.destination))
        if (item.target) next.add(normalizeLinkKey(item.target))
      }
      unresolvedDestinations = next
      notifyUnresolvedLinksChanged()
    } catch {
      // Unresolved styling is best-effort; click-time resolution remains authoritative.
    }
  }

  async function openNoteOrExternalLink(href: string, newTab: boolean, baseNotePath: string | null = session.path) {
    if (!baseNotePath) return
    const api = window.pywebview?.api
    if (!api) return
    session.error = ''
    missingLinkTarget = null
    try {
      if (/^https?:\/\//i.test(href)) await api.open_external_link(href)
      else {
        const target = await api.resolve_note_link(workspaceId, baseNotePath, href)
        if (session.isDisposed) return
        if (target.is_file === false) {
          unresolvedDestinations.add(normalizeLinkKey(href))
          if (target.path) unresolvedDestinations.add(normalizeLinkKey(target.path))
          notifyUnresolvedLinksChanged()
          missingLinkTarget = {
            path: target.path,
            fragment: target.fragment,
            canCreate: Boolean(target.can_create),
            parentExists: Boolean(target.parent_exists),
          }
          return
        }
        if (!target.path.toLowerCase().endsWith('.md') && target.fragment) {
          session.error = 'Opening a specific section of this file is not supported.'
          return
        }
        if (target.path !== session.path) await onOpenFile(target.path, target.fragment, { newTab })
        else if (target.fragment) await navigateToFragment(target.fragment)
      }
    } catch (reason) { session.error = 'Could not open the link.'; console.error(reason) }
  }

  function findMissingFile() {
    if (!missingLinkTarget) return
    const leaf = missingLinkTarget.path.split('/').pop() ?? missingLinkTarget.path
    const dot = leaf.lastIndexOf('.')
    const query = dot > 0 ? leaf.slice(0, dot) : leaf
    onFindMissingFile?.(query)
  }

  async function createMissingFile() {
    const target = missingLinkTarget
    const api = window.pywebview?.api
    if (!target || !target.canCreate || creatingMissingFile || !api?.create_text_file) return
    creatingMissingFile = true
    session.error = ''
    try {
      const created = await api.create_text_file(workspaceId, target.path)
      if (session.isDisposed) return
      unresolvedDestinations.delete(normalizeLinkKey(target.path))
      notifyUnresolvedLinksChanged()
      missingLinkTarget = null
      await onOpenFile(created, target.fragment || undefined, { newTab: true })
    } catch (reason) {
      if (!session.isDisposed) {
        const msg = reason instanceof Error ? reason.message : 'Could not create the file.'
        session.error = msg
        console.error(reason)
      }
    } finally {
      creatingMissingFile = false
    }
  }

  async function handleReadClick(event: MouseEvent) {
    const element = event.target as Element
    const fmWrapButton = element.closest<HTMLButtonElement>('.read-fm-wrap')
    if (fmWrapButton && event.type === 'click') {
      event.preventDefault()
      const card = fmWrapButton.closest('.read-fm-card, .read-fm-invalid')
      const wrapped = card ? card.classList.toggle('wrapped') : false
      fmWrapButton.classList.toggle('active', wrapped)
      fmWrapButton.setAttribute('aria-pressed', String(wrapped))
      return
    }
    const fmCopyButton = element.closest<HTMLButtonElement>('.read-fm-copy')
    if (fmCopyButton && event.type === 'click') {
      event.preventDefault()
      const raw = extractRawFrontmatterBlock(session.text)
      if (raw === null) return
      try {
        await navigator.clipboard.writeText(raw)
        fmCopyButton.replaceChildren(makeIconSvg('check', 13))
        fmCopyButton.classList.add('copied')
        setTimeout(() => {
          if (!fmCopyButton.isConnected) return
          fmCopyButton.replaceChildren(makeIconSvg('copy', 13))
          fmCopyButton.classList.remove('copied')
        }, 1500)
      } catch (reason) { console.error(reason) }
      return
    }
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

  function linkHandler(node: HTMLElement, _html: string) {
    node.addEventListener('click', handleReadClick)
    node.addEventListener('auxclick', handleReadClick)
    node.addEventListener('mousedown', linkMousedown)
    startReadMedia(node)
    applyReadUnresolvedLinks()
    startReadTextEmbeds(node, readEmbedDeps)
    const embedCodeObservers: IntersectionObserver[] = []
    startReadMarkdownEmbeds(node, embedCodeObservers, readEmbedDeps)
    let codeObserver = observeReadCodeBlocks(node)
    return {
      update() {
        codeObserver?.disconnect()
        while (embedCodeObservers.length) embedCodeObservers.pop()?.disconnect()
        if (!rendered) return
        startReadMedia(node)
        applyReadUnresolvedLinks()
        startReadTextEmbeds(node, readEmbedDeps)
        startReadMarkdownEmbeds(node, embedCodeObservers, readEmbedDeps)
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
    const transfer = reason === 'initial' ? pendingTransfer : undefined
    if (reason === 'initial') pendingTransfer = undefined
    const restored = transfer?.historyJson !== undefined
      ? restoreEditorTransferState(
          view,
          content,
          extensions(transfer.savedText || content),
          transfer.historyJson,
          transfer.selection,
          transfer.scrollTop,
        )
      : false
    if (!restored) {
      replaceEditorDocument(view, content, extensions(transfer?.savedText || content), reason, outerScroller)
      if (transfer?.selection) {
        const len = view.state.doc.length
        view.dispatch({
          selection: {
            anchor: Math.max(0, Math.min(len, transfer.selection.anchor)),
            head: Math.max(0, Math.min(len, transfer.selection.head)),
          },
        })
      }
      if (reason === 'initial' && mode === 'live' && !transfer) {
        const prefix = extractFrontmatterPrefix(view.state.doc)
        const fm = prefix ? parseFrontmatter(prefix) : null
        if (fm && fm.kind === 'valid' && fm.bodyStart > fm.blockTo && fm.bodyStart <= view.state.doc.length) {
          view.dispatch({ selection: { anchor: fm.bodyStart } })
        }
      }
    }
    cursor = editorCursor(view.state)
    prevEditMode = mode === 'live' ? 'live' : 'source'
    void refreshUnresolvedLinks()
  }

  function livePreviewExtensions() {
    return createLivePreviewExtensions({
      resolveImageSrc: (src) => resolveMediaSrc(src),
      getMediaUrl: () => effectiveMediaUrl,
      getHighlightColors: () => highlightColors,
      isLinkUnresolved: (href) => isHrefUnresolved(href),
      onHighlightCode: (codeEl, lang) => { void highlightCodeElement(codeEl, lang).catch(() => {}) },
      onOpenLink: (href, options) => { void openNoteOrExternalLink(href, options.newTab) },
      notePath: session.path ?? notePath,
      loadTextEmbed: embedLoaders.loadTextEmbedInFlight,
      onOpenTextFile: (path) => onOpenFile(path),
      loadMarkdownNoteEmbed: embedLoaders.loadMarkdownNoteEmbedInFlight,
      renderMarkdownNoteEmbed: (data) => makeMarkdownNoteEmbedView(data, 'live'),
      onMarkdownNoteEmbedMounted: (node) => {
        startReadMedia(node)
        startReadTextEmbeds(node, readEmbedDeps)
        const codeObserver = observeReadCodeBlocks(node)
        return () => codeObserver?.disconnect()
      },
    })
  }

  function attachmentInputExtensions() {
    return createAttachmentInputExtensions({
      getWorkspaceId: () => workspaceId,
      getNotePath: () => session.path,
      getTabKey: () => tabKey,
      isDisposed: () => session.isDisposed,
      isCurrentView: (candidate) => view === candidate,
      isActive: () => active,
      isReadOnly: () => editorReadOnly,
      isReadMode: () => mode === 'read',
      onError: (message) => { session.error = message },
    })
  }

  function extensions(content = '') {
    return createMarkdownEditorExtensions([
      noteLineEndings(content),
      lineNumbersCompartment.of(lineNumbersExtension(showLineNumbers)),
      wordWrapCompartment.of(wordWrapExtension(wordWrap)),
      tabSizeCompartment.of(tabSizeExtension(tabSize)),
      findReplaceCompartment.of(inNoteReplaceExtension(editorPreferences.find_replace)),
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
    prevFindReplace = editorPreferences.find_replace
    prevLineNumbers = showLineNumbers
    prevWordWrap = wordWrap
    prevMode = mode
    prevEditMode = mode === 'live' ? 'live' : 'source'
    prevMediaUrl = effectiveMediaUrl
    prevHighlightKey = highlightPaletteKey(highlightColors)
    view = new EditorView({ state: EditorState.create({ extensions: extensions() }), parent: host })
    cursor = editorCursor(view.state)
    session.start()
    return () => {
      if (outlineTimer !== undefined) clearTimeout(outlineTimer)
      panel?.querySelectorAll<HTMLMediaElement>('audio, video').forEach((media) => media.pause())
      embedLoaders.clearEmbedCaches()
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
  export function captureTransferState(): EditorTransferState | null {
    const base = session.captureTransfer()
    if (!base) return null
    if (!view) return base
    const main = view.state.selection.main
    return {
      ...base,
      historyJson: captureEditorHistoryJson(view),
      selection: { anchor: main.anchor, head: main.head },
      scrollTop: view.scrollDOM.scrollTop,
    }
  }
  export function markTransferredOut() { session.markTransferredOut() }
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
  export function openFind() {
    if (mode === 'read') {
      if (readSearchOpen) {
        const input = panel?.querySelector<HTMLInputElement>('.read-search input')
        input?.focus()
        input?.select()
      } else {
        const selection = window.getSelection()
        if (selection && !selection.isCollapsed && readSurfaceEl?.contains(selection.anchorNode) &&
            readSurfaceEl.contains(selection.focusNode)) {
          const text = selection.toString()
          if (text && !text.includes('\n')) readFindQuery = text
        }
        readSearchOpen = true
      }
      return
    }
    if (view) openFindInEditor(view)
  }
</script>

<svelte:window onfocus={() => { if (active && !document.querySelector('dialog[open]')) void session.refreshDraftChoices() }} />

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<section class="note-panel" class:inactive={!active} aria-label="Markdown editor" aria-hidden={!active} inert={!active} bind:this={panel} data-note-path={notePath} data-editor-kind="markdown">
  <div class="note-toolbar">
    {#if session.path}
      <div class="note-toolbar-actions">
        <div class="note-mode-group" role="group" aria-label="Editor mode">
          <button onclick={() => { mode = 'source'; lastEditMode = 'source' }} aria-pressed={mode === 'source'} aria-label="Source" title="Source mode (Ctrl+Shift+E)"><Icon name="source-code" size={16} /></button>
          <button onclick={() => { mode = 'live'; lastEditMode = 'live' }} aria-pressed={mode === 'live'} aria-label="Live" title="Live preview (Ctrl+Shift+E)"><Icon name="rich-page" size={16} /></button>
          <button onclick={() => mode = 'read'} aria-pressed={mode === 'read'} aria-label="Read" title="Read mode (Ctrl+Shift+M)"><Icon name="book-open" size={16} /></button>
        </div>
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
            <button class="popup-menu-item" aria-label="Save" disabled={!session.dirty || session.saving || session.conflict || freezeEditors || session.prompt} onclick={() => { moreMenuOpen = false; session.save() }}>Save</button>
            <div class="popup-menu-divider"></div>
            <button class="popup-menu-item" disabled={!onRename || freezeEditors || session.prompt} onclick={() => { moreMenuOpen = false; onRename?.() }}>Rename</button>
            <button class="popup-menu-item" disabled title="Not available yet">Copy</button>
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
  {#if readSearchOpen && mode === 'read' && readSurfaceEl}
    <ReadSearch bind:query={readFindQuery} surface={readSurfaceEl} onclose={() => { readSearchOpen = false }} />
  {/if}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="note-viewport" onmousedown={handleSheetMousedown}>
    {#if !session.path}
      <div class="note-empty-state">
        <h2>No note selected</h2>
        <p>Choose a Markdown file from the workspace tree.</p>
      </div>
    {/if}
    <div
      class="note-content"
      class:live-preview={mode === 'live'}
      class:mode-kept-hidden={mode === 'read'}
      aria-hidden={!session.path || mode === 'read'}
      hidden={!session.path}
      bind:this={host}
    ></div>
    <div
      class="note-scroll note-read-scroll"
      class:mode-kept-hidden={mode !== 'read'}
      aria-hidden={!session.path || mode !== 'read'}
      hidden={!session.path}
    >
      <div class="note-sheet">
        <article
          class="note-content note-read"
          class:mode-kept-hidden={mode !== 'read'}
          tabindex="-1"
          bind:this={readSurfaceEl}
          use:linkHandler={rendered}
        >{@html rendered}</article>
      </div>
    </div>
  </div>
  {#if session.message || session.error || session.historyFailure || missingLinkTarget || session.draftError || session.otherDrafts.length || session.conflict || session.prompt}
    <div class="note-notices">
      {#if session.message && !session.conflict}<p role="status" class="status-notice">{session.message}</p>{/if}
      {#if session.historyFailure && !session.conflict}<HistoryErrorNotice {session} {freezeEditors} />{/if}
      {#if missingLinkTarget}
        <div role="alert" class="note-conflict note-missing-link">
          <span>Linked target is missing or is not a file: {missingLinkTarget.path}. Check the link target.</span>
          <button type="button" disabled={freezeEditors || creatingMissingFile} onclick={findMissingFile}>Find file</button>
          {#if missingLinkTarget.canCreate}
            <button type="button" disabled={freezeEditors || creatingMissingFile} onclick={() => void createMissingFile()}>Create file</button>
          {/if}
          <button type="button" disabled={creatingMissingFile} onclick={() => { missingLinkTarget = null }}>Dismiss</button>
        </div>
      {/if}
      {#if session.error}<p role="alert" class="note-error">{session.error}</p>{/if}
      {#if session.draftError}<p role="alert" class="note-error">{session.draftError}</p>{/if}
      {#if session.otherDrafts.length}
        <EditorDrafts {session} {freezeEditors} label="note" />
      {/if}
      {#if session.conflict}
        <div role="alert" class="note-conflict">
          <span>{session.message || (session.missing ? 'The note is missing or cannot be read.' : 'The note changed outside pynepad.')}</span>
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
