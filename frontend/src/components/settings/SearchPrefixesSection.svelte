<script lang="ts">
  import {
    DEFAULT_PALETTE_PREFIXES,
    PALETTE_MODE_DEFINITIONS,
    PALETTE_PREFIX_MODES,
    buildPalettePrefixOverrides,
    isValidPalettePrefixChar,
    validatePalettePrefixDraft,
    type PalettePrefixMode,
  } from '../../app/paletteModes'

  let {
    palettePrefixOverrides = {},
    palettePrefixesSaving = false,
    palettePrefixesMessage = '',
    palettePrefixesError = false,
    effectivePalettePrefixes,
    prefixDraft = $bindable(),
    visiblePrefixModes,
    searching,
    onSetPalettePrefixes,
  }: {
    palettePrefixOverrides?: Record<string, string>
    palettePrefixesSaving?: boolean
    palettePrefixesMessage?: string
    palettePrefixesError?: boolean
    effectivePalettePrefixes: Record<PalettePrefixMode, string>
    prefixDraft: Record<PalettePrefixMode, string>
    visiblePrefixModes: typeof PALETTE_MODE_DEFINITIONS
    searching: boolean
    onSetPalettePrefixes?: (prefixes: Record<string, string>) => void | Promise<void>
  } = $props()

  let prefixValidationError = $derived(validatePalettePrefixDraft(prefixDraft))
  let hasPrefixDraftChanges = $derived(
    PALETTE_PREFIX_MODES.some((mode) => (prefixDraft[mode] ?? '') !== effectivePalettePrefixes[mode]),
  )
  let hasSavedPrefixOverrides = $derived(Object.keys(palettePrefixOverrides).length > 0)

  let duplicatePrefixChars = $derived.by(() => {
    const counts = new Map<string, number>()
    for (const mode of PALETTE_PREFIX_MODES) {
      const value = prefixDraft[mode] ?? ''
      if (value) counts.set(value, (counts.get(value) ?? 0) + 1)
    }
    const dups = new Set<string>()
    for (const [ch, count] of counts) {
      if (count > 1) dups.add(ch)
    }
    return dups
  })

  function updatePrefixDraft(mode: PalettePrefixMode, input: HTMLInputElement) {
    const chars = Array.from(input.value)
    const next = chars.length > 0 ? chars[chars.length - 1] : ''
    if (input.value !== next) input.value = next
    prefixDraft = { ...prefixDraft, [mode]: next }
  }

  function resetPrefixDraftRow(mode: PalettePrefixMode) {
    const def = PALETTE_MODE_DEFINITIONS.find((item) => item.id === mode)
    if (!def) return
    prefixDraft = { ...prefixDraft, [mode]: def.defaultPrefix }
  }

  function savePrefixDraft() {
    if (palettePrefixesSaving || prefixValidationError || !hasPrefixDraftChanges) return
    void onSetPalettePrefixes?.(buildPalettePrefixOverrides(prefixDraft))
  }

  function resetAllPrefixes() {
    if (palettePrefixesSaving || (!hasSavedPrefixOverrides && !hasPrefixDraftChanges)) return
    if (!hasSavedPrefixOverrides) {
      prefixDraft = { ...DEFAULT_PALETTE_PREFIXES }
      return
    }
    void onSetPalettePrefixes?.({})
  }
</script>

<section class="settings-group" data-settings-group="search-prefixes">
  <div class="settings-group-header">
    <h2>Search prefixes</h2>
    {#if searching}<span class="settings-group-scope">Application</span>{/if}
  </div>
  <div class="settings-group-items">
    {#if prefixValidationError}
      <p class="setting-feedback setting-feedback-error shortcut-feedback" role="alert">{prefixValidationError}</p>
    {:else if palettePrefixesMessage}
      <p class="setting-feedback shortcut-feedback" class:setting-feedback-error={palettePrefixesError} role={palettePrefixesError ? 'alert' : 'status'}>{palettePrefixesMessage}</p>
    {/if}
    {#each visiblePrefixModes as def (def.id)}
      {@const draftChar = prefixDraft[def.id] ?? ''}
      {@const modified = effectivePalettePrefixes[def.id] !== def.defaultPrefix || draftChar !== def.defaultPrefix}
      {@const rowInvalid = !isValidPalettePrefixChar(draftChar) || duplicatePrefixChars.has(draftChar)}
      {@const exampleText = `${draftChar || def.defaultPrefix}${def.example.slice(1)}`}
      <div class="setting-row" class:is-modified={modified}>
        <div class="setting-info">
          <div class="setting-title"><span class="setting-cat">Search prefixes:</span><span class="setting-label">{def.label}</span></div>
          <span class="setting-desc">{def.description}. Example: <code class="prefix-example-code">{exampleText}</code></span>
        </div>
        <div class="setting-control">
          <input
            id={`settings-prefix-${def.id}`}
            type="text"
            class="setting-input prefix-char-input"
            class:is-invalid={rowInvalid}
            autocomplete="off"
            spellcheck="false"
            aria-label={`${def.label} prefix`}
            aria-invalid={rowInvalid ? 'true' : undefined}
            disabled={palettePrefixesSaving}
            value={draftChar}
            oninput={(event) => updatePrefixDraft(def.id, event.currentTarget)}
            onkeydown={(event) => {
              if (event.key === 'Enter' && !prefixValidationError && hasPrefixDraftChanges) {
                event.preventDefault()
                savePrefixDraft()
              }
            }}
          />
          <button
            type="button"
            class="text-button text-button-compact"
            aria-label={`Reset ${def.label} prefix`}
            disabled={draftChar === def.defaultPrefix || palettePrefixesSaving}
            onclick={() => resetPrefixDraftRow(def.id)}
          >Reset</button>
        </div>
      </div>
    {/each}
    <div class="setting-row theme-actions-row">
      <span class="setting-desc">File search has no prefix. Use a single symbol or punctuation character (not <code>\</code>). Edit multiple rows to swap prefixes, then save together.</span>
      <div class="theme-actions-group">
        <button
          type="button"
          class="text-button"
          disabled={!hasPrefixDraftChanges || Boolean(prefixValidationError) || palettePrefixesSaving}
          onclick={savePrefixDraft}
        >Save prefixes</button>
        <button
          type="button"
          class="text-button"
          disabled={(!hasSavedPrefixOverrides && !hasPrefixDraftChanges) || palettePrefixesSaving}
          onclick={resetAllPrefixes}
        >Reset all prefixes</button>
      </div>
    </div>
  </div>
</section>
