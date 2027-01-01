<script lang="ts">
  import Icon from '../Icon.svelte'
  import type { CommandReplaceController } from '../../app/commandReplace.svelte'
  import type { FileIconId } from '../fileIcons'

  let {
    replace,
    fileIconFor,
  }: {
    replace: CommandReplaceController
    fileIconFor: (name: string) => FileIconId
  } = $props()
</script>

<div class="cmd-replace-panel">
  {#if replace.status}
    <p class={replace.error ? 'cmd-search-alert' : 'cmd-search-status'} role={replace.error ? 'alert' : 'status'}>{replace.status}</p>
  {/if}
  {#if replace.failures.length > 0}
    <div class="cmd-replace-files" role="region" aria-label="Files that failed to replace" style="max-height: min(28vh, 220px); overflow-y: auto;">
      <div role="list" aria-label="Replace failures" style="display: flex; flex-direction: column; gap: 6px;">
        {#each replace.failures as failure, index (`${failure.path}:${index}`)}
          <div class="cmd-replace-file" role="listitem" style="flex: none;">
            <div class="cmd-replace-file-header" style="cursor: default;">
              <Icon name={fileIconFor(failure.path)} size={13} class={`file-icon-${fileIconFor(failure.path)}`} />
              <span class="cmd-replace-file-path" title={failure.path} style="white-space: normal; overflow-wrap: anywhere;">{failure.path}</span>
            </div>
            <div class="cmd-replace-diff" style="overflow-wrap: anywhere;">{failure.error}</div>
          </div>
        {/each}
      </div>
    </div>
  {/if}
  {#if replace.preview && !replace.preview.error}
    {#if replace.preview.skipped_dirty.length > 0}
      <p class="cmd-replace-warning" role="note">
        Skipped unsaved file(s): {replace.preview.skipped_dirty.join(', ')}
      </p>
    {/if}
    {#if replace.preview.files.length > 0}
      <div class="cmd-replace-summary">
        <span>{replace.selectedMatchCount} {replace.selectedMatchCount === 1 ? 'match' : 'matches'} in {replace.selectedTargets.length} {replace.selectedTargets.length === 1 ? 'file' : 'files'}</span>
        <div class="cmd-replace-actions">
          <button
            type="button"
            class="cmd-replace-btn cmd-replace-btn-primary"
            disabled={replace.selectedTargets.length === 0 || replace.applying}
            onclick={() => void replace.applyPreview()}
          >{replace.applying ? 'Replacing...' : 'Replace all'}</button>
          <button
            type="button"
            class="cmd-replace-btn"
            disabled={replace.applying}
            onclick={() => replace.reset()}
          >Cancel</button>
        </div>
      </div>
      <div class="cmd-replace-files">
        {#each replace.preview.files as file (file.path)}
          <div class="cmd-replace-file">
            <label class="cmd-replace-file-header">
              <input type="checkbox" bind:checked={replace.selected[file.path]} disabled={replace.applying} />
              <Icon name={fileIconFor(file.path)} size={13} class={`file-icon-${fileIconFor(file.path)}`} />
              <span class="cmd-replace-file-path">{file.path}</span>
              <span class="cmd-replace-file-count">{file.match_count}</span>
            </label>
            {#if file.previews.length > 0}
              <div class="cmd-replace-diff">
                {#each file.previews as preview (`${file.path}:${preview.line}`)}
                  <div class="cmd-replace-line">
                    <span class="cmd-replace-line-num">L{preview.line}</span>
                    <div class="cmd-replace-line-changes">
                      <div class="cmd-replace-before">- {preview.before}</div>
                      <div class="cmd-replace-after">+ {preview.after}</div>
                    </div>
                  </div>
                {/each}
              </div>
            {/if}
          </div>
        {/each}
      </div>
    {/if}
  {/if}
</div>
