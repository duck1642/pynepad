import { readTextFileResultFast } from '../app/fastFileRead'
import {
  boundMarkdownNotePreview,
  isMarkdownNoteEmbedPath,
  sameWorkspaceNotePath,
  type MarkdownNoteEmbedData,
} from '../app/markdownNoteEmbeds'
import { boundTextEmbedPreview, isSupportedTextEmbedPath, textEmbedLanguageName } from '../app/textEmbeds'
import { parseFrontmatter } from './frontmatter'
import type { TextEmbedViewData } from './textEmbedView'

export interface EmbedLoaderOptions {
  getWorkspaceId: () => string
  getWorkspaceFileReadUrl: () => string
}

export interface EmbedLoaders {
  loadTextEmbedInFlight: (source: string, label: string, note: string) => Promise<TextEmbedViewData>
  loadMarkdownNoteEmbedInFlight: (source: string, label: string, note: string) => Promise<MarkdownNoteEmbedData>
  clearEmbedCaches: () => void
}

export function createEmbedLoaders(options: EmbedLoaderOptions): EmbedLoaders {
  const textEmbedInFlight = new Map<string, Promise<TextEmbedViewData>>()
  const markdownNoteEmbedInFlight = new Map<string, Promise<MarkdownNoteEmbedData>>()

  async function loadTextEmbed(source: string, label: string, note: string): Promise<TextEmbedViewData> {
    if (!isSupportedTextEmbedPath(source)) {
      return { ok: false, label, message: 'This file type does not support text previews.' }
    }
    const api = window.pywebview?.api
    if (!api?.resolve_note_link || !api.read_text_file) {
      return { ok: false, label, message: 'Text preview is unavailable.' }
    }
    const workspaceId = options.getWorkspaceId()
    const workspaceFileReadUrl = options.getWorkspaceFileReadUrl()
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
    const key = `${options.getWorkspaceId()}\0${note}\0${source}\0${label}`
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
    const workspaceId = options.getWorkspaceId()
    const workspaceFileReadUrl = options.getWorkspaceFileReadUrl()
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
    const key = `${options.getWorkspaceId()}\0${note}\0${source}\0${label}`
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

  function clearEmbedCaches() {
    textEmbedInFlight.clear()
    markdownNoteEmbedInFlight.clear()
  }

  return {
    loadTextEmbedInFlight,
    loadMarkdownNoteEmbedInFlight,
    clearEmbedCaches,
  }
}
