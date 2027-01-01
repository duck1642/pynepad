import { selectAll } from '@codemirror/commands'
import { EditorView } from '@codemirror/view'
import type { ContextMenuItem } from '../components/ContextMenu.svelte'

const TEXT_INPUT_TYPES = new Set(['', 'text', 'search', 'url', 'tel', 'email', 'password'])

export type TextContextMenuSpec = {
  label: string
  items: ContextMenuItem[]
  trigger: HTMLElement
}

function isEditableInput(el: Element): el is HTMLInputElement | HTMLTextAreaElement {
  if (el instanceof HTMLTextAreaElement) return !el.disabled
  if (el instanceof HTMLInputElement) {
    return !el.disabled && TEXT_INPUT_TYPES.has((el.type || '').toLowerCase())
  }
  return false
}

async function writeClipboard(text: string): Promise<boolean> {
  if (!navigator.clipboard?.writeText) return false
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

async function readClipboard(): Promise<string | null> {
  if (!navigator.clipboard?.readText) return null
  try {
    return await navigator.clipboard.readText()
  } catch {
    return null
  }
}

type EditMenuHandlers = {
  cutDisabled?: boolean
  copyDisabled?: boolean
  pasteDisabled?: boolean
  selectAllDisabled?: boolean
  onCut: () => void
  onCopy: () => void
  onPaste: () => void
  onSelectAll: () => void
}

function buildEditMenuItems(handlers: EditMenuHandlers): ContextMenuItem[] {
  return [
    {
      kind: 'action',
      id: 'text-cut',
      label: 'Cut',
      icon: 'scissors',
      shortcut: 'Ctrl+X',
      disabled: handlers.cutDisabled,
      onSelect: handlers.onCut,
    },
    {
      kind: 'action',
      id: 'text-copy',
      label: 'Copy',
      icon: 'copy',
      shortcut: 'Ctrl+C',
      disabled: handlers.copyDisabled,
      onSelect: handlers.onCopy,
    },
    {
      kind: 'action',
      id: 'text-paste',
      label: 'Paste',
      icon: 'clipboard',
      shortcut: 'Ctrl+V',
      disabled: handlers.pasteDisabled,
      onSelect: handlers.onPaste,
    },
    { kind: 'divider' },
    {
      kind: 'action',
      id: 'text-select-all',
      label: 'Select all',
      icon: 'select-all',
      shortcut: 'Ctrl+A',
      disabled: handlers.selectAllDisabled,
      onSelect: handlers.onSelectAll,
    },
  ]
}

function buildCodeMirrorMenu(cmContent: HTMLElement): TextContextMenuSpec | null {
  const view = EditorView.findFromDOM(cmContent)
  if (!view) return null

  const readonly = view.state.readOnly || !view.state.facet(EditorView.editable)
  const selectionSnapshot = view.state.selection
  const selectedText = selectionSnapshot.ranges
    .filter((range) => !range.empty)
    .map((range) => view.state.sliceDoc(range.from, range.to))
    .join('\n')
  const hasSelection = selectedText.length > 0
  const hasDoc = view.state.doc.length > 0

  const restoreSelection = (): boolean => {
    view.focus()
    try {
      view.dispatch({ selection: selectionSnapshot })
      return true
    } catch {
      // Document may have changed while the menu was open.
      return false
    }
  }

  return {
    label: 'Editor actions',
    trigger: view.contentDOM,
    items: buildEditMenuItems({
      cutDisabled: readonly || !hasSelection,
      copyDisabled: !hasSelection,
      pasteDisabled: readonly,
      selectAllDisabled: !hasDoc,
      onCut: () => {
        void (async () => {
          const ok = await writeClipboard(selectedText)
          if (!ok || !restoreSelection()) return
          view.dispatch({ ...view.state.replaceSelection(''), scrollIntoView: true })
        })()
      },
      onCopy: () => {
        restoreSelection()
        void writeClipboard(selectedText)
      },
      onPaste: () => {
        void (async () => {
          const text = await readClipboard()
          if (text === null) {
            view.focus()
            return
          }
          // Empty clipboard text should not silently wipe the current selection.
          if (text.length === 0) {
            view.focus()
            return
          }
          if (!restoreSelection()) return
          view.dispatch({ ...view.state.replaceSelection(text), scrollIntoView: true })
        })()
      },
      onSelectAll: () => {
        view.focus()
        selectAll(view)
      },
    }),
  }
}

function clampInputRange(el: HTMLInputElement | HTMLTextAreaElement, start: number, end: number): [number, number] {
  const max = el.value.length
  const clampedStart = Math.max(0, Math.min(start, max))
  const clampedEnd = Math.max(clampedStart, Math.min(end, max))
  return [clampedStart, clampedEnd]
}

function replaceNativeSelection(
  el: HTMLInputElement | HTMLTextAreaElement,
  start: number,
  end: number,
  text: string,
) {
  const [clampedStart, clampedEnd] = clampInputRange(el, start, end)
  el.focus()
  try {
    el.setSelectionRange(clampedStart, clampedEnd)
  } catch {
    // Ignore unsupported selection operations.
  }
  const ok = text === ''
    ? document.execCommand('delete')
    : document.execCommand('insertText', false, text)
  if (!ok) {
    try {
      el.setRangeText(text, clampedStart, clampedEnd, 'end')
    } catch {
      return
    }
    el.dispatchEvent(new Event('input', { bubbles: true }))
  }
}

function buildInputMenu(el: HTMLInputElement | HTMLTextAreaElement): TextContextMenuSpec {
  const readonly = el.readOnly
  const isPassword = el instanceof HTMLInputElement && el.type.toLowerCase() === 'password'
  const start = el.selectionStart ?? 0
  const end = el.selectionEnd ?? 0
  const hasSelection = end > start
  const selectedText = hasSelection ? el.value.slice(start, end) : ''

  const restoreFocus = () => {
    const [clampedStart, clampedEnd] = clampInputRange(el, start, end)
    el.focus()
    try {
      el.setSelectionRange(clampedStart, clampedEnd)
    } catch {
      // Ignore unsupported selection operations.
    }
  }

  return {
    label: 'Text actions',
    trigger: el,
    items: buildEditMenuItems({
      cutDisabled: readonly || isPassword || !hasSelection,
      copyDisabled: isPassword || !hasSelection,
      pasteDisabled: readonly,
      selectAllDisabled: el.value.length === 0,
      onCut: () => {
        void (async () => {
          const ok = await writeClipboard(selectedText)
          if (!ok) return
          replaceNativeSelection(el, start, end, '')
        })()
      },
      onCopy: () => {
        restoreFocus()
        void writeClipboard(selectedText)
      },
      onPaste: () => {
        void (async () => {
          const text = await readClipboard()
          if (text === null) {
            el.focus()
            return
          }
          // Empty clipboard text should not silently wipe the current selection.
          if (text.length === 0) {
            el.focus()
            return
          }
          replaceNativeSelection(el, start, end, text)
        })()
      },
      onSelectAll: () => {
        el.focus()
        el.select()
      },
    }),
  }
}

function buildContentEditableMenu(el: HTMLElement): TextContextMenuSpec {
  const selection = window.getSelection()
  const savedRange = selection && selection.rangeCount > 0
    ? selection.getRangeAt(0).cloneRange()
    : null
  const selectedText = savedRange && el.contains(savedRange.commonAncestorContainer)
    ? savedRange.toString()
    : ''
  const hasSelection = selectedText.length > 0

  const restoreSelection = () => {
    el.focus()
    if (!savedRange) return
    const current = window.getSelection()
    if (!current) return
    try {
      current.removeAllRanges()
      current.addRange(savedRange)
    } catch {
      // Ignore stale ranges.
    }
  }

  return {
    label: 'Text actions',
    trigger: el,
    items: buildEditMenuItems({
      cutDisabled: !hasSelection,
      copyDisabled: !hasSelection,
      onCut: () => {
        void (async () => {
          const ok = await writeClipboard(selectedText)
          if (!ok) return
          restoreSelection()
          document.execCommand('delete')
        })()
      },
      onCopy: () => {
        restoreSelection()
        void writeClipboard(selectedText)
      },
      onPaste: () => {
        void (async () => {
          const text = await readClipboard()
          if (text === null) {
            el.focus()
            return
          }
          // Empty clipboard text should not silently wipe the current selection.
          if (text.length === 0) {
            el.focus()
            return
          }
          restoreSelection()
          document.execCommand('insertText', false, text)
        })()
      },
      onSelectAll: () => {
        el.focus()
        document.execCommand('selectAll')
      },
    }),
  }
}

export function buildTextContextMenu(event: MouseEvent): TextContextMenuSpec | null {
  const target = event.target
  if (!(target instanceof Element)) return null

  const cmEditor = target.closest<HTMLElement>('.cm-editor')
  if (cmEditor && !target.closest('.cm-gutters, .cm-panels, .cm-tooltip, .cm-lp-table-menu')) {
    return buildCodeMirrorMenu(cmEditor)
  }

  if (isEditableInput(target)) return buildInputMenu(target)

  const editableEl = target instanceof HTMLElement
    ? target
    : target.closest<HTMLElement>('[contenteditable]')
  if (editableEl?.isContentEditable) {
    return buildContentEditableMenu(editableEl)
  }

  const selection = window.getSelection()
  const selectedText = selection && !selection.isCollapsed ? selection.toString() : ''
  if (selectedText.length > 0 && selection && selection.containsNode(target, true)) {
    return {
      label: 'Selection actions',
      trigger: target instanceof HTMLElement ? target : document.body,
      items: [
        {
          kind: 'action',
          id: 'text-copy',
          label: 'Copy',
          icon: 'copy',
          shortcut: 'Ctrl+C',
          onSelect: () => {
            void writeClipboard(selectedText)
          },
        },
      ],
    }
  }

  return null
}
