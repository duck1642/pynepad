<script lang="ts">
  import PreviousRecovery from '../PreviousRecovery.svelte'

  let {
    workspaces,
    selectedWorkspace,
    previousWorkspacePath,
    workspaceListBusy,
    searching,
    onManageWorkspace,
  }: {
    workspaces: string[]
    selectedWorkspace: string | null
    previousWorkspacePath: string
    workspaceListBusy: boolean
    searching: boolean
    onManageWorkspace: (action: 'add' | 'remove' | 'relocate', path?: string) => void | Promise<void>
  } = $props()
</script>

<section class="settings-group" data-settings-group="workspaces">
  <div class="settings-group-header">
    <h2>Workspaces</h2>
    {#if searching}<span class="settings-group-scope">Application</span>{/if}
  </div>
  <div class="settings-group-items">
    <div class="setting-row">
      <div class="setting-info">
        <div class="setting-title"><span class="setting-cat">Workspaces:</span><span class="setting-label">Registered workspaces</span></div>
        <span class="setting-desc">Add, relocate, or remove workspace entries without modifying files on disk.</span>
      </div>
      <div class="setting-control">
        <button type="button" class="text-button" disabled={workspaceListBusy} onclick={() => onManageWorkspace('add')}>Add workspace...</button>
      </div>
    </div>
    <div class="setting-row setting-row-stack">
      <div class="setting-info">
        <div class="setting-label">Previous location</div>
        <span class="setting-desc">Changing a path keeps old drafts and local history separate. No files are moved.</span>
      </div>
      {#key previousWorkspacePath}
        <PreviousRecovery initialPath={previousWorkspacePath} />
      {/key}
    </div>
    {#if workspaces.length === 0}
      <div class="setting-row"><span class="setting-desc">No saved workspaces.</span></div>
    {:else}
      {#each workspaces as workspace}
        {@const isActive = workspace === selectedWorkspace}
        <div class="setting-row">
          <div class="setting-info workspace-list-info">
            <span class="setting-label workspace-list-path" title={workspace}>{workspace}</span>
            {#if isActive}<span class="setting-desc">Currently open</span>{/if}
          </div>
          <div class="setting-control">
            <button
              type="button"
              class="text-button"
              disabled={workspaceListBusy || isActive}
              aria-label={`Change path for ${workspace}`}
              title={isActive ? 'Switch workspaces before changing this path' : 'Change workspace path'}
              onclick={() => onManageWorkspace('relocate', workspace)}
            >Change path</button>
            <button
              type="button"
              class="text-button"
              disabled={workspaceListBusy}
              aria-label={`Remove ${workspace}`}
              onclick={() => onManageWorkspace('remove', workspace)}
            >Remove</button>
          </div>
        </div>
      {/each}
    {/if}
  </div>
</section>
