import type { Extension } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import {
  attachmentKindForFile,
  createAttachmentInsertion,
  MAX_ATTACHMENT_BYTES,
  MAX_TEXT_ATTACHMENT_BYTES,
  markdownAttachmentReference,
} from '../app/attachments'

export function attachmentFilesFromTransfer(transfer: DataTransfer | null): { files: File[]; unsupportedCount: number } {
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

export function transferHasFiles(transfer: DataTransfer | null): boolean {
  return Boolean(transfer && (
    Array.from(transfer.types).includes('Files')
    || Array.from(transfer.items).some((item) => item.kind === 'file')
  ))
}

export async function encodeAttachment(file: File): Promise<string> {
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

export interface AttachmentInputOptions {
  getWorkspaceId: () => string
  getNotePath: () => string | null
  getTabKey: () => string
  isDisposed: () => boolean
  isCurrentView: (view: EditorView) => boolean
  isActive: () => boolean
  isReadOnly: () => boolean
  isReadMode: () => boolean
  onError: (message: string) => void
}

export function createAttachmentInputExtensions(options: AttachmentInputOptions): Extension {
  function attachmentContextIsCurrent(sourceView: EditorView, sourcePath: string, sourceTabKey: string): boolean {
    return !options.isDisposed()
      && options.isCurrentView(sourceView)
      && options.getNotePath() === sourcePath
      && options.getTabKey() === sourceTabKey
      && options.isActive()
      && !options.isReadMode()
      && !options.isReadOnly()
  }

  async function addAttachmentFiles(
    files: File[],
    sourceView: EditorView,
    userEvent: 'input.paste' | 'input.drop',
    dropPosition?: number,
    unsupportedCount = 0,
  ) {
    const sourcePath = options.getNotePath()
    const sourceTabKey = options.getTabKey()
    const originalState = sourceView.state
    const originalSelection = originalState.selection.main
    const insertionRange = dropPosition === undefined
      ? { from: originalSelection.from, to: originalSelection.to }
      : { from: dropPosition, to: dropPosition }
    const api = window.pywebview?.api
    if (!sourcePath || !attachmentContextIsCurrent(sourceView, sourcePath, sourceTabKey)) return
    if (!api?.save_attachment) {
      options.onError('Attachments are unavailable because the workspace backend is not connected.')
      return
    }

    const references: string[] = []
    const errors: string[] = []
    const workspaceId = options.getWorkspaceId()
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
          if (!options.isDisposed() && options.isCurrentView(sourceView) && options.getTabKey() === sourceTabKey) {
            options.onError(`The attachment was saved at ${saved.path}, but the editor changed before its link could be inserted.`)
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
      options.onError(`The attachment was saved, but the note changed before its link could be inserted. Add this link manually: ${references.join(' ')}`)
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
    if (notices.length) options.onError(notices.join(' '))
  }

  return EditorView.domEventHandlers({
    paste(event, currentView) {
      if (options.isReadMode() || options.isReadOnly() || !options.isActive()) return false
      if (!transferHasFiles(event.clipboardData)) return false
      const { files, unsupportedCount } = attachmentFilesFromTransfer(event.clipboardData)
      if (!files.length) {
        event.preventDefault()
        options.onError('This file type cannot be added as an attachment.')
        return true
      }
      event.preventDefault()
      void addAttachmentFiles(files, currentView, 'input.paste', undefined, unsupportedCount)
      return true
    },
    dragover(event) {
      if (options.isReadMode() || options.isReadOnly() || !options.isActive()) return false
      if (!transferHasFiles(event.dataTransfer)) return false
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
      return true
    },
    drop(event, currentView) {
      if (options.isReadMode() || options.isReadOnly() || !options.isActive()) return false
      const { files, unsupportedCount } = attachmentFilesFromTransfer(event.dataTransfer)
      if (!files.length) {
        if (!transferHasFiles(event.dataTransfer)) return false
        event.preventDefault()
        options.onError('This file type cannot be added as an attachment. Supported files include images, audio, video, PDF, Markdown, and text/code.')
        return true
      }
      event.preventDefault()
      const position = currentView.posAtCoords({ x: event.clientX, y: event.clientY })
      void addAttachmentFiles(files, currentView, 'input.drop', position ?? currentView.state.selection.main.head, unsupportedCount)
      return true
    },
  })
}
