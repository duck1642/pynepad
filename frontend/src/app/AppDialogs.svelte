<script lang="ts">
  import type { BulkCloseState, DeletePromptState, MovePromptState } from './bridgeTypes'

  let {
    bulkClose,
    movePrompt,
    deletePrompt,
    onBulkCloseChoice,
    onMovePromptChoice,
    onDeletePromptChoice,
  }: {
    bulkClose: BulkCloseState | null
    movePrompt: MovePromptState | null
    deletePrompt: DeletePromptState | null
    onBulkCloseChoice: (choice: 'save' | 'discard' | 'cancel') => void
    onMovePromptChoice: (choice: 'save' | 'cancel') => void
    onDeletePromptChoice: (choice: 'confirm' | 'cancel') => void
  } = $props()

  let deleteDialogEl = $state<HTMLDivElement | null>(null)
  let deleteDialogCancelButton = $state<HTMLButtonElement | null>(null)
  let prevDeleteOpen = false

  $effect(() => {
    const isOpen = Boolean(deletePrompt)
    if (isOpen && !prevDeleteOpen && deleteDialogCancelButton) {
      deleteDialogCancelButton.focus()
    }
    prevDeleteOpen = isOpen
  })

  function handleDeleteDialogKeydown(event: KeyboardEvent) {
    if (!deletePrompt) return
    if (event.key === 'Escape') {
      if (!deletePrompt.busy) {
        event.preventDefault()
        event.stopPropagation()
        onDeletePromptChoice('cancel')
      }
      return
    }
    if (event.key === 'Tab' && deleteDialogEl) {
      const focusable = Array.from(deleteDialogEl.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
      if (!focusable.length) return
      const currentIndex = focusable.indexOf(document.activeElement as HTMLButtonElement)
      event.preventDefault()
      const nextIndex = event.shiftKey
        ? (currentIndex <= 0 ? focusable.length - 1 : currentIndex - 1)
        : (currentIndex === -1 || currentIndex >= focusable.length - 1 ? 0 : currentIndex + 1)
      focusable[nextIndex].focus()
    }
  }
</script>

{#if bulkClose}
  <div class="modal-backdrop bulk-close-backdrop">
    <div class="modal-dialog bulk-close-dialog" role="alertdialog" aria-modal="true" aria-labelledby="bulk-close-title" aria-describedby="bulk-close-description">
      <div class="modal-header">
        <h2 id="bulk-close-title">Close open tabs?</h2>
      </div>
      <div class="modal-body bulk-close-body">
        <p id="bulk-close-description">Choose what to do with unsaved edits before the tabs close.</p>
        {#if bulkClose.paths.length}
          <ul class="bulk-close-list">{#each bulkClose.paths as path}<li>{path}</li>{/each}</ul>
        {:else if bulkClose.busy}
          <p class="bulk-close-wait">Finishing a save already in progress…</p>
        {/if}
        {#if bulkClose.error}<p class="bulk-close-error" role="alert">{bulkClose.error}</p>{/if}
        {#if !bulkClose.cancelable}<p class="bulk-close-wait" aria-live="polite">Closing note tabs…</p>
        {:else if bulkClose.busy && bulkClose.paths.length}<p class="bulk-close-wait" aria-live="polite">Saving open notes…</p>{/if}
      </div>
      <div class="modal-footer bulk-close-actions">
        <button class="text-button btn-secondary" disabled={!bulkClose.cancelable} onclick={() => onBulkCloseChoice('cancel')}>Cancel</button>
        <button class="text-button btn-secondary" disabled={bulkClose.busy || !bulkClose.paths.length} onclick={() => onBulkCloseChoice('discard')}>Discard all</button>
        <button class="primary-button btn-primary" disabled={bulkClose.busy || !bulkClose.paths.length} onclick={() => onBulkCloseChoice('save')}>Save all</button>
      </div>
    </div>
  </div>
{/if}
{#if movePrompt}
  <div class="modal-backdrop bulk-close-backdrop">
    <div class="modal-dialog bulk-close-dialog move-prompt-dialog" role="alertdialog" aria-modal="true" aria-labelledby="move-prompt-title" aria-describedby="move-prompt-description">
      <div class="modal-header">
        <h2 id="move-prompt-title">Save changes before moving?</h2>
      </div>
      <div class="modal-body bulk-close-body">
        <p id="move-prompt-description">Save unsaved changes in these open files before continuing, or cancel the move.</p>
        <ul class="bulk-close-list">{#each movePrompt.paths as path}<li>{path}</li>{/each}</ul>
        {#if movePrompt.error}<p class="bulk-close-error" role="alert">{movePrompt.error}</p>{/if}
        {#if movePrompt.busy}<p class="bulk-close-wait" aria-live="polite">Saving open files…</p>{/if}
      </div>
      <div class="modal-footer bulk-close-actions">
        <button class="text-button btn-secondary" disabled={movePrompt.busy} onclick={() => onMovePromptChoice('cancel')}>Cancel</button>
        <button class="primary-button btn-primary" disabled={movePrompt.busy} onclick={() => onMovePromptChoice('save')}>Save and continue</button>
      </div>
    </div>
  </div>
{/if}
{#if deletePrompt}
  <div class="modal-backdrop bulk-close-backdrop">
    <div
      class="modal-dialog bulk-close-dialog delete-prompt-dialog"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="delete-prompt-title"
      aria-describedby="delete-prompt-description"
      tabindex="-1"
      bind:this={deleteDialogEl}
      onkeydown={handleDeleteDialogKeydown}
    >
      <div class="modal-header">
        <h2 id="delete-prompt-title">
          {deletePrompt.mode === 'permanent'
            ? `Permanently delete ${deletePrompt.isDirectory ? 'folder' : 'file'}?`
            : `Move ${deletePrompt.isDirectory ? 'folder' : 'file'} to Recycle Bin?`}
        </h2>
      </div>
      <div class="modal-body bulk-close-body">
        <p id="delete-prompt-description">
          {#if deletePrompt.mode === 'permanent'}
            "{deletePrompt.path}" will be permanently deleted. This cannot be undone.
          {:else}
            "{deletePrompt.path}" will be moved to the system Recycle Bin.
          {/if}
        </p>
        {#if deletePrompt.dirtyPaths.length}
          <p class="bulk-close-error">Unsaved changes in these open files will be discarded:</p>
          <ul class="bulk-close-list">{#each deletePrompt.dirtyPaths as path}<li>{path}</li>{/each}</ul>
        {/if}
        {#if deletePrompt.busy}<p class="bulk-close-wait" aria-live="polite">Deleting…</p>{/if}
      </div>
      <div class="modal-footer bulk-close-actions">
        <button class="text-button btn-secondary" bind:this={deleteDialogCancelButton} disabled={deletePrompt.busy} onclick={() => onDeletePromptChoice('cancel')}>Cancel</button>
        <button class="primary-button btn-primary" disabled={deletePrompt.busy} onclick={() => onDeletePromptChoice('confirm')}>
          {#if deletePrompt.dirtyPaths.length}
            {deletePrompt.mode === 'permanent' ? 'Discard changes and delete permanently' : 'Discard changes and delete'}
          {:else}
            {deletePrompt.mode === 'permanent' ? 'Delete permanently' : 'Move to Recycle Bin'}
          {/if}
        </button>
      </div>
    </div>
  </div>
{/if}
