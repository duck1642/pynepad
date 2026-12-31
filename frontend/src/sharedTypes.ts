// Types shared across multiple UI components. Component-local types stay in their own files.

export type ThemeId = 'warm-charcoal' | 'warm-paper' | 'sage-dark' | 'sage-light'
export type NoteMode = 'live' | 'source' | 'read'
export type SurfaceMode = 'framed' | 'seamless'
export type PageWidthPreset = '74ch' | '96ch' | '100%'
export type SupportedDeletionMode = 'recycle_bin' | 'permanent'
export type DeletionMode = SupportedDeletionMode | 'custom_folder'
export type LinkUpdateScope = 'skip_hidden' | 'include_hidden'
export type RecoveryDraft = { path: string; text: string; version: string; revision: string; savedAt: number }

export type AppearanceFonts = { ui: string[]; body: string[]; monospace: string[] }
export type AppearanceFontSizes = { ui: number; body: number; monospace: number }
export type AppearanceFontWeights = { ui: number; body: number; monospace: number }

export type MarkdownColorRole =
  | 'h1'
  | 'h2'
  | 'h3'
  | 'h4'
  | 'h5'
  | 'h6'
  | 'bold'
  | 'italic'
  | 'inline_code'
  | 'blockquote'
  | 'table_border'

export type ThemeOverrides = Record<string, Record<string, string>>

export type FrontmatterFontRole = 'ui' | 'body' | 'mono'

export type MarkdownAppearance = {
  heading_font: string[] | null
  heading_weight: number | null
  heading_italic: boolean
  blockquote_weight: number | null
  blockquote_italic: boolean
  strike_completed: boolean
  link_underline: boolean
  table_striped: boolean
  frontmatter_font: FrontmatterFontRole
}

export type AppearancePatch = {
  theme?: string
  surface_mode?: SurfaceMode
  page_width?: PageWidthPreset
  fonts?: AppearanceFonts
  font_sizes?: AppearanceFontSizes
  font_weights?: AppearanceFontWeights
  theme_overrides?: ThemeOverrides
  markdown?: MarkdownAppearance
}

export type AppearanceView = {
  theme: string
  custom_themes: Record<string, { base: ThemeId; colors: Record<string, string> }>
  surface_mode: SurfaceMode
  page_width: string
  fonts: AppearanceFonts
  font_sizes: AppearanceFontSizes
  font_weights: AppearanceFontWeights
  theme_overrides: ThemeOverrides
  markdown: MarkdownAppearance
}

export type InterfaceFont = { family: string[]; size: number; weight: number }

export type EditorPreferences = {
  autosave: boolean
  auto_reload: boolean
  reload_notice: boolean
  find_replace: boolean
}

export type EditorStatus = {
  dirty: boolean
  saving: boolean
  conflict: boolean
}

export type DocumentInfo = {
  characters: number
  lines: number
  lineEnding: 'LF' | 'CRLF' | 'CR' | 'Mixed' | null
  encoding: 'UTF-8' | 'UTF-8 BOM'
  language: string
  cursor: { line: number; column: number; selected: number } | null
}

export type DocumentKind = 'markdown' | 'text'

export type EditorViewSettings = {
  lineNumbers: boolean
  wordWrap: boolean
}

export type LoadedFileSnapshot = {
  path: string
  content: string
  version: string
  has_bom?: boolean
}

export type TextFileReadResult =
  | {
    ok: true
    path: string
    content: string
    version: string
    has_bom: boolean
    size_bytes: number
  }
  | {
    ok: false
    path: string
    reason: 'too_large' | 'binary' | 'unsupported_encoding'
    size_bytes: number
    max_bytes: number
  }

export type FlatOutlineHeading = {
  id: string
  label: string
  level: number
}

export type ContentSearchCaseMode = 'ignore_case' | 'match_case'

export type SearchSnapshot = {
  path: string
  content: string
}

export type ContentSearchHit = {
  path: string
  line: number
  column: number
  excerpt: string
}

export type ContentSearchResponse = {
  results: ContentSearchHit[]
  truncated: boolean
  cancelled: boolean
  error: string | null
}

export type ReplaceLinePreview = {
  line: number
  before: string
  after: string
}

export type ReplaceFilePreview = {
  path: string
  version: string
  match_count: number
  previews: ReplaceLinePreview[]
}

export type ReplacePreviewResponse = {
  files: ReplaceFilePreview[]
  total_matches: number
  truncated: boolean
  skipped_dirty: string[]
  error: string | null
}

export type ReplaceTarget = {
  path: string
  version: string
}

export type ReplaceFailure = {
  path: string
  error: string
}

export type ReplaceApplyResponse = {
  updated: string[]
  failures: ReplaceFailure[]
  total_replacements: number
}

export type EditorLocation = {
  line: number
  column: number
}

export type IndexStatus = {
  state: 'scanning' | 'ready' | 'error'
  processed: number
  total: number | null
  error: string | null
}

export type LinkResult = {
  source: string
  target: string
  fragment: string
  destination: string
  line: number
  column: number
  byte_start: number
  byte_end: number
  resolved: boolean
  excerpt?: string
  highlight_start?: number
  highlight_end?: number
}

export type MetadataPropertyItem = {
  key: string
  value: string
  type: 'string' | 'number' | 'boolean' | 'date' | 'null'
}

export type MetadataNoteMatch = {
  path: string
  properties: MetadataPropertyItem[]
  tags: string[]
}

export type MetadataMalformedNote = {
  path: string
  error: string
}

export type MetadataPropertyKeyFacet = {
  key: string
  count: number
}

export type MetadataTagFacet = {
  tag: string
  count: number
}

export type MetadataQueryResult = {
  ready: boolean
  results: MetadataNoteMatch[]
  total: number
  truncated: boolean
  error: string | null
  malformed_notes: MetadataMalformedNote[]
}

export type MetadataFacetsResult = {
  ready: boolean
  property_keys: MetadataPropertyKeyFacet[]
  tags: MetadataTagFacet[]
  malformed_notes: MetadataMalformedNote[]
}
