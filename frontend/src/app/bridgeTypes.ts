import type { HighlightColor } from '../editor/highlightSyntax'
import type {
  AppearanceFonts,
  DocumentInfo,
  DocumentKind,
  EditorLocation,
  EditorPreferences,
  InterfaceFont,
  EditorStatus,
  FlatOutlineHeading,
  IndexStatus,
  LinkResult,
  LinkUpdateScope,
  LoadedFileSnapshot,
  MarkdownAppearance,
  MetadataFacetsResult,
  MetadataQueryResult,
  NoteMode,
  RecoveryDraft,
  ReplaceApplyResponse,
  ReplacePreviewResponse,
  ReplaceTarget,
  SearchSnapshot,
  StartupMode,
  SupportedDeletionMode,
  TextFileReadResult,
  ThemeOverrides,
  DeletionMode,
  ContentSearchCaseMode,
  ContentSearchResponse,
  AppearancePatch,
  AppearanceFontSizes,
  AppearanceFontWeights,
  AppearanceView,
} from '../sharedTypes'
import type { WorkspaceSession } from './sessionLayout'
import type { DirectorySnapshot, SortMode } from '../components/FileTreePanel.svelte'

export type TreeSnapshot = {
  workspace_id: string
  revision: number
  directories: DirectorySnapshot[]
  watcher_error: string | null
  warnings?: string[]
}

export type NoteSnapshot = LoadedFileSnapshot

export type LocalHistoryEntry = {
  id: string
  created_ns: number
  version: string
  reason: 'save' | 'replace' | 'link-rewrite' | 'restore'
  size_bytes: number
}

export type LocalHistoryList = {
  path: string
  current_version: string
  entries: LocalHistoryEntry[]
}

export type LocalHistoryUsage = {
  snapshot_count: number
  size_bytes: number
}

export type LocalHistorySnapshot = Omit<LocalHistoryEntry, 'size_bytes'> & {
  content: string
  has_bom: boolean
}

export type LocalHistoryCopyResult = {
  path: string
  version: string
  size_bytes: number
}

export type DocumentTab = {
  key: string
  path: string
  kind: DocumentKind
}

export type EditorTransferState = {
  path: string
  previousPath: string
  text: string
  savedText: string
  version: string
  hasBom: boolean
  conflict: boolean
  diskVersion: string
  diskText: string
  diskHasBom: boolean
  historyJson?: unknown
  selection?: { anchor: number; head: number }
  scrollTop?: number
  oldDraftRevisions?: Array<{ path: string; revision: string }>
}

export type DocumentEditorHandle = {
  save: (expected?: string) => Promise<boolean>
  prepareClose: () => Promise<boolean>
  waitForLoad: () => Promise<void>
  waitForSave: () => Promise<boolean>
  resumeAfterFailedClose: () => void
  scheduleExternalCheck: () => void
  checkExternalNow: () => Promise<void>
  hasUnsavedWork: () => boolean
  getDirtySnapshot?: () => SearchSnapshot | null
  captureTransferState?: () => EditorTransferState | null
  markTransferredOut?: () => void
  getCompareSnapshot?: () => {
    path: string
    version?: string
    currentText: string
    savedText: string
    diskText?: string
    conflict: boolean
  }
  canRestoreSavedVersion?: () => boolean
  closeStatus: () => EditorStatus
  discardForClose: () => Promise<boolean>
  relocatePath: (newPath: string, options?: { deferLiveRefresh?: boolean }) => void
  reloadAfterMove: (expectedContent?: string) => Promise<void>
  jumpToHeading?: (id: string) => void
  navigateToFragment?: (fragment: string) => Promise<void>
  navigateToLocation?: (line: number, column: number) => Promise<void>
  toggleReadMode?: () => void
  toggleSourceLiveMode?: () => void
  openFind?: () => void
  insertTextAtCursor?: (text: string) => boolean
  focusEditor?: () => void
}

export type WorkspaceAppearance = {
  theme: string
  custom_themes?: Record<string, Record<string, unknown>>
  page_width?: string
  fonts?: Partial<AppearanceFonts>
  font_sizes?: Partial<AppearanceFontSizes>
  font_weights?: Partial<AppearanceFontWeights>
  theme_overrides?: ThemeOverrides
  markdown?: Partial<MarkdownAppearance>
  file_icons: { set: string; extensions: Record<string, string> }
}

export type AppearanceState = AppearanceView & {
  file_icons: WorkspaceAppearance['file_icons']
}

import type { WorkspaceSessionTree } from './splitLayoutTree'

export type AnyWorkspaceSession = WorkspaceSession | WorkspaceSessionTree

export type TreeApi = {
  ping: () => Promise<string>
  get_settings: () => Promise<{
    workspaces: string[]
    last_workspace?: string | null
    blocked_extensions: string[]
    debug?: boolean
    zoom?: number
    interface_font?: InterfaceFont
    tab_size?: number
    graph_fps?: number
    selection_toolbar?: { mode: 'off' | 'auto' | 'context'; delay: number }
    highlight_colors?: HighlightColor[]
    shortcuts?: Record<string, string>
    palette_prefixes?: Record<string, string>
    editor: EditorPreferences
  }>
  set_debug: (enabled: boolean) => Promise<void>
  get_startup_mode: () => Promise<StartupMode>
  set_startup_mode: (mode: StartupMode) => Promise<StartupMode>
  get_last_workspace?: () => Promise<string | null>
  set_last_workspace?: (workspaceRoot: string | null) => Promise<string | null>
  get_window_state?: () => Promise<Record<string, unknown> | null>
  set_window_state?: (state: Record<string, unknown> | null) => Promise<Record<string, unknown> | null>
  set_shortcuts?: (shortcuts: Record<string, string>) => Promise<Record<string, string>>
  set_palette_prefixes?: (prefixes: Record<string, string>) => Promise<Record<string, string>>
  set_interface_font?: (font: InterfaceFont) => Promise<void>
  set_tab_size?: (size: number) => Promise<number>
  set_graph_fps?: (fps: number) => Promise<number>
  get_graph_url?: () => Promise<string>
  get_graph_layout_url?: () => Promise<string>
  set_selection_toolbar?: (mode: 'off' | 'auto' | 'context', delay: number) => Promise<{ mode: 'off' | 'auto' | 'context'; delay: number }>
  set_highlight_colors?: (colors: HighlightColor[]) => Promise<HighlightColor[]>
  get_zoom?: () => Promise<number>
  set_zoom?: (percent: number) => Promise<number>
  zoom_in?: () => Promise<number>
  zoom_out?: () => Promise<number>
  reset_zoom?: () => Promise<number>
  set_window_background?: (color: string) => Promise<boolean>
  choose_workspace_directory: () => Promise<string | null>
  add_workspace: (path: string) => Promise<string[]>
  remove_workspace: (path: string) => Promise<string[]>
  list_previous_drafts: (previousPath: string) => Promise<RecoveryDraft[]>
  list_previous_history: (previousPath: string, path: string) => Promise<LocalHistoryEntry[]>
  read_previous_history: (previousPath: string, path: string, snapshotId: string) => Promise<string>
  relocate_workspace: (oldPath: string, newPath: string) => Promise<string[]>
  set_editor_preference: (name: string, value: boolean) => Promise<void>
  get_workspace_settings: (path: string) => Promise<{
    automatic_link_update: boolean
    link_update_scope?: LinkUpdateScope
    appearance: WorkspaceAppearance
    attachment_folder: string
    new_notes_folder: string
    templates_folder: string | null
    template_date_format: string
    template_time_format: string
    default_note_mode: NoteMode
    deletion_mode?: DeletionMode
    homepage?: string | null
  }>
  set_workspace_homepage: (workspaceId: string, homepage: string | null) => Promise<string>
  set_new_items_folder: (id: string, folder: string) => Promise<void>
  set_attachment_folder: (id: string, folder: string | null) => Promise<string>
  set_template_settings: (id: string, folder: string | null, dateFormat: string, timeFormat: string) => Promise<{
    templates_folder: string | null
    template_date_format: string
    template_time_format: string
  }>
  list_templates: (id: string) => Promise<string[]>
  read_template: (id: string, path: string) => Promise<NoteSnapshot>
  set_default_note_mode: (id: string, mode: NoteMode) => Promise<void>
  set_deletion_mode?: (id: string, mode: SupportedDeletionMode) => Promise<void>
  set_automatic_link_update?: (id: string, enabled: boolean) => Promise<void>
  set_link_update_scope?: (id: string, scope: LinkUpdateScope) => Promise<void>
  delete_entry?: (id: string, path: string, expectedMode: SupportedDeletionMode) => Promise<{
    path: string
    is_directory: boolean
    mode: string
    warning: string | null
  }>
  search_workspace: (id: string, query: string) => Promise<{
    items: { path: string; is_directory: boolean }[]
    truncated: boolean
    error: string | null
  }>
  search_workspace_content?: (
    id: string,
    query: string,
    caseMode?: ContentSearchCaseMode,
    pathFilter?: string | null,
    extensions?: string[] | null,
    limit?: number,
    snapshots?: SearchSnapshot[],
    regex?: boolean,
  ) => Promise<ContentSearchResponse>
  cancel_workspace_content_search?: (id: string) => Promise<void>
  preview_workspace_replace?: (
    id: string,
    query: string,
    replacement: string,
    caseMode?: ContentSearchCaseMode,
    pathFilter?: string | null,
    extensions?: string[] | null,
    regex?: boolean,
    dirtyPaths?: string[],
  ) => Promise<ReplacePreviewResponse>
  apply_workspace_replace?: (
    id: string,
    query: string,
    replacement: string,
    targets: ReplaceTarget[],
    caseMode?: ContentSearchCaseMode,
    regex?: boolean,
  ) => Promise<ReplaceApplyResponse>
  get_index_status?: (id: string) => Promise<IndexStatus>
  rebuild_backlink_index?: (id: string) => Promise<void>
  get_backlinks?: (id: string, path: string) => Promise<LinkResult[]>
  get_outgoing_links?: (id: string, path: string) => Promise<LinkResult[]>
  get_unresolved_links?: (id: string, path?: string | null) => Promise<LinkResult[]>
  query_note_metadata?: (id: string, query: string) => Promise<MetadataQueryResult>
  list_metadata_facets?: (id: string) => Promise<MetadataFacetsResult>
  set_workspace_appearance: (workspace_id: string, appearance: AppearancePatch) => Promise<void>
  open_workspace: (path: string) => Promise<TreeSnapshot>
  get_tree: (id: string) => Promise<TreeSnapshot>
  set_directory_visible: (id: string, path: string, visible: boolean) => Promise<TreeSnapshot>
  set_tree_sort: (id: string, sort: SortMode) => Promise<TreeSnapshot>
  refresh_tree: (id: string, path: string | null) => Promise<TreeSnapshot>
  read_note: (id: string, path: string) => Promise<NoteSnapshot>
  read_text_file?: (id: string, path: string) => Promise<TextFileReadResult>
  list_local_history?: (id: string, path: string) => Promise<LocalHistoryList>
  get_local_history_usage?: (id: string) => Promise<LocalHistoryUsage>
  get_local_history_snapshot?: (
    id: string,
    path: string,
    snapshotId: string,
  ) => Promise<LocalHistorySnapshot>
  restore_local_history_snapshot?: (
    id: string,
    path: string,
    snapshotId: string,
    expectedVersion: string,
  ) => Promise<LoadedFileSnapshot>
  copy_local_history_snapshot?: (
    id: string,
    path: string,
    snapshotId: string,
    targetPath: string,
  ) => Promise<LocalHistoryCopyResult>
  get_drafts?: (id: string, path: string) => Promise<RecoveryDraft[]>
  list_draft_paths?: (id: string) => Promise<string[]>
  save_draft?: (id: string, path: string, text: string, version: string) => Promise<string>
  discard_draft?: (id: string, path: string, revision: string) => Promise<void>
  list_plan_notes: (id: string) => Promise<string[]>
  read_plan_notes: (id: string, paths: string[], start: number, maxBytes: number, maxNotes: number) => Promise<{
    notes: NoteSnapshot[]
    next_index: number
  }>
  plan_link_targets_batch: (
    id: string,
    source: string,
    destination: string,
    notes: { path: string; targets: string[] }[],
  ) => Promise<(string | null)[][]>
  commit_move: (
    id: string,
    source: string,
    destination: string,
    snapshots: { path: string; version: string }[] | null,
    rewrites: NoteSnapshot[],
  ) => Promise<{
    destination: string
    updated: string[]
    failures: { path: string; error: string }[]
    history_failures: { source_path: string; destination_path: string; error: string }[]
  }>
  create_note: (id: string, directory: string, name: string) => Promise<string>
  create_text_file?: (id: string, path: string) => Promise<string>
  create_directory: (id: string, directory: string, name: string) => Promise<string>
  resolve_note_link: (id: string, note: string, href: string) => Promise<{ path: string; fragment: string; is_file?: boolean; parent_exists?: boolean; can_create?: boolean }>
  open_workspace_file: (id: string, path: string) => Promise<boolean>
  reveal_workspace_file: (id: string, path: string) => Promise<void>
  set_blocked_extensions: (extensions: string[]) => Promise<void>
  media_url: (id: string) => Promise<string>
  save_image_attachment: (
    id: string,
    note: string,
    filename: string,
    mimeType: string,
    encodedData: string,
  ) => Promise<{ path: string; relative_href: string; name: string }>
  save_attachment?: (
    id: string,
    note: string,
    filename: string,
    mimeType: string,
    encodedData: string,
  ) => Promise<{ path: string; relative_href: string; name: string }>
  file_read_url?: (id: string) => Promise<string>
  open_external_link: (url: string) => Promise<void>
  save_note: (id: string, path: string, content: string, version: string, hasBom?: boolean, diagnosticSource?: 'manual' | 'autosave', skipHistory?: boolean) => Promise<NoteSnapshot>
  save_text_file?: (id: string, path: string, content: string, version: string, hasBom?: boolean, diagnosticSource?: 'manual' | 'autosave', skipHistory?: boolean) => Promise<LoadedFileSnapshot>
  set_open_files?: (id: string, paths: string[]) => Promise<void>
  set_open_notes?: (id: string, paths: string[]) => Promise<void>
  check_session_paths?: (id: string, paths: string[]) => Promise<string[]>
  get_session?: (id: string) => Promise<AnyWorkspaceSession | null>
  save_session?: (id: string, session: AnyWorkspaceSession) => Promise<void>
  finish_close: () => Promise<void>
}

export type BulkCloseState = {
  paths: string[]
  error: string
  busy: boolean
  cancelable: boolean
}

export type MovePromptState = {
  paths: string[]
  error: string
  busy: boolean
}

export type DeletePromptState = {
  path: string
  isDirectory: boolean
  mode: SupportedDeletionMode
  dirtyPaths: string[]
  busy: boolean
}

// Re-export commonly paired types for convenience.
export type {
  DocumentInfo,
  EditorLocation,
  EditorPreferences,
  InterfaceFont,
  FlatOutlineHeading,
  IndexStatus,
  LinkResult,
}

declare global {
  interface Window {
    pywebview?: { api?: TreeApi; state: EventTarget }
  }
}
