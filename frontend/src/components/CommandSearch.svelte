<script lang="ts">
  import { onDestroy, tick, untrack } from 'svelte'
  import Icon from './Icon.svelte'
  import { isKnownExternalFile } from '../app/fileActions'
  import type { FileIconId } from './fileIcons'
  import type { TreeContextTarget } from './FileTreePanel.svelte'
  import type {
    ContentSearchCaseMode,
    ContentSearchHit,
    DocumentKind,
    EditorLocation,
    FlatOutlineHeading,
    MetadataFacetsResult,
    MetadataMalformedNote,
    MetadataNoteMatch,
    ReplacePreviewResponse,
    ReplaceFailure,
    ReplaceTarget,
    SearchSnapshot,
  } from '../sharedTypes'
  import {
    DEFAULT_PALETTE_PREFIXES,
    PALETTE_MODE_DEFINITIONS,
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

  const maxMetadataBadges = 6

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
  let replaceOpen = $state(false)
  let replaceQuery = $state('')
  let replaceLoading = $state(false)
  let replaceApplying = $state(false)
  let replacePreview = $state<ReplacePreviewResponse | null>(null)
  let replaceSelected = $state<Record<string, boolean>>({})
  let replaceStatus = $state('')
  let replaceError = $state(false)
  let replaceFailures = $state<ReplaceFailure[]>([])
  let replaceToken = 0
  let replaceApplyToken = 0
  let selectedReplaceTargets = $derived<ReplaceTarget[]>(
    (replacePreview?.files ?? [])
      .filter((file) => replaceSelected[file.path])
      .map((file) => ({ path: file.path, version: file.version })),
  )
  let selectedReplaceMatchCount = $derived(
    (replacePreview?.files ?? [])
      .filter((file) => replaceSelected[file.path])
      .reduce((sum, file) => sum + file.match_count, 0),
  )
  let searchResults = $state<{ path: string; is_directory: boolean }[]>([])
  let contentResults = $state<ContentSearchHit[]>([])
  let searchStatus = $state('')
  let searchError = $state(false)
  let searchToken = 0
  let searchTimer: ReturnType<typeof setTimeout> | undefined

  let metadataLoading = $state(false)
  let metadataLoaded = $state(false)
  let metadataQueryLoaded = $state(false)
  let metadataReady = $state(true)
  let metadataResults = $state<MetadataNoteMatch[]>([])
  let metadataTotal = $state(0)
  let metadataTruncated = $state(false)
  let metadataError = $state<string | null>(null)
  let metadataAwaitingValue = $state(false)
  let metadataStale = false
  let metadataFacets = $state<MetadataFacetsResult>({ ready: true, property_keys: [], tags: [], malformed_notes: [] })
  let metadataMalformed = $state<MetadataMalformedNote[]>([])
  let metadataToken = 0
  let metadataTimer: ReturnType<typeof setTimeout> | undefined

  let activeItemIndex = $state(0)
  let previousFocus: HTMLElement | null = null

  let parsed = $derived(parsePaletteInput(treeQuery, prefixes))
  let activeMode = $derived<PaletteMode>(!workspaceId ? 'command' : parsed.mode)
  let commandFilterText = $derived.by(() => {
    if (!workspaceId) {
      return treeQuery.startsWith(prefixes.command) ? treeQuery.slice(prefixes.command.length).trim() : treeQuery.trim()
    }
    return parsed.query
  })

  let filteredCommands = $derived.by(() => {
    if (activeMode !== 'command') return []
    const q = commandFilterText.toLowerCase()
    if (!q) return commands
    return commands.filter((cmd) => `${cmd.category ?? ''} ${cmd.label}`.toLowerCase().includes(q))
  })

  let filteredHeadings = $derived.by(() => {
    if (activeMode !== 'heading' || activeDocumentKind !== 'markdown') return []
    const q = parsed.query.toLowerCase()
    if (!q) return activeHeadings
    return activeHeadings.filter((h) => h.label.toLowerCase().includes(q))
  })

  let parsedLineNumber = $derived.by<number | null>(() => {
    if (activeMode !== 'line') return null
    const trimmed = parsed.query
    if (!/^\d+$/.test(trimmed)) return null
    const num = Number(trimmed)
    if (!Number.isSafeInteger(num) || num < 1) return null
    if (activeDocumentLines !== null && num > activeDocumentLines) return null
    return num
  })

  let modeLabel = $derived.by(() => {
    if (parsed.escaped) return 'Files (literal)'
    switch (activeMode) {
      case 'command': return 'Commands'
      case 'content': return 'Content'
      case 'metadata': return 'Metadata'
      case 'heading': return 'Headings'
      case 'line': return 'Go to line'
      default: return 'Files'
    }
  })

  let inputAriaLabel = $derived(
    activeMode === 'content'
      ? 'Search file content'
      : activeMode === 'metadata'
        ? 'Filter notes by metadata'
        : activeMode === 'command'
          ? 'Run command'
          : activeMode === 'heading'
            ? 'Jump to heading'
            : activeMode === 'line'
              ? 'Go to line number'
              : 'Search files',
  )

  let inputPlaceholder = $derived(
    !workspaceId
      ? `Type ${prefixes.command} for commands`
      : `Search files or type ${prefixes.command} for commands`,
  )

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
    options?: { replace?: boolean },
  ) {
    if (moving) return
    if (document.activeElement instanceof HTMLElement && !rootEl?.contains(document.activeElement)) {
      previousFocus = document.activeElement
    }
    if (!workspaceId || initialMode === 'command') {
      treeQuery = prefixes.command
      activeItemIndex = 0
      replaceOpen = false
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
        replaceOpen = Boolean(options.replace)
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
      replaceOpen = false
      openDropdown()
      await tick()
      focusInputAtEnd()
      return
    }
    if (initialMode === 'name' || initialMode === 'file') {
      if (parsed.mode !== 'file') {
        treeQuery = ''
      }
      replaceOpen = false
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
    if (workspaceId && activeMode === 'metadata' && !metadataLoading && !metadataAwaitingValue) {
      const query = parsed.query
      if (query === '' ? (!metadataLoaded || metadataStale) : (!metadataQueryLoaded || metadataStale)) {
        runMetadataSearch(true)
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
    if (mode !== 'content') replaceOpen = false
    dropdownOpen = true
    void tick().then(() => focusInputAtEnd())
  }

  onDestroy(() => {
    clearTimeout(searchTimer)
    searchToken += 1
    clearTimeout(metadataTimer)
    metadataToken += 1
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
      resetReplaceState()
      replaceOpen = false
      replaceQuery = ''
      searchResults = []
      contentResults = []
      searchStatus = ''
      searchError = false
      resetMetadataState()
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
        clearReplacePreview()
        if (workspaceId) {
          void window.pywebview?.api?.cancel_workspace_content_search?.(workspaceId)?.catch(() => {})
        }
      }
      if (prevMode === 'metadata' && nextMode !== 'metadata') {
        resetMetadataState()
      }
      if (nextMode === 'metadata' && dropdownOpen && workspaceId) {
        resetMetadataState()
        runMetadataSearch(parsed.query === '')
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
        metadataStale = true
        return
      }
      if (!metadataAwaitingValue) {
        runMetadataSearch(true)
      }
    })
  })

  function resetMetadataState() {
    clearTimeout(metadataTimer)
    metadataTimer = undefined
    metadataToken += 1
    metadataLoading = false
    metadataLoaded = false
    metadataQueryLoaded = false
    metadataReady = true
    metadataResults = []
    metadataTotal = 0
    metadataTruncated = false
    metadataError = null
    metadataAwaitingValue = false
    metadataStale = false
    metadataFacets = { ready: true, property_keys: [], tags: [], malformed_notes: [] }
    metadataMalformed = []
  }

  function noteBadges(match: MetadataNoteMatch): { props: { key: string; value: string }[]; tags: string[]; overflow: number } {
    const propCap = Math.max(0, maxMetadataBadges - Math.min(match.tags.length, 3))
    const props = match.properties.slice(0, propCap)
    const tagCap = Math.max(0, maxMetadataBadges - props.length)
    const tags = match.tags.slice(0, tagCap)
    const overflow = (match.properties.length - props.length) + (match.tags.length - tags.length)
    return { props, tags, overflow }
  }

  function runMetadataSearch(immediate = false) {
    clearTimeout(metadataTimer)
    metadataTimer = undefined
    const token = ++metadataToken
    const id = workspaceId
    if (!id || activeMode !== 'metadata') return
    const query = parsed.query
    metadataError = null
    metadataAwaitingValue = false
    metadataStale = false
    if (!query) {
      metadataResults = []
      metadataTotal = 0
      metadataTruncated = false
      metadataQueryLoaded = false
      const facetsApi = window.pywebview?.api?.list_metadata_facets
      if (!facetsApi) {
        metadataLoading = false
        metadataLoaded = true
        metadataReady = true
        metadataError = 'Metadata filter is unavailable.'
        return
      }
      metadataLoading = true
      void (async () => {
        try {
          const result = await facetsApi(id)
          if (token !== metadataToken || id !== workspaceId || activeMode !== 'metadata' || parsed.query !== '') return
          metadataFacets = result
          metadataReady = result.ready
          metadataMalformed = result.malformed_notes ?? []
          metadataError = null
          metadataLoaded = true
        } catch (error) {
          if (token !== metadataToken || id !== workspaceId || activeMode !== 'metadata' || parsed.query !== '') return
          metadataReady = true
          metadataLoaded = true
          metadataError = 'Could not load metadata facets.'
          console.error(error)
        } finally {
          if (token === metadataToken) metadataLoading = false
        }
      })()
      return
    }
    const queryApi = window.pywebview?.api?.query_note_metadata
    if (!queryApi) {
      metadataLoading = false
      metadataQueryLoaded = true
      metadataReady = true
      metadataResults = []
      metadataTotal = 0
      metadataTruncated = false
      metadataMalformed = []
      metadataError = 'Metadata filter is unavailable.'
      return
    }
    metadataLoading = true
    const execute = async () => {
      try {
        const result = await queryApi(id, query)
        if (token !== metadataToken || id !== workspaceId || activeMode !== 'metadata' || parsed.query !== query) return
        metadataReady = result.ready
        metadataResults = result.results ?? []
        metadataTotal = result.total ?? metadataResults.length
        metadataTruncated = Boolean(result.truncated)
        metadataError = result.error ?? null
        metadataMalformed = result.malformed_notes ?? []
        metadataQueryLoaded = true
      } catch (error) {
        if (token !== metadataToken || id !== workspaceId || activeMode !== 'metadata' || parsed.query !== query) return
        metadataReady = true
        metadataQueryLoaded = true
        metadataResults = []
        metadataTotal = 0
        metadataTruncated = false
        metadataError = 'Metadata search failed.'
        console.error(error)
      } finally {
        if (token === metadataToken) metadataLoading = false
      }
    }
    if (immediate) {
      void execute()
    } else {
      metadataTimer = setTimeout(() => {
        metadataTimer = undefined
        void execute()
      }, 120)
    }
  }

  function formatMetadataPropertyKey(key: string): string {
    if (/[\s:=~"']|^#/.test(key)) {
      return `"${key.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
    }
    return key
  }

  async function applyMetadataPropertyFacet(key: string) {
    clearTimeout(metadataTimer)
    metadataTimer = undefined
    metadataToken += 1
    metadataLoading = false
    metadataQueryLoaded = false
    metadataResults = []
    metadataTotal = 0
    metadataTruncated = false
    metadataError = null
    metadataAwaitingValue = true
    const token = `${formatMetadataPropertyKey(key)}=`
    const trimmed = parsed.query
    treeQuery = `${prefixes.metadata}${trimmed ? `${trimmed} ${token}` : token}`
    dropdownOpen = true
    await tick()
    focusInputAtEnd()
  }

  async function applyMetadataTagFacet(tag: string) {
    const token = `#${tag}`
    const trimmed = parsed.query
    if (metadataAwaitingValue && trimmed) {
      treeQuery = `${prefixes.metadata}${token} ${trimmed}`
      dropdownOpen = true
      await tick()
      focusInputAtEnd()
      return
    }
    treeQuery = `${prefixes.metadata}${trimmed ? `${trimmed} ${token}` : token}`
    dropdownOpen = true
    runMetadataSearch(true)
    await tick()
    searchInput?.focus()
  }

  function parseExtensionFilter(): string[] | null {
    const parsedList = extensionFilter
      .split(/[\s,]+/)
      .map((part) => part.trim())
      .filter(Boolean)
    return parsedList.length > 0 ? parsedList : null
  }

  function resetReplaceState() {
    replaceToken += 1
    replaceToken += 1
    replaceApplyToken += 1
    replaceLoading = false
    replaceApplying = false
    replacePreview = null
    replaceSelected = {}
    replaceStatus = ''
    replaceError = false
    replaceFailures = []
  }

  function clearReplacePreview() {
    if (replacePreview || replaceStatus || replaceLoading) {
      replaceToken += 1
      replaceLoading = false
      replacePreview = null
      replaceSelected = {}
      if (!replaceApplying) {
        replaceStatus = ''
        replaceError = false
        replaceFailures = []
      }
    }
  }

  function toggleReplace() {
    replaceOpen = !replaceOpen
    dropdownOpen = true
    if (!replaceOpen) {
      resetReplaceState()
    }
  }

  async function runReplacePreview() {
    const id = workspaceId
    const query = parsed.rawQuery
    if (!id || activeMode !== 'content' || !query || replaceApplying) return
    const previewApi = window.pywebview?.api?.preview_workspace_replace
    if (!previewApi) {
      replaceError = true
      replaceStatus = 'Workspace replace is unavailable.'
      return
    }
    const token = ++replaceToken
    replaceLoading = true
    replacePreview = null
    replaceSelected = {}
    replaceStatus = ''
    replaceError = false
    replaceFailures = []
    const activeCaseMode = caseMode
    const activeRegexMode = regexMode
    const activePathFilter = pathFilter.trim() || null
    const activeExtensions = parseExtensionFilter()
    const dirtyPaths = (getDirtySnapshots?.() ?? []).map((snapshot) => snapshot.path)
    try {
      const result = await previewApi(
        id,
        query,
        replaceQuery,
        activeCaseMode,
        activePathFilter,
        activeExtensions,
        activeRegexMode,
        dirtyPaths,
      )
      if (token !== replaceToken || id !== workspaceId || activeMode !== 'content') return
      replacePreview = result
      if (result.error) {
        replaceError = true
        replaceStatus = result.error
        return
      }
      const initialSelection: Record<string, boolean> = {}
      for (const file of result.files) initialSelection[file.path] = true
      replaceSelected = initialSelection
      if (result.files.length === 0) {
        replaceStatus = 'No matches to replace.'
      } else if (result.truncated) {
        replaceStatus = 'Showing the first 500 matching files.'
      }
    } catch (error) {
      if (token === replaceToken && id === workspaceId) {
        replaceError = true
        replaceStatus = 'Replace preview failed.'
      }
      console.error(error)
    } finally {
      if (token === replaceToken) replaceLoading = false
    }
  }

  async function applyReplacePreview() {
    const id = workspaceId
    const query = parsed.rawQuery
    const targets = selectedReplaceTargets
    if (!id || !replacePreview || targets.length === 0 || replaceApplying) return
    const applyApi = window.pywebview?.api?.apply_workspace_replace
    if (!applyApi) {
      replaceError = true
      replaceStatus = 'Workspace replace is unavailable.'
      return
    }
    const token = ++replaceApplyToken
    replaceApplying = true
    replaceError = false
    replaceStatus = 'Applying replacements...'
    try {
      const result = await applyApi(id, query, replaceQuery, targets, caseMode, regexMode)
      if (id !== workspaceId) return
      if (token === replaceApplyToken) {
        replacePreview = null
        replaceSelected = {}
        if (result.updated.length > 0) {
          onFilesReplaced?.(result.updated)
        }
        if (result.failures.length > 0) {
          replaceError = true
          replaceFailures = result.failures
          replaceStatus = `Replaced ${result.total_replacements} match(es) in ${result.updated.length} file(s); ${result.failures.length} file(s) failed.`
        } else {
          replaceError = false
          replaceStatus = `Replaced ${result.total_replacements} match(es) in ${result.updated.length} file(s).`
        }
        if (activeMode === 'content' && parsed.rawQuery.length > 0) {
          searchFiles()
        }
      } else if (result.updated.length > 0) {
        onFilesReplaced?.(result.updated)
      }
    } catch (error) {
      if (token === replaceApplyToken && id === workspaceId) {
        replaceError = true
        replaceStatus = 'Replace failed.'
      }
      console.error(error)
    } finally {
      if (token === replaceApplyToken) replaceApplying = false
    }
  }

  function searchFiles() {
    if (activeMode === 'metadata') {
      runMetadataSearch(false)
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
    const activeExtensions = parseExtensionFilter()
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
    clearReplacePreview()
    if (activeMode === 'content' && parsed.rawQuery.length > 0) {
      searchFiles()
    }
  }

  function toggleRegexMode() {
    regexMode = !regexMode
    dropdownOpen = true
    clearReplacePreview()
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
    clearReplacePreview()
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

  function keyboardContextCoords(el: HTMLElement): { x: number; y: number } {
    const rect = el.getBoundingClientRect()
    return { x: Math.round(rect.left + Math.min(rect.width / 2, 48)), y: Math.round(rect.bottom + 2) }
  }

  function isContextMenuShortcut(event: KeyboardEvent): boolean {
    return event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')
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
        clearReplacePreview()
        if (activeMode === lastActiveMode) searchFiles()
      }}
    />
    {#if dropdownOpen && !moving}
      <span class="cmd-mode-label" aria-live="polite">{modeLabel}</span>
    {/if}
  </div>

  {#if dropdownOpen && !moving}
    <div class="cmd-search-dropdown" role="region" aria-label="Search results and filters">
      {#if activeMode === 'content'}
        <div class="cmd-search-header" role="group" aria-label="Search options">
          <div class="cmd-search-header-actions">
            <button
              type="button"
              class="search-case-button"
              aria-label="Match case"
              title="Match case"
              aria-pressed={caseMode === 'match_case'}
              onclick={toggleCaseMode}
            >Aa</button>
            <button
              type="button"
              class="search-case-button"
              aria-label="Use regular expression"
              title="Use regular expression"
              aria-pressed={regexMode}
              onclick={toggleRegexMode}
            >.*</button>
            <button
              type="button"
              class="search-case-button"
              class:has-active-filters={hasActiveContentFilters}
              aria-label="Filter by path or extension"
              title="Filter by path or extension"
              aria-pressed={filtersOpen || hasActiveContentFilters}
              onclick={toggleFilters}
            ><Icon name="sort" size={12} /></button>
            <button
              type="button"
              class="search-case-button"
              aria-label="Find and replace"
              title="Find and replace"
              aria-pressed={replaceOpen}
              onclick={toggleReplace}
            ><Icon name="pencil" size={12} /></button>
          </div>
        </div>
      {/if}

      {#if activeMode === 'content' && replaceOpen}
        <div class="cmd-search-replace-bar" role="group" aria-label="Workspace replace">
          <input
            type="text"
            class="cmd-search-filter-input"
            aria-label="Replace with"
            placeholder="Replace with..."
            bind:value={replaceQuery}
            oninput={clearReplacePreview}
            onkeydown={(event) => {
              if (event.key === 'Enter' && parsed.rawQuery && !replaceLoading && !replaceApplying) {
                event.preventDefault()
                void runReplacePreview()
              }
            }}
          />
          <button
            type="button"
            class="cmd-replace-btn"
            disabled={!parsed.rawQuery || replaceLoading || replaceApplying}
            onclick={() => void runReplacePreview()}
          >{replaceLoading ? 'Previewing...' : 'Preview'}</button>
        </div>
      {/if}

      {#if activeMode === 'content' && (filtersOpen || hasActiveContentFilters)}
        <div class="cmd-search-filters" role="group" aria-label="Content search filters">
          <input
            type="text"
            class="cmd-search-filter-input"
            aria-label="Filter by path"
            placeholder="Path (e.g. docs/)"
            bind:value={pathFilter}
            oninput={handleContentFilterInput}
          />
          <input
            type="text"
            class="cmd-search-filter-input"
            aria-label="Filter by extensions"
            placeholder="Ext (e.g. .md, .py)"
            bind:value={extensionFilter}
            oninput={handleContentFilterInput}
          />
        </div>
      {/if}

      <div class="cmd-search-body search-results">
        {#if activeMode === 'command'}
          {#if filteredCommands.length === 0}
            <p class="cmd-search-status" role="status">No matching commands.</p>
          {:else}
            <div class="cmd-palette-list" role="listbox" aria-label="Commands">
              {#each filteredCommands as cmd, idx (cmd.id)}
                <button
                  type="button"
                  role="option"
                  aria-selected={idx === activeItemIndex}
                  class="cmd-palette-item"
                  class:active={idx === activeItemIndex}
                  disabled={cmd.disabled}
                  onpointerenter={() => { activeItemIndex = idx }}
                  onfocus={() => { activeItemIndex = idx }}
                  onclick={() => void runCommand(cmd)}
                >
                  <span class="cmd-palette-text">
                    {#if cmd.category}<span class="cmd-palette-cat">{cmd.category}:</span>{/if}
                    <span class="cmd-palette-label">{cmd.label}</span>
                  </span>
                  {#if cmd.shortcut}<kbd class="cmd-palette-shortcut">{cmd.shortcut}</kbd>{/if}
                </button>
              {/each}
            </div>
          {/if}
        {:else if activeMode === 'heading'}
          {#if activeDocumentKind !== 'markdown'}
            <p class="cmd-search-status" role="status">Heading search is only available for Markdown notes.</p>
          {:else if filteredHeadings.length === 0}
            <p class="cmd-search-status" role="status">No matching headings.</p>
          {:else}
            <div class="cmd-palette-list" role="listbox" aria-label="Headings">
              {#each filteredHeadings as heading, idx (heading.id)}
                <button
                  type="button"
                  role="option"
                  aria-selected={idx === activeItemIndex}
                  class="cmd-palette-item"
                  class:active={idx === activeItemIndex}
                  onpointerenter={() => { activeItemIndex = idx }}
                  onfocus={() => { activeItemIndex = idx }}
                  onclick={() => jumpToHeadingItem(heading.id)}
                >
                  <span class="cmd-palette-text">
                    <span class="cmd-palette-label">{heading.label}</span>
                  </span>
                  <kbd class="cmd-palette-shortcut">H{heading.level}</kbd>
                </button>
              {/each}
            </div>
          {/if}
        {:else if activeMode === 'line'}
          {#if !activeDocumentKind}
            <p class="cmd-search-status" role="status">Open a file to jump to a line.</p>
          {:else if parsed.query === ''}
            <p class="cmd-search-status" role="status">
              {activeDocumentLines !== null ? `Enter a line number (1–${activeDocumentLines}).` : 'Enter a line number.'}
            </p>
          {:else if parsedLineNumber === null}
            <p class="cmd-search-status" role="status">
              {activeDocumentLines !== null ? `Enter a valid line between 1 and ${activeDocumentLines}.` : 'Enter a valid positive line number.'}
            </p>
          {:else}
            <button
              type="button"
              class="cmd-palette-item active"
              onclick={() => jumpToLineItem(parsedLineNumber)}
            >
              <span class="cmd-palette-text">
                <span class="cmd-palette-label">Go to line {parsedLineNumber}</span>
              </span>
              <kbd class="cmd-palette-shortcut">Enter</kbd>
            </button>
          {/if}
        {:else if activeMode === 'content' && replaceOpen && (replacePreview || replaceStatus)}
          <div class="cmd-replace-panel">
            {#if replaceStatus}
              <p class={replaceError ? 'cmd-search-alert' : 'cmd-search-status'} role={replaceError ? 'alert' : 'status'}>{replaceStatus}</p>
            {/if}
            {#if replaceFailures.length > 0}
              <div class="cmd-replace-files" role="region" aria-label="Files that failed to replace" style="max-height: min(28vh, 220px); overflow-y: auto;">
                <div role="list" aria-label="Replace failures" style="display: flex; flex-direction: column; gap: 6px;">
                  {#each replaceFailures as failure, index (`${failure.path}:${index}`)}
                    <div class="cmd-replace-file" role="listitem" style="flex: none;">
                      <div class="cmd-replace-file-header" style="cursor: default;">
                        <Icon name={fileIconFor(failure.path)} size={13} class={`file-icon-${fileIconFor(failure.path)}`} />
                        <span class="cmd-replace-file-path" title={failure.path} style="white-space: normal; overflow-wrap: anywhere;">{failure.path}</span>
                      </div>
                      <div class="cmd-replace-diff" style="overflow-wrap: anywhere;">{failure.error}</div>
                    </div>
                  {/each}
                </div>
              </div>
            {/if}
            {#if replacePreview && !replacePreview.error}
              {#if replacePreview.skipped_dirty.length > 0}
                <p class="cmd-replace-warning" role="note">
                  Skipped unsaved file(s): {replacePreview.skipped_dirty.join(', ')}
                </p>
              {/if}
              {#if replacePreview.files.length > 0}
                <div class="cmd-replace-summary">
                  <span>{selectedReplaceMatchCount} {selectedReplaceMatchCount === 1 ? 'match' : 'matches'} in {selectedReplaceTargets.length} {selectedReplaceTargets.length === 1 ? 'file' : 'files'}</span>
                  <div class="cmd-replace-actions">
                    <button
                      type="button"
                      class="cmd-replace-btn cmd-replace-btn-primary"
                      disabled={selectedReplaceTargets.length === 0 || replaceApplying}
                      onclick={() => void applyReplacePreview()}
                    >{replaceApplying ? 'Replacing...' : 'Replace all'}</button>
                    <button
                      type="button"
                      class="cmd-replace-btn"
                      disabled={replaceApplying}
                      onclick={resetReplaceState}
                    >Cancel</button>
                  </div>
                </div>
                <div class="cmd-replace-files">
                  {#each replacePreview.files as file (file.path)}
                    <div class="cmd-replace-file">
                      <label class="cmd-replace-file-header">
                        <input type="checkbox" bind:checked={replaceSelected[file.path]} disabled={replaceApplying} />
                        <Icon name={fileIconFor(file.path)} size={13} class={`file-icon-${fileIconFor(file.path)}`} />
                        <span class="cmd-replace-file-path">{file.path}</span>
                        <span class="cmd-replace-file-count">{file.match_count}</span>
                      </label>
                      {#if file.previews.length > 0}
                        <div class="cmd-replace-diff">
                          {#each file.previews as preview (`${file.path}:${preview.line}`)}
                            <div class="cmd-replace-line">
                              <span class="cmd-replace-line-num">L{preview.line}</span>
                              <div class="cmd-replace-line-changes">
                                <div class="cmd-replace-before">- {preview.before}</div>
                                <div class="cmd-replace-after">+ {preview.after}</div>
                              </div>
                            </div>
                          {/each}
                        </div>
                      {/if}
                    </div>
                  {/each}
                </div>
              {/if}
            {/if}
          </div>
        {:else if activeMode === 'metadata'}
          {#if parsed.query === ''}
            {#if metadataError}
              <p class="cmd-search-alert" role="alert">{metadataError}</p>
            {:else if !metadataReady || (metadataLoading && !metadataLoaded && indexState === 'scanning')}
              <p class="cmd-search-status" role="status">Indexing workspace...</p>
            {:else if metadataLoading && !metadataLoaded}
              <p class="cmd-search-status" role="status">Loading metadata...</p>
            {:else if metadataFacets.tags.length === 0 && metadataFacets.property_keys.length === 0 && metadataMalformed.length === 0}
              <p class="cmd-search-status" role="status">No tags or frontmatter properties indexed yet.</p>
            {:else}
              {#if metadataFacets.tags.length > 0 || metadataFacets.property_keys.length > 0}
                <div class="metadata-facets">
                  {#if metadataFacets.tags.length > 0}
                    <div class="metadata-facet-group">
                      <h3 class="metadata-facet-title">Tags</h3>
                      <div class="metadata-facet-list">
                        {#each metadataFacets.tags as item (item.tag)}
                          <button
                            type="button"
                            class="metadata-chip"
                            title={`Filter by #${item.tag}`}
                            onclick={() => applyMetadataTagFacet(item.tag)}
                          >
                            <span class="metadata-chip-label">#{item.tag}</span>
                            <span class="metadata-chip-count">{item.count}</span>
                          </button>
                        {/each}
                      </div>
                    </div>
                  {/if}
                  {#if metadataFacets.property_keys.length > 0}
                    <div class="metadata-facet-group">
                      <h3 class="metadata-facet-title">Properties</h3>
                      <div class="metadata-facet-list">
                        {#each metadataFacets.property_keys as item (item.key)}
                          <button
                            type="button"
                            class="metadata-chip"
                            title={`Filter by ${item.key}=`}
                            onclick={() => applyMetadataPropertyFacet(item.key)}
                          >
                            <span class="metadata-chip-label">{item.key}=</span>
                            <span class="metadata-chip-count">{item.count}</span>
                          </button>
                        {/each}
                      </div>
                    </div>
                  {/if}
                </div>
              {/if}
              {#if metadataMalformed.length > 0}
                <section class="metadata-malformed" aria-label="Malformed frontmatter">
                  <h3 class="metadata-malformed-title">Malformed frontmatter</h3>
                  {#each metadataMalformed as item (item.path)}
                    <button
                      type="button"
                      class="metadata-malformed-item"
                      title={item.error}
                      onclick={(event) => openSearchResult(item.path, false, event.ctrlKey || event.metaKey)}
                      onmousedown={(event) => { if (event.button === 1 && !isKnownExternalFile(item.path)) event.preventDefault() }}
                      onauxclick={(event) => { if (event.button === 1 && !isKnownExternalFile(item.path)) { event.preventDefault(); void openSearchResult(item.path, false, true) } }}
                      oncontextmenu={(event) => openMouseContext(event, { kind: 'file', path: item.path })}
                      onkeydown={(event) => handleEntryShortcut(event, { kind: 'file', path: item.path })}
                    >
                      <Icon name={fileIconFor(item.path)} size={14} class={`file-icon-${fileIconFor(item.path)}`} />
                      <span>{item.path}</span>
                    </button>
                  {/each}
                </section>
              {/if}
            {/if}
          {:else}
            {#if metadataError}
              <p class="cmd-search-alert" role="alert">{metadataError}</p>
            {:else if !metadataReady}
              <p class="cmd-search-status" role="status">Indexing workspace...</p>
            {:else if metadataAwaitingValue}
              <p class="cmd-search-status" role="status">Type a value to filter notes.</p>
            {:else if metadataLoading && (!metadataQueryLoaded || metadataResults.length === 0)}
              <p class="cmd-search-status" role="status">{indexState === 'scanning' ? 'Indexing workspace...' : 'Searching...'}</p>
            {:else if metadataResults.length === 0}
              <p class="cmd-search-status" role="status">No matching notes.</p>
            {:else}
              <p class="cmd-search-status" role="status">
                {metadataTruncated
                  ? `${metadataTotal} matches (showing first ${metadataResults.length})`
                  : `${metadataTotal} ${metadataTotal === 1 ? 'match' : 'matches'}`}
              </p>
              {#each metadataResults as match (match.path)}
                {@const badges = noteBadges(match)}
                <button
                  type="button"
                  class="search-result search-content-result search-metadata-result"
                  title={match.path}
                  onclick={(event) => openSearchResult(match.path, false, event.ctrlKey || event.metaKey)}
                  onmousedown={(event) => { if (event.button === 1 && !isKnownExternalFile(match.path)) event.preventDefault() }}
                  onauxclick={(event) => { if (event.button === 1 && !isKnownExternalFile(match.path)) { event.preventDefault(); void openSearchResult(match.path, false, true) } }}
                  oncontextmenu={(event) => openMouseContext(event, { kind: 'file', path: match.path })}
                  onkeydown={(event) => handleEntryShortcut(event, { kind: 'file', path: match.path })}
                >
                  <span class="search-result-header">
                    <Icon name={fileIconFor(match.path)} class={`file-icon-${fileIconFor(match.path)}`} />
                    <span class="search-result-path">{match.path}</span>
                  </span>
                  {#if badges.props.length > 0 || badges.tags.length > 0}
                    <span class="metadata-result-meta">
                      {#each badges.props as prop, index (`${index}:${prop.key}\0${prop.value}`)}
                        <span class="metadata-badge" title={`${prop.key}=${prop.value}`}>{prop.key}={prop.value}</span>
                      {/each}
                      {#each badges.tags as tag, index (`${index}:${tag}`)}
                        <span class="metadata-badge metadata-badge-tag" title={`#${tag}`}>#{tag}</span>
                      {/each}
                      {#if badges.overflow > 0}
                        <span class="metadata-badge metadata-badge-more">+{badges.overflow}</span>
                      {/if}
                    </span>
                  {/if}
                </button>
              {/each}
            {/if}
            {#if metadataReady && metadataMalformed.length > 0}
              <section class="metadata-malformed" aria-label="Malformed frontmatter">
                <h3 class="metadata-malformed-title">Malformed frontmatter</h3>
                {#each metadataMalformed as item (item.path)}
                  <button
                    type="button"
                    class="metadata-malformed-item"
                    title={item.error}
                    onclick={(event) => openSearchResult(item.path, false, event.ctrlKey || event.metaKey)}
                    onmousedown={(event) => { if (event.button === 1 && !isKnownExternalFile(item.path)) event.preventDefault() }}
                    onauxclick={(event) => { if (event.button === 1 && !isKnownExternalFile(item.path)) { event.preventDefault(); void openSearchResult(item.path, false, true) } }}
                    oncontextmenu={(event) => openMouseContext(event, { kind: 'file', path: item.path })}
                    onkeydown={(event) => handleEntryShortcut(event, { kind: 'file', path: item.path })}
                  >
                    <Icon name={fileIconFor(item.path)} size={14} class={`file-icon-${fileIconFor(item.path)}`} />
                    <span>{item.path}</span>
                  </button>
                {/each}
              </section>
            {/if}
          {/if}
        {:else if activeMode === 'content' ? parsed.rawQuery.length > 0 : parsed.query.length > 0}
          {#if searchStatus}
            <p class={searchError ? 'cmd-search-alert' : 'cmd-search-status'} role={searchError ? 'alert' : 'status'}>{searchStatus}</p>
          {/if}
          {#if activeMode === 'file'}
            {#each searchResults as result (result.path)}
              <button
                type="button"
                class="search-result"
                title={result.path}
                onclick={(event) => openSearchResult(result.path, result.is_directory, event.ctrlKey || event.metaKey)}
                onmousedown={(event) => { if (event.button === 1 && !result.is_directory && !isKnownExternalFile(result.path)) event.preventDefault() }}
                onauxclick={(event) => { if (event.button === 1 && !result.is_directory && !isKnownExternalFile(result.path)) { event.preventDefault(); void openSearchResult(result.path, false, true) } }}
                oncontextmenu={(event) => openMouseContext(event, result.is_directory ? { kind: 'folder', path: result.path } : { kind: 'file', path: result.path })}
                onkeydown={(event) => handleEntryShortcut(event, result.is_directory ? { kind: 'folder', path: result.path } : { kind: 'file', path: result.path })}
              ><Icon name={result.is_directory ? 'chevron-right' : fileIconFor(result.path)} class={result.is_directory ? '' : `file-icon-${fileIconFor(result.path)}`} /><span>{result.path}</span></button>
            {/each}
          {:else}
            {#each contentResults as hit (`${hit.path}:${hit.line}:${hit.column}`)}
              <button
                type="button"
                class="search-result search-content-result"
                title={`${hit.path}:${hit.line}:${hit.column}`}
                onclick={(event) => openSearchResult(hit.path, false, event.ctrlKey || event.metaKey, { line: hit.line, column: hit.column })}
                onmousedown={(event) => { if (event.button === 1 && !isKnownExternalFile(hit.path)) event.preventDefault() }}
                onauxclick={(event) => { if (event.button === 1 && !isKnownExternalFile(hit.path)) { event.preventDefault(); void openSearchResult(hit.path, false, true, { line: hit.line, column: hit.column }) } }}
                oncontextmenu={(event) => openMouseContext(event, { kind: 'file', path: hit.path })}
                onkeydown={(event) => handleEntryShortcut(event, { kind: 'file', path: hit.path })}
              >
                <span class="search-result-header">
                  <Icon name={fileIconFor(hit.path)} class={`file-icon-${fileIconFor(hit.path)}`} />
                  <span class="search-result-path">{hit.path}</span>
                  <span class="search-result-line">:{hit.line}</span>
                </span>
                <span class="search-result-excerpt">{hit.excerpt}</span>
              </button>
            {/each}
          {/if}
        {:else if activeMode === 'file' && treeQuery === ''}
          <div class="cmd-mode-hints" aria-label="Search modes">
            {#each PALETTE_MODE_DEFINITIONS as def (def.id)}
              <button
                type="button"
                class="cmd-mode-hint-row"
                onclick={() => selectModeHint(def.id)}
              >
                <span class="cmd-mode-hint-left">
                  <kbd class="cmd-mode-prefix-badge">{prefixes[def.id]}</kbd>
                  <span class="cmd-mode-hint-label">{def.label}</span>
                  <span class="cmd-mode-hint-desc">{def.description}</span>
                </span>
                {#if modeShortcuts[def.id]}
                  <kbd class="cmd-palette-shortcut">{modeShortcuts[def.id]}</kbd>
                {/if}
              </button>
            {/each}
            <p class="cmd-search-status">Start with <code>\</code> to search filenames beginning with a prefix character.</p>
          </div>
        {:else}
          <p class="cmd-search-status" role="status">
            {activeMode === 'content' ? 'Type to search text across files.' : 'Type to search file and folder names.'}
          </p>
        {/if}
      </div>
    </div>
  {/if}
</div>
