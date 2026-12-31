<script lang="ts">
  import type { FileSession } from '../app/fileSession.svelte'

  let { session, freezeEditors }: {
    session: FileSession
    freezeEditors: boolean
  } = $props()

  let detailsOpen = $state(false)
  const failure = $derived(session.historyFailure)
  const busy = $derived(freezeEditors || session.saving || session.prompt)

  $effect(() => {
    if (!failure) detailsOpen = false
  })
</script>

{#if failure}
  <div role="alert" class="note-conflict note-history-error" data-history-category={failure.category} data-history-source={failure.source}>
    <span class="note-history-message">
      {failure.message}
      {#if failure.source === 'autosave'}
        Autosave is paused until you retry. Your edits and recovery draft are safe.
      {:else}
        Your edits and recovery draft are safe.
      {/if}
    </span>
    <div class="note-history-actions">
      <button type="button" onclick={() => { detailsOpen = !detailsOpen }} aria-expanded={detailsOpen}>
        {detailsOpen ? 'Hide details' : 'Show details'}
      </button>
      <button type="button" disabled={busy} onclick={() => void session.retryHistorySave()}>Retry</button>
      {#if failure.source === 'manual'}
        <button type="button" disabled={busy || session.conflict || session.missing} onclick={() => void session.saveWithoutHistory()}>Save without history</button>
      {/if}
      <button type="button" disabled={session.saving} onclick={() => session.cancelHistoryFailure()}>Cancel</button>
    </div>
    {#if detailsOpen}
      <dl class="note-history-details">
        <div><dt>Operation</dt><dd>{failure.operation}</dd></div>
        <div><dt>Error code</dt><dd>{failure.errorCode}</dd></div>
        <div><dt>Path</dt><dd>{failure.path}</dd></div>
      </dl>
    {/if}
  </div>
{/if}

<style>
  .note-history-error { align-items: flex-start; gap: 6px 10px; }
  .note-history-message { flex: 1 1 240px; margin-left: 0; }
  .note-history-actions { display: flex; flex-wrap: wrap; gap: 6px; margin-left: auto; }
  .note-history-details {
    flex: 1 1 100%;
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: 2px 10px;
    margin: 2px 0 0;
    padding: 6px 8px;
    border: 1px solid var(--border);
    border-radius: var(--radius-row);
    background: var(--bg-paper);
    font-family: var(--font-mono);
    font-size: var(--text-md);
    overflow-wrap: anywhere;
  }
  .note-history-details > div { display: contents; }
  .note-history-details dt { color: var(--ink-muted); font-weight: 600; }
  .note-history-details dd { margin: 0; color: var(--ink); }
</style>
