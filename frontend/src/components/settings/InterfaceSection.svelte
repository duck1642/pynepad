<script lang="ts">
  import Icon from '../Icon.svelte'
  import PopupMenu from '../PopupMenu.svelte'
  import type { InterfaceFont } from '../../sharedTypes'
  import {
    activeFontPreset,
    fontDisplayLabel,
    fontWeightOptions,
    uiFontPresets,
    weightLabel,
  } from './appearanceHelpers'

  let {
    interfaceFont,
    interfaceDisabled,
    searching,
    onSetInterfaceFont,
  }: {
    interfaceFont: InterfaceFont
    interfaceDisabled: boolean
    searching: boolean
    onSetInterfaceFont: (patch: Partial<InterfaceFont>) => Promise<void>
  } = $props()

  let uiFontMenuOpen = $state(false)
  let uiWeightMenuOpen = $state(false)

  let modUiFont = $derived(
    activeFontPreset(uiFontPresets, interfaceFont.family)?.id !== 'system'
    || interfaceFont.weight !== 400
    || interfaceFont.size !== 13,
  )
</script>

<section class="settings-group" data-settings-group="interface">
  <div class="settings-group-header">
    <h2>Interface</h2>
    {#if searching}<span class="settings-group-scope">Application</span>{/if}
  </div>
  <div class="settings-group-items">
    <div class="setting-row" class:is-modified={modUiFont}>
      <div class="setting-info">
        <div class="setting-title"><span class="setting-cat">Interface:</span><span class="setting-label">Interface font</span></div>
        <span class="setting-desc">Font family, weight, and size for menus, sidebars, and controls.</span>
      </div>
      <div class="setting-control setting-control-wrap">
        <details class="setting-select" bind:open={uiFontMenuOpen}>
          <summary aria-label="Interface font" aria-disabled={interfaceDisabled} onclick={(event) => { if (interfaceDisabled) event.preventDefault() }}>
            <span>{fontDisplayLabel(uiFontPresets, interfaceFont.family)}</span>
            <Icon name="chevron-down" size={14} />
          </summary>
          <PopupMenu class="setting-select-menu" label="Interface font">
            {#each uiFontPresets as preset (preset.id)}
              {@const selected = activeFontPreset(uiFontPresets, interfaceFont.family)?.id === preset.id}
              <button class="popup-menu-item" aria-pressed={selected} disabled={interfaceDisabled} onclick={() => { uiFontMenuOpen = false; void onSetInterfaceFont({ family: [...preset.stack] }) }}>
                {preset.label}{#if selected}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}
              </button>
            {/each}
          </PopupMenu>
        </details>
        <details class="setting-select setting-select-compact" bind:open={uiWeightMenuOpen}>
          <summary aria-label="Interface font weight" aria-disabled={interfaceDisabled} onclick={(event) => { if (interfaceDisabled) event.preventDefault() }}>
            <span>{weightLabel(interfaceFont.weight)}</span>
            <Icon name="chevron-down" size={14} />
          </summary>
          <PopupMenu class="setting-select-menu" label="Interface font weight">
            {#each fontWeightOptions as option (option.value)}
              <button class="popup-menu-item" aria-pressed={interfaceFont.weight === option.value} disabled={interfaceDisabled} onclick={() => { uiWeightMenuOpen = false; void onSetInterfaceFont({ weight: option.value }) }}>
                {option.label}{#if interfaceFont.weight === option.value}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}
              </button>
            {/each}
          </PopupMenu>
        </details>
        <div class="font-size-stepper" role="group" aria-label="Interface font size">
          <button type="button" aria-label="Decrease interface font size" disabled={interfaceDisabled || interfaceFont.size <= 11} onclick={() => void onSetInterfaceFont({ size: interfaceFont.size - 1 })}>−</button>
          <span>{interfaceFont.size}px</span>
          <button type="button" aria-label="Increase interface font size" disabled={interfaceDisabled || interfaceFont.size >= 18} onclick={() => void onSetInterfaceFont({ size: interfaceFont.size + 1 })}>+</button>
        </div>
      </div>
    </div>
  </div>
</section>
