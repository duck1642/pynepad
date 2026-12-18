<script lang="ts">
  import type { IndexStatus, LinkResult } from './sharedTypes'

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
    onOpenBacklink: (link: LinkResult, newTab: boolean) => void | Promise<void>
    onOpenOutgoingLink?: (link: LinkResult, newTab: boolean) => void | Promise<void>
    onRebuildIndex: () => void | Promise<void>
  } = $props()

  let activeView = $state<'incoming' | 'outgoing' | 'unresolved'>('incoming')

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
      <span class="backlink-destination" title={destinationTitle}>{destinationText}</span>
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
    <div class="links-subtabs" role="group" aria-label="Link views">
      <button
        type="button"
        class="links-subtab"
        aria-pressed={activeView === 'incoming'}
        onclick={() => { activeView = 'incoming' }}
      >
        <span>Incoming</span>
        {#if showIncomingCount}<span class="links-subtab-count">{links.length}</span>{/if}
      </button>
      <button
        type="button"
        class="links-subtab"
        aria-pressed={activeView === 'outgoing'}
        onclick={() => { activeView = 'outgoing' }}
      >
        <span>Outgoing</span>
        {#if showOutgoingCount}<span class="links-subtab-count">{outgoingLinks.length}</span>{/if}
      </button>
      <button
        type="button"
        class="links-subtab"
        aria-pressed={activeView === 'unresolved'}
        onclick={() => { activeView = 'unresolved' }}
      >
        <span>Unresolved</span>
        {#if showUnresolvedCount}<span class="links-subtab-count">{unresolvedLinks.length}</span>{/if}
      </button>
    </div>
    {#if activeView === 'incoming'}
      {#if loading}
        <p class="outline-empty" role="status">Loading backlinks...</p>
      {:else if error}
        <div class="backlinks-error" role="alert">
          <p>{error}</p>
          <button type="button" class="text-button" onclick={() => onRebuildIndex()}>Rebuild index</button>
        </div>
      {:else if !notePath || links.length === 0}
        <p class="outline-empty">No backlinks to this note.</p>
      {:else}
        <nav class="backlinks-nav" aria-label="Note backlinks">
          <ul>
            {#each links as link, index (`${index}:${link.source}:${link.byte_start}`)}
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
    {:else if activeView === 'outgoing'}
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
      {:else}
        <nav class="backlinks-nav" aria-label="Outgoing links">
          <ul>
            {#each outgoingLinks as link, index (`${index}:${link.source}:${link.byte_start}`)}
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
    {:else}
      {#if unresolvedLoading}
        <p class="outline-empty" role="status">Loading unresolved links...</p>
      {:else if unresolvedError}
        <div class="backlinks-error" role="alert">
          <p>{unresolvedError}</p>
          <button type="button" class="text-button" onclick={() => onRebuildIndex()}>Rebuild index</button>
        </div>
      {:else if unresolvedLinks.length === 0}
        <p class="outline-empty">No unresolved links in this workspace.</p>
      {:else}
        <nav class="backlinks-nav" aria-label="Unresolved links">
          <ul>
            {#each unresolvedLinks as link, index (`${index}:${link.source}:${link.byte_start}`)}
              {@const targetPath = withFragment(link.target, link.fragment)}
              {@render linkRow(
                link,
                `${link.source}:${link.line}:${link.column}`,
                fileNameOf(link.source),
                link.source,
                `-> ${targetPath}`,
                targetPath,
                false,
                onOpenBacklink,
              )}
            {/each}
          </ul>
        </nav>
      {/if}
    {/if}
  {/if}
</div>
