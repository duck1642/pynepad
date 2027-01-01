export type ShortcutActionId =
  | 'search'
  | 'command_palette'
  | 'content_search'
  | 'content_replace'
  | 'save'
  | 'toggle_read_mode'
  | 'toggle_source_live'
  | 'toggle_files_panel'
  | 'toggle_outline_panel'
  | 'open_settings'
  | 'new_note'
  | 'insert_template'
  | 'insert_current_date'
  | 'insert_current_time'
  | 'close_tab'
  | 'navigate_back'
  | 'navigate_forward'

export type ShortcutDefinition = {
  id: ShortcutActionId
  label: string
  description: string
  defaultBinding: string
}

export const SHORTCUT_DEFINITIONS: readonly ShortcutDefinition[] = [
  { id: 'search', label: 'Quick search', description: 'Open top-center search bar', defaultBinding: 'Ctrl+P' },
  { id: 'command_palette', label: 'Command palette', description: 'Open command palette', defaultBinding: 'Ctrl+Shift+P' },
  { id: 'content_search', label: 'Search in files', description: 'Open workspace content search', defaultBinding: 'Ctrl+Shift+F' },
  { id: 'content_replace', label: 'Find and replace', description: 'Open workspace find and replace', defaultBinding: 'Ctrl+Shift+H' },
  { id: 'save', label: 'Save file', description: 'Save active file or check for external changes', defaultBinding: 'Ctrl+S' },
  { id: 'toggle_read_mode', label: 'Toggle Read mode', description: 'Switch between Read mode and the last edit mode', defaultBinding: 'Ctrl+Shift+M' },
  { id: 'toggle_source_live', label: 'Toggle Source / Live', description: 'Switch between Source and Live Preview modes', defaultBinding: 'Ctrl+Shift+E' },
  { id: 'toggle_files_panel', label: 'Toggle Left sidebar', description: 'Show or hide the left file tree sidebar', defaultBinding: 'Ctrl+Shift+B' },
  { id: 'toggle_outline_panel', label: 'Toggle Right sidebar', description: 'Show or hide the right Graph, Contents, and Links sidebar', defaultBinding: 'Ctrl+Shift+O' },
  { id: 'open_settings', label: 'Open Settings', description: 'Open or close the Settings dialog', defaultBinding: 'Ctrl+,' },
  { id: 'new_note', label: 'New note', description: 'Create a new Markdown note', defaultBinding: 'Ctrl+N' },
  { id: 'insert_template', label: 'Insert template', description: 'Choose a workspace Markdown template', defaultBinding: '' },
  { id: 'insert_current_date', label: 'Insert current date', description: 'Insert the configured current date', defaultBinding: '' },
  { id: 'insert_current_time', label: 'Insert current time', description: 'Insert the configured current time', defaultBinding: '' },
  { id: 'close_tab', label: 'Close tab', description: 'Close the active document tab', defaultBinding: 'Ctrl+W' },
  { id: 'navigate_back', label: 'Navigate back', description: 'Jump to the previous note in history', defaultBinding: 'Alt+ArrowLeft' },
  { id: 'navigate_forward', label: 'Navigate forward', description: 'Jump to the next note in history', defaultBinding: 'Alt+ArrowRight' },
]

const BARE_MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'Dead', 'Unidentified'])
const FORBIDDEN_SOLO_KEYS = new Set(['Escape', 'Tab', 'Enter', 'Backspace', 'Delete'])
const FUNCTION_KEY_RE = /^F([1-9]|1[0-2])$/i

function normalizeMainKey(rawKey: string): string {
  if (rawKey === ' ') return 'Space'
  if (rawKey.length === 1) {
    return /^[a-z]$/i.test(rawKey) ? rawKey.toUpperCase() : rawKey
  }
  const lower = rawKey.toLowerCase()
  if (lower === 'spacebar' || lower === 'space') return 'Space'
  if (lower === 'arrowleft') return 'ArrowLeft'
  if (lower === 'arrowright') return 'ArrowRight'
  if (lower === 'arrowup') return 'ArrowUp'
  if (lower === 'arrowdown') return 'ArrowDown'
  if (lower === 'esc' || lower === 'escape') return 'Escape'
  if (FUNCTION_KEY_RE.test(rawKey)) return rawKey.toUpperCase()
  return rawKey
}

export function normalizeShortcutString(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  let hasCtrl = false
  let hasAlt = false
  let hasShift = false
  let mainKey = ''
  const parts = trimmed.split('+')
  for (const rawPart of parts) {
    const part = rawPart.trim()
    if (!part) continue
    const lower = part.toLowerCase()
    if (lower === 'ctrl' || lower === 'control' || lower === 'mod' || lower === 'meta' || lower === 'cmd') {
      hasCtrl = true
    } else if (lower === 'alt' || lower === 'option') {
      hasAlt = true
    } else if (lower === 'shift') {
      hasShift = true
    } else {
      mainKey = normalizeMainKey(part)
    }
  }
  if (!mainKey) return ''
  const tokens: string[] = []
  if (hasCtrl) tokens.push('Ctrl')
  if (hasAlt) tokens.push('Alt')
  if (hasShift) tokens.push('Shift')
  tokens.push(mainKey)
  return tokens.join('+')
}

export function shortcutFromEvent(event: KeyboardEvent): string | null {
  if (BARE_MODIFIER_KEYS.has(event.key)) return null
  const mainKey = normalizeMainKey(event.key)
  if (!mainKey || BARE_MODIFIER_KEYS.has(mainKey)) return null
  const tokens: string[] = []
  if (event.ctrlKey || event.metaKey) tokens.push('Ctrl')
  if (event.altKey) tokens.push('Alt')
  if (event.shiftKey) tokens.push('Shift')
  tokens.push(mainKey)
  return tokens.join('+')
}

export function isValidCustomShortcut(binding: string): boolean {
  const normalized = normalizeShortcutString(binding)
  if (!normalized) return false
  const parts = normalized.split('+')
  const mainKey = parts[parts.length - 1]
  const hasCtrl = parts.includes('Ctrl')
  const hasAlt = parts.includes('Alt')
  if (!hasCtrl && !hasAlt && !FUNCTION_KEY_RE.test(mainKey)) {
    return false
  }
  if (!hasCtrl && !hasAlt && FORBIDDEN_SOLO_KEYS.has(mainKey)) {
    return false
  }
  return true
}

export function resolveShortcuts(overrides?: Record<string, string>): Record<ShortcutActionId, string> {
  const resolved = {} as Record<ShortcutActionId, string>
  for (const def of SHORTCUT_DEFINITIONS) {
    if (overrides && Object.prototype.hasOwnProperty.call(overrides, def.id)) {
      resolved[def.id] = normalizeShortcutString(overrides[def.id] ?? '')
    } else {
      resolved[def.id] = def.defaultBinding
    }
  }
  return resolved
}

export function matchesShortcut(event: KeyboardEvent, binding: string): boolean {
  if (!binding) return false
  const pressed = shortcutFromEvent(event)
  if (!pressed) return false
  return pressed === normalizeShortcutString(binding)
}

export function formatShortcutDisplay(binding: string): string {
  const normalized = normalizeShortcutString(binding)
  if (!normalized) return 'Unassigned'
  return normalized
    .replace('ArrowLeft', '←')
    .replace('ArrowRight', '→')
    .replace('ArrowUp', '↑')
    .replace('ArrowDown', '↓')
}
