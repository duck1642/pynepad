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
  dialog { color: var(--ink); overflow-wrap: anywhere; }
  dialog::backdrop { background: rgb(0 0 0 / 40%); }
  select, textarea { width: 100%; }
  textarea { display: block; margin-block: 0.5rem; resize: vertical; }
</style>
