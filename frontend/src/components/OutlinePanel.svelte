<script lang="ts">
  import { tick } from 'svelte'
  import BacklinksPanel from './BacklinksPanel.svelte'
  import Icon from './Icon.svelte'
  import PanelResizeHandle from './PanelResizeHandle.svelte'
  import PopupMenu from './PopupMenu.svelte'
  import {
    MAX_INSPECTOR_SLOTS,
    createDefaultInspectorSlots,
    loadInspectorSlots,
    mergeSlotIntoNeighbor,
    movePanelToSlot,
    resizeAdjacentSlots,
    saveInspectorSlots,
    setSlotActiveTab,
    splitActiveTabOut,
    toggleSlotCollapsed,
    type InspectorDropPosition,
    type InspectorPanelId,
    type InspectorSlot,
  } from '../app/inspectorSlots'
  import type { FlatOutlineHeading, IndexStatus, LinkResult } from '../sharedTypes'
  import type { GraphSharedPrefs } from '../graph/types'

  type OutlineHeading = FlatOutlineHeading & { children: OutlineHeading[] }
  type GraphViewCtor = typeof import('./GraphView.svelte').default

  const loadingIndicatorDelay = 400
  const defaultIndexStatus: IndexStatus = { state: 'scanning', processed: 0, total: null, error: null }
  const PANEL_LABELS: Record<InspectorPanelId, string> = {
    contents: 'Contents',
    links: 'Links',
    graph: 'Graph',
  }
  const PANEL_ARIA_LABELS: Record<InspectorPanelId, string> = {
    contents: 'Contents',
    links: 'Backlinks',
    graph: 'Local graph',
  }

  let {
    open,
    noteKey,
    notePath = null,
    workspaceId = null,
    indexRevision = 0,
    graphFps = 60,
    themeKey = '',
    graphPrefs = null,
    graphComponent = null,
    graphLoadError = '',
    headings,
    indexStatus = defaultIndexStatus,
    backlinks = [],
    outgoingLinks = [],
    unresolvedLinks = [],
    backlinksLoading = false,
    unresolvedLoading = false,
    backlinksError = '',
    outgoingError = '',
    unresolvedError = '',
    width,
    onResize,
    onJump,
    onOpenBacklink,
    onOpenOutgoingLink,
    onOpenGraphNote,
    onEnsureGraphLoaded,
    onRebuildIndex,
  }: {
    open: boolean
    noteKey: string | null
    notePath?: string | null
    workspaceId?: string | null
    indexRevision?: number
    graphFps?: number
    themeKey?: string
    graphPrefs?: GraphSharedPrefs | null
    graphComponent?: GraphViewCtor | null
    graphLoadError?: string
    headings: FlatOutlineHeading[] | undefined
    indexStatus?: IndexStatus
    backlinks?: LinkResult[]
    outgoingLinks?: LinkResult[]
    unresolvedLinks?: LinkResult[]
    backlinksLoading?: boolean
    unresolvedLoading?: boolean
    backlinksError?: string
    outgoingError?: string
    unresolvedError?: string
    width: number
    onResize: (width: number) => void
    onJump: (id: string) => void
    onOpenBacklink?: (link: LinkResult, newTab: boolean) => void | Promise<void>
    onOpenOutgoingLink?: (link: LinkResult, newTab: boolean) => void | Promise<void>
    onOpenGraphNote?: (path: string) => void | Promise<void>
    onEnsureGraphLoaded?: () => void
    onRebuildIndex?: () => void | Promise<void>
  } = $props()

  let slots = $state<InspectorSlot[]>(loadInspectorSlots())
  let stackEl = $state<HTMLDivElement | null>(null)

  let draggedPanel = $state<InspectorPanelId | null>(null)
  let dropTarget = $state<{ slotId: string; position: InspectorDropPosition } | null>(null)
  let openMenuSlotId = $state<string | null>(null)

  let resizingSash = $state<{
    upperId: string
    lowerId: string
    startY: number
    containerHeight: number
    startSlots: InspectorSlot[]
  } | null>(null)

  let filter = $state('')
  let filterOpen = $state(false)
  let filterInput = $state<HTMLInputElement | null>(null)
  let linksFilter = $state('')
  let linksFilterOpen = $state(false)
  let linksFilterInput = $state<HTMLInputElement | null>(null)
  let linksIncomingOpen = $state(true)
  let linksOutgoingOpen = $state(true)
  let linksUnresolvedOpen = $state(true)
  let expandedIds = $state<string[]>([])
  let lastSignature = ''
  let showLoading = $state(false)

  let loading = $derived(Boolean(noteKey) && headings === undefined)
  let items = $derived(headings ?? [])
  let tree = $derived(buildOutlineTree(items))
  let filterIsActive = $derived(Boolean(filter.trim()))
  let showFilterBar = $derived(filterOpen || filterIsActive)
  let linksFilterIsActive = $derived(Boolean(linksFilter.trim()))
  let showLinksFilterBar = $derived(linksFilterOpen || linksFilterIsActive)
  let linksAnyOpen = $derived(linksIncomingOpen || linksOutgoingOpen || linksUnresolvedOpen)
  let filtered = $derived(filterOutline(tree, filter.trim().toLowerCase()))
  let expandableIds = $derived(collectExpandableIds(tree))
  let allExpanded = $derived(expandableIds.length > 0 && expandableIds.every((id) => expandedIds.includes(id)))
  let totalLinksCount = $derived(
    (backlinksError || backlinksLoading ? 0 : backlinks.length)
    + (outgoingError || backlinksLoading ? 0 : outgoingLinks.length)
    + (unresolvedError || unresolvedLoading ? 0 : unresolvedLinks.length),
  )
  let graphVisible = $derived(
    open && slots.some((slot) => !slot.collapsed && slot.active === 'graph'),
  )
  let asideLabel = $derived(
    slots.length === 1
      ? PANEL_ARIA_LABELS[slots[0].active]
      : 'Inspector panels',
  )

  $effect(() => {
    saveInspectorSlots(slots)
  })

  $effect(() => {
    if (graphVisible) {
      onEnsureGraphLoaded?.()
    }
  })

  $effect(() => {
    const key = noteKey
    if (!loading || !key) { showLoading = false; return }
    showLoading = false
    const timer = setTimeout(() => { showLoading = true }, loadingIndicatorDelay)
    return () => clearTimeout(timer)
  })

  $effect(() => {
    const signature = `${noteKey ?? ''}\n${items.map((heading) => `${heading.id}:${heading.level}`).join('\n')}`
    if (signature === lastSignature) return
    lastSignature = signature
    expandedIds = collectExpandableIds(tree)
  })

  function buildOutlineTree(flat: FlatOutlineHeading[]): OutlineHeading[] {
    const roots: OutlineHeading[] = []
    const parents: OutlineHeading[] = []
    for (const heading of flat) {
      const node: OutlineHeading = { ...heading, children: [] }
      while (parents.length && parents[parents.length - 1].level >= node.level) parents.pop()
      const parent = parents[parents.length - 1]
      if (parent) parent.children.push(node)
      else roots.push(node)
      parents.push(node)
    }
    return roots
  }

  function filterOutline(nodes: OutlineHeading[], query: string): OutlineHeading[] {
    if (!query) return nodes
    return nodes.flatMap((node) => {
      const children = filterOutline(node.children, query)
      return node.label.toLowerCase().includes(query) || children.length ? [{ ...node, children }] : []
    })
  }

  function collectExpandableIds(nodes: OutlineHeading[]): string[] {
    const ids: string[] = []
    for (const node of nodes) {
      if (node.children.length) {
        ids.push(node.id, ...collectExpandableIds(node.children))
      }
    }
    return ids
  }

  function toggleNode(id: string) {
    expandedIds = expandedIds.includes(id)
      ? expandedIds.filter((item) => item !== id)
      : [...expandedIds, id]
  }

  function toggleAll() {
    expandedIds = allExpanded ? [] : [...expandableIds]
  }

  async function toggleFilterFor(panel: 'contents' | 'links') {
    if (panel === 'links') {
      if (showLinksFilterBar) {
        linksFilterOpen = false
        linksFilter = ''
        return
      }
      linksFilterOpen = true
      await tick()
      linksFilterInput?.focus()
      return
    }
    if (showFilterBar) {
      filterOpen = false
      filter = ''
      return
    }
    filterOpen = true
    await tick()
    filterInput?.focus()
  }

  function toggleAllLinks() {
    const next = !linksAnyOpen
    linksIncomingOpen = next
    linksOutgoingOpen = next
    linksUnresolvedOpen = next
  }

  function handleJump(event: MouseEvent, id: string) {
    event.preventDefault()
    onJump(id)
  }

  function selectSlotTab(slotId: string, panel: InspectorPanelId) {
    slots = setSlotActiveTab(slots, slotId, panel)
    if (panel === 'graph') onEnsureGraphLoaded?.()
  }

  function handleSplitSlot(slotId: string) {
    openMenuSlotId = null
    slots = splitActiveTabOut(slots, slotId)
  }

  function handleMergeSlot(slotId: string) {
    openMenuSlotId = null
    slots = mergeSlotIntoNeighbor(slots, slotId)
  }

  function handleCollapseSlot(slotId: string) {
    openMenuSlotId = null
    slots = toggleSlotCollapsed(slots, slotId)
  }

  function handleResetSlots() {
    openMenuSlotId = null
    slots = createDefaultInspectorSlots()
  }

  function toggleSlotMenu(slotId: string) {
    openMenuSlotId = openMenuSlotId === slotId ? null : slotId
  }

  function handleSlotHeaderContextMenu(event: MouseEvent, slotId: string) {
    event.preventDefault()
    openMenuSlotId = slotId
  }

  function handleSlotHeaderDblClick(event: MouseEvent, slotId: string) {
    if (slots.length <= 1) return
    if (event.target instanceof Element && event.target.closest('button, summary, details')) return
    handleCollapseSlot(slotId)
  }

  function handleOutsidePointerDown(event: PointerEvent) {
    if (!openMenuSlotId) return
    if (event.target instanceof Element && event.target.closest('.inspector-slot-menu-wrap')) return
    openMenuSlotId = null
  }

  function handleGlobalKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape' && openMenuSlotId) {
      event.preventDefault()
      event.stopPropagation()
      openMenuSlotId = null
    }
  }

  $effect(() => {
    if (!openMenuSlotId) return
    window.addEventListener('pointerdown', handleOutsidePointerDown)
    window.addEventListener('keydown', handleGlobalKeydown, true)
    return () => {
      window.removeEventListener('pointerdown', handleOutsidePointerDown)
      window.removeEventListener('keydown', handleGlobalKeydown, true)
    }
  })

  function canSplitSlotWithDrop(panel: InspectorPanelId, targetSlot: InspectorSlot): boolean {
    const sourceSlot = slots.find((s) => s.tabs.includes(panel))
    if (!sourceSlot) return false
    if (sourceSlot.id === targetSlot.id && sourceSlot.tabs.length === 1) return false
    if (sourceSlot.tabs.length > 1 && slots.length >= MAX_INSPECTOR_SLOTS) return false
    return true
  }

  function computeDropPosition(event: DragEvent, element: HTMLElement, panel: InspectorPanelId, targetSlot: InspectorSlot): InspectorDropPosition {
    if (!canSplitSlotWithDrop(panel, targetSlot)) return 'center'
    const rect = element.getBoundingClientRect()
    if (rect.height <= 0) return 'center'
    const relY = (event.clientY - rect.top) / rect.height
    if (relY < 0.28) return 'top'
    if (relY > 0.72) return 'bottom'
    return 'center'
  }

  function handleTabDragStart(event: DragEvent, panel: InspectorPanelId) {
    draggedPanel = panel
    dropTarget = null
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move'
      event.dataTransfer.setData('text/plain', panel)
      event.dataTransfer.setData('application/x-pynepad-inspector-panel', panel)
    }
  }

  function handleTabDragEnd() {
    draggedPanel = null
    dropTarget = null
  }

  function handleSlotDragOver(event: DragEvent, slot: InspectorSlot) {
    if (!draggedPanel) return
    event.preventDefault()
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
    const element = event.currentTarget as HTMLElement
    const position = computeDropPosition(event, element, draggedPanel, slot)
    if (!dropTarget || dropTarget.slotId !== slot.id || dropTarget.position !== position) {
      dropTarget = { slotId: slot.id, position }
    }
  }

  function handleSlotDragLeave(event: DragEvent, slotId: string) {
    const element = event.currentTarget as HTMLElement
    if (event.relatedTarget instanceof Node && element.contains(event.relatedTarget)) return
    if (dropTarget?.slotId === slotId) dropTarget = null
  }

  function handleSlotDrop(event: DragEvent, slot: InspectorSlot) {
    event.preventDefault()
    const panel = draggedPanel
    const position = dropTarget?.slotId === slot.id
      ? dropTarget.position
      : (panel ? computeDropPosition(event, event.currentTarget as HTMLElement, panel, slot) : 'center')
    draggedPanel = null
    dropTarget = null
    if (!panel) return
    slots = movePanelToSlot(slots, panel, slot.id, position)
  }

  function findPreviousExpandedSlotId(slotIndex: number): string | null {
    for (let i = slotIndex - 1; i >= 0; i--) {
      if (!slots[i].collapsed) return slots[i].id
    }
    return null
  }

  function handleSashPointerDown(event: PointerEvent, upperId: string, lowerId: string) {
    if (event.button !== 0 || !stackEl) return
    event.preventDefault()
    const target = event.currentTarget as HTMLElement
    target.setPointerCapture(event.pointerId)
    const rect = stackEl.getBoundingClientRect()
    resizingSash = {
      upperId,
      lowerId,
      startY: event.clientY,
      containerHeight: Math.max(120, rect.height),
      startSlots: slots.map((s) => ({ ...s, tabs: [...s.tabs] })),
    }
  }

  function handleSashPointerMove(event: PointerEvent) {
    if (!resizingSash) return
    const deltaY = event.clientY - resizingSash.startY
    slots = resizeAdjacentSlots(
      resizingSash.startSlots,
      resizingSash.upperId,
      resizingSash.lowerId,
      deltaY,
      resizingSash.containerHeight,
      88,
    )
  }

  function handleSashPointerUp() {
    resizingSash = null
  }

  function slotHeightStyle(slot: InspectorSlot): string {
    if (slot.collapsed) return '0 0 auto'
    const expandedCount = slots.filter((s) => !s.collapsed).length
    if (expandedCount <= 1) return '1 1 auto'
    return `${slot.weight} 1 0px`
  }
</script>

{#if open}
  <aside class="note-outline" class:has-split={slots.length > 1} aria-label={asideLabel}>
    <PanelResizeHandle side="right" {width} onresize={onResize} />
    <div class="inspector-stack" bind:this={stackEl}>
      {#each slots as slot, sIdx (slot.id)}
        {@const prevExpandedId = !slot.collapsed ? findPreviousExpandedSlotId(sIdx) : null}
        {#if prevExpandedId}
          <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
          <div
            class="inspector-sash"
            class:dragging={resizingSash?.lowerId === slot.id}
            role="separator"
            aria-orientation="horizontal"
            aria-label="Resize sidebar panes"
            onpointerdown={(event) => handleSashPointerDown(event, prevExpandedId, slot.id)}
            onpointermove={handleSashPointerMove}
            onpointerup={handleSashPointerUp}
            onpointercancel={handleSashPointerUp}
          ></div>
        {/if}

        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <section
          class="inspector-slot"
          class:collapsed={slot.collapsed}
          data-slot-id={slot.id}
          style:flex={slotHeightStyle(slot)}
          aria-label={PANEL_ARIA_LABELS[slot.active]}
          ondragover={(event) => handleSlotDragOver(event, slot)}
          ondragleave={(event) => handleSlotDragLeave(event, slot.id)}
          ondrop={(event) => handleSlotDrop(event, slot)}
        >
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <div
            class="outline-header"
            class:is-solo={slot.tabs.length === 1}
            oncontextmenu={(event) => handleSlotHeaderContextMenu(event, slot.id)}
            ondblclick={(event) => handleSlotHeaderDblClick(event, slot.id)}
          >
            {#if slot.tabs.length === 1}
              {@const soloTab = slot.tabs[0]}
              <button
                type="button"
                draggable="true"
                class="dock-title"
                class:is-dragging={draggedPanel === soloTab}
                aria-label={PANEL_ARIA_LABELS[soloTab]}
                title={`Drag to merge or reorder ${PANEL_LABELS[soloTab]} (right-click for options)`}
                ondragstart={(event) => handleTabDragStart(event, soloTab)}
                ondragend={handleTabDragEnd}
              >
                <span>{PANEL_LABELS[soloTab]}</span>
                {#if soloTab === 'links'}
                  {#if !backlinksError && indexStatus.state === 'scanning'}
                    <span class="outline-tab-dot" title="Indexing notes" aria-hidden="true"></span>
                  {:else if indexStatus.state === 'ready' && totalLinksCount > 0}
                    <span class="outline-tab-count">({totalLinksCount})</span>
                  {/if}
                {/if}
              </button>
              <div class="dock-header-spacer"></div>
            {:else}
              <div
                class="dock-tab-strip"
                role="tablist"
                aria-label={slots.length > 1 ? `Sidebar pane ${sIdx + 1} sections` : 'Right sidebar sections'}
              >
                {#each slot.tabs as tab (tab)}
                  <button
                    type="button"
                    role="tab"
                    draggable="true"
                    class="outline-seg-btn dock-tab"
                    class:is-dragging={draggedPanel === tab}
                    aria-label={PANEL_ARIA_LABELS[tab]}
                    aria-selected={slot.active === tab}
                    title={`Drag to split or move ${PANEL_LABELS[tab]} (right-click for options)`}
                    onclick={() => selectSlotTab(slot.id, tab)}
                    oncontextmenu={(event) => {
                      event.preventDefault()
                      event.stopPropagation()
                      selectSlotTab(slot.id, tab)
                      openMenuSlotId = slot.id
                    }}
                    ondragstart={(event) => handleTabDragStart(event, tab)}
                    ondragend={handleTabDragEnd}
                  >
                    <span>{PANEL_LABELS[tab]}</span>
                    {#if tab === 'links'}
                      {#if !backlinksError && indexStatus.state === 'scanning'}
                        <span class="outline-tab-dot" title="Indexing notes" aria-hidden="true"></span>
                      {:else if indexStatus.state === 'ready' && totalLinksCount > 0}
                        <span class="outline-tab-count">({totalLinksCount})</span>
                      {/if}
                    {/if}
                  </button>
                {/each}
              </div>
            {/if}

            <div class="outline-header-actions">
              {#if !slot.collapsed && slot.active === 'contents'}
                <button
                  type="button"
                  class="outline-header-btn inspector-inline-action"
                  class:active={showFilterBar}
                  aria-label="Toggle heading filter"
                  aria-pressed={showFilterBar}
                  title="Filter headings"
                  onclick={() => void toggleFilterFor('contents')}
                ><Icon name="search" size={14} /></button>
                <button
                  type="button"
                  class="outline-header-btn outline-collapse-all inspector-inline-action"
                  aria-label={filterIsActive || allExpanded ? 'Collapse all headings' : 'Expand all headings'}
                  title={filterIsActive ? 'Clear the filter to change heading expansion' : allExpanded ? 'Collapse all headings' : 'Expand all headings'}
                  aria-expanded={filterIsActive || allExpanded}
                  disabled={expandableIds.length === 0 || filterIsActive}
                  onclick={toggleAll}
                ><Icon name={filterIsActive || allExpanded ? 'collapse' : 'expand'} size={14} /></button>
              {:else if !slot.collapsed && slot.active === 'links'}
                <button
                  type="button"
                  class="outline-header-btn inspector-inline-action"
                  class:active={showLinksFilterBar}
                  aria-label="Toggle link filter"
                  aria-pressed={showLinksFilterBar}
                  title="Filter links"
                  onclick={() => void toggleFilterFor('links')}
                ><Icon name="search" size={14} /></button>
                <button
                  type="button"
                  class="outline-header-btn outline-collapse-all inspector-inline-action"
                  aria-label={linksAnyOpen ? 'Collapse all link sections' : 'Expand all link sections'}
                  title={linksAnyOpen ? 'Collapse all link sections' : 'Expand all link sections'}
                  aria-expanded={linksAnyOpen}
                  disabled={indexStatus.state !== 'ready'}
                  onclick={toggleAllLinks}
                ><Icon name={linksAnyOpen ? 'collapse' : 'expand'} size={14} /></button>
              {/if}

              <div class="inspector-slot-menu-wrap">
                <button
                  type="button"
                  class="outline-header-btn"
                  class:active={openMenuSlotId === slot.id}
                  aria-label="Pane options"
                  aria-haspopup="menu"
                  aria-expanded={openMenuSlotId === slot.id}
                  title="Pane options (split, merge, collapse)"
                  onclick={() => toggleSlotMenu(slot.id)}
                ><Icon name="ellipsis" size={14} /></button>

                {#if openMenuSlotId === slot.id}
                  <PopupMenu class={`inspector-slot-menu${sIdx > 0 && sIdx === slots.length - 1 ? ' is-up' : ''}`} label="Pane options">
                    {#if slot.tabs.length > 1 && !slot.collapsed && slot.active === 'contents'}
                      <button
                        type="button"
                        class="popup-menu-item inspector-overflow-action"
                        onclick={() => {
                          openMenuSlotId = null
                          void toggleFilterFor('contents')
                        }}
                      ><span>{showFilterBar ? 'Hide heading filter' : 'Filter headings'}</span></button>
                      <button
                        type="button"
                        class="popup-menu-item inspector-overflow-action"
                        disabled={expandableIds.length === 0 || filterIsActive}
                        onclick={() => {
                          openMenuSlotId = null
                          toggleAll()
                        }}
                      ><span>{filterIsActive || allExpanded ? 'Collapse all headings' : 'Expand all headings'}</span></button>
                      {#if slots.length > 1 || slots.length < MAX_INSPECTOR_SLOTS}
                        <div class="popup-menu-divider inspector-overflow-action"></div>
                      {/if}
                    {:else if slot.tabs.length > 1 && !slot.collapsed && slot.active === 'links'}
                      <button
                        type="button"
                        class="popup-menu-item inspector-overflow-action"
                        onclick={() => {
                          openMenuSlotId = null
                          void toggleFilterFor('links')
                        }}
                      ><span>{showLinksFilterBar ? 'Hide link filter' : 'Filter links'}</span></button>
                      <button
                        type="button"
                        class="popup-menu-item inspector-overflow-action"
                        disabled={indexStatus.state !== 'ready'}
                        onclick={() => {
                          openMenuSlotId = null
                          toggleAllLinks()
                        }}
                      ><span>{linksAnyOpen ? 'Collapse all link sections' : 'Expand all link sections'}</span></button>
                      {#if slots.length > 1 || slots.length < MAX_INSPECTOR_SLOTS}
                        <div class="popup-menu-divider inspector-overflow-action"></div>
                      {/if}
                    {/if}
                    {#if slot.tabs.length > 1 && slots.length < MAX_INSPECTOR_SLOTS}
                      <button
                        type="button"
                        class="popup-menu-item"
                        onclick={() => handleSplitSlot(slot.id)}
                      ><span>Split {PANEL_LABELS[slot.active]} below</span></button>
                    {/if}
                    {#if slots.length > 1}
                      <button
                        type="button"
                        class="popup-menu-item"
                        onclick={() => handleMergeSlot(slot.id)}
                      ><span>Merge pane</span></button>
                      <button
                        type="button"
                        class="popup-menu-item"
                        onclick={() => handleCollapseSlot(slot.id)}
                      ><span>{slot.collapsed ? 'Expand pane' : 'Collapse pane'}</span></button>
                      <div class="popup-menu-divider"></div>
                      <button
                        type="button"
                        class="popup-menu-item"
                        onclick={handleResetSlots}
                      ><span>Reset layout</span></button>
                    {/if}
                  </PopupMenu>
                {/if}
              </div>
            </div>
          </div>

          {#if !slot.collapsed}
            <div class="inspector-slot-body">
              {#if slot.active === 'contents'}
                {#if showFilterBar}
                  <div class="outline-filter-wrap">
                    <input
                      bind:this={filterInput}
                      class="outline-filter"
                      type="search"
                      aria-label="Filter headings"
                      placeholder="Filter headings..."
                      bind:value={filter}
                    />
                  </div>
                {/if}
                {#if loading}
                  {#if showLoading}<p class="outline-empty" role="status">Loading headings...</p>{/if}
                {:else if items.length === 0}
                  <p class="outline-empty">No headings in this note.</p>
                {:else if filtered.length === 0}
                  <p class="outline-empty">No headings match this filter.</p>
                {:else}
                  <nav class="outline-nav" aria-label="Note headings">
                    <ul>
                      {@render renderHeadings(filtered, 0, filterIsActive)}
                    </ul>
                  </nav>
                {/if}
              {:else if slot.active === 'links'}
                {#if showLinksFilterBar}
                  <div class="outline-filter-wrap">
                    <input
                      bind:this={linksFilterInput}
                      class="outline-filter"
                      type="search"
                      aria-label="Filter links"
                      placeholder="Filter links..."
                      bind:value={linksFilter}
                    />
                  </div>
                {/if}
                <BacklinksPanel
                  {notePath}
                  status={indexStatus}
                  links={backlinks}
                  {outgoingLinks}
                  {unresolvedLinks}
                  loading={backlinksLoading}
                  {unresolvedLoading}
                  error={backlinksError}
                  {outgoingError}
                  {unresolvedError}
                  filterQuery={linksFilter}
                  bind:incomingOpen={linksIncomingOpen}
                  bind:outgoingOpen={linksOutgoingOpen}
                  bind:unresolvedOpen={linksUnresolvedOpen}
                  onOpenBacklink={(link, newTab) => onOpenBacklink?.(link, newTab)}
                  onOpenOutgoingLink={(link, newTab) => onOpenOutgoingLink?.(link, newTab)}
                  onRebuildIndex={() => onRebuildIndex?.()}
                />
              {:else}
                <div class="outline-graph-body">
                  {#if graphComponent}
                    {@const GraphPanel = graphComponent}
                    <GraphPanel
                      mode="local"
                      {workspaceId}
                      activeNotePath={notePath}
                      {indexRevision}
                      fpsCap={graphFps}
                      {themeKey}
                      prefs={graphPrefs}
                      onOpenNote={(path) => onOpenGraphNote?.(path)}
                    />
                  {:else if graphLoadError}
                    <p class="outline-empty" role="alert">{graphLoadError}</p>
                  {:else}
                    <p class="outline-empty" role="status">Loading local graph...</p>
                  {/if}
                </div>
              {/if}
            </div>
          {/if}

          {#if draggedPanel}
            {@const canSplit = canSplitSlotWithDrop(draggedPanel, slot)}
            {@const activeDropPos = dropTarget?.slotId === slot.id ? dropTarget.position : null}
            <div class="inspector-drop-overlay" class:can-split={canSplit} aria-hidden="true">
              {#if canSplit}
                <div class="inspector-drop-zone is-top" class:active={activeDropPos === 'top'}>Split top</div>
              {/if}
              <div class="inspector-drop-zone is-center" class:active={activeDropPos === 'center'}>Merge tab</div>
              {#if canSplit}
                <div class="inspector-drop-zone is-bottom" class:active={activeDropPos === 'bottom'}>Split bottom</div>
              {/if}
            </div>
          {/if}
        </section>
      {/each}
    </div>
  </aside>
{/if}

{#snippet renderHeadings(nodes: OutlineHeading[], depth: number, activeFilter: boolean)}
  {#each nodes as heading (heading.id)}
    {@const hasChildren = heading.children.length > 0}
    {@const expanded = activeFilter || expandedIds.includes(heading.id)}
    <li class="outline-row" style={`padding-left: ${4 + depth * 16}px`}>
      {#each Array(depth) as _, level}
        <span class="outline-indent-guide" aria-hidden="true" style={`left: ${10 + level * 16}px`}></span>
      {/each}
      {#if hasChildren}
        <button class="outline-caret" aria-label={expanded ? `Collapse ${heading.label}` : `Expand ${heading.label}`} aria-expanded={expanded} disabled={activeFilter} onclick={() => toggleNode(heading.id)}><Icon name={expanded ? 'chevron-down' : 'chevron-right'} /></button>
      {:else}
        <span class="outline-caret-spacer" aria-hidden="true"></span>
      {/if}
      <a class="outline-link outline-level-{heading.level}" href={`#${heading.id}`} onclick={(event) => handleJump(event, heading.id)} title={heading.label}>{heading.label}</a>
      <span class="outline-level-tag" aria-hidden="true">H{heading.level}</span>
    </li>
    {#if hasChildren && expanded}
      {@render renderHeadings(heading.children, depth + 1, activeFilter)}
    {/if}
  {/each}
{/snippet}
