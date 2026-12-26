import { isolateHistory } from '@codemirror/commands'
import type { EditorState, Transaction } from '@codemirror/state'

export type SavedImageAttachment = {
  path: string
  relative_href: string
  name: string
}

export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024
export const MAX_TEXT_ATTACHMENT_BYTES = 2 * 1024 * 1024

const IMAGE_ATTACHMENT_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp'])
const IMAGE_ATTACHMENT_MIME_TYPES = new Set([
  'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/bmp',
])
const AUDIO_ATTACHMENT_EXTENSIONS = new Set([
  '.mp3', '.m4a', '.aac', '.wav', '.ogg', '.oga', '.opus', '.flac', '.weba', '.aif', '.aiff',
])
const VIDEO_ATTACHMENT_EXTENSIONS = new Set([
  '.mp4', '.m4v', '.webm', '.ogv', '.mov', '.avi', '.mkv',
])
const TEXT_ATTACHMENT_EXTENSIONS = new Set([
  '.md', '.markdown', '.txt', '.text', '.log', '.csv', '.tsv', '.ini', '.conf', '.cfg', '.properties',
  '.py', '.pyw', '.c', '.h', '.cc', '.cpp', '.cxx', '.hh', '.hpp', '.hxx', '.js', '.mjs', '.cjs',
  '.jsx', '.ts', '.tsx', '.json', '.jsonc', '.html', '.htm', '.css', '.scss', '.sass', '.less', '.xml',
  '.yaml', '.yml', '.toml', '.rs', '.go', '.java', '.kt', '.kts', '.cs', '.sh', '.bash', '.zsh', '.sql',
  '.rb', '.php', '.swift', '.dart', '.lua', '.r', '.pl', '.ex', '.exs', '.erl', '.hrl', '.hs', '.lhs',
  '.clj', '.cljs', '.cljc', '.edn', '.scala', '.sc', '.groovy', '.gradle', '.bat', '.cmd', '.ps1', '.psm1',
  '.dockerfile', '.makefile', '.cmake', '.diff', '.patch',
])

export type AttachmentKind = 'image' | 'audio' | 'video' | 'pdf' | 'text'

export function attachmentKind(filename: string): AttachmentKind | null {
  const leaf = filename.replace(/\\/g, '/').split('/').pop() ?? ''
  const dot = leaf.lastIndexOf('.')
  const extension = dot > 0 ? leaf.slice(dot).toLowerCase() : ''
  if (IMAGE_ATTACHMENT_EXTENSIONS.has(extension)) return 'image'
  if (AUDIO_ATTACHMENT_EXTENSIONS.has(extension)) return 'audio'
  if (VIDEO_ATTACHMENT_EXTENSIONS.has(extension)) return 'video'
  if (extension === '.pdf') return 'pdf'
  if (TEXT_ATTACHMENT_EXTENSIONS.has(extension)) return 'text'
  return null
}

export function attachmentKindForFile(filename: string, mimeType: string): AttachmentKind | null {
  const kind = attachmentKind(filename)
  if (kind) return kind
  const leaf = filename.replace(/\\/g, '/').split('/').pop() ?? ''
  const dot = leaf.lastIndexOf('.')
  const normalizedMime = mimeType.split(';', 1)[0].trim().toLowerCase()
  if ((dot === -1 || dot === 0) && IMAGE_ATTACHMENT_MIME_TYPES.has(normalizedMime)) return 'image'
  return null
}

export function isPdfAttachmentPath(source: string): boolean {
  if (!source || /^(?:[a-z][a-z\d+.-]*:|\/\/|[\\/])/i.test(source)) return false
  const rawPath = source.split(/[?#]/, 1)[0] ?? ''
  let path = rawPath
  try {
    path = decodeURIComponent(rawPath)
  } catch {
    // A malformed percent escape cannot name a valid PDF attachment.
  }
  return /\.pdf$/i.test(path.replace(/\\/g, '/').split('/').pop() ?? '')
}

function encodePathSegment(segment: string): string {
  return encodeURIComponent(segment).replace(/[!'()*]/g, (character) => (
    `%${character.charCodeAt(0).toString(16).toUpperCase()}`
  ))
}

export function markdownImageReference(name: string, relativeHref: string): string {
  const label = name.replace(/[\\\[\]]/g, '').replace(/[\r\n]/g, ' ').trim() || 'Image'
  const destination = relativeHref
    .split('/')
    .map(encodePathSegment)
    .join('/')
  return `![${label}](${destination})`
}

export const markdownAttachmentReference = markdownImageReference

export function createAttachmentInsertion(
  state: EditorState,
  references: string[],
  userEvent: 'input.paste' | 'input.drop',
  insertionRange: { from: number; to: number } = state.selection.main,
): Transaction | null {
  const text = references.filter(Boolean).join('\n')
  if (!text) return null
  const { from, to } = insertionRange
  const inserted = state.toText(text)
  return state.update({
    changes: { from, to, insert: text },
    selection: { anchor: from + inserted.length },
    userEvent,
    annotations: isolateHistory.of('full'),
  })
}
