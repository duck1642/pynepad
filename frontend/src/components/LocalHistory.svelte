<script lang="ts">
  import { tick } from 'svelte'
  import Icon from './Icon.svelte'
  import type {
    LocalHistoryEntry,
    LocalHistoryList,
    LocalHistorySnapshot,
    LocalHistoryUsage,
  } from '../app/bridgeTypes'
  import type { LoadedFileSnapshot } from '../sharedTypes'

  let {
    open = false,
    workspaceId,
    path,
    editorVersion = '',
    currentText,
    canRestore,
    onCompare,
    onRestored,
    onRestoreError,
    onCopyCreated,
    onClose,
  }: {
    open?: boolean
    workspaceId: string
    path: string
    editorVersion?: string
    currentText: string
    canRestore: () => boolean
    onCompare: (snapshot: LocalHistorySnapshot) => void
    onRestored: (snapshot: LoadedFileSnapshot) => void | Promise<void>
    onRestoreError?: () => void | Promise<void>
    onCopyCreated?: (path: string) => void | Promise<void>
    onClose: () => void
  } = $props()

  let dialogEl = $state<HTMLElement>()
  let entries = $state<LocalHistoryEntry[]>([])
  let selectedId = $state('')
  let selected = $state<LocalHistorySnapshot | null>(null)
  let currentVersion = $state('')
  let busy = $state(false)
  let copyOpen = $state(false)
  let copyTargetPath = $state('')
  let copying = $state(false)
  let loading = $state(false)
  let message = $state('')
  let messageKind = $state<'info' | 'error'>('error')
  let usageExpanded = $state(false)
  let usageLoading = $state(false)
  let usageError = $state('')
  let usage = $state<LocalHistoryUsage | null>(null)
  let generation = 0
  let restoreAllowed = $derived(
    Boolean(currentVersion)
      && currentVersion === editorVersion
      && canRestore(),
  )

  function reasonLabel(reason: LocalHistoryEntry['reason']): string {
    if (reason === 'replace') return 'Find and replace'
    if (reason === 'link-rewrite') return 'Link update'
    if (reason === 'restore') return 'Restore'
    return 'Save'
  }

  function timeLabel(createdNs: number): string {
    const timestamp = Number.isFinite(createdNs)
      ? Math.trunc(createdNs / 1_000_000)
      : Number.NaN
    return Number.isFinite(timestamp)
      ? new Date(timestamp).toLocaleString()
      : 'Unknown time'
  }

  function sizeLabel(size: number): string {
    if (size < 1024) return `${size} B`
    if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
    return `${(size / (1024 * 1024)).toFixed(1)} MB`
  }

  async function selectEntry(entry: LocalHistoryEntry, token = generation, force = false) {
    if (!force && (busy || copying)) return
    selectedId = entry.id
    selected = null
    copyOpen = false
    copyTargetPath = ''
    message = ''
    messageKind = 'error'
    const api = window.pywebview?.api
    if (!api?.get_local_history_snapshot) {
      message = 'Local History is unavailable in this app session.'
      messageKind = 'error'
      return
    }
    try {
      const result = await api.get_local_history_snapshot(workspaceId, path, entry.id)
      if (token !== generation || selectedId !== entry.id) return
      selected = result
    } catch (error) {
      if (token === generation) {
        message = error instanceof Error ? error.message : 'Could not read this version.'
        messageKind = 'error'
      }
    }
  }

  async function load() {
    const token = ++generation
    const api = window.pywebview?.api
    entries = []
    selected = null
    selectedId = ''
    currentVersion = ''
    message = ''
    messageKind = 'error'
    usageExpanded = false
    usageLoading = false
    usageError = ''
    usage = null
    loading = true
    requestAnimationFrame(() => dialogEl?.focus())
    if (!api?.list_local_history) {
      loading = false
      message = 'Local History is unavailable in this app session.'
      messageKind = 'error'
      return
    }
    try {
      const result: LocalHistoryList = await api.list_local_history(workspaceId, path)
      if (token !== generation) return
      currentVersion = result.current_version
      entries = [...result.entries].reverse()
      if (entries.length) await selectEntry(entries[0], token, true)
    } catch (error) {
      if (token === generation) {
        message = error instanceof Error ? error.message : 'Could not list local history.'
        messageKind = 'error'
      }
    } finally {
      if (token === generation) loading = false
    }
  }

  async function toggleWorkspaceUsage() {
    if (usageExpanded && !usageError) {
      usageExpanded = false
      return
    }

    usageExpanded = true
    if (usageLoading || usage) return
    const api = window.pywebview?.api
    const token = generation
    if (!api?.get_local_history_usage) {
      usageError = 'Workspace Local History usage is unavailable in this app session.'
      return
    }

    usageLoading = true
    usageError = ''
    try {
      const result = await api.get_local_history_usage(workspaceId)
      if (token !== generation) return
      if (
        !Number.isSafeInteger(result.snapshot_count)
        || result.snapshot_count < 0
        || !Number.isSafeInteger(result.size_bytes)
        || result.size_bytes < 0
      ) {
        throw new Error('The workspace Local History usage result is invalid.')
      }
      usage = result
    } catch (error) {
      if (token === generation) {
        usageError = error instanceof Error
          ? error.message
          : 'Could not calculate workspace Local History usage.'
      }
    } finally {
      if (token === generation) usageLoading = false
    }
  }

  $effect(() => {
    if (open) void load()
    else generation += 1
  })

  function compareSelected() {
    if (!selected) return
    onCompare(selected)
  }

  function defaultCopyPath(entry: LocalHistorySnapshot): string {
    const parts = path.split('/')
    const filename = parts.pop() || path
    const dot = filename.lastIndexOf('.')
    const stem = dot > 0 ? filename.slice(0, dot) : filename
    const extension = dot > 0 ? filename.slice(dot) : ''
    const date = new Date(Math.trunc(entry.created_ns / 1_000_000))
    const stamp = Number.isFinite(date.getTime())
      ? `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')} ${String(date.getHours()).padStart(2, '0')}-${String(date.getMinutes()).padStart(2, '0')}-${String(date.getSeconds()).padStart(2, '0')}`
      : 'saved-version'
    const target = `${stem} (restored ${stamp})${extension}`
    return [...parts, target].filter(Boolean).join('/')
  }

  function openCopyForm() {
    if (!selected || busy || copying) return
    copyTargetPath = defaultCopyPath(selected)
    copyOpen = true
    message = ''
  }

  async function copySelected() {
    if (!selected || !copyTargetPath.trim() || busy || copying) return
    const api = window.pywebview?.api
    if (!api?.copy_local_history_snapshot) {
      message = 'Restore as copy is unavailable in this app session.'
      messageKind = 'error'
      return
    }
    copying = true
    message = ''
    messageKind = 'error'
    try {
      const result = await api.copy_local_history_snapshot(
        workspaceId,
        path,
        selected.id,
        copyTargetPath.trim(),
      )
      message = `Copy created at ${result.path}. Your current file and edits were not changed.`
      messageKind = 'info'
      copyOpen = false
      await onCopyCreated?.(result.path)
      await tick()
      dialogEl?.focus()
    } catch (error) {
      message = error instanceof Error ? error.message : 'Could not create the copy.'
      messageKind = 'error'
    } finally {
      copying = false
    }
  }

  async function restoreSelected() {
    if (!selected || !restoreAllowed || busy) return
    if (!window.confirm(
      `Restore this saved version of ${path}? The current saved version will be kept in Local History before replacement.`,
    )) return
    const api = window.pywebview?.api
    if (!api?.restore_local_history_snapshot) {
      message = 'Local History restore is unavailable in this app session.'
      messageKind = 'error'
      return
    }
    const restoreCallback = onRestored
    const restoreErrorCallback = onRestoreError
    busy = true
    message = ''
    messageKind = 'error'
    try {
      const restored = await api.restore_local_history_snapshot(
        workspaceId,
        path,
        selected.id,
        currentVersion,
      )
      await restoreCallback(restored)
    } catch (error) {
      const errorMessage = error instanceof Error
        ? error.message
        : 'Could not restore this version. The current file was kept.'
      await restoreErrorCallback?.()
      await load()
      message = errorMessage
      messageKind = 'error'
    } finally {
      busy = false
    }
  }

  function handleKeys(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault()
      onClose()
      return
    }
    if (event.key !== 'Tab' || !dialogEl) return
    const focusable = Array.from(
      dialogEl.querySelectorAll<HTMLElement>(
        'button:not(:disabled), input:not(:disabled), [href], select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
      ),
    )
    if (!focusable.length) return
    const first = focusable[0]
    const last = focusable[focusable.length - 1]
    if (event.shiftKey && (document.activeElement === first || document.activeElement === dialogEl)) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault()
      first.focus()
    }
  }
</script>

{#if open}
  <div class="history-backdrop" role="presentation" onclick={(event) => { if (event.target === event.currentTarget) onClose() }} onkeydown={handleKeys}>
    <div
      class="history-dialog"
      bind:this={dialogEl}
      role="dialog"
      aria-modal="true"
      aria-label={`Local History for ${path}`}
      tabindex="-1"
    >
      <header class="history-header">
        <div class="history-heading">
          <span class="history-icon"><Icon name="refresh" size={16} /></span>
          <div><h2>Local History</h2><p title={path}>{path}</p></div>
        </div>
        <button class="history-close" type="button" aria-label="Close Local History" onclick={onClose}>×</button>
      </header>

      <div class="history-content">
        <div class="history-list-column">
          <h3>Saved versions</h3>
          {#if loading}
            <p class="history-muted" role="status">Loading versions…</p>
          {:else if entries.length === 0 && !message}
            <p class="history-muted">No saved versions yet.</p>
          {:else}
            <div class="history-list" role="listbox" aria-label="Saved versions">
              {#each entries as entry (entry.id)}
                <button
                  type="button"
                  class="history-entry"
                  class:selected={entry.id === selectedId}
                  aria-pressed={entry.id === selectedId}
                  disabled={busy || copying}
                  onclick={() => void selectEntry(entry)}
                >
                  <strong>{timeLabel(entry.created_ns)}</strong>
                  <span>{reasonLabel(entry.reason)} · {sizeLabel(entry.size_bytes)}</span>
                </button>
              {/each}
            </div>
          {/if}
          <div class="history-usage">
            <button
              type="button"
              class="history-usage-toggle"
              aria-expanded={usageExpanded}
              aria-controls="history-workspace-usage"
              disabled={usageLoading}
              onclick={() => void toggleWorkspaceUsage()}
            >
              {!usageExpanded ? 'Show workspace usage' : usageError ? 'Retry workspace usage' : 'Hide workspace usage'}
            </button>
            {#if usageExpanded}
              <div id="history-workspace-usage" class="history-usage-result">
                {#if usageLoading}
                  <p role="status">Calculating workspace usage…</p>
                {:else if usageError}
                  <p role="alert">{usageError}</p>
                {:else if usage}
                  <p role="status">{usage.snapshot_count} {usage.snapshot_count === 1 ? 'snapshot' : 'snapshots'} · {sizeLabel(usage.size_bytes)} in this workspace</p>
                {/if}
              </div>
            {/if}
          </div>
        </div>

        <div class="history-preview-column">
          <h3>Preview</h3>
          {#if selected}
            <div class="history-version-meta">
              <span>{timeLabel(selected.created_ns)}</span>
              <span>{reasonLabel(selected.reason)}</span>
              {#if selected.has_bom}<span>UTF-8 BOM</span>{/if}
            </div>
            <pre class="history-preview">{selected.content}</pre>
          {:else if !loading && !message}
            <p class="history-muted">Choose a version to preview it.</p>
          {/if}
          {#if currentVersion && currentVersion !== editorVersion}
            <p class="history-warning" role="status">The file on disk changed after this editor was loaded. Restore is disabled until the editor is checked again.</p>
          {:else if !canRestore()}
            <p class="history-warning" role="status">Restore is disabled while this file has unsaved edits, a disk conflict, or an unresolved recovery draft. Compare remains available.</p>
          {/if}
        </div>
      </div>

      {#if message}<p class="history-message" class:info={messageKind === 'info'} role={messageKind === 'info' ? 'status' : 'alert'}>{message}</p>{/if}
      {#if copyOpen}
        <form class="history-copy-form" onsubmit={(event) => { event.preventDefault(); void copySelected() }}>
          <label for="history-copy-target">Copy target path inside this workspace</label>
          <input id="history-copy-target" bind:value={copyTargetPath} spellcheck="false" autocomplete="off" />
          <p>Creates the exact saved bytes. Existing files are never replaced, and your current edits stay open.</p>
          <div>
            <button type="button" class="history-secondary" disabled={copying} onclick={() => { copyOpen = false }}>Cancel</button>
            <button type="submit" class="history-primary" disabled={!copyTargetPath.trim() || copying}>{copying ? 'Creating copy…' : 'Create copy'}</button>
          </div>
        </form>
      {/if}
      <footer class="history-actions">
        <span>Restore replaces the open file. Restore as copy leaves it unchanged.</span>
        <div>
          <button type="button" class="history-secondary" disabled={!selected || busy || copying} onclick={openCopyForm}>Restore as copy</button>
          <button type="button" class="history-secondary" disabled={!selected || busy || copying} onclick={compareSelected}>Compare with current edits</button>
          <button
            type="button"
            class="history-primary"
            disabled={!selected || !restoreAllowed || busy}
            onclick={() => void restoreSelected()}
          >
            {busy ? 'Restoring…' : 'Restore this version'}
          </button>
        </div>
      </footer>
    </div>
  </div>
{/if}

<style>
  .history-backdrop {
    position: fixed;
    inset: 0;
    z-index: var(--z-modal);
    display: grid;
    place-items: center;
    padding: 18px;
    background: var(--backdrop-bg);
  }

  .history-dialog {
    display: flex;
    flex-direction: column;
    width: min(980px, 96vw);
    height: min(700px, 88vh);
    overflow: hidden;
    border: 1px solid var(--border-mid);
    border-radius: var(--radius-panel);
    background: var(--bg-paper);
    color: var(--ink);
    box-shadow: var(--shadow-pop);
    outline: none;
  }

  .history-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    padding: 12px 16px;
    border-bottom: 1px solid var(--border);
    background: var(--bg-panel);
  }

  .history-heading {
    display: flex;
    align-items: center;
    gap: 12px;
    min-width: 0;
  }

  .history-heading h2 {
    margin: 0;
    font-size: var(--text-base);
    font-weight: 600;
  }

  .history-heading p {
    max-width: min(70vw, 700px);
    margin: 2px 0 0;
    overflow: hidden;
    color: var(--ink-muted);
    font-size: var(--text-sm);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .history-icon {
    display: grid;
    place-items: center;
    color: var(--ink-muted);
  }

  .history-close {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: var(--control-h);
    height: var(--control-h);
    border: 1px solid transparent;
    border-radius: var(--radius-control);
    background: transparent;
    color: var(--ink-muted);
    font: inherit;
    font-size: 20px;
    line-height: 1;
    cursor: pointer;
    transition:
      background-color var(--dur-fast) var(--ease-standard),
      color var(--dur-fast) var(--ease-standard);
  }

  .history-close:hover {
    background: var(--bg-hover);
    color: var(--ink);
  }

  .history-content {
    display: grid;
    grid-template-columns: minmax(220px, 280px) minmax(0, 1fr);
    flex: 1;
    min-height: 0;
  }

  .history-list-column,
  .history-preview-column {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    padding: 14px;
  }

  .history-list-column {
    border-right: 1px solid var(--border);
  }

  .history-content h3 {
    margin: 0 0 10px;
    color: var(--ink-muted);
    font-size: var(--text-sm);
    font-weight: 600;
  }

  .history-list {
    display: flex;
    flex-direction: column;
    gap: 2px;
    overflow: auto;
  }

  .history-entry {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 3px;
    padding: 8px 10px;
    border: 1px solid transparent;
    border-radius: var(--radius-row);
    background: transparent;
    color: var(--ink);
    font: inherit;
    text-align: left;
    cursor: pointer;
    transition:
      background-color var(--dur-fast) var(--ease-standard),
      color var(--dur-fast) var(--ease-standard);
  }

  .history-entry:hover:not(:disabled) {
    background: var(--bg-hover);
  }

  .history-entry:disabled {
    opacity: 0.45;
    cursor: default;
  }

  .history-entry.selected {
    border-color: transparent;
    background: var(--accent-soft);
    color: var(--accent-ink);
  }

  .history-entry strong {
    font-size: var(--text-md);
    font-weight: 600;
  }

  .history-entry span,
  .history-muted,
  .history-version-meta {
    color: var(--ink-muted);
    font-size: var(--text-sm);
  }

  .history-entry.selected span {
    color: var(--accent-ink);
    opacity: 0.85;
  }

  .history-usage {
    margin-top: auto;
    padding-top: 10px;
  }

  .history-usage-toggle {
    padding: 4px 0;
    border: 0;
    background: transparent;
    color: var(--link);
    font: inherit;
    font-size: var(--text-sm);
    text-align: left;
    cursor: pointer;
  }

  .history-usage-toggle:hover {
    text-decoration: underline;
  }

  .history-usage-toggle:disabled {
    opacity: 0.6;
    cursor: wait;
  }

  .history-usage-result p {
    margin: 5px 0 0;
    color: var(--ink-muted);
    font-size: var(--text-sm);
    overflow-wrap: anywhere;
  }

  .history-usage-result [role='alert'] {
    color: var(--error);
  }

  .history-version-meta {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-bottom: 8px;
  }

  .history-version-meta span + span::before {
    content: '·';
    margin-right: 8px;
    color: var(--ink-faint);
  }

  .history-preview {
    flex: 1;
    min-height: 120px;
    margin: 0;
    padding: 12px;
    overflow: auto;
    border: 1px solid var(--border);
    border-radius: var(--radius-control);
    background: var(--bg-app);
    color: var(--ink);
    font-family: var(--font-mono);
    font-size: var(--text-md);
    line-height: 1.5;
    white-space: pre;
    tab-size: 4;
  }

  .history-copy-form {
    display: grid;
    grid-template-columns: minmax(180px, auto) minmax(0, 1fr);
    align-items: center;
    gap: 8px 12px;
    padding: 12px 14px;
    border-top: 1px solid var(--border);
    background: var(--bg-panel);
  }

  .history-copy-form label {
    color: var(--ink-muted);
    font-size: var(--text-sm);
  }

  .history-copy-form input {
    min-width: 0;
    min-height: var(--control-h);
    padding: 0 var(--control-pad-x);
    border: 1px solid var(--border-mid);
    border-radius: var(--radius-control);
    background: var(--bg-input);
    color: var(--ink);
    font: inherit;
    font-size: var(--text-md);
    transition:
      border-color var(--dur-fast) var(--ease-standard),
      box-shadow var(--dur-fast) var(--ease-standard);
  }

  .history-copy-form input:focus,
  .history-copy-form input:focus-visible {
    border-color: var(--border-focus);
    outline: none;
  }

  .history-copy-form p {
    grid-column: 1 / -1;
    margin: 0;
    color: var(--ink-muted);
    font-size: var(--text-sm);
  }

  .history-copy-form > div {
    grid-column: 1 / -1;
    display: flex;
    justify-content: flex-end;
    gap: 8px;
  }

  .history-warning {
    margin: 10px 0 0;
    padding: 8px 10px;
    border: 1px solid var(--warn-border);
    border-radius: var(--radius-control);
    background: var(--warn-bg);
    color: var(--ink);
    font-size: var(--text-sm);
    line-height: 1.4;
  }

  .history-message {
    margin: 0;
    padding: 8px 16px;
    border-top: 1px solid var(--border);
    color: var(--error);
    font-size: var(--text-md);
  }

  .history-message.info {
    color: var(--ink-muted);
  }

  .history-actions {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 10px 14px;
    border-top: 1px solid var(--border);
    background: var(--bg-panel);
  }

  .history-actions > span {
    color: var(--ink-muted);
    font-size: var(--text-sm);
  }

  .history-actions > div {
    display: flex;
    gap: 8px;
  }

  .history-copy-form button,
  .history-actions button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-height: var(--control-h);
    padding: 0 var(--control-pad-x);
    border: 1px solid var(--border-mid);
    border-radius: var(--radius-control);
    background: transparent;
    color: var(--ink);
    font: inherit;
    font-size: var(--text-md);
    line-height: 1;
    white-space: nowrap;
    cursor: pointer;
    transition:
      background-color var(--dur-fast) var(--ease-standard),
      border-color var(--dur-fast) var(--ease-standard),
      color var(--dur-fast) var(--ease-standard);
  }

  .history-copy-form button:hover:not(:disabled),
  .history-actions button:hover:not(:disabled) {
    border-color: var(--border-strong);
    background: var(--bg-hover);
  }

  .history-copy-form button:disabled,
  .history-actions button:disabled {
    opacity: 0.45;
    cursor: default;
  }

  .history-copy-form .history-primary,
  .history-actions .history-primary {
    border-color: var(--primary-border);
    background: var(--primary-bg);
    color: var(--primary-ink);
    font-weight: 600;
  }

  .history-copy-form .history-primary:hover:not(:disabled),
  .history-actions .history-primary:hover:not(:disabled) {
    background: var(--primary-hover-bg);
  }

  @media (max-width: 680px) {
    .history-backdrop {
      padding: 0;
    }

    .history-dialog {
      width: 100vw;
      height: 100vh;
      border-radius: 0;
    }

    .history-content {
      grid-template-columns: 1fr;
      grid-template-rows: minmax(120px, 30%) minmax(0, 1fr);
    }

    .history-list-column {
      border-right: 0;
      border-bottom: 1px solid var(--border);
    }

    .history-list {
      flex-direction: row;
      overflow: auto;
    }

    .history-entry {
      min-width: 190px;
    }

    .history-copy-form {
      grid-template-columns: 1fr;
    }

    .history-copy-form input,
    .history-copy-form p,
    .history-copy-form > div {
      grid-column: 1;
    }

    .history-actions {
      flex-direction: column;
      align-items: stretch;
    }

    .history-actions > div {
      flex-wrap: wrap;
      justify-content: flex-end;
    }
  }
</style>
