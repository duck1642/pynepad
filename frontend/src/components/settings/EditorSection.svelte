<script lang="ts">
  import type { HighlightColor } from '../../editor/highlightSyntax'
  import Icon from '../Icon.svelte'
  import PopupMenu from '../PopupMenu.svelte'
  import type { EditorPreferences } from '../../sharedTypes'

  let {
    editorPreferences,
    editorPreferencesLoaded,
    editorPreferenceSaving,
    tabSize = 4,
    tabSizeSaving = false,
    tabSizeMessage = '',
    selectionToolbar = { mode: 'off', delay: 500 },
    selectionToolbarSaving = false,
    selectionToolbarMessage = '',
    highlightColors = [],
    highlightColorsSaving = false,
    highlightColorsMessage = '',
    searching,
    showAutosave,
    showAutoReload,
    showReloadNotice,
    showFindReplace,
    showSelectionToolbar,
    showHighlightColors,
    showTabSize,
    onSetEditorPreference,
    onSetTabSize,
    onSetSelectionToolbar,
    onSetHighlightColors,
  }: {
    editorPreferences: EditorPreferences
    editorPreferencesLoaded: boolean
    editorPreferenceSaving: Partial<Record<keyof EditorPreferences, boolean>>
    tabSize?: number
    tabSizeSaving?: boolean
    tabSizeMessage?: string
    selectionToolbar?: { mode: 'off' | 'auto' | 'context'; delay: number }
    selectionToolbarSaving?: boolean
    selectionToolbarMessage?: string
    highlightColors?: HighlightColor[]
    highlightColorsSaving?: boolean
    highlightColorsMessage?: string
    searching: boolean
    showAutosave: boolean
    showAutoReload: boolean
    showReloadNotice: boolean
    showFindReplace: boolean
    showSelectionToolbar: boolean
    showHighlightColors: boolean
    showTabSize: boolean
    onSetEditorPreference: (key: keyof EditorPreferences, input: HTMLInputElement) => void | Promise<void>
    onSetTabSize?: (size: number) => void | Promise<void>
    onSetSelectionToolbar?: (value: { mode: 'off' | 'auto' | 'context'; delay: number }) => void | Promise<void>
    onSetHighlightColors?: (colors: HighlightColor[]) => void | Promise<void>
  } = $props()

  let selectionModeMenuOpen = $state(false)
  let selectionDelayMenuOpen = $state(false)
  let defaultHighlightMenuOpen = $state(false)
  let newHighlightName = $state('')
  let newHighlightHex = $state('#e08f6a')
  let highlightColorError = $state('')

  let archivedColors = $derived(highlightColors.filter(c => c.archived))
  let activeColors = $derived(highlightColors.filter(c => !c.archived))
  let defaultColor = $derived(activeColors.find(c => c.is_default))

  function addHighlightColor(event: SubmitEvent) {
    event.preventDefault()
    highlightColorError = ''
    const id = newHighlightName.trim().toLowerCase()
    const hex = newHighlightHex.trim().toLowerCase()
    if (!/^[a-z0-9_-]{1,32}$/.test(id)) {
      highlightColorError = 'Use 1-32 lowercase letters, numbers, "-" or "_".'
      return
    }
    if (id === 'default') {
      highlightColorError = 'This name is reserved for plain highlights.'
      return
    }
    if (archivedColors.some(c => c.id === id || c.hex === hex)) {
      highlightColorError = 'This name or color is archived. Restore it below.'
      return
    }
    if (highlightColors.some((c) => c.id.toLowerCase() === id)) {
      highlightColorError = `Name "${id}" already exists.`
      return
    }
    if (highlightColors.some((c) => c.hex.toLowerCase() === hex)) {
      const owner = highlightColors.find((c) => c.hex.toLowerCase() === hex)
      highlightColorError = `Color ${hex} is already used by "${owner?.id ?? ''}".`
      return
    }
    newHighlightName = ''
    void onSetHighlightColors?.([...highlightColors, { id, hex }])
  }

  function archiveColor(id: string, archived: boolean) {
    highlightColorError = ''
    void onSetHighlightColors?.(highlightColors.map(c => c.id === id && !c.is_default ? { ...c, archived } : c))
  }

  function setDefaultColor(id: string) {
    highlightColorError = ''
    void onSetHighlightColors?.(highlightColors.map(c => ({ ...c, is_default: c.id === id })))
  }
</script>

<section class="settings-group" data-settings-group="editor">
  <div class="settings-group-header">
    <h2>Editor</h2>
    {#if searching}<span class="settings-group-scope">Application</span>{/if}
  </div>
  <div class="settings-group-items">
    {#if showAutosave}
      <label class="setting-row setting-row-toggle" class:is-modified={editorPreferences.autosave}>
        <div class="setting-info">
          <div class="setting-title"><span class="setting-cat">Editor:</span><span class="setting-label">Save changes automatically</span></div>
          <span class="setting-desc">Write edits to disk after a short pause without pressing Ctrl+S.</span>
        </div>
        <div class="setting-control">
          <input
            class="setting-switch"
            type="checkbox"
            checked={editorPreferences.autosave}
            disabled={!editorPreferencesLoaded || editorPreferenceSaving.autosave}
            onchange={(event) => onSetEditorPreference('autosave', event.currentTarget)}
          />
        </div>
      </label>
    {/if}
    {#if showAutoReload}
      <label class="setting-row setting-row-toggle" class:is-modified={!editorPreferences.auto_reload}>
        <div class="setting-info">
          <div class="setting-title"><span class="setting-cat">Editor:</span><span class="setting-label">Auto-reload unchanged notes</span></div>
          <span class="setting-desc">Reload notes when the disk version changes and there are no local edits.</span>
        </div>
        <div class="setting-control">
          <input
            class="setting-switch"
            type="checkbox"
            checked={editorPreferences.auto_reload}
            disabled={!editorPreferencesLoaded || editorPreferenceSaving.auto_reload}
            onchange={(event) => onSetEditorPreference('auto_reload', event.currentTarget)}
          />
        </div>
      </label>
    {/if}
    {#if showReloadNotice}
      <label class="setting-row setting-row-toggle" class:is-modified={!editorPreferences.reload_notice}>
        <div class="setting-info">
          <div class="setting-title"><span class="setting-cat">Editor:</span><span class="setting-label">Reload notice</span></div>
          <span class="setting-desc">Show a notice after reloading a changed note.</span>
        </div>
        <div class="setting-control">
          <input
            class="setting-switch"
            type="checkbox"
            checked={editorPreferences.reload_notice}
            disabled={!editorPreferencesLoaded || editorPreferenceSaving.reload_notice}
            onchange={(event) => onSetEditorPreference('reload_notice', event.currentTarget)}
          />
        </div>
      </label>
    {/if}
    {#if showFindReplace}
      <label class="setting-row setting-row-toggle" class:is-modified={!editorPreferences.find_replace}>
        <div class="setting-info">
          <div class="setting-title"><span class="setting-cat">Editor:</span><span class="setting-label">Replace in Find</span></div>
          <span class="setting-desc">Show replacement controls when searching the current document with Ctrl+F.</span>
        </div>
        <div class="setting-control">
          <input class="setting-switch" type="checkbox" aria-label="Replace in Find"
            checked={editorPreferences.find_replace}
            disabled={!editorPreferencesLoaded || editorPreferenceSaving.find_replace}
            onchange={(event) => onSetEditorPreference('find_replace', event.currentTarget)} />
        </div>
      </label>
    {/if}
    {#if showSelectionToolbar}
      <div class="setting-row">
        <div class="setting-info"><div class="setting-title"><span class="setting-cat">Editor:</span><span class="setting-label">Selection toolbar</span></div><span class="setting-desc">Experimental: currently available for a single-line selection outside code, links and frontmatter.</span>{#if selectionToolbarMessage}<span role="alert" class="setting-feedback setting-feedback-error">{selectionToolbarMessage}</span>{/if}</div>
        <div class="setting-control setting-control-wrap">
          <div class="setting-inline-field">
            <span class="setting-inline-label">Open</span>
            <details class="setting-select setting-select-compact" bind:open={selectionModeMenuOpen}>
              <summary aria-label="Selection toolbar mode" aria-disabled={selectionToolbarSaving} onclick={(event) => { if (selectionToolbarSaving) event.preventDefault() }}>
                <span>{selectionToolbar.mode === 'auto' ? 'After selection' : selectionToolbar.mode === 'context' ? 'Right-click menu' : 'Off'}</span>
                <Icon name="chevron-down" size={14} />
              </summary>
              <PopupMenu class="setting-select-menu" label="Selection toolbar mode">
                {#each [{ value: 'off', label: 'Off', disabled: false }, { value: 'auto', label: 'After selection', disabled: false }, { value: 'context', label: 'Right-click menu', disabled: false }] as option (option.value)}
                  {@const selected = selectionToolbar.mode === option.value}
                  <button type="button" class="popup-menu-item" aria-pressed={selected} disabled={selectionToolbarSaving || option.disabled} onclick={() => { selectionModeMenuOpen = false; void onSetSelectionToolbar?.({ ...selectionToolbar, mode: option.value as 'off' | 'auto' | 'context' }) }}>
                    {option.label}{#if selected}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}
                  </button>
                {/each}
              </PopupMenu>
            </details>
          </div>
          <div class="setting-inline-field">
            <span class="setting-inline-label">Delay</span>
            <details class="setting-select setting-select-compact" bind:open={selectionDelayMenuOpen}>
              <summary aria-label="Selection toolbar delay" aria-disabled={selectionToolbarSaving || selectionToolbar.mode !== 'auto'} onclick={(event) => { if (selectionToolbarSaving || selectionToolbar.mode !== 'auto') event.preventDefault() }}>
                <span>{selectionToolbar.delay === 0 ? 'Immediate' : selectionToolbar.delay === 250 ? 'Short' : selectionToolbar.delay === 900 ? 'Long' : 'Normal'}</span>
                <Icon name="chevron-down" size={14} />
              </summary>
              <PopupMenu class="setting-select-menu" label="Selection toolbar delay">
                {#each [{ value: 0, label: 'Immediate' }, { value: 250, label: 'Short' }, { value: 500, label: 'Normal' }, { value: 900, label: 'Long' }] as option (option.value)}
                  {@const selected = selectionToolbar.delay === option.value}
                  <button type="button" class="popup-menu-item" aria-pressed={selected} disabled={selectionToolbarSaving || selectionToolbar.mode !== 'auto'} onclick={() => { selectionDelayMenuOpen = false; void onSetSelectionToolbar?.({ ...selectionToolbar, delay: option.value }) }}>
                    {option.label}{#if selected}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}
                  </button>
                {/each}
              </PopupMenu>
            </details>
          </div>
        </div>
      </div>
    {/if}
    {#if showHighlightColors}
      <div class="setting-row">
        <div class="setting-info">
          <div class="setting-title"><span class="setting-cat">Editor:</span><span class="setting-label">Highlight colors</span></div>
          <span class="setting-desc">Plain <code>==text==</code> follows the default color. Named highlights keep their color even when archived.</span>
          {#if highlightColorError || highlightColorsMessage}<span role="alert" class="setting-feedback setting-feedback-error">{highlightColorError || highlightColorsMessage}</span>{/if}
          <div class="default-highlight">
            <span class="setting-inline-label">Default highlight color</span>
            <details class="setting-select setting-select-compact" bind:open={defaultHighlightMenuOpen}>
              <summary aria-label="Default highlight color" aria-disabled={highlightColorsSaving} onclick={(event) => { if (highlightColorsSaving) event.preventDefault() }}>
                <span>{defaultColor?.id ?? ''}</span>
                <Icon name="chevron-down" size={14} />
              </summary>
              <PopupMenu class="setting-select-menu" label="Default highlight color">
                {#each activeColors as color (color.id)}
                  {@const selected = defaultColor?.id === color.id}
                  <button type="button" class="popup-menu-item" aria-pressed={selected} disabled={highlightColorsSaving} onclick={() => { defaultHighlightMenuOpen = false; setDefaultColor(color.id) }}>
                    {color.id}{#if selected}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}
                  </button>
                {/each}
              </PopupMenu>
            </details>
          </div>
          <div class="setting-highlight-chips" aria-label="Configured highlight colors">
            {#each activeColors as item (item.id)}
              <span class="setting-highlight-chip">
                <span class="setting-highlight-dot" style:background-color={item.hex}></span>
                <span>{item.id}</span>
                {#if !item.is_default}
                  <button type="button" aria-label={`Archive ${item.id} highlight color`} disabled={highlightColorsSaving} title="Archive color" onclick={() => archiveColor(item.id, true)}>×</button>
                {/if}
              </span>
            {/each}
          </div>
          {#if archivedColors.length}
            <details class="archived-colors">
              <summary>Archived colors ({archivedColors.length})</summary>
              {#each archivedColors as color (color.id)}
                <div><span class="setting-highlight-dot" style:background-color={color.hex}></span>
                  {color.id} {color.hex}
                  <button disabled={highlightColorsSaving} onclick={() => archiveColor(color.id, false)}>Restore</button>
                </div>
              {/each}
            </details>
          {/if}
        </div>
        <form class="setting-control setting-highlight-form" onsubmit={addHighlightColor}>
          <input type="text" aria-label="Highlight color name" placeholder="name (e.g. urgent)" bind:value={newHighlightName} oninput={() => { highlightColorError = '' }} disabled={highlightColorsSaving} />
          <input type="color" aria-label="Highlight color value" bind:value={newHighlightHex} oninput={() => { highlightColorError = '' }} disabled={highlightColorsSaving} />
          <button type="submit" disabled={highlightColorsSaving}>Add</button>
        </form>
      </div>
    {/if}
    {#if showTabSize}
      <div class="setting-row" class:is-modified={tabSize !== 4}>
        <div class="setting-info">
          <div class="setting-title"><span class="setting-cat">Editor:</span><span class="setting-label">Tab size</span></div>
          <span class="setting-desc">Number of spaces inserted when pressing Tab.</span>
          {#if tabSizeMessage}
            <span class="setting-feedback setting-feedback-error" role="alert">{tabSizeMessage}</span>
          {/if}
        </div>
        <div class="setting-control">
          <div class="font-size-stepper" role="group" aria-label="Tab size">
            <button
              type="button"
              aria-label="Decrease tab size"
              disabled={!editorPreferencesLoaded || tabSizeSaving || tabSize <= 2}
              onclick={() => onSetTabSize?.(tabSize - 1)}
            >-</button>
            <span>{tabSize}</span>
            <button
              type="button"
              aria-label="Increase tab size"
              disabled={!editorPreferencesLoaded || tabSizeSaving || tabSize >= 8}
              onclick={() => onSetTabSize?.(tabSize + 1)}
            >+</button>
          </div>
        </div>
      </div>
    {/if}
  </div>
</section>
