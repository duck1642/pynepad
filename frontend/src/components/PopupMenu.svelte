<script lang="ts">
  import { onMount, type Snippet } from 'svelte'

  let { children, class: className = '', label }: { children: Snippet; class?: string; label?: string } = $props()
  let surface: HTMLDivElement

  onMount(() => {
    const details = surface.closest('details')
    if (!details) return
    const viewport = details.closest('.settings-tab-scroll')
    function placeSettingsMenu() {
      if (!viewport || !details?.open) return
      const bounds = viewport.getBoundingClientRect()
      const anchor = details.getBoundingClientRect()
      const above = anchor.top - bounds.top - 8
      const below = bounds.bottom - anchor.bottom - 8
      const up = below < surface.scrollHeight && above > below
      surface.classList.toggle('opens-up', up)
      surface.style.maxHeight = Math.max(0, Math.min(260, up ? above : below)) + 'px'
    }
    if (viewport) {
      details.addEventListener('toggle', placeSettingsMenu)
      window.addEventListener('resize', placeSettingsMenu)
    }
    function closeOutside(event: PointerEvent) {
      if (details?.open && !details.contains(event.target as Node)) details.open = false
    }
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || !details?.open) return
      details.open = false
      details.querySelector('summary')?.focus()
      event.stopPropagation()
    }
    document.addEventListener('pointerdown', closeOutside)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      details.removeEventListener('toggle', placeSettingsMenu)
      window.removeEventListener('resize', placeSettingsMenu)
      document.removeEventListener('pointerdown', closeOutside)
      document.removeEventListener('keydown', closeOnEscape)
    }
  })
</script>

<div bind:this={surface} class={`popup-menu ${className}`} role={label ? 'group' : undefined} aria-label={label}>
  {@render children()}
</div>
