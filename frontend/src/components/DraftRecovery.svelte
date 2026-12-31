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
  .recovery-dialog {
    width: min(560px, calc(100vw - 32px));
    max-height: min(85vh, 720px);
    padding: 16px 18px;
    overflow: auto;
    border: 1px solid var(--border-mid);
    border-radius: var(--radius-panel);
    background: var(--bg-paper);
    color: var(--ink);
    box-shadow: var(--shadow-pop);
  }

  .recovery-dialog::backdrop {
    background: var(--backdrop-bg);
  }

  h2 {
    margin: 0 0 12px;
    color: var(--ink);
    font-size: var(--text-lg);
    font-weight: 600;
  }

  ul {
    display: flex;
    flex-direction: column;
    gap: 2px;
    margin: 0 0 10px;
    padding: 0;
    list-style: none;
  }

  li button {
    width: 100%;
    max-width: 100%;
    padding: 5px 8px;
    border: 1px solid transparent;
    border-radius: var(--radius-row);
    background: transparent;
    color: var(--ink);
    font-size: var(--text-md);
    text-align: left;
    overflow-wrap: anywhere;
    transition: background-color var(--dur-fast) var(--ease-standard);
  }

  li button:hover:not(:disabled) {
    background: var(--bg-hover);
  }

  label {
    display: block;
    margin-top: 10px;
    color: var(--ink-muted);
    font-size: var(--text-sm);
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
    margin-top: 4px;
  }

  textarea {
    display: block;
    margin: 6px 0 10px;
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

  .recovery-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }

  .recovery-actions button,
  form button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: var(--control-h);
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

  .recovery-actions button:hover:not(:disabled),
  form button:hover:not(:disabled) {
    border-color: var(--border-strong);
    background: var(--bg-hover);
  }

  p {
    margin: 8px 0 0;
    color: var(--ink-muted);
    font-size: var(--text-md);
  }

  form {
    display: flex;
    justify-content: flex-end;
    margin-top: 14px;
    padding-top: 10px;
    border-top: 1px solid var(--border);
  }
</style>
