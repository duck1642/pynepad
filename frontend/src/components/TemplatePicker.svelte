<script lang="ts">
  import { onMount } from 'svelte'

  let {
    folder,
    files,
    loading = false,
    error = '',
    onSelect,
    onConfigureFolder,
    onClose,
  }: {
    folder: string
    files: string[]
    loading?: boolean
    error?: string
    onSelect: (path: string) => void | Promise<void>
    onConfigureFolder: () => void | Promise<void>
    onClose: () => void
  } = $props()

  let dialogEl = $state<HTMLElement>()
  let query = $state('')
  let visibleFiles = $derived(files.filter((path) => path.toLowerCase().includes(query.trim().toLowerCase())))

  onMount(() => { requestAnimationFrame(() => dialogEl?.focus()) })

  function handleKeys(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault()
      onClose()
      return
    }
    if (event.key !== 'Tab' || !dialogEl) return
    const focusable = Array.from(dialogEl.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)'))
    if (!focusable.length) return
    if (event.shiftKey && (document.activeElement === focusable[0] || document.activeElement === dialogEl)) {
      event.preventDefault()
      focusable.at(-1)?.focus()
    } else if (!event.shiftKey && document.activeElement === focusable.at(-1)) {
      event.preventDefault()
      focusable[0]?.focus()
    }
  }
</script>

<div class="modal-backdrop template-picker-backdrop" role="presentation" onclick={(event) => { if (event.target === event.currentTarget) onClose() }} onkeydown={handleKeys}>
  <div class="modal-dialog template-picker-dialog" bind:this={dialogEl} role="dialog" aria-modal="true" aria-label="Insert template" tabindex="-1">
    <header class="modal-header template-picker-header">
      <div><h2>Insert template</h2><p title={folder}>{folder || 'No template folder configured'}</p></div>
      <button type="button" class="btn-ghost btn-icon template-picker-close" aria-label="Close template picker" onclick={onClose}>×</button>
    </header>
    <div class="modal-body template-picker-body">
      <input class="field template-picker-search" bind:value={query} aria-label="Filter templates" placeholder="Filter templates…" />
      {#if loading}
        <p class="template-picker-empty" role="status">Loading templates…</p>
      {:else if visibleFiles.length > 0}
        <div class="template-picker-list" role="listbox" aria-label="Markdown templates">
          {#each visibleFiles as path (path)}
            <button type="button" class="template-picker-item" role="option" aria-selected="false" onclick={() => void onSelect(path)}>
              <span>{path.split('/').at(-1) ?? path}</span>
              {#if path.includes('/')}<small>{path}</small>{/if}
            </button>
          {/each}
        </div>
      {:else}
        <p class="template-picker-empty">No Markdown templates found in this folder.</p>
      {/if}
      {#if error}<p class="notice notice-error template-picker-error" role="alert">{error}</p>{/if}
    </div>
    <footer class="modal-footer template-picker-footer">
      <button type="button" class="text-button btn-secondary" onclick={() => void onConfigureFolder()}>Set folder</button>
      <button type="button" class="text-button btn-secondary" onclick={onClose}>Cancel</button>
    </footer>
  </div>
</div>

<style>
  .template-picker-dialog {
    max-height: min(620px, 88vh);
    outline: none;
  }

  .template-picker-header {
    gap: 12px;
    padding: 12px 16px;
  }

  .template-picker-header h2 {
    margin: 0;
    font-size: var(--text-base);
    font-weight: 600;
  }

  .template-picker-header p {
    max-width: 420px;
    margin: 2px 0 0;
    overflow: hidden;
    color: var(--ink-muted);
    font-size: var(--text-sm);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .template-picker-close {
    font-size: 20px;
  }

  .template-picker-body {
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-height: 100px;
  }

  .template-picker-list {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .template-picker-item {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 2px;
    padding: 7px 10px;
    border: 1px solid transparent;
    border-radius: var(--radius-row);
    background: transparent;
    color: var(--ink);
    font: inherit;
    text-align: left;
    cursor: pointer;
    transition:
      background-color var(--dur-fast) var(--ease-standard),
      color var(--dur-fast) var(--ease-standard);
  }

  .template-picker-item:hover,
  .template-picker-item:focus-visible {
    border-color: transparent;
    background: var(--bg-hover);
  }

  .template-picker-item small {
    color: var(--ink-muted);
    font-size: var(--text-sm);
  }

  .template-picker-empty {
    margin: 12px 0;
    color: var(--ink-muted);
    font-size: var(--text-md);
  }

  .template-picker-error {
    margin: 0;
    color: var(--error);
  }

  .template-picker-footer {
    justify-content: space-between;
  }

  @media (max-width: 560px) {
    .template-picker-backdrop {
      padding: 0;
    }

    .template-picker-dialog {
      width: 100vw;
      height: 100vh;
      max-height: 100vh;
      border-radius: 0;
    }
  }
</style>
