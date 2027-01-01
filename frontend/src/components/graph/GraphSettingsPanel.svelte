<script lang="ts">
  import Icon from '../Icon.svelte'
  import type { ParsedGraphToken } from '../../graph/graphData'
  import type { GraphColorGroup, GraphForces, GraphSharedPrefs } from '../../graph/types'

  let {
    sharedPrefs,
    query = $bindable(''),
    parsedTokens,
    orphanRule,
    unresolvedRule,
    panelEl = $bindable<HTMLDivElement | null>(null),
    onResetForces,
  }: {
    sharedPrefs: GraphSharedPrefs
    query?: string
    parsedTokens: ParsedGraphToken[]
    orphanRule: boolean | undefined
    unresolvedRule: boolean | undefined
    panelEl?: HTMLDivElement | null
    onResetForces: () => void
  } = $props()

  const DEFAULT_GROUP_PALETTE = ['#84ba93', '#d8a05a', '#91cdd1', '#d97264', '#b996d8', '#c7c16c']
  let groupSeq = 0

  let showFilterExamples = $state(false)
  const panels = ['Filters', 'Display', 'Forces'] as const
  let activePanel = $state<typeof panels[number]>('Filters')

  const filterOptions = [
    { label: 'Orphans', key: 'showOrphans' },
    { label: 'Unresolved links', key: 'showUnresolved' },
  ] as const

  function handleForceInput(key: keyof GraphForces, value: number) {
    sharedPrefs.forces = { ...sharedPrefs.forces, [key]: value }
  }

  function addColorGroup() {
    const color = DEFAULT_GROUP_PALETTE[sharedPrefs.colorGroups.length % DEFAULT_GROUP_PALETTE.length]
    const next: GraphColorGroup = { id: `grp-${Date.now()}-${++groupSeq}`, query: '', color }
    sharedPrefs.colorGroups = [...sharedPrefs.colorGroups, next]
  }

  function updateColorGroup(id: string, patch: Partial<GraphColorGroup>) {
    sharedPrefs.colorGroups = sharedPrefs.colorGroups.map((g) => (g.id === id ? { ...g, ...patch } : g))
  }

  function removeColorGroup(id: string) {
    sharedPrefs.colorGroups = sharedPrefs.colorGroups.filter((g) => g.id !== id)
  }
</script>

<div
  class="graph-popover"
  bind:this={panelEl}
  role="dialog"
  aria-label="Graph settings"
>
  <div class="graph-search-area">
    <div class="graph-filter-wrap">
      <span class="graph-filter-icon" aria-hidden="true"><Icon name="search" size={14} /></span>
      <input
        class="graph-filter-input"
        type="search"
        aria-label="Filter graph nodes"
        placeholder="Filter nodes…"
        bind:value={query}
      />
      <button
        type="button"
        class="graph-filter-help-btn"
        aria-label="Filter syntax examples"
        aria-expanded={showFilterExamples}
        title="Show filter examples"
        onclick={() => { showFilterExamples = !showFilterExamples }}
      >?</button>
    </div>
    {#if showFilterExamples}
      <p class="graph-filter-examples">Query rules override switches. Combine with spaces: <code>+#tag</code>, <code>-#tag</code>, <code>path:docs/</code>, <code>name:note</code>, <code>-orphans</code>, <code>-unresolved</code>.</p>
    {/if}
    {#if parsedTokens.length > 0}
      <div class="graph-query-tokens" aria-label="Active graph filters">
        {#each parsedTokens as tok, idx (`${idx}:${tok.raw}`)}
          <span class="graph-query-token" class:is-exclude={tok.sign === 'exclude'}>{tok.sign === 'exclude' ? '-' : '+'}{tok.raw.replace(/^[+-]/, '')}</span>
        {/each}
      </div>
    {/if}
  </div>
  <div class="graph-panel-nav" role="group" aria-label="Graph controls">
    {#each panels as name}
      <button type="button" aria-pressed={name === activePanel} onclick={() => { activePanel = name }}>{name}</button>
    {/each}
  </div>
  {#key activePanel}
    <div class="graph-panel-body">
      {#if activePanel === 'Filters'}
        {#each filterOptions as option}
          {@const rule = option.key === 'showOrphans' ? orphanRule : unresolvedRule}
          <label class="graph-toggle-row">
            <span>{option.label}</span>
            {#if rule !== undefined}<small>By query</small>{/if}
            <input
              class="setting-switch"
              type="checkbox"
              checked={rule ?? sharedPrefs[option.key]}
              disabled={rule !== undefined}
              onchange={(e) => { sharedPrefs[option.key] = e.currentTarget.checked }}
            />
          </label>
        {/each}
        <div class="graph-groups-header">
          <strong>Color groups</strong>
          <button type="button" class="graph-group-add-btn" onclick={addColorGroup}>+ Add</button>
        </div>
        {#if sharedPrefs.colorGroups.length === 0}
          <p class="graph-groups-empty">Match by tag, path, name, or state.</p>
        {:else}
          <p class="graph-groups-hint">First matching rule wins</p>
          <div class="graph-groups-list">
            {#each sharedPrefs.colorGroups as group (group.id)}
              <div class="graph-group-row">
                <input
                  type="color"
                  class="graph-group-color"
                  aria-label="Group color"
                  value={group.color}
                  oninput={(e) => updateColorGroup(group.id, { color: e.currentTarget.value })}
                />
                <input
                  type="text"
                  class="graph-group-query"
                  aria-label="Group query"
                  placeholder="e.g. path:daily/"
                  value={group.query}
                  oninput={(e) => updateColorGroup(group.id, { query: e.currentTarget.value })}
                />
                <button
                  type="button"
                  class="graph-group-remove"
                  aria-label="Remove color group"
                  title="Remove group"
                  onclick={() => removeColorGroup(group.id)}
                >×</button>
              </div>
            {/each}
          </div>
        {/if}
      {:else if activePanel === 'Display'}
        <label class="graph-toggle-row">
          <span>Arrows</span>
          <input class="setting-switch" type="checkbox" bind:checked={sharedPrefs.showArrows} />
        </label>
        <label class="graph-slider-row">
          <span class="graph-slider-label"><span>Text fade</span><strong>{sharedPrefs.textFadeThreshold > 0 ? `+${sharedPrefs.textFadeThreshold.toFixed(1)}` : sharedPrefs.textFadeThreshold.toFixed(1)}</strong></span>
          <input
            type="range"
            aria-label="Text fade threshold"
            min="-3"
            max="3"
            step="0.1"
            bind:value={sharedPrefs.textFadeThreshold}
          />
        </label>
      {:else}
        <label class="graph-slider-row">
          <span class="graph-slider-label"><span>Repel</span><strong>{sharedPrefs.forces.repulsion.toFixed(2)}</strong></span>
          <input
            type="range"
            min="0.1"
            max="3.0"
            step="0.05"
            value={sharedPrefs.forces.repulsion}
            oninput={(e) => handleForceInput('repulsion', Number(e.currentTarget.value))}
          />
        </label>
        <label class="graph-slider-row">
          <span class="graph-slider-label"><span>Link distance</span><strong>{Math.round(sharedPrefs.forces.linkDistance)}</strong></span>
          <input
            type="range"
            min="5"
            max="60"
            step="1"
            value={sharedPrefs.forces.linkDistance}
            oninput={(e) => handleForceInput('linkDistance', Number(e.currentTarget.value))}
          />
        </label>
        <label class="graph-slider-row">
          <span class="graph-slider-label"><span>Link force</span><strong>{sharedPrefs.forces.linkSpring.toFixed(2)}</strong></span>
          <input
            type="range"
            min="0.1"
            max="2.5"
            step="0.05"
            value={sharedPrefs.forces.linkSpring}
            oninput={(e) => handleForceInput('linkSpring', Number(e.currentTarget.value))}
          />
        </label>
        <label class="graph-slider-row">
          <span class="graph-slider-label"><span>Center force</span><strong>{sharedPrefs.forces.gravity.toFixed(2)}</strong></span>
          <input
            type="range"
            min="0"
            max="1.0"
            step="0.02"
            value={sharedPrefs.forces.gravity}
            oninput={(e) => handleForceInput('gravity', Number(e.currentTarget.value))}
          />
        </label>
        <div class="graph-popover-actions">
          <button type="button" class="graph-tool-button" onclick={onResetForces}>Reset forces</button>
        </div>
      {/if}
    </div>
  {/key}
</div>
