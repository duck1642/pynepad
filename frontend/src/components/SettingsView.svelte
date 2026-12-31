<script lang="ts">
  import type { HighlightColor } from '../editor/highlightSyntax'
  import { onMount, untrack } from 'svelte'
  import SettingsList from './SettingsList.svelte'
  import type { InterfaceFont } from '../sharedTypes'
  import Icon from './Icon.svelte'
  import PreviousRecovery from './PreviousRecovery.svelte'
  import PopupMenu from './PopupMenu.svelte'
  import {
    SHORTCUT_DEFINITIONS,
    formatShortcutDisplay,
    isValidCustomShortcut,
    resolveShortcuts,
    shortcutFromEvent,
    type ShortcutActionId,
  } from '../app/shortcuts'
  import {
    DEFAULT_PALETTE_PREFIXES,
    PALETTE_MODE_DEFINITIONS,
    PALETTE_PREFIX_MODES,
    buildPalettePrefixOverrides,
    isValidPalettePrefixChar,
    resolvePalettePrefixes,
    validatePalettePrefixDraft,
    type PalettePrefixMode,
  } from '../app/paletteModes'
  import type {
    AppearanceFonts,
    AppearanceFontSizes,
    AppearanceFontWeights,
    AppearancePatch,
    AppearanceView,
    DeletionMode,
    EditorPreferences,
    FrontmatterFontRole,
    LinkUpdateScope,
    MarkdownAppearance,
    MarkdownColorRole,
    NoteMode,
    SupportedDeletionMode,
    ThemeId,
  } from '../sharedTypes'

  type Scope = 'workspace' | 'application'

  let {
    active,
    workspaceId,
    workspaces,
    selectedWorkspace,
    previousWorkspacePath,
    workspaceListBusy,
    onManageWorkspace,
    appearance,
    appearanceSaving,
    editorPreferences,
    editorPreferencesLoaded,
    interfaceFont, interfaceFontSaving, onSetInterfaceFont,
    tabSize = 4,
    graphFps = 60,
    graphFpsSaving = false,
    graphFpsMessage = '',
    selectionToolbar = { mode: 'off', delay: 500 },
    selectionToolbarSaving = false,
    selectionToolbarMessage = '',
    highlightColors = [],
    highlightColorsSaving = false,
    highlightColorsMessage = '',
    tabSizeSaving = false,
    tabSizeMessage = '',
    debugEnabled,
    debugSaving,
    debugMessage,
    shortcutOverrides = {},
    shortcutsSaving = false,
    shortcutsMessage = '',
    palettePrefixOverrides = {},
    palettePrefixesSaving = false,
    palettePrefixesMessage = '',
    palettePrefixesError = false,
    editorPreferenceSaving,
    settingsMessage,
    creationFolderInput = $bindable(),
    attachmentFolderInput = $bindable(),
    folderSettingsMessage,
    attachmentFolder = '.attachments',
    attachmentFolderSaving = false,
    attachmentFolderMessage = '',
    defaultNoteMode,
    defaultNoteModeSaving,
    defaultNoteModeError,
    templatesFolder = null,
    templateDateFormat = 'YYYY-MM-DD',
    templateTimeFormat = 'HH:mm',
    templateSettingsSaving = false,
    templateSettingsMessage = '',
    deletionMode = 'recycle_bin',
    deletionModeSaving = false,
    deletionModeMessage = '',
    automaticLinkUpdate = true,
    automaticLinkUpdateSaving = false,
    linkUpdateScope = 'skip_hidden',
    linkUpdateScopeSaving = false,
    linkUpdateMessage = '',
    blockedExtensions,
    blockedMessage,
    blockedSaving,
    ready,
    connectionMessage,
    onSetAppearance,
    onSetEditorPreference,
    onSetTabSize,
    onSetGraphFps,
    onSetSelectionToolbar,
    onSetHighlightColors,
    onSaveCreationFolder,
    onSaveAttachmentFolder,
    onSetDefaultNoteMode,
    onSaveTemplateSettings,
    onSetDeletionMode,
    onSetAutomaticLinkUpdate,
    onSetLinkUpdateScope,
    onUpdateBlockedExtensions,
    onPing,
    onSetDebug,
    onSetShortcuts,
    onSetPalettePrefixes,
  }: {
    active: boolean
    workspaceId: string | null
    workspaces: string[]
    selectedWorkspace: string | null
    previousWorkspacePath: string
    workspaceListBusy: boolean
    onManageWorkspace: (action: 'add' | 'remove' | 'relocate', path?: string) => void | Promise<void>
    appearance: AppearanceView
    appearanceSaving: boolean
    editorPreferences: EditorPreferences
    editorPreferencesLoaded: boolean
    interfaceFont: InterfaceFont
    interfaceFontSaving: boolean
    onSetInterfaceFont: (patch: Partial<InterfaceFont>) => Promise<void>
    tabSize?: number
    graphFps?: number
    graphFpsSaving?: boolean
    graphFpsMessage?: string
    selectionToolbar?: { mode: 'off' | 'auto' | 'context'; delay: number }
    selectionToolbarSaving?: boolean
    selectionToolbarMessage?: string
    highlightColors?: HighlightColor[]
    highlightColorsSaving?: boolean
    highlightColorsMessage?: string
    tabSizeSaving?: boolean
    tabSizeMessage?: string
    debugEnabled: boolean
    debugSaving: boolean
    debugMessage: string
    shortcutOverrides?: Record<string, string>
    shortcutsSaving?: boolean
    shortcutsMessage?: string
    palettePrefixOverrides?: Record<string, string>
    palettePrefixesSaving?: boolean
    palettePrefixesMessage?: string
    palettePrefixesError?: boolean
    editorPreferenceSaving: Partial<Record<keyof EditorPreferences, boolean>>
    settingsMessage: string
    creationFolderInput: string
    attachmentFolderInput: string
    folderSettingsMessage: string
    attachmentFolder?: string
    attachmentFolderSaving?: boolean
    attachmentFolderMessage?: string
    defaultNoteMode: NoteMode
    defaultNoteModeSaving: boolean
    defaultNoteModeError: string
    templatesFolder?: string | null
    templateDateFormat?: string
    templateTimeFormat?: string
    templateSettingsSaving?: boolean
    templateSettingsMessage?: string
    deletionMode?: DeletionMode
    deletionModeSaving?: boolean
    deletionModeMessage?: string
    automaticLinkUpdate?: boolean
    automaticLinkUpdateSaving?: boolean
    linkUpdateScope?: LinkUpdateScope
    linkUpdateScopeSaving?: boolean
    linkUpdateMessage?: string
    blockedExtensions: string
    blockedMessage: string
    blockedSaving: boolean
    ready: boolean
    connectionMessage: string
    onSetAppearance: (patch: AppearancePatch) => void | Promise<void>
    onSetEditorPreference: (key: keyof EditorPreferences, input: HTMLInputElement) => void | Promise<void>
    onSetTabSize?: (size: number) => void | Promise<void>
    onSetGraphFps?: (fps: number) => void | Promise<void>
    onSetSelectionToolbar?: (value: { mode: 'off' | 'auto' | 'context'; delay: number }) => void | Promise<void>
    onSetHighlightColors?: (colors: HighlightColor[]) => void | Promise<void>
    onSaveCreationFolder: () => void | Promise<void>
    onSaveAttachmentFolder?: (folder?: string) => void | Promise<void>
    onSetDefaultNoteMode: (mode: NoteMode) => void | Promise<void>
    onSaveTemplateSettings?: (folder: string, dateFormat: string, timeFormat: string) => void | Promise<void>
    onSetDeletionMode?: (mode: SupportedDeletionMode) => void | Promise<void>
    onSetAutomaticLinkUpdate?: (enabled: boolean) => void | Promise<void>
    onSetLinkUpdateScope?: (scope: LinkUpdateScope) => void | Promise<void>
    onUpdateBlockedExtensions: (transform: (current: string[]) => string[]) => Promise<boolean>
    onPing: () => void | Promise<void>
    onSetDebug: (input: HTMLInputElement) => void | Promise<void>
    onSetShortcuts?: (shortcuts: Record<string, string>) => void | Promise<void>
    onSetPalettePrefixes?: (prefixes: Record<string, string>) => void | Promise<void>
  } = $props()

  const builtInThemes: { value: ThemeId; label: string }[] = [
    { value: 'warm-charcoal', label: 'Warm Charcoal' },
    { value: 'warm-paper', label: 'Warm Paper' },
    { value: 'sage-dark', label: 'Sage Dark' },
    { value: 'sage-light', label: 'Sage Light' },
  ]
  let themeOptions = $derived([
    ...builtInThemes,
    ...Object.keys(appearance.custom_themes).map(value => ({ value, label: value })),
  ])
  type FontPreset = { id: string; label: string; stack: string[]; matches?: string[] }
  const uiFontPresets: FontPreset[] = [
    { id: 'system', label: 'System UI', stack: ['Segoe UI', 'system-ui', '-apple-system', 'sans-serif'], matches: ['system-ui', 'Segoe UI'] },
    { id: 'inter', label: 'Inter', stack: ['Inter', 'Segoe UI', 'system-ui', 'sans-serif'], matches: ['Inter'] },
    { id: 'humanist', label: 'Humanist Sans', stack: ['Calibri', 'Trebuchet MS', 'Segoe UI', 'sans-serif'], matches: ['Calibri'] },
  ]
  const bodyFontPresets: FontPreset[] = [
    { id: 'palatino', label: 'Palatino (Serif)', stack: ['Palatino Linotype', 'Book Antiqua', 'Georgia', 'serif'], matches: ['serif', 'Palatino Linotype'] },
    { id: 'georgia', label: 'Georgia (Serif)', stack: ['Georgia', 'Cambria', 'Times New Roman', 'serif'], matches: ['Georgia'] },
    { id: 'sans', label: 'System Sans', stack: ['Segoe UI', 'system-ui', '-apple-system', 'sans-serif'], matches: ['Segoe UI', 'system-ui'] },
    { id: 'mono', label: 'Monospace', stack: ['Cascadia Code', 'Consolas', 'Courier New', 'monospace'], matches: ['Cascadia Code', 'monospace'] },
  ]
  const monoFontPresets: FontPreset[] = [
    { id: 'cascadia', label: 'Cascadia / Consolas', stack: ['Cascadia Code', 'Consolas', 'Courier New', 'monospace'], matches: ['monospace', 'Cascadia Code', 'Consolas'] },
    { id: 'jetbrains', label: 'JetBrains / Fira Mono', stack: ['JetBrains Mono', 'Fira Code', 'Cascadia Code', 'Consolas', 'monospace'], matches: ['JetBrains Mono', 'Fira Code'] },
    { id: 'courier', label: 'Courier', stack: ['Courier New', 'Consolas', 'monospace'], matches: ['Courier New'] },
  ]
  const fontWeightOptions: { value: number; label: string }[] = [
    { value: 300, label: 'Light' },
    { value: 400, label: 'Regular' },
    { value: 500, label: 'Medium' },
    { value: 600, label: 'Semibold' },
  ]
  const markdownFontWeightOptions: { value: number; label: string }[] = [
    ...fontWeightOptions,
    { value: 700, label: 'Bold' },
    { value: 800, label: 'Extra Bold' },
  ]
  const colorTokens: { id: string; label: string; cssVar: string; role: string }[] = [
    { id: 'bg-app', label: 'Canvas', cssVar: '--bg-app', role: 'Outer backdrop' },
    { id: 'bg-panel', label: 'Panels', cssVar: '--bg-panel', role: 'Sidebars & bars' },
    { id: 'bg-paper', label: 'Paper', cssVar: '--bg-paper', role: 'Note surface' },
    { id: 'ink', label: 'Text', cssVar: '--ink', role: 'Primary ink' },
    { id: 'accent', label: 'Accent', cssVar: '--accent', role: 'Active & focus' },
    { id: 'link', label: 'Links', cssVar: '--link', role: 'Note & web links' },
    { id: 'warn', label: 'Warning', cssVar: '--warn', role: 'Unsaved & folders' },
    { id: 'border', label: 'Borders', cssVar: '--border', role: 'Dividers' },
  ]
  const markdownColorRoles: { id: MarkdownColorRole; label: string; role: string }[] = [
    { id: 'h1', label: 'Heading 1', role: '# Document title' },
    { id: 'h2', label: 'Heading 2', role: '## Section heading' },
    { id: 'h3', label: 'Heading 3', role: '### Subsection heading' },
    { id: 'h4', label: 'Heading 4', role: '#### Level 4 heading' },
    { id: 'h5', label: 'Heading 5', role: '##### Level 5 heading' },
    { id: 'h6', label: 'Heading 6', role: '###### Level 6 heading' },
    { id: 'bold', label: 'Bold', role: '**Strong text**' },
    { id: 'italic', label: 'Italic', role: '*Emphasis text*' },
    { id: 'inline_code', label: 'Inline code', role: '`monospace` text color' },
    { id: 'blockquote', label: 'Blockquote', role: '> Quote text color' },
    { id: 'table_border', label: 'Table grid', role: '| Grid & outer border |' },
  ]

  function defaultThemeHex(id: string, role: MarkdownColorRole): string {
    const custom = appearance.custom_themes[id]
    const theme = custom?.base ?? id
    const token = role === 'inline_code' ? 'warn' : role === 'table_border' ? 'bg-chip'
      : ['h4', 'h5', 'blockquote'].includes(role) ? 'ink-muted' : role === 'h6' ? 'ink-faint' : 'ink'
    if (custom?.colors[token]) return custom.colors[token]
    if (theme === 'warm-paper' || theme === 'sage-light') {
      if (role === 'h4' || role === 'h5' || role === 'blockquote') return theme === 'sage-light' ? '#62685f' : '#6d655a'
      if (role === 'h6') return theme === 'sage-light' ? '#898f86' : '#948b7e'
      if (role === 'inline_code') return '#a66321'
      if (role === 'table_border') return theme === 'sage-light' ? '#e6e2d8' : '#e7e0d2'
      return theme === 'sage-light' ? '#222521' : '#26221c'
    }
    if (theme === 'sage-dark') {
      if (role === 'h4' || role === 'h5' || role === 'blockquote') return '#a1a59e'
      if (role === 'h6') return '#737870'
      if (role === 'inline_code') return '#d8a25e'
      if (role === 'table_border') return '#303530'
      return '#e5e3dc'
    }
    if (role === 'h4' || role === 'h5' || role === 'blockquote') return '#a89f91'
    if (role === 'h6') return '#7b7367'
    if (role === 'inline_code') return '#d8a05a'
    if (role === 'table_border') return '#35302a'
    return '#eae4d8'
  }

  function activeFontPreset(presets: FontPreset[], stack: string[]): FontPreset | undefined {
    const primary = stack[0] ?? ''
    return presets.find((preset) => preset.stack[0] === primary || preset.matches?.includes(primary))
  }

  function fontDisplayLabel(presets: FontPreset[], stack: string[]): string {
    return activeFontPreset(presets, stack)?.label ?? stack[0] ?? 'Default'
  }

  function updateFont(kind: keyof AppearanceFonts, stack: string[]) {
    void onSetAppearance({ fonts: { ...appearance.fonts, [kind]: [...stack] } })
  }

  function stepFontSize(kind: keyof AppearanceFontSizes, delta: number, min: number, max: number) {
    const next = Math.min(max, Math.max(min, appearance.font_sizes[kind] + delta))
    if (next === appearance.font_sizes[kind]) return
    void onSetAppearance({ font_sizes: { ...appearance.font_sizes, [kind]: next } })
  }

  function weightLabel(weight: number): string {
    return fontWeightOptions.find((option) => option.value === weight)?.label ?? String(weight)
  }

  function updateFontWeight(kind: keyof AppearanceFontWeights, weight: number) {
    if (weight === appearance.font_weights[kind]) return
    void onSetAppearance({ font_weights: { ...appearance.font_weights, [kind]: weight } })
  }

  function headingFontLabel(): string {
    return appearance.markdown.heading_font
      ? fontDisplayLabel(bodyFontPresets, appearance.markdown.heading_font)
      : 'Reading font'
  }

  function markdownWeightLabel(weight: number | null): string {
    if (weight === null) return 'Theme default'
    return markdownFontWeightOptions.find((option) => option.value === weight)?.label ?? String(weight)
  }

  function updateMarkdown(patch: Partial<MarkdownAppearance>) {
    void onSetAppearance({ markdown: { ...appearance.markdown, ...patch } })
  }

  function resetAllMarkdownStyles() {
    void onSetAppearance({
      markdown: {
        heading_font: null,
        heading_weight: null,
        heading_italic: false,
        blockquote_weight: null,
        blockquote_italic: false,
        strike_completed: true,
        link_underline: true,
        table_striped: false,
        frontmatter_font: 'mono',
      },
    })
  }

  function setMarkdownColor(role: MarkdownColorRole, color: string) {
    const normalized = color.trim().toLowerCase()
    if (!/^#[0-9a-f]{6}$/.test(normalized)) return
    const nextThemeColors = { ...(appearance.theme_overrides[appearance.theme] ?? {}), [role]: normalized }
    void onSetAppearance({
      theme_overrides: { ...appearance.theme_overrides, [appearance.theme]: nextThemeColors },
    })
  }

  function resetMarkdownColor(role: MarkdownColorRole) {
    const currentThemeColors = appearance.theme_overrides[appearance.theme]
    if (!currentThemeColors || !(role in currentThemeColors)) return
    const nextThemeColors = { ...currentThemeColors }
    delete nextThemeColors[role]
    const nextOverrides = { ...appearance.theme_overrides }
    if (Object.keys(nextThemeColors).length > 0) nextOverrides[appearance.theme] = nextThemeColors
    else delete nextOverrides[appearance.theme]
    void onSetAppearance({ theme_overrides: nextOverrides })
  }

  function resetAllMarkdownColorsForTheme() {
    const currentThemeColors = appearance.theme_overrides[appearance.theme]
    if (!currentThemeColors) return
    const nextThemeColors = { ...currentThemeColors }
    for (const role of markdownColorRoles) delete nextThemeColors[role.id]
    const nextOverrides = { ...appearance.theme_overrides }
    if (Object.keys(nextThemeColors).length > 0) nextOverrides[appearance.theme] = nextThemeColors
    else delete nextOverrides[appearance.theme]
    void onSetAppearance({ theme_overrides: nextOverrides })
  }

  let scope = $state<Scope>('workspace')
  let activeGroupId = $state('appearance')
  let scrollEl = $state<HTMLDivElement | null>(null)
  let searchInputEl = $state<HTMLInputElement | null>(null)
  let query = $state('')

  onMount(() => {
    if (!active) return
    requestAnimationFrame(() => {
      if (active && searchInputEl?.isConnected) searchInputEl.focus()
    })
  })
  let templateFolderDraft = $state(untrack(() => templatesFolder ?? ''))
  let templateDateFormatDraft = $state(untrack(() => templateDateFormat))
  let templateTimeFormatDraft = $state(untrack(() => templateTimeFormat))
  let templateDraftWorkspaceId = $state(untrack(() => workspaceId))
  $effect(() => {
    if (templateDraftWorkspaceId === workspaceId) return
    templateDraftWorkspaceId = workspaceId
    templateFolderDraft = templatesFolder ?? ''
    templateDateFormatDraft = templateDateFormat
    templateTimeFormatDraft = templateTimeFormat
  })
  let interfaceDisabled = $derived(!editorPreferencesLoaded || interfaceFontSaving)
  let uiFontMenuOpen = $state(false)
  let themeMenuOpen = $state(false)
  let selectionModeMenuOpen = $state(false)
  let selectionDelayMenuOpen = $state(false)
  let defaultHighlightMenuOpen = $state(false)
  let bodyFontMenuOpen = $state(false)
  let monoFontMenuOpen = $state(false)
  let uiWeightMenuOpen = $state(false)
  let bodyWeightMenuOpen = $state(false)
  let monoWeightMenuOpen = $state(false)
  let headingFontMenuOpen = $state(false)
  let headingWeightMenuOpen = $state(false)
  let blockquoteWeightMenuOpen = $state(false)
  let frontmatterFontMenuOpen = $state(false)
  const frontmatterFontOptions: { value: FrontmatterFontRole; label: string }[] = [
    { value: 'ui', label: 'Interface font' },
    { value: 'body', label: 'Reading font' },
    { value: 'mono', label: 'Editor font' },
  ]
  let frontmatterFontLabel = $derived(
    frontmatterFontOptions.find((option) => option.value === appearance.markdown.frontmatter_font)?.label ?? 'Editor font',
  )
  let appearanceDisabled = $derived(!workspaceId || appearanceSaving)
  let currentThemeLabel = $derived(themeOptions.find((option) => option.value === appearance.theme)?.label ?? appearance.theme)
  let activeThemeOverrides = $derived(appearance.theme_overrides[appearance.theme] ?? {})
  let hasThemeColorOverrides = $derived(markdownColorRoles.some((role) => Boolean(activeThemeOverrides[role.id])))
  let hasMarkdownStyleOverrides = $derived(
    appearance.markdown.heading_font !== null
    || appearance.markdown.heading_weight !== null
    || appearance.markdown.heading_italic
    || appearance.markdown.blockquote_weight !== null
    || appearance.markdown.blockquote_italic
    || !appearance.markdown.strike_completed
    || !appearance.markdown.link_underline
    || appearance.markdown.table_striped
    || appearance.markdown.frontmatter_font !== 'mono',
  )
  let blockedList = $derived(blockedExtensions.split(/[\s,]+/).map((item) => item.trim()).filter(Boolean))
  let normalizedQuery = $derived(query.trim().toLowerCase())
  let searching = $derived(normalizedQuery.length > 0)

  function saveExtension(value: string, previous?: string) {
    const tokens = value.toLowerCase().split(/[\s,]+/).filter(Boolean)
    const extensions = tokens.map(token => token.startsWith('.') ? token : '.' + token)
    if (!extensions.length) return Promise.resolve(false)
    return onUpdateBlockedExtensions(current => {
      const next = previous ? current.flatMap(item => item === previous ? extensions : [item]) : [...current, ...extensions]
      return [...new Set(next)]
    })
  }

  function matches(...terms: string[]): boolean {
    if (!normalizedQuery) return true
    return terms.some((term) => term.toLowerCase().includes(normalizedQuery))
  }

  let showTheme = $derived(matches('theme', 'warm charcoal', 'warm paper', 'sage dark', 'sage light', 'color', 'palette', 'appearance'))
  let showAppearanceGroup = $derived((searching || scope === 'workspace') && showTheme)

  const deletionModeOptions: { value: SupportedDeletionMode; label: string }[] = [
    { value: 'recycle_bin', label: 'System recycle bin' },
    { value: 'permanent', label: 'Permanently delete' },
  ]
  let deletionModeMenuOpen = $state(false)
  const linkUpdateScopeOptions: { value: LinkUpdateScope; label: string }[] = [
    { value: 'skip_hidden', label: 'Skip hidden notes' },
    { value: 'include_hidden', label: 'Include hidden notes' },
  ]
  let linkUpdateScopeMenuOpen = $state(false)
  let linkUpdateScopeLabel = $derived(
    linkUpdateScopeOptions.find((option) => option.value === linkUpdateScope)?.label ?? 'Skip hidden notes',
  )
  let deletionModeLabel = $derived(
    deletionMode === 'permanent'
      ? 'Permanently delete'
      : deletionMode === 'custom_folder'
        ? 'Custom folder (unsupported)'
        : 'System recycle bin',
  )

  let showNewItemsFolder = $derived(matches('new items folder', 'workspace files', 'default folder', 'create', 'root'))
  let showAttachmentFolder = $derived(matches('attachment folder', 'attachments', 'images', 'paste image', 'workspace files'))
  let showTemplateSettings = $derived(matches('templates', 'template folder', 'template files', 'date format', 'time format', 'workspace files'))
  let showDeletionMode = $derived(matches('deletion mode', 'delete', 'recycle bin', 'trash', 'permanent', 'workspace files'))
  const noteModeLabels: Record<NoteMode, string> = { live: 'Live', source: 'Source', read: 'Read' }
  const noteModes: NoteMode[] = ['live', 'source', 'read']
  let noteModeMenuOpen = $state(false)
  let showDefaultNoteMode = $derived(matches('default markdown note mode', 'live preview', 'source', 'read mode', 'workspace files'))
  let showAutomaticLinkUpdate = $derived(matches('automatic link update', 'markdown links', 'rename', 'move', 'rewrite', 'workspace files'))
  let showLinkUpdateScope = $derived(matches('link update scope', 'hidden notes', 'skip hidden', 'include hidden', 'markdown links', 'workspace files'))
  let showWorkspaceFilesGroup = $derived((searching || scope === 'workspace') && (showNewItemsFolder || showAttachmentFolder || showTemplateSettings || showDeletionMode || showDefaultNoteMode || showAutomaticLinkUpdate || showLinkUpdateScope))

  let showUiFont = $derived(matches('interface font', 'ui font', 'typography', 'font', 'size', 'weight', 'sans'))
  let showInterfaceGroup = $derived((searching || scope === 'application') && showUiFont)
  let showBodyFont = $derived(matches('reading font', 'body font', 'typography', 'font', 'size', 'weight', 'serif', 'palatino', 'georgia'))
  let showMonoFont = $derived(matches('editor font', 'code font', 'monospace', 'typography', 'font', 'size', 'weight', 'cascadia', 'jetbrains'))
  let showTypographyGroup = $derived((searching || scope === 'workspace') && (showBodyFont || showMonoFont))

  let showMarkdownStyles = $derived(matches('markdown', 'strike through completed tasks', 'checkbox', 'heading', 'header', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'bold', 'italic', 'inline code', 'blockquote', 'quote', 'table', 'grid', 'zebra', 'stripe', 'frontmatter', 'color', 'weight'))
  let showMarkdownStylesGroup = $derived((searching || scope === 'workspace') && showMarkdownStyles)

  let showThemeColors = $derived(matches('theme colors', 'color overrides', 'colors', 'accent', 'paper', 'canvas', 'palette', 'swatch'))
  let showThemeColorsGroup = $derived((searching || scope === 'workspace') && showThemeColors)

  let showExclusions = $derived(matches('exclusions', 'excluded files', 'excluded folders', 'hide', 'ignore', 'index'))
  let showExclusionsGroup = $derived((searching || scope === 'workspace') && showExclusions)

  let showAutosave = $derived(matches('autosave', 'save changes automatically', 'editor'))
  let showAutoReload = $derived(matches('auto-reload', 'reload notes', 'disk version', 'editor'))
  let showFindReplace = $derived(matches('replace in find', 'ctrl+f', 'search', 'editor'))
  let showReloadNotice = $derived(matches('reload notice', 'notice', 'externally', 'editor'))
  let showTabSize = $derived(matches('tab size', 'indent', 'spaces', 'tab', 'editor'))
  let showGraphFps = $derived(matches('graph', 'frame rate', 'fps', 'refresh rate', 'animation', 'graph view', '30', '60', '120', '144'))
  let showGraphGroup = $derived((searching || scope === 'application') && showGraphFps)
  let graphFpsDraft = $state(untrack(() => graphFps))
  $effect(() => {
    graphFpsDraft = graphFps
  })
  let showSelectionToolbar = $derived(matches('selection toolbar', 'formatting', 'highlight', 'editor'))
  let showHighlightColors = $derived(matches('default highlight color', 'archive', 'restore', 'highlight colors', 'highlight', 'color', 'selection', 'editor'))
  let showEditorGroup = $derived((searching || scope === 'application') && (showAutosave || showAutoReload || showReloadNotice || showFindReplace || showTabSize || showSelectionToolbar || showHighlightColors))
  let newHighlightName = $state('')
  let newHighlightHex = $state('#e08f6a')
  let highlightColorError = $state('')

  function addHighlightColor(event: SubmitEvent) {
    event.preventDefault()
    highlightColorError = ''
    const id = newHighlightName.trim().toLowerCase()
    const hex = newHighlightHex.trim().toLowerCase()
    if (!/^[a-z0-9_-]{1,32}$/.test(id)) {
      highlightColorError = 'Use 1-32 lowercase letters, numbers, "-" or "_".'
      return
    }
    if (id === 'default') {
      highlightColorError = 'This name is reserved for plain highlights.'
      return
    }
    if (archivedColors.some(c => c.id === id || c.hex === hex)) {
      highlightColorError = 'This name or color is archived. Restore it below.'
      return
    }
    if (highlightColors.some((c) => c.id.toLowerCase() === id)) {
      highlightColorError = `Name "${id}" already exists.`
      return
    }
    if (highlightColors.some((c) => c.hex.toLowerCase() === hex)) {
      const owner = highlightColors.find((c) => c.hex.toLowerCase() === hex)
      highlightColorError = `Color ${hex} is already used by "${owner?.id ?? ''}".`
      return
    }
    newHighlightName = ''
    void onSetHighlightColors?.([...highlightColors, { id, hex }])
  }

  let archivedColors = $derived(highlightColors.filter(c => c.archived))
  let activeColors = $derived(highlightColors.filter(c => !c.archived))
  let defaultColor = $derived(activeColors.find(c => c.is_default))

  function archiveColor(id: string, archived: boolean) {
    highlightColorError = ''
    void onSetHighlightColors?.(highlightColors.map(c => c.id === id && !c.is_default ? { ...c, archived } : c))
  }

  function setDefaultColor(id: string) {
    highlightColorError = ''
    void onSetHighlightColors?.(highlightColors.map(c => ({ ...c, is_default: c.id === id })))
  }

  let recordingShortcutId = $state<ShortcutActionId | null>(null)
  let shortcutConflict = $state('')
  let effectiveShortcuts = $derived(resolveShortcuts(shortcutOverrides))
  let visibleShortcuts = $derived.by(() => {
    const q = normalizedQuery
    if (!q) return SHORTCUT_DEFINITIONS
    return SHORTCUT_DEFINITIONS.filter((def) => {
      const binding = effectiveShortcuts[def.id]
      return [
        def.label,
        def.description,
        binding,
        formatShortcutDisplay(binding),
        'keyboard',
        'shortcuts',
        'keybindings',
      ].some((term) => term.toLowerCase().includes(q))
    })
  })
  let showShortcutsGroup = $derived((searching || scope === 'application') && visibleShortcuts.length > 0)

  function startRecordingShortcut(id: ShortcutActionId) {
    if (shortcutsSaving) return
    recordingShortcutId = id
    shortcutConflict = ''
  }

  function handleShortcutKeydown(event: KeyboardEvent, def: (typeof SHORTCUT_DEFINITIONS)[number]) {
    if (recordingShortcutId !== def.id) return
    event.preventDefault()
    event.stopPropagation()
    if (event.key === 'Escape' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
      recordingShortcutId = null
      shortcutConflict = ''
      return
    }
    if ((event.key === 'Backspace' || event.key === 'Delete') && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
      const next = { ...shortcutOverrides, [def.id]: '' }
      recordingShortcutId = null
      shortcutConflict = ''
      void onSetShortcuts?.(next)
      return
    }
    const combo = shortcutFromEvent(event)
    if (!combo) return
    if (!isValidCustomShortcut(combo)) {
      shortcutConflict = 'Include Ctrl, Alt, or a function key (F1-F12).'
      return
    }
    const conflict = SHORTCUT_DEFINITIONS.find((other) => other.id !== def.id && effectiveShortcuts[other.id] === combo)
    if (conflict) {
      shortcutConflict = `${formatShortcutDisplay(combo)} is already assigned to ${conflict.label}.`
      return
    }
    const next = { ...shortcutOverrides }
    if (combo === def.defaultBinding) {
      delete next[def.id]
    } else {
      next[def.id] = combo
    }
    recordingShortcutId = null
    shortcutConflict = ''
    void onSetShortcuts?.(next)
  }

  function resetShortcut(id: ShortcutActionId) {
    if (!Object.prototype.hasOwnProperty.call(shortcutOverrides, id)) return
    const next = { ...shortcutOverrides }
    delete next[id]
    shortcutConflict = ''
    recordingShortcutId = null
    void onSetShortcuts?.(next)
  }

  function resetAllShortcuts() {
    shortcutConflict = ''
    recordingShortcutId = null
    void onSetShortcuts?.({})
  }

  let effectivePalettePrefixes = $derived(resolvePalettePrefixes(palettePrefixOverrides))
  let prefixDraft = $state<Record<PalettePrefixMode, string>>({ ...DEFAULT_PALETTE_PREFIXES })
  $effect(() => {
    prefixDraft = resolvePalettePrefixes(palettePrefixOverrides)
  })
  let prefixValidationError = $derived(validatePalettePrefixDraft(prefixDraft))
  let hasPrefixDraftChanges = $derived(
    PALETTE_PREFIX_MODES.some((mode) => (prefixDraft[mode] ?? '') !== effectivePalettePrefixes[mode]),
  )
  let hasSavedPrefixOverrides = $derived(Object.keys(palettePrefixOverrides).length > 0)
  let visiblePrefixModes = $derived.by(() => {
    const q = normalizedQuery
    if (!q) return PALETTE_MODE_DEFINITIONS
    return PALETTE_MODE_DEFINITIONS.filter((def) => [
      def.label,
      def.description,
      def.defaultPrefix,
      prefixDraft[def.id] ?? '',
      effectivePalettePrefixes[def.id],
      'search',
      'prefix',
      'prefixes',
      'command palette',
    ].some((term) => term.toLowerCase().includes(q)))
  })
  let showSearchPrefixesGroup = $derived((searching || scope === 'application') && visiblePrefixModes.length > 0)

  let duplicatePrefixChars = $derived.by(() => {
    const counts = new Map<string, number>()
    for (const mode of PALETTE_PREFIX_MODES) {
      const value = prefixDraft[mode] ?? ''
      if (value) counts.set(value, (counts.get(value) ?? 0) + 1)
    }
    const dups = new Set<string>()
    for (const [ch, count] of counts) {
      if (count > 1) dups.add(ch)
    }
    return dups
  })

  function updatePrefixDraft(mode: PalettePrefixMode, input: HTMLInputElement) {
    const chars = Array.from(input.value)
    const next = chars.length > 0 ? chars[chars.length - 1] : ''
    if (input.value !== next) input.value = next
    prefixDraft = { ...prefixDraft, [mode]: next }
  }

  function resetPrefixDraftRow(mode: PalettePrefixMode) {
    const def = PALETTE_MODE_DEFINITIONS.find((item) => item.id === mode)
    if (!def) return
    prefixDraft = { ...prefixDraft, [mode]: def.defaultPrefix }
  }

  function savePrefixDraft() {
    if (palettePrefixesSaving || prefixValidationError || !hasPrefixDraftChanges) return
    void onSetPalettePrefixes?.(buildPalettePrefixOverrides(prefixDraft))
  }

  function resetAllPrefixes() {
    if (palettePrefixesSaving || (!hasSavedPrefixOverrides && !hasPrefixDraftChanges)) return
    if (!hasSavedPrefixOverrides) {
      prefixDraft = { ...DEFAULT_PALETTE_PREFIXES }
      return
    }
    void onSetPalettePrefixes?.({})
  }

  let showBlocked = $derived(matches('blocked file types', 'blocked extensions', 'file access', 'extensions', 'exe', 'bat'))
  let showFileAccessGroup = $derived((searching || scope === 'application') && showBlocked)

  let showConnection = $derived(matches('connection', 'backend', 'ping', 'status', 'debug', 'developer tools'))
  let showConnectionGroup = $derived((searching || scope === 'application') && showConnection)
  let showWorkspaces = $derived((searching || scope === 'application') && matches('workspaces', 'workspace list', 'add', 'remove', 'relocate', 'change path', 'folder', 'previous location', 'recover', 'draft', 'local history'))

  let hasAnyMatch = $derived(
    showInterfaceGroup || showAppearanceGroup || showMarkdownStylesGroup || showThemeColorsGroup || showTypographyGroup || showWorkspaceFilesGroup || showExclusionsGroup || showEditorGroup || showGraphGroup || showShortcutsGroup || showSearchPrefixesGroup || showFileAccessGroup || showConnectionGroup || showWorkspaces,
  )

  type TocEntry = { id: string; label: string; scope: Scope; count: number; visible: boolean; level: 0 | 1 }
  let tocEntries = $derived.by<TocEntry[]>(() => {
    const entries: TocEntry[] = [
      { id: 'appearance', label: 'Appearance', scope: 'workspace', count: showTheme ? 1 : 0, visible: showAppearanceGroup, level: 0 },
      { id: 'typography', label: 'Typography', scope: 'workspace', count: (showBodyFont ? 1 : 0) + (showMonoFont ? 1 : 0), visible: showTypographyGroup, level: 1 },
      { id: 'markdown-styles', label: 'Markdown styles', scope: 'workspace', count: showMarkdownStyles ? 6 : 0, visible: showMarkdownStylesGroup, level: 1 },
      { id: 'theme-colors', label: 'Theme colors', scope: 'workspace', count: showThemeColors ? 1 : 0, visible: showThemeColorsGroup, level: 1 },
      { id: 'workspace-files', label: 'Workspace files', scope: 'workspace', count: (showNewItemsFolder ? 1 : 0) + (showAttachmentFolder ? 1 : 0) + (showTemplateSettings ? 1 : 0) + (showDefaultNoteMode ? 1 : 0) + (showDeletionMode ? 1 : 0) + (showAutomaticLinkUpdate ? 1 : 0) + (showLinkUpdateScope ? 1 : 0), visible: showWorkspaceFilesGroup, level: 0 },
      { id: 'exclusions', label: 'Exclusions', scope: 'workspace', count: showExclusions ? 2 : 0, visible: showExclusionsGroup, level: 1 },
      { id: 'interface', label: 'Interface', scope: 'application', count: 1, visible: showInterfaceGroup, level: 0 },
      { id: 'workspaces', label: 'Workspaces', scope: 'application', count: showWorkspaces ? 1 : 0, visible: showWorkspaces, level: 0 },
      { id: 'editor', label: 'Editor', scope: 'application', count: (showAutosave ? 1 : 0) + (showAutoReload ? 1 : 0) + (showReloadNotice ? 1 : 0) + (showFindReplace ? 1 : 0) + (showSelectionToolbar ? 1 : 0) + (showHighlightColors ? 1 : 0) + (showTabSize ? 1 : 0), visible: showEditorGroup, level: 0 },
      { id: 'graph', label: 'Graph', scope: 'application', count: showGraphFps ? 1 : 0, visible: showGraphGroup, level: 0 },
      { id: 'shortcuts', label: 'Keyboard shortcuts', scope: 'application', count: visibleShortcuts.length, visible: showShortcutsGroup, level: 0 },
      { id: 'search-prefixes', label: 'Search prefixes', scope: 'application', count: visiblePrefixModes.length, visible: showSearchPrefixesGroup, level: 0 },
      { id: 'file-access', label: 'Blocked file types', scope: 'application', count: showBlocked ? 1 : 0, visible: showFileAccessGroup, level: 0 },
      { id: 'connection', label: 'Connection', scope: 'application', count: showConnection ? 2 : 0, visible: showConnectionGroup, level: 0 },
    ]
    return entries.filter((entry) => entry.visible)
  })

  let matchedSettingCount = $derived(tocEntries.reduce((sum, entry) => sum + entry.count, 0))

  let modTheme = $derived(appearance.theme !== 'warm-charcoal')
  let modUiFont = $derived(
    activeFontPreset(uiFontPresets, interfaceFont.family)?.id !== 'system'
    || interfaceFont.weight !== 400
    || interfaceFont.size !== 13,
  )
  let modBodyFont = $derived(
    activeFontPreset(bodyFontPresets, appearance.fonts.body)?.id !== 'palatino'
    || appearance.font_weights.body !== 400
    || appearance.font_sizes.body !== 16,
  )
  let modMonoFont = $derived(
    activeFontPreset(monoFontPresets, appearance.fonts.monospace)?.id !== 'cascadia'
    || appearance.font_weights.monospace !== 400
    || appearance.font_sizes.monospace !== 14,
  )
  let modHeadings = $derived(
    appearance.markdown.heading_font !== null
    || appearance.markdown.heading_weight !== null
    || appearance.markdown.heading_italic,
  )
  let modBlockquotes = $derived(
    appearance.markdown.blockquote_weight !== null
    || appearance.markdown.blockquote_italic,
  )
  let modTables = $derived(appearance.markdown.table_striped)
  let modFrontmatterFont = $derived(appearance.markdown.frontmatter_font !== 'mono')
  let modCreationFolder = $derived(creationFolderInput.trim() !== '' && creationFolderInput.trim() !== '.')
  let modDefaultNoteMode = $derived(defaultNoteMode !== 'live')
  let modDeletionMode = $derived(deletionMode !== 'recycle_bin')
  let modAutomaticLinkUpdate = $derived(!automaticLinkUpdate)
  let modLinkUpdateScope = $derived(linkUpdateScope !== 'skip_hidden')

  let lockedGroupId: string | null = null
  let lockTimer: ReturnType<typeof setTimeout> | null = null

  function clearScrollLock() {
    lockedGroupId = null
    if (lockTimer !== null) {
      clearTimeout(lockTimer)
      lockTimer = null
    }
  }

  function scrollToGroup(groupId: string) {
    activeGroupId = groupId
    if (!scrollEl) return
    const target = scrollEl.querySelector<HTMLElement>(`[data-settings-group="${groupId}"]`)
    if (!target) return
    clearScrollLock()
    const containerRect = scrollEl.getBoundingClientRect()
    const targetRect = target.getBoundingClientRect()
    const top = Math.max(0, scrollEl.scrollTop + (targetRect.top - containerRect.top))
    const maxTop = Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight)
    const clampedTop = Math.min(top, maxTop)
    if (Math.abs(scrollEl.scrollTop - clampedTop) <= 1) return
    lockedGroupId = groupId
    lockTimer = setTimeout(() => {
      clearScrollLock()
    }, 450)
    scrollEl.scrollTo({ top: clampedTop, behavior: 'smooth' })
  }

  function switchScope(next: Scope) {
    clearScrollLock()
    scope = next
    query = ''
    activeGroupId = next === 'workspace' ? 'appearance' : 'interface'
    if (scrollEl) scrollEl.scrollTop = 0
  }

  $effect(() => {
    const visible = tocEntries
    if (visible.length > 0 && !visible.some((entry) => entry.id === activeGroupId)) {
      activeGroupId = visible[0].id
    }
  })

  $effect(() => {
    const root = scrollEl
    const isActive = active
    const currentScope = scope
    const currentQuery = query
    const entries = tocEntries
    void currentScope
    void currentQuery
    if (!root || !isActive || entries.length === 0) return

    let rafId: number | null = null
    const getSections = () =>
      Array.from(root.querySelectorAll<HTMLElement>('[data-settings-group]'))
        .filter((el) => Boolean(el.dataset.settingsGroup))

    const syncActiveGroup = () => {
      if (lockedGroupId) return
      const sections = getSections()
      if (sections.length === 0) return
      let nextId = sections[0].dataset.settingsGroup!
      if (root.scrollTop <= 2) {
        nextId = sections[0].dataset.settingsGroup!
      } else if (root.scrollTop + root.clientHeight >= root.scrollHeight - 4) {
        nextId = sections[sections.length - 1].dataset.settingsGroup!
      } else {
        const containerTop = root.getBoundingClientRect().top
        const activationOffset = Math.min(72, root.clientHeight * 0.2)
        for (const section of sections) {
          const id = section.dataset.settingsGroup
          if (!id) continue
          if (section.getBoundingClientRect().top - containerTop <= activationOffset) {
            nextId = id
          } else {
            break
          }
        }
      }
      if (untrack(() => activeGroupId) !== nextId) activeGroupId = nextId
    }

    const scheduleSync = () => {
      if (rafId !== null) return
      rafId = requestAnimationFrame(() => {
        rafId = null
        syncActiveGroup()
      })
    }

    const onScroll = () => {
      if (lockedGroupId) return
      scheduleSync()
    }

    const onScrollEnd = () => {
      clearScrollLock()
    }

    const onManualInput = () => {
      if (lockedGroupId) {
        clearScrollLock()
        scheduleSync()
      }
    }

    syncActiveGroup()

    root.addEventListener('scroll', onScroll, { passive: true })
    root.addEventListener('scrollend', onScrollEnd, { passive: true })
    root.addEventListener('wheel', onManualInput, { passive: true })
    root.addEventListener('touchstart', onManualInput, { passive: true })
    root.addEventListener('keydown', onManualInput, { passive: true })

    const resizeObserver = typeof ResizeObserver === 'function'
      ? new ResizeObserver(() => scheduleSync())
      : null
    if (resizeObserver) {
      resizeObserver.observe(root)
      for (const child of root.children) resizeObserver.observe(child)
    }

    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId)
      root.removeEventListener('scroll', onScroll)
      root.removeEventListener('scrollend', onScrollEnd)
      root.removeEventListener('wheel', onManualInput)
      root.removeEventListener('touchstart', onManualInput)
      root.removeEventListener('keydown', onManualInput)
      resizeObserver?.disconnect()
      clearScrollLock()
    }
  })
</script>

<section class="settings-tab" class:searching class:inactive={!active} aria-label="Settings" aria-hidden={!active} inert={!active}>
  <header class="settings-header">
    <div class="settings-search-wrap">
      <span class="settings-search-icon" aria-hidden="true"><Icon name="search" size={14} /></span>
      <input
        bind:this={searchInputEl}
        class="settings-search"
        type="search"
        aria-label="Filter settings"
        placeholder="Search settings..."
        bind:value={query}
      />
      {#if searching}
        <span class="settings-search-count" aria-live="polite">{matchedSettingCount} {matchedSettingCount === 1 ? 'setting' : 'settings'}</span>
      {/if}
    </div>
    <div class="settings-scope-tabs" role="tablist" aria-label="Settings scope">
      <button
        class="settings-scope-tab"
        class:active={!searching && scope === 'workspace'}
        role="tab"
        aria-selected={!searching && scope === 'workspace'}
        onclick={() => switchScope('workspace')}
      >
        <span>Workspace</span>
      </button>
      <button
        class="settings-scope-tab"
        class:active={!searching && scope === 'application'}
        role="tab"
        aria-selected={!searching && scope === 'application'}
        onclick={() => switchScope('application')}
      >
        <span>Application</span>
      </button>
    </div>
  </header>

  <div class="settings-body">
    <nav class="settings-toc" aria-label="Settings categories">
      {#each tocEntries as entry (entry.id)}
        <button
          type="button"
          class="settings-toc-item"
          class:settings-toc-sub={entry.level === 1}
          class:active={activeGroupId === entry.id}
          aria-current={activeGroupId === entry.id ? 'true' : undefined}
          onclick={() => scrollToGroup(entry.id)}
        >
          <span>{entry.label}</span>
          {#if searching}<span class="settings-toc-count">({entry.count})</span>{/if}
        </button>
      {/each}
    </nav>

    <div class="settings-tab-scroll" bind:this={scrollEl}>
      <div class="settings-stream">
        {#if settingsMessage}<p class="settings-banner settings-banner-alert" role="alert">{settingsMessage}</p>{/if}
        {#if !searching && scope === 'workspace' && !workspaceId}
          <p class="settings-banner">Open a workspace to customize workspace appearance and file settings.</p>
        {/if}

        {#if !hasAnyMatch}
          <p class="settings-empty">No settings match "{query.trim()}".</p>
        {/if}

        {#if showAppearanceGroup}
          <section class="settings-group" data-settings-group="appearance">
            <div class="settings-group-header">
              <h2>Appearance</h2>
              {#if searching}<span class="settings-group-scope">Workspace</span>{/if}
            </div>
            <div class="settings-group-items">
              {#if showTheme}
                <div class="setting-row" class:is-modified={modTheme}>
                  <div class="setting-info">
                    <div class="setting-title"><span class="setting-cat">Appearance:</span><span class="setting-label">Theme</span></div>
                    <span class="setting-desc">Color palette used across panels and editor.</span>
                  </div>
                  <div class="setting-control">
                    <details class="setting-select" bind:open={themeMenuOpen}>
                      <summary aria-label="Theme" aria-disabled={appearanceDisabled} onclick={(event) => { if (appearanceDisabled) event.preventDefault() }}>
                        <span>{themeOptions.find((option) => option.value === appearance.theme)?.label ?? appearance.theme}</span>
                        <Icon name="chevron-down" size={14} />
                      </summary>
                      <PopupMenu class="setting-select-menu" label="Theme">
                        {#each themeOptions as option (option.value)}
                          {@const selected = appearance.theme === option.value}
                          <button type="button" class="popup-menu-item" aria-pressed={selected} disabled={appearanceDisabled} onclick={() => { themeMenuOpen = false; void onSetAppearance({ theme: option.value }) }}>
                            {option.label}{#if selected}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}
                          </button>
                        {/each}
                      </PopupMenu>
                    </details>
                  </div>
                </div>
              {/if}
            </div>
          </section>
        {/if}

        {#if showTypographyGroup}
          <section class="settings-group" data-settings-group="typography">
            <div class="settings-group-header">
              <h2>Typography</h2>
              {#if searching}<span class="settings-group-scope">Workspace</span>{/if}
            </div>
            <div class="settings-group-items">
            {#if showBodyFont}
              <div class="setting-row" class:is-modified={modBodyFont}>
                <div class="setting-info">
                  <div class="setting-title"><span class="setting-cat">Typography:</span><span class="setting-label">Reading font</span></div>
                  <span class="setting-desc">Font family, weight, and size for notes in Live Preview and Read mode.</span>
                </div>
                <div class="setting-control setting-control-wrap">
                  <details class="setting-select" bind:open={bodyFontMenuOpen}>
                    <summary aria-label="Reading font" aria-disabled={appearanceDisabled} onclick={(event) => { if (appearanceDisabled) event.preventDefault() }}>
                      <span>{fontDisplayLabel(bodyFontPresets, appearance.fonts.body)}</span>
                      <Icon name="chevron-down" size={14} />
                    </summary>
                    <PopupMenu class="setting-select-menu" label="Reading font">
                      {#each bodyFontPresets as preset (preset.id)}
                        {@const selected = activeFontPreset(bodyFontPresets, appearance.fonts.body)?.id === preset.id}
                        <button class="popup-menu-item" aria-pressed={selected} disabled={appearanceDisabled} onclick={() => { bodyFontMenuOpen = false; updateFont('body', preset.stack) }}>
                          {preset.label}{#if selected}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}
                        </button>
                      {/each}
                    </PopupMenu>
                  </details>
                  <details class="setting-select setting-select-compact" bind:open={bodyWeightMenuOpen}>
                    <summary aria-label="Reading font weight" aria-disabled={appearanceDisabled} onclick={(event) => { if (appearanceDisabled) event.preventDefault() }}>
                      <span>{weightLabel(appearance.font_weights.body)}</span>
                      <Icon name="chevron-down" size={14} />
                    </summary>
                    <PopupMenu class="setting-select-menu" label="Reading font weight">
                      {#each fontWeightOptions as option (option.value)}
                        <button class="popup-menu-item" aria-pressed={appearance.font_weights.body === option.value} disabled={appearanceDisabled} onclick={() => { bodyWeightMenuOpen = false; updateFontWeight('body', option.value) }}>
                          {option.label}{#if appearance.font_weights.body === option.value}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}
                        </button>
                      {/each}
                    </PopupMenu>
                  </details>
                  <div class="font-size-stepper" role="group" aria-label="Reading font size">
                    <button type="button" aria-label="Decrease reading font size" disabled={appearanceDisabled || appearance.font_sizes.body <= 13} onclick={() => stepFontSize('body', -1, 13, 24)}>−</button>
                    <span>{appearance.font_sizes.body}px</span>
                    <button type="button" aria-label="Increase reading font size" disabled={appearanceDisabled || appearance.font_sizes.body >= 24} onclick={() => stepFontSize('body', 1, 13, 24)}>+</button>
                  </div>
                </div>
              </div>
            {/if}
            {#if showMonoFont}
              <div class="setting-row" class:is-modified={modMonoFont}>
                <div class="setting-info">
                  <div class="setting-title"><span class="setting-cat">Typography:</span><span class="setting-label">Editor &amp; code font</span></div>
                  <span class="setting-desc">Monospace font family, weight, and size for Source mode and code blocks.</span>
                </div>
                <div class="setting-control setting-control-wrap">
                  <details class="setting-select" bind:open={monoFontMenuOpen}>
                    <summary aria-label="Editor and code font" aria-disabled={appearanceDisabled} onclick={(event) => { if (appearanceDisabled) event.preventDefault() }}>
                      <span>{fontDisplayLabel(monoFontPresets, appearance.fonts.monospace)}</span>
                      <Icon name="chevron-down" size={14} />
                    </summary>
                    <PopupMenu class="setting-select-menu" label="Editor and code font">
                      {#each monoFontPresets as preset (preset.id)}
                        {@const selected = activeFontPreset(monoFontPresets, appearance.fonts.monospace)?.id === preset.id}
                        <button class="popup-menu-item" aria-pressed={selected} disabled={appearanceDisabled} onclick={() => { monoFontMenuOpen = false; updateFont('monospace', preset.stack) }}>
                          {preset.label}{#if selected}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}
                        </button>
                      {/each}
                    </PopupMenu>
                  </details>
                  <details class="setting-select setting-select-compact" bind:open={monoWeightMenuOpen}>
                    <summary aria-label="Editor and code font weight" aria-disabled={appearanceDisabled} onclick={(event) => { if (appearanceDisabled) event.preventDefault() }}>
                      <span>{weightLabel(appearance.font_weights.monospace)}</span>
                      <Icon name="chevron-down" size={14} />
                    </summary>
                    <PopupMenu class="setting-select-menu" label="Editor and code font weight">
                      {#each fontWeightOptions as option (option.value)}
                        <button class="popup-menu-item" aria-pressed={appearance.font_weights.monospace === option.value} disabled={appearanceDisabled} onclick={() => { monoWeightMenuOpen = false; updateFontWeight('monospace', option.value) }}>
                          {option.label}{#if appearance.font_weights.monospace === option.value}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}
                        </button>
                      {/each}
                    </PopupMenu>
                  </details>
                  <div class="font-size-stepper" role="group" aria-label="Editor and code font size">
                    <button type="button" aria-label="Decrease editor font size" disabled={appearanceDisabled || appearance.font_sizes.monospace <= 11} onclick={() => stepFontSize('monospace', -1, 11, 22)}>−</button>
                    <span>{appearance.font_sizes.monospace}px</span>
                    <button type="button" aria-label="Increase editor font size" disabled={appearanceDisabled || appearance.font_sizes.monospace >= 22} onclick={() => stepFontSize('monospace', 1, 11, 22)}>+</button>
                  </div>
                </div>
              </div>
            {/if}
          </div>
        </section>
      {/if}

      {#if showMarkdownStylesGroup}
        <section class="settings-group" data-settings-group="markdown-styles">
          <div class="settings-group-header">
            <h2>Markdown styles</h2>
            {#if searching}<span class="settings-group-scope">Workspace</span>{/if}
          </div>
          <div class="settings-group-items">
              {#if !searching}
                <details class="markdown-preview" open>
                  <summary><Icon name="chevron-down" size={14} />Preview</summary>
                  <div class="markdown-sample note-read" role="group" aria-label="Markdown preview">
                    <div>
                      {#each [1,2,3,4,5,6] as level}
                        <svelte:element this={`h${level}`}>Heading {level}</svelte:element>
                      {/each}
                    </div>
                    <div>
                      <p>Read the <span class="sample-link">field notes</span> before <mark class="note-highlight" style:--hl-color={defaultColor?.hex}>sunset</mark>. Save as <code>notes.md</code>.</p>
                      <blockquote>Return to the river in spring.</blockquote>
                      <ul><li><input type="checkbox" checked disabled /> <span class="task-done">Prepare the map</span></li><li><input type="checkbox" disabled /> Pack the camera</li></ul>
                    </div>
                  </div>
                </details>
              {/if}
              <div class="setting-row" class:is-modified={modHeadings}>
                <div class="setting-info">
                  <div class="setting-title"><span class="setting-cat">Markdown:</span><span class="setting-label">Headings (H1–H6)</span></div>
                  <span class="setting-desc">Shared font family, weight, and italic style for all heading levels.</span>
                </div>
                <div class="setting-control setting-control-wrap">
                  <details class="setting-select" bind:open={headingFontMenuOpen}>
                    <summary aria-label="Heading font" aria-disabled={appearanceDisabled} onclick={(event) => { if (appearanceDisabled) event.preventDefault() }}>
                      <span>{headingFontLabel()}</span>
                      <Icon name="chevron-down" size={14} />
                    </summary>
                    <PopupMenu class="setting-select-menu" label="Heading font">
                      <button
                        class="popup-menu-item"
                        aria-pressed={appearance.markdown.heading_font === null}
                        disabled={appearanceDisabled}
                        onclick={() => { headingFontMenuOpen = false; updateMarkdown({ heading_font: null }) }}
                      >
                        Reading font{#if appearance.markdown.heading_font === null}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}
                      </button>
                      {#each bodyFontPresets as preset (preset.id)}
                        {@const selected = appearance.markdown.heading_font !== null && activeFontPreset(bodyFontPresets, appearance.markdown.heading_font)?.id === preset.id}
                        <button
                          class="popup-menu-item"
                          aria-pressed={selected}
                          disabled={appearanceDisabled}
                          onclick={() => { headingFontMenuOpen = false; updateMarkdown({ heading_font: [...preset.stack] }) }}
                        >
                          {preset.label}{#if selected}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}
                        </button>
                      {/each}
                    </PopupMenu>
                  </details>
                  <details class="setting-select setting-select-compact" bind:open={headingWeightMenuOpen}>
                    <summary aria-label="Heading weight" aria-disabled={appearanceDisabled} onclick={(event) => { if (appearanceDisabled) event.preventDefault() }}>
                      <span>{markdownWeightLabel(appearance.markdown.heading_weight)}</span>
                      <Icon name="chevron-down" size={14} />
                    </summary>
                    <PopupMenu class="setting-select-menu" label="Heading weight">
                      <button
                        class="popup-menu-item"
                        aria-pressed={appearance.markdown.heading_weight === null}
                        disabled={appearanceDisabled}
                        onclick={() => { headingWeightMenuOpen = false; updateMarkdown({ heading_weight: null }) }}
                      >
                        Theme default{#if appearance.markdown.heading_weight === null}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}
                      </button>
                      {#each markdownFontWeightOptions as option (option.value)}
                        <button
                          class="popup-menu-item"
                          aria-pressed={appearance.markdown.heading_weight === option.value}
                          disabled={appearanceDisabled}
                          onclick={() => { headingWeightMenuOpen = false; updateMarkdown({ heading_weight: option.value }) }}
                        >
                          {option.label}{#if appearance.markdown.heading_weight === option.value}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}
                        </button>
                      {/each}
                    </PopupMenu>
                  </details>
                  <label class="setting-inline-toggle">
                    <span>Italic</span>
                    <input
                      class="setting-switch"
                      type="checkbox"
                      aria-label="Heading italic"
                      checked={appearance.markdown.heading_italic}
                      disabled={appearanceDisabled}
                      onchange={(event) => updateMarkdown({ heading_italic: event.currentTarget.checked })}
                    />
                  </label>
                  <button
                    class="text-button text-button-compact"
                    type="button"
                    aria-label="Reset heading styles"
                    disabled={appearanceDisabled || (appearance.markdown.heading_font === null && appearance.markdown.heading_weight === null && !appearance.markdown.heading_italic)}
                    onclick={() => updateMarkdown({ heading_font: null, heading_weight: null, heading_italic: false })}
                  >Reset</button>
                </div>
              </div>

              <label class="setting-row setting-row-toggle" class:is-modified={!appearance.markdown.strike_completed}>
                <div class="setting-info">
                  <div class="setting-title"><span class="setting-cat">Markdown:</span><span class="setting-label">Strike through completed tasks</span></div>
                </div>
                <div class="setting-control">
                  <input
                    class="setting-switch"
                    type="checkbox"
                    aria-label="Strike through completed tasks"
                    checked={appearance.markdown.strike_completed}
                    disabled={appearanceDisabled}
                    onchange={(event) => updateMarkdown({ strike_completed: event.currentTarget.checked })}
                  />
                </div>
              </label>
              <label class="setting-row setting-row-toggle" class:is-modified={!appearance.markdown.link_underline}>
                <div class="setting-info">
                  <div class="setting-title"><span class="setting-cat">Markdown:</span><span class="setting-label">Show link underline</span></div>
                </div>
                <div class="setting-control">
                  <input
                    class="setting-switch"
                    type="checkbox"
                    aria-label="Show link underline"
                    checked={appearance.markdown.link_underline}
                    disabled={appearanceDisabled}
                    onchange={(event) => updateMarkdown({ link_underline: event.currentTarget.checked })}
                  />
                </div>
              </label>
              <div class="setting-row" class:is-modified={modBlockquotes}>
                <div class="setting-info">
                  <div class="setting-title"><span class="setting-cat">Markdown:</span><span class="setting-label">Blockquotes</span></div>
                  <span class="setting-desc">Font weight and italic style for quoted blocks.</span>
                </div>
                <div class="setting-control setting-control-wrap">
                  <details class="setting-select setting-select-compact" bind:open={blockquoteWeightMenuOpen}>
                    <summary aria-label="Blockquote weight" aria-disabled={appearanceDisabled} onclick={(event) => { if (appearanceDisabled) event.preventDefault() }}>
                      <span>{markdownWeightLabel(appearance.markdown.blockquote_weight)}</span>
                      <Icon name="chevron-down" size={14} />
                    </summary>
                    <PopupMenu class="setting-select-menu" label="Blockquote weight">
                      <button
                        class="popup-menu-item"
                        aria-pressed={appearance.markdown.blockquote_weight === null}
                        disabled={appearanceDisabled}
                        onclick={() => { blockquoteWeightMenuOpen = false; updateMarkdown({ blockquote_weight: null }) }}
                      >
                        Theme default{#if appearance.markdown.blockquote_weight === null}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}
                      </button>
                      {#each markdownFontWeightOptions as option (option.value)}
                        <button
                          class="popup-menu-item"
                          aria-pressed={appearance.markdown.blockquote_weight === option.value}
                          disabled={appearanceDisabled}
                          onclick={() => { blockquoteWeightMenuOpen = false; updateMarkdown({ blockquote_weight: option.value }) }}
                        >
                          {option.label}{#if appearance.markdown.blockquote_weight === option.value}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}
                        </button>
                      {/each}
                    </PopupMenu>
                  </details>
                  <label class="setting-inline-toggle">
                    <span>Italic</span>
                    <input
                      class="setting-switch"
                      type="checkbox"
                      aria-label="Blockquote italic"
                      checked={appearance.markdown.blockquote_italic}
                      disabled={appearanceDisabled}
                      onchange={(event) => updateMarkdown({ blockquote_italic: event.currentTarget.checked })}
                    />
                  </label>
                  <button
                    class="text-button text-button-compact"
                    type="button"
                    aria-label="Reset blockquote styles"
                    disabled={appearanceDisabled || (appearance.markdown.blockquote_weight === null && !appearance.markdown.blockquote_italic)}
                    onclick={() => updateMarkdown({ blockquote_weight: null, blockquote_italic: false })}
                  >Reset</button>
                </div>
              </div>

              <div class="setting-row" class:is-modified={modTables}>
                <div class="setting-info">
                  <div class="setting-title"><span class="setting-cat">Markdown:</span><span class="setting-label">Tables</span></div>
                  <span class="setting-desc">Optional alternating row shading (zebra) on top of the tinted header.</span>
                </div>
                <div class="setting-control setting-control-wrap">
                  <label class="setting-inline-toggle">
                    <span>Alternating rows</span>
                    <input
                      class="setting-switch"
                      type="checkbox"
                      aria-label="Table striped rows"
                      checked={appearance.markdown.table_striped}
                      disabled={appearanceDisabled}
                      onchange={(event) => updateMarkdown({ table_striped: event.currentTarget.checked })}
                    />
                  </label>
                  <button
                    class="text-button text-button-compact"
                    type="button"
                    aria-label="Reset table styles"
                    disabled={appearanceDisabled || !appearance.markdown.table_striped}
                    onclick={() => updateMarkdown({ table_striped: false })}
                  >Reset</button>
                </div>
              </div>

              <div class="setting-row" class:is-modified={modFrontmatterFont}>
                <div class="setting-info">
                  <div class="setting-title"><span class="setting-cat">Markdown:</span><span class="setting-label">Frontmatter</span></div>
                  <span class="setting-desc">Font family used in the frontmatter metadata card.</span>
                </div>
                <div class="setting-control setting-control-wrap">
                  <details class="setting-select" bind:open={frontmatterFontMenuOpen}>
                    <summary aria-label="Frontmatter font" aria-disabled={appearanceDisabled} onclick={(event) => { if (appearanceDisabled) event.preventDefault() }}>
                      <span>{frontmatterFontLabel}</span>
                      <Icon name="chevron-down" size={14} />
                    </summary>
                    <PopupMenu class="setting-select-menu" label="Frontmatter font">
                      {#each frontmatterFontOptions as option (option.value)}
                        <button
                          class="popup-menu-item"
                          aria-pressed={appearance.markdown.frontmatter_font === option.value}
                          disabled={appearanceDisabled}
                          onclick={() => { frontmatterFontMenuOpen = false; updateMarkdown({ frontmatter_font: option.value }) }}
                        >
                          <span>{option.label}</span>
                          {#if appearance.markdown.frontmatter_font === option.value}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}
                        </button>
                      {/each}
                    </PopupMenu>
                  </details>
                  <button
                    class="text-button text-button-compact"
                    type="button"
                    aria-label="Reset frontmatter font"
                    disabled={appearanceDisabled || appearance.markdown.frontmatter_font === 'mono'}
                    onclick={() => updateMarkdown({ frontmatter_font: 'mono' })}
                  >Reset</button>
                </div>
              </div>

              <div class="setting-row setting-row-stack" class:is-modified={hasThemeColorOverrides}>
                <div class="setting-info">
                  <div class="setting-title"><span class="setting-cat">Markdown:</span><span class="setting-label">Markdown text colors ({currentThemeLabel})</span></div>
                  <span class="setting-desc">Per-theme text color overrides. Empty roles inherit from the active theme.</span>
                </div>
                <div class="color-token-list" aria-label="Markdown color roles">
                  {#each markdownColorRoles as role (role.id)}
                    {@const customColor = activeThemeOverrides[role.id]}
                    <div class="color-token-item color-token-row">
                      <input
                        class="color-token-picker"
                        type="color"
                        aria-label={`${role.label} color`}
                        value={customColor ?? defaultThemeHex(appearance.theme, role.id)}
                        disabled={appearanceDisabled}
                        onchange={(event) => setMarkdownColor(role.id, event.currentTarget.value)}
                      />
                      <span class="color-token-name">{role.label}</span>
                      <span class="color-token-role">{role.role}</span>
                      <span class="color-token-status" class:customized={Boolean(customColor)}>{customColor ?? 'Theme default'}</span>
                      <button
                        class="text-button text-button-compact"
                        type="button"
                        aria-label={`Reset ${role.label} color`}
                        disabled={appearanceDisabled || !customColor}
                        onclick={() => resetMarkdownColor(role.id)}
                      >Reset</button>
                    </div>
                  {/each}
                </div>
              </div>

              <div class="setting-row theme-actions-row">
                <div class="theme-actions-group">
                  <button
                    class="text-button"
                    type="button"
                    disabled={appearanceDisabled || !hasThemeColorOverrides}
                    onclick={resetAllMarkdownColorsForTheme}
                  >Reset colors for {currentThemeLabel}</button>
                  <button
                    class="text-button"
                    type="button"
                    disabled={appearanceDisabled || !hasMarkdownStyleOverrides}
                    onclick={resetAllMarkdownStyles}
                  >Reset all formatting</button>
                </div>
              </div>
          </div>
        </section>
      {/if}

      {#if showThemeColorsGroup}
        <section class="settings-group" data-settings-group="theme-colors">
          <div class="settings-group-header">
            <h2>Theme colors</h2>
            <span class="settings-group-scope">{searching ? 'Workspace · Coming soon' : 'Coming soon'}</span>
          </div>
          <div class="settings-group-items">
              <div class="setting-row setting-row-stack">
                <div class="setting-info">
                  <span class="setting-label">Interface colors</span>
                  <span class="setting-desc">Customize semantic color roles for the active theme.</span>
                </div>
                <div class="color-token-list" aria-label="Interface color roles">
                  {#each colorTokens as token (token.id)}
                    <button class="color-token-item" type="button" disabled title="Not available yet">
                      <span class="color-token-swatch" style:background={`var(${token.cssVar})`}></span>
                      <span class="color-token-name">{token.label}</span>
                      <span class="color-token-role">{token.role}</span>
                      <span class="color-token-var">{token.cssVar}</span>
                    </button>
                  {/each}
                </div>
              </div>
              <div class="setting-row theme-actions-row">
                <div class="theme-actions-group">
                  <button class="text-button" type="button" disabled title="Not available yet">Save as new theme</button>
                  <button class="text-button" type="button" disabled title="Not available yet">Import theme</button>
                  <button class="text-button" type="button" disabled title="Not available yet">Export theme</button>
                </div>
                <button class="text-button" type="button" disabled title="Not available yet">Reset defaults</button>
              </div>
          </div>
        </section>
      {/if}

      {#if showWorkspaceFilesGroup}
        <section class="settings-group" data-settings-group="workspace-files">
          <div class="settings-group-header">
            <h2>Workspace files</h2>
            {#if searching}<span class="settings-group-scope">Workspace</span>{/if}
          </div>
          <div class="settings-group-items">
            <div class="setting-row" class:is-modified={modCreationFolder}>
              <div class="setting-info">
                <div class="setting-title"><span class="setting-cat">Files:</span><label class="setting-label" for="settings-new-items-folder">New items folder</label></div>
                <span class="setting-desc">Default folder for new notes and folders, relative to the workspace. Use . for the workspace root.</span>
                {#if folderSettingsMessage}<span role="status" class="setting-feedback">{folderSettingsMessage}</span>{/if}
              </div>
              <div class="setting-control">
                <input
                  id="settings-new-items-folder"
                  class="setting-input"
                  aria-label="New items folder"
                  type="text"
                  bind:value={creationFolderInput}
                  disabled={!workspaceId}
                />
                <button class="text-button" onclick={onSaveCreationFolder} disabled={!workspaceId}>Save folder</button>
              </div>
            </div>
            {#if showAttachmentFolder}
              <div class="setting-row" class:is-modified={attachmentFolderInput.trim() !== attachmentFolder}>
                <div class="setting-info">
                  <div class="setting-title"><span class="setting-cat">Images:</span><label class="setting-label" for="settings-attachment-folder">Attachment folder</label></div>
                  <span class="setting-desc">Workspace-relative folder for pasted images. It is created when the first image is saved. Use . for the workspace root; leave blank or reset for .attachments.</span>
                  {#if attachmentFolderMessage}<span role="status" class="setting-feedback">{attachmentFolderMessage}</span>{/if}
                </div>
                <div class="setting-control">
                  <input
                    id="settings-attachment-folder"
                    class="setting-input"
                    aria-label="Attachment folder"
                    type="text"
                    bind:value={attachmentFolderInput}
                    disabled={!workspaceId || attachmentFolderSaving}
                  />
                  <button class="text-button" type="button" aria-label="Save attachment folder" onclick={() => void onSaveAttachmentFolder?.()} disabled={!workspaceId || attachmentFolderSaving}>{attachmentFolderSaving ? 'Saving…' : 'Save folder'}</button>
                  <button class="text-button" type="button" aria-label="Reset attachment folder" onclick={() => void onSaveAttachmentFolder?.('')} disabled={!workspaceId || attachmentFolderSaving || (attachmentFolder === '.attachments' && attachmentFolderInput.trim() === '.attachments')}>Reset</button>
                </div>
              </div>
            {/if}
            {#if showTemplateSettings}
              <div class="setting-row setting-row-stack">
                <div class="setting-info">
                  <div class="setting-title"><span class="setting-cat">Templates:</span><span class="setting-label">Template folder and date/time formats</span></div>
                  <span class="setting-desc">Choose a workspace folder containing Markdown templates. Use &#123;&#123;title&#125;&#125;, &#123;&#123;date&#125;&#125;, &#123;&#123;time&#125;&#125; or a custom numeric format such as &#123;&#123;date:YYYYMMDDHHmmss&#125;&#125;. Supported tokens: YYYY, YY, MM, M, DD, D, HH, H, mm, m, ss, s. Use punctuation or spaces between tokens. Moment month names, ordinal tokens and bracketed literals are not supported.</span>
                  {#if templateSettingsMessage}<span role="status" class="setting-feedback">{templateSettingsMessage}</span>{/if}
                </div>
                <div class="template-settings-fields">
                  <label>Folder<input class="setting-input" aria-label="Templates folder" type="text" placeholder="templates" bind:value={templateFolderDraft} disabled={!workspaceId || templateSettingsSaving} /></label>
                  <label>Date format<input class="setting-input" aria-label="Template date format" type="text" placeholder="YYYY-MM-DD" bind:value={templateDateFormatDraft} disabled={!workspaceId || templateSettingsSaving} /></label>
                  <label>Time format<input class="setting-input" aria-label="Template time format" type="text" placeholder="HH:mm" bind:value={templateTimeFormatDraft} disabled={!workspaceId || templateSettingsSaving} /></label>
                  <button class="text-button" type="button" onclick={() => void onSaveTemplateSettings?.(templateFolderDraft, templateDateFormatDraft, templateTimeFormatDraft)} disabled={!workspaceId || templateSettingsSaving}>{templateSettingsSaving ? 'Saving…' : 'Save template settings'}</button>
                </div>
              </div>
            {/if}
            {#if showDefaultNoteMode}
              <div class="setting-row" class:is-modified={modDefaultNoteMode}>
                <div class="setting-info">
                  <div class="setting-title"><span class="setting-cat">Files:</span><span class="setting-label">Default Markdown note mode</span></div>
                  <span class="setting-desc">Choose how Markdown notes open in this workspace.</span>
                  {#if defaultNoteModeError}<span role="alert" class="setting-feedback">{defaultNoteModeError}</span>{/if}
                </div>
                <div class="setting-control">
                  <details class="setting-select" bind:open={noteModeMenuOpen}>
                    <summary aria-label="Default Markdown note mode" aria-disabled={!workspaceId || defaultNoteModeSaving} onclick={(event) => { if (!workspaceId || defaultNoteModeSaving) event.preventDefault() }}>
                      <span>{noteModeLabels[defaultNoteMode]}</span>
                      <Icon name="chevron-down" size={14} />
                    </summary>
                    <PopupMenu class="setting-select-menu" label="Default Markdown note mode">
                      {#each noteModes as mode (mode)}
                        {@const selected = defaultNoteMode === mode}
                        <button
                          class="popup-menu-item"
                          aria-pressed={selected}
                          disabled={!workspaceId || defaultNoteModeSaving}
                          onclick={() => { noteModeMenuOpen = false; void onSetDefaultNoteMode(mode) }}
                        >
                          {noteModeLabels[mode]}{#if selected}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}
                        </button>
                      {/each}
                    </PopupMenu>
                  </details>
                </div>
              </div>
            {/if}
            {#if showDeletionMode}
              <div class="setting-row" class:is-modified={modDeletionMode}>
                <div class="setting-info">
                  <div class="setting-title"><span class="setting-cat">Files:</span><span class="setting-label">Deletion mode</span></div>
                  <span class="setting-desc">Choose whether deleted files and folders go to the system recycle bin or are permanently removed.</span>
                  {#if deletionMode === 'custom_folder'}
                    <span role="alert" class="setting-feedback">Custom trash folder is not supported yet. Choose System recycle bin or Permanently delete to enable deleting files.</span>
                  {:else if deletionModeMessage}
                    <span role="status" class="setting-feedback">{deletionModeMessage}</span>
                  {/if}
                </div>
                <div class="setting-control">
                  <details class="setting-select" bind:open={deletionModeMenuOpen}>
                    <summary aria-label="Deletion mode" aria-disabled={!workspaceId || deletionModeSaving} onclick={(event) => { if (!workspaceId || deletionModeSaving) event.preventDefault() }}>
                      <span>{deletionModeLabel}</span>
                      <Icon name="chevron-down" size={14} />
                    </summary>
                    <PopupMenu class="setting-select-menu" label="Deletion mode">
                      {#each deletionModeOptions as option (option.value)}
                        {@const selected = deletionMode === option.value}
                        <button
                          class="popup-menu-item"
                          aria-pressed={selected}
                          disabled={!workspaceId || deletionModeSaving}
                          onclick={() => { deletionModeMenuOpen = false; void onSetDeletionMode?.(option.value) }}
                        >
                          {option.label}{#if selected}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}
                        </button>
                      {/each}
                    </PopupMenu>
                  </details>
                </div>
              </div>
            {/if}
            {#if showAutomaticLinkUpdate}
              <label class="setting-row setting-row-toggle" class:is-modified={modAutomaticLinkUpdate}>
                <div class="setting-info">
                  <div class="setting-title"><span class="setting-cat">Files:</span><span class="setting-label">Automatic Markdown link updates</span></div>
                  <span class="setting-desc">Automatically rewrite supported Markdown links when renaming or moving files and folders.</span>
                </div>
                <div class="setting-control">
                  <input
                    class="setting-switch"
                    type="checkbox"
                    aria-label="Automatic Markdown link updates"
                    checked={automaticLinkUpdate}
                    disabled={!workspaceId || automaticLinkUpdateSaving}
                    onchange={(event) => void onSetAutomaticLinkUpdate?.(event.currentTarget.checked)}
                  />
                </div>
              </label>
            {/if}
            {#if showLinkUpdateScope}
              <div class="setting-row" class:is-modified={modLinkUpdateScope}>
                <div class="setting-info">
                  <div class="setting-title"><span class="setting-cat">Files:</span><span class="setting-label">Markdown link update scope</span></div>
                  <span class="setting-desc">Choose whether automatic link updates skip or include notes hidden by .pynepadignore.</span>
                  {#if linkUpdateMessage}
                    <span role="status" class="setting-feedback">{linkUpdateMessage}</span>
                  {/if}
                </div>
                <div class="setting-control">
                  <details class="setting-select" bind:open={linkUpdateScopeMenuOpen}>
                    <summary aria-label="Markdown link update scope" aria-disabled={!workspaceId || linkUpdateScopeSaving || !automaticLinkUpdate} onclick={(event) => { if (!workspaceId || linkUpdateScopeSaving || !automaticLinkUpdate) event.preventDefault() }}>
                      <span>{linkUpdateScopeLabel}</span>
                      <Icon name="chevron-down" size={14} />
                    </summary>
                    <PopupMenu class="setting-select-menu" label="Markdown link update scope">
                      {#each linkUpdateScopeOptions as option (option.value)}
                        {@const selected = linkUpdateScope === option.value}
                        <button
                          class="popup-menu-item"
                          aria-pressed={selected}
                          disabled={!workspaceId || linkUpdateScopeSaving || !automaticLinkUpdate}
                          onclick={() => { linkUpdateScopeMenuOpen = false; void onSetLinkUpdateScope?.(option.value) }}
                        >
                          {option.label}{#if selected}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}
                        </button>
                      {/each}
                    </PopupMenu>
                  </details>
                </div>
              </div>
            {/if}
          </div>
        </section>
      {/if}

      {#if showExclusionsGroup}
        <section class="settings-group" data-settings-group="exclusions">
          <div class="settings-group-header">
            <h2>Exclusions</h2>
            <span class="settings-group-scope">{searching ? 'Workspace · Coming soon' : 'Coming soon'}</span>
          </div>
          <div class="settings-group-items">
            <div class="setting-row setting-row-stack">
              <div class="setting-info">
                <span class="setting-desc">Hide matching paths from the file tree and workspace search.</span>
              </div>
              <SettingsList items={[]} label="Excluded paths" addLabel="Add pattern"
                inputId="settings-excluded-paths" placeholder="archive/2024" disabled />
            </div>
            <label class="setting-row setting-row-toggle setting-row-disabled">
              <div class="setting-info">
                <span class="setting-label">Separate index exclusions</span>
                <span class="setting-desc">Configure files excluded from indexing separately from file-tree visibility.</span>
              </div>
              <div class="setting-control">
                <input class="setting-switch" type="checkbox" checked disabled title="Not available yet" />
              </div>
            </label>
          </div>
        </section>
      {/if}

      {#if showInterfaceGroup}
        <section class="settings-group" data-settings-group="interface">
          <div class="settings-group-header">
            <h2>Interface</h2>
            {#if searching}<span class="settings-group-scope">Application</span>{/if}
          </div>
          <div class="settings-group-items">
            <div class="setting-row" class:is-modified={modUiFont}>
              <div class="setting-info">
                <div class="setting-title"><span class="setting-cat">Interface:</span><span class="setting-label">Interface font</span></div>
                <span class="setting-desc">Font family, weight, and size for menus, sidebars, and controls.</span>
              </div>
              <div class="setting-control setting-control-wrap">
                <details class="setting-select" bind:open={uiFontMenuOpen}>
                  <summary aria-label="Interface font" aria-disabled={interfaceDisabled} onclick={(event) => { if (interfaceDisabled) event.preventDefault() }}>
                    <span>{fontDisplayLabel(uiFontPresets, interfaceFont.family)}</span>
                    <Icon name="chevron-down" size={14} />
                  </summary>
                  <PopupMenu class="setting-select-menu" label="Interface font">
                    {#each uiFontPresets as preset (preset.id)}
                      {@const selected = activeFontPreset(uiFontPresets, interfaceFont.family)?.id === preset.id}
                      <button class="popup-menu-item" aria-pressed={selected} disabled={interfaceDisabled} onclick={() => { uiFontMenuOpen = false; void onSetInterfaceFont({ family: [...preset.stack] }) }}>
                        {preset.label}{#if selected}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}
                      </button>
                    {/each}
                  </PopupMenu>
                </details>
                <details class="setting-select setting-select-compact" bind:open={uiWeightMenuOpen}>
                  <summary aria-label="Interface font weight" aria-disabled={interfaceDisabled} onclick={(event) => { if (interfaceDisabled) event.preventDefault() }}>
                    <span>{weightLabel(interfaceFont.weight)}</span>
                    <Icon name="chevron-down" size={14} />
                  </summary>
                  <PopupMenu class="setting-select-menu" label="Interface font weight">
                    {#each fontWeightOptions as option (option.value)}
                      <button class="popup-menu-item" aria-pressed={interfaceFont.weight === option.value} disabled={interfaceDisabled} onclick={() => { uiWeightMenuOpen = false; void onSetInterfaceFont({ weight: option.value }) }}>
                        {option.label}{#if interfaceFont.weight === option.value}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}
                      </button>
                    {/each}
                  </PopupMenu>
                </details>
                <div class="font-size-stepper" role="group" aria-label="Interface font size">
                  <button type="button" aria-label="Decrease interface font size" disabled={interfaceDisabled || interfaceFont.size <= 11} onclick={() => void onSetInterfaceFont({ size: interfaceFont.size - 1 })}>−</button>
                  <span>{interfaceFont.size}px</span>
                  <button type="button" aria-label="Increase interface font size" disabled={interfaceDisabled || interfaceFont.size >= 18} onclick={() => void onSetInterfaceFont({ size: interfaceFont.size + 1 })}>+</button>
                </div>
              </div>
            </div>
          </div>
        </section>
      {/if}
      {#if showWorkspaces}
        <section class="settings-group" data-settings-group="workspaces">
          <div class="settings-group-header">
            <h2>Workspaces</h2>
            {#if searching}<span class="settings-group-scope">Application</span>{/if}
          </div>
          <div class="settings-group-items">
            <div class="setting-row">
              <div class="setting-info">
                <div class="setting-title"><span class="setting-cat">Workspaces:</span><span class="setting-label">Registered workspaces</span></div>
                <span class="setting-desc">Add, relocate, or remove workspace entries without modifying files on disk.</span>
              </div>
              <div class="setting-control">
                <button type="button" class="text-button" disabled={workspaceListBusy} onclick={() => onManageWorkspace('add')}>Add workspace...</button>
              </div>
            </div>
            <div class="setting-row setting-row-stack">
              <div class="setting-info">
                <div class="setting-label">Previous location</div>
                <span class="setting-desc">Changing a path keeps old drafts and local history separate. No files are moved.</span>
              </div>
              {#key previousWorkspacePath}
                <PreviousRecovery initialPath={previousWorkspacePath} />
              {/key}
            </div>
            {#if workspaces.length === 0}
              <div class="setting-row"><span class="setting-desc">No saved workspaces.</span></div>
            {:else}
              {#each workspaces as workspace}
                {@const isActive = workspace === selectedWorkspace}
                <div class="setting-row">
                  <div class="setting-info workspace-list-info">
                    <span class="setting-label workspace-list-path" title={workspace}>{workspace}</span>
                    {#if isActive}<span class="setting-desc">Currently open</span>{/if}
                  </div>
                  <div class="setting-control">
                    <button
                      type="button"
                      class="text-button"
                      disabled={workspaceListBusy || isActive}
                      aria-label={`Change path for ${workspace}`}
                      title={isActive ? 'Switch workspaces before changing this path' : 'Change workspace path'}
                      onclick={() => onManageWorkspace('relocate', workspace)}
                    >Change path</button>
                    <button
                      type="button"
                      class="text-button"
                      disabled={workspaceListBusy}
                      aria-label={`Remove ${workspace}`}
                      onclick={() => onManageWorkspace('remove', workspace)}
                    >Remove</button>
                  </div>
                </div>
              {/each}
            {/if}
          </div>
        </section>
      {/if}

      {#if showEditorGroup}
        <section class="settings-group" data-settings-group="editor">
          <div class="settings-group-header">
            <h2>Editor</h2>
            {#if searching}<span class="settings-group-scope">Application</span>{/if}
          </div>
          <div class="settings-group-items">
            {#if showAutosave}
              <label class="setting-row setting-row-toggle" class:is-modified={editorPreferences.autosave}>
                <div class="setting-info">
                  <div class="setting-title"><span class="setting-cat">Editor:</span><span class="setting-label">Save changes automatically</span></div>
                  <span class="setting-desc">Write edits to disk after a short pause without pressing Ctrl+S.</span>
                </div>
                <div class="setting-control">
                  <input
                    class="setting-switch"
                    type="checkbox"
                    checked={editorPreferences.autosave}
                    disabled={!editorPreferencesLoaded || editorPreferenceSaving.autosave}
                    onchange={(event) => onSetEditorPreference('autosave', event.currentTarget)}
                  />
                </div>
              </label>
            {/if}
            {#if showAutoReload}
              <label class="setting-row setting-row-toggle" class:is-modified={!editorPreferences.auto_reload}>
                <div class="setting-info">
                  <div class="setting-title"><span class="setting-cat">Editor:</span><span class="setting-label">Auto-reload unchanged notes</span></div>
                  <span class="setting-desc">Reload notes when the disk version changes and there are no local edits.</span>
                </div>
                <div class="setting-control">
                  <input
                    class="setting-switch"
                    type="checkbox"
                    checked={editorPreferences.auto_reload}
                    disabled={!editorPreferencesLoaded || editorPreferenceSaving.auto_reload}
                    onchange={(event) => onSetEditorPreference('auto_reload', event.currentTarget)}
                  />
                </div>
              </label>
            {/if}
            {#if showReloadNotice}
              <label class="setting-row setting-row-toggle" class:is-modified={!editorPreferences.reload_notice}>
                <div class="setting-info">
                  <div class="setting-title"><span class="setting-cat">Editor:</span><span class="setting-label">Reload notice</span></div>
                  <span class="setting-desc">Show a notice after reloading a changed note.</span>
                </div>
                <div class="setting-control">
                  <input
                    class="setting-switch"
                    type="checkbox"
                    checked={editorPreferences.reload_notice}
                    disabled={!editorPreferencesLoaded || editorPreferenceSaving.reload_notice}
                    onchange={(event) => onSetEditorPreference('reload_notice', event.currentTarget)}
                  />
                </div>
              </label>
            {/if}
            {#if showFindReplace}
              <label class="setting-row setting-row-toggle" class:is-modified={!editorPreferences.find_replace}>
                <div class="setting-info">
                  <div class="setting-title"><span class="setting-cat">Editor:</span><span class="setting-label">Replace in Find</span></div>
                  <span class="setting-desc">Show replacement controls when searching the current document with Ctrl+F.</span>
                </div>
                <div class="setting-control">
                  <input class="setting-switch" type="checkbox" aria-label="Replace in Find"
                    checked={editorPreferences.find_replace}
                    disabled={!editorPreferencesLoaded || editorPreferenceSaving.find_replace}
                    onchange={(event) => onSetEditorPreference('find_replace', event.currentTarget)} />
                </div>
              </label>
            {/if}
            {#if showSelectionToolbar}
              <div class="setting-row">
                <div class="setting-info"><div class="setting-title"><span class="setting-cat">Editor:</span><span class="setting-label">Selection toolbar</span></div><span class="setting-desc">Experimental: currently available for a single-line selection outside code, links and frontmatter.</span>{#if selectionToolbarMessage}<span role="alert" class="setting-feedback setting-feedback-error">{selectionToolbarMessage}</span>{/if}</div>
                <div class="setting-control setting-control-wrap">
                  <div class="setting-inline-field">
                    <span class="setting-inline-label">Open</span>
                    <details class="setting-select setting-select-compact" bind:open={selectionModeMenuOpen}>
                      <summary aria-label="Selection toolbar mode" aria-disabled={selectionToolbarSaving} onclick={(event) => { if (selectionToolbarSaving) event.preventDefault() }}>
                        <span>{selectionToolbar.mode === 'auto' ? 'After selection' : selectionToolbar.mode === 'context' ? 'Right-click menu' : 'Off'}</span>
                        <Icon name="chevron-down" size={14} />
                      </summary>
                      <PopupMenu class="setting-select-menu" label="Selection toolbar mode">
                        {#each [{ value: 'off', label: 'Off', disabled: false }, { value: 'auto', label: 'After selection', disabled: false }, { value: 'context', label: 'Right-click menu', disabled: false }] as option (option.value)}
                          {@const selected = selectionToolbar.mode === option.value}
                          <button type="button" class="popup-menu-item" aria-pressed={selected} disabled={selectionToolbarSaving || option.disabled} onclick={() => { selectionModeMenuOpen = false; void onSetSelectionToolbar?.({ ...selectionToolbar, mode: option.value as 'off' | 'auto' | 'context' }) }}>
                            {option.label}{#if selected}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}
                          </button>
                        {/each}
                      </PopupMenu>
                    </details>
                  </div>
                  <div class="setting-inline-field">
                    <span class="setting-inline-label">Delay</span>
                    <details class="setting-select setting-select-compact" bind:open={selectionDelayMenuOpen}>
                      <summary aria-label="Selection toolbar delay" aria-disabled={selectionToolbarSaving || selectionToolbar.mode !== 'auto'} onclick={(event) => { if (selectionToolbarSaving || selectionToolbar.mode !== 'auto') event.preventDefault() }}>
                        <span>{selectionToolbar.delay === 0 ? 'Immediate' : selectionToolbar.delay === 250 ? 'Short' : selectionToolbar.delay === 900 ? 'Long' : 'Normal'}</span>
                        <Icon name="chevron-down" size={14} />
                      </summary>
                      <PopupMenu class="setting-select-menu" label="Selection toolbar delay">
                        {#each [{ value: 0, label: 'Immediate' }, { value: 250, label: 'Short' }, { value: 500, label: 'Normal' }, { value: 900, label: 'Long' }] as option (option.value)}
                          {@const selected = selectionToolbar.delay === option.value}
                          <button type="button" class="popup-menu-item" aria-pressed={selected} disabled={selectionToolbarSaving || selectionToolbar.mode !== 'auto'} onclick={() => { selectionDelayMenuOpen = false; void onSetSelectionToolbar?.({ ...selectionToolbar, delay: option.value }) }}>
                            {option.label}{#if selected}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}
                          </button>
                        {/each}
                      </PopupMenu>
                    </details>
                  </div>
                </div>
              </div>
            {/if}
            {#if showHighlightColors}
              <div class="setting-row">
                <div class="setting-info">
                  <div class="setting-title"><span class="setting-cat">Editor:</span><span class="setting-label">Highlight colors</span></div>
                  <span class="setting-desc">Plain <code>==text==</code> follows the default color. Named highlights keep their color even when archived.</span>
                  {#if highlightColorError || highlightColorsMessage}<span role="alert" class="setting-feedback setting-feedback-error">{highlightColorError || highlightColorsMessage}</span>{/if}
                  <div class="default-highlight">
                    <span class="setting-inline-label">Default highlight color</span>
                    <details class="setting-select setting-select-compact" bind:open={defaultHighlightMenuOpen}>
                      <summary aria-label="Default highlight color" aria-disabled={highlightColorsSaving} onclick={(event) => { if (highlightColorsSaving) event.preventDefault() }}>
                        <span>{defaultColor?.id ?? ''}</span>
                        <Icon name="chevron-down" size={14} />
                      </summary>
                      <PopupMenu class="setting-select-menu" label="Default highlight color">
                        {#each activeColors as color (color.id)}
                          {@const selected = defaultColor?.id === color.id}
                          <button type="button" class="popup-menu-item" aria-pressed={selected} disabled={highlightColorsSaving} onclick={() => { defaultHighlightMenuOpen = false; setDefaultColor(color.id) }}>
                            {color.id}{#if selected}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}
                          </button>
                        {/each}
                      </PopupMenu>
                    </details>
                  </div>
                  <div class="setting-highlight-chips" aria-label="Configured highlight colors">
                    {#each activeColors as item (item.id)}
                      <span class="setting-highlight-chip">
                        <span class="setting-highlight-dot" style:background-color={item.hex}></span>
                        <span>{item.id}</span>
                        {#if !item.is_default}
                          <button type="button" aria-label={`Archive ${item.id} highlight color`} disabled={highlightColorsSaving} title="Archive color" onclick={() => archiveColor(item.id, true)}>×</button>
                        {/if}
                      </span>
                    {/each}
                  </div>
                  {#if archivedColors.length}
                    <details class="archived-colors">
                      <summary>Archived colors ({archivedColors.length})</summary>
                      {#each archivedColors as color (color.id)}
                        <div><span class="setting-highlight-dot" style:background-color={color.hex}></span>
                          {color.id} {color.hex}
                          <button disabled={highlightColorsSaving} onclick={() => archiveColor(color.id, false)}>Restore</button>
                        </div>
                      {/each}
                    </details>
                  {/if}
                </div>
                <form class="setting-control setting-highlight-form" onsubmit={addHighlightColor}>
                  <input type="text" aria-label="Highlight color name" placeholder="name (e.g. urgent)" bind:value={newHighlightName} oninput={() => { highlightColorError = '' }} disabled={highlightColorsSaving} />
                  <input type="color" aria-label="Highlight color value" bind:value={newHighlightHex} oninput={() => { highlightColorError = '' }} disabled={highlightColorsSaving} />
                  <button type="submit" disabled={highlightColorsSaving}>Add</button>
                </form>
              </div>
            {/if}
            {#if showTabSize}
              <div class="setting-row" class:is-modified={tabSize !== 4}>
                <div class="setting-info">
                  <div class="setting-title"><span class="setting-cat">Editor:</span><span class="setting-label">Tab size</span></div>
                  <span class="setting-desc">Number of spaces inserted when pressing Tab.</span>
                  {#if tabSizeMessage}
                    <span class="setting-feedback setting-feedback-error" role="alert">{tabSizeMessage}</span>
                  {/if}
                </div>
                <div class="setting-control">
                  <div class="font-size-stepper" role="group" aria-label="Tab size">
                    <button
                      type="button"
                      aria-label="Decrease tab size"
                      disabled={!editorPreferencesLoaded || tabSizeSaving || tabSize <= 2}
                      onclick={() => onSetTabSize?.(tabSize - 1)}
                    >-</button>
                    <span>{tabSize}</span>
                    <button
                      type="button"
                      aria-label="Increase tab size"
                      disabled={!editorPreferencesLoaded || tabSizeSaving || tabSize >= 8}
                      onclick={() => onSetTabSize?.(tabSize + 1)}
                    >+</button>
                  </div>
                </div>
              </div>
            {/if}
          </div>
        </section>
      {/if}

      {#if showGraphGroup}
        <section class="settings-group" data-settings-group="graph">
          <div class="settings-group-header">
            <h2>Graph</h2>
            {#if searching}<span class="settings-group-scope">Application</span>{/if}
          </div>
          <div class="settings-group-items">
            {#if showGraphFps}
              <div class="setting-row" class:is-modified={graphFpsDraft !== 60}>
                <div class="setting-info">
                  <div class="setting-title"><span class="setting-cat">Graph:</span><label class="setting-label" for="settings-graph-fps">Maximum frame rate</label></div>
                  <span class="setting-desc">Caps graph rendering and layout updates. Common rates: 30, 48, 60, 72, 90, 120, 144 FPS.</span>
                  {#if graphFpsMessage}
                    <span class="setting-feedback setting-feedback-error" role="alert">{graphFpsMessage}</span>
                  {/if}
                </div>
                <div class="setting-control setting-slider-control">
                  <input
                    id="settings-graph-fps"
                    class="setting-range-input"
                    type="range"
                    min="30"
                    max="144"
                    step="1"
                    aria-label="Graph frame rate cap"
                    disabled={!editorPreferencesLoaded || graphFpsSaving}
                    value={graphFpsDraft}
                    oninput={(event) => { graphFpsDraft = Number(event.currentTarget.value) }}
                    onchange={(event) => { void onSetGraphFps?.(Number(event.currentTarget.value)) }}
                  />
                  <span class="setting-slider-value" aria-live="polite">{graphFpsDraft} FPS</span>
                </div>
              </div>
            {/if}
          </div>
        </section>
      {/if}

      {#if showShortcutsGroup}
        <section class="settings-group" data-settings-group="shortcuts">
          <div class="settings-group-header">
            <h2>Keyboard shortcuts</h2>
            {#if searching}<span class="settings-group-scope">Application</span>{/if}
          </div>
          <div class="settings-group-items shortcuts-group-items">
            {#if shortcutConflict}
              <p class="setting-feedback shortcut-feedback" role="alert">{shortcutConflict}</p>
            {:else if shortcutsMessage}
              <p class="setting-feedback shortcut-feedback" role="status">{shortcutsMessage}</p>
            {/if}
            <div class="shortcuts-table-wrap">
              <table class="shortcuts-table">
                <thead>
                  <tr>
                    <th scope="col" class="shortcuts-col-action">Command</th>
                    <th scope="col" class="shortcuts-col-binding">Keybinding</th>
                    <th scope="col" class="shortcuts-col-reset"><span class="sr-only">Reset</span></th>
                  </tr>
                </thead>
                <tbody>
                  {#each visibleShortcuts as def (def.id)}
                    {@const modified = Object.prototype.hasOwnProperty.call(shortcutOverrides, def.id)}
                    {@const recording = recordingShortcutId === def.id}
                    <tr class="shortcuts-row" class:is-modified={modified}>
                      <td class="shortcuts-col-action">
                        <div class="setting-title"><span class="setting-cat">Shortcuts:</span><span class="setting-label">{def.label}</span></div>
                        <span class="setting-desc">{def.description}</span>
                      </td>
                      <td class="shortcuts-col-binding">
                        <button
                          type="button"
                          class="shortcut-recorder-btn"
                          class:recording
                          data-shortcut-recorder={recording ? 'true' : undefined}
                          aria-label={`Edit ${def.label} shortcut`}
                          title={recording ? 'Press a key combination, Backspace to clear, or Esc to cancel' : 'Click to record a new shortcut'}
                          disabled={shortcutsSaving}
                          onclick={() => startRecordingShortcut(def.id)}
                          onkeydown={(event) => handleShortcutKeydown(event, def)}
                          onblur={() => { if (recordingShortcutId === def.id) { recordingShortcutId = null; shortcutConflict = '' } }}
                        >{recording ? 'Press keys...' : formatShortcutDisplay(effectiveShortcuts[def.id])}</button>
                      </td>
                      <td class="shortcuts-col-reset">
                        <button
                          type="button"
                          class="text-button text-button-compact"
                          aria-label={`Reset ${def.label} shortcut`}
                          disabled={!modified || shortcutsSaving}
                          onclick={() => resetShortcut(def.id)}
                        >Reset</button>
                      </td>
                    </tr>
                  {/each}
                </tbody>
              </table>
            </div>
            <div class="setting-row theme-actions-row shortcuts-table-footer">
              <span class="setting-desc">Click a shortcut to rebind it. Press Backspace to clear or Esc to cancel.</span>
              <button
                type="button"
                class="text-button"
                disabled={Object.keys(shortcutOverrides).length === 0 || shortcutsSaving}
                onclick={resetAllShortcuts}
              >Reset all shortcuts</button>
            </div>
          </div>
        </section>
      {/if}

      {#if showSearchPrefixesGroup}
        <section class="settings-group" data-settings-group="search-prefixes">
          <div class="settings-group-header">
            <h2>Search prefixes</h2>
            {#if searching}<span class="settings-group-scope">Application</span>{/if}
          </div>
          <div class="settings-group-items">
            {#if prefixValidationError}
              <p class="setting-feedback setting-feedback-error shortcut-feedback" role="alert">{prefixValidationError}</p>
            {:else if palettePrefixesMessage}
              <p class="setting-feedback shortcut-feedback" class:setting-feedback-error={palettePrefixesError} role={palettePrefixesError ? 'alert' : 'status'}>{palettePrefixesMessage}</p>
            {/if}
            {#each visiblePrefixModes as def (def.id)}
              {@const draftChar = prefixDraft[def.id] ?? ''}
              {@const modified = effectivePalettePrefixes[def.id] !== def.defaultPrefix || draftChar !== def.defaultPrefix}
              {@const rowInvalid = !isValidPalettePrefixChar(draftChar) || duplicatePrefixChars.has(draftChar)}
              {@const exampleText = `${draftChar || def.defaultPrefix}${def.example.slice(1)}`}
              <div class="setting-row" class:is-modified={modified}>
                <div class="setting-info">
                  <div class="setting-title"><span class="setting-cat">Search prefixes:</span><span class="setting-label">{def.label}</span></div>
                  <span class="setting-desc">{def.description}. Example: <code class="prefix-example-code">{exampleText}</code></span>
                </div>
                <div class="setting-control">
                  <input
                    id={`settings-prefix-${def.id}`}
                    type="text"
                    class="setting-input prefix-char-input"
                    class:is-invalid={rowInvalid}
                    autocomplete="off"
                    spellcheck="false"
                    aria-label={`${def.label} prefix`}
                    aria-invalid={rowInvalid ? 'true' : undefined}
                    disabled={palettePrefixesSaving}
                    value={draftChar}
                    oninput={(event) => updatePrefixDraft(def.id, event.currentTarget)}
                    onkeydown={(event) => {
                      if (event.key === 'Enter' && !prefixValidationError && hasPrefixDraftChanges) {
                        event.preventDefault()
                        savePrefixDraft()
                      }
                    }}
                  />
                  <button
                    type="button"
                    class="text-button text-button-compact"
                    aria-label={`Reset ${def.label} prefix`}
                    disabled={draftChar === def.defaultPrefix || palettePrefixesSaving}
                    onclick={() => resetPrefixDraftRow(def.id)}
                  >Reset</button>
                </div>
              </div>
            {/each}
            <div class="setting-row theme-actions-row">
              <span class="setting-desc">File search has no prefix. Use a single symbol or punctuation character (not <code>\</code>). Edit multiple rows to swap prefixes, then save together.</span>
              <div class="theme-actions-group">
                <button
                  type="button"
                  class="text-button"
                  disabled={!hasPrefixDraftChanges || Boolean(prefixValidationError) || palettePrefixesSaving}
                  onclick={savePrefixDraft}
                >Save prefixes</button>
                <button
                  type="button"
                  class="text-button"
                  disabled={(!hasSavedPrefixOverrides && !hasPrefixDraftChanges) || palettePrefixesSaving}
                  onclick={resetAllPrefixes}
                >Reset all prefixes</button>
              </div>
            </div>
          </div>
        </section>
      {/if}

      {#if showFileAccessGroup}
        <section class="settings-group" data-settings-group="file-access">
          <div class="settings-group-header">
            <h2>Blocked file types</h2>
            {#if searching}<span class="settings-group-scope">Application</span>{/if}
          </div>
          <div class="settings-group-items">
            <div class="setting-row setting-row-stack">
              <div class="setting-info">
                <span class="setting-desc">Extensions listed here cannot be opened with external system apps. Plain UTF-8 text files can still be edited safely inside pynepad.</span>
              </div>
              {#if !editorPreferencesLoaded}<p class="setting-desc">Loading blocked extensions...</p>{/if}
              <SettingsList items={blockedList} label="Blocked file types" addLabel="Add extension"
                inputId="settings-blocked-extensions" placeholder=".exe" disabled={!editorPreferencesLoaded} busy={blockedSaving}
                onSave={saveExtension} onRemove={target => onUpdateBlockedExtensions(current => current.filter(item => item !== target))} />
              {#if blockedMessage}<span role={blockedMessage.startsWith('Could not') ? 'alert' : 'status'} class="setting-feedback" class:setting-feedback-error={blockedMessage.startsWith('Could not')}>{blockedMessage}</span>{/if}
            </div>
          </div>
        </section>
      {/if}

      {#if showConnectionGroup}
        <section class="settings-group" data-settings-group="connection">
          <div class="settings-group-header">
            <h2>Connection</h2>
            {#if searching}<span class="settings-group-scope">Application</span>{/if}
          </div>
          <div class="settings-group-items">
            <label class="setting-row setting-row-toggle" class:is-modified={debugEnabled}>
              <div class="setting-info">
                <div class="setting-title"><span class="setting-cat">Connection:</span><span class="setting-label">Debug mode</span></div>
                <span class="setting-desc">Enable developer tools and the WebView context menu. Restart to apply.</span>
                {#if debugMessage}<span role="status" class="setting-feedback">{debugMessage}</span>{/if}
              </div>
              <div class="setting-control">
                <input class="setting-switch" type="checkbox" checked={debugEnabled} disabled={!editorPreferencesLoaded || debugSaving} onchange={(event) => onSetDebug(event.currentTarget)} />
              </div>
            </label>
            <div class="setting-row">
              <div class="setting-info">
                <div class="setting-title"><span class="setting-cat">Connection:</span><span class="setting-label">Backend bridge</span></div>
                <p class="connection-status setting-connection-status" aria-live="polite"><span class="connection-dot" class:connected={ready}></span>{connectionMessage}</p>
              </div>
              <div class="setting-control">
                <button class="text-button" onclick={onPing} disabled={!ready}>Check connection</button>
              </div>
            </div>
          </div>
        </section>
      {/if}
      </div>
    </div>
  </div>
</section>
