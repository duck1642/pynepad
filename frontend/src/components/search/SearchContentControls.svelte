<script lang="ts">
  import Icon from '../Icon.svelte'
  import type { CommandReplaceController } from '../../app/commandReplace.svelte'
  import type { ContentSearchCaseMode } from '../../sharedTypes'

  let {
    caseMode,
    regexMode,
    filtersOpen,
    hasActiveContentFilters,
    rawQuery,
    replace,
    pathFilter = $bindable(''),
    extensionFilter = $bindable(''),
    onToggleCaseMode,
    onToggleRegexMode,
    onToggleFilters,
    onContentFilterInput,
  }: {
    caseMode: ContentSearchCaseMode
    regexMode: boolean
    filtersOpen: boolean
    hasActiveContentFilters: boolean
    rawQuery: string
    replace: CommandReplaceController
    pathFilter?: string
    extensionFilter?: string
    onToggleCaseMode: () => void
    onToggleRegexMode: () => void
    onToggleFilters: () => void
    onContentFilterInput: () => void
  } = $props()
</script>

<div class="cmd-search-header" role="group" aria-label="Search options">
  <div class="cmd-search-header-actions">
    <button
      type="button"
      class="search-case-button"
      aria-label="Match case"
      title="Match case"
      aria-pressed={caseMode === 'match_case'}
      onclick={onToggleCaseMode}
    >Aa</button>
    <button
      type="button"
      class="search-case-button"
      aria-label="Use regular expression"
      title="Use regular expression"
      aria-pressed={regexMode}
      onclick={onToggleRegexMode}
    >.*</button>
    <button
      type="button"
      class="search-case-button"
      class:has-active-filters={hasActiveContentFilters}
      aria-label="Filter by path or extension"
      title="Filter by path or extension"
      aria-pressed={filtersOpen || hasActiveContentFilters}
      onclick={onToggleFilters}
    ><Icon name="sort" size={12} /></button>
    <button
      type="button"
      class="search-case-button"
      aria-label="Find and replace"
      title="Find and replace"
      aria-pressed={replace.open}
      onclick={() => replace.toggle()}
    ><Icon name="pencil" size={12} /></button>
  </div>
</div>

{#if replace.open}
  <div class="cmd-search-replace-bar" role="group" aria-label="Workspace replace">
    <input
      type="text"
      class="cmd-search-filter-input"
      aria-label="Replace with"
      placeholder="Replace with..."
      bind:value={replace.query}
      oninput={() => replace.clearPreview()}
      onkeydown={(event) => {
        if (event.key === 'Enter' && rawQuery && !replace.loading && !replace.applying) {
          event.preventDefault()
          void replace.runPreview()
        }
      }}
    />
    <button
      type="button"
      class="cmd-replace-btn"
      disabled={!rawQuery || replace.loading || replace.applying}
      onclick={() => void replace.runPreview()}
    >{replace.loading ? 'Previewing...' : 'Preview'}</button>
  </div>
{/if}

{#if filtersOpen || hasActiveContentFilters}
  <div class="cmd-search-filters" role="group" aria-label="Content search filters">
    <input
      type="text"
      class="cmd-search-filter-input"
      aria-label="Filter by path"
      placeholder="Path (e.g. docs/)"
      bind:value={pathFilter}
      oninput={onContentFilterInput}
    />
    <input
      type="text"
      class="cmd-search-filter-input"
      aria-label="Filter by extensions"
      placeholder="Ext (e.g. .md, .py)"
      bind:value={extensionFilter}
      oninput={onContentFilterInput}
    />
  </div>
{/if}
