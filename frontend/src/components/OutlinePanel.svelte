<script lang="ts">
  import { tick } from 'svelte'
  import BacklinksPanel from './BacklinksPanel.svelte'
  import Icon from './Icon.svelte'
  import PanelResizeHandle from './PanelResizeHandle.svelte'
  import type { FlatOutlineHeading, IndexStatus, LinkResult } from '../sharedTypes'

  type OutlineHeading = FlatOutlineHeading & { children: OutlineHeading[] }

  const loadingIndicatorDelay = 400
  const defaultIndexStatus: IndexStatus = { state: 'scanning', processed: 0, total: null, error: null }

  let {
    open,
    noteKey,
    notePath = null,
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
    onRebuildIndex,
  }: {
    open: boolean
    noteKey: string | null
    notePath?: string | null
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
    onRebuildIndex?: () => void | Promise<void>
  } = $props()

  let activeTab = $state<'contents' | 'backlinks'>('contents')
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

  async function toggleFilter() {
    if (activeTab === 'backlinks') {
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
</script>

{#if open}
  <aside class="note-outline" aria-label={activeTab === 'contents' ? 'Contents' : 'Backlinks'}>
    <PanelResizeHandle side="right" {width} onresize={onResize} />
    <div class="outline-header">
      <div class="outline-seg" role="tablist" aria-label="Right sidebar sections">
        <button
          type="button"
          role="tab"
          class="outline-seg-btn"
          aria-selected={activeTab === 'contents'}
          onclick={() => { activeTab = 'contents' }}
        >Contents</button>
        <button
          type="button"
          role="tab"
          class="outline-seg-btn"
          aria-label="Backlinks"
          aria-selected={activeTab === 'backlinks'}
          onclick={() => { activeTab = 'backlinks' }}
        >
          <span>Links</span>
          {#if !backlinksError && indexStatus.state === 'scanning'}
            <span class="outline-tab-dot" title="Indexing notes" aria-hidden="true"></span>
          {:else if indexStatus.state === 'ready' && totalLinksCount > 0}
            <span class="outline-tab-count">({totalLinksCount})</span>
          {/if}
        </button>
      </div>
      <div class="outline-header-actions">
        <button
          type="button"
          class="outline-header-btn"
          class:active={activeTab === 'contents' ? showFilterBar : showLinksFilterBar}
          aria-label={activeTab === 'contents' ? 'Toggle heading filter' : 'Toggle link filter'}
          aria-pressed={activeTab === 'contents' ? showFilterBar : showLinksFilterBar}
          title={activeTab === 'contents' ? 'Filter headings' : 'Filter links'}
          onclick={() => void toggleFilter()}
        ><Icon name="search" size={14} /></button>
        {#if activeTab === 'contents'}
          <button
            type="button"
            class="outline-header-btn outline-collapse-all"
            aria-label={filterIsActive || allExpanded ? 'Collapse all headings' : 'Expand all headings'}
            title={filterIsActive ? 'Clear the filter to change heading expansion' : allExpanded ? 'Collapse all headings' : 'Expand all headings'}
            aria-expanded={filterIsActive || allExpanded}
            disabled={expandableIds.length === 0 || filterIsActive}
            onclick={toggleAll}
          ><Icon name={filterIsActive || allExpanded ? 'collapse' : 'expand'} size={14} /></button>
        {:else}
          <button
            type="button"
            class="outline-header-btn outline-collapse-all"
            aria-label={linksAnyOpen ? 'Collapse all link sections' : 'Expand all link sections'}
            title={linksAnyOpen ? 'Collapse all link sections' : 'Expand all link sections'}
            aria-expanded={linksAnyOpen}
            disabled={indexStatus.state !== 'ready'}
            onclick={toggleAllLinks}
          ><Icon name={linksAnyOpen ? 'collapse' : 'expand'} size={14} /></button>
        {/if}
      </div>
    </div>
    {#if activeTab === 'contents'}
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
    {:else}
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
    {/if}
  </aside>
{/if}

{#snippet renderHeadings(nodes: OutlineHeading[], depth: number, activeFilter: boolean)}
  {#each nodes as heading (heading.id)}
    {@const hasChildren = heading.children.length > 0}
    {@const expanded = activeFilter || expandedIds.includes(heading.id)}
    <li class="outline-row" style={`padding-left: ${4 + depth * 15}px`}>
      {#each Array(depth) as _, level}
        <span class="outline-indent-guide" aria-hidden="true" style={`left: ${10 + level * 15}px`}></span>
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
