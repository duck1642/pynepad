<script lang="ts">
  import Icon from './Icon.svelte'
  import { tick, untrack } from 'svelte'
  import type { RecoveryDraft } from '../sharedTypes'
  import type { LocalHistoryEntry } from '../app/bridgeTypes'

  let { initialPath }: { initialPath: string } = $props()
  let root = $state(untrack(() => initialPath))
  let file = $state('')
  let drafts = $state.raw<RecoveryDraft[] | null>(null)
  let history = $state.raw<LocalHistoryEntry[] | null>(null)
  let preview = $state<string | null>(null)
  let label = $state('')
  let busy = $state(false)
  let status = $state('')
  let area = $state<HTMLTextAreaElement>()

  function reset() {
    drafts = history = preview = null
    status = ''
  }

  async function read(task: () => Promise<void>) {
    busy = true
    status = ''
    preview = null
    try { await task() }
    catch { status = 'Cannot read this record. Check the paths. Missing, damaged or non-UTF-8 versions cannot be previewed.' }
    finally { busy = false }
  }

  async function copy() {
    if (preview === null) return
    busy = true
    try {
      await navigator.clipboard.writeText(preview)
      status = 'Text copied.'
    } catch {
      busy = false
      await tick()
      area?.focus()
      area?.select()
      status = 'Copy the selected text using your system Copy command.'
    } finally { busy = false }
  }
</script>

<details>
  <summary><Icon name="chevron-down" size={14} />Review previous location</summary>
  <p class="setting-desc">Enter the full previous folder path manually after restarting. The folder can be missing. Records belong to the path, which may have been reused.</p>
  <p class="setting-desc">Copying recovers text only; the original BOM and line endings may not be preserved.</p>
  <fieldset disabled={busy}>
    <label>Previous workspace path<input bind:value={root} oninput={reset} /></label>
    <button class="text-button" disabled={!root} onclick={() => void read(async () => {
      drafts = null
      drafts = await window.pywebview!.api!.list_previous_drafts(root)
    })}>Find drafts</button>
    {#if drafts}
      {#each drafts as draft, index (draft.revision)}
        <button class="text-button" onclick={() => {
          label = draft.path
          preview = draft.text
          status = ''
        }}>#{index + 1} · {draft.path} · {new Date(draft.savedAt).toLocaleString()}</button>
      {:else}
        <span class="setting-desc">No drafts found at this path.</span>
      {/each}
    {/if}
    <label>Previous file path relative to that folder
      <input placeholder="Notes/example.md" bind:value={file} oninput={() => { history = preview = null; status = '' }} />
    </label>
    <span class="setting-desc">Local history requires the original relative file path, including the extension.</span>
    <button class="text-button" disabled={!root || !file} onclick={() => void read(async () => {
      history = null
      history = (await window.pywebview!.api!.list_previous_history(root, file)).reverse()
    })}>Find history</button>
    {#if history}
      {#each history as entry, index (entry.id)}
        <button class="text-button" onclick={() => void read(async () => {
          label = file
          preview = await window.pywebview!.api!.read_previous_history(root, file, entry.id)
        })}>#{index + 1} · {new Date(entry.created_ns / 1e6).toLocaleString()} · {entry.reason} · {entry.size_bytes} bytes</button>
      {:else}
        <span class="setting-desc">No history found for this file.</span>
      {/each}
    {/if}
    {#if preview !== null}
      <label>Read-only preview · {label}
        <textarea readonly rows="7" bind:this={area} value={preview}></textarea>
      </label>
      <button class="text-button" onclick={() => void copy()}>Copy text</button>
    {/if}
  </fieldset>
  {#if status}<p role="status">{status}</p>{/if}
</details>

<style>
  details {
    font-size: var(--text-md);
    overflow-wrap: anywhere;
  }

  summary {
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--ink);
    list-style: none;
    cursor: pointer;
  }

  summary::-webkit-details-marker {
    display: none;
  }

  details:not([open]) summary :global(svg) {
    transform: rotate(-90deg);
  }

  fieldset {
    display: grid;
    gap: 8px;
    min-width: 0;
    margin: 0;
    padding: 0;
    border: 0;
  }

  button {
    justify-self: start;
    max-width: 100%;
    min-height: var(--control-h);
    padding: 4px var(--control-pad-x);
    border: 1px solid var(--border-mid);
    border-radius: var(--radius-control);
    background: transparent;
    color: var(--ink);
    font-size: var(--text-md);
    text-align: left;
    white-space: normal;
    transition:
      background-color var(--dur-fast) var(--ease-standard),
      border-color var(--dur-fast) var(--ease-standard);
  }

  button:hover:not(:disabled) {
    border-color: var(--border-strong);
    background: var(--bg-hover);
  }

  input,
  textarea {
    display: block;
    width: 100%;
    margin-top: 4px;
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

  input {
    min-height: var(--control-h);
  }

  textarea {
    font-family: var(--font-mono);
    line-height: 1.5;
  }

  input:focus,
  input:focus-visible,
  textarea:focus,
  textarea:focus-visible {
    border-color: var(--border-focus);
    outline: none;
  }

  p[role='status'] {
    color: var(--ink-muted);
    font-size: var(--text-md);
  }
</style>
