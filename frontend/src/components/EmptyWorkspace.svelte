<script lang="ts">
  import logo from '../../logo_ideas/pynepad-logo.svg?raw'
  import Icon from './Icon.svelte'

  let {
    addDisabled = false,
    onAdd,
  }: {
    addDisabled?: boolean
    onAdd: () => void
  } = $props()
</script>

<div class="empty-workspace">
  <div class="empty-workspace-mark" aria-hidden="true">{@html logo}</div>
  <h2>Select a workspace</h2>
  <p>Choose a workspace from the sidebar or add a new folder.</p>
  <button
    type="button"
    class="empty-add-workspace-btn"
    disabled={addDisabled}
    onclick={onAdd}
  >
    <Icon name="plus" size={14} />
    <span>Add workspace</span>
  </button>
</div>

<style>
  .empty-workspace {
    display: flex;
    flex-direction: column;
    align-items: center;
    text-align: center;
    width: min(360px, 100%);
  }

  .empty-workspace-mark {
    width: 48px;
    height: 48px;
    margin-bottom: 18px;
    color: var(--ink);
    opacity: 0.16;
  }
  .empty-workspace-mark :global(svg) {
    display: block;
    width: 100%;
    height: 100%;
  }

  h2 {
    margin: 0;
    color: var(--ink);
    font-size: 1.25rem;
    font-weight: 600;
    letter-spacing: -0.01em;
    line-height: 1.25;
  }

  p {
    margin: 8px 0 0;
    max-width: 34ch;
    color: var(--ink-muted);
    font-size: 0.9231rem;
    line-height: 1.5;
  }

  .empty-add-workspace-btn {
    display: inline-flex;
    align-items: center;
    gap: 7px;
    min-height: var(--control-h);
    margin-top: 20px;
    padding: 5px 14px;
    border: 1px solid var(--border-strong);
    border-radius: var(--radius-control);
    background: var(--bg-elevated);
    color: var(--ink);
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
    border-color: color-mix(in srgb, var(--ink) 28%, transparent);
    background: var(--bg-chip);
    color: var(--ink);
  }
  .empty-add-workspace-btn:active:not(:disabled) {
    background: var(--bg-hover);
  }
  .empty-add-workspace-btn:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }
  .empty-add-workspace-btn:disabled {
    opacity: 0.5;
    cursor: default;
  }
</style>
