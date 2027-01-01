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

  const restoreSelection = () => {
    view.focus()
    try {
      view.dispatch({ selection: selectionSnapshot })
    } catch {
      // Document may have changed while the menu was open.
    }
  }

  return {
    label: 'Editor actions',
    trigger: view.contentDOM,
    items: [
      {
        kind: 'action',
        id: 'text-cut',
        label: 'Cut',
        icon: 'scissors',
        shortcut: 'Ctrl+X',
        disabled: readonly || !hasSelection,
        onSelect: () => {
          void (async () => {
            const ok = await writeClipboard(selectedText)
            if (!ok) return
            restoreSelection()
            view.dispatch({ ...view.state.replaceSelection(''), scrollIntoView: true })
          })()
        },
      },
      {
        kind: 'action',
        id: 'text-copy',
        label: 'Copy',
        icon: 'copy',
        shortcut: 'Ctrl+C',
        disabled: !hasSelection,
        onSelect: () => {
          restoreSelection()
          void writeClipboard(selectedText)
        },
      },
      {
        kind: 'action',
        id: 'text-paste',
        label: 'Paste',
        icon: 'clipboard',
        shortcut: 'Ctrl+V',
        disabled: readonly,
        onSelect: () => {
          void (async () => {
            const text = await readClipboard()
            if (!text) {
              view.focus()
              return
            }
            restoreSelection()
            view.dispatch({ ...view.state.replaceSelection(text), scrollIntoView: true })
          })()
        },
      },
      { kind: 'divider' },
      {
        kind: 'action',
        id: 'text-select-all',
        label: 'Select all',
        icon: 'select-all',
        shortcut: 'Ctrl+A',
        disabled: !hasDoc,
        onSelect: () => {
          view.focus()
          selectAll(view)
        },
      },
    ],
  }
}

function replaceNativeSelection(
  el: HTMLInputElement | HTMLTextAreaElement,
  start: number,
  end: number,
  text: string,
) {
  el.focus()
  try {
    el.setSelectionRange(start, end)
  } catch {
    // Ignore unsupported selection operations.
  }
  const ok = text === ''
    ? document.execCommand('delete')
    : document.execCommand('insertText', false, text)
  if (!ok) {
    try {
      el.setRangeText(text, start, end, 'end')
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
    el.focus()
    try {
      el.setSelectionRange(start, end)
    } catch {
      // Ignore unsupported selection operations.
    }
  }

  return {
    label: 'Text actions',
    trigger: el,
    items: [
      {
        kind: 'action',
        id: 'text-cut',
        label: 'Cut',
        icon: 'scissors',
        shortcut: 'Ctrl+X',
        disabled: readonly || isPassword || !hasSelection,
        onSelect: () => {
          void (async () => {
            const ok = await writeClipboard(selectedText)
            if (!ok) return
            replaceNativeSelection(el, start, end, '')
          })()
        },
      },
      {
        kind: 'action',
        id: 'text-copy',
        label: 'Copy',
        icon: 'copy',
        shortcut: 'Ctrl+C',
        disabled: isPassword || !hasSelection,
        onSelect: () => {
          restoreFocus()
          void writeClipboard(selectedText)
        },
      },
      {
        kind: 'action',
        id: 'text-paste',
        label: 'Paste',
        icon: 'clipboard',
        shortcut: 'Ctrl+V',
        disabled: readonly,
        onSelect: () => {
          void (async () => {
            const text = await readClipboard()
            if (!text) {
              el.focus()
              return
            }
            replaceNativeSelection(el, start, end, text)
          })()
        },
      },
      { kind: 'divider' },
      {
        kind: 'action',
        id: 'text-select-all',
        label: 'Select all',
        icon: 'select-all',
        shortcut: 'Ctrl+A',
        disabled: el.value.length === 0,
        onSelect: () => {
          el.focus()
          el.select()
        },
      },
    ],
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
    items: [
      {
        kind: 'action',
        id: 'text-cut',
        label: 'Cut',
        icon: 'scissors',
        shortcut: 'Ctrl+X',
        disabled: !hasSelection,
        onSelect: () => {
          void (async () => {
            const ok = await writeClipboard(selectedText)
            if (!ok) return
            restoreSelection()
            document.execCommand('delete')
          })()
        },
      },
      {
        kind: 'action',
        id: 'text-copy',
        label: 'Copy',
        icon: 'copy',
        shortcut: 'Ctrl+C',
        disabled: !hasSelection,
        onSelect: () => {
          restoreSelection()
          void writeClipboard(selectedText)
        },
      },
      {
        kind: 'action',
        id: 'text-paste',
        label: 'Paste',
        icon: 'clipboard',
        shortcut: 'Ctrl+V',
        onSelect: () => {
          void (async () => {
            const text = await readClipboard()
            if (!text) {
              el.focus()
              return
            }
            restoreSelection()
            document.execCommand('insertText', false, text)
          })()
        },
      },
      { kind: 'divider' },
      {
        kind: 'action',
        id: 'text-select-all',
        label: 'Select all',
        icon: 'select-all',
        shortcut: 'Ctrl+A',
        onSelect: () => {
          el.focus()
          document.execCommand('selectAll')
        },
      },
    ],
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

  if (target instanceof HTMLElement && target.isContentEditable) {
    return buildContentEditableMenu(target)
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
