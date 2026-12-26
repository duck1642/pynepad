import { boundTextEmbedPreview } from './textEmbeds'

export type MarkdownNoteEmbedData =
  | { ok: true; path: string; label: string; content: string; truncated: boolean }
  | { ok: false; path?: string; label: string; message: string }

export function isMarkdownNoteEmbedPath(source: string): boolean {
  if (!source || /^(?:[a-z][a-z\d+.-]*:|\/\/|[\\/])/i.test(source)) return false
  const path = source.split(/[?#]/, 1)[0] ?? ''
  let decoded = path
  try {
    decoded = decodeURIComponent(path)
  } catch {
    // The resolver reports malformed escapes with the regular load error.
  }
  const name = decoded.replace(/\\/g, '/').split('/').pop() ?? ''
  return /\.(?:md|markdown)$/i.test(name)
}

export function boundMarkdownNotePreview(content: string): { content: string; truncated: boolean } {
  return boundTextEmbedPreview(content)
}

export function sameWorkspaceNotePath(left: string, right: string): boolean {
  const normalize = (value: string): string => {
    const segments: string[] = []
    for (const segment of value.replace(/\\/g, '/').split('/')) {
      if (!segment || segment === '.') continue
      if (segment === '..') {
        segments.pop()
      } else {
        segments.push(segment)
      }
    }
    return segments.join('/')
  }
  const normalizedLeft = normalize(left)
  const normalizedRight = normalize(right)
  const windows = typeof navigator !== 'undefined'
    && (/^win/i.test(navigator.platform) || /windows/i.test(navigator.userAgent))
  return windows
    ? normalizedLeft.toLocaleLowerCase('en-US') === normalizedRight.toLocaleLowerCase('en-US')
    : normalizedLeft === normalizedRight
}
