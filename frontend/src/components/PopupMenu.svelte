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
      if ((surface.classList.contains('view-menu-content') || surface.classList.contains('flyout-panel')) && getComputedStyle(surface).position === 'static') {
        surface.style.maxHeight = ''
        surface.style.overflowY = ''
        surface.style.overscrollBehavior = ''
        return
      }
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
      if (surface.classList.contains('flyout-panel')) {
        const parentMenu = details.parentElement
        const parentRect = parentMenu ? parentMenu.getBoundingClientRect() : anchor
        const naturalLeft = parentRect.right
        const maxWidth = Math.max(0, window.innerWidth - 16)
        surface.style.maxWidth = maxWidth + 'px'
        const width = Math.min(surface.offsetWidth || 224, maxWidth)
        const targetLeft = Math.max(8, Math.min(naturalLeft, window.innerWidth - 8 - width))
        surface.style.left = (targetLeft - anchor.left) + 'px'
      }
    }
    function focusableItems(): HTMLElement[] {
      const candidates = Array.from(
        surface.querySelectorAll<HTMLElement>('button:not(:disabled), summary'),
      )
      return candidates.filter((element) => {
        if (element.getAttribute('aria-disabled') === 'true') return false
        if (element.tagName === 'SUMMARY') {
          const parentDetails = element.parentElement
          if (!parentDetails || parentDetails.closest('.popup-menu') !== surface) return false
        } else if (element.closest('.popup-menu') !== surface) {
          return false
        }
        return element.getClientRects().length > 0
      })
    }

    function handleKeydown(event: KeyboardEvent) {
      if (!details) return
      const target = event.target instanceof HTMLElement ? event.target : null
      if (target && target.matches('input, textarea, select, [contenteditable="true"]')) return
      const summary = details.querySelector<HTMLElement>(':scope > summary')

      if (!details.open) {
        if (target !== summary || summary?.getAttribute('aria-disabled') === 'true') return
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          event.stopPropagation()
          details.open = true
          requestAnimationFrame(() => {
            if (!details?.open) return
            const items = focusableItems()
            const targetItem = event.key === 'ArrowUp' ? items[items.length - 1] : items[0]
            targetItem?.focus()
          })
        }
        return
      }

      if (event.key === 'Escape') {
        details.open = false
        summary?.focus()
        event.stopPropagation()
        return
      }

      if (!details.contains(target)) return
      if (target !== summary && target?.closest('.popup-menu') !== surface) return

      if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
        const items = focusableItems()
        if (!items.length) return
        event.preventDefault()
        event.stopPropagation()
        const current = target ? items.indexOf(target) : -1
        let nextIndex = 0
        if (event.key === 'ArrowDown') {
          nextIndex = current < 0 ? 0 : (current + 1) % items.length
        } else if (event.key === 'ArrowUp') {
          nextIndex = current <= 0 ? items.length - 1 : current - 1
        } else if (event.key === 'End') {
          nextIndex = items.length - 1
        }
        items[nextIndex]?.focus()
      }
    }

    details.addEventListener('toggle', placePopup)
    window.addEventListener('resize', placePopup)
    function closeOutside(event: PointerEvent) {
      if (details?.open && !details.contains(event.target as Node)) details.open = false
    }
    document.addEventListener('pointerdown', closeOutside)
    document.addEventListener('keydown', handleKeydown)
    return () => {
      details.removeEventListener('toggle', placePopup)
      window.removeEventListener('resize', placePopup)
      document.removeEventListener('pointerdown', closeOutside)
      document.removeEventListener('keydown', handleKeydown)
    }
  })
</script>

<div bind:this={surface} class={`popup-menu ${className}`} role={label ? 'group' : undefined} aria-label={label}>
  {@render children()}
</div>
