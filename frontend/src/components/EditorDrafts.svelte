<script lang="ts">
  import type { FileSession } from '../app/fileSession.svelte'
  import type { RecoveryDraft } from '../sharedTypes'

  let { session, freezeEditors, label }: {
    session: FileSession
    freezeEditors: boolean
    label: 'note' | 'file'
  } = $props()

  let dialog = $state<HTMLDialogElement>()
  let selected = $state.raw<RecoveryDraft>()
  const drafts = $derived(session.otherDrafts)
  const pending = $derived(session.draftRecovery.status === 'available')
  const busy = $derived(freezeEditors || session.draftRecoveryPending || session.prompt || session.saving)

  async function discard(item: RecoveryDraft) {
    if (!window.confirm('Discard this specific draft? It may belong to another open window.')) return
    await session.discardRecoveryDraft(item)
    selected = drafts[0]
    if (!selected) dialog?.close()
  }
</script>

<div class="note-conflict">
  {#if session.draftRecovery.status === 'available' && session.draftRecovery.reason === 'version-mismatch'}
    <span>A recovery draft is available. The {label} on disk has changed.</span>
    <button disabled={busy} onclick={() => void session.restoreDraft()}>Open draft</button>
    <button disabled={busy} onclick={() => void discard(session.otherDrafts[0]!)}>Discard draft</button>
  {:else if pending}
    <span>Choose a recovery draft or keep the disk version.</span>
  {/if}
  <button disabled={busy} onclick={() => { selected = drafts[0]; dialog?.showModal() }}>Review versions ({drafts.length})</button>
  {#if pending}
    <button disabled={busy} onclick={() => session.keepDisk()}>Keep disk version</button>
  {/if}
</div>
<dialog bind:this={dialog} class="bulk-close-dialog" aria-label="Recovery versions">
  <h2>Recovery versions</h2>
  <p>{session.path}</p>
  <select aria-label="Draft version" bind:value={selected} disabled={busy}>
    {#each drafts as item, index (item.revision)}
      <option value={item}>#{index + 1} · {new Date(item.savedAt).toLocaleString()} · {item.text.length} characters</option>
    {/each}
  </select>
  {#if selected}
    {@const item = selected}
    <textarea aria-label="Draft preview" readonly rows="8" value={item.text}></textarea>
    {#if session.dirty}
      <p>Save or close your current edits before opening another version. You can copy the preview.</p>
    {/if}
    <button disabled={busy || session.dirty} onclick={async () => { if (await session.restoreDraft(item)) dialog?.close() }}>Open draft</button>
    <button disabled={busy} onclick={() => void discard(item)}>Discard draft</button>
  {/if}
  <button onclick={() => dialog?.close()}>Close</button>
  {#if session.draftError}<p role="alert">{session.draftError}</p>{/if}
</dialog>

<style>
  dialog {
    width: min(560px, calc(100vw - 32px));
    max-height: min(85vh, 720px);
    padding: 16px 18px;
    overflow: auto;
    border: 1px solid var(--border-mid);
    border-radius: var(--radius-panel);
    background: var(--bg-paper);
    color: var(--ink);
    box-shadow: var(--shadow-pop);
    overflow-wrap: anywhere;
  }

  dialog::backdrop {
    background: var(--backdrop-bg);
  }

  h2 {
    margin: 0 0 6px;
    color: var(--ink);
    font-size: var(--text-lg);
    font-weight: 600;
  }

  p {
    margin: 0 0 10px;
    color: var(--ink-muted);
    font-size: var(--text-md);
    line-height: 1.45;
  }

  p[role='alert'] {
    margin: 10px 0 0;
    color: var(--error);
  }

  select,
  textarea {
    width: 100%;
    padding: 6px var(--control-pad-x);
    border: 1px solid var(--border-mid);
    border-radius: var(--radius-control);
    background: var(--bg-input);
    color: var(--ink);
    font-size: var(--text-md);
    transition:
      border-color var(--dur-fast) var(--ease-standard),
      box-shadow var(--dur-fast) var(--ease-standard);
  }

  select {
    min-height: var(--control-h);
  }

  textarea {
    display: block;
    margin-block: 8px;
    font-family: var(--font-mono);
    line-height: 1.5;
    resize: vertical;
  }

  select:focus,
  select:focus-visible,
  textarea:focus,
  textarea:focus-visible {
    border-color: var(--border-focus);
    outline: none;
  }

  dialog > button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: var(--control-h);
    margin: 4px 6px 0 0;
    padding: 0 var(--control-pad-x);
    border: 1px solid var(--border-mid);
    border-radius: var(--radius-control);
    background: transparent;
    color: var(--ink);
    font-size: var(--text-md);
    line-height: 1;
    transition:
      background-color var(--dur-fast) var(--ease-standard),
      border-color var(--dur-fast) var(--ease-standard);
  }

  dialog > button:hover:not(:disabled) {
    border-color: var(--border-strong);
    background: var(--bg-hover);
  }

  dialog > button:disabled {
    opacity: 0.45;
    cursor: default;
  }
</style>
