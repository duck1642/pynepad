<script lang="ts">
  import type { RecoveryDraft } from '../sharedTypes'

  let { workspaceId, openPaths, normalizePath, listPaths, getDraft, discard }: {
    workspaceId: string
    openPaths: string[]
    normalizePath: (path: string) => string
    listPaths: (id: string) => Promise<string[]>
    getDraft: (id: string, path: string) => Promise<RecoveryDraft[]>
    discard: (id: string, path: string, revision: string) => Promise<void>
  } = $props()

  let paths = $state<string[]>([])
  let openKeys = $derived(new Set(openPaths.map(normalizePath)))
  let unopened = $derived(paths.filter((path) => !openKeys.has(normalizePath(path))))
  let dialog = $state<HTMLDialogElement>()
  let drafts = $state.raw<RecoveryDraft[]>([])
  let draft = $state.raw<RecoveryDraft | null>(null)
  let busy = $state(false)
  let message = $state('')

  $effect(() => {
    const id = workspaceId
    // A closed editor may have recovered, discarded, or kept its last draft.
    const open = openPaths
    let current = true
    void listPaths(id).then((result) => {
      if (current && open === openPaths) paths = result
    }).catch(console.error)
    return () => { current = false }
  })

  $effect(() => {
    if (unopened.length === 0 && dialog?.open) dialog.close()
  })

  async function preview(path: string) {
    busy = true
    message = ''
    drafts = []
    draft = null
    try {
      drafts = await getDraft(workspaceId, path)
      draft = drafts[0] ?? null
      if (!draft) paths = paths.filter((item) => item !== path)
    } catch (error) {
      console.error(error)
      message = 'Could not read the draft.'
    } finally { busy = false }
  }

  async function copyDraft() {
    if (!draft) return
    try {
      await navigator.clipboard.writeText(draft.text)
      message = 'Draft copied.'
    } catch {
      message = 'Select the draft text and copy it with Ctrl+C.'
    }
  }

  async function discardDraft() {
    if (!draft || !window.confirm('Discard this specific draft? It may belong to another open window.')) return
    const { path, revision } = draft
    busy = true
    message = ''
    try {
      await discard(workspaceId, path, revision)
      await preview(path)
    } catch (error) {
      console.error(error)
      message = 'Could not discard the draft.'
    } finally { busy = false }
  }
</script>

{#if unopened.length}
  <div class="workspace-notice-banner">
    <span>Recover unsaved changes</span>
    <button onclick={() => { drafts = []; draft = null; message = ''; dialog?.showModal() }}>Review drafts ({unopened.length})</button>
  </div>
{/if}

<dialog bind:this={dialog} class="bulk-close-dialog recovery-dialog" aria-labelledby="recovery-title">
  <h2 id="recovery-title">Recover unsaved changes</h2>
  <ul>
    {#each unopened as path (path)}
      <li><button disabled={busy} onclick={() => void preview(path)}>{path}</button></li>
    {/each}
  </ul>
  {#if draft}
    {@const path = draft.path}
    {#if drafts.length > 1}
      <select aria-label="Draft version" bind:value={draft} disabled={busy}>
        {#each drafts as item, index (item.revision)}
          <option value={item}>#{index + 1} · {new Date(item.savedAt).toLocaleString()} · {item.text.length} characters</option>
        {/each}
      </select>
    {/if}
    <label for="recovery-text">Draft for {path}</label>
    <textarea id="recovery-text" readonly value={draft.text} rows="8"></textarea>
    <div class="recovery-actions">
      <button disabled={busy} onclick={() => void copyDraft()}>Copy draft</button>
      <button disabled={busy} onclick={() => void discardDraft()}>Discard draft</button>
    </div>
  {/if}
  {#if message}<p role="status">{message}</p>{/if}
  <form method="dialog"><button>Close</button></form>
</dialog>

<style>
  .recovery-dialog { color: var(--ink); }
  .recovery-dialog::backdrop { background: rgb(0 0 0 / 40%); }
  ul { padding-inline-start: 1.25rem; }
  li { margin-block: 0.25rem; }
  li button { max-width: 100%; overflow-wrap: anywhere; }
  textarea { display: block; width: 100%; margin: 0.5rem 0; resize: vertical; }
  .recovery-actions { display: flex; flex-wrap: wrap; gap: 0.5rem; }
  form { margin-top: 0.75rem; }
</style>
