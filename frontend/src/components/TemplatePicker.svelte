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
    if (event.shiftKey && document.activeElement === focusable[0]) {
      event.preventDefault()
      focusable.at(-1)?.focus()
    } else if (!event.shiftKey && document.activeElement === focusable.at(-1)) {
      event.preventDefault()
      focusable[0]?.focus()
    }
  }
</script>

<div class="template-picker-backdrop" role="presentation" onclick={(event) => { if (event.target === event.currentTarget) onClose() }} onkeydown={handleKeys}>
  <div class="template-picker-dialog" bind:this={dialogEl} role="dialog" aria-modal="true" aria-label="Insert template" tabindex="-1">
    <header class="template-picker-header">
      <div><h2>Insert template</h2><p title={folder}>{folder || 'No template folder configured'}</p></div>
      <button type="button" class="icon-button" aria-label="Close template picker" onclick={onClose}>×</button>
    </header>
    <div class="template-picker-body">
      <input class="template-picker-search" bind:value={query} aria-label="Filter templates" placeholder="Filter templates…" />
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
      {#if error}<p class="template-picker-error" role="alert">{error}</p>{/if}
    </div>
    <footer class="template-picker-footer">
      <button type="button" class="text-button" onclick={() => void onConfigureFolder()}>Set folder</button>
      <button type="button" class="text-button" onclick={onClose}>Cancel</button>
    </footer>
  </div>
</div>

<style>
  .template-picker-backdrop {
    position: fixed;
    inset: 0;
    z-index: var(--z-modal);
    display: grid;
    place-items: center;
    padding: 18px;
    background: var(--backdrop-bg);
  }

  .template-picker-dialog {
    display: flex;
    flex-direction: column;
    width: min(520px, 96vw);
    max-height: min(620px, 88vh);
    overflow: hidden;
    border: 1px solid var(--border-mid);
    border-radius: var(--radius-panel);
    background: var(--bg-paper);
    color: var(--ink);
    box-shadow: var(--shadow-pop);
    outline: none;
  }

  .template-picker-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 12px 16px;
    border-bottom: 1px solid var(--border);
    background: var(--bg-panel);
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

  .template-picker-body {
    display: flex;
    flex-direction: column;
    gap: 10px;
    min-height: 100px;
    padding: 14px;
    overflow: auto;
  }

  .template-picker-search {
    min-height: var(--control-h);
    padding: 0 var(--control-pad-x);
    border: 1px solid var(--border-mid);
    border-radius: var(--radius-control);
    background: var(--bg-input);
    color: var(--ink);
    font: inherit;
    font-size: var(--text-base);
    transition:
      border-color var(--dur-fast) var(--ease-standard),
      box-shadow var(--dur-fast) var(--ease-standard);
  }

  .template-picker-search::placeholder {
    color: var(--ink-faint);
  }

  .template-picker-search:focus,
  .template-picker-search:focus-visible {
    border-color: var(--border-focus);
    outline: none;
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
    font-size: var(--text-md);
  }

  .template-picker-footer {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    padding: 10px 14px;
    border-top: 1px solid var(--border);
    background: var(--bg-panel);
  }

  .template-picker-footer :global(.text-button) {
    border: 1px solid var(--border-mid);
    border-radius: var(--radius-control);
    background: transparent;
    color: var(--ink);
  }

  .template-picker-footer :global(.text-button:hover:not(:disabled)) {
    border-color: var(--border-strong);
    background: var(--bg-hover);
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
