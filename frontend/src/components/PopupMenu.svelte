<script lang="ts">
  import { onMount, type Snippet } from 'svelte'

  let { children, class: className = '', label }: { children: Snippet; class?: string; label?: string } = $props()
  let surface: HTMLDivElement

  onMount(() => {
    const details = surface.closest('details')
    if (!details) return
    const settingsViewport = details.closest('.settings-tab-scroll')
    const noteViewport = details.matches('.note-more-menu') ? details.closest('.document-host') : null
    const treeViewport = details.matches('.sort-control') ? details.closest('.file-tree') : null
    const preservePlacement = details.matches('.workspace-picker') || surface.classList.contains('settings-content')
    function placePopup() {
      if (!details?.open || preservePlacement) return
      if (surface.classList.contains('view-menu-content') && getComputedStyle(surface).position === 'static') return
      const anchor = details.getBoundingClientRect()
      if (settingsViewport) {
        const bounds = settingsViewport.getBoundingClientRect()
        const above = anchor.top - bounds.top - 8
        const below = bounds.bottom - anchor.bottom - 8
        const up = below < surface.scrollHeight && above > below
        surface.classList.toggle('opens-up', up)
        surface.style.maxHeight = Math.max(0, Math.min(260, up ? above : below)) + 'px'
        return
      }
      const bounds = (noteViewport ?? treeViewport)?.getBoundingClientRect()
      const bottom = Math.min(bounds?.bottom ?? window.innerHeight, window.innerHeight)
      const available = Math.max(0, bottom - anchor.bottom - 8)
      surface.style.maxHeight = available + 'px'
      surface.style.overflowY = 'auto'
      surface.style.overscrollBehavior = 'contain'
    }
    details.addEventListener('toggle', placePopup)
    window.addEventListener('resize', placePopup)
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
      details.removeEventListener('toggle', placePopup)
      window.removeEventListener('resize', placePopup)
      document.removeEventListener('pointerdown', closeOutside)
      document.removeEventListener('keydown', closeOnEscape)
    }
  })
</script>

<div bind:this={surface} class={`popup-menu ${className}`} role={label ? 'group' : undefined} aria-label={label}>
  {@render children()}
</div>
