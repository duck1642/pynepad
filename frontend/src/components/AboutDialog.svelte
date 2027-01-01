<script lang="ts">
  let {
    open = false,
    version = '0.1.0',
    onClose,
  }: {
    open: boolean
    version?: string
    onClose: () => void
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
    onClose()
  }
</script>

<dialog bind:this={dialog} class="modal-dialog about-dialog" aria-label="About Pynepad" oncancel={handleCancel}>
  <div class="modal-header">
    <h2 class="about-title">Pynepad</h2>
    <span class="about-version">v{version}</span>
  </div>
  <div class="modal-body">
    <p class="about-description">Local-first Markdown notes and workspace editor</p>
  </div>
  <div class="modal-footer">
    <button type="button" class="btn-secondary" onclick={onClose}>Close</button>
  </div>
</dialog>

<style>
  .about-dialog {
    width: min(380px, calc(100vw - 32px));
    padding: 0;
    border: 1px solid var(--border);
    background: var(--bg-panel);
    color: var(--ink);
  }

  .about-dialog:not([open]) {
    display: none;
  }

  .about-dialog::backdrop {
    background: var(--overlay-scrim, rgba(0, 0, 0, 0.4));
  }

  .about-title {
    margin: 0;
    font-size: var(--text-lg, 15px);
    font-weight: 600;
    line-height: 1.3;
    color: var(--ink);
  }

  .about-version {
    font-size: var(--text-sm, 12px);
    color: var(--ink-muted);
  }

  .about-description {
    margin: 0;
    color: var(--ink-muted);
    font-size: var(--text-md);
    line-height: 1.45;
  }
</style>
