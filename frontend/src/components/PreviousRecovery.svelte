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
  details { font-size: 0.85rem; overflow-wrap: anywhere; }
  summary { display: flex; align-items: center; gap: 6px; cursor: pointer; color: var(--ink); list-style: none; }
  summary::-webkit-details-marker { display: none; }
  details:not([open]) summary :global(svg) { transform: rotate(-90deg); }
  fieldset { border: 0; min-width: 0; margin: 0; padding: 0; display: grid; gap: 8px; }
  button { justify-self: start; max-width: 100%; white-space: normal; text-align: left; }
  input, textarea { display: block; width: 100%; margin-top: 4px; padding: 5px; color: var(--ink); background: transparent; border: 1px solid var(--border); }
</style>
