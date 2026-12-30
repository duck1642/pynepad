<script module lang="ts">
  const activeRanges = new Map<object, Range[]>()
  const currentRanges = new Map<object, Range>()
  function hasCssHighlights(): boolean {
    return typeof CSS !== 'undefined' && Boolean(CSS.highlights) && typeof Highlight !== 'undefined'
  }
  function publishRanges(owner: object, ranges: Range[], activeRange?: Range) {
    if (ranges.length) activeRanges.set(owner, ranges)
    else activeRanges.delete(owner)
    if (activeRange) currentRanges.set(owner, activeRange)
    else currentRanges.delete(owner)
    if (!hasCssHighlights()) return
    if (activeRanges.size) {
      const highlight = new Highlight()
      for (const ownerRanges of activeRanges.values()) for (const range of ownerRanges) highlight.add(range)
      CSS.highlights.set('pynepad-read-search', highlight)
    } else CSS.highlights.delete('pynepad-read-search')
    if (currentRanges.size) {
      const activeHighlight = new Highlight()
      for (const range of currentRanges.values()) activeHighlight.add(range)
      CSS.highlights.set('pynepad-read-search-active', activeHighlight)
    } else CSS.highlights.delete('pynepad-read-search-active')
  }
</script>
<script lang="ts">
  import { tick } from 'svelte'
  import Icon from '../components/Icon.svelte'
  let { surface, onclose, query = $bindable('') }: { query: string; surface: HTMLElement; onclose: () => void } = $props()
  let input: HTMLInputElement
  let moreToggle: HTMLButtonElement
  let count = $state(0)
  let current = $state(-1)
  let menuOpen = $state(false)
  let ranges: Range[] = []
  const owner = {}

  function clearHighlights() {
    publishRanges(owner, [])
    const selection = window.getSelection()
    if (selection?.anchorNode && surface.contains(selection.anchorNode)) selection.removeAllRanges()
  }

  function update() {
    clearHighlights()
    ranges = []
    current = -1
    const needle = query
    if (!needle) { count = 0; return }
    const walker = document.createTreeWalker(surface, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const parent = node.parentElement
        if (!parent || parent.closest('button, input, textarea, script, style, [hidden]')) return NodeFilter.FILTER_REJECT
        return NodeFilter.FILTER_ACCEPT
      },
    })
    let node: Node | null
    const parts: { node: Node; from: number; to: number }[] = []
    let text = ''
    let previousBlock: Element | null = null
    while ((node = walker.nextNode())) {
      const block = node.parentElement?.closest('p, h1, h2, h3, h4, h5, h6, li, td, th, pre, blockquote') ?? surface
      if (previousBlock && block !== previousBlock) text += '\n'
      previousBlock = block
      const from = text.length
      text += node.textContent ?? ''
      parts.push({ node, from, to: text.length })
    }
    const pattern = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu')
    let startIndex = 0
    let endIndex = 0
    for (const match of text.matchAll(pattern)) {
      const at = match.index
      while (startIndex < parts.length && parts[startIndex].to <= at) startIndex++
      endIndex = Math.max(endIndex, startIndex)
      while (endIndex < parts.length && parts[endIndex].to < at + needle.length) endIndex++
      const start = parts[startIndex]
      const end = parts[endIndex]
      if (start && end && start.from <= at && end.from < at + needle.length) {
        const range = document.createRange()
        range.setStart(start.node, at - start.from)
        range.setEnd(end.node, at + needle.length - end.from)
        ranges.push(range)
      }
    }
    count = ranges.length
    if (count) navigate(0, { fromTyping: true })
  }

  function navigate(index: number, { fromTyping = false } = {}) {
    if (!ranges.length) return
    current = (index + ranges.length) % ranges.length
    const range = ranges[current]
    publishRanges(owner, ranges, range)
    // Only fall back to DOM selection when CSS Custom Highlights are unavailable
    // and never steal the selection from the search input while typing.
    if (!hasCssHighlights() && !fromTyping && document.activeElement !== input) {
      const selection = window.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(range)
    }
    const scroll = surface.closest<HTMLElement>('.note-scroll')
    if (scroll) {
      const bounds = scroll.getBoundingClientRect(), match = range.getBoundingClientRect()
      if (match.top < bounds.top || match.bottom > bounds.bottom)
        scroll.scrollTop += match.top - bounds.top - scroll.clientHeight / 3
    }
  }

  function closeMenuOutside(event: Event) {
    if (menuOpen && !moreToggle.parentElement?.contains(event.target as Node)) menuOpen = false
  }

  function close() { clearHighlights(); onclose(); surface.focus() }
  function keydown(event: KeyboardEvent) {
    if (event.key === 'Escape' && menuOpen) { event.preventDefault(); event.stopPropagation(); menuOpen = false; moreToggle.focus() }
    else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close() }
    else if (event.key === 'Enter' && event.target === input) { event.preventDefault(); navigate(current + (event.shiftKey ? -1 : 1)) }
    else if ((event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'f') { event.preventDefault(); event.stopPropagation(); input.select() }
  }

  $effect(() => {
    void tick().then(() => {
      if (!input?.isConnected) return
      if (query) update()
      input.focus()
      input.select()
    })
    return clearHighlights
  })
</script>

<svelte:window onpointerdown={closeMenuOutside} onfocusin={closeMenuOutside} />
<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<div class="read-search" onkeydown={keydown} role="search" aria-label="Find in note">
  <div class="read-search-controls">
    <input bind:this={input} bind:value={query} oninput={update} aria-label="Find in note" placeholder="Find" />
    <span role="status">{query ? (count ? `${current + 1} of ${count}` : '0 results') : ''}</span>
  </div>
  <div class="read-search-actions">
    <button type="button" onclick={() => navigate(current - 1)} aria-label="Previous match" title="Previous match"><Icon name="chevron-down" size={16} class="read-search-previous" /></button>
    <button type="button" onclick={() => navigate(current + 1)} aria-label="Next match" title="Next match"><Icon name="chevron-down" size={16} /></button>
    <button bind:this={moreToggle} class="read-search-more" type="button" onclick={() => menuOpen = !menuOpen} aria-label="More find options" aria-expanded={menuOpen} title="More find options"><Icon name="ellipsis" size={16} /></button>
    <button type="button" onclick={close} aria-label="Close find" title="Close find"><Icon name="x" size={16} /></button>
    <div class="read-search-menu" class:is-open={menuOpen}>
      <button type="button" onclick={() => { menuOpen = false; navigate(current - 1); moreToggle.focus() }} aria-label="Previous match" title="Previous match"><Icon name="chevron-down" size={16} class="read-search-previous" /><span>Previous match</span></button>
      <button type="button" onclick={() => { menuOpen = false; navigate(current + 1); moreToggle.focus() }} aria-label="Next match" title="Next match"><Icon name="chevron-down" size={16} /><span>Next match</span></button>
    </div>
  </div>
</div>
