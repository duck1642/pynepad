<script lang="ts">
  import { tick } from 'svelte'
  import Icon from './Icon.svelte'

  let { items, label, addLabel, inputId, placeholder, disabled = false, busy = false, onSave, onRemove }: {
    items: string[]
    label: string
    addLabel: string
    inputId: string
    placeholder: string
    disabled?: boolean
    busy?: boolean
    onSave?: (value: string, previous?: string) => Promise<boolean>
    onRemove?: (value: string) => Promise<boolean>
  } = $props()

  // null closes the editor, an empty string adds a new row.
  let editing = $state<string | null>(null)
  let value = $state('')
  let input: HTMLInputElement

  async function start(item = '') {
    editing = value = item
    await tick()
    input?.focus()
    input?.select()
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault()
    if (busy || disabled || !value.trim() || editing === null) return
    const submitted = value
    const previous = editing
    if (await onSave?.(submitted.trim(), previous || undefined)) {
      if (editing === previous && value === submitted) editing = null
    }
  }
</script>

{#snippet editor()}
  <form onsubmit={submit}>
    <input class="setting-input" id={inputId} {placeholder} aria-label={label} bind:this={input}
      bind:value spellcheck="false" disabled={disabled || (busy && !!editing)}
      onkeydown={event => {
        if (event.key === 'Escape') {
          event.stopPropagation()
          if (!busy) editing = null
        }
      }} />
    <button class="text-button" disabled={busy || !value.trim()}>{editing ? 'Save' : 'Add'}</button>
    <button type="button" class="text-button" disabled={busy} onclick={() => editing = null}>Cancel</button>
  </form>
{/snippet}

<div class="values">
  <ul aria-label={label}>
    {#each items as item (item)}
      <li>
        {#if editing === item}
          {@render editor()}
        {:else}
          <span>{item}</span>
          <div class="actions">
            <button class="icon-button" aria-label={'Edit ' + item} title="Edit" disabled={disabled || busy || editing !== null} onclick={() => start(item)}><Icon name="pencil" size={14} /></button>
            <button class="icon-button" aria-label={'Remove ' + item} title="Remove" disabled={disabled || busy || editing !== null} onclick={() => onRemove?.(item)}><Icon name="x" size={14} /></button>
          </div>
        {/if}
      </li>
    {/each}
  </ul>
  {#if editing === ''}
    {@render editor()}
  {:else if editing === null}
    <button type="button" class="text-button" disabled={disabled || busy} onclick={() => start()}>{addLabel}</button>
  {/if}
</div>

<style>
  .values { min-width: 0; width: 100%; }
  ul { margin: 0 0 5px; padding: 0; list-style: none; }
  li { display: flex; align-items: center; justify-content: space-between; min-height: var(--row-h); padding: 0 4px; border-radius: var(--radius-row); }
  li span { font: var(--text-base) var(--font-mono); overflow-wrap: anywhere; }
  li:hover, li:focus-within { background: var(--bg-hover); }
  .actions { display: flex; opacity: 0; }
  li:hover .actions, li:focus-within .actions { opacity: 1; }
  .actions button { width: 24px; height: 24px; }
  form { display: flex; flex: 1; flex-wrap: wrap; min-width: 0; gap: 6px; }
  form input { flex: 1 1 120px; min-width: 0; }
</style>
