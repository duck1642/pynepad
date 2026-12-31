<script lang="ts">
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
    onTabContextMenu: (event: MouseEvent, key: string, filePath?: string) => void
    onTabContextKeydown: (event: KeyboardEvent, key: string, filePath?: string) => void
  } = $props()

  let listEl: HTMLDivElement | null = $state(null)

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
  data-pane={pane}
  data-active-kind={activeKind ?? ''}
  onpointerdown={(event) => {
    if (!(event.target as Element | null)?.closest('.document-tab')) {
      onFocusPane(pane)
    }
  }}
>
  <div class="document-tabs-list" role="tablist" aria-label={splitOpen ? `Open tabs (${pane} pane)` : 'Open tabs'} bind:this={listEl} onwheel={handleListWheel}>
    {#each tabs as tab (tab.key)}
      {@const dirty = tab.kind === 'document' && Boolean(tab.status?.dirty || tab.status?.saving)}
      {@const conflict = tab.kind === 'document' && Boolean(tab.status?.conflict)}
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div
        class="document-tab"
        class:active={activeKey === tab.key}
        class:dirty={dirty || conflict}
        oncontextmenu={(event) => {
          if (tab.kind === 'document') onTabContextMenu(event, tab.key, tab.path)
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
            if (tab.kind === 'document') onTabContextKeydown(event, tab.key, tab.path)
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
