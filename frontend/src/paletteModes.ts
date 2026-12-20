export type PalettePrefixMode = 'command' | 'content' | 'metadata' | 'heading' | 'line'

export const DEFAULT_PALETTE_PREFIXES: Record<PalettePrefixMode, string> = {
  command: '>',
  content: '?',
  metadata: '@',
  heading: '#',
  line: ':',
}

export type PaletteCommand = {
  id: string
  label: string
  category?: string
  shortcut?: string
  disabled?: boolean
  opensOverlay?: boolean
  run: () => void | Promise<void>
}
