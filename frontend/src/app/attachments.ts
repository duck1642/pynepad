import { isolateHistory } from '@codemirror/commands'
import type { EditorState, Transaction } from '@codemirror/state'

export type SavedImageAttachment = {
  path: string
  relative_href: string
  name: string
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
