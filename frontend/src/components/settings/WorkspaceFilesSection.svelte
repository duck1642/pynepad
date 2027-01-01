<script lang="ts">
  import { untrack } from 'svelte'
  import Icon from '../Icon.svelte'
  import PopupMenu from '../PopupMenu.svelte'
  import SettingsList from '../SettingsList.svelte'
  import type {
    DeletionMode,
    LinkUpdateScope,
    NoteMode,
    SupportedDeletionMode,
  } from '../../sharedTypes'

  let {
    workspaceId,
    searching,
    showWorkspaceFilesGroup,
    showAttachmentFolder,
    showTemplateSettings,
    showDefaultNoteMode,
    showDeletionMode,
    showAutomaticLinkUpdate,
    showLinkUpdateScope,
    showExclusionsGroup,
    creationFolderInput = $bindable(),
    attachmentFolderInput = $bindable(),
    folderSettingsMessage,
    attachmentFolder = '.attachments',
    attachmentFolderSaving = false,
    attachmentFolderMessage = '',
    defaultNoteMode,
    defaultNoteModeSaving,
    defaultNoteModeError,
    templatesFolder = null,
    templateDateFormat = 'YYYY-MM-DD',
    templateTimeFormat = 'HH:mm',
    templateSettingsSaving = false,
    templateSettingsMessage = '',
    deletionMode = 'recycle_bin',
    deletionModeSaving = false,
    deletionModeMessage = '',
    automaticLinkUpdate = true,
    automaticLinkUpdateSaving = false,
    linkUpdateScope = 'skip_hidden',
    linkUpdateScopeSaving = false,
    linkUpdateMessage = '',
    onSaveCreationFolder,
    onSaveAttachmentFolder,
    onSetDefaultNoteMode,
    onSaveTemplateSettings,
    onSetDeletionMode,
    onSetAutomaticLinkUpdate,
    onSetLinkUpdateScope,
  }: {
    workspaceId: string | null
    searching: boolean
    showWorkspaceFilesGroup: boolean
    showAttachmentFolder: boolean
    showTemplateSettings: boolean
    showDefaultNoteMode: boolean
    showDeletionMode: boolean
    showAutomaticLinkUpdate: boolean
    showLinkUpdateScope: boolean
    showExclusionsGroup: boolean
    creationFolderInput: string
    attachmentFolderInput: string
    folderSettingsMessage: string
    attachmentFolder?: string
    attachmentFolderSaving?: boolean
    attachmentFolderMessage?: string
    defaultNoteMode: NoteMode
    defaultNoteModeSaving: boolean
    defaultNoteModeError: string
    templatesFolder?: string | null
    templateDateFormat?: string
    templateTimeFormat?: string
    templateSettingsSaving?: boolean
    templateSettingsMessage?: string
    deletionMode?: DeletionMode
    deletionModeSaving?: boolean
    deletionModeMessage?: string
    automaticLinkUpdate?: boolean
    automaticLinkUpdateSaving?: boolean
    linkUpdateScope?: LinkUpdateScope
    linkUpdateScopeSaving?: boolean
    linkUpdateMessage?: string
    onSaveCreationFolder: () => void | Promise<void>
    onSaveAttachmentFolder?: (folder?: string) => void | Promise<void>
    onSetDefaultNoteMode: (mode: NoteMode) => void | Promise<void>
    onSaveTemplateSettings?: (folder: string, dateFormat: string, timeFormat: string) => void | Promise<void>
    onSetDeletionMode?: (mode: SupportedDeletionMode) => void | Promise<void>
    onSetAutomaticLinkUpdate?: (enabled: boolean) => void | Promise<void>
    onSetLinkUpdateScope?: (scope: LinkUpdateScope) => void | Promise<void>
  } = $props()

  let templateFolderDraft = $state(untrack(() => templatesFolder ?? ''))
  let templateDateFormatDraft = $state(untrack(() => templateDateFormat))
  let templateTimeFormatDraft = $state(untrack(() => templateTimeFormat))
  let templateDraftWorkspaceId = $state(untrack(() => workspaceId))
  $effect(() => {
    if (templateDraftWorkspaceId === workspaceId) return
    templateDraftWorkspaceId = workspaceId
    templateFolderDraft = templatesFolder ?? ''
    templateDateFormatDraft = templateDateFormat
    templateTimeFormatDraft = templateTimeFormat
  })

  const deletionModeOptions: { value: SupportedDeletionMode; label: string }[] = [
    { value: 'recycle_bin', label: 'System recycle bin' },
    { value: 'permanent', label: 'Permanently delete' },
  ]
  let deletionModeMenuOpen = $state(false)
  const linkUpdateScopeOptions: { value: LinkUpdateScope; label: string }[] = [
    { value: 'skip_hidden', label: 'Skip hidden notes' },
    { value: 'include_hidden', label: 'Include hidden notes' },
  ]
  let linkUpdateScopeMenuOpen = $state(false)
  let linkUpdateScopeLabel = $derived(
    linkUpdateScopeOptions.find((option) => option.value === linkUpdateScope)?.label ?? 'Skip hidden notes',
  )
  let deletionModeLabel = $derived(
    deletionMode === 'permanent'
      ? 'Permanently delete'
      : deletionMode === 'custom_folder'
        ? 'Custom folder (unsupported)'
        : 'System recycle bin',
  )
  const noteModeLabels: Record<NoteMode, string> = { live: 'Live', source: 'Source', read: 'Read' }
  const noteModes: NoteMode[] = ['live', 'source', 'read']
  let noteModeMenuOpen = $state(false)

  let modCreationFolder = $derived(creationFolderInput.trim() !== '' && creationFolderInput.trim() !== '.')
  let modDefaultNoteMode = $derived(defaultNoteMode !== 'live')
  let modDeletionMode = $derived(deletionMode !== 'recycle_bin')
  let modAutomaticLinkUpdate = $derived(!automaticLinkUpdate)
  let modLinkUpdateScope = $derived(linkUpdateScope !== 'skip_hidden')
</script>

{#if showWorkspaceFilesGroup}
  <section class="settings-group" data-settings-group="workspace-files">
    <div class="settings-group-header">
      <h2>Workspace files</h2>
      {#if searching}<span class="settings-group-scope">Workspace</span>{/if}
    </div>
    <div class="settings-group-items">
      <div class="setting-row" class:is-modified={modCreationFolder}>
        <div class="setting-info">
          <div class="setting-title"><span class="setting-cat">Files:</span><label class="setting-label" for="settings-new-items-folder">New items folder</label></div>
          <span class="setting-desc">Default folder for new notes and folders, relative to the workspace. Use . for the workspace root.</span>
          {#if folderSettingsMessage}<span role="status" class="setting-feedback">{folderSettingsMessage}</span>{/if}
        </div>
        <div class="setting-control">
          <input
            id="settings-new-items-folder"
            class="setting-input"
            aria-label="New items folder"
            type="text"
            bind:value={creationFolderInput}
            disabled={!workspaceId}
          />
          <button class="text-button" onclick={onSaveCreationFolder} disabled={!workspaceId}>Save folder</button>
        </div>
      </div>
      {#if showAttachmentFolder}
        <div class="setting-row" class:is-modified={attachmentFolderInput.trim() !== attachmentFolder}>
          <div class="setting-info">
            <div class="setting-title"><span class="setting-cat">Images:</span><label class="setting-label" for="settings-attachment-folder">Attachment folder</label></div>
            <span class="setting-desc">Workspace-relative folder for pasted images. It is created when the first image is saved. Use . for the workspace root; leave blank or reset for .attachments.</span>
            {#if attachmentFolderMessage}<span role="status" class="setting-feedback">{attachmentFolderMessage}</span>{/if}
          </div>
          <div class="setting-control">
            <input
              id="settings-attachment-folder"
              class="setting-input"
              aria-label="Attachment folder"
              type="text"
              bind:value={attachmentFolderInput}
              disabled={!workspaceId || attachmentFolderSaving}
            />
            <button class="text-button" type="button" aria-label="Save attachment folder" onclick={() => void onSaveAttachmentFolder?.()} disabled={!workspaceId || attachmentFolderSaving}>{attachmentFolderSaving ? 'Saving…' : 'Save folder'}</button>
            <button class="text-button" type="button" aria-label="Reset attachment folder" onclick={() => void onSaveAttachmentFolder?.('')} disabled={!workspaceId || attachmentFolderSaving || (attachmentFolder === '.attachments' && attachmentFolderInput.trim() === '.attachments')}>Reset</button>
          </div>
        </div>
      {/if}
      {#if showTemplateSettings}
        <div class="setting-row setting-row-stack">
          <div class="setting-info">
            <div class="setting-title"><span class="setting-cat">Templates:</span><span class="setting-label">Template folder and date/time formats</span></div>
            <span class="setting-desc">Choose a workspace folder containing Markdown templates. Use &#123;&#123;title&#125;&#125;, &#123;&#123;date&#125;&#125;, &#123;&#123;time&#125;&#125; or a custom numeric format such as &#123;&#123;date:YYYYMMDDHHmmss&#125;&#125;. Supported tokens: YYYY, YY, MM, M, DD, D, HH, H, mm, m, ss, s. Use punctuation or spaces between tokens. Moment month names, ordinal tokens and bracketed literals are not supported.</span>
            {#if templateSettingsMessage}<span role="status" class="setting-feedback">{templateSettingsMessage}</span>{/if}
          </div>
          <div class="template-settings-fields">
            <label>Folder<input class="setting-input" aria-label="Templates folder" type="text" placeholder="templates" bind:value={templateFolderDraft} disabled={!workspaceId || templateSettingsSaving} /></label>
            <label>Date format<input class="setting-input" aria-label="Template date format" type="text" placeholder="YYYY-MM-DD" bind:value={templateDateFormatDraft} disabled={!workspaceId || templateSettingsSaving} /></label>
            <label>Time format<input class="setting-input" aria-label="Template time format" type="text" placeholder="HH:mm" bind:value={templateTimeFormatDraft} disabled={!workspaceId || templateSettingsSaving} /></label>
            <button class="text-button" type="button" onclick={() => void onSaveTemplateSettings?.(templateFolderDraft, templateDateFormatDraft, templateTimeFormatDraft)} disabled={!workspaceId || templateSettingsSaving}>{templateSettingsSaving ? 'Saving…' : 'Save template settings'}</button>
          </div>
        </div>
      {/if}
      {#if showDefaultNoteMode}
        <div class="setting-row" class:is-modified={modDefaultNoteMode}>
          <div class="setting-info">
            <div class="setting-title"><span class="setting-cat">Files:</span><span class="setting-label">Default Markdown note mode</span></div>
            <span class="setting-desc">Choose how Markdown notes open in this workspace.</span>
            {#if defaultNoteModeError}<span role="alert" class="setting-feedback">{defaultNoteModeError}</span>{/if}
          </div>
          <div class="setting-control">
            <details class="setting-select" bind:open={noteModeMenuOpen}>
              <summary aria-label="Default Markdown note mode" aria-disabled={!workspaceId || defaultNoteModeSaving} onclick={(event) => { if (!workspaceId || defaultNoteModeSaving) event.preventDefault() }}>
                <span>{noteModeLabels[defaultNoteMode]}</span>
                <Icon name="chevron-down" size={14} />
              </summary>
              <PopupMenu class="setting-select-menu" label="Default Markdown note mode">
                {#each noteModes as mode (mode)}
                  {@const selected = defaultNoteMode === mode}
                  <button
                    class="popup-menu-item"
                    aria-pressed={selected}
                    disabled={!workspaceId || defaultNoteModeSaving}
                    onclick={() => { noteModeMenuOpen = false; void onSetDefaultNoteMode(mode) }}
                  >
                    {noteModeLabels[mode]}{#if selected}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}
                  </button>
                {/each}
              </PopupMenu>
            </details>
          </div>
        </div>
      {/if}
      {#if showDeletionMode}
        <div class="setting-row" class:is-modified={modDeletionMode}>
          <div class="setting-info">
            <div class="setting-title"><span class="setting-cat">Files:</span><span class="setting-label">Deletion mode</span></div>
            <span class="setting-desc">Choose whether deleted files and folders go to the system recycle bin or are permanently removed.</span>
            {#if deletionMode === 'custom_folder'}
              <span role="alert" class="setting-feedback">Custom trash folder is not supported yet. Choose System recycle bin or Permanently delete to enable deleting files.</span>
            {:else if deletionModeMessage}
              <span role="status" class="setting-feedback">{deletionModeMessage}</span>
            {/if}
          </div>
          <div class="setting-control">
            <details class="setting-select" bind:open={deletionModeMenuOpen}>
              <summary aria-label="Deletion mode" aria-disabled={!workspaceId || deletionModeSaving} onclick={(event) => { if (!workspaceId || deletionModeSaving) event.preventDefault() }}>
                <span>{deletionModeLabel}</span>
                <Icon name="chevron-down" size={14} />
              </summary>
              <PopupMenu class="setting-select-menu" label="Deletion mode">
                {#each deletionModeOptions as option (option.value)}
                  {@const selected = deletionMode === option.value}
                  <button
                    class="popup-menu-item"
                    aria-pressed={selected}
                    disabled={!workspaceId || deletionModeSaving}
                    onclick={() => { deletionModeMenuOpen = false; void onSetDeletionMode?.(option.value) }}
                  >
                    {option.label}{#if selected}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}
                  </button>
                {/each}
              </PopupMenu>
            </details>
          </div>
        </div>
      {/if}
      {#if showAutomaticLinkUpdate}
        <label class="setting-row setting-row-toggle" class:is-modified={modAutomaticLinkUpdate}>
          <div class="setting-info">
            <div class="setting-title"><span class="setting-cat">Files:</span><span class="setting-label">Automatic Markdown link updates</span></div>
            <span class="setting-desc">Automatically rewrite supported Markdown links when renaming or moving files and folders.</span>
          </div>
          <div class="setting-control">
            <input
              class="setting-switch"
              type="checkbox"
              aria-label="Automatic Markdown link updates"
              checked={automaticLinkUpdate}
              disabled={!workspaceId || automaticLinkUpdateSaving}
              onchange={(event) => void onSetAutomaticLinkUpdate?.(event.currentTarget.checked)}
            />
          </div>
        </label>
      {/if}
      {#if showLinkUpdateScope}
        <div class="setting-row" class:is-modified={modLinkUpdateScope}>
          <div class="setting-info">
            <div class="setting-title"><span class="setting-cat">Files:</span><span class="setting-label">Markdown link update scope</span></div>
            <span class="setting-desc">Choose whether automatic link updates skip or include notes hidden by .pynepadignore.</span>
            {#if linkUpdateMessage}
              <span role="status" class="setting-feedback">{linkUpdateMessage}</span>
            {/if}
          </div>
          <div class="setting-control">
            <details class="setting-select" bind:open={linkUpdateScopeMenuOpen}>
              <summary aria-label="Markdown link update scope" aria-disabled={!workspaceId || linkUpdateScopeSaving || !automaticLinkUpdate} onclick={(event) => { if (!workspaceId || linkUpdateScopeSaving || !automaticLinkUpdate) event.preventDefault() }}>
                <span>{linkUpdateScopeLabel}</span>
                <Icon name="chevron-down" size={14} />
              </summary>
              <PopupMenu class="setting-select-menu" label="Markdown link update scope">
                {#each linkUpdateScopeOptions as option (option.value)}
                  {@const selected = linkUpdateScope === option.value}
                  <button
                    class="popup-menu-item"
                    aria-pressed={selected}
                    disabled={!workspaceId || linkUpdateScopeSaving || !automaticLinkUpdate}
                    onclick={() => { linkUpdateScopeMenuOpen = false; void onSetLinkUpdateScope?.(option.value) }}
                  >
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

{#if showExclusionsGroup}
  <section class="settings-group" data-settings-group="exclusions">
    <div class="settings-group-header">
      <h2>Exclusions</h2>
      <span class="settings-group-scope">{searching ? 'Workspace · Coming soon' : 'Coming soon'}</span>
    </div>
    <div class="settings-group-items">
      <div class="setting-row setting-row-stack">
        <div class="setting-info">
          <span class="setting-desc">Hide matching paths from the file tree and workspace search.</span>
        </div>
        <SettingsList items={[]} label="Excluded paths" addLabel="Add pattern"
          inputId="settings-excluded-paths" placeholder="archive/2024" disabled />
      </div>
      <label class="setting-row setting-row-toggle setting-row-disabled">
        <div class="setting-info">
          <span class="setting-label">Separate index exclusions</span>
          <span class="setting-desc">Configure files excluded from indexing separately from file-tree visibility.</span>
        </div>
        <div class="setting-control">
          <input class="setting-switch" type="checkbox" checked disabled title="Not available yet" />
        </div>
      </label>
    </div>
  </section>
{/if}
