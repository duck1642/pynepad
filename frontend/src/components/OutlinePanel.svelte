<script lang="ts">
  import { onDestroy, tick } from 'svelte'
  import { startDockDrag } from '../app/inspectorDrag'
  import BacklinksPanel from './BacklinksPanel.svelte'
  import Icon from './Icon.svelte'
  import PanelResizeHandle from './PanelResizeHandle.svelte'
  import PopupMenu from './PopupMenu.svelte'
  import {
    MIN_INSPECTOR_HEIGHT,
    createDefaultInspectorSlots,
    loadInspectorSlots,
    movePanelToSlot,
    resizeAdjacentSlots,
    saveInspectorSlots,
    setSlotActiveTab,
    toggleSlotCollapsed,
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
  let localGraph = $state<{ fitLocalGraph(): void; setLocalDepth(depth: number): void }>()
  let stackEl = $state<HTMLDivElement | null>(null)
  let stackHeight = $state(0)
  let expandedCount = $derived(slots.filter(slot => !slot.collapsed).length)
  // Collapsed headers are 38px including borders. Each divider takes 4px.
  let minimumStackHeight = $derived(expandedCount * MIN_INSPECTOR_HEIGHT
    + (slots.length - expandedCount) * 38 + Math.max(0, expandedCount - 1) * 4)

  let cancelDrag: (() => void) | undefined
  onDestroy(() => cancelDrag?.())
  $effect(() => { if (!open) cancelDrag?.() })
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
    if (!openMenuSlotId || !stackEl) return
    const menu = stackEl.querySelector<HTMLElement>('.inspector-slot-menu')
    if (!menu) return
    function placeMenu() {
      const anchor = menu?.parentElement?.getBoundingClientRect()
      if (!menu || !anchor) return
      const above = anchor.top - 12
      const below = window.innerHeight - anchor.bottom - 12
      const up = below < menu.scrollHeight + 2 && above > below
      menu.classList.toggle('is-up', up)
      menu.style.maxHeight = Math.max(0, up ? above : below) + 'px'
    }
    placeMenu()
    const observer = new ResizeObserver(placeMenu)
    observer.observe(stackEl)
    window.addEventListener('pointerdown', handleOutsidePointerDown)
    window.addEventListener('keydown', handleGlobalKeydown, true)
    return () => {
      observer.disconnect()
      window.removeEventListener('pointerdown', handleOutsidePointerDown)
      window.removeEventListener('keydown', handleGlobalKeydown, true)
    }
  })

  function beginDrag(event: PointerEvent, panel: InspectorPanelId) {
    if (event.button !== 0 || !event.isPrimary || !stackEl || resizingSash) return
    cancelDrag?.()
    openMenuSlotId = null
    cancelDrag = startDockDrag(event, stackEl, panel, PANEL_LABELS[panel], target => {
      slots = movePanelToSlot(slots, panel, target.id, target.position, target.index)
    })
  }

  async function moveByKey(event: KeyboardEvent, slot: InspectorSlot, panel: InspectorPanelId) {
    if (!event.altKey || !event.shiftKey || !event.key.startsWith('Arrow')) return
    event.preventDefault()
    event.stopPropagation()
    const step = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      const index = slot.tabs.indexOf(panel) + step
      if (index < 0 || index >= slot.tabs.length) return
      slots = movePanelToSlot(slots, panel, slot.id, 'center', index)
    } else if (slot.tabs.length > 1) {
      slots = movePanelToSlot(slots, panel, slot.id, step < 0 ? 'top' : 'bottom')
    } else {
      const target = slots[slots.indexOf(slot) + step]
      if (!target) return
      slots = movePanelToSlot(slots, panel, target.id, 'center')
    }
    await tick()
    stackEl?.querySelector<HTMLElement>('[data-dock-tab="' + panel + '"]')?.focus()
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
    // Start at the rendered sizes, which can differ from saved proportions after a resize.
    const heights = Array.from(stackEl.querySelectorAll<HTMLElement>('.inspector-slot'),
      el => el.classList.contains('collapsed') ? 0 : el.getBoundingClientRect().height - 2)
    const available = heights.reduce((sum, h) => sum + h, 0)
    const weight = slots.reduce((sum, s) => sum + (s.collapsed ? 0 : s.weight), 0)
    if (available <= 0) return
    resizingSash = {
      upperId,
      lowerId,
      startY: event.clientY,
      containerHeight: available,
      startSlots: slots.map((s, i) => ({
        ...s, tabs: [...s.tabs], weight: s.collapsed ? s.weight : weight * heights[i] / available,
      })),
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
      MIN_INSPECTOR_HEIGHT - 2,
    )
  }

  function handleSashPointerUp() {
    resizingSash = null
  }

  function slotHeightStyle(slot: InspectorSlot): string {
    if (slot.collapsed) return '0 0 auto'
    // Flex leaves unused space when the visible grow factors sum to less than one.
    const total = slots.reduce((sum, s) => sum + (s.collapsed ? 0 : s.weight), 0)
    return `${slot.weight / total} 1 0px`
  }
</script>

{#if open}
  <aside class="note-outline" class:has-split={slots.length > 1} aria-label={asideLabel}>
    <PanelResizeHandle side="right" {width} onresize={onResize} />
    <div class="inspector-stack" bind:this={stackEl} bind:clientHeight={stackHeight}>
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

        <section
          class="inspector-slot"
          class:collapsed={slot.collapsed}
          data-slot-id={slot.id}
          style:flex={slotHeightStyle(slot)}
          style:min-height={!slot.collapsed && stackHeight >= minimumStackHeight ? MIN_INSPECTOR_HEIGHT + 'px' : undefined}
          aria-label={PANEL_ARIA_LABELS[slot.active]}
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
                data-dock-tab={soloTab}
                class="dock-title"
                aria-expanded={!slot.collapsed}
                onclick={() => selectSlotTab(slot.id, soloTab)}
                aria-label={PANEL_ARIA_LABELS[soloTab]}
                title={`Drag to merge or reorder ${PANEL_LABELS[soloTab]} (right-click for options)`}
                onpointerdown={(event) => beginDrag(event, soloTab)}
                onkeydown={(event) => moveByKey(event, slot, soloTab)}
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
                    data-dock-tab={tab}
                    class="outline-seg-btn dock-tab"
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
                    onpointerdown={(event) => beginDrag(event, tab)}
                    onkeydown={(event) => moveByKey(event, slot, tab)}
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
              {:else if !slot.collapsed && slot.active === 'graph'}
                <button
                  type="button"
                  class="outline-header-btn inspector-inline-action"
                  aria-label="Fit local graph to view"
                  title="Fit local graph to view"
                  disabled={!localGraph}
                  onclick={() => localGraph?.fitLocalGraph()}
                ><Icon name="fit-view" size={14} /></button>
              {/if}

              <div class="inspector-slot-menu-wrap">
                <button
                  type="button"
                  class="outline-header-btn"
                  class:active={openMenuSlotId === slot.id}
                  aria-label="Pane options"
                  aria-haspopup="menu"
                  aria-expanded={openMenuSlotId === slot.id}
                  title="Pane options"
                  onclick={() => toggleSlotMenu(slot.id)}
                ><Icon name="ellipsis" size={14} /></button>

                {#if openMenuSlotId === slot.id}
                  <PopupMenu class="inspector-slot-menu" label="Pane options">
                    {#if !slot.collapsed && slot.active === 'graph'}
                      <div class="graph-depth-control">
                        <span>Depth</span>
                        <div class="graph-segmented" role="group" aria-label="Local graph depth">
                          {#each [1, 2, 3] as depth}
                            <button
                              type="button"
                              class:active={graphPrefs?.localDepth === depth}
                              aria-pressed={graphPrefs?.localDepth === depth}
                              title={`Depth ${depth}`}
                              disabled={!localGraph}
                              onclick={() => localGraph?.setLocalDepth(depth)}
                            >{depth}</button>
                          {/each}
                        </div>
                      </div>
                      {#if slot.tabs.length > 1}
                        <button
                          type="button"
                          class="popup-menu-item inspector-overflow-action"
                          disabled={!localGraph}
                          onclick={() => {
                            openMenuSlotId = null
                            localGraph?.fitLocalGraph()
                          }}
                        >Fit local graph to view</button>
                      {/if}
                      <div class="popup-menu-divider"></div>
                    {:else if slot.tabs.length > 1 && !slot.collapsed && slot.active === 'contents'}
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
                      <div class="popup-menu-divider inspector-overflow-action"></div>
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
                      <div class="popup-menu-divider inspector-overflow-action"></div>
                    {/if}
                    {#if slots.length > 1}
                      <button
                        type="button"
                        class="popup-menu-item"
                        onclick={() => handleCollapseSlot(slot.id)}
                      ><span>{slot.collapsed ? 'Expand pane' : 'Collapse pane'}</span></button>
                      <div class="popup-menu-divider"></div>
                    {/if}
                    <button type="button" class="popup-menu-item" onclick={handleResetSlots}>Reset layout</button>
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
                      bind:this={localGraph}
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
