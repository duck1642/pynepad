<script lang="ts">
  import type { HighlightColor } from '../editor/highlightSyntax'
  import { onMount, untrack } from 'svelte'
  import type { InterfaceFont } from '../sharedTypes'
  import Icon from './Icon.svelte'
  import {
    SHORTCUT_DEFINITIONS,
    formatShortcutDisplay,
    resolveShortcuts,
  } from '../app/shortcuts'
  import {
    DEFAULT_PALETTE_PREFIXES,
    PALETTE_MODE_DEFINITIONS,
    resolvePalettePrefixes,
    type PalettePrefixMode,
  } from '../app/paletteModes'
  import type {
    AppearancePatch,
    AppearanceView,
    DeletionMode,
    EditorPreferences,
    LinkUpdateScope,
    NoteMode,
    SupportedDeletionMode,
  } from '../sharedTypes'
  import { builtInThemes } from './settings/appearanceHelpers'
  import AppearanceSection from './settings/AppearanceSection.svelte'
  import MarkdownStylesSection from './settings/MarkdownStylesSection.svelte'
  import WorkspaceFilesSection from './settings/WorkspaceFilesSection.svelte'
  import InterfaceSection from './settings/InterfaceSection.svelte'
  import WorkspacesSection from './settings/WorkspacesSection.svelte'
  import EditorSection from './settings/EditorSection.svelte'
  import GraphSection from './settings/GraphSection.svelte'
  import ShortcutsSection from './settings/ShortcutsSection.svelte'
  import SearchPrefixesSection from './settings/SearchPrefixesSection.svelte'
  import SystemSection from './settings/SystemSection.svelte'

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
    homepage = null,
    homepageSaving = false,
    homepageMessage = '',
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
    onSaveHomepage,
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
    homepage?: string | null
    homepageSaving?: boolean
    homepageMessage?: string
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
    onSaveHomepage?: (homepage: string | null) => void | Promise<void>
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

  let themeOptions = $derived([
    ...builtInThemes,
    ...Object.keys(appearance.custom_themes).map(value => ({ value, label: value })),
  ])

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

  let interfaceDisabled = $derived(!editorPreferencesLoaded || interfaceFontSaving)
  let appearanceDisabled = $derived(!workspaceId || appearanceSaving)
  let currentThemeLabel = $derived(themeOptions.find((option) => option.value === appearance.theme)?.label ?? appearance.theme)
  let defaultHighlightHex = $derived(highlightColors.find(c => !c.archived && c.is_default)?.hex)
  let normalizedQuery = $derived(query.trim().toLowerCase())
  let searching = $derived(normalizedQuery.length > 0)

  function matches(...terms: string[]): boolean {
    if (!normalizedQuery) return true
    return terms.some((term) => term.toLowerCase().includes(normalizedQuery))
  }

  let showTheme = $derived(matches('theme', 'warm charcoal', 'warm paper', 'sage dark', 'sage light', 'color', 'palette', 'appearance'))
  let showAppearanceGroup = $derived((searching || scope === 'workspace') && showTheme)

  let showNewItemsFolder = $derived(matches('new items folder', 'workspace files', 'default folder', 'create', 'root'))
  let showHomepageNote = $derived(matches('homepage note', 'homepage', 'home note', 'startup note', 'landing', 'workspace files'))
  let showAttachmentFolder = $derived(matches('attachment folder', 'attachments', 'images', 'paste image', 'workspace files'))
  let showTemplateSettings = $derived(matches('templates', 'template folder', 'template files', 'date format', 'time format', 'workspace files'))
  let showDeletionMode = $derived(matches('deletion mode', 'delete', 'recycle bin', 'trash', 'permanent', 'workspace files'))
  let showDefaultNoteMode = $derived(matches('default markdown note mode', 'live preview', 'source', 'read mode', 'workspace files'))
  let showAutomaticLinkUpdate = $derived(matches('automatic link update', 'markdown links', 'rename', 'move', 'rewrite', 'workspace files'))
  let showLinkUpdateScope = $derived(matches('link update scope', 'hidden notes', 'skip hidden', 'include hidden', 'markdown links', 'workspace files'))
  let showWorkspaceFilesGroup = $derived((searching || scope === 'workspace') && (showNewItemsFolder || showHomepageNote || showAttachmentFolder || showTemplateSettings || showDeletionMode || showDefaultNoteMode || showAutomaticLinkUpdate || showLinkUpdateScope))

  let showUiFont = $derived(matches('interface font', 'ui font', 'typography', 'font', 'size', 'weight', 'sans'))
  let showStartup = $derived(matches('startup', 'startup mode', 'workspace picker', 'last workspace', 'launch', 'interface'))
  let showInterfaceGroup = $derived((searching || scope === 'application') && (showUiFont || showStartup))
  let showBodyFont = $derived(matches('reading font', 'body font', 'typography', 'font', 'size', 'weight', 'serif', 'palatino', 'georgia'))
  let showMonoFont = $derived(matches('editor font', 'code font', 'monospace', 'typography', 'font', 'size', 'weight', 'cascadia', 'jetbrains'))
  let showTypographyGroup = $derived((searching || scope === 'workspace') && (showBodyFont || showMonoFont))

  let showMarkdownStyles = $derived(matches('markdown', 'strike through completed tasks', 'checkbox', 'heading', 'header', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'bold', 'italic', 'inline code', 'blockquote', 'quote', 'table', 'grid', 'zebra', 'stripe', 'frontmatter', 'color', 'weight'))
  let showMarkdownStylesGroup = $derived((searching || scope === 'workspace') && showMarkdownStyles)

  let showThemeColors = $derived(matches('theme colors', 'color overrides', 'colors', 'accent', 'paper', 'canvas', 'palette', 'swatch'))
  let showThemeColorsGroup = $derived((searching || scope === 'workspace') && showThemeColors)

  let showExclusions = $derived(matches('exclusions', 'excluded files', 'excluded folders', 'hide', 'ignore', 'pynepadignore', '.pynepadignore'))
  let showExclusionsGroup = $derived((searching || scope === 'workspace') && showExclusions)

  let showAutosave = $derived(matches('autosave', 'save changes automatically', 'editor'))
  let showAutoReload = $derived(matches('auto-reload', 'reload notes', 'disk version', 'editor'))
  let showFindReplace = $derived(matches('replace in find', 'ctrl+f', 'search', 'editor'))
  let showReloadNotice = $derived(matches('reload notice', 'notice', 'externally', 'editor'))
  let showTabSize = $derived(matches('tab size', 'indent', 'spaces', 'tab', 'editor'))
  let showGraphFps = $derived(matches('graph', 'frame rate', 'fps', 'refresh rate', 'animation', 'graph view', '30', '60', '120', '144'))
  let showGraphGroup = $derived((searching || scope === 'application') && showGraphFps)
  let showSelectionToolbar = $derived(matches('selection toolbar', 'formatting', 'highlight', 'editor'))
  let showHighlightColors = $derived(matches('default highlight color', 'archive', 'restore', 'highlight colors', 'highlight', 'color', 'selection', 'editor'))
  let showEditorGroup = $derived((searching || scope === 'application') && (showAutosave || showAutoReload || showReloadNotice || showFindReplace || showTabSize || showSelectionToolbar || showHighlightColors))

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

  let effectivePalettePrefixes = $derived(resolvePalettePrefixes(palettePrefixOverrides))
  let prefixDraft = $state<Record<PalettePrefixMode, string>>({ ...DEFAULT_PALETTE_PREFIXES })
  $effect(() => {
    prefixDraft = resolvePalettePrefixes(palettePrefixOverrides)
  })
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
      { id: 'workspace-files', label: 'Workspace files', scope: 'workspace', count: (showNewItemsFolder ? 1 : 0) + (showHomepageNote ? 1 : 0) + (showAttachmentFolder ? 1 : 0) + (showTemplateSettings ? 1 : 0) + (showDefaultNoteMode ? 1 : 0) + (showDeletionMode ? 1 : 0) + (showAutomaticLinkUpdate ? 1 : 0) + (showLinkUpdateScope ? 1 : 0), visible: showWorkspaceFilesGroup, level: 0 },
      { id: 'exclusions', label: 'Exclusions', scope: 'workspace', count: showExclusions ? 1 : 0, visible: showExclusionsGroup, level: 1 },
      { id: 'interface', label: 'Interface', scope: 'application', count: (showUiFont ? 1 : 0) + (showStartup ? 1 : 0), visible: showInterfaceGroup, level: 0 },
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

        <AppearanceSection
          {appearance}
          {appearanceDisabled}
          {themeOptions}
          {searching}
          {showAppearanceGroup}
          {showTheme}
          {showTypographyGroup}
          {showBodyFont}
          {showMonoFont}
          {onSetAppearance}
        />

        <MarkdownStylesSection
          {appearance}
          {appearanceDisabled}
          {currentThemeLabel}
          {defaultHighlightHex}
          {searching}
          {showMarkdownStylesGroup}
          {showThemeColorsGroup}
          {onSetAppearance}
        />

        <WorkspaceFilesSection
          {workspaceId}
          {selectedWorkspace}
          {searching}
          {showWorkspaceFilesGroup}
          {showNewItemsFolder}
          {showHomepageNote}
          {showAttachmentFolder}
          {showTemplateSettings}
          {showDefaultNoteMode}
          {showDeletionMode}
          {showAutomaticLinkUpdate}
          {showLinkUpdateScope}
          {showExclusionsGroup}
          bind:creationFolderInput
          bind:attachmentFolderInput
          {folderSettingsMessage}
          {homepage}
          {homepageSaving}
          {homepageMessage}
          {attachmentFolder}
          {attachmentFolderSaving}
          {attachmentFolderMessage}
          {defaultNoteMode}
          {defaultNoteModeSaving}
          {defaultNoteModeError}
          {templatesFolder}
          {templateDateFormat}
          {templateTimeFormat}
          {templateSettingsSaving}
          {templateSettingsMessage}
          {deletionMode}
          {deletionModeSaving}
          {deletionModeMessage}
          {automaticLinkUpdate}
          {automaticLinkUpdateSaving}
          {linkUpdateScope}
          {linkUpdateScopeSaving}
          {linkUpdateMessage}
          {onSaveCreationFolder}
          {onSaveHomepage}
          {onSaveAttachmentFolder}
          {onSetDefaultNoteMode}
          {onSaveTemplateSettings}
          {onSetDeletionMode}
          {onSetAutomaticLinkUpdate}
          {onSetLinkUpdateScope}
        />

        {#if showInterfaceGroup}
          <InterfaceSection
            {interfaceFont}
            {interfaceDisabled}
            {searching}
            {showUiFont}
            {showStartup}
            {onSetInterfaceFont}
          />
        {/if}

        {#if showWorkspaces}
          <WorkspacesSection
            {workspaces}
            {selectedWorkspace}
            {previousWorkspacePath}
            {workspaceListBusy}
            {searching}
            {onManageWorkspace}
          />
        {/if}

        {#if showEditorGroup}
          <EditorSection
            {editorPreferences}
            {editorPreferencesLoaded}
            {editorPreferenceSaving}
            {tabSize}
            {tabSizeSaving}
            {tabSizeMessage}
            {selectionToolbar}
            {selectionToolbarSaving}
            {selectionToolbarMessage}
            {highlightColors}
            {highlightColorsSaving}
            {highlightColorsMessage}
            {searching}
            {showAutosave}
            {showAutoReload}
            {showReloadNotice}
            {showFindReplace}
            {showSelectionToolbar}
            {showHighlightColors}
            {showTabSize}
            {onSetEditorPreference}
            {onSetTabSize}
            {onSetSelectionToolbar}
            {onSetHighlightColors}
          />
        {/if}

        {#if showGraphGroup}
          <GraphSection
            {graphFps}
            {graphFpsSaving}
            {graphFpsMessage}
            {editorPreferencesLoaded}
            {searching}
            {showGraphFps}
            {onSetGraphFps}
          />
        {/if}

        {#if showShortcutsGroup}
          <ShortcutsSection
            {shortcutOverrides}
            {shortcutsSaving}
            {shortcutsMessage}
            {visibleShortcuts}
            {searching}
            {onSetShortcuts}
          />
        {/if}

        {#if showSearchPrefixesGroup}
          <SearchPrefixesSection
            {palettePrefixOverrides}
            {palettePrefixesSaving}
            {palettePrefixesMessage}
            {palettePrefixesError}
            {effectivePalettePrefixes}
            bind:prefixDraft
            {visiblePrefixModes}
            {searching}
            {onSetPalettePrefixes}
          />
        {/if}

        <SystemSection
          {editorPreferencesLoaded}
          {blockedExtensions}
          {blockedMessage}
          {blockedSaving}
          {debugEnabled}
          {debugSaving}
          {debugMessage}
          {ready}
          {connectionMessage}
          {searching}
          {showFileAccessGroup}
          {showConnectionGroup}
          {onUpdateBlockedExtensions}
          {onPing}
          {onSetDebug}
        />
      </div>
    </div>
  </div>
</section>
