import { resolveLanguageByFilename } from '../editor/editorCore'

export const TEXT_EMBED_PREVIEW_MAX_CHARS = 32_000
export const TEXT_EMBED_PREVIEW_MAX_LINES = 500

const PLAIN_TEXT_EXTENSIONS = new Set([
  '.txt', '.text', '.log', '.csv', '.tsv', '.ini', '.conf', '.cfg', '.properties',
])

function decodedPath(source: string): string {
  const path = source.split(/[?#]/, 1)[0] ?? ''
  try {
    return decodeURIComponent(path)
  } catch {
    return path
  }
}

export function isSupportedTextEmbedPath(source: string): boolean {
  if (!source || /^(?:[a-z][a-z\d+.-]*:|\/\/|[\\/])/i.test(source)) return false
  const path = decodedPath(source)
  const name = path.replace(/\\/g, '/').split('/').pop() ?? ''
  const dot = name.lastIndexOf('.')
  const extension = dot > 0 ? name.slice(dot).toLowerCase() : ''
  if (extension === '.md' || extension === '.markdown') return false
  return PLAIN_TEXT_EXTENSIONS.has(extension) || resolveLanguageByFilename(path) !== null
}

export function textEmbedLanguageName(path: string): string {
  return resolveLanguageByFilename(decodedPath(path))?.name ?? ''
}

export function boundTextEmbedPreview(content: string): { content: string; truncated: boolean } {
  let end = Math.min(content.length, TEXT_EMBED_PREVIEW_MAX_CHARS)
  let lineStart = 0
  for (let line = 0; line < TEXT_EMBED_PREVIEW_MAX_LINES; line++) {
    const lf = content.indexOf('\n', lineStart)
    const cr = content.indexOf('\r', lineStart)
    const newline = lf >= 0 && cr >= 0 ? Math.min(lf, cr) : lf >= 0 ? lf : cr
    if (newline < 0 || newline >= end) break
    lineStart = content[newline] === '\r' && content[newline + 1] === '\n' ? newline + 2 : newline + 1
    if (line === TEXT_EMBED_PREVIEW_MAX_LINES - 1) end = Math.min(end, lineStart)
  }
  const last = content.charCodeAt(end - 1)
  const next = content.charCodeAt(end)
  if (end < content.length && last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end -= 1
  return { content: content.slice(0, end), truncated: end < content.length }
}
