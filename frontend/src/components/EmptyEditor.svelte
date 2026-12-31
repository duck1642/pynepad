<script lang="ts">
  import logo from '../../logo_ideas/pynepad-logo.svg?raw'
  import { formatShortcutDisplay, SHORTCUT_DEFINITIONS, type ShortcutActionId } from '../app/shortcuts'

  let { shortcuts }: { shortcuts: Record<ShortcutActionId, string> } = $props()
  const hints = SHORTCUT_DEFINITIONS.filter(({ id }) =>
    id === 'search' || id === 'command_palette' || id === 'content_search'
  )
</script>

<div class="empty-editor">
  <div class="mark" role="img" aria-label="pynepad">{@html logo}</div>
  <dl>
    {#each hints as hint (hint.id)}
      {#if shortcuts[hint.id]}
        <dt>{hint.label}</dt>
        <dd>
          {#each formatShortcutDisplay(shortcuts[hint.id]).split('+') as key}
            <kbd>{key}</kbd>
          {/each}
        </dd>
      {/if}
    {/each}
  </dl>
</div>

<style>
  .empty-editor {
    width: 100%;
    min-height: 0;
    overflow: auto;
    container-type: inline-size;
  }
  .mark {
    width: min(28vh, 200px, 70%);
    margin: auto;
    color: var(--ink);
    opacity: .1;
  }
  .mark :global(svg) { display: block; width: 100%; }
  dl {
    display: grid;
    grid-template-columns: auto auto;
    justify-content: center;
    align-items: center;
    gap: 12px 28px;
    margin: min(5vh, 32px) auto 0;
    text-align: left;
  }
  dl:empty { display: none; }
  dd { display: flex; justify-content: flex-end; flex-wrap: wrap; gap: 4px; margin: 0; }
  kbd {
    font: inherit;
    font-size: var(--text-md);
    min-width: 22px;
    text-align: center;
    background: var(--bg-app);
    border: 1px solid var(--border);
    border-radius: var(--radius-row);
    padding: 2px 6px;
  }
  @container (max-width: 280px) {
    dl { grid-template-columns: 1fr; gap: 4px; text-align: center; }
    dd { justify-content: center; margin-bottom: 8px; }
  }
</style>
