<script lang="ts">
  import Icon from '../Icon.svelte'
  import SearchReplacePanel from './SearchReplacePanel.svelte'
  import SearchMetadataResults from './SearchMetadataResults.svelte'
  import { isKnownExternalFile } from '../../app/fileActions'
  import type { CommandMetadataController } from '../../app/commandMetadata.svelte'
  import type { CommandReplaceController } from '../../app/commandReplace.svelte'
  import type { FileIconId } from '../fileIcons'
  import type { TreeContextTarget } from '../FileTreePanel.svelte'
  import {
    PALETTE_MODE_DEFINITIONS,
    type PaletteCommand,
    type PaletteMode,
    type PalettePrefixMode,
  } from '../../app/paletteModes'
  import type {
    ContentSearchHit,
    DocumentKind,
    EditorLocation,
    FlatOutlineHeading,
  } from '../../sharedTypes'

  let {
    activeMode,
    treeQuery,
    parsedQuery,
    parsedRawQuery,
    filteredCommands,
    filteredHeadings,
    activeItemIndex = $bindable(0),
    activeDocumentKind,
    activeDocumentLines,
    parsedLineNumber,
    prefixes,
    modeShortcuts,
    searchResults,
    contentResults,
    searchStatus,
    searchError,
    indexState,
    fileIconFor,
    replace,
    metadata,
    onRunCommand,
    onJumpHeading,
    onJumpLine,
    onOpenResult,
    onMouseContext,
    onEntryShortcut,
    onSelectModeHint,
  }: {
    activeMode: PaletteMode
    treeQuery: string
    parsedQuery: string
    parsedRawQuery: string
    filteredCommands: PaletteCommand[]
    filteredHeadings: FlatOutlineHeading[]
    activeItemIndex?: number
    activeDocumentKind: DocumentKind | null
    activeDocumentLines: number | null
    parsedLineNumber: number | null
    prefixes: Record<PalettePrefixMode, string>
    modeShortcuts: Partial<Record<PaletteMode, string>>
    searchResults: { path: string; is_directory: boolean }[]
    contentResults: ContentSearchHit[]
    searchStatus: string
    searchError: boolean
    indexState?: 'scanning' | 'ready' | 'error'
    fileIconFor: (name: string) => FileIconId
    replace: CommandReplaceController
    metadata: CommandMetadataController
    onRunCommand: (cmd: PaletteCommand) => void | Promise<void>
    onJumpHeading: (id: string) => void
    onJumpLine: (line: number) => void
    onOpenResult: (path: string, isDirectory: boolean, newTab?: boolean, location?: EditorLocation) => void | Promise<void>
    onMouseContext: (event: MouseEvent, target: TreeContextTarget) => void
    onEntryShortcut: (event: KeyboardEvent, target: TreeContextTarget) => boolean
    onSelectModeHint: (mode: PalettePrefixMode) => void
  } = $props()
</script>

<div class="cmd-search-body search-results">
  {#if activeMode === 'command'}
    {#if filteredCommands.length === 0}
      <p class="cmd-search-status" role="status">No matching commands.</p>
    {:else}
      <div class="cmd-palette-list" role="listbox" aria-label="Commands">
        {#each filteredCommands as cmd, idx (cmd.id)}
          <button
            type="button"
            role="option"
            aria-selected={idx === activeItemIndex}
            class="cmd-palette-item"
            class:active={idx === activeItemIndex}
            disabled={cmd.disabled}
            onpointerenter={() => { activeItemIndex = idx }}
            onfocus={() => { activeItemIndex = idx }}
            onclick={() => void onRunCommand(cmd)}
          >
            <span class="cmd-palette-text">
              {#if cmd.category}<span class="cmd-palette-cat">{cmd.category}:</span>{/if}
              <span class="cmd-palette-label">{cmd.label}</span>
            </span>
            {#if cmd.shortcut}<kbd class="cmd-palette-shortcut">{cmd.shortcut}</kbd>{/if}
          </button>
        {/each}
      </div>
    {/if}
  {:else if activeMode === 'heading'}
    {#if activeDocumentKind !== 'markdown'}
      <p class="cmd-search-status" role="status">Heading search is only available for Markdown notes.</p>
    {:else if filteredHeadings.length === 0}
      <p class="cmd-search-status" role="status">No matching headings.</p>
    {:else}
      <div class="cmd-palette-list" role="listbox" aria-label="Headings">
        {#each filteredHeadings as heading, idx (heading.id)}
          <button
            type="button"
            role="option"
            aria-selected={idx === activeItemIndex}
            class="cmd-palette-item"
            class:active={idx === activeItemIndex}
            onpointerenter={() => { activeItemIndex = idx }}
            onfocus={() => { activeItemIndex = idx }}
            onclick={() => onJumpHeading(heading.id)}
          >
            <span class="cmd-palette-text">
              <span class="cmd-palette-label">{heading.label}</span>
            </span>
            <kbd class="cmd-palette-shortcut">H{heading.level}</kbd>
          </button>
        {/each}
      </div>
    {/if}
  {:else if activeMode === 'line'}
    {#if !activeDocumentKind}
      <p class="cmd-search-status" role="status">Open a file to jump to a line.</p>
    {:else if parsedQuery === ''}
      <p class="cmd-search-status" role="status">
        {activeDocumentLines !== null ? `Enter a line number (1–${activeDocumentLines}).` : 'Enter a line number.'}
      </p>
    {:else if parsedLineNumber === null}
      <p class="cmd-search-status" role="status">
        {activeDocumentLines !== null ? `Enter a valid line between 1 and ${activeDocumentLines}.` : 'Enter a valid positive line number.'}
      </p>
    {:else}
      <button
        type="button"
        class="cmd-palette-item active"
        onclick={() => onJumpLine(parsedLineNumber)}
      >
        <span class="cmd-palette-text">
          <span class="cmd-palette-label">Go to line {parsedLineNumber}</span>
        </span>
        <kbd class="cmd-palette-shortcut">Enter</kbd>
      </button>
    {/if}
  {:else if activeMode === 'content' && replace.open && (replace.preview || replace.status)}
    <SearchReplacePanel {replace} {fileIconFor} />
  {:else if activeMode === 'metadata'}
    <SearchMetadataResults
      {metadata}
      query={parsedQuery}
      {indexState}
      {fileIconFor}
      {onOpenResult}
      {onMouseContext}
      {onEntryShortcut}
    />
  {:else if activeMode === 'content' ? parsedRawQuery.length > 0 : parsedQuery.length > 0}
    {#if searchStatus}
      <p class={searchError ? 'cmd-search-alert' : 'cmd-search-status'} role={searchError ? 'alert' : 'status'}>{searchStatus}</p>
    {/if}
    {#if activeMode === 'file'}
      {#each searchResults as result (result.path)}
        <button
          type="button"
          class="search-result"
          title={result.path}
          onclick={(event) => onOpenResult(result.path, result.is_directory, event.ctrlKey || event.metaKey)}
          onmousedown={(event) => { if (event.button === 1 && !result.is_directory && !isKnownExternalFile(result.path)) event.preventDefault() }}
          onauxclick={(event) => { if (event.button === 1 && !result.is_directory && !isKnownExternalFile(result.path)) { event.preventDefault(); void onOpenResult(result.path, false, true) } }}
          oncontextmenu={(event) => onMouseContext(event, result.is_directory ? { kind: 'folder', path: result.path } : { kind: 'file', path: result.path })}
          onkeydown={(event) => onEntryShortcut(event, result.is_directory ? { kind: 'folder', path: result.path } : { kind: 'file', path: result.path })}
        ><Icon name={result.is_directory ? 'chevron-right' : fileIconFor(result.path)} class={result.is_directory ? '' : `file-icon-${fileIconFor(result.path)}`} /><span>{result.path}</span></button>
      {/each}
    {:else}
      {#each contentResults as hit (`${hit.path}:${hit.line}:${hit.column}`)}
        <button
          type="button"
          class="search-result search-content-result"
          title={`${hit.path}:${hit.line}:${hit.column}`}
          onclick={(event) => onOpenResult(hit.path, false, event.ctrlKey || event.metaKey, { line: hit.line, column: hit.column })}
          onmousedown={(event) => { if (event.button === 1 && !isKnownExternalFile(hit.path)) event.preventDefault() }}
          onauxclick={(event) => { if (event.button === 1 && !isKnownExternalFile(hit.path)) { event.preventDefault(); void onOpenResult(hit.path, false, true, { line: hit.line, column: hit.column }) } }}
          oncontextmenu={(event) => onMouseContext(event, { kind: 'file', path: hit.path })}
          onkeydown={(event) => onEntryShortcut(event, { kind: 'file', path: hit.path })}
        >
          <span class="search-result-header">
            <Icon name={fileIconFor(hit.path)} class={`file-icon-${fileIconFor(hit.path)}`} />
            <span class="search-result-path">{hit.path}</span>
            <span class="search-result-line">:{hit.line}</span>
          </span>
          <span class="search-result-excerpt">{hit.excerpt}</span>
        </button>
      {/each}
    {/if}
  {:else if activeMode === 'file' && treeQuery === ''}
    <div class="cmd-mode-hints" aria-label="Search modes">
      {#each PALETTE_MODE_DEFINITIONS as def (def.id)}
        <button
          type="button"
          class="cmd-mode-hint-row"
          onclick={() => onSelectModeHint(def.id)}
        >
          <span class="cmd-mode-hint-left">
            <kbd class="cmd-mode-prefix-badge">{prefixes[def.id]}</kbd>
            <span class="cmd-mode-hint-label">{def.label}</span>
            <span class="cmd-mode-hint-desc">{def.description}</span>
          </span>
          {#if modeShortcuts[def.id]}
            <kbd class="cmd-palette-shortcut">{modeShortcuts[def.id]}</kbd>
          {/if}
        </button>
      {/each}
      <p class="cmd-search-status">Start with <code>\</code> to search filenames beginning with a prefix character.</p>
    </div>
  {:else}
    <p class="cmd-search-status" role="status">
      {activeMode === 'content' ? 'Type to search text across files.' : 'Type to search file and folder names.'}
    </p>
  {/if}
</div>
