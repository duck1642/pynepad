<script lang="ts">
  import logo from '../../logo_ideas/pynepad-logo.svg?raw'
  import Icon from './Icon.svelte'

  let {
    workspaces,
    workspaceLabel,
    disabled = false,
    addDisabled = false,
    onSelect,
    onAdd,
  }: {
    workspaces: string[]
    workspaceLabel: (workspace: string) => string
    disabled?: boolean
    addDisabled?: boolean
    onSelect: (workspace: string) => void
    onAdd: () => void
  } = $props()
</script>

<div class="empty-workspace">
  <header class="empty-workspace-head">
    <div class="empty-workspace-mark" aria-hidden="true">{@html logo}</div>
    <div class="empty-workspace-copy">
      <h2>Select a workspace</h2>
      <p>
        {#if workspaces.length > 0}
          Open a recent folder below or add a new workspace.
        {:else}
          Add a folder on your computer to start writing.
        {/if}
      </p>
    </div>
  </header>

  {#if workspaces.length > 0}
    <div class="empty-workspace-section">
      <div class="empty-workspace-label">Workspaces</div>
      <ul class="empty-workspace-list" aria-label="Saved workspaces">
        {#each workspaces as workspace (workspace)}
          <li>
            <button
              type="button"
              class="empty-workspace-item"
              {disabled}
              onclick={() => onSelect(workspace)}
              title={workspace}
            >
              <span class="empty-workspace-icon" aria-hidden="true">
                <Icon name="folder" size={15} />
              </span>
              <span class="empty-workspace-meta">
                <span class="empty-workspace-name">{workspaceLabel(workspace)}</span>
                <span class="empty-workspace-path">{workspace}</span>
              </span>
              <span class="empty-workspace-chevron" aria-hidden="true">
                <Icon name="chevron-right" size={14} />
              </span>
            </button>
          </li>
        {/each}
      </ul>
    </div>
  {/if}

  <div class="empty-workspace-footer" class:has-list={workspaces.length > 0}>
    <button
      type="button"
      class="empty-add-workspace-btn"
      class:primary={workspaces.length === 0}
      disabled={addDisabled}
      onclick={onAdd}
    >
      <Icon name="plus" size={14} />
      <span>Add workspace</span>
    </button>
  </div>
</div>

<style>
  .empty-workspace {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 18px;
    width: min(400px, 100%);
    text-align: left;
  }

  .empty-workspace-head {
    display: flex;
    align-items: flex-start;
    gap: 14px;
  }

  .empty-workspace-mark {
    flex: 0 0 34px;
    width: 34px;
    height: 34px;
    margin-top: 2px;
    color: var(--ink);
    opacity: 0.32;
  }
  .empty-workspace-mark :global(svg) {
    display: block;
    width: 100%;
    height: 100%;
  }

  .empty-workspace-copy {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
  }
  .empty-workspace-copy h2 {
    margin: 0;
    color: var(--ink);
    font-size: 1.25rem;
    font-weight: 600;
    letter-spacing: -0.01em;
    line-height: 1.25;
  }
  .empty-workspace-copy p {
    margin: 0;
    color: var(--ink-muted);
    font-size: 0.9231rem;
    line-height: 1.45;
  }

  .empty-workspace-section {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding-top: 14px;
    border-top: 1px solid var(--border);
  }

  .empty-workspace-label {
    padding: 0 6px;
    color: var(--ink-faint);
    font-size: 0.7692rem;
    font-weight: 600;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }

  .empty-workspace-list {
    display: flex;
    flex-direction: column;
    gap: 2px;
    max-height: 240px;
    overflow-y: auto;
    margin: 0 -6px;
    padding: 0 6px;
    list-style: none;
  }
  .empty-workspace-list li {
    margin: 0;
    padding: 0;
  }

  .empty-workspace-item {
    display: flex;
    align-items: center;
    gap: 11px;
    width: 100%;
    min-width: 0;
    padding: 8px 8px;
    border: 1px solid transparent;
    border-radius: 7px;
    background: transparent;
    color: var(--ink);
    text-align: left;
    cursor: pointer;
    transition:
      background-color var(--dur-fast) var(--ease-standard),
      border-color var(--dur-fast) var(--ease-standard),
      color var(--dur-fast) var(--ease-standard);
  }
  .empty-workspace-item:hover:not(:disabled) {
    background: var(--bg-hover);
    border-color: var(--border);
  }
  .empty-workspace-item:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -2px;
  }
  .empty-workspace-item:disabled {
    opacity: 0.5;
    cursor: default;
  }

  .empty-workspace-icon {
    flex: 0 0 30px;
    width: 30px;
    height: 30px;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: 6px;
    background: color-mix(in srgb, var(--ink) 5%, transparent);
    color: var(--ink-muted);
    transition:
      background-color var(--dur-fast) var(--ease-standard),
      color var(--dur-fast) var(--ease-standard);
  }
  .empty-workspace-item:hover:not(:disabled) .empty-workspace-icon {
    background: var(--accent-soft);
    color: var(--accent-ink);
  }

  .empty-workspace-meta {
    display: flex;
    flex: 1 1 auto;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .empty-workspace-name,
  .empty-workspace-path {
    display: block;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .empty-workspace-name {
    color: var(--ink);
    font-size: 0.9615rem;
    font-weight: 500;
    line-height: 1.3;
  }
  .empty-workspace-path {
    color: var(--ink-faint);
    font-size: 0.8077rem;
    line-height: 1.3;
  }

  .empty-workspace-chevron {
    flex: 0 0 auto;
    display: inline-flex;
    color: var(--ink-faint);
    opacity: 0.55;
    transition:
      transform var(--dur-fast) var(--ease-standard),
      color var(--dur-fast) var(--ease-standard),
      opacity var(--dur-fast) var(--ease-standard);
  }
  .empty-workspace-item:hover:not(:disabled) .empty-workspace-chevron {
    color: var(--ink-muted);
    opacity: 1;
    transform: translateX(2px);
  }

  .empty-workspace-footer {
    display: flex;
    align-items: center;
    padding-top: 2px;
  }
  .empty-workspace-footer.has-list {
    padding-top: 12px;
    border-top: 1px solid var(--border);
  }

  .empty-add-workspace-btn {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    padding: 7px 13px;
    border: 1px solid var(--border);
    border-radius: 6px;
    background: transparent;
    color: var(--ink-muted);
    font-family: var(--font-ui);
    font-size: 0.9231rem;
    font-weight: 500;
    cursor: pointer;
    transition:
      background-color var(--dur-fast) var(--ease-standard),
      border-color var(--dur-fast) var(--ease-standard),
      color var(--dur-fast) var(--ease-standard);
  }
  .empty-add-workspace-btn:hover:not(:disabled) {
    background: var(--bg-hover);
    border-color: var(--border-strong);
    color: var(--ink);
  }
  .empty-add-workspace-btn.primary {
    border-color: color-mix(in srgb, var(--accent) 45%, transparent);
    background: var(--accent-soft);
    color: var(--accent-ink);
  }
  .empty-add-workspace-btn.primary:hover:not(:disabled) {
    border-color: var(--accent);
    background: var(--accent);
    color: var(--bg-paper);
  }
  .empty-add-workspace-btn:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }
  .empty-add-workspace-btn:disabled {
    opacity: 0.5;
    cursor: default;
  }
</style>
