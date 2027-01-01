<script module lang="ts">
  export type SortMode = 'alphabetic' | 'alphabetic_desc' | 'modified' | 'modified_asc' | 'created' | 'created_asc'
  export type FileTreeItem = { name: string; is_directory: boolean; modified_time: number | null; created_time?: number | null }
  export type DirectorySnapshot = {
    workspace_id: string
    path: string
    items: FileTreeItem[] | null
    loading: boolean
    stale: boolean
    error: string | null
  }
  export type TreeContextTarget =
    | { kind: 'file'; path: string }
    | { kind: 'folder'; path: string }
    | { kind: 'empty' }
</script>

<script lang="ts">
  import { onDestroy, tick, untrack, type Snippet } from 'svelte'
  import Icon from './Icon.svelte'
  import PopupMenu from './PopupMenu.svelte'
  import PanelResizeHandle from './PanelResizeHandle.svelte'
  import { isKnownExternalFile, isMarkdownPath } from '../app/fileActions'
  import type { FileIconId } from './fileIcons'

  type TreeRow =
    | { kind: 'item'; path: string; item: FileTreeItem; depth: number }
    | { kind: 'create'; parent: string; entryKind: 'note' | 'folder'; depth: number }
    | { kind: 'status'; path: string; message: string; depth: number; error: boolean }

  const sortGroups: { mode: SortMode; label: string }[][] = [
    [
      { mode: 'alphabetic', label: 'File name (A to Z)' },
      { mode: 'alphabetic_desc', label: 'File name (Z to A)' },
    ],
    [
      { mode: 'modified', label: 'Modified time (new to old)' },
      { mode: 'modified_asc', label: 'Modified time (old to new)' },
    ],
    [
      { mode: 'created', label: 'Created time (new to old)' },
      { mode: 'created_asc', label: 'Created time (old to new)' },
    ],
  ]

  let {
    open,
    width,
    workspaceId,
    loadingWorkspace,
    directories,
    expandedFolders,
    sortMode,
    activeFileKey,
    watcherError,
    creating,
    moving,
    inlineCreate = null,
    fileIconFor,
    normalizePathKey,
    onResize,
    onOpenFile,
    onToggleFolder,
    onChangeSort,
    onRefresh,
    onCreateEntry,
    onCollapseAll,
    onSubmitInlineCreate,
    onCancelInlineCreate,
    onDeleteEntry,
    onDropMove,
    onContextMenu,
    footer,
  }: {
    open: boolean
    width: number
    workspaceId: string | null
    loadingWorkspace: boolean
    directories: Record<string, DirectorySnapshot>
    expandedFolders: string[]
    sortMode: SortMode
    activeFileKey: string | null
    watcherError: string | null
    creating: boolean
    moving: boolean
    inlineCreate?: { kind: 'note' | 'folder'; parent: string } | null
    fileIconFor: (name: string) => FileIconId
    normalizePathKey: (path: string) => string
    onResize: (width: number) => void
    onOpenFile: (path: string, newTab: boolean) => void | Promise<void>
    onToggleFolder: (path: string) => void | Promise<void>
    onChangeSort: (mode: SortMode) => void | Promise<void>
    onRefresh: (path: string | null) => void | Promise<void>
    onCreateEntry: (kind: 'note' | 'folder') => void | Promise<void>
    onCollapseAll?: () => void
    onSubmitInlineCreate?: (kind: 'note' | 'folder', parent: string, name: string) => void | Promise<void>
    onCancelInlineCreate?: () => void
    onDeleteEntry: (path: string, isDirectory: boolean) => void | Promise<void>
    onDropMove?: (source: string, targetDir: string, isDirectory: boolean) => void | Promise<void>
    onContextMenu: (target: TreeContextTarget, x: number, y: number, trigger: HTMLElement) => void
    footer?: Snippet
  } = $props()

  const rowHeight = 28
  const overscan = 8
  const refreshIndicatorDelay = 400
  const hoverExpandDelay = 550
  const TREE_DRAG_MIME = 'application/x-pynepad-tree-entry'

  let sortMenuOpen = $state(false)
  let scrollTop = $state(0)
  let viewportHeight = $state(0)
  let viewport: HTMLDivElement | undefined = $state()
  let inlineInputEl: HTMLInputElement | undefined = $state()
  let inlineName = $state('')
  let inlineSettled = false
  let showWorkspaceLoading = $state(false)
  let delayedRefreshes = $state<string[]>([])
  let dragSource = $state<{ path: string; isDirectory: boolean } | null>(null)
  let dropTarget = $state<{ kind: 'folder'; path: string } | { kind: 'root' } | null>(null)
  const refreshTimers = new Map<string, ReturnType<typeof setTimeout>>()
  let hoverExpandTimer: ReturnType<typeof setTimeout> | null = null
  let hoverExpandPath = ''

  let rootDirectory = $derived(directories[''])
  let expandedSet = $derived(new Set(expandedFolders))
  let workspaceLoadingPending = $derived(loadingWorkspace || Boolean(rootDirectory?.loading && rootDirectory.items === null))
  let visibleTree = $derived(buildVisibleTree())
  let startRow = $derived(Math.max(0, Math.min(visibleTree.length, Math.floor(scrollTop / rowHeight) - overscan)))
  let endRow = $derived(Math.min(visibleTree.length, Math.ceil((scrollTop + viewportHeight) / rowHeight) + overscan))
  let renderedRows = $derived(visibleTree.slice(startRow, endRow))

  function clearRefreshTimers() {
    for (const timer of refreshTimers.values()) clearTimeout(timer)
    refreshTimers.clear()
  }

  function clearHoverExpand() {
    if (hoverExpandTimer !== null) {
      clearTimeout(hoverExpandTimer)
      hoverExpandTimer = null
    }
    hoverExpandPath = ''
  }

  function clearDragState() {
    clearHoverExpand()
    dragSource = null
    dropTarget = null
  }

  function parentOf(path: string): string {
    const normalized = path.replace(/\\/g, '/')
    const idx = normalized.lastIndexOf('/')
    return idx === -1 ? '' : normalized.slice(0, idx)
  }

  function canDropInto(source: { path: string; isDirectory: boolean }, targetDir: string): boolean {
    if (moving || !workspaceId) return false
    const parentKey = normalizePathKey(parentOf(source.path))
    const targetKey = normalizePathKey(targetDir)
    if (parentKey === targetKey) return false
    if (source.isDirectory) {
      const sourceKey = normalizePathKey(source.path)
      if (targetKey === sourceKey || targetKey.startsWith(`${sourceKey}/`)) return false
    }
    return true
  }

  function handleEntryDragStart(event: DragEvent, path: string, isDirectory: boolean) {
    if (moving || !workspaceId) {
      event.preventDefault()
      return
    }
    dragSource = { path, isDirectory }
    dropTarget = null
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move'
      event.dataTransfer.setData(TREE_DRAG_MIME, JSON.stringify(dragSource))
      event.dataTransfer.setData('text/plain', path)
    }
  }

  function handleEntryDragEnd() {
    clearDragState()
  }

  function scheduleHoverExpand(folderPath: string) {
    if (expandedSet.has(folderPath)) {
      clearHoverExpand()
      return
    }
    if (hoverExpandPath === folderPath && hoverExpandTimer !== null) return
    clearHoverExpand()
    hoverExpandPath = folderPath
    hoverExpandTimer = setTimeout(() => {
      hoverExpandTimer = null
      const pathToExpand = hoverExpandPath
      hoverExpandPath = ''
      if (dragSource && !expandedSet.has(pathToExpand)) {
        void onToggleFolder(pathToExpand)
      }
    }, hoverExpandDelay)
  }

  function handleFolderDragOver(event: DragEvent, folderPath: string) {
    if (!dragSource) return
    event.stopPropagation()
    if (canDropInto(dragSource, folderPath)) {
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
      dropTarget = { kind: 'folder', path: folderPath }
      scheduleHoverExpand(folderPath)
    } else {
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'none'
      if (dropTarget?.kind === 'folder' && dropTarget.path === folderPath) dropTarget = null
      clearHoverExpand()
    }
  }

  function handleFolderDragLeave(event: DragEvent, folderPath: string) {
    const next = event.relatedTarget as Node | null
    if (next && (event.currentTarget as HTMLElement).contains(next)) return
    if (dropTarget?.kind === 'folder' && dropTarget.path === folderPath) dropTarget = null
    if (hoverExpandPath === folderPath) clearHoverExpand()
  }

  function handleFolderDrop(event: DragEvent, folderPath: string) {
    if (!dragSource) return
    event.preventDefault()
    event.stopPropagation()
    const source = dragSource
    clearDragState()
    if (canDropInto(source, folderPath)) {
      void onDropMove?.(source.path, folderPath, source.isDirectory)
    }
  }

  function handleFileDragOver(event: DragEvent, filePath: string) {
    if (!dragSource) return
    // Let root-level files bubble to the viewport so nested items can drop back to workspace root.
    if (parentOf(filePath) === '') return
    event.stopPropagation()
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'none'
    dropTarget = null
    clearHoverExpand()
  }

  function handleFileDrop(event: DragEvent, filePath: string) {
    if (!dragSource) return
    if (parentOf(filePath) === '') return
    event.preventDefault()
    event.stopPropagation()
    clearDragState()
  }

  function handleViewportDragOver(event: DragEvent) {
    if (!dragSource) return
    if (canDropInto(dragSource, '')) {
      event.preventDefault()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
      dropTarget = { kind: 'root' }
      clearHoverExpand()
    } else {
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'none'
      if (dropTarget?.kind === 'root') dropTarget = null
    }
  }

  function handleViewportDragLeave(event: DragEvent) {
    const next = event.relatedTarget as Node | null
    if (next && (event.currentTarget as HTMLElement).contains(next)) return
    if (dropTarget?.kind === 'root') dropTarget = null
    clearHoverExpand()
  }

  function handleViewportDrop(event: DragEvent) {
    if (!dragSource) return
    event.preventDefault()
    const source = dragSource
    clearDragState()
    if (canDropInto(source, '')) {
      void onDropMove?.(source.path, '', source.isDirectory)
    }
  }

  onDestroy(() => {
    clearRefreshTimers()
    clearHoverExpand()
  })

  // Reset panel-local scroll and delayed refresh timers only when the active workspace actually changes.
  let lastWorkspaceId = untrack(() => workspaceId)
  $effect(() => {
    const nextWorkspaceId = workspaceId
    if (nextWorkspaceId === lastWorkspaceId) return
    lastWorkspaceId = nextWorkspaceId
    untrack(() => {
      sortMenuOpen = false
      scrollTop = 0
      if (viewport) viewport.scrollTop = 0
      clearRefreshTimers()
      clearDragState()
      delayedRefreshes = []
    })
  })

  $effect(() => {
    if (!workspaceLoadingPending) { showWorkspaceLoading = false; return }
    const timer = setTimeout(() => { showWorkspaceLoading = true }, refreshIndicatorDelay)
    return () => clearTimeout(timer)
  })

  $effect(() => {
    const currentViewport = viewport
    if (open && currentViewport && currentViewport.scrollTop !== scrollTop) {
      currentViewport.scrollTop = scrollTop
    }
  })

  $effect(() => {
    const refreshing = new Set(Object.values(directories)
      .filter((directory) => directory.items !== null && !directory.error && (directory.loading || directory.stale))
      .map((directory) => directory.path))
    for (const [path, timer] of refreshTimers) {
      if (!refreshing.has(path)) {
        clearTimeout(timer)
        refreshTimers.delete(path)
      }
    }
    const finished = delayedRefreshes.filter((path) => !refreshing.has(path))
    if (finished.length) delayedRefreshes = delayedRefreshes.filter((path) => refreshing.has(path))
    for (const path of refreshing) {
      if (refreshTimers.has(path) || delayedRefreshes.includes(path)) continue
      refreshTimers.set(path, setTimeout(() => {
        refreshTimers.delete(path)
        delayedRefreshes = [...delayedRefreshes, path]
      }, refreshIndicatorDelay))
    }
  })

  $effect(() => {
    const active = inlineCreate
    if (!active) {
      inlineName = ''
      inlineSettled = false
      return
    }
    untrack(() => {
      inlineName = ''
      inlineSettled = false
      void (async () => {
        await tick()
        const createIndex = visibleTree.findIndex((row) => row.kind === 'create')
        if (createIndex >= 0 && viewport) {
          const top = createIndex * rowHeight
          if (top < viewport.scrollTop || top + rowHeight > viewport.scrollTop + viewport.clientHeight) {
            viewport.scrollTop = Math.max(0, top - Math.floor(viewport.clientHeight / 3))
            scrollTop = viewport.scrollTop
          }
          await tick()
        }
        inlineInputEl?.focus()
        inlineInputEl?.select()
      })()
    })
  })

  function cancelInlineCreate() {
    if (inlineSettled || creating) return
    inlineSettled = true
    inlineName = ''
    onCancelInlineCreate?.()
  }

  function submitInlineCreate() {
    if (!inlineCreate || inlineSettled || creating) return
    const trimmed = inlineName.trim()
    if (!trimmed) {
      cancelInlineCreate()
      return
    }
    inlineSettled = true
    const current = inlineCreate
    void Promise.resolve(onSubmitInlineCreate?.(current.kind, current.parent, trimmed)).finally(() => {
      inlineSettled = false
      if (inlineCreate === current) {
        void tick().then(() => inlineInputEl?.focus())
      }
    })
  }

  function handleInlineKeydown(event: KeyboardEvent) {
    event.stopPropagation()
    if (event.key === 'Enter') {
      event.preventDefault()
      submitInlineCreate()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      cancelInlineCreate()
    }
  }

  function buildVisibleTree(): TreeRow[] {
    const rows: TreeRow[] = []
    function addChildren(parent: string, depth: number) {
      if (inlineCreate && inlineCreate.parent === parent) {
        rows.push({ kind: 'create', parent, entryKind: inlineCreate.kind, depth })
      }
      for (const item of directories[parent]?.items ?? []) {
        const path = parent ? `${parent}/${item.name}` : item.name
        rows.push({ kind: 'item', path, item, depth })
        if (!item.is_directory || !expandedSet.has(path)) continue
        const dir = directories[path]
        if (dir?.items) addChildren(path, depth + 1)
        else if (inlineCreate && inlineCreate.parent === path) {
          rows.push({ kind: 'create', parent: path, entryKind: inlineCreate.kind, depth: depth + 1 })
        }
        if (dir?.error) rows.push({ kind: 'status', path, message: `Refresh failed: ${dir.error}`, depth: depth + 1, error: true })
        else if ((!dir || dir.loading || dir.stale) && (!dir?.items || delayedRefreshes.includes(path))) rows.push({ kind: 'status', path, message: dir?.items ? 'Refreshing...' : 'Loading...', depth: depth + 1, error: false })
      }
    }
    addChildren('', 0)
    return rows
  }

  function keyboardContextCoords(el: HTMLElement): { x: number; y: number } {
    const rect = el.getBoundingClientRect()
    return { x: Math.round(rect.left + Math.min(rect.width / 2, 48)), y: Math.round(rect.bottom + 2) }
  }

  function isContextMenuShortcut(event: KeyboardEvent): boolean {
    return event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')
  }

  function openMouseContext(event: MouseEvent, target: TreeContextTarget) {
    if (target.kind === 'empty' && (!workspaceId || (event.target instanceof Element && event.target.closest('input, textarea, [contenteditable="true"]')))) return
    event.preventDefault()
    if (target.kind !== 'empty') event.stopPropagation()
    onContextMenu(target, event.clientX, event.clientY, event.currentTarget as HTMLElement)
  }

  function openKeyboardContext(event: KeyboardEvent, target: TreeContextTarget): boolean {
    if (!isContextMenuShortcut(event)) return false
    if (target.kind === 'empty' && !workspaceId) return false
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

  async function handleTreeKeydown(event: KeyboardEvent) {
    if (event.key !== 'Tab' || !(event.target instanceof HTMLButtonElement) || !viewport) return
    const entry = event.target.closest<HTMLElement>('[data-row-index]')
    if (!entry) return
    const buttons = Array.from(entry.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
    const position = buttons.indexOf(event.target)
    if ((!event.shiftKey && position < buttons.length - 1) || (event.shiftKey && position > 0)) return
    const current = Number(entry.dataset.rowIndex)
    const direction = event.shiftKey ? -1 : 1
    let next = current + direction
    while (next >= 0 && next < visibleTree.length) {
      const row = visibleTree[next]
      if (row.kind === 'item' || (row.kind === 'status' && row.error)) break
      next += direction
    }
    if (next < 0 || next >= visibleTree.length) return
    event.preventDefault()
    const top = next * rowHeight
    if (top < viewport.scrollTop || top + rowHeight > viewport.scrollTop + viewport.clientHeight) {
      viewport.scrollTop = Math.max(0, top - viewport.clientHeight / 2)
      scrollTop = viewport.scrollTop
    }
    await tick()
    if (!viewport) return
    const nextButtons = viewport.querySelectorAll<HTMLButtonElement>(`[data-row-index="${next}"] button`)
    nextButtons[event.shiftKey ? nextButtons.length - 1 : 0]?.focus()
  }

  function handleTreeScroll(event: Event) {
    if (!(event.currentTarget instanceof HTMLDivElement)) return
    const element = event.currentTarget
    scrollTop = element.scrollTop
    const focusedRow = document.activeElement?.closest<HTMLElement>('[data-row-index]')
    if (!focusedRow || !element.contains(focusedRow)) return
    const index = Number(focusedRow.dataset.rowIndex)
    const first = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan)
    const last = Math.ceil((scrollTop + viewportHeight) / rowHeight) + overscan
    if (index < first || index >= last) element.focus({ preventScroll: true })
  }

  function selectSort(mode: SortMode) {
    sortMenuOpen = false
    void onChangeSort(mode)
  }
</script>

{#if open}
  <aside class="file-tree" aria-label="Workspace file tree" inert={moving}>
    <div class="tree-heading">
      <h2>Files</h2>
      <div class="tree-actions">
        <details class="sort-control" bind:open={sortMenuOpen}>
          <summary
            aria-label="Sort files"
            aria-disabled={!workspaceId}
            title="Sort files"
            onpointerdown={(event) => { if (event.pointerType === 'mouse') event.currentTarget.dataset.mouseClick = '' }}
            onkeydown={(event) => { delete event.currentTarget.dataset.mouseClick }}
            onblur={(event) => { delete event.currentTarget.dataset.mouseClick }}
            onclick={(event) => { if (!workspaceId) event.preventDefault() }}
          ><Icon name="sort" /></summary>
          <PopupMenu class="sort-menu" label="Sort files">
            {#each sortGroups as group, index}
              {#if index > 0}<div class="popup-menu-divider"></div>{/if}
              {#each group as option}
                <button class="popup-menu-item" aria-pressed={sortMode === option.mode} onclick={() => selectSort(option.mode)}>{option.label}{#if sortMode === option.mode}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}</button>
              {/each}
            {/each}
          </PopupMenu>
        </details>
        <button class="icon-button" onclick={() => onRefresh(null)} disabled={!workspaceId} aria-label="Refresh file tree" title="Refresh file tree"><Icon name="refresh" /></button>
        <button class="icon-button" disabled={!workspaceId || creating} onclick={() => onCreateEntry('note')} aria-label="New file" title="New file"><Icon name="file-plus" /></button>
        <button class="icon-button" disabled={!workspaceId || creating} onclick={() => onCreateEntry('folder')} aria-label="New folder" title="New folder"><Icon name="folder-plus" /></button>
        <button class="icon-button" disabled={!workspaceId || expandedFolders.length === 0 || !onCollapseAll} onclick={() => onCollapseAll?.()} aria-label="Collapse all" title="Collapse all"><Icon name="collapse" /></button>
      </div>
    </div>
    {#if workspaceId}
      {#if watcherError}<p class="tree-alert" role="alert">File watcher: {watcherError}. Refresh manually.</p>{/if}
      {#if rootDirectory?.error}<p class="tree-alert" role="alert">{rootDirectory.error} <button class="text-button" onclick={() => onRefresh('')}>Retry</button></p>{/if}
      {#if rootDirectory?.loading && (rootDirectory.items ? delayedRefreshes.includes('') : showWorkspaceLoading)}<p class="tree-status-message" aria-live="polite">{rootDirectory.items ? 'Refreshing...' : 'Loading workspace...'}</p>{/if}
      {#if rootDirectory?.items?.length === 0 && !rootDirectory.loading}<p class="tree-status-message">This workspace is empty.</p>{/if}
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div
        class="tree-viewport"
        class:drop-target-root={dropTarget?.kind === 'root'}
        bind:this={viewport}
        bind:clientHeight={viewportHeight}
        tabindex="-1"
        aria-label="Scrollable file tree"
        onscroll={handleTreeScroll}
        oncontextmenu={(event) => openMouseContext(event, { kind: 'empty' })}
        onkeydown={(event) => { if (event.target === event.currentTarget) openKeyboardContext(event, { kind: 'empty' }) }}
        ondragover={handleViewportDragOver}
        ondragleave={handleViewportDragLeave}
        ondrop={handleViewportDrop}
      >
        <ul class="tree-list">
          <li aria-hidden="true" style={`height: ${startRow * rowHeight}px`}></li>
          {#each renderedRows as row, index (row.kind === 'item' ? `item:${row.path}` : row.kind === 'create' ? `create:${row.parent}:${row.entryKind}` : `status:${row.path}`)}
            <li class="tree-entry" data-row-index={startRow + index}>
              {#each Array(row.depth) as _, level}
                <span class="tree-indent-guide" aria-hidden="true" style={`left: calc(var(--row-pad-x) + 7.5px + ${level * 20}px)`}></span>
              {/each}
              {#if row.kind === 'create'}
                <div class="tree-row tree-create-row" style={`padding-left: ${row.depth * 20}px`}>
                  <span class="tree-create-icon" aria-hidden="true">
                    <Icon name={row.entryKind === 'note' ? 'file-text' : 'folder'} size={15} />
                  </span>
                  <input
                    bind:this={inlineInputEl}
                    bind:value={inlineName}
                    type="text"
                    class="tree-inline-input"
                    aria-label={row.entryKind === 'note' ? 'New file name' : 'New folder name'}
                    placeholder={row.entryKind === 'note' ? 'File name' : 'Folder name'}
                    disabled={creating}
                    onkeydown={handleInlineKeydown}
                    onblur={(event) => {
                      if (event.relatedTarget instanceof Element && event.relatedTarget.closest('.context-menu')) return
                      cancelInlineCreate()
                    }}
                  />
                </div>
              {:else if row.kind === 'item'}
                <div class="tree-row" style={`padding-left: ${row.depth * 20}px`}>
                  {#if row.item.is_directory}
                    <button
                      class="tree-folder"
                      class:dragging={dragSource?.path === row.path}
                      class:drop-target={dropTarget?.kind === 'folder' && dropTarget.path === row.path}
                      draggable={!moving}
                      ondragstart={(event) => handleEntryDragStart(event, row.path, true)}
                      ondragend={handleEntryDragEnd}
                      ondragover={(event) => handleFolderDragOver(event, row.path)}
                      ondragleave={(event) => handleFolderDragLeave(event, row.path)}
                      ondrop={(event) => handleFolderDrop(event, row.path)}
                      onclick={() => onToggleFolder(row.path)}
                      oncontextmenu={(event) => openMouseContext(event, { kind: 'folder', path: row.path })}
                      onkeydown={(event) => { if (!handleEntryShortcut(event, { kind: 'folder', path: row.path })) void handleTreeKeydown(event) }}
                      aria-expanded={expandedSet.has(row.path)}
                    >
                      <span class="tree-disclosure" class:collapsed={!expandedSet.has(row.path)}><Icon name={expandedSet.has(row.path) ? 'chevron-down' : 'chevron-right'} /></span>
                      <span class="tree-label" title={row.item.name}>{row.item.name}</span>
                    </button>
                  {:else}
                    {@const selected = Boolean(activeFileKey && normalizePathKey(row.path) === activeFileKey)}
                    <button
                      class="tree-file"
                      class:tree-note={isMarkdownPath(row.path)}
                      class:selected={selected}
                      class:dragging={dragSource?.path === row.path}
                      draggable={!moving}
                      ondragstart={(event) => handleEntryDragStart(event, row.path, false)}
                      ondragend={handleEntryDragEnd}
                      ondragover={(event) => handleFileDragOver(event, row.path)}
                      ondrop={(event) => handleFileDrop(event, row.path)}
                      aria-current={selected ? 'true' : undefined}
                      title={row.item.name}
                      onclick={(event) => onOpenFile(row.path, event.ctrlKey || event.metaKey)}
                      onmousedown={(event) => { if (event.button === 1 && !isKnownExternalFile(row.path)) event.preventDefault() }}
                      onauxclick={(event) => { if (event.button === 1 && !isKnownExternalFile(row.path)) { event.preventDefault(); void onOpenFile(row.path, true) } }}
                      oncontextmenu={(event) => openMouseContext(event, { kind: 'file', path: row.path })}
                      onkeydown={(event) => { if (!handleEntryShortcut(event, { kind: 'file', path: row.path })) void handleTreeKeydown(event) }}
                    >
                      <Icon name={fileIconFor(row.item.name)} class={`tree-icon file-icon-${fileIconFor(row.item.name)}`} />
                      <span class="tree-label">{row.item.name}</span>
                    </button>
                  {/if}
                </div>
              {:else}
                <div class="tree-status" style={`padding-left: ${row.depth * 20}px`}>
                  <span title={row.message}>{row.message}</span> {#if row.error}<button class="text-button" onclick={() => onRefresh(row.path)} onkeydown={handleTreeKeydown}>Retry</button>{/if}
                </div>
              {/if}
            </li>
          {/each}
          <li aria-hidden="true" style={`height: ${(visibleTree.length - endRow) * rowHeight}px`}></li>
        </ul>
      </div>
    {:else if loadingWorkspace}
      {#if showWorkspaceLoading}<p class="tree-status-message" role="status">Loading workspace...</p>{/if}
    {:else}
      <p class="tree-status-message">Choose a workspace below to see its files.</p>
    {/if}
    <PanelResizeHandle side="left" {width} onresize={onResize} />
    {@render footer?.()}
  </aside>
{/if}
