<script lang="ts">
  let {
    open = false,
    title,
    message,
    confirmLabel = 'Confirm',
    cancelLabel = 'Cancel',
    danger = false,
    busy = false,
    onConfirm,
    onCancel,
  }: {
    open: boolean
    title: string
    message: string
    confirmLabel?: string
    cancelLabel?: string
    danger?: boolean
    busy?: boolean
    onConfirm: () => void | Promise<void>
    onCancel: () => void
  } = $props()

  let dialog = $state<HTMLDialogElement>()

  $effect(() => {
    if (!dialog) return
    if (open) {
      if (!dialog.open) dialog.showModal()
    } else if (dialog.open) {
      dialog.close()
    }
  })

  function handleCancel(event: Event) {
    event.preventDefault()
    if (!busy) onCancel()
  }
</script>

<dialog bind:this={dialog} class="modal-dialog confirm-dialog" aria-label={title} oncancel={handleCancel}>
  <div class="modal-header">
    <h2 class="confirm-title">{title}</h2>
  </div>
  <div class="modal-body">
    <p class="confirm-message">{message}</p>
  </div>
  <div class="modal-footer">
    <button type="button" class="btn-secondary" disabled={busy} onclick={onCancel}>{cancelLabel}</button>
    <button type="button" class={danger ? 'btn-danger' : 'btn-primary'} disabled={busy} onclick={() => void onConfirm()}>{confirmLabel}</button>
  </div>
</dialog>

<style>
  .confirm-dialog {
    width: min(400px, calc(100vw - 32px));
    padding: 0;
  }

  .confirm-dialog:not([open]) {
    display: none;
  }

  .confirm-dialog::backdrop {
    background: var(--overlay-scrim, rgba(0, 0, 0, 0.4));
  }

  .confirm-title {
    margin: 0;
    font-size: var(--text-lg, 15px);
    font-weight: 600;
    line-height: 1.3;
  }

  .confirm-message {
    margin: 0;
    color: var(--ink-muted);
    font-size: var(--text-md);
    line-height: 1.45;
    overflow-wrap: anywhere;
  }
</style>
