<script lang="ts">
  import {
    SHORTCUT_DEFINITIONS,
    formatShortcutDisplay,
    isValidCustomShortcut,
    resolveShortcuts,
    shortcutFromEvent,
    type ShortcutActionId,
  } from '../../app/shortcuts'

  let {
    shortcutOverrides = {},
    shortcutsSaving = false,
    shortcutsMessage = '',
    visibleShortcuts,
    searching,
    onSetShortcuts,
  }: {
    shortcutOverrides?: Record<string, string>
    shortcutsSaving?: boolean
    shortcutsMessage?: string
    visibleShortcuts: typeof SHORTCUT_DEFINITIONS
    searching: boolean
    onSetShortcuts?: (shortcuts: Record<string, string>) => void | Promise<void>
  } = $props()

  let recordingShortcutId = $state<ShortcutActionId | null>(null)
  let shortcutConflict = $state('')
  let effectiveShortcuts = $derived(resolveShortcuts(shortcutOverrides))

  function startRecordingShortcut(id: ShortcutActionId) {
    if (shortcutsSaving) return
    recordingShortcutId = id
    shortcutConflict = ''
  }

  function handleShortcutKeydown(event: KeyboardEvent, def: (typeof SHORTCUT_DEFINITIONS)[number]) {
    if (recordingShortcutId !== def.id) return
    event.preventDefault()
    event.stopPropagation()
    if (event.key === 'Escape' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
      recordingShortcutId = null
      shortcutConflict = ''
      return
    }
    if ((event.key === 'Backspace' || event.key === 'Delete') && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
      const next = { ...shortcutOverrides, [def.id]: '' }
      recordingShortcutId = null
      shortcutConflict = ''
      void onSetShortcuts?.(next)
      return
    }
    const combo = shortcutFromEvent(event)
    if (!combo) return
    if (!isValidCustomShortcut(combo)) {
      shortcutConflict = 'Include Ctrl, Alt, or a function key (F1-F12).'
      return
    }
    const conflict = SHORTCUT_DEFINITIONS.find((other) => other.id !== def.id && effectiveShortcuts[other.id] === combo)
    if (conflict) {
      shortcutConflict = `${formatShortcutDisplay(combo)} is already assigned to ${conflict.label}.`
      return
    }
    const next = { ...shortcutOverrides }
    if (combo === def.defaultBinding) {
      delete next[def.id]
    } else {
      next[def.id] = combo
    }
    recordingShortcutId = null
    shortcutConflict = ''
    void onSetShortcuts?.(next)
  }

  function resetShortcut(id: ShortcutActionId) {
    if (!Object.prototype.hasOwnProperty.call(shortcutOverrides, id)) return
    const next = { ...shortcutOverrides }
    delete next[id]
    shortcutConflict = ''
    recordingShortcutId = null
    void onSetShortcuts?.(next)
  }

  function resetAllShortcuts() {
    shortcutConflict = ''
    recordingShortcutId = null
    void onSetShortcuts?.({})
  }
</script>

<section class="settings-group" data-settings-group="shortcuts">
  <div class="settings-group-header">
    <h2>Keyboard shortcuts</h2>
    {#if searching}<span class="settings-group-scope">Application</span>{/if}
  </div>
  <div class="settings-group-items shortcuts-group-items">
    {#if shortcutConflict}
      <p class="setting-feedback shortcut-feedback" role="alert">{shortcutConflict}</p>
    {:else if shortcutsMessage}
      <p class="setting-feedback shortcut-feedback" role="status">{shortcutsMessage}</p>
    {/if}
    <div class="shortcuts-table-wrap">
      <table class="shortcuts-table">
        <thead>
          <tr>
            <th scope="col" class="shortcuts-col-action">Command</th>
            <th scope="col" class="shortcuts-col-binding">Keybinding</th>
            <th scope="col" class="shortcuts-col-reset"><span class="sr-only">Reset</span></th>
          </tr>
        </thead>
        <tbody>
          {#each visibleShortcuts as def (def.id)}
            {@const modified = Object.prototype.hasOwnProperty.call(shortcutOverrides, def.id)}
            {@const recording = recordingShortcutId === def.id}
            <tr class="shortcuts-row" class:is-modified={modified}>
              <td class="shortcuts-col-action">
                <div class="setting-title"><span class="setting-cat">Shortcuts:</span><span class="setting-label">{def.label}</span></div>
                <span class="setting-desc">{def.description}</span>
              </td>
              <td class="shortcuts-col-binding">
                <button
                  type="button"
                  class="shortcut-recorder-btn"
                  class:recording
                  data-shortcut-recorder={recording ? 'true' : undefined}
                  aria-label={`Edit ${def.label} shortcut`}
                  title={recording ? 'Press a key combination, Backspace to clear, or Esc to cancel' : 'Click to record a new shortcut'}
                  disabled={shortcutsSaving}
                  onclick={() => startRecordingShortcut(def.id)}
                  onkeydown={(event) => handleShortcutKeydown(event, def)}
                  onblur={() => { if (recordingShortcutId === def.id) { recordingShortcutId = null; shortcutConflict = '' } }}
                >{recording ? 'Press keys...' : formatShortcutDisplay(effectiveShortcuts[def.id])}</button>
              </td>
              <td class="shortcuts-col-reset">
                <button
                  type="button"
                  class="text-button text-button-compact"
                  aria-label={`Reset ${def.label} shortcut`}
                  disabled={!modified || shortcutsSaving}
                  onclick={() => resetShortcut(def.id)}
                >Reset</button>
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
    <div class="setting-row theme-actions-row shortcuts-table-footer">
      <span class="setting-desc">Click a shortcut to rebind it. Press Backspace to clear or Esc to cancel.</span>
      <button
        type="button"
        class="text-button"
        disabled={Object.keys(shortcutOverrides).length === 0 || shortcutsSaving}
        onclick={resetAllShortcuts}
      >Reset all shortcuts</button>
    </div>
  </div>
</section>
