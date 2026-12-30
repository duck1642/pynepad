export type PaletteMode = 'file' | 'command' | 'content' | 'metadata' | 'heading' | 'line'
export type PalettePrefixMode = 'command' | 'content' | 'metadata' | 'heading' | 'line'

export const PALETTE_PREFIX_MODES: readonly PalettePrefixMode[] = [
  'command',
  'content',
  'metadata',
  'heading',
  'line',
]

// Provisional default: content search uses '%' pending user review after testing.
export const DEFAULT_PALETTE_PREFIXES: Record<PalettePrefixMode, string> = {
  command: '>',
  content: '%',
  metadata: '@',
  heading: '#',
  line: ':',
}

export type PaletteModeDefinition = {
  id: PalettePrefixMode
  label: string
  description: string
  defaultPrefix: string
  example: string
}

export const PALETTE_MODE_DEFINITIONS: readonly PaletteModeDefinition[] = [
  { id: 'command', label: 'Commands', description: 'Run application commands', defaultPrefix: '>', example: '>toggle read' },
  { id: 'content', label: 'Content', description: 'Search text inside workspace files (headings and frontmatter included)', defaultPrefix: '%', example: '%TODO' },
  { id: 'metadata', label: 'Metadata', description: 'Filter notes by properties and tags', defaultPrefix: '@', example: '@status=pending #work' },
  { id: 'heading', label: 'Headings', description: 'Jump to a heading in the active note', defaultPrefix: '#', example: '#Architecture' },
  { id: 'line', label: 'Go to line', description: 'Jump to a line number in the active editor', defaultPrefix: ':', example: ':42' },
]

export type ParsedPaletteInput = {
  mode: PaletteMode
  prefix: string
  query: string
  rawQuery: string
  escaped: boolean
}

export type PaletteCommand = {
  id: string
  label: string
  category?: string
  shortcut?: string
  disabled?: boolean
  opensOverlay?: boolean
  keepsPaletteOpen?: boolean
  run: () => void | Promise<void>
}

export function isValidPalettePrefixChar(value: string): boolean {
  return value.length === 1 && value !== '\\' && value !== '\u2800' && /^[\p{P}\p{S}]$/u.test(value)
}

export function validatePalettePrefixDraft(draft: Record<PalettePrefixMode, string>): string | null {
  const seen = new Map<string, string>()
  for (const def of PALETTE_MODE_DEFINITIONS) {
    const value = draft[def.id] ?? ''
    if (!isValidPalettePrefixChar(value)) {
      return `${def.label} prefix must be a single punctuation or symbol character (not '\\').`
    }
    const existing = seen.get(value)
    if (existing) {
      return `Prefix '${value}' cannot be assigned to both ${existing} and ${def.label}.`
    }
    seen.set(value, def.label)
  }
  return null
}

export function buildPalettePrefixOverrides(draft: Record<PalettePrefixMode, string>): Record<string, string> {
  const overrides: Record<string, string> = {}
  for (const mode of PALETTE_PREFIX_MODES) {
    const value = draft[mode]
    if (value !== DEFAULT_PALETTE_PREFIXES[mode]) {
      overrides[mode] = value
    }
  }
  return overrides
}

export function resolvePalettePrefixes(overrides?: Record<string, string>): Record<PalettePrefixMode, string> {
  const resolved = { ...DEFAULT_PALETTE_PREFIXES }
  if (!overrides) return resolved
  for (const mode of PALETTE_PREFIX_MODES) {
    const value = overrides[mode]
    if (typeof value === 'string' && value.length === 1) {
      resolved[mode] = value
    }
  }
  return resolved
}

export function parsePaletteInput(
  raw: string,
  prefixes: Record<PalettePrefixMode, string> = DEFAULT_PALETTE_PREFIXES,
): ParsedPaletteInput {
  if (raw.startsWith('\\')) {
    const rest = raw.slice(1)
    return { mode: 'file', prefix: '', query: rest.trim(), rawQuery: rest, escaped: true }
  }
  if (raw.length > 0) {
    const first = raw[0]
    for (const mode of PALETTE_PREFIX_MODES) {
      if (prefixes[mode] === first) {
        const rest = raw.slice(1)
        return { mode, prefix: first, query: rest.trim(), rawQuery: rest, escaped: false }
      }
    }
  }
  return { mode: 'file', prefix: '', query: raw.trim(), rawQuery: raw, escaped: false }
}
