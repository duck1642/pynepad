<script lang="ts">
  import Icon from './Icon.svelte'
  import type { IndexStatus, LinkResult } from '../sharedTypes'

  let {
    notePath,
    status,
    links,
    outgoingLinks = [],
    unresolvedLinks = [],
    loading = false,
    unresolvedLoading = false,
    error,
    outgoingError = '',
    unresolvedError = '',
    filterQuery = '',
    incomingOpen = $bindable(true),
    outgoingOpen = $bindable(true),
    unresolvedOpen = $bindable(true),
    onOpenBacklink,
    onOpenOutgoingLink,
    onRebuildIndex,
  }: {
    notePath: string | null
    status: IndexStatus
    links: LinkResult[]
    outgoingLinks?: LinkResult[]
    unresolvedLinks?: LinkResult[]
    loading?: boolean
    unresolvedLoading?: boolean
    error: string
    outgoingError?: string
    unresolvedError?: string
    filterQuery?: string
    incomingOpen?: boolean
    outgoingOpen?: boolean
    unresolvedOpen?: boolean
    onOpenBacklink: (link: LinkResult, newTab: boolean) => void | Promise<void>
    onOpenOutgoingLink?: (link: LinkResult, newTab: boolean) => void | Promise<void>
    onRebuildIndex: () => void | Promise<void>
  } = $props()

  let normalizedFilter = $derived(filterQuery.trim().toLowerCase())
  let filtering = $derived(normalizedFilter.length > 0)

  function matchesFilter(link: LinkResult): boolean {
    if (!normalizedFilter) return true
    return (
      link.source.toLowerCase().includes(normalizedFilter)
      || link.target.toLowerCase().includes(normalizedFilter)
      || link.fragment.toLowerCase().includes(normalizedFilter)
      || link.destination.toLowerCase().includes(normalizedFilter)
      || (link.excerpt ?? '').toLowerCase().includes(normalizedFilter)
    )
  }

  function splitExcerpt(link: LinkResult): { before: string; match: string; after: string } | null {
    const text = link.excerpt ?? ''
    if (!text) return null
    const start = Math.max(0, Math.min(link.highlight_start ?? 0, text.length))
    const end = Math.max(start, Math.min(link.highlight_end ?? start, text.length))
    if (end <= start) return { before: text, match: '', after: '' }
    return {
      before: text.slice(0, start),
      match: text.slice(start, end),
      after: text.slice(end),
    }
  }

  let filteredIncoming = $derived(filtering ? links.filter(matchesFilter) : links)
  let filteredOutgoing = $derived(filtering ? outgoingLinks.filter(matchesFilter) : outgoingLinks)
  let filteredUnresolved = $derived(filtering ? unresolvedLinks.filter(matchesFilter) : unresolvedLinks)

  function fileNameOf(path: string): string {
    return path.split(/[\\/]/).pop() ?? path
  }

  function withFragment(path: string, fragment: string): string {
    return fragment ? `${path}#${fragment}` : path
  }
</script>

{#snippet linkRow(
  link: LinkResult,
  title: string,
  headerText: string,
  headerTitle: string,
  destinationText: string,
  destinationTitle: string,
  showUnresolvedBadge: boolean,
  handler: ((link: LinkResult, newTab: boolean) => void | Promise<void>) | undefined,
)}
  {@const parts = splitExcerpt(link)}
  <li>
    <button
      type="button"
      class="backlink-item"
      {title}
      onclick={(event) => void handler?.(link, event.ctrlKey || event.metaKey)}
      onmousedown={(event) => { if (event.button === 1) event.preventDefault() }}
      onauxclick={(event) => { if (event.button === 1) { event.preventDefault(); void handler?.(link, true) } }}
    >
      <span class="backlink-header">
        <span class="backlink-source" title={headerTitle}>{headerText}</span>
        <span class="backlink-meta">
          {#if showUnresolvedBadge}
            <span class="backlink-unresolved-badge">Unresolved</span>
          {/if}
          <span class="backlink-line">:{link.line}</span>
        </span>
      </span>
      <span class="backlink-destination" title={parts ? (destinationTitle ? `${link.excerpt} → ${destinationTitle}` : link.excerpt) : destinationTitle}>
        {#if parts}
          {parts.before}{#if parts.match}<mark class="backlink-highlight">{parts.match}</mark>{/if}{parts.after}
        {:else}
          {destinationText}
        {/if}
      </span>
    </button>
  </li>
{/snippet}

<div class="backlinks-panel">
  {#if status.state === 'error' || (status.state !== 'ready' && error)}
    <div class="backlinks-error" role="alert">
      <p>{status.state === 'error' ? (status.error || error) : error}</p>
      <button type="button" class="text-button" onclick={() => onRebuildIndex()}>Rebuild index</button>
    </div>
  {:else if status.state === 'scanning'}
    <div class="backlinks-status" role="status" aria-live="polite">
      {#if status.total !== null}
        <p class="outline-empty">Indexing notes ({status.processed} / {status.total})...</p>
        {#if status.total > 0}
          <progress class="backlinks-progress" max={status.total} value={Math.min(status.processed, status.total)}></progress>
        {/if}
      {:else}
        <p class="outline-empty">Indexing notes...</p>
      {/if}
    </div>
  {:else}
    {@const showIncomingCount = status.state === 'ready' && !loading && !error}
    {@const showOutgoingCount = status.state === 'ready' && !loading && !outgoingError}
    {@const showUnresolvedCount = status.state === 'ready' && !unresolvedLoading && !unresolvedError}
    <div class="links-accordions" aria-label="Link views">
      <section class="links-section" data-links-section="incoming">
        <button
          type="button"
          class="links-section-head"
          aria-expanded={incomingOpen}
          onclick={() => { incomingOpen = !incomingOpen }}
        >
          <span class="links-section-title">
            <Icon name={incomingOpen ? 'chevron-down' : 'chevron-right'} size={12} />
            <span>Incoming</span>
          </span>
          {#if showIncomingCount}<span class="links-section-count">{filteredIncoming.length}</span>{/if}
        </button>
        {#if incomingOpen}
          <div class="links-section-body">
            {#if loading}
              <p class="outline-empty" role="status">Loading backlinks...</p>
            {:else if error}
              <div class="backlinks-error" role="alert">
                <p>{error}</p>
                <button type="button" class="text-button" onclick={() => onRebuildIndex()}>Rebuild index</button>
              </div>
            {:else if !notePath || links.length === 0}
              <p class="outline-empty">No backlinks to this note.</p>
            {:else if filteredIncoming.length === 0}
              <p class="outline-empty">No matching links.</p>
            {:else}
              <nav class="backlinks-nav" aria-label="Note backlinks">
                <ul>
                  {#each filteredIncoming as link, index (`${index}:${link.source}:${link.byte_start}`)}
                    {@render linkRow(
                      link,
                      `${link.source}:${link.line}:${link.column}`,
                      fileNameOf(link.source),
                      link.source,
                      link.destination,
                      link.destination,
                      false,
                      onOpenBacklink,
                    )}
                  {/each}
                </ul>
              </nav>
            {/if}
          </div>
        {/if}
      </section>

      <section class="links-section" data-links-section="outgoing">
        <button
          type="button"
          class="links-section-head"
          aria-expanded={outgoingOpen}
          onclick={() => { outgoingOpen = !outgoingOpen }}
        >
          <span class="links-section-title">
            <Icon name={outgoingOpen ? 'chevron-down' : 'chevron-right'} size={12} />
            <span>Outgoing</span>
          </span>
          {#if showOutgoingCount}<span class="links-section-count">{filteredOutgoing.length}</span>{/if}
        </button>
        {#if outgoingOpen}
          <div class="links-section-body">
            {#if loading}
              <p class="outline-empty" role="status">Loading outgoing links...</p>
            {:else if outgoingError}
              <div class="backlinks-error" role="alert">
                <p>{outgoingError}</p>
                <button type="button" class="text-button" onclick={() => onRebuildIndex()}>Rebuild index</button>
              </div>
            {:else if !notePath}
              <p class="outline-empty">Open a Markdown note to see outgoing links.</p>
            {:else if outgoingLinks.length === 0}
              <p class="outline-empty">No outgoing links in this note.</p>
            {:else if filteredOutgoing.length === 0}
              <p class="outline-empty">No matching links.</p>
            {:else}
              <nav class="backlinks-nav" aria-label="Outgoing links">
                <ul>
                  {#each filteredOutgoing as link, index (`${index}:${link.source}:${link.byte_start}`)}
                    {@const targetLabel = withFragment(fileNameOf(link.target), link.fragment)}
                    {@const targetPath = withFragment(link.target, link.fragment)}
                    {@const destinationLabel = link.destination || targetPath}
                    {@const openHandler = link.resolved ? onOpenOutgoingLink : (onOpenOutgoingLink ?? onOpenBacklink)}
                    {@render linkRow(
                      link,
                      link.resolved ? targetPath : `${link.source}:${link.line}:${link.column}`,
                      targetLabel,
                      targetPath,
                      destinationLabel,
                      destinationLabel,
                      !link.resolved,
                      openHandler,
                    )}
                  {/each}
                </ul>
              </nav>
            {/if}
          </div>
        {/if}
      </section>

      <section class="links-section" data-links-section="unresolved">
        <button
          type="button"
          class="links-section-head"
          aria-expanded={unresolvedOpen}
          onclick={() => { unresolvedOpen = !unresolvedOpen }}
        >
          <span class="links-section-title">
            <Icon name={unresolvedOpen ? 'chevron-down' : 'chevron-right'} size={12} />
            <span>Unresolved</span>
          </span>
          {#if showUnresolvedCount}<span class="links-section-count">{filteredUnresolved.length}</span>{/if}
        </button>
        {#if unresolvedOpen}
          <div class="links-section-body">
            {#if unresolvedLoading}
              <p class="outline-empty" role="status">Loading unresolved links...</p>
            {:else if unresolvedError}
              <div class="backlinks-error" role="alert">
                <p>{unresolvedError}</p>
                <button type="button" class="text-button" onclick={() => onRebuildIndex()}>Rebuild index</button>
              </div>
            {:else if unresolvedLinks.length === 0}
              <p class="outline-empty">No unresolved links in this workspace.</p>
            {:else if filteredUnresolved.length === 0}
              <p class="outline-empty">No matching links.</p>
            {:else}
              <nav class="backlinks-nav" aria-label="Unresolved links">
                <ul>
                  {#each filteredUnresolved as link, index (`${index}:${link.source}:${link.byte_start}`)}
                    {@const targetPath = withFragment(link.target, link.fragment)}
                    {@render linkRow(
                      link,
                      `${link.source}:${link.line}:${link.column} -> ${targetPath}`,
                      `${fileNameOf(link.source)} → ${targetPath}`,
                      `${link.source} → ${targetPath}`,
                      `-> ${targetPath}`,
                      targetPath,
                      false,
                      onOpenBacklink,
                    )}
                  {/each}
                </ul>
              </nav>
            {/if}
          </div>
        {/if}
      </section>
    </div>
  {/if}
</div>
