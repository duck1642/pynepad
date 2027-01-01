<script lang="ts">
  import { onDestroy, type Snippet } from 'svelte'
  import SplitBranch from './SplitBranch.svelte'
  import { normalizeSizes, type LeafNode, type SplitNode } from '../app/splitLayoutTree'

  type Props = {
    node: SplitNode
    focusedLeafId: string
    onresizebranch: (branchId: string, sizes: number[]) => void
    renderLeaf: Snippet<[LeafNode]>
    minLeafWidth?: number
    minLeafHeight?: number
  }

  let {
    node,
    focusedLeafId,
    onresizebranch,
    renderLeaf,
    minLeafWidth = 140,
    minLeafHeight = 120,
  }: Props = $props()

  let containerEl = $state<HTMLElement | null>(null)
  let drag = $state<{
    pointer: number
    dividerIndex: number
    startPos: number
    startSizes: number[]
    containerSize: number
  } | null>(null)
  let pendingSizes: number[] | null = null
  let rafId = 0

  function flushResize() {
    rafId = 0
    if (pendingSizes && node.type === 'branch') {
      const next = pendingSizes
      pendingSizes = null
      onresizebranch(node.id, next)
    }
  }

  function computeResizedPair(
    baseSizes: number[],
    dividerIndex: number,
    deltaPct: number,
    containerSize: number,
    direction: 'horizontal' | 'vertical',
  ): number[] {
    const next = [...baseSizes]
    const leftSize = next[dividerIndex]
    const rightSize = next[dividerIndex + 1]
    const pairSum = leftSize + rightSize
    const minPx = direction === 'horizontal' ? minLeafWidth : minLeafHeight
    const rawMinPct = containerSize > 0 ? (minPx / containerSize) * 100 : 5
    const minPct = Math.min(pairSum / 2, Math.max(5, rawMinPct))

    const clampedLeft = Math.max(minPct, Math.min(pairSum - minPct, leftSize + deltaPct))
    next[dividerIndex] = clampedLeft
    next[dividerIndex + 1] = pairSum - clampedLeft
    return normalizeSizes(next, next.length)
  }

  function startDrag(event: PointerEvent, dividerIndex: number) {
    if (node.type !== 'branch' || event.button !== 0 || !containerEl) return
    const rect = containerEl.getBoundingClientRect()
    const containerSize = node.direction === 'horizontal' ? rect.width : rect.height
    if (containerSize <= 0) return
    const handle = event.currentTarget as HTMLElement
    drag = {
      pointer: event.pointerId,
      dividerIndex,
      startPos: node.direction === 'horizontal' ? event.clientX : event.clientY,
      startSizes: normalizeSizes(node.sizes, node.nodes.length),
      containerSize,
    }
    handle.setPointerCapture(event.pointerId)
    event.preventDefault()
  }

  function moveDrag(event: PointerEvent) {
    if (!drag || drag.pointer !== event.pointerId || node.type !== 'branch') return
    const pos = node.direction === 'horizontal' ? event.clientX : event.clientY
    const deltaPct = ((pos - drag.startPos) / drag.containerSize) * 100
    pendingSizes = computeResizedPair(
      drag.startSizes,
      drag.dividerIndex,
      deltaPct,
      drag.containerSize,
      node.direction,
    )
    if (rafId === 0) rafId = requestAnimationFrame(flushResize)
  }

  function stopDrag(event: PointerEvent) {
    if (!drag || drag.pointer !== event.pointerId) return
    if (rafId !== 0) {
      cancelAnimationFrame(rafId)
      rafId = 0
    }
    flushResize()
    drag = null
  }

  function handleKeydown(event: KeyboardEvent, dividerIndex: number) {
    if (node.type !== 'branch') return
    const isHorizontal = node.direction === 'horizontal'
    const shrinkKey = isHorizontal ? 'ArrowLeft' : 'ArrowUp'
    const growKey = isHorizontal ? 'ArrowRight' : 'ArrowDown'
    const step = event.shiftKey ? 10 : 2

    let deltaPct: number | null = null
    const baseSizes = normalizeSizes(node.sizes, node.nodes.length)
    if (event.key === shrinkKey) deltaPct = -step
    else if (event.key === growKey) deltaPct = step
    else if (event.key === 'Home' || event.key === 'End') {
      const pairSum = baseSizes[dividerIndex] + baseSizes[dividerIndex + 1]
      deltaPct = pairSum / 2 - baseSizes[dividerIndex]
    }
    if (deltaPct === null) return

    event.preventDefault()
    const rect = containerEl?.getBoundingClientRect()
    const containerSize = rect ? (isHorizontal ? rect.width : rect.height) : 0
    const next = computeResizedPair(baseSizes, dividerIndex, deltaPct, containerSize, node.direction)
    onresizebranch(node.id, next)
  }

  onDestroy(() => {
    if (rafId !== 0) {
      cancelAnimationFrame(rafId)
      rafId = 0
    }
  })
</script>

{#if node.type === 'leaf'}
  <div
    class="split-leaf"
    class:is-focused={node.id === focusedLeafId}
    data-leaf-id={node.id}
    style={`min-width: ${minLeafWidth}px; min-height: ${minLeafHeight}px;`}
  >
    {@render renderLeaf(node)}
  </div>
{:else}
  {@const normalized = normalizeSizes(node.sizes, node.nodes.length)}
  <div
    bind:this={containerEl}
    class="split-branch"
    class:horizontal={node.direction === 'horizontal'}
    class:vertical={node.direction === 'vertical'}
    data-branch-id={node.id}
    data-direction={node.direction}
  >
    {#each node.nodes as child, i (child.id)}
      <div
        class="split-branch-child"
        style={`flex: ${normalized[i]} 1 0%;`}
      >
        <SplitBranch
          node={child}
          {focusedLeafId}
          {onresizebranch}
          {renderLeaf}
          {minLeafWidth}
          {minLeafHeight}
        />
      </div>
      {#if i < node.nodes.length - 1}
        <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
        <div
          class="split-divider"
          class:horizontal={node.direction === 'horizontal'}
          class:vertical={node.direction === 'vertical'}
          class:dragging={drag?.dividerIndex === i}
          role="separator"
          aria-orientation={node.direction === 'horizontal' ? 'vertical' : 'horizontal'}
          aria-label={node.direction === 'horizontal' ? 'Resize horizontal split pane' : 'Resize vertical split pane'}
          aria-valuenow={Math.round(normalized[i])}
          aria-valuemin={5}
          aria-valuemax={95}
          tabindex="0"
          onpointerdown={(event) => startDrag(event, i)}
          onpointermove={moveDrag}
          onpointerup={stopDrag}
          onpointercancel={stopDrag}
          onlostpointercapture={stopDrag}
          onkeydown={(event) => handleKeydown(event, i)}
        ></div>
      {/if}
    {/each}
  </div>
{/if}

<style>
  .split-branch {
    display: flex;
    width: 100%;
    height: 100%;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
  }

  .split-branch.horizontal {
    flex-direction: row;
  }

  .split-branch.vertical {
    flex-direction: column;
  }

  .split-branch-child {
    display: flex;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
  }

  .split-leaf {
    display: flex;
    flex-direction: column;
    flex: 1 1 0%;
    width: 100%;
    height: 100%;
    min-width: 140px;
    min-height: 120px;
    overflow: hidden;
    position: relative;
  }

  .split-divider {
    flex: 0 0 auto;
    position: relative;
    background: var(--border, rgba(128, 128, 128, 0.25));
    touch-action: none;
    z-index: 2;
  }

  .split-divider.horizontal {
    width: 1px;
    cursor: col-resize;
  }

  .split-divider.horizontal::after {
    content: '';
    position: absolute;
    top: 0;
    bottom: 0;
    left: -3px;
    right: -3px;
  }

  .split-divider.vertical {
    height: 1px;
    cursor: row-resize;
  }

  .split-divider.vertical::after {
    content: '';
    position: absolute;
    left: 0;
    right: 0;
    top: -3px;
    bottom: -3px;
  }

  .split-divider:hover,
  .split-divider:focus-visible,
  .split-divider.dragging {
    background: var(--accent, #4a8cff);
    outline: none;
  }
</style>
