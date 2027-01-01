<script lang="ts">
  import type { FileSession } from '../app/fileSession.svelte'
  import type { RecoveryDraft } from '../sharedTypes'

  let { session, freezeEditors, label }: {
    session: FileSession
    freezeEditors: boolean
    label: 'note' | 'file'
  } = $props()

  let dialog = $state<HTMLDialogElement>()
  let confirmDialog = $state<HTMLDialogElement>()
  let pendingDiscard = $state.raw<RecoveryDraft>()
  let selected = $state.raw<RecoveryDraft>()
  const drafts = $derived(session.otherDrafts)
  const pending = $derived(session.draftRecovery.status === 'available')
  const busy = $derived(freezeEditors || session.draftRecoveryPending || session.prompt || session.saving)

  function requestDiscard(item: RecoveryDraft) {
    pendingDiscard = item
    confirmDialog?.showModal()
  }

  async function confirmDiscard() {
    const item = pendingDiscard
    pendingDiscard = undefined
    confirmDialog?.close()
    if (!item) return
    await session.discardRecoveryDraft(item)
    selected = drafts[0]
    if (!selected) dialog?.close()
  }
</script>

<div class="note-conflict">
  {#if session.draftRecovery.status === 'available' && session.draftRecovery.reason === 'version-mismatch'}
    <span>A recovery draft is available. The {label} on disk has changed.</span>
    <button disabled={busy} onclick={() => void session.restoreDraft()}>Open draft</button>
    <button disabled={busy} onclick={() => requestDiscard(session.otherDrafts[0]!)}>Discard draft</button>
  {:else if pending}
    <span>Choose a recovery draft or keep the disk version.</span>
  {/if}
  <button disabled={busy} onclick={() => { selected = drafts[0]; dialog?.showModal() }}>Review versions ({drafts.length})</button>
  {#if pending}
    <button disabled={busy} onclick={() => session.keepDisk()}>Keep disk version</button>
  {/if}
</div>
<dialog bind:this={dialog} class="modal-dialog drafts-dialog" aria-label="Recovery versions">
  <h2 class="modal-title">Recovery versions</h2>
  <p class="modal-meta">{session.path}</p>
  <select class="field" aria-label="Draft version" bind:value={selected} disabled={busy}>
    {#each drafts as item, index (item.revision)}
      <option value={item}>#{index + 1} · {new Date(item.savedAt).toLocaleString()} · {item.text.length} characters</option>
    {/each}
  </select>
  {#if selected}
    {@const item = selected}
    <textarea class="field draft-preview" aria-label="Draft preview" readonly rows="8" value={item.text}></textarea>
    {#if session.dirty}
      <p class="modal-meta">Save or close your current edits before opening another version. You can copy the preview.</p>
    {/if}
  {/if}
  {#if session.draftError}<p class="notice notice-error" role="alert">{session.draftError}</p>{/if}
  <div class="modal-actions">
    <button class="btn-secondary" onclick={() => dialog?.close()}>Close</button>
    {#if selected}
      {@const item = selected}
      <button class="btn-danger" disabled={busy} onclick={() => requestDiscard(item)}>Discard draft</button>
      <button class="btn-primary" disabled={busy || session.dirty} onclick={async () => { if (await session.restoreDraft(item)) dialog?.close() }}>Open draft</button>
    {/if}
  </div>
</dialog>
<dialog bind:this={confirmDialog} class="modal-dialog drafts-confirm-dialog" aria-label="Discard draft">
  <h2 class="modal-title">Discard draft?</h2>
  <p class="modal-meta">Discard this specific draft? It may belong to another open window.</p>
  <div class="modal-actions">
    <button class="btn-secondary" onclick={() => { pendingDiscard = undefined; confirmDialog?.close() }}>Cancel</button>
    <button class="btn-danger" disabled={busy} onclick={() => void confirmDiscard()}>Discard draft</button>
  </div>
</dialog>

<style>
  .drafts-dialog {
    width: min(560px, calc(100vw - 32px));
    max-height: min(85vh, 720px);
    overflow: auto;
    overflow-wrap: anywhere;
  }

  .drafts-confirm-dialog {
    width: min(400px, calc(100vw - 32px));
  }

  .modal-meta {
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
  .draft-preview {
    width: 100%;
    font-size: var(--text-md);
  }

  .draft-preview {
    display: block;
    margin-block: 8px;
    padding: 8px var(--control-pad-x);
    background: var(--bg-panel);
    border-color: var(--border);
    font-family: var(--font-mono);
    line-height: 1.5;
    resize: none;
  }
</style>
