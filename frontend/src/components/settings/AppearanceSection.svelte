<script lang="ts">
  import Icon from '../Icon.svelte'
  import PopupMenu from '../PopupMenu.svelte'
  import type {
    AppearanceFonts,
    AppearanceFontSizes,
    AppearanceFontWeights,
    AppearancePatch,
    AppearanceView,
  } from '../../sharedTypes'
  import {
    activeFontPreset,
    bodyFontPresets,
    fontDisplayLabel,
    fontWeightOptions,
    monoFontPresets,
    weightLabel,
  } from './appearanceHelpers'

  let {
    appearance,
    appearanceDisabled,
    themeOptions,
    searching,
    showAppearanceGroup,
    showTheme,
    showTypographyGroup,
    showBodyFont,
    showMonoFont,
    onSetAppearance,
  }: {
    appearance: AppearanceView
    appearanceDisabled: boolean
    themeOptions: { value: string; label: string }[]
    searching: boolean
    showAppearanceGroup: boolean
    showTheme: boolean
    showTypographyGroup: boolean
    showBodyFont: boolean
    showMonoFont: boolean
    onSetAppearance: (patch: AppearancePatch) => void | Promise<void>
  } = $props()

  let themeMenuOpen = $state(false)
  let bodyFontMenuOpen = $state(false)
  let monoFontMenuOpen = $state(false)
  let bodyWeightMenuOpen = $state(false)
  let monoWeightMenuOpen = $state(false)

  let modTheme = $derived(appearance.theme !== 'warm-charcoal')
  let modBodyFont = $derived(
    activeFontPreset(bodyFontPresets, appearance.fonts.body)?.id !== 'palatino'
    || appearance.font_weights.body !== 400
    || appearance.font_sizes.body !== 16,
  )
  let modMonoFont = $derived(
    activeFontPreset(monoFontPresets, appearance.fonts.monospace)?.id !== 'cascadia'
    || appearance.font_weights.monospace !== 400
    || appearance.font_sizes.monospace !== 14,
  )

  function updateFont(kind: keyof AppearanceFonts, stack: string[]) {
    void onSetAppearance({ fonts: { ...appearance.fonts, [kind]: [...stack] } })
  }

  function stepFontSize(kind: keyof AppearanceFontSizes, delta: number, min: number, max: number) {
    const next = Math.min(max, Math.max(min, appearance.font_sizes[kind] + delta))
    if (next === appearance.font_sizes[kind]) return
    void onSetAppearance({ font_sizes: { ...appearance.font_sizes, [kind]: next } })
  }

  function updateFontWeight(kind: keyof AppearanceFontWeights, weight: number) {
    if (weight === appearance.font_weights[kind]) return
    void onSetAppearance({ font_weights: { ...appearance.font_weights, [kind]: weight } })
  }
</script>

{#if showAppearanceGroup}
  <section class="settings-group" data-settings-group="appearance">
    <div class="settings-group-header">
      <h2>Appearance</h2>
      {#if searching}<span class="settings-group-scope">Workspace</span>{/if}
    </div>
    <div class="settings-group-items">
      {#if showTheme}
        <div class="setting-row" class:is-modified={modTheme}>
          <div class="setting-info">
            <div class="setting-title"><span class="setting-cat">Appearance:</span><span class="setting-label">Theme</span></div>
            <span class="setting-desc">Color palette used across panels and editor.</span>
          </div>
          <div class="setting-control">
            <details class="setting-select" bind:open={themeMenuOpen}>
              <summary aria-label="Theme" aria-disabled={appearanceDisabled} onclick={(event) => { if (appearanceDisabled) event.preventDefault() }}>
                <span>{themeOptions.find((option) => option.value === appearance.theme)?.label ?? appearance.theme}</span>
                <Icon name="chevron-down" size={14} />
              </summary>
              <PopupMenu class="setting-select-menu" label="Theme">
                {#each themeOptions as option (option.value)}
                  {@const selected = appearance.theme === option.value}
                  <button type="button" class="popup-menu-item" aria-pressed={selected} disabled={appearanceDisabled} onclick={() => { themeMenuOpen = false; void onSetAppearance({ theme: option.value }) }}>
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
{/if}

{#if showTypographyGroup}
  <section class="settings-group" data-settings-group="typography">
    <div class="settings-group-header">
      <h2>Typography</h2>
      {#if searching}<span class="settings-group-scope">Workspace</span>{/if}
    </div>
    <div class="settings-group-items">
    {#if showBodyFont}
      <div class="setting-row" class:is-modified={modBodyFont}>
        <div class="setting-info">
          <div class="setting-title"><span class="setting-cat">Typography:</span><span class="setting-label">Reading font</span></div>
          <span class="setting-desc">Font family, weight, and size for notes in Live Preview and Read mode.</span>
        </div>
        <div class="setting-control setting-control-wrap">
          <details class="setting-select" bind:open={bodyFontMenuOpen}>
            <summary aria-label="Reading font" aria-disabled={appearanceDisabled} onclick={(event) => { if (appearanceDisabled) event.preventDefault() }}>
              <span>{fontDisplayLabel(bodyFontPresets, appearance.fonts.body)}</span>
              <Icon name="chevron-down" size={14} />
            </summary>
            <PopupMenu class="setting-select-menu" label="Reading font">
              {#each bodyFontPresets as preset (preset.id)}
                {@const selected = activeFontPreset(bodyFontPresets, appearance.fonts.body)?.id === preset.id}
                <button class="popup-menu-item" aria-pressed={selected} disabled={appearanceDisabled} onclick={() => { bodyFontMenuOpen = false; updateFont('body', preset.stack) }}>
                  {preset.label}{#if selected}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}
                </button>
              {/each}
            </PopupMenu>
          </details>
          <details class="setting-select setting-select-compact" bind:open={bodyWeightMenuOpen}>
            <summary aria-label="Reading font weight" aria-disabled={appearanceDisabled} onclick={(event) => { if (appearanceDisabled) event.preventDefault() }}>
              <span>{weightLabel(appearance.font_weights.body)}</span>
              <Icon name="chevron-down" size={14} />
            </summary>
            <PopupMenu class="setting-select-menu" label="Reading font weight">
              {#each fontWeightOptions as option (option.value)}
                <button class="popup-menu-item" aria-pressed={appearance.font_weights.body === option.value} disabled={appearanceDisabled} onclick={() => { bodyWeightMenuOpen = false; updateFontWeight('body', option.value) }}>
                  {option.label}{#if appearance.font_weights.body === option.value}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}
                </button>
              {/each}
            </PopupMenu>
          </details>
          <div class="font-size-stepper" role="group" aria-label="Reading font size">
            <button type="button" aria-label="Decrease reading font size" disabled={appearanceDisabled || appearance.font_sizes.body <= 13} onclick={() => stepFontSize('body', -1, 13, 24)}>−</button>
            <span>{appearance.font_sizes.body}px</span>
            <button type="button" aria-label="Increase reading font size" disabled={appearanceDisabled || appearance.font_sizes.body >= 24} onclick={() => stepFontSize('body', 1, 13, 24)}>+</button>
          </div>
        </div>
      </div>
    {/if}
    {#if showMonoFont}
      <div class="setting-row" class:is-modified={modMonoFont}>
        <div class="setting-info">
          <div class="setting-title"><span class="setting-cat">Typography:</span><span class="setting-label">Editor &amp; code font</span></div>
          <span class="setting-desc">Monospace font family, weight, and size for Source mode and code blocks.</span>
        </div>
        <div class="setting-control setting-control-wrap">
          <details class="setting-select" bind:open={monoFontMenuOpen}>
            <summary aria-label="Editor and code font" aria-disabled={appearanceDisabled} onclick={(event) => { if (appearanceDisabled) event.preventDefault() }}>
              <span>{fontDisplayLabel(monoFontPresets, appearance.fonts.monospace)}</span>
              <Icon name="chevron-down" size={14} />
            </summary>
            <PopupMenu class="setting-select-menu" label="Editor and code font">
              {#each monoFontPresets as preset (preset.id)}
                {@const selected = activeFontPreset(monoFontPresets, appearance.fonts.monospace)?.id === preset.id}
                <button class="popup-menu-item" aria-pressed={selected} disabled={appearanceDisabled} onclick={() => { monoFontMenuOpen = false; updateFont('monospace', preset.stack) }}>
                  {preset.label}{#if selected}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}
                </button>
              {/each}
            </PopupMenu>
          </details>
          <details class="setting-select setting-select-compact" bind:open={monoWeightMenuOpen}>
            <summary aria-label="Editor and code font weight" aria-disabled={appearanceDisabled} onclick={(event) => { if (appearanceDisabled) event.preventDefault() }}>
              <span>{weightLabel(appearance.font_weights.monospace)}</span>
              <Icon name="chevron-down" size={14} />
            </summary>
            <PopupMenu class="setting-select-menu" label="Editor and code font weight">
              {#each fontWeightOptions as option (option.value)}
                <button class="popup-menu-item" aria-pressed={appearance.font_weights.monospace === option.value} disabled={appearanceDisabled} onclick={() => { monoWeightMenuOpen = false; updateFontWeight('monospace', option.value) }}>
                  {option.label}{#if appearance.font_weights.monospace === option.value}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}
                </button>
              {/each}
            </PopupMenu>
          </details>
          <div class="font-size-stepper" role="group" aria-label="Editor and code font size">
            <button type="button" aria-label="Decrease editor font size" disabled={appearanceDisabled || appearance.font_sizes.monospace <= 11} onclick={() => stepFontSize('monospace', -1, 11, 22)}>−</button>
            <span>{appearance.font_sizes.monospace}px</span>
            <button type="button" aria-label="Increase editor font size" disabled={appearanceDisabled || appearance.font_sizes.monospace >= 22} onclick={() => stepFontSize('monospace', 1, 11, 22)}>+</button>
          </div>
        </div>
      </div>
    {/if}
  </div>
</section>
{/if}
