<script lang="ts">
  import SettingsList from '../SettingsList.svelte'

  let {
    editorPreferencesLoaded,
    blockedExtensions,
    blockedMessage,
    blockedSaving,
    debugEnabled,
    debugSaving,
    debugMessage,
    ready,
    connectionMessage,
    searching,
    showFileAccessGroup,
    showConnectionGroup,
    onUpdateBlockedExtensions,
    onPing,
    onSetDebug,
  }: {
    editorPreferencesLoaded: boolean
    blockedExtensions: string
    blockedMessage: string
    blockedSaving: boolean
    debugEnabled: boolean
    debugSaving: boolean
    debugMessage: string
    ready: boolean
    connectionMessage: string
    searching: boolean
    showFileAccessGroup: boolean
    showConnectionGroup: boolean
    onUpdateBlockedExtensions: (transform: (current: string[]) => string[]) => Promise<boolean>
    onPing: () => void | Promise<void>
    onSetDebug: (input: HTMLInputElement) => void | Promise<void>
  } = $props()

  let blockedList = $derived(blockedExtensions.split(/[\s,]+/).map((item) => item.trim()).filter(Boolean))

  function saveExtension(value: string, previous?: string) {
    const tokens = value.toLowerCase().split(/[\s,]+/).filter(Boolean)
    const extensions = tokens.map(token => token.startsWith('.') ? token : '.' + token)
    if (!extensions.length) return Promise.resolve(false)
    return onUpdateBlockedExtensions(current => {
      const next = previous ? current.flatMap(item => item === previous ? extensions : [item]) : [...current, ...extensions]
      return [...new Set(next)]
    })
  }
</script>

{#if showFileAccessGroup}
  <section class="settings-group" data-settings-group="file-access">
    <div class="settings-group-header">
      <h2>Blocked file types</h2>
      {#if searching}<span class="settings-group-scope">Application</span>{/if}
    </div>
    <div class="settings-group-items">
      <div class="setting-row setting-row-stack">
        <div class="setting-info">
          <span class="setting-desc">Extensions listed here cannot be opened with external system apps. Plain UTF-8 text files can still be edited safely inside pynepad.</span>
        </div>
        {#if !editorPreferencesLoaded}<p class="setting-desc">Loading blocked extensions...</p>{/if}
        <SettingsList items={blockedList} label="Blocked file types" addLabel="Add extension"
          inputId="settings-blocked-extensions" placeholder=".exe" disabled={!editorPreferencesLoaded} busy={blockedSaving}
          onSave={saveExtension} onRemove={target => onUpdateBlockedExtensions(current => current.filter(item => item !== target))} />
        {#if blockedMessage}<span role={blockedMessage.startsWith('Could not') ? 'alert' : 'status'} class="setting-feedback" class:setting-feedback-error={blockedMessage.startsWith('Could not')}>{blockedMessage}</span>{/if}
      </div>
    </div>
  </section>
{/if}

{#if showConnectionGroup}
  <section class="settings-group" data-settings-group="connection">
    <div class="settings-group-header">
      <h2>Connection</h2>
      {#if searching}<span class="settings-group-scope">Application</span>{/if}
    </div>
    <div class="settings-group-items">
      <label class="setting-row setting-row-toggle" class:is-modified={debugEnabled}>
        <div class="setting-info">
          <div class="setting-title"><span class="setting-cat">Connection:</span><span class="setting-label">Debug mode</span></div>
          <span class="setting-desc">Enable developer tools and the WebView context menu. Restart to apply.</span>
          {#if debugMessage}<span role="status" class="setting-feedback">{debugMessage}</span>{/if}
        </div>
        <div class="setting-control">
          <input class="setting-switch" type="checkbox" checked={debugEnabled} disabled={!editorPreferencesLoaded || debugSaving} onchange={(event) => onSetDebug(event.currentTarget)} />
        </div>
      </label>
      <div class="setting-row">
        <div class="setting-info">
          <div class="setting-title"><span class="setting-cat">Connection:</span><span class="setting-label">Backend bridge</span></div>
          <p class="connection-status setting-connection-status" aria-live="polite"><span class="connection-dot" class:connected={ready}></span>{connectionMessage}</p>
        </div>
        <div class="setting-control">
          <button class="text-button" onclick={onPing} disabled={!ready}>Check connection</button>
        </div>
      </div>
    </div>
  </section>
{/if}
