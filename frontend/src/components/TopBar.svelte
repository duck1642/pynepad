<script lang="ts">
  import { onDestroy, type Snippet } from 'svelte'
  import Icon from './Icon.svelte'
  import PopupMenu from './PopupMenu.svelte'
  import type { DocumentKind, EditorViewSettings } from '../sharedTypes'

  export type TopBarMenuActions = {
    hasWorkspace: boolean
    hasActiveTab: boolean
    isMarkdown: boolean
    canGoBack: boolean
    canGoForward: boolean
    canCompareWithDisk: boolean
    disabled: boolean
    creating: boolean
    shortcuts: {
      newNote?: string
      save?: string
      closeTab?: string
      search?: string
      commandPalette?: string
      contentSearch?: string
      contentReplace?: string
      insertTemplate?: string
      insertDate?: string
      insertTime?: string
      toggleFilesPanel?: string
      toggleOutlinePanel?: string
      toggleReadMode?: string
      toggleSourceLive?: string
      navigateBack?: string
      navigateForward?: string
      openSettings?: string
    }
    onNewNote: () => void
    onAddWorkspace: () => void
    onSave: () => void
    onCloseTab: () => void
    onCompareSaved: () => void
    onCompareDisk: () => void
    onOpenLocalHistory: () => void
    onOpenSettings: () => void
    onOpenAbout?: () => void
    onFindInFile: () => void
    onSearchContent: () => void
    onReplaceContent: () => void
    onInsertTemplate: () => void
    onInsertDate: () => void
    onInsertTime: () => void
    onToggleReadMode: () => void
    onToggleSourceLive: () => void
    onToggleGraph: () => void
    onResetInspectorLayout: () => void
    onNavigateBack: () => void
    onNavigateForward: () => void
    onQuickSearch: () => void
    onCommandPalette: () => void
  }

  let {
    filePanelOpen,
    outlineOpen,
    activeDocumentKind,
    activeViewSettings,
    viewMenuOpen = $bindable(false),
    zoomPercent = 100,
    inert = false,
    menuActions,
    onToggleFilePanel,
    onToggleOutlinePanel,
    onToggleEditorViewSetting,
    onZoomIn,
    onZoomOut,
    onResetZoom,
    center,
  }: {
    filePanelOpen: boolean
    outlineOpen: boolean
    activeDocumentKind: DocumentKind | null
    activeViewSettings: EditorViewSettings | null
    viewMenuOpen: boolean
    zoomPercent?: number
    inert?: boolean
    menuActions?: TopBarMenuActions
    onToggleFilePanel: () => void
    onToggleOutlinePanel: () => void
    onToggleEditorViewSetting: (setting: keyof EditorViewSettings) => void
    onZoomIn?: () => void
    onZoomOut?: () => void
    onResetZoom?: () => void
    center?: Snippet
  } = $props()

  let compactMenu = $state<HTMLDetailsElement>()
  let fileMenuOpen = $state(false)
  let editMenuOpen = $state(false)
  let navigateMenuOpen = $state(false)
  let helpMenuOpen = $state(false)
  let menuContainer = $state<HTMLDivElement>()

  function closeAllMenus(except?: 'file' | 'edit' | 'view' | 'navigate' | 'help') {
    cancelCloseFlyouts()
    if (except !== 'file') fileMenuOpen = false
    if (except !== 'edit') editMenuOpen = false
    if (except !== 'view') viewMenuOpen = false
    if (except !== 'navigate') navigateMenuOpen = false
    if (except !== 'help') helpMenuOpen = false
  }

  function closeAfterAction() {
    closeAllMenus()
    if (compactMenu) compactMenu.open = false
  }

  function runAction(action?: () => void) {
    closeAfterAction()
    action?.()
  }

  function toggleSetting(setting: keyof EditorViewSettings) {
    onToggleEditorViewSetting(setting)
    if (compactMenu) compactMenu.open = false
  }

  function onMenuToggle(menu: 'file' | 'edit' | 'view' | 'navigate' | 'help', event: Event) {
    const details = event.currentTarget as HTMLDetailsElement
    if (details.open) closeAllMenus(menu)
  }

  let closeFlyoutsTimer: ReturnType<typeof setTimeout> | undefined

  function cancelCloseFlyouts() {
    if (closeFlyoutsTimer !== undefined) {
      clearTimeout(closeFlyoutsTimer)
      closeFlyoutsTimer = undefined
    }
  }

  onDestroy(cancelCloseFlyouts)

  function scheduleCloseFlyouts() {
    cancelCloseFlyouts()
    closeFlyoutsTimer = setTimeout(() => {
      closeFlyoutsTimer = undefined
      closeAllMenus()
    }, 100)
  }

  function isMenuOpen(menu: 'file' | 'edit' | 'view' | 'navigate' | 'help'): boolean {
    if (menu === 'file') return fileMenuOpen
    if (menu === 'edit') return editMenuOpen
    if (menu === 'view') return viewMenuOpen
    if (menu === 'navigate') return navigateMenuOpen
    return helpMenuOpen
  }

  function hasAnyOpenMenu(): boolean {
    return fileMenuOpen || editMenuOpen || viewMenuOpen || navigateMenuOpen || helpMenuOpen
  }

  function handleTopMenuPointerEnter(menu: 'file' | 'edit' | 'view' | 'navigate' | 'help', event: PointerEvent) {
    if (event.pointerType !== 'mouse') return
    if (!hasAnyOpenMenu() || isMenuOpen(menu)) return
    if (compactMenu?.open) compactMenu.open = false
    openFlyout(menu)
  }

  function openFlyout(menu: 'file' | 'edit' | 'view' | 'navigate' | 'help') {
    cancelCloseFlyouts()
    closeAllMenus(menu)
    if (menu === 'file') fileMenuOpen = true
    else if (menu === 'edit') editMenuOpen = true
    else if (menu === 'view') viewMenuOpen = true
    else if (menu === 'navigate') navigateMenuOpen = true
    else helpMenuOpen = true
  }

  function handleFlyoutSummaryClick(event: MouseEvent) {
    const details = (event.currentTarget as HTMLElement).closest('details')
    if (details?.open && event.detail > 0) {
      event.preventDefault()
    }
  }

  function handleWindowPointerDown(event: PointerEvent) {
    if (!(event.target instanceof Node)) return
    if (menuContainer && menuContainer.contains(event.target)) return
    closeAllMenus()
  }

  function handleMenuBarKeydown(event: KeyboardEvent) {
    if (compact || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return
    if (!menuContainer) return
    const target = event.target instanceof HTMLElement ? event.target : null
    if (!target || !menuContainer.contains(target)) return
    const topMenus = Array.from(
      menuContainer.querySelectorAll<HTMLDetailsElement>(':scope > details.app-menu, :scope > details.view-menu'),
    )
    if (topMenus.length < 2) return
    const activeMenu = target.closest('details.app-menu, details.view-menu') as HTMLDetailsElement | null
    if (!activeMenu) return
    const currentIndex = topMenus.indexOf(activeMenu)
    if (currentIndex === -1) return
    const wasOpen = activeMenu.open
    const delta = event.key === 'ArrowRight' ? 1 : -1
    const nextMenu = topMenus[(currentIndex + delta + topMenus.length) % topMenus.length]
    event.preventDefault()
    event.stopPropagation()
    if (wasOpen) {
      activeMenu.open = false
      nextMenu.open = true
      requestAnimationFrame(() => {
        const firstEnabled = Array.from(
          nextMenu.querySelectorAll<HTMLButtonElement>('.popup-menu button:not(:disabled)'),
        ).find((el) => el.getClientRects().length > 0)
        firstEnabled?.focus()
      })
    } else {
      nextMenu.querySelector<HTMLElement>(':scope > summary')?.focus()
    }
  }

  function handleWindowKeydown(event: KeyboardEvent) {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      handleMenuBarKeydown(event)
      return
    }
    if (event.key !== 'Escape') return
    if (fileMenuOpen || editMenuOpen || viewMenuOpen || navigateMenuOpen || helpMenuOpen) {
      closeAllMenus()
      if (compactMenu) compactMenu.open = false
    }
  }

  let leftWidth = $state(0)
  let catWidths = $state<number[]>([0, 0, 0, 0, 0])
  const menuKeys: Array<'file' | 'edit' | 'view' | 'navigate' | 'help'> = ['file', 'edit', 'view', 'navigate', 'help']
  const menuLabels: Record<'file' | 'edit' | 'view' | 'navigate' | 'help', string> = {
    file: 'File',
    edit: 'Edit',
    view: 'View',
    navigate: 'Navigate',
    help: 'Help',
  }

  let visibleMenuCount = $derived.by(() => {
    if (!leftWidth || catWidths.some((w) => !w)) return 5
    const toggleReserve = 40
    const overflowReserve = 28
    const gap = 2
    const safety = 4
    for (let count = 5; count >= 0; count--) {
      let needed = toggleReserve + safety
      if (count > 0) needed += gap
      for (let i = 0; i < count; i++) needed += Math.ceil(catWidths[i]) + (i > 0 ? gap : 0)
      if (count < 5) needed += gap + overflowReserve
      if (needed <= leftWidth) return count
    }
    return 0
  })
  let inlineMenus = $derived(menuKeys.slice(0, visibleMenuCount))
  let overflowMenus = $derived(menuKeys.slice(visibleMenuCount))
  let compact = $derived(visibleMenuCount === 0)

  let prevVisibleMenuCount: number | undefined
  $effect(() => {
    const next = visibleMenuCount
    const prev = prevVisibleMenuCount
    prevVisibleMenuCount = next
    if (prev === undefined || prev === next) return
    const openKey =
      fileMenuOpen ? 'file'
        : editMenuOpen ? 'edit'
          : viewMenuOpen ? 'view'
            : navigateMenuOpen ? 'navigate'
              : helpMenuOpen ? 'help'
                : null
    if (!openKey) return
    const idx = menuKeys.indexOf(openKey)
    const wasInline = idx < prev
    const isInline = idx < next
    if (wasInline === isInline) return
    closeAllMenus()
    if (compactMenu) compactMenu.open = false
    requestAnimationFrame(() => {
      if (!menuContainer) return
      if (isInline) {
        const inlineSummaries = menuContainer.querySelectorAll<HTMLElement>(
          ':scope > details.app-menu > summary, :scope > details.view-menu > summary',
        )
        inlineSummaries[idx]?.focus()
      } else {
        menuContainer.querySelector<HTMLElement>('.compact-menu > summary')?.focus()
      }
    })
  })

  function handleFlyoutKeydown(key: 'file' | 'edit' | 'view' | 'navigate' | 'help', event: KeyboardEvent) {
    const details = (event.currentTarget as HTMLElement).closest('details')
    if (!details) return
    const summary = details.querySelector<HTMLElement>(':scope > summary')
    if (event.key === 'ArrowRight' && event.target === summary && !details.open) {
      event.preventDefault()
      event.stopPropagation()
      closeAllMenus(key)
      details.open = true
      requestAnimationFrame(() => {
        details.querySelector<HTMLButtonElement>('.popup-menu button:not(:disabled)')?.focus()
      })
    } else if (event.key === 'ArrowLeft' && details.open) {
      event.preventDefault()
      event.stopPropagation()
      details.open = false
      summary?.focus()
    }
  }
</script>

<svelte:window onpointerdown={handleWindowPointerDown} onkeydown={handleWindowKeydown} />

{#snippet renderCategory(key: 'file' | 'edit' | 'view' | 'navigate' | 'help', isFlyout: boolean)}
  {#if key === 'file'}
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <details class="app-menu" class:flyout-menu={isFlyout} bind:open={fileMenuOpen} ontoggle={(e) => onMenuToggle('file', e)} onpointerenter={isFlyout ? (e) => { if (e.pointerType === 'mouse') openFlyout('file') } : (e) => handleTopMenuPointerEnter('file', e)} onpointerleave={isFlyout ? (e) => { if (e.pointerType === 'mouse') scheduleCloseFlyouts() } : undefined} onkeydown={isFlyout ? (e) => handleFlyoutKeydown('file', e) : undefined}>
      <summary class="menu-item" class:flyout-summary={isFlyout} onclick={isFlyout ? handleFlyoutSummaryClick : undefined}><span>File</span>{#if isFlyout}<Icon name="chevron-right" size={13} />{/if}</summary>
      <PopupMenu class={isFlyout ? 'app-menu-content flyout-panel' : 'app-menu-content'} label="File menu">
        <button
          class="popup-menu-item"
          disabled={!menuActions?.hasWorkspace || menuActions?.disabled || menuActions?.creating}
          onclick={() => runAction(menuActions?.onNewNote)}
        ><span>New note</span>{#if menuActions?.shortcuts.newNote}<span class="popup-menu-shortcut">{menuActions.shortcuts.newNote}</span>{/if}</button>
        <button
          class="popup-menu-item"
          disabled={!menuActions || menuActions.disabled}
          onclick={() => runAction(menuActions?.onAddWorkspace)}
        ><span>Add workspace...</span></button>
        <div class="popup-menu-divider"></div>
        <button
          class="popup-menu-item"
          disabled={!menuActions?.hasActiveTab || menuActions?.disabled}
          onclick={() => runAction(menuActions?.onSave)}
        ><span>Save</span>{#if menuActions?.shortcuts.save}<span class="popup-menu-shortcut">{menuActions.shortcuts.save}</span>{/if}</button>
        <button
          class="popup-menu-item"
          disabled={!menuActions?.hasActiveTab || menuActions?.disabled}
          onclick={() => runAction(menuActions?.onCloseTab)}
        ><span>Close tab</span>{#if menuActions?.shortcuts.closeTab}<span class="popup-menu-shortcut">{menuActions.shortcuts.closeTab}</span>{/if}</button>
        <div class="popup-menu-divider"></div>
        <button
          class="popup-menu-item"
          disabled={!menuActions?.hasActiveTab || menuActions?.disabled}
          onclick={() => runAction(menuActions?.onCompareSaved)}
        ><span>Compare with saved</span></button>
        <button
          class="popup-menu-item"
          disabled={!menuActions?.hasActiveTab || !menuActions?.canCompareWithDisk || menuActions?.disabled}
          onclick={() => runAction(menuActions?.onCompareDisk)}
        ><span>Compare with disk</span></button>
        <button
          class="popup-menu-item"
          disabled={!menuActions?.hasWorkspace || !menuActions?.hasActiveTab || menuActions?.disabled}
          onclick={() => runAction(menuActions?.onOpenLocalHistory)}
        ><span>Local History</span></button>
        <div class="popup-menu-divider"></div>
        <button
          class="popup-menu-item"
          disabled={!menuActions}
          onclick={() => runAction(menuActions?.onOpenSettings)}
        ><span>Settings...</span>{#if menuActions?.shortcuts.openSettings}<span class="popup-menu-shortcut">{menuActions.shortcuts.openSettings}</span>{/if}</button>
      </PopupMenu>
    </details>
  {:else if key === 'edit'}
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <details class="app-menu" class:flyout-menu={isFlyout} bind:open={editMenuOpen} ontoggle={(e) => onMenuToggle('edit', e)} onpointerenter={isFlyout ? (e) => { if (e.pointerType === 'mouse') openFlyout('edit') } : (e) => handleTopMenuPointerEnter('edit', e)} onpointerleave={isFlyout ? (e) => { if (e.pointerType === 'mouse') scheduleCloseFlyouts() } : undefined} onkeydown={isFlyout ? (e) => handleFlyoutKeydown('edit', e) : undefined}>
      <summary class="menu-item" class:flyout-summary={isFlyout} onclick={isFlyout ? handleFlyoutSummaryClick : undefined}><span>Edit</span>{#if isFlyout}<Icon name="chevron-right" size={13} />{/if}</summary>
      <PopupMenu class={isFlyout ? 'app-menu-content flyout-panel' : 'app-menu-content'} label="Edit menu">
        <button
          class="popup-menu-item"
          disabled={!menuActions?.hasActiveTab || menuActions?.disabled}
          onclick={() => runAction(menuActions?.onFindInFile)}
        ><span>Find in file</span><span class="popup-menu-shortcut">Ctrl+F</span></button>
        <button
          class="popup-menu-item"
          disabled={!menuActions?.hasWorkspace || menuActions?.disabled}
          onclick={() => runAction(menuActions?.onSearchContent)}
        ><span>Search in files</span>{#if menuActions?.shortcuts.contentSearch}<span class="popup-menu-shortcut">{menuActions.shortcuts.contentSearch}</span>{/if}</button>
        <button
          class="popup-menu-item"
          disabled={!menuActions?.hasWorkspace || menuActions?.disabled}
          onclick={() => runAction(menuActions?.onReplaceContent)}
        ><span>Find and replace</span>{#if menuActions?.shortcuts.contentReplace}<span class="popup-menu-shortcut">{menuActions.shortcuts.contentReplace}</span>{/if}</button>
        <div class="popup-menu-divider"></div>
        <button
          class="popup-menu-item"
          disabled={!menuActions?.hasWorkspace || !menuActions?.isMarkdown || menuActions?.disabled}
          onclick={() => runAction(menuActions?.onInsertTemplate)}
        ><span>Insert template</span>{#if menuActions?.shortcuts.insertTemplate}<span class="popup-menu-shortcut">{menuActions.shortcuts.insertTemplate}</span>{/if}</button>
        <button
          class="popup-menu-item"
          disabled={!menuActions?.hasWorkspace || !menuActions?.isMarkdown || menuActions?.disabled}
          onclick={() => runAction(menuActions?.onInsertDate)}
        ><span>Insert current date</span>{#if menuActions?.shortcuts.insertDate}<span class="popup-menu-shortcut">{menuActions.shortcuts.insertDate}</span>{/if}</button>
        <button
          class="popup-menu-item"
          disabled={!menuActions?.hasWorkspace || !menuActions?.isMarkdown || menuActions?.disabled}
          onclick={() => runAction(menuActions?.onInsertTime)}
        ><span>Insert current time</span>{#if menuActions?.shortcuts.insertTime}<span class="popup-menu-shortcut">{menuActions.shortcuts.insertTime}</span>{/if}</button>
      </PopupMenu>
    </details>
  {:else if key === 'view'}
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <details class="view-menu" class:flyout-menu={isFlyout} bind:open={viewMenuOpen} ontoggle={(e) => onMenuToggle('view', e)} onpointerenter={isFlyout ? (e) => { if (e.pointerType === 'mouse') openFlyout('view') } : (e) => handleTopMenuPointerEnter('view', e)} onpointerleave={isFlyout ? (e) => { if (e.pointerType === 'mouse') scheduleCloseFlyouts() } : undefined} onkeydown={isFlyout ? (e) => handleFlyoutKeydown('view', e) : undefined}>
      <summary class="menu-item" class:flyout-summary={isFlyout} onclick={isFlyout ? handleFlyoutSummaryClick : undefined}><span>View</span>{#if isFlyout}<Icon name="chevron-right" size={13} />{/if}</summary>
      <PopupMenu class={isFlyout ? 'view-menu-content flyout-panel' : 'view-menu-content'} label="View options">
        <button
          class="popup-menu-item"
          disabled={!activeViewSettings}
          aria-pressed={activeViewSettings?.lineNumbers ?? false}
          onclick={() => toggleSetting('lineNumbers')}
        >Line numbers{#if activeViewSettings?.lineNumbers}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}</button>
        <button
          class="popup-menu-item"
          disabled={!activeViewSettings}
          aria-pressed={activeViewSettings?.wordWrap ?? false}
          onclick={() => toggleSetting('wordWrap')}
        >Word wrap{#if activeViewSettings?.wordWrap}<span class="popup-menu-mark"><Icon name="check" size={14} /></span>{/if}</button>
        {#if menuActions}
          <div class="popup-menu-divider"></div>
          <button
            class="popup-menu-item"
            disabled={!menuActions.isMarkdown || menuActions.disabled}
            onclick={() => runAction(menuActions.onToggleSourceLive)}
          ><span>Toggle Source / Live</span>{#if menuActions.shortcuts.toggleSourceLive}<span class="popup-menu-shortcut">{menuActions.shortcuts.toggleSourceLive}</span>{/if}</button>
          <button
            class="popup-menu-item"
            disabled={!menuActions.isMarkdown || menuActions.disabled}
            onclick={() => runAction(menuActions.onToggleReadMode)}
          ><span>Toggle Read mode</span>{#if menuActions.shortcuts.toggleReadMode}<span class="popup-menu-shortcut">{menuActions.shortcuts.toggleReadMode}</span>{/if}</button>
          <button
            class="popup-menu-item"
            disabled={!menuActions.hasWorkspace}
            onclick={() => runAction(menuActions.onToggleGraph)}
          ><span>Graph view</span></button>
          <button
            class="popup-menu-item"
            onclick={() => runAction(onToggleFilePanel)}
          ><span>Toggle Left sidebar</span>{#if menuActions.shortcuts.toggleFilesPanel}<span class="popup-menu-shortcut">{menuActions.shortcuts.toggleFilesPanel}</span>{/if}</button>
          <button
            class="popup-menu-item"
            onclick={() => runAction(onToggleOutlinePanel)}
          ><span>Toggle Right sidebar</span>{#if menuActions.shortcuts.toggleOutlinePanel}<span class="popup-menu-shortcut">{menuActions.shortcuts.toggleOutlinePanel}</span>{/if}</button>
          <button
            class="popup-menu-item"
            onclick={() => runAction(menuActions.onResetInspectorLayout)}
          ><span>Reset inspector layout</span></button>
        {/if}
        <div class="popup-menu-divider"></div>
        <button
          class="popup-menu-item"
          disabled={zoomPercent >= 200}
          onclick={() => onZoomIn?.()}
        ><span>Zoom in</span><span class="popup-menu-shortcut">Ctrl++</span></button>
        <button
          class="popup-menu-item"
          disabled={zoomPercent <= 80}
          onclick={() => onZoomOut?.()}
        ><span>Zoom out</span><span class="popup-menu-shortcut">Ctrl+-</span></button>
        <button
          class="popup-menu-item"
          disabled={zoomPercent === 100}
          onclick={() => onResetZoom?.()}
        ><span>Reset zoom ({zoomPercent}%)</span><span class="popup-menu-shortcut">Ctrl+0</span></button>
      </PopupMenu>
    </details>
  {:else if key === 'navigate'}
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <details class="app-menu" class:flyout-menu={isFlyout} bind:open={navigateMenuOpen} ontoggle={(e) => onMenuToggle('navigate', e)} onpointerenter={isFlyout ? (e) => { if (e.pointerType === 'mouse') openFlyout('navigate') } : (e) => handleTopMenuPointerEnter('navigate', e)} onpointerleave={isFlyout ? (e) => { if (e.pointerType === 'mouse') scheduleCloseFlyouts() } : undefined} onkeydown={isFlyout ? (e) => handleFlyoutKeydown('navigate', e) : undefined}>
      <summary class="menu-item" class:flyout-summary={isFlyout} onclick={isFlyout ? handleFlyoutSummaryClick : undefined}><span>Navigate</span>{#if isFlyout}<Icon name="chevron-right" size={13} />{/if}</summary>
      <PopupMenu class={isFlyout ? 'app-menu-content flyout-panel' : 'app-menu-content'} label="Navigate menu">
        <button
          class="popup-menu-item"
          disabled={!menuActions?.canGoBack || menuActions?.disabled}
          onclick={() => runAction(menuActions?.onNavigateBack)}
        ><span>Back</span>{#if menuActions?.shortcuts.navigateBack}<span class="popup-menu-shortcut">{menuActions.shortcuts.navigateBack}</span>{/if}</button>
        <button
          class="popup-menu-item"
          disabled={!menuActions?.canGoForward || menuActions?.disabled}
          onclick={() => runAction(menuActions?.onNavigateForward)}
        ><span>Forward</span>{#if menuActions?.shortcuts.navigateForward}<span class="popup-menu-shortcut">{menuActions.shortcuts.navigateForward}</span>{/if}</button>
        <div class="popup-menu-divider"></div>
        <button
          class="popup-menu-item"
          disabled={!menuActions?.hasWorkspace || menuActions?.disabled}
          onclick={() => runAction(menuActions?.onQuickSearch)}
        ><span>Quick search files</span>{#if menuActions?.shortcuts.search}<span class="popup-menu-shortcut">{menuActions.shortcuts.search}</span>{/if}</button>
        <button
          class="popup-menu-item"
          disabled={!menuActions || menuActions.disabled}
          onclick={() => runAction(menuActions?.onCommandPalette)}
        ><span>Command palette</span>{#if menuActions?.shortcuts.commandPalette}<span class="popup-menu-shortcut">{menuActions.shortcuts.commandPalette}</span>{/if}</button>
      </PopupMenu>
    </details>
  {:else}
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
    <details class="app-menu" class:flyout-menu={isFlyout} bind:open={helpMenuOpen} ontoggle={(e) => onMenuToggle('help', e)} onpointerenter={isFlyout ? (e) => { if (e.pointerType === 'mouse') openFlyout('help') } : (e) => handleTopMenuPointerEnter('help', e)} onpointerleave={isFlyout ? (e) => { if (e.pointerType === 'mouse') scheduleCloseFlyouts() } : undefined} onkeydown={isFlyout ? (e) => handleFlyoutKeydown('help', e) : undefined}>
      <summary class="menu-item" class:flyout-summary={isFlyout} onclick={isFlyout ? handleFlyoutSummaryClick : undefined}><span>Help</span>{#if isFlyout}<Icon name="chevron-right" size={13} />{/if}</summary>
      <PopupMenu class={isFlyout ? 'app-menu-content flyout-panel' : 'app-menu-content'} label="Help menu">
        <button
          class="popup-menu-item"
          disabled={!menuActions}
          onclick={() => runAction(menuActions?.onCommandPalette)}
        ><span>Command palette</span>{#if menuActions?.shortcuts.commandPalette}<span class="popup-menu-shortcut">{menuActions.shortcuts.commandPalette}</span>{/if}</button>
        <button
          class="popup-menu-item"
          disabled={!menuActions}
          onclick={() => runAction(menuActions?.onOpenSettings)}
        ><span>Settings &amp; shortcuts</span>{#if menuActions?.shortcuts.openSettings}<span class="popup-menu-shortcut">{menuActions.shortcuts.openSettings}</span>{/if}</button>
        <div class="popup-menu-divider"></div>
        <button
          class="popup-menu-item"
          disabled={!menuActions?.onOpenAbout}
          onclick={() => runAction(menuActions?.onOpenAbout)}
        ><span>About Pynepad</span></button>
      </PopupMenu>
    </details>
  {/if}
{/snippet}

<header class="top-bar" class:compact aria-label="Application menu" {inert}>
  <div class="top-bar-left menu-items" aria-label="Menus" bind:this={menuContainer} bind:clientWidth={leftWidth}>
    <button
      class="menu-sidebar-toggle"
      onclick={onToggleFilePanel}
      aria-label="Toggle left sidebar"
      aria-pressed={filePanelOpen}
      title="Toggle left sidebar"
    ><Icon name={filePanelOpen ? 'panel-left' : 'panel-left-closed'} /></button>
    <div class="menu-probe" aria-hidden="true">
      {#each menuKeys as key, idx (key)}<span class="menu-item" bind:offsetWidth={catWidths[idx]}>{menuLabels[key]}</span>{/each}
    </div>
    {#each inlineMenus as key (key)}
      {@render renderCategory(key, false)}
    {/each}
    {#if overflowMenus.length > 0}
      <details bind:this={compactMenu} class="compact-menu" ontoggle={(e) => { if (!(e.currentTarget as HTMLDetailsElement).open) closeAllMenus() }}>
        <summary class="menu-sidebar-toggle menu-overflow-toggle" aria-label="Main menu" title="More menus">
          {#if visibleMenuCount === 0}
            <svg viewBox="0 0 18 18" aria-hidden="true"><path stroke="currentColor" d="M2 4h14M2 9h14M2 14h14" /></svg>
          {:else}
            <Icon name="ellipsis" size={16} />
          {/if}
        </summary>
        <PopupMenu label="Main menu" class="compact-menu-content">
          {#each overflowMenus as key (key)}
            {@render renderCategory(key, true)}
          {/each}
        </PopupMenu>
      </details>
    {/if}
  </div>
  <div class="top-bar-center">
    <div class="top-bar-nav-buttons" aria-label="Navigation history">
      <button
        type="button"
        class="icon-button top-bar-nav-btn"
        onclick={() => menuActions?.onNavigateBack()}
        disabled={!menuActions?.canGoBack || menuActions?.disabled}
        aria-label="Navigate back"
        title="Navigate back"
      ><Icon name="arrow-left" size={14} /></button>
      <button
        type="button"
        class="icon-button top-bar-nav-btn"
        onclick={() => menuActions?.onNavigateForward()}
        disabled={!menuActions?.canGoForward || menuActions?.disabled}
        aria-label="Navigate forward"
        title="Navigate forward"
      ><Icon name="arrow-right" size={14} /></button>
    </div>
    {@render center?.()}
  </div>
  <div class="top-bar-right">
    <button
      class="menu-sidebar-toggle menu-sidebar-toggle-right"
      onclick={onToggleOutlinePanel}
      disabled={activeDocumentKind !== 'markdown'}
      aria-label="Toggle right sidebar"
      aria-pressed={outlineOpen}
      title="Toggle right sidebar"
    ><Icon name={outlineOpen ? 'panel-right' : 'panel-right-closed'} /></button>
  </div>
</header>
