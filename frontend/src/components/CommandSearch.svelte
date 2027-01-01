<script lang="ts">
  import { onDestroy, tick, untrack } from 'svelte'
  import Icon from './Icon.svelte'
  import SearchContentControls from './search/SearchContentControls.svelte'
  import SearchResultsList from './search/SearchResultsList.svelte'
  import {
    filterHeadings,
    filterPaletteCommands,
    getInputAriaLabel,
    getInputPlaceholder,
    getModeLabel,
    isContextMenuShortcut,
    keyboardContextCoords,
    parseExtensionFilter,
    parseLineNumberQuery,
  } from './search/searchHelpers'
  import { CommandMetadataController } from '../app/commandMetadata.svelte'
  import { CommandReplaceController } from '../app/commandReplace.svelte'
  import type { FileIconId } from './fileIcons'
  import type { TreeContextTarget } from './FileTreePanel.svelte'
  import type {
    ContentSearchCaseMode,
    ContentSearchHit,
    DocumentKind,
    EditorLocation,
    FlatOutlineHeading,
    SearchSnapshot,
  } from '../sharedTypes'
  import {
    DEFAULT_PALETTE_PREFIXES,
    parsePaletteInput,
    type PaletteCommand,
    type PaletteMode,
    type PalettePrefixMode,
  } from '../app/paletteModes'

  let {
    workspaceId,
    indexRevision = 0,
    indexState,
    moving = false,
    fileIconFor,
    searchShortcut = 'Ctrl+P',
    commands = [],
    prefixes = DEFAULT_PALETTE_PREFIXES,
    activeHeadings = [],
    activeDocumentKind = null,
    activeDocumentLines = null,
    modeShortcuts = {},
    getDirtySnapshots,
    onFilesReplaced,
    onJumpHeading,
    onGoToLine,
    onOpenFile,
    onRevealFolder,
    onDeleteEntry,
    onContextMenu,
    onOpen,
  }: {
    workspaceId: string | null
    indexRevision?: number
    indexState?: 'scanning' | 'ready' | 'error'
    moving?: boolean
    fileIconFor: (name: string) => FileIconId
    searchShortcut?: string
    commands?: PaletteCommand[]
    prefixes?: Record<PalettePrefixMode, string>
    activeHeadings?: FlatOutlineHeading[]
    activeDocumentKind?: DocumentKind | null
    activeDocumentLines?: number | null
    modeShortcuts?: Partial<Record<PaletteMode, string>>
    getDirtySnapshots?: () => SearchSnapshot[]
    onFilesReplaced?: (paths: string[]) => void
    onJumpHeading?: (id: string) => void
    onGoToLine?: (line: number) => void
    onOpenFile: (path: string, newTab: boolean, location?: EditorLocation) => void | Promise<void>
    onRevealFolder: (path: string) => Promise<boolean>
    onDeleteEntry: (path: string, isDirectory: boolean) => void | Promise<void>
    onContextMenu: (target: TreeContextTarget, x: number, y: number, trigger: HTMLElement) => void
    onOpen?: () => void
  } = $props()

  let rootEl: HTMLDivElement | undefined = $state()
  let searchInput: HTMLInputElement | undefined = $state()
  let dropdownOpen = $state(false)
  let treeQuery = $state('')
  let caseMode = $state<ContentSearchCaseMode>('ignore_case')
  let regexMode = $state(false)
  let pathFilter = $state('')
  let extensionFilter = $state('')
  let filtersOpen = $state(false)
  let hasActiveContentFilters = $derived(Boolean(pathFilter.trim() || extensionFilter.trim()))

  let searchResults = $state<{ path: string; is_directory: boolean }[]>([])
  let contentResults = $state<ContentSearchHit[]>([])
  let searchStatus = $state('')
  let searchError = $state(false)
  let searchToken = 0
  let searchTimer: ReturnType<typeof setTimeout> | undefined

  let activeItemIndex = $state(0)
  let previousFocus: HTMLElement | null = null

  let parsed = $derived(parsePaletteInput(treeQuery, prefixes))
  let activeMode = $derived<PaletteMode>(!workspaceId ? 'command' : parsed.mode)

  const replace = new CommandReplaceController({
    getWorkspaceId: () => workspaceId,
    getActiveMode: () => activeMode,
    getRawQuery: () => parsed.rawQuery,
    getCaseMode: () => caseMode,
    getRegexMode: () => regexMode,
    getPathFilter: () => pathFilter.trim() || null,
    getExtensions: () => parseExtensionFilter(extensionFilter),
    getDirtySnapshots: () => getDirtySnapshots?.() ?? [],
    onFilesReplaced: (paths) => onFilesReplaced?.(paths),
    onAfterApplySearch: () => searchFiles(),
    openDropdown: () => { dropdownOpen = true },
  })

  const metadata = new CommandMetadataController({
    getWorkspaceId: () => workspaceId,
    getActiveMode: () => activeMode,
    getQuery: () => parsed.query,
    getPrefix: () => prefixes.metadata,
    setQueryText: (value) => { treeQuery = value },
    openDropdown: () => { dropdownOpen = true },
    focusInputAtEnd,
    focusInput: () => searchInput?.focus(),
  })

  let commandFilterText = $derived.by(() => {
    if (!workspaceId) {
      return treeQuery.startsWith(prefixes.command) ? treeQuery.slice(prefixes.command.length).trim() : treeQuery.trim()
    }
    return parsed.query
  })

  let filteredCommands = $derived(filterPaletteCommands(commands, activeMode, commandFilterText))
  let filteredHeadings = $derived(filterHeadings(activeHeadings, activeMode, activeDocumentKind, parsed.query))
  let parsedLineNumber = $derived(parseLineNumberQuery(activeMode, parsed.query, activeDocumentLines))
  let modeLabel = $derived(getModeLabel(activeMode, parsed.escaped))
  let inputAriaLabel = $derived(getInputAriaLabel(activeMode))
  let inputPlaceholder = $derived(getInputPlaceholder(dropdownOpen, workspaceId, prefixes.command))

  $effect(() => {
    const count = activeMode === 'command'
      ? filteredCommands.length
      : activeMode === 'heading'
        ? filteredHeadings.length
        : 0
    if (activeItemIndex >= count) activeItemIndex = 0
  })

  export async function openAndFocus(
    initialMode?: 'name' | 'file' | 'content' | 'metadata' | 'command' | 'heading' | 'line',
    options?: { replace?: boolean; query?: string },
  ) {
    if (moving) return
    if (document.activeElement instanceof HTMLElement && !rootEl?.contains(document.activeElement)) {
      previousFocus = document.activeElement
    }
    if (!workspaceId || initialMode === 'command') {
      treeQuery = prefixes.command
      activeItemIndex = 0
      replace.open = false
      openDropdown()
      await tick()
      focusInputAtEnd()
      return
    }
    if (initialMode === 'content') {
      if (parsed.mode !== 'content') {
        treeQuery = prefixes.content
      }
      if (options?.replace !== undefined) {
        replace.open = Boolean(options.replace)
      }
      openDropdown()
      await tick()
      focusInputAtEnd()
      return
    }
    if (initialMode === 'metadata' || initialMode === 'heading' || initialMode === 'line') {
      if (parsed.mode !== initialMode) {
        treeQuery = prefixes[initialMode]
      }
      replace.open = false
      openDropdown()
      await tick()
      focusInputAtEnd()
      return
    }
    if (initialMode === 'name' || initialMode === 'file') {
      if (options?.query !== undefined) {
        treeQuery = options.query
      } else if (parsed.mode !== 'file') {
        treeQuery = ''
      }
      replace.open = false
    }
    openDropdown()
    await tick()
    searchInput?.focus()
    searchInput?.select()
  }

  function focusInputAtEnd() {
    if (!searchInput) return
    searchInput.focus()
    const end = searchInput.value.length
    searchInput.setSelectionRange(end, end)
  }

  export function close(blurInside = false) {
    closeDropdown(blurInside)
  }

  function openDropdown() {
    if (moving) return
    if (document.activeElement instanceof HTMLElement && !rootEl?.contains(document.activeElement)) {
      previousFocus = document.activeElement
    }
    const wasOpen = dropdownOpen
    dropdownOpen = true
    if (!wasOpen) onOpen?.()
    if (workspaceId && activeMode === 'metadata' && !metadata.loading && !metadata.awaitingValue) {
      const query = parsed.query
      if (query === '' ? (!metadata.loaded || metadata.stale) : (!metadata.queryLoaded || metadata.stale)) {
        metadata.runSearch(true)
      }
    }
  }

  function closeDropdown(blurInside = false) {
    dropdownOpen = false
    if (blurInside && rootEl && document.activeElement instanceof HTMLElement && rootEl.contains(document.activeElement)) {
      document.activeElement.blur()
    }
  }

  function selectModeHint(mode: PalettePrefixMode) {
    treeQuery = prefixes[mode]
    activeItemIndex = 0
    if (mode !== 'content') replace.open = false
    dropdownOpen = true
    void tick().then(() => focusInputAtEnd())
  }

  onDestroy(() => {
    clearTimeout(searchTimer)
    searchToken += 1
    metadata.dispose()
    replace.reset()
    if (workspaceId) {
      void window.pywebview?.api?.cancel_workspace_content_search?.(workspaceId)?.catch(() => {})
    }
  })

  // Close the dropdown on outside pointer interactions, excluding fixed context menus opened from results.
  $effect(() => {
    if (!dropdownOpen) return
    function handleOutsidePointerDown(event: PointerEvent) {
      const target = event.target
      if (target instanceof Node && rootEl?.contains(target)) return
      if (target instanceof Element && target.closest('.context-menu')) return
      dropdownOpen = false
    }
    document.addEventListener('pointerdown', handleOutsidePointerDown, true)
    return () => {
      document.removeEventListener('pointerdown', handleOutsidePointerDown, true)
    }
  })

  // Reset search and metadata state whenever the active workspace changes.
  let lastWorkspaceId = untrack(() => workspaceId)
  $effect(() => {
    const nextWorkspaceId = workspaceId
    if (nextWorkspaceId === lastWorkspaceId) return
    const previousId = lastWorkspaceId
    lastWorkspaceId = nextWorkspaceId
    untrack(() => {
      clearTimeout(searchTimer)
      searchToken += 1
      if (previousId) {
        void window.pywebview?.api?.cancel_workspace_content_search?.(previousId)?.catch(() => {})
      }
      dropdownOpen = false
      treeQuery = ''
      regexMode = false
      pathFilter = ''
      extensionFilter = ''
      filtersOpen = false
      replace.reset()
      replace.open = false
      replace.query = ''
      searchResults = []
      contentResults = []
      searchStatus = ''
      searchError = false
      metadata.reset()
    })
  })

  // Invalidate in-flight results whenever the parsed palette mode changes.
  let lastActiveMode = untrack(() => activeMode)
  $effect(() => {
    const nextMode = activeMode
    if (nextMode === lastActiveMode) return
    const prevMode = lastActiveMode
    lastActiveMode = nextMode
    untrack(() => {
      activeItemIndex = 0
      clearTimeout(searchTimer)
      searchToken += 1
      searchResults = []
      contentResults = []
      searchStatus = ''
      searchError = false
      if (prevMode === 'content' && nextMode !== 'content') {
        replace.clearPreview()
        if (workspaceId) {
          void window.pywebview?.api?.cancel_workspace_content_search?.(workspaceId)?.catch(() => {})
        }
      }
      if (prevMode === 'metadata' && nextMode !== 'metadata') {
        metadata.reset()
      }
      if (nextMode === 'metadata' && dropdownOpen && workspaceId) {
        metadata.reset()
        metadata.runSearch(parsed.query === '')
      } else if ((nextMode === 'content' || nextMode === 'file') && dropdownOpen && workspaceId) {
        searchFiles()
      }
    })
  })

  // Refresh metadata only when the index is ready so scanning progress ticks do not churn backend calls.
  let lastIndexWorkspaceId = untrack(() => workspaceId)
  let lastIndexRevision = untrack(() => indexRevision)
  let lastIndexState = untrack(() => indexState)
  $effect(() => {
    const currentWorkspaceId = workspaceId
    const nextRevision = indexRevision
    const nextState = indexState
    const sameWorkspace = currentWorkspaceId === lastIndexWorkspaceId
    const revisionChanged = nextRevision !== lastIndexRevision
    const becameReady = nextState === 'ready' && lastIndexState !== 'ready'
    const canRefresh = nextState === 'ready' || nextState === undefined
    lastIndexWorkspaceId = currentWorkspaceId
    lastIndexRevision = nextRevision
    lastIndexState = nextState
    if (!sameWorkspace || !canRefresh || (!revisionChanged && !becameReady)) return
    untrack(() => {
      if (activeMode !== 'metadata' || !currentWorkspaceId) return
      if (!dropdownOpen) {
        metadata.stale = true
        return
      }
      if (!metadata.awaitingValue) {
        metadata.runSearch(true)
      }
    })
  })

  function searchFiles() {
    if (activeMode === 'metadata') {
      metadata.runSearch(false)
      return
    }
    if (activeMode !== 'file' && activeMode !== 'content') {
      clearTimeout(searchTimer)
      searchToken += 1
      searchResults = []
      contentResults = []
      searchStatus = ''
      searchError = false
      return
    }
    clearTimeout(searchTimer)
    const token = ++searchToken
    const id = workspaceId
    const mode = activeMode
    const activeCaseMode = caseMode
    const activeRegexMode = regexMode
    const activePathFilter = pathFilter.trim() || null
    const activeExtensions = parseExtensionFilter(extensionFilter)
    const query = mode === 'content' ? parsed.rawQuery : parsed.query
    searchResults = []
    contentResults = []
    searchError = false
    if (id && (!query || mode !== 'content')) {
      void window.pywebview?.api?.cancel_workspace_content_search?.(id)?.catch(() => {})
    }
    searchStatus = query ? 'Searching...' : ''
    if (!id || !query) return
    searchTimer = setTimeout(async () => {
      try {
        if (mode === 'file') {
          const result = await window.pywebview?.api?.search_workspace(id, query)
          if (!result || token !== searchToken || id !== workspaceId || activeMode !== 'file') return
          searchResults = result.items
          searchStatus = result.error
            ? 'Some folders could not be searched.'
            : result.truncated
              ? 'Showing the first 500 results.'
              : result.items.length ? '' : 'No matches.'
          return
        }
        const searchContentApi = window.pywebview?.api?.search_workspace_content
        if (!searchContentApi) {
          if (token === searchToken && id === workspaceId) {
            searchError = true
            searchStatus = 'Content search is unavailable.'
          }
          return
        }
        const snapshots = getDirtySnapshots?.() ?? []
        const result = await searchContentApi(id, query, activeCaseMode, activePathFilter, activeExtensions, 500, snapshots, activeRegexMode)
        if (!result || token !== searchToken || id !== workspaceId || activeMode !== 'content' || result.cancelled) return
        contentResults = result.results
        if (result.error) {
          searchError = true
          searchStatus = result.error
        } else if (result.truncated) {
          searchStatus = 'Showing the first 500 matches.'
        } else {
          searchStatus = result.results.length ? '' : 'No matches.'
        }
      } catch (error) {
        if (token === searchToken && id === workspaceId) {
          searchError = true
          searchStatus = 'Search failed.'
        }
        console.error(error)
      }
    }, 250)
  }

  function toggleCaseMode() {
    caseMode = caseMode === 'match_case' ? 'ignore_case' : 'match_case'
    dropdownOpen = true
    replace.clearPreview()
    if (activeMode === 'content' && parsed.rawQuery.length > 0) {
      searchFiles()
    }
  }

  function toggleRegexMode() {
    regexMode = !regexMode
    dropdownOpen = true
    replace.clearPreview()
    if (activeMode === 'content' && parsed.rawQuery.length > 0) {
      searchFiles()
    }
  }

  function toggleFilters() {
    filtersOpen = !filtersOpen
    dropdownOpen = true
  }

  function handleContentFilterInput() {
    dropdownOpen = true
    replace.clearPreview()
    if (activeMode === 'content' && parsed.rawQuery.length > 0) {
      searchFiles()
    }
  }

  async function openSearchResult(path: string, isDirectory: boolean, newTab = false, location?: EditorLocation) {
    if (!isDirectory) {
      closeDropdown(false)
      await onOpenFile(path, newTab, location)
      return
    }
    const id = workspaceId
    const token = searchToken
    if (!id) return
    const revealed = await onRevealFolder(path)
    if (token !== searchToken || id !== workspaceId) return
    if (revealed) {
      treeQuery = ''
      searchFiles()
      closeDropdown(false)
    } else {
      searchStatus = 'Could not open the folder.'
    }
  }

  function openMouseContext(event: MouseEvent, target: TreeContextTarget) {
    event.preventDefault()
    event.stopPropagation()
    onContextMenu(target, event.clientX, event.clientY, event.currentTarget as HTMLElement)
  }

  function openKeyboardContext(event: KeyboardEvent, target: TreeContextTarget): boolean {
    if (!isContextMenuShortcut(event)) return false
    event.preventDefault()
    event.stopPropagation()
    const el = event.currentTarget as HTMLElement
    const { x, y } = keyboardContextCoords(el)
    onContextMenu(target, x, y, el)
    return true
  }

  function handleEntryShortcut(event: KeyboardEvent, target: TreeContextTarget): boolean {
    if (openKeyboardContext(event, target)) return true
    if (
      target.kind !== 'empty'
      && event.key === 'Delete'
      && !event.ctrlKey
      && !event.metaKey
      && !event.altKey
      && !event.shiftKey
      && !moving
    ) {
      event.preventDefault()
      event.stopPropagation()
      void onDeleteEntry(target.path, target.kind === 'folder')
      return true
    }
    return false
  }

  async function runCommand(cmd: PaletteCommand) {
    if (cmd.disabled) return
    dropdownOpen = false
    const restoreEl = cmd.opensOverlay || cmd.keepsPaletteOpen ? null : previousFocus
    if (!cmd.keepsPaletteOpen) previousFocus = null
    await cmd.run()
    if (!cmd.opensOverlay && !cmd.keepsPaletteOpen && restoreEl?.isConnected) {
      await tick()
      restoreEl.focus()
    }
  }

  function scrollActiveOptionIntoView() {
    void tick().then(() => {
      rootEl?.querySelector<HTMLElement>('[role="option"][aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
    })
  }

  function jumpToHeadingItem(id: string) {
    closeDropdown(false)
    previousFocus = null
    onJumpHeading?.(id)
  }

  function jumpToLineItem(line: number) {
    closeDropdown(false)
    previousFocus = null
    onGoToLine?.(line)
  }

  function handleRootKeydown(event: KeyboardEvent) {
    if (dropdownOpen) {
      if (activeMode === 'command' && filteredCommands.length > 0) {
        if (event.key === 'ArrowDown') {
          event.preventDefault()
          event.stopPropagation()
          activeItemIndex = (activeItemIndex + 1) % filteredCommands.length
          scrollActiveOptionIntoView()
          return
        }
        if (event.key === 'ArrowUp') {
          event.preventDefault()
          event.stopPropagation()
          activeItemIndex = (activeItemIndex - 1 + filteredCommands.length) % filteredCommands.length
          scrollActiveOptionIntoView()
          return
        }
        if (event.key === 'Enter') {
          event.preventDefault()
          event.stopPropagation()
          const target = filteredCommands[activeItemIndex] ?? filteredCommands[0]
          if (target && !target.disabled) void runCommand(target)
          return
        }
      }
      if (activeMode === 'heading' && filteredHeadings.length > 0) {
        if (event.key === 'ArrowDown') {
          event.preventDefault()
          event.stopPropagation()
          activeItemIndex = (activeItemIndex + 1) % filteredHeadings.length
          scrollActiveOptionIntoView()
          return
        }
        if (event.key === 'ArrowUp') {
          event.preventDefault()
          event.stopPropagation()
          activeItemIndex = (activeItemIndex - 1 + filteredHeadings.length) % filteredHeadings.length
          scrollActiveOptionIntoView()
          return
        }
        if (event.key === 'Enter') {
          event.preventDefault()
          event.stopPropagation()
          const target = filteredHeadings[activeItemIndex] ?? filteredHeadings[0]
          if (target) jumpToHeadingItem(target.id)
          return
        }
      }
      if (activeMode === 'line' && parsedLineNumber !== null && activeDocumentKind && event.key === 'Enter') {
        event.preventDefault()
        event.stopPropagation()
        jumpToLineItem(parsedLineNumber)
        return
      }
    }
    if (event.key === 'Escape' && dropdownOpen) {
      event.preventDefault()
      event.stopPropagation()
      const restoreEl = previousFocus
      previousFocus = null
      closeDropdown(true)
      if (restoreEl?.isConnected) restoreEl.focus()
    }
  }

  function handleRootFocusout(event: FocusEvent) {
    if (!dropdownOpen) return
    const next = event.relatedTarget
    if (!(next instanceof Node)) return
    if (rootEl?.contains(next)) return
    if (next instanceof Element && next.closest('.context-menu')) return
    dropdownOpen = false
  }

  function handleTriggerClick(event: MouseEvent) {
    if (moving) return
    openDropdown()
    if (event.target !== searchInput) {
      searchInput?.focus()
    }
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div class="cmd-search" bind:this={rootEl} onkeydown={handleRootKeydown} onfocusout={handleRootFocusout}>
  <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions -->
  <div
    class="cmd-search-trigger"
    class:open={dropdownOpen}
    class:disabled={moving}
    onclick={handleTriggerClick}
  >
    <Icon name="search" size={14} class="cmd-search-icon" />
    <input
      class="cmd-search-input"
      type="search"
      bind:this={searchInput}
      disabled={moving}
      aria-label={inputAriaLabel}
      placeholder={inputPlaceholder}
      bind:value={treeQuery}
      onfocus={openDropdown}
      oninput={() => {
        if (!dropdownOpen) openDropdown()
        activeItemIndex = 0
        replace.clearPreview()
        if (activeMode === lastActiveMode) searchFiles()
      }}
    />
    {#if dropdownOpen && !moving}
      <span class="cmd-mode-label" aria-live="polite">{modeLabel}</span>
    {:else if searchShortcut && !treeQuery}
      <span class="cmd-search-hint" aria-hidden="true">{searchShortcut}</span>
    {/if}
  </div>

  {#if dropdownOpen && !moving}
    <div class="cmd-search-dropdown" role="region" aria-label="Search results and filters">
      {#if activeMode === 'content'}
        <SearchContentControls
          {caseMode}
          {regexMode}
          {filtersOpen}
          {hasActiveContentFilters}
          rawQuery={parsed.rawQuery}
          {replace}
          bind:pathFilter
          bind:extensionFilter
          onToggleCaseMode={toggleCaseMode}
          onToggleRegexMode={toggleRegexMode}
          onToggleFilters={toggleFilters}
          onContentFilterInput={handleContentFilterInput}
        />
      {/if}

      <SearchResultsList
        {activeMode}
        {treeQuery}
        parsedQuery={parsed.query}
        parsedRawQuery={parsed.rawQuery}
        {filteredCommands}
        {filteredHeadings}
        bind:activeItemIndex
        {activeDocumentKind}
        {activeDocumentLines}
        {parsedLineNumber}
        {prefixes}
        {modeShortcuts}
        {searchResults}
        {contentResults}
        {searchStatus}
        {searchError}
        {indexState}
        {fileIconFor}
        {replace}
        {metadata}
        onRunCommand={runCommand}
        onJumpHeading={jumpToHeadingItem}
        onJumpLine={jumpToLineItem}
        onOpenResult={openSearchResult}
        onMouseContext={openMouseContext}
        onEntryShortcut={handleEntryShortcut}
        onSelectModeHint={selectModeHint}
      />
    </div>
  {/if}
</div>
