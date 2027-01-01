import { foldGutter } from '@codemirror/language'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { languages } from '@codemirror/language-data'
import { EditorState, Text } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import type { HighlightColor } from './highlightSyntax'
import type { TextEmbedViewData } from './textEmbedView'
import { createFoldMarker, pyneEditorTheme } from './editorCore'
import { markdownLineStyles } from './markdownEditor'
import { createLivePreviewExtensions, extractFrontmatterPrefix } from './livePreview'
import { readModeFacet } from './readModeState'

export interface MountNoteEmbedEditorOptions {
  content: string
  notePath: string
  resolveImageSrc: (src: string, baseNotePath: string) => string | null
  getMediaUrl?: () => string
  getHighlightColors?: () => HighlightColor[]
  isLinkUnresolved?: (href: string, baseNotePath: string) => boolean
  onHighlightCode?: (codeEl: HTMLElement, lang: string) => void
  onOpenLink: (href: string, newTab: boolean, baseNotePath: string) => void
  loadTextEmbed: (src: string, label: string, notePath: string) => Promise<TextEmbedViewData>
  onOpenTextFile: (path: string) => void | Promise<void>
}

function stripFrontmatterBody(content: string): string {
  const prefix = extractFrontmatterPrefix(Text.of(content.split(/\r\n|\r|\n/)))
  if (!prefix) return content
  return content.slice(prefix.length).replace(/^(?:\r?\n)+/, '')
}

export function mountNoteEmbedEditor(container: HTMLElement, options: MountNoteEmbedEditorOptions): () => void {
  const body = stripFrontmatterBody(options.content)
  const host = document.createElement('div')
  host.className = 'note-content live-preview read-mode cm-lp-note-embed-cm'
  container.replaceChildren(host)

  const state = EditorState.create({
    doc: body,
    extensions: [
      markdown({ base: markdownLanguage, codeLanguages: languages }),
      pyneEditorTheme,
      readModeFacet.of(true),
      EditorState.readOnly.of(true),
      EditorView.editable.of(false),
      EditorView.lineWrapping,
      foldGutter({ markerDOM: createFoldMarker }),
      markdownLineStyles,
      createLivePreviewExtensions({
        resolveImageSrc: (src) => options.resolveImageSrc(src, options.notePath),
        getMediaUrl: options.getMediaUrl,
        getHighlightColors: options.getHighlightColors,
        isLinkUnresolved: options.isLinkUnresolved
          ? (href) => options.isLinkUnresolved!(href, options.notePath)
          : undefined,
        onHighlightCode: options.onHighlightCode,
        onOpenLink: (href, opts) => options.onOpenLink(href, opts.newTab, options.notePath),
        notePath: options.notePath,
        loadTextEmbed: options.loadTextEmbed,
        onOpenTextFile: options.onOpenTextFile,
        loadMarkdownNoteEmbed: async () => ({ ok: false, label: '', message: 'Nested note embeds are shown as links.' }),
        renderMarkdownNoteEmbed: () => document.createElement('div'),
        onMarkdownNoteEmbedMounted: () => undefined,
        nestedNoteEmbed: true,
      }),
    ],
  })

  const view = new EditorView({ state, parent: host })
  return () => {
    view.destroy()
  }
}
