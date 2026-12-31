import { isFileIconId } from '../components/fileIcons'
import type {
  AppearanceFonts,
  EditorPreferences,
  MarkdownAppearance,
  PageWidthPreset,
  ThemeId,
  ThemeOverrides,
} from '../sharedTypes'
import type { AppearanceState, WorkspaceAppearance } from './bridgeTypes'

export const defaultMarkdownAppearance: MarkdownAppearance = {
  heading_font: null,
  heading_weight: null,
  heading_italic: false,
  blockquote_weight: null,
  blockquote_italic: false,
  strike_completed: true,
  link_underline: true,
  table_striped: false,
  frontmatter_font: 'mono',
}

export const defaultAppearance: AppearanceState = {
  theme: 'warm-charcoal',
  custom_themes: {},
  surface_mode: 'seamless',
  page_width: '96ch',
  fonts: { ui: ['system-ui'], body: ['serif'], monospace: ['monospace'] },
  font_sizes: { ui: 13, body: 16, monospace: 14 },
  font_weights: { ui: 400, body: 400, monospace: 400 },
  theme_overrides: {},
  markdown: { ...defaultMarkdownAppearance },
  file_icons: { set: 'minimal', extensions: {} },
}

export const markdownColorVarMap: readonly [string, string][] = [
  ['h1', '--md-h1-color'],
  ['h2', '--md-h2-color'],
  ['h3', '--md-h3-color'],
  ['h4', '--md-h4-color'],
  ['h5', '--md-h5-color'],
  ['h6', '--md-h6-color'],
  ['bold', '--md-bold-color'],
  ['italic', '--md-italic-color'],
  ['inline_code', '--md-inline-code-color'],
  ['blockquote', '--md-blockquote-color'],
  ['table_border', '--md-table-border-color'],
]

const genericFontFamilies = new Set([
  'serif',
  'sans-serif',
  'monospace',
  'cursive',
  'fantasy',
  'system-ui',
  '-apple-system',
  'ui-sans-serif',
  'ui-serif',
  'ui-monospace',
])

export const defaultCssFonts: Record<keyof AppearanceFonts, string> = {
  ui: "'Segoe UI', system-ui, -apple-system, sans-serif",
  body: "'Palatino Linotype', 'Book Antiqua', Georgia, serif",
  monospace: "'Cascadia Code', Consolas, 'Courier New', monospace",
}

export function toCssFontStack(kind: keyof AppearanceFonts, stack: string[]): string {
  const cleaned = stack.map((item) => item.trim()).filter(Boolean)
  if (cleaned.length === 0) return defaultCssFonts[kind]
  if (cleaned.length === 1) {
    if (kind === 'ui' && cleaned[0] === 'system-ui') return defaultCssFonts.ui
    if (kind === 'body' && cleaned[0] === 'serif') return defaultCssFonts.body
    if (kind === 'monospace' && cleaned[0] === 'monospace') return defaultCssFonts.monospace
  }
  return cleaned
    .map((name) => (genericFontFamilies.has(name) || /^['"].*['"]$/.test(name) ? name : `'${name.replace(/'/g, "\\'")}'`))
    .join(', ')
}

export const pageWidthPresets: { value: PageWidthPreset; label: string; title: string }[] = [
  { value: '74ch', label: 'Readable', title: 'Readable width (74ch)' },
  { value: '96ch', label: 'Wide', title: 'Wide width (96ch)' },
  { value: '100%', label: 'Full', title: 'Full width (100%)' },
]

export const defaultEditorPreferences: EditorPreferences = {
  autosave: false,
  auto_reload: true,
  reload_notice: true,
  find_replace: true,
}

export function isThemeId(value: string): value is ThemeId {
  return value === 'warm-charcoal' || value === 'warm-paper' || value === 'sage-dark' || value === 'sage-light'
}

export const themeBackgroundColors: Record<ThemeId, string> = {
  'warm-charcoal': '#141210',
  'warm-paper': '#ebe5d9',
  'sage-dark': '#121412',
  'sage-light': '#eae7df',
}

export function syncWindowBackground(theme: string, overrideHex?: string): void {
  const color = overrideHex && /^#[0-9a-fA-F]{6}$/.test(overrideHex)
    ? overrideHex
    : themeBackgroundColors[isThemeId(theme) ? theme : 'warm-charcoal']
  try {
    void window.pywebview?.api?.set_window_background?.(color)?.catch?.(() => {})
  } catch {
    // Ignore outside PyWebView (browser/test environments).
  }
}

export const themeTokens = new Set([
  'bg-app', 'bg-sidebar', 'bg-panel', 'bg-sheet', 'bg-paper', 'bg-elevated', 'bg-chip',
  'ink', 'ink-muted', 'ink-faint', 'border', 'guide', 'guide-active', 'caret-color',
  'accent', 'accent-soft', 'accent-ink', 'link', 'warn', 'error', 'bg-hover', 'bg-active',
])

export function normalizeAppearance(value: WorkspaceAppearance): AppearanceState {
  // Only known palette tokens with literal colors may reach a CSS declaration.
  const customThemes: AppearanceState['custom_themes'] = Object.create(null)
  for (const [id, entry] of Object.entries(value.custom_themes ?? {})) {
    if (!id.trim() || isThemeId(id) || !entry || typeof entry !== 'object') continue
    const base = typeof entry.base === 'string' && isThemeId(entry.base) ? entry.base : 'warm-charcoal'
    const colors: Record<string, string> = {}
    const source = entry.colors && typeof entry.colors === 'object' ? entry.colors : entry
    for (const [key, hex] of Object.entries(source)) {
      const token = key.replace(/^--/, '').replaceAll('_', '-')
      if (themeTokens.has(token) && typeof hex === 'string' && /^#[0-9a-f]{6}$/i.test(hex)) colors[token] = hex
    }
    if (Object.keys(colors).length) customThemes[id] = { base, colors }
  }
  if (!isThemeId(value.theme) && !customThemes[value.theme]) {
    console.warn(`Unsupported workspace theme "${value.theme}". Using Warm Charcoal in the interface.`)
  }
  if (value.surface_mode !== 'framed' && value.surface_mode !== 'seamless') {
    console.warn(`Unsupported workspace surface "${value.surface_mode}". Using Seamless in the interface.`)
  }
  if (value.file_icons.set !== 'minimal') {
    console.warn(`Unsupported workspace file icon set "${value.file_icons.set}". Using the minimal icon set in the interface.`)
  }
  for (const [extension, icon] of Object.entries(value.file_icons.extensions)) {
    if (!isFileIconId(icon)) {
      console.warn(`Unsupported icon ID "${icon}" for "${extension}". Using that extension's minimal default icon.`)
    }
  }
  const rawWidth = typeof value.page_width === 'string' ? value.page_width : defaultAppearance.page_width
  const widthMatch = /^(\d+(?:\.\d+)?)(ch|rem|px|vw|%)$/.exec(rawWidth)
  const pageWidth = widthMatch && Number(widthMatch[1]) > 0 ? rawWidth : defaultAppearance.page_width
  const normalizeStack = (raw: unknown, fallback: string[]) => (
    Array.isArray(raw) && raw.every((item) => typeof item === 'string') && raw.length ? [...raw] : [...fallback]
  )
  const normalizeSize = (raw: unknown, fallback: number) => (
    typeof raw === 'number' && Number.isInteger(raw) && raw > 0 ? raw : fallback
  )
  const normalizeWeight = (raw: unknown, fallback: number) => (
    typeof raw === 'number' && Number.isInteger(raw) && raw >= 100 && raw <= 900 ? raw : fallback
  )
  const normalizeMarkdownWeight = (raw: unknown) => (
    typeof raw === 'number' && Number.isInteger(raw) && raw >= 300 && raw <= 800 ? raw : null
  )
  const normalizeMarkdownFont = (raw: unknown) => (
    Array.isArray(raw) && raw.length > 0 && raw.every((item) => typeof item === 'string' && item.trim().length > 0)
      ? [...raw]
      : null
  )
  const normalizeThemeOverrides = (raw: unknown): ThemeOverrides => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
    const result: ThemeOverrides = {}
    for (const [themeKey, themeColors] of Object.entries(raw as Record<string, unknown>)) {
      if (!themeColors || typeof themeColors !== 'object' || Array.isArray(themeColors)) continue
      const validColors: Record<string, string> = {}
      for (const [role, color] of Object.entries(themeColors as Record<string, unknown>)) {
        if (typeof color === 'string' && /^#[0-9a-fA-F]{6}$/.test(color)) {
          validColors[role] = color.toLowerCase()
        }
      }
      if (Object.keys(validColors).length > 0) result[themeKey] = validColors
    }
    return result
  }
  const theme = isThemeId(value.theme) || customThemes[value.theme] ? value.theme : 'warm-charcoal'
  return {
    theme,
    custom_themes: customThemes,
    surface_mode: value.surface_mode === 'framed' ? 'framed' : 'seamless',
    page_width: pageWidth,
    fonts: {
      ui: normalizeStack(value.fonts?.ui, defaultAppearance.fonts.ui),
      body: normalizeStack(value.fonts?.body, defaultAppearance.fonts.body),
      monospace: normalizeStack(value.fonts?.monospace, defaultAppearance.fonts.monospace),
    },
    font_sizes: {
      ui: normalizeSize(value.font_sizes?.ui, defaultAppearance.font_sizes.ui),
      body: normalizeSize(value.font_sizes?.body, defaultAppearance.font_sizes.body),
      monospace: normalizeSize(value.font_sizes?.monospace, defaultAppearance.font_sizes.monospace),
    },
    font_weights: {
      ui: normalizeWeight(value.font_weights?.ui, defaultAppearance.font_weights.ui),
      body: normalizeWeight(value.font_weights?.body, defaultAppearance.font_weights.body),
      monospace: normalizeWeight(value.font_weights?.monospace, defaultAppearance.font_weights.monospace),
    },
    theme_overrides: normalizeThemeOverrides(value.theme_overrides),
    markdown: {
      strike_completed: value.markdown?.strike_completed !== false,
      link_underline: value.markdown?.link_underline !== false,
      heading_font: normalizeMarkdownFont(value.markdown?.heading_font),
      heading_weight: normalizeMarkdownWeight(value.markdown?.heading_weight),
      heading_italic: typeof value.markdown?.heading_italic === 'boolean' ? value.markdown.heading_italic : false,
      blockquote_weight: normalizeMarkdownWeight(value.markdown?.blockquote_weight),
      blockquote_italic: typeof value.markdown?.blockquote_italic === 'boolean' ? value.markdown.blockquote_italic : false,
      table_striped: typeof value.markdown?.table_striped === 'boolean' ? value.markdown.table_striped : false,
      frontmatter_font:
        value.markdown?.frontmatter_font === 'ui' || value.markdown?.frontmatter_font === 'body'
          ? value.markdown.frontmatter_font
          : 'mono',
    },
    file_icons: value.file_icons,
  }
}
