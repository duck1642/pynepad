import type { DocumentKind, FlatOutlineHeading } from '../../sharedTypes'
import type { PaletteCommand, PaletteMode } from '../../app/paletteModes'

export function parseExtensionFilter(extensionFilter: string): string[] | null {
  const parsedList = extensionFilter
    .split(/[\s,]+/)
    .map((part) => part.trim())
    .filter(Boolean)
  return parsedList.length > 0 ? parsedList : null
}

export function filterPaletteCommands(
  commands: PaletteCommand[],
  activeMode: PaletteMode,
  filterText: string,
): PaletteCommand[] {
  if (activeMode !== 'command') return []
  const q = filterText.toLowerCase()
  if (!q) return commands
  return commands.filter((cmd) => `${cmd.category ?? ''} ${cmd.label}`.toLowerCase().includes(q))
}

export function filterHeadings(
  headings: FlatOutlineHeading[],
  activeMode: PaletteMode,
  activeDocumentKind: DocumentKind | null,
  query: string,
): FlatOutlineHeading[] {
  if (activeMode !== 'heading' || activeDocumentKind !== 'markdown') return []
  const q = query.toLowerCase()
  if (!q) return headings
  return headings.filter((h) => h.label.toLowerCase().includes(q))
}

export function parseLineNumberQuery(
  activeMode: PaletteMode,
  query: string,
  activeDocumentLines: number | null,
): number | null {
  if (activeMode !== 'line') return null
  if (!/^\d+$/.test(query)) return null
  const num = Number(query)
  if (!Number.isSafeInteger(num) || num < 1) return null
  if (activeDocumentLines !== null && num > activeDocumentLines) return null
  return num
}

export function getModeLabel(activeMode: PaletteMode, escaped: boolean): string {
  if (escaped) return 'Files (literal)'
  switch (activeMode) {
    case 'command': return 'Commands'
    case 'content': return 'Content'
    case 'metadata': return 'Metadata'
    case 'heading': return 'Headings'
    case 'line': return 'Go to line'
    default: return 'Files'
  }
}

export function getInputAriaLabel(activeMode: PaletteMode): string {
  return activeMode === 'content'
    ? 'Search file content'
    : activeMode === 'metadata'
      ? 'Filter notes by metadata'
      : activeMode === 'command'
        ? 'Run command'
        : activeMode === 'heading'
          ? 'Jump to heading'
          : activeMode === 'line'
            ? 'Go to line number'
            : 'Search files'
}

export function getInputPlaceholder(
  dropdownOpen: boolean,
  workspaceId: string | null,
  commandPrefix: string,
): string {
  return !dropdownOpen
    ? 'Search'
    : !workspaceId
      ? `Type ${commandPrefix} for commands`
      : `Search files or type ${commandPrefix} for commands`
}

export function keyboardContextCoords(el: HTMLElement): { x: number; y: number } {
  const rect = el.getBoundingClientRect()
  return { x: Math.round(rect.left + Math.min(rect.width / 2, 48)), y: Math.round(rect.bottom + 2) }
}

export function isContextMenuShortcut(event: KeyboardEvent): boolean {
  return event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')
}
