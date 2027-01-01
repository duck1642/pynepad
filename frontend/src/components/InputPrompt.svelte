<script module lang="ts">
  export type InputPromptSpec = {
    title: string
    placeholder?: string
    hint?: string
    initialValue?: string
    confirmLabel?: string
    selectMode?: 'all' | 'stem' | 'end'
  }
</script>

<script lang="ts">
  import { onMount, untrack } from 'svelte'
  import Icon from './Icon.svelte'

  let {
    prompt,
    onSubmit,
    onCancel,
  }: {
    prompt: InputPromptSpec
    onSubmit: (value: string) => void
    onCancel: () => void
  } = $props()

  let value = $state(untrack(() => prompt.initialValue ?? ''))
  let inputEl = $state<HTMLInputElement | null>(null)

  onMount(() => {
    const el = inputEl
    if (!el) return
    el.focus()
    const mode = prompt.selectMode ?? 'all'
    if (mode === 'all') {
      el.select()
    } else if (mode === 'stem') {
      const dot = value.lastIndexOf('.')
      if (dot > 0) el.setSelectionRange(0, dot)
      else el.select()
    } else {
      el.setSelectionRange(value.length, value.length)
    }
  })

  function handleKeydown(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      onCancel()
    }
  }

  function handleSubmit(event: SubmitEvent) {
    event.preventDefault()
    onSubmit(value)
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="modal-backdrop input-prompt-backdrop"
  onpointerdown={(event) => { if (event.target === event.currentTarget) onCancel() }}
  onkeydown={handleKeydown}
>
  <div
    class="modal-dialog input-prompt-dialog"
    role="dialog"
    aria-modal="true"
    aria-labelledby="input-prompt-title"
  >
    <form class="input-prompt-form" onsubmit={handleSubmit}>
      <div class="modal-header input-prompt-head">
        <h2 id="input-prompt-title">{prompt.title}</h2>
        <button type="button" class="btn-ghost btn-icon input-prompt-close" aria-label="Cancel" title="Cancel (Esc)" onclick={onCancel}>
          <Icon name="x" size={14} />
        </button>
      </div>
      <div class="modal-body input-prompt-body">
        <input
          bind:this={inputEl}
          class="input-prompt-field field"
          type="text"
          aria-label={prompt.title}
          placeholder={prompt.placeholder ?? ''}
          bind:value
        />
        {#if prompt.hint}
          <p class="input-prompt-hint">{prompt.hint}</p>
        {/if}
      </div>
      <div class="modal-footer input-prompt-actions">
        <button type="button" class="text-button btn-secondary" onclick={onCancel}>Cancel</button>
        <button type="submit" class="input-prompt-submit btn-primary">{prompt.confirmLabel ?? 'Confirm'}</button>
      </div>
    </form>
  </div>
</div>
