<script lang="ts">
  import type { Snippet } from 'svelte'
  import Icon from './Icon.svelte'
  import PopupMenu from './PopupMenu.svelte'
  import logo from '../../logo_ideas/pynepad-logo.svg?raw'
  import type { DocumentKind, EditorViewSettings } from '../sharedTypes'

  let {
    filePanelOpen,
    outlineOpen,
    activeDocumentKind,
    activeViewSettings,
    viewMenuOpen = $bindable(false),
    zoomPercent = 100,
    inert = false,
    onToggleFilePanel,
    onToggleOutlinePanel,
    onToggleEditorViewSetting,
    onZoomIn,
    onZoomOut,
    onResetZoom,
    center,
  }: {
    filePanelOpen: boolean
    outlineOpen: boolean
    activeDocumentKind: DocumentKind | null
    activeViewSettings: EditorViewSettings | null
    viewMenuOpen: boolean
    zoomPercent?: number
    inert?: boolean
    onToggleFilePanel: () => void
    onToggleOutlinePanel: () => void
    onToggleEditorViewSetting: (setting: keyof EditorViewSettings) => void
    onZoomIn?: () => void
    onZoomOut?: () => void
    onResetZoom?: () => void
    center?: Snippet
  } = $props()
  let compactMenu = $state<HTMLDetailsElement>()
  function toggleSetting(setting: keyof EditorViewSettings) {
    onToggleEditorViewSetting(setting)
    if (compactMenu) compactMenu.open = false
  }
  let barWidth = $state(0)
  let menuWidth = $state(0)
  // Reserve the centered search field, both margins and the panel toggles.
  let compact = $derived(barWidth < 560 + 2 * (menuWidth + 90))
</script>

{#snippet menus()}
    <button class="menu-item" disabled title="This menu is not available yet">File</button>
    <button class="menu-item" disabled title="This menu is not available yet">Edit</button>
    <details class="view-menu" bind:open={viewMenuOpen}>
      <summary class="menu-item">View</summary>
      <PopupMenu class="view-menu-content" label="View options">
        <button
          class="popup-menu-item"
          disabled={!activeViewSettings}
          aria-pressed={activeViewSettings?.lineNumbers ?? false}
          onclick={() => toggleSetting('lineNumbers')}
        >Line numbers{#if activeViewSettings?.lineNumbers}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}</button>
        <button
          class="popup-menu-item"
          disabled={!activeViewSettings}
          aria-pressed={activeViewSettings?.wordWrap ?? false}
          onclick={() => toggleSetting('wordWrap')}
        >Word wrap{#if activeViewSettings?.wordWrap}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}</button>
        <div class="popup-menu-divider"></div>
        <button
          class="popup-menu-item"
          disabled={zoomPercent >= 200}
          onclick={() => onZoomIn?.()}
        ><span>Zoom in</span><span class="popup-menu-shortcut">Ctrl++</span></button>
        <button
          class="popup-menu-item"
          disabled={zoomPercent <= 80}
          onclick={() => onZoomOut?.()}
        ><span>Zoom out</span><span class="popup-menu-shortcut">Ctrl+-</span></button>
        <button
          class="popup-menu-item"
          disabled={zoomPercent === 100}
          onclick={() => onResetZoom?.()}
        ><span>Reset zoom ({zoomPercent}%)</span><span class="popup-menu-shortcut">Ctrl+0</span></button>
      </PopupMenu>
    </details>
    <button class="menu-item" disabled title="This menu is not available yet">Navigate</button>
    <button class="menu-item" disabled title="This menu is not available yet">Help</button>
{/snippet}

<header bind:clientWidth={barWidth} class="top-bar" class:compact aria-label="Application menu" {inert}>
  <div class="top-bar-left menu-items" aria-label="Menus">
    <span class="top-bar-brand" role="img" aria-label="pynepad">{@html logo}</span>
    <button
      class="menu-sidebar-toggle"
      onclick={onToggleFilePanel}
      aria-label="Toggle files panel"
      aria-pressed={filePanelOpen}
      title="Toggle files panel"
    ><Icon name={filePanelOpen ? 'panel-left' : 'panel-left-closed'} /></button>
    <div class="menu-probe" aria-hidden="true" bind:offsetWidth={menuWidth}>
      {#each ['File', 'Edit', 'View', 'Navigate', 'Help'] as label}<span class="menu-item">{label}</span>{/each}
    </div>
    {#if compact}
      <details bind:this={compactMenu} class="compact-menu">
        <summary class="menu-sidebar-toggle" aria-label="Main menu">
          <svg viewBox="0 0 18 18" aria-hidden="true"><path stroke="currentColor" d="M2 4h14M2 9h14M2 14h14" /></svg>
        </summary>
        <PopupMenu label="Main menu" class="compact-menu-content">
          {@render menus()}
        </PopupMenu>
      </details>
    {:else}
      {@render menus()}
    {/if}
  </div>
  <div class="top-bar-center">
    {@render center?.()}
  </div>
  <div class="top-bar-right">
    <button
      class="menu-sidebar-toggle menu-sidebar-toggle-right"
      onclick={onToggleOutlinePanel}
      disabled={activeDocumentKind !== 'markdown'}
      aria-label="Toggle contents panel"
      aria-pressed={outlineOpen}
      title="Toggle contents panel"
    ><Icon name={outlineOpen ? 'panel-right' : 'panel-right-closed'} /></button>
  </div>
</header>
