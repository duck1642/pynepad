<script lang="ts">
  import Icon from '../Icon.svelte'
  import { isKnownExternalFile } from '../../app/fileActions'
  import { type CommandMetadataController, noteBadges } from '../../app/commandMetadata.svelte'
  import type { FileIconId } from '../fileIcons'
  import type { TreeContextTarget } from '../FileTreePanel.svelte'
  import type { EditorLocation } from '../../sharedTypes'

  let {
    metadata,
    query,
    indexState,
    fileIconFor,
    onOpenResult,
    onMouseContext,
    onEntryShortcut,
  }: {
    metadata: CommandMetadataController
    query: string
    indexState?: 'scanning' | 'ready' | 'error'
    fileIconFor: (name: string) => FileIconId
    onOpenResult: (path: string, isDirectory: boolean, newTab?: boolean, location?: EditorLocation) => void | Promise<void>
    onMouseContext: (event: MouseEvent, target: TreeContextTarget) => void
    onEntryShortcut: (event: KeyboardEvent, target: TreeContextTarget) => boolean
  } = $props()
</script>

{#snippet malformedSection()}
  <section class="metadata-malformed" aria-label="Malformed frontmatter">
    <h3 class="metadata-malformed-title">Malformed frontmatter</h3>
    {#each metadata.malformed as item (item.path)}
      <button
        type="button"
        class="metadata-malformed-item"
        title={item.error}
        onclick={(event) => onOpenResult(item.path, false, event.ctrlKey || event.metaKey)}
        onmousedown={(event) => { if (event.button === 1 && !isKnownExternalFile(item.path)) event.preventDefault() }}
        onauxclick={(event) => { if (event.button === 1 && !isKnownExternalFile(item.path)) { event.preventDefault(); void onOpenResult(item.path, false, true) } }}
        oncontextmenu={(event) => onMouseContext(event, { kind: 'file', path: item.path })}
        onkeydown={(event) => onEntryShortcut(event, { kind: 'file', path: item.path })}
      >
        <Icon name={fileIconFor(item.path)} size={14} class={`file-icon-${fileIconFor(item.path)}`} />
        <span>{item.path}</span>
      </button>
    {/each}
  </section>
{/snippet}

{#if query === ''}
  {#if metadata.error}
    <p class="cmd-search-alert" role="alert">{metadata.error}</p>
  {:else if !metadata.ready || (metadata.loading && !metadata.loaded && indexState === 'scanning')}
    <p class="cmd-search-status" role="status">Indexing workspace...</p>
  {:else if metadata.loading && !metadata.loaded}
    <p class="cmd-search-status" role="status">Loading metadata...</p>
  {:else if metadata.facets.tags.length === 0 && metadata.facets.property_keys.length === 0 && metadata.malformed.length === 0}
    <p class="cmd-search-status" role="status">No tags or frontmatter properties indexed yet.</p>
  {:else}
    {#if metadata.facets.tags.length > 0 || metadata.facets.property_keys.length > 0}
      <div class="metadata-facets">
        {#if metadata.facets.tags.length > 0}
          <div class="metadata-facet-group">
            <h3 class="metadata-facet-title">Tags</h3>
            <div class="metadata-facet-list">
              {#each metadata.facets.tags as item (item.tag)}
                <button
                  type="button"
                  class="metadata-chip"
                  title={`Filter by #${item.tag}`}
                  onclick={() => metadata.applyTagFacet(item.tag)}
                >
                  <span class="metadata-chip-label">#{item.tag}</span>
                  <span class="metadata-chip-count">{item.count}</span>
                </button>
              {/each}
            </div>
          </div>
        {/if}
        {#if metadata.facets.property_keys.length > 0}
          <div class="metadata-facet-group">
            <h3 class="metadata-facet-title">Properties</h3>
            <div class="metadata-facet-list">
              {#each metadata.facets.property_keys as item (item.key)}
                <button
                  type="button"
                  class="metadata-chip"
                  title={`Filter by ${item.key}=`}
                  onclick={() => metadata.applyPropertyFacet(item.key)}
                >
                  <span class="metadata-chip-label">{item.key}=</span>
                  <span class="metadata-chip-count">{item.count}</span>
                </button>
              {/each}
            </div>
          </div>
        {/if}
      </div>
    {/if}
    {#if metadata.malformed.length > 0}
      {@render malformedSection()}
    {/if}
  {/if}
{:else}
  {#if metadata.error}
    <p class="cmd-search-alert" role="alert">{metadata.error}</p>
  {:else if !metadata.ready}
    <p class="cmd-search-status" role="status">Indexing workspace...</p>
  {:else if metadata.awaitingValue}
    <p class="cmd-search-status" role="status">Type a value to filter notes.</p>
  {:else if metadata.loading && (!metadata.queryLoaded || metadata.results.length === 0)}
    <p class="cmd-search-status" role="status">{indexState === 'scanning' ? 'Indexing workspace...' : 'Searching...'}</p>
  {:else if metadata.results.length === 0}
    <p class="cmd-search-status" role="status">No matching notes.</p>
  {:else}
    <p class="cmd-search-status" role="status">
      {metadata.truncated
        ? `${metadata.total} matches (showing first ${metadata.results.length})`
        : `${metadata.total} ${metadata.total === 1 ? 'match' : 'matches'}`}
    </p>
    {#each metadata.results as match (match.path)}
      {@const badges = noteBadges(match)}
      <button
        type="button"
        class="search-result search-content-result search-metadata-result"
        title={match.path}
        onclick={(event) => onOpenResult(match.path, false, event.ctrlKey || event.metaKey)}
        onmousedown={(event) => { if (event.button === 1 && !isKnownExternalFile(match.path)) event.preventDefault() }}
        onauxclick={(event) => { if (event.button === 1 && !isKnownExternalFile(match.path)) { event.preventDefault(); void onOpenResult(match.path, false, true) } }}
        oncontextmenu={(event) => onMouseContext(event, { kind: 'file', path: match.path })}
        onkeydown={(event) => onEntryShortcut(event, { kind: 'file', path: match.path })}
      >
        <span class="search-result-header">
          <Icon name={fileIconFor(match.path)} class={`file-icon-${fileIconFor(match.path)}`} />
          <span class="search-result-path">{match.path}</span>
        </span>
        {#if badges.props.length > 0 || badges.tags.length > 0}
          <span class="metadata-result-meta">
            {#each badges.props as prop, index (`${index}:${prop.key}\0${prop.value}`)}
              <span class="metadata-badge" title={`${prop.key}=${prop.value}`}>{prop.key}={prop.value}</span>
            {/each}
            {#each badges.tags as tag, index (`${index}:${tag}`)}
              <span class="metadata-badge metadata-badge-tag" title={`#${tag}`}>#{tag}</span>
            {/each}
            {#if badges.overflow > 0}
              <span class="metadata-badge metadata-badge-more">+{badges.overflow}</span>
            {/if}
          </span>
        {/if}
      </button>
    {/each}
  {/if}
  {#if metadata.ready && metadata.malformed.length > 0}
    {@render malformedSection()}
  {/if}
{/if}
