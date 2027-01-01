<script lang="ts">
  import Icon from '../Icon.svelte'
  import PopupMenu from '../PopupMenu.svelte'
  import type {
    AppearancePatch,
    AppearanceView,
    FrontmatterFontRole,
    MarkdownAppearance,
    MarkdownColorRole,
  } from '../../sharedTypes'
  import {
    activeFontPreset,
    bodyFontPresets,
    fontDisplayLabel,
    markdownFontWeightOptions,
    markdownWeightLabel,
  } from './appearanceHelpers'

  let {
    appearance,
    appearanceDisabled,
    currentThemeLabel,
    defaultHighlightHex,
    searching,
    showMarkdownStylesGroup,
    showThemeColorsGroup,
    onSetAppearance,
  }: {
    appearance: AppearanceView
    appearanceDisabled: boolean
    currentThemeLabel: string
    defaultHighlightHex?: string
    searching: boolean
    showMarkdownStylesGroup: boolean
    showThemeColorsGroup: boolean
    onSetAppearance: (patch: AppearancePatch) => void | Promise<void>
  } = $props()

  const colorTokens: { id: string; label: string; cssVar: string; role: string }[] = [
    { id: 'bg-app', label: 'Canvas', cssVar: '--bg-app', role: 'Outer backdrop' },
    { id: 'bg-panel', label: 'Panels', cssVar: '--bg-panel', role: 'Sidebars & bars' },
    { id: 'bg-paper', label: 'Paper', cssVar: '--bg-paper', role: 'Note surface' },
    { id: 'ink', label: 'Text', cssVar: '--ink', role: 'Primary ink' },
    { id: 'accent', label: 'Accent', cssVar: '--accent', role: 'Active & focus' },
    { id: 'link', label: 'Links', cssVar: '--link', role: 'Note & web links' },
    { id: 'warn', label: 'Warning', cssVar: '--warn', role: 'Unsaved & folders' },
    { id: 'border', label: 'Borders', cssVar: '--border', role: 'Dividers' },
  ]
  const markdownColorRoles: { id: MarkdownColorRole; label: string; role: string }[] = [
    { id: 'h1', label: 'Heading 1', role: '# Document title' },
    { id: 'h2', label: 'Heading 2', role: '## Section heading' },
    { id: 'h3', label: 'Heading 3', role: '### Subsection heading' },
    { id: 'h4', label: 'Heading 4', role: '#### Level 4 heading' },
    { id: 'h5', label: 'Heading 5', role: '##### Level 5 heading' },
    { id: 'h6', label: 'Heading 6', role: '###### Level 6 heading' },
    { id: 'bold', label: 'Bold', role: '**Strong text**' },
    { id: 'italic', label: 'Italic', role: '*Emphasis text*' },
    { id: 'inline_code', label: 'Inline code', role: '`monospace` text color' },
    { id: 'blockquote', label: 'Blockquote', role: '> Quote text color' },
    { id: 'table_border', label: 'Table grid', role: '| Grid & outer border |' },
  ]
  const frontmatterFontOptions: { value: FrontmatterFontRole; label: string }[] = [
    { value: 'ui', label: 'Interface font' },
    { value: 'body', label: 'Reading font' },
    { value: 'mono', label: 'Editor font' },
  ]

  let headingFontMenuOpen = $state(false)
  let headingWeightMenuOpen = $state(false)
  let blockquoteWeightMenuOpen = $state(false)
  let frontmatterFontMenuOpen = $state(false)

  let frontmatterFontLabel = $derived(
    frontmatterFontOptions.find((option) => option.value === appearance.markdown.frontmatter_font)?.label ?? 'Editor font',
  )
  let activeThemeOverrides = $derived(appearance.theme_overrides[appearance.theme] ?? {})
  let hasThemeColorOverrides = $derived(markdownColorRoles.some((role) => Boolean(activeThemeOverrides[role.id])))
  let hasMarkdownStyleOverrides = $derived(
    appearance.markdown.heading_font !== null
    || appearance.markdown.heading_weight !== null
    || appearance.markdown.heading_italic
    || appearance.markdown.blockquote_weight !== null
    || appearance.markdown.blockquote_italic
    || !appearance.markdown.strike_completed
    || !appearance.markdown.link_underline
    || appearance.markdown.table_striped
    || appearance.markdown.frontmatter_font !== 'mono',
  )
  let modHeadings = $derived(
    appearance.markdown.heading_font !== null
    || appearance.markdown.heading_weight !== null
    || appearance.markdown.heading_italic,
  )
  let modBlockquotes = $derived(
    appearance.markdown.blockquote_weight !== null
    || appearance.markdown.blockquote_italic,
  )
  let modTables = $derived(appearance.markdown.table_striped)
  let modFrontmatterFont = $derived(appearance.markdown.frontmatter_font !== 'mono')

  function defaultThemeHex(id: string, role: MarkdownColorRole): string {
    const custom = appearance.custom_themes[id]
    const theme = custom?.base ?? id
    const token = role === 'inline_code' ? 'warn' : role === 'table_border' ? 'bg-chip'
      : ['h4', 'h5', 'blockquote'].includes(role) ? 'ink-muted' : role === 'h6' ? 'ink-faint' : 'ink'
    if (custom?.colors[token]) return custom.colors[token]
    if (theme === 'warm-paper' || theme === 'sage-light') {
      if (role === 'h4' || role === 'h5' || role === 'blockquote') return theme === 'sage-light' ? '#62685f' : '#6d655a'
      if (role === 'h6') return theme === 'sage-light' ? '#898f86' : '#948b7e'
      if (role === 'inline_code') return '#a66321'
      if (role === 'table_border') return theme === 'sage-light' ? '#e6e2d8' : '#e7e0d2'
      return theme === 'sage-light' ? '#222521' : '#26221c'
    }
    if (theme === 'sage-dark') {
      if (role === 'h4' || role === 'h5' || role === 'blockquote') return '#a1a59e'
      if (role === 'h6') return '#737870'
      if (role === 'inline_code') return '#d8a25e'
      if (role === 'table_border') return '#303530'
      return '#e5e3dc'
    }
    if (role === 'h4' || role === 'h5' || role === 'blockquote') return '#a89f91'
    if (role === 'h6') return '#7b7367'
    if (role === 'inline_code') return '#d8a05a'
    if (role === 'table_border') return '#35302a'
    return '#eae4d8'
  }

  function headingFontLabel(): string {
    return appearance.markdown.heading_font
      ? fontDisplayLabel(bodyFontPresets, appearance.markdown.heading_font)
      : 'Reading font'
  }

  function updateMarkdown(patch: Partial<MarkdownAppearance>) {
    void onSetAppearance({ markdown: { ...appearance.markdown, ...patch } })
  }

  function resetAllMarkdownStyles() {
    void onSetAppearance({
      markdown: {
        heading_font: null,
        heading_weight: null,
        heading_italic: false,
        blockquote_weight: null,
        blockquote_italic: false,
        strike_completed: true,
        link_underline: true,
        table_striped: false,
        frontmatter_font: 'mono',
      },
    })
  }

  function setMarkdownColor(role: MarkdownColorRole, color: string) {
    const normalized = color.trim().toLowerCase()
    if (!/^#[0-9a-f]{6}$/.test(normalized)) return
    const nextThemeColors = { ...(appearance.theme_overrides[appearance.theme] ?? {}), [role]: normalized }
    void onSetAppearance({
      theme_overrides: { ...appearance.theme_overrides, [appearance.theme]: nextThemeColors },
    })
  }

  function resetMarkdownColor(role: MarkdownColorRole) {
    const currentThemeColors = appearance.theme_overrides[appearance.theme]
    if (!currentThemeColors || !(role in currentThemeColors)) return
    const nextThemeColors = { ...currentThemeColors }
    delete nextThemeColors[role]
    const nextOverrides = { ...appearance.theme_overrides }
    if (Object.keys(nextThemeColors).length > 0) nextOverrides[appearance.theme] = nextThemeColors
    else delete nextOverrides[appearance.theme]
    void onSetAppearance({ theme_overrides: nextOverrides })
  }

  function resetAllMarkdownColorsForTheme() {
    const currentThemeColors = appearance.theme_overrides[appearance.theme]
    if (!currentThemeColors) return
    const nextThemeColors = { ...currentThemeColors }
    for (const role of markdownColorRoles) delete nextThemeColors[role.id]
    const nextOverrides = { ...appearance.theme_overrides }
    if (Object.keys(nextThemeColors).length > 0) nextOverrides[appearance.theme] = nextThemeColors
    else delete nextOverrides[appearance.theme]
    void onSetAppearance({ theme_overrides: nextOverrides })
  }
</script>

{#if showMarkdownStylesGroup}
  <section class="settings-group" data-settings-group="markdown-styles">
    <div class="settings-group-header">
      <h2>Markdown styles</h2>
      {#if searching}<span class="settings-group-scope">Workspace</span>{/if}
    </div>
    <div class="settings-group-items">
        {#if !searching}
          <details class="markdown-preview" open>
            <summary><Icon name="chevron-down" size={14} />Preview</summary>
            <div class="markdown-sample note-read" role="group" aria-label="Markdown preview">
              <div>
                {#each [1,2,3,4,5,6] as level}
                  <svelte:element this={`h${level}`}>Heading {level}</svelte:element>
                {/each}
              </div>
              <div>
                <p>Read the <span class="sample-link">field notes</span> before <mark class="note-highlight" style:--hl-color={defaultHighlightHex}>sunset</mark>. Save as <code>notes.md</code>.</p>
                <blockquote>Return to the river in spring.</blockquote>
                <ul><li><input type="checkbox" checked disabled /> <span class="task-done">Prepare the map</span></li><li><input type="checkbox" disabled /> Pack the camera</li></ul>
              </div>
            </div>
          </details>
        {/if}
        <div class="setting-row" class:is-modified={modHeadings}>
          <div class="setting-info">
            <div class="setting-title"><span class="setting-cat">Markdown:</span><span class="setting-label">Headings (H1–H6)</span></div>
            <span class="setting-desc">Shared font family, weight, and italic style for all heading levels.</span>
          </div>
          <div class="setting-control setting-control-wrap">
            <details class="setting-select" bind:open={headingFontMenuOpen}>
              <summary aria-label="Heading font" aria-disabled={appearanceDisabled} onclick={(event) => { if (appearanceDisabled) event.preventDefault() }}>
                <span>{headingFontLabel()}</span>
                <Icon name="chevron-down" size={14} />
              </summary>
              <PopupMenu class="setting-select-menu" label="Heading font">
                <button
                  class="popup-menu-item"
                  aria-pressed={appearance.markdown.heading_font === null}
                  disabled={appearanceDisabled}
                  onclick={() => { headingFontMenuOpen = false; updateMarkdown({ heading_font: null }) }}
                >
                  Reading font{#if appearance.markdown.heading_font === null}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}
                </button>
                {#each bodyFontPresets as preset (preset.id)}
                  {@const selected = appearance.markdown.heading_font !== null && activeFontPreset(bodyFontPresets, appearance.markdown.heading_font)?.id === preset.id}
                  <button
                    class="popup-menu-item"
                    aria-pressed={selected}
                    disabled={appearanceDisabled}
                    onclick={() => { headingFontMenuOpen = false; updateMarkdown({ heading_font: [...preset.stack] }) }}
                  >
                    {preset.label}{#if selected}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}
                  </button>
                {/each}
              </PopupMenu>
            </details>
            <details class="setting-select setting-select-compact" bind:open={headingWeightMenuOpen}>
              <summary aria-label="Heading weight" aria-disabled={appearanceDisabled} onclick={(event) => { if (appearanceDisabled) event.preventDefault() }}>
                <span>{markdownWeightLabel(appearance.markdown.heading_weight)}</span>
                <Icon name="chevron-down" size={14} />
              </summary>
              <PopupMenu class="setting-select-menu" label="Heading weight">
                <button
                  class="popup-menu-item"
                  aria-pressed={appearance.markdown.heading_weight === null}
                  disabled={appearanceDisabled}
                  onclick={() => { headingWeightMenuOpen = false; updateMarkdown({ heading_weight: null }) }}
                >
                  Theme default{#if appearance.markdown.heading_weight === null}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}
                </button>
                {#each markdownFontWeightOptions as option (option.value)}
                  <button
                    class="popup-menu-item"
                    aria-pressed={appearance.markdown.heading_weight === option.value}
                    disabled={appearanceDisabled}
                    onclick={() => { headingWeightMenuOpen = false; updateMarkdown({ heading_weight: option.value }) }}
                  >
                    {option.label}{#if appearance.markdown.heading_weight === option.value}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}
                  </button>
                {/each}
              </PopupMenu>
            </details>
            <label class="setting-inline-toggle">
              <span>Italic</span>
              <input
                class="setting-switch"
                type="checkbox"
                aria-label="Heading italic"
                checked={appearance.markdown.heading_italic}
                disabled={appearanceDisabled}
                onchange={(event) => updateMarkdown({ heading_italic: event.currentTarget.checked })}
              />
            </label>
            <button
              class="text-button text-button-compact"
              type="button"
              aria-label="Reset heading styles"
              disabled={appearanceDisabled || (appearance.markdown.heading_font === null && appearance.markdown.heading_weight === null && !appearance.markdown.heading_italic)}
              onclick={() => updateMarkdown({ heading_font: null, heading_weight: null, heading_italic: false })}
            >Reset</button>
          </div>
        </div>

        <label class="setting-row setting-row-toggle" class:is-modified={!appearance.markdown.strike_completed}>
          <div class="setting-info">
            <div class="setting-title"><span class="setting-cat">Markdown:</span><span class="setting-label">Strike through completed tasks</span></div>
          </div>
          <div class="setting-control">
            <input
              class="setting-switch"
              type="checkbox"
              aria-label="Strike through completed tasks"
              checked={appearance.markdown.strike_completed}
              disabled={appearanceDisabled}
              onchange={(event) => updateMarkdown({ strike_completed: event.currentTarget.checked })}
            />
          </div>
        </label>
        <label class="setting-row setting-row-toggle" class:is-modified={!appearance.markdown.link_underline}>
          <div class="setting-info">
            <div class="setting-title"><span class="setting-cat">Markdown:</span><span class="setting-label">Show link underline</span></div>
          </div>
          <div class="setting-control">
            <input
              class="setting-switch"
              type="checkbox"
              aria-label="Show link underline"
              checked={appearance.markdown.link_underline}
              disabled={appearanceDisabled}
              onchange={(event) => updateMarkdown({ link_underline: event.currentTarget.checked })}
            />
          </div>
        </label>
        <div class="setting-row" class:is-modified={modBlockquotes}>
          <div class="setting-info">
            <div class="setting-title"><span class="setting-cat">Markdown:</span><span class="setting-label">Blockquotes</span></div>
            <span class="setting-desc">Font weight and italic style for quoted blocks.</span>
          </div>
          <div class="setting-control setting-control-wrap">
            <details class="setting-select setting-select-compact" bind:open={blockquoteWeightMenuOpen}>
              <summary aria-label="Blockquote weight" aria-disabled={appearanceDisabled} onclick={(event) => { if (appearanceDisabled) event.preventDefault() }}>
                <span>{markdownWeightLabel(appearance.markdown.blockquote_weight)}</span>
                <Icon name="chevron-down" size={14} />
              </summary>
              <PopupMenu class="setting-select-menu" label="Blockquote weight">
                <button
                  class="popup-menu-item"
                  aria-pressed={appearance.markdown.blockquote_weight === null}
                  disabled={appearanceDisabled}
                  onclick={() => { blockquoteWeightMenuOpen = false; updateMarkdown({ blockquote_weight: null }) }}
                >
                  Theme default{#if appearance.markdown.blockquote_weight === null}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}
                </button>
                {#each markdownFontWeightOptions as option (option.value)}
                  <button
                    class="popup-menu-item"
                    aria-pressed={appearance.markdown.blockquote_weight === option.value}
                    disabled={appearanceDisabled}
                    onclick={() => { blockquoteWeightMenuOpen = false; updateMarkdown({ blockquote_weight: option.value }) }}
                  >
                    {option.label}{#if appearance.markdown.blockquote_weight === option.value}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}
                  </button>
                {/each}
              </PopupMenu>
            </details>
            <label class="setting-inline-toggle">
              <span>Italic</span>
              <input
                class="setting-switch"
                type="checkbox"
                aria-label="Blockquote italic"
                checked={appearance.markdown.blockquote_italic}
                disabled={appearanceDisabled}
                onchange={(event) => updateMarkdown({ blockquote_italic: event.currentTarget.checked })}
              />
            </label>
            <button
              class="text-button text-button-compact"
              type="button"
              aria-label="Reset blockquote styles"
              disabled={appearanceDisabled || (appearance.markdown.blockquote_weight === null && !appearance.markdown.blockquote_italic)}
              onclick={() => updateMarkdown({ blockquote_weight: null, blockquote_italic: false })}
            >Reset</button>
          </div>
        </div>

        <div class="setting-row" class:is-modified={modTables}>
          <div class="setting-info">
            <div class="setting-title"><span class="setting-cat">Markdown:</span><span class="setting-label">Tables</span></div>
            <span class="setting-desc">Optional alternating row shading (zebra) on top of the tinted header.</span>
          </div>
          <div class="setting-control setting-control-wrap">
            <label class="setting-inline-toggle">
              <span>Alternating rows</span>
              <input
                class="setting-switch"
                type="checkbox"
                aria-label="Table striped rows"
                checked={appearance.markdown.table_striped}
                disabled={appearanceDisabled}
                onchange={(event) => updateMarkdown({ table_striped: event.currentTarget.checked })}
              />
            </label>
            <button
              class="text-button text-button-compact"
              type="button"
              aria-label="Reset table styles"
              disabled={appearanceDisabled || !appearance.markdown.table_striped}
              onclick={() => updateMarkdown({ table_striped: false })}
            >Reset</button>
          </div>
        </div>

        <div class="setting-row" class:is-modified={modFrontmatterFont}>
          <div class="setting-info">
            <div class="setting-title"><span class="setting-cat">Markdown:</span><span class="setting-label">Frontmatter</span></div>
            <span class="setting-desc">Font family used in the frontmatter metadata card.</span>
          </div>
          <div class="setting-control setting-control-wrap">
            <details class="setting-select" bind:open={frontmatterFontMenuOpen}>
              <summary aria-label="Frontmatter font" aria-disabled={appearanceDisabled} onclick={(event) => { if (appearanceDisabled) event.preventDefault() }}>
                <span>{frontmatterFontLabel}</span>
                <Icon name="chevron-down" size={14} />
              </summary>
              <PopupMenu class="setting-select-menu" label="Frontmatter font">
                {#each frontmatterFontOptions as option (option.value)}
                  <button
                    class="popup-menu-item"
                    aria-pressed={appearance.markdown.frontmatter_font === option.value}
                    disabled={appearanceDisabled}
                    onclick={() => { frontmatterFontMenuOpen = false; updateMarkdown({ frontmatter_font: option.value }) }}
                  >
                    <span>{option.label}</span>
                    {#if appearance.markdown.frontmatter_font === option.value}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}
                  </button>
                {/each}
              </PopupMenu>
            </details>
            <button
              class="text-button text-button-compact"
              type="button"
              aria-label="Reset frontmatter font"
              disabled={appearanceDisabled || appearance.markdown.frontmatter_font === 'mono'}
              onclick={() => updateMarkdown({ frontmatter_font: 'mono' })}
            >Reset</button>
          </div>
        </div>

        <div class="setting-row setting-row-stack" class:is-modified={hasThemeColorOverrides}>
          <div class="setting-info">
            <div class="setting-title"><span class="setting-cat">Markdown:</span><span class="setting-label">Markdown text colors ({currentThemeLabel})</span></div>
            <span class="setting-desc">Per-theme text color overrides. Empty roles inherit from the active theme.</span>
          </div>
          <div class="color-token-list" aria-label="Markdown color roles">
            {#each markdownColorRoles as role (role.id)}
              {@const customColor = activeThemeOverrides[role.id]}
              <div class="color-token-item color-token-row">
                <input
                  class="color-token-picker"
                  type="color"
                  aria-label={`${role.label} color`}
                  value={customColor ?? defaultThemeHex(appearance.theme, role.id)}
                  disabled={appearanceDisabled}
                  onchange={(event) => setMarkdownColor(role.id, event.currentTarget.value)}
                />
                <span class="color-token-name">{role.label}</span>
                <span class="color-token-role">{role.role}</span>
                <span class="color-token-status" class:customized={Boolean(customColor)}>{customColor ?? 'Theme default'}</span>
                <button
                  class="text-button text-button-compact"
                  type="button"
                  aria-label={`Reset ${role.label} color`}
                  disabled={appearanceDisabled || !customColor}
                  onclick={() => resetMarkdownColor(role.id)}
                >Reset</button>
              </div>
            {/each}
          </div>
        </div>

        <div class="setting-row theme-actions-row">
          <div class="theme-actions-group">
            <button
              class="text-button"
              type="button"
              disabled={appearanceDisabled || !hasThemeColorOverrides}
              onclick={resetAllMarkdownColorsForTheme}
            >Reset colors for {currentThemeLabel}</button>
            <button
              class="text-button"
              type="button"
              disabled={appearanceDisabled || !hasMarkdownStyleOverrides}
              onclick={resetAllMarkdownStyles}
            >Reset all formatting</button>
          </div>
        </div>
    </div>
  </section>
{/if}

{#if showThemeColorsGroup}
  <section class="settings-group" data-settings-group="theme-colors">
    <div class="settings-group-header">
      <h2>Theme colors</h2>
      <span class="settings-group-scope">{searching ? 'Workspace · Coming soon' : 'Coming soon'}</span>
    </div>
    <div class="settings-group-items">
        <div class="setting-row setting-row-stack">
          <div class="setting-info">
            <span class="setting-label">Interface colors</span>
            <span class="setting-desc">Customize semantic color roles for the active theme.</span>
          </div>
          <div class="color-token-list" aria-label="Interface color roles">
            {#each colorTokens as token (token.id)}
              <button class="color-token-item" type="button" disabled title="Not available yet">
                <span class="color-token-swatch" style:background={`var(${token.cssVar})`}></span>
                <span class="color-token-name">{token.label}</span>
                <span class="color-token-role">{token.role}</span>
                <span class="color-token-var">{token.cssVar}</span>
              </button>
            {/each}
          </div>
        </div>
        <div class="setting-row theme-actions-row">
          <div class="theme-actions-group">
            <button class="text-button" type="button" disabled title="Not available yet">Save as new theme</button>
            <button class="text-button" type="button" disabled title="Not available yet">Import theme</button>
            <button class="text-button" type="button" disabled title="Not available yet">Export theme</button>
          </div>
          <button class="text-button" type="button" disabled title="Not available yet">Reset defaults</button>
        </div>
    </div>
  </section>
{/if}
