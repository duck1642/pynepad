<script lang="ts" module>
  const TAB_DRAG_MIME = 'application/x-pynepad-tab'
  let draggingTabKey: string | null = null
</script>

<script lang="ts">
  import { onDestroy } from 'svelte'
  import Icon from './Icon.svelte'
  import type { FileIconId } from './fileIcons'
  import type { PaneId } from '../app/splitLayout'
  import type { EditorStatus } from '../sharedTypes'

  export type PaneTabEntry =
    | { kind: 'document'; key: string; path: string; title: string; icon: FileIconId; status?: EditorStatus }
    | { kind: 'graph'; key: string; path: string; title: string }

  let {
    pane,
    tabs,
    activeKey,
    focused,
    splitOpen,
    tabsLocked,
    activeKind = null,
    onFocusPane,
    onActivateTab,
    onCloseTab,
    onMoveTab,
    onTabContextMenu,
    onTabContextKeydown,
  }: {
    pane: PaneId
    tabs: PaneTabEntry[]
    activeKey: string | null
    focused: boolean
    splitOpen: boolean
    tabsLocked: boolean
    activeKind?: 'markdown' | 'text' | 'graph' | null
    onFocusPane: (pane: PaneId) => void
    onActivateTab: (key: string) => void
    onCloseTab: (key: string) => void
    onMoveTab?: (key: string, targetPane: PaneId, insertIndex?: number) => void
    onTabContextMenu: (event: MouseEvent, key: string, filePath?: string) => void
    onTabContextKeydown: (event: KeyboardEvent, key: string, filePath?: string) => void
  } = $props()

  let listEl: HTMLDivElement | null = $state(null)
  let dragSelfKey = $state<string | null>(null)
  let dropTargetPane = $state(false)
  let dropInsertIndex = $state<number | null>(null)

  function isTabDrag(event: DragEvent): boolean {
    return draggingTabKey !== null || Boolean(event.dataTransfer?.types.includes(TAB_DRAG_MIME))
  }

  function clearDropState() {
    dropTargetPane = false
    dropInsertIndex = null
  }

  onDestroy(() => {
    if (dragSelfKey !== null && draggingTabKey === dragSelfKey) draggingTabKey = null
  })

  function handleTabDragStart(event: DragEvent, key: string) {
    if (tabsLocked || !onMoveTab) {
      event.preventDefault()
      return
    }
    draggingTabKey = key
    dragSelfKey = key
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move'
      event.dataTransfer.setData(TAB_DRAG_MIME, key)
    }
  }

  function handleTabDragEnd() {
    draggingTabKey = null
    dragSelfKey = null
    clearDropState()
  }

  function computeInsertIndex(clientX: number): number {
    if (!listEl) return tabs.length
    const tabEls = Array.from(listEl.querySelectorAll<HTMLElement>('.document-tab'))
    for (let i = 0; i < tabEls.length; i++) {
      const rect = tabEls[i].getBoundingClientRect()
      if (clientX < rect.left + rect.width / 2) return i
    }
    return tabs.length
  }

  function handleBarDragOver(event: DragEvent) {
    if (!onMoveTab || tabsLocked || !isTabDrag(event)) return
    if (!splitOpen && tabs.length <= 1) return
    event.preventDefault()
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
    dropTargetPane = true
    dropInsertIndex = computeInsertIndex(event.clientX)
  }

  function handleBarDragLeave(event: DragEvent) {
    const bar = event.currentTarget as HTMLElement
    const next = event.relatedTarget as Node | null
    if (next && bar.contains(next)) return
    clearDropState()
  }

  function handleBarDrop(event: DragEvent) {
    if (!onMoveTab || tabsLocked || !isTabDrag(event)) return
    if (!splitOpen && tabs.length <= 1) {
      draggingTabKey = null
      dragSelfKey = null
      clearDropState()
      return
    }
    event.preventDefault()
    const key = event.dataTransfer?.getData(TAB_DRAG_MIME) || draggingTabKey
    const insertIndex = computeInsertIndex(event.clientX)
    draggingTabKey = null
    dragSelfKey = null
    clearDropState()
    if (key) onMoveTab(key, pane, insertIndex)
  }

  function revealActiveTab() {
    if (!listEl) return
    const active = listEl.querySelector('.document-tab.active') as HTMLElement | null
    if (!active) return
    const listWidth = listEl.clientWidth
    if (listWidth <= 0) return
    const listRect = listEl.getBoundingClientRect()
    const tabRect = active.getBoundingClientRect()
    const tabLeft = tabRect.left - listRect.left + listEl.scrollLeft
    const tabRight = tabLeft + tabRect.width
    if (tabRect.width >= listWidth || tabLeft < listEl.scrollLeft) {
      listEl.scrollLeft = Math.max(0, tabLeft - 4)
    } else if (tabRight > listEl.scrollLeft + listWidth) {
      listEl.scrollLeft = Math.max(0, tabRight - listWidth + 4)
    }
  }

  function handleListWheel(event: WheelEvent) {
    if (!listEl) return
    if (listEl.scrollWidth <= listEl.clientWidth) return
    if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
      event.preventDefault()
      listEl.scrollLeft += event.deltaY
    }
  }

  $effect(() => {
    void activeKey
    void tabs.length
    const frame = requestAnimationFrame(revealActiveTab)
    return () => cancelAnimationFrame(frame)
  })

  $effect(() => {
    const el = listEl
    if (!el || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => revealActiveTab())
    observer.observe(el)
    return () => observer.disconnect()
  })
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="document-tabs"
  class:pane-left={pane === 'left'}
  class:pane-right={pane === 'right'}
  class:pane-unfocused={splitOpen && !focused}
  class:is-drop-target={dropTargetPane}
  data-pane={pane}
  data-active-kind={activeKind ?? ''}
  ondragover={handleBarDragOver}
  ondragleave={handleBarDragLeave}
  ondrop={handleBarDrop}
  onpointerdown={(event) => {
    if (!(event.target as Element | null)?.closest('.document-tab')) {
      onFocusPane(pane)
    }
  }}
>
  <div class="document-tabs-list" role="tablist" aria-label={splitOpen ? `Open tabs (${pane} pane)` : 'Open tabs'} bind:this={listEl} onwheel={handleListWheel}>
    {#each tabs as tab, tabIndex (tab.key)}
      {@const dirty = tab.kind === 'document' && Boolean(tab.status?.dirty || tab.status?.saving)}
      {@const conflict = tab.kind === 'document' && Boolean(tab.status?.conflict)}
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div
        class="document-tab"
        class:active={activeKey === tab.key}
        class:dirty={dirty || conflict}
        class:is-dragging={dragSelfKey === tab.key}
        class:drop-before={dropTargetPane && dropInsertIndex === tabIndex}
        class:drop-after={dropTargetPane && tabIndex === tabs.length - 1 && dropInsertIndex === tabs.length}
        draggable={!tabsLocked && Boolean(onMoveTab)}
        ondragstart={(event) => handleTabDragStart(event, tab.key)}
        ondragend={handleTabDragEnd}
        oncontextmenu={(event) => {
          onTabContextMenu(event, tab.key, tab.kind === 'document' ? tab.path : undefined)
        }}
      >
        <button
          class="document-tab-select"
          role="tab"
          aria-selected={activeKey === tab.key}
          title={tab.path}
          disabled={tabsLocked}
          onclick={() => onActivateTab(tab.key)}
          onmousedown={(event) => { if (event.button === 1) event.preventDefault() }}
          onauxclick={(event) => { if (event.button === 1 && !tabsLocked) { event.preventDefault(); onCloseTab(tab.key) } }}
          onkeydown={(event) => {
            onTabContextKeydown(event, tab.key, tab.kind === 'document' ? tab.path : undefined)
          }}
        >
          {#if tab.kind === 'graph'}
            <span class="document-tab-icon" aria-hidden="true"><Icon name="network" size={14} /></span>
          {/if}
          <span class="document-tab-title">{tab.title}</span>
        </button>
        <button
          class="document-tab-close"
          disabled={tabsLocked}
          aria-label={`Close ${tab.title}`}
          title={`Close ${tab.path}`}
          onclick={() => onCloseTab(tab.key)}
        >
          {#if conflict}
            <span class="tab-dirty-indicator conflict" title={dirty ? 'Unsaved changes and external conflict' : 'File changed externally'} aria-label={dirty ? 'Unsaved changes and external conflict' : 'External conflict'}>●</span>
          {:else if dirty}
            <span class="tab-dirty-indicator" title="Unsaved changes" aria-label="Unsaved changes">●</span>
          {/if}
          <Icon name="x" size={14} />
        </button>
      </div>
    {/each}
  </div>
</div>
