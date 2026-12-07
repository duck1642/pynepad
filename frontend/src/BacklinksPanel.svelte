<script lang="ts">
  import type { IndexStatus, LinkResult } from './sharedTypes'

  let {
    notePath,
    status,
    links,
    loading = false,
    error,
    onOpenBacklink,
    onRebuildIndex,
  }: {
    notePath: string | null
    status: IndexStatus
    links: LinkResult[]
    loading?: boolean
    error: string
    onOpenBacklink: (link: LinkResult, newTab: boolean) => void | Promise<void>
    onRebuildIndex: () => void | Promise<void>
  } = $props()

  function fileNameOf(path: string): string {
    return path.split(/[\\/]/).pop() ?? path
  }
</script>

<div class="backlinks-panel">
  {#if status.state === 'error' || error}
    <div class="backlinks-error" role="alert">
      <p>{status.error || error}</p>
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
  {:else if loading}
    <p class="outline-empty" role="status">Loading backlinks...</p>
  {:else if !notePath || links.length === 0}
    <p class="outline-empty">No backlinks to this note.</p>
  {:else}
    <nav class="backlinks-nav" aria-label="Note backlinks">
      <ul>
        {#each links as link (`${link.source}:${link.byte_start}`)}
          <li>
            <button
              type="button"
              class="backlink-item"
              title={`${link.source}:${link.line}:${link.column}`}
              onclick={(event) => onOpenBacklink(link, event.ctrlKey || event.metaKey)}
              onmousedown={(event) => { if (event.button === 1) event.preventDefault() }}
              onauxclick={(event) => { if (event.button === 1) { event.preventDefault(); void onOpenBacklink(link, true) } }}
            >
              <span class="backlink-header">
                <span class="backlink-source" title={link.source}>{fileNameOf(link.source)}</span>
                <span class="backlink-line">:{link.line}</span>
              </span>
              <span class="backlink-destination">{link.destination}</span>
            </button>
          </li>
        {/each}
      </ul>
    </nav>
  {/if}
</div>
