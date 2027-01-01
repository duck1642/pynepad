<script lang="ts">
  import { onMount } from 'svelte'
  import Icon from '../Icon.svelte'
  import PopupMenu from '../PopupMenu.svelte'
  import type { InterfaceFont, StartupMode } from '../../sharedTypes'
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
    showUiFont = true,
    showStartup = true,
    onSetInterfaceFont,
  }: {
    interfaceFont: InterfaceFont
    interfaceDisabled: boolean
    searching: boolean
    showUiFont?: boolean
    showStartup?: boolean
    onSetInterfaceFont: (patch: Partial<InterfaceFont>) => Promise<void>
  } = $props()

  let uiFontMenuOpen = $state(false)
  let uiWeightMenuOpen = $state(false)
  let startupMenuOpen = $state(false)

  const startupOptions: { value: StartupMode; label: string }[] = [
    { value: 'picker', label: 'Workspace picker' },
    { value: 'last', label: 'Last workspace' },
  ]
  let startupMode = $state<StartupMode>('picker')
  let startupLoaded = $state(false)
  let startupAvailable = $state(false)
  let startupSaving = $state(false)
  let startupMessage = $state('')

  let startupDisabled = $derived(!startupAvailable || !startupLoaded || startupSaving)
  let startupLabel = $derived(
    startupOptions.find((option) => option.value === startupMode)?.label ?? 'Workspace picker',
  )
  let modStartup = $derived(startupMode !== 'picker')

  onMount(async () => {
    const api = window.pywebview?.api
    if (!api || typeof api.get_startup_mode !== 'function' || typeof api.set_startup_mode !== 'function') {
      startupAvailable = false
      startupLoaded = true
      return
    }
    startupAvailable = true
    try {
      const value = await api.get_startup_mode()
      startupMode = value === 'last' ? 'last' : 'picker'
    } catch (error) {
      startupMessage = error instanceof Error ? error.message : 'Could not load startup mode.'
    } finally {
      startupLoaded = true
    }
  })

  async function handleSetStartupMode(mode: StartupMode) {
    if (mode === startupMode || startupDisabled) return
    const api = window.pywebview?.api
    if (!api || typeof api.set_startup_mode !== 'function') {
      startupAvailable = false
      return
    }
    startupSaving = true
    startupMessage = ''
    try {
      const saved = await api.set_startup_mode(mode)
      startupMode = saved === 'last' ? 'last' : 'picker'
      startupMessage = 'Saved.'
    } catch (error) {
      startupMessage = error instanceof Error ? error.message : 'Could not save startup mode.'
    } finally {
      startupSaving = false
    }
  }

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
    {#if showUiFont}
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
    {/if}
    {#if showStartup}
      <div class="setting-row" class:is-modified={modStartup}>
        <div class="setting-info">
          <div class="setting-title"><span class="setting-cat">Interface:</span><span class="setting-label">Startup</span></div>
          <span class="setting-desc">Choose what Pynepad opens when the application starts.</span>
          {#if startupMessage}<span role="status" class="setting-feedback">{startupMessage}</span>{/if}
        </div>
        <div class="setting-control">
          <details class="setting-select" bind:open={startupMenuOpen}>
            <summary aria-label="Startup" aria-disabled={startupDisabled} onclick={(event) => { if (startupDisabled) event.preventDefault() }}>
              <span>{startupLabel}</span>
              <Icon name="chevron-down" size={14} />
            </summary>
            <PopupMenu class="setting-select-menu" label="Startup">
              {#each startupOptions as option (option.value)}
                {@const selected = startupMode === option.value}
                <button
                  class="popup-menu-item"
                  aria-pressed={selected}
                  disabled={startupDisabled}
                  onclick={() => { startupMenuOpen = false; void handleSetStartupMode(option.value) }}
                >
                  {option.label}{#if selected}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}
                </button>
              {/each}
            </PopupMenu>
          </details>
        </div>
      </div>
    {/if}
  </div>
</section>
