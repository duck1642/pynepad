<script lang="ts">
  import type { Snippet } from 'svelte'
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
    onFindInFile: () => void
    onSearchContent: () => void
    onReplaceContent: () => void
    onInsertTemplate: () => void
    onInsertDate: () => void
    onInsertTime: () => void
    onToggleReadMode: () => void
    onToggleSourceLive: () => void
    onToggleGraph: () => void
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

  let barWidth = $state(0)
  let menuWidth = $state(0)
  // Reserve the centered search field, both margins and the panel toggles.
  let compact = $derived(barWidth < 560 + 2 * (menuWidth + 90))
</script>

<svelte:window onpointerdown={handleWindowPointerDown} onkeydown={handleWindowKeydown} />

{#snippet menus()}
    <details class="app-menu" bind:open={fileMenuOpen} ontoggle={(e) => onMenuToggle('file', e)}>
      <summary class="menu-item">File</summary>
      <PopupMenu class="app-menu-content" label="File menu">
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
    <details class="app-menu" bind:open={editMenuOpen} ontoggle={(e) => onMenuToggle('edit', e)}>
      <summary class="menu-item">Edit</summary>
      <PopupMenu class="app-menu-content" label="Edit menu">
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
    <details class="view-menu" bind:open={viewMenuOpen} ontoggle={(e) => onMenuToggle('view', e)}>
      <summary class="menu-item">View</summary>
      <PopupMenu class="view-menu-content" label="View options">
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
          ><span>Toggle Files panel</span>{#if menuActions.shortcuts.toggleFilesPanel}<span class="popup-menu-shortcut">{menuActions.shortcuts.toggleFilesPanel}</span>{/if}</button>
          <button
            class="popup-menu-item"
            onclick={() => runAction(onToggleOutlinePanel)}
          ><span>Toggle Contents panel</span>{#if menuActions.shortcuts.toggleOutlinePanel}<span class="popup-menu-shortcut">{menuActions.shortcuts.toggleOutlinePanel}</span>{/if}</button>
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
    <details class="app-menu" bind:open={navigateMenuOpen} ontoggle={(e) => onMenuToggle('navigate', e)}>
      <summary class="menu-item">Navigate</summary>
      <PopupMenu class="app-menu-content" label="Navigate menu">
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
    <details class="app-menu" bind:open={helpMenuOpen} ontoggle={(e) => onMenuToggle('help', e)}>
      <summary class="menu-item">Help</summary>
      <PopupMenu class="app-menu-content" label="Help menu">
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
      </PopupMenu>
    </details>
{/snippet}

<header bind:clientWidth={barWidth} class="top-bar" class:compact aria-label="Application menu" {inert}>
  <div class="top-bar-left menu-items" aria-label="Menus" bind:this={menuContainer}>
    <button
      class="menu-sidebar-toggle"
      onclick={onToggleFilePanel}
      aria-label="Toggle files panel"
      aria-pressed={filePanelOpen}
      title="Toggle files panel"
    ><Icon name={filePanelOpen ? 'panel-left' : 'panel-left-closed'} /></button>
    <div class="menu-probe" aria-hidden="true" bind:offsetWidth={menuWidth}>
      {#each ['File', 'Edit', 'View', 'Navigate', 'Help'] as label}<span class="menu-item">{label}</span>{/each}
    </div>
    {#if compact}
      <details bind:this={compactMenu} class="compact-menu">
        <summary class="menu-sidebar-toggle" aria-label="Main menu">
          <svg viewBox="0 0 18 18" aria-hidden="true"><path stroke="currentColor" d="M2 4h14M2 9h14M2 14h14" /></svg>
        </summary>
        <PopupMenu label="Main menu" class="compact-menu-content">
          {@render menus()}
        </PopupMenu>
      </details>
    {:else}
      {@render menus()}
    {/if}
  </div>
  <div class="top-bar-center">
    {@render center?.()}
  </div>
  <div class="top-bar-right">
    <button
      class="menu-sidebar-toggle menu-sidebar-toggle-right"
      onclick={onToggleOutlinePanel}
      disabled={activeDocumentKind !== 'markdown'}
      aria-label="Toggle contents panel"
      aria-pressed={outlineOpen}
      title="Toggle contents panel"
    ><Icon name={outlineOpen ? 'panel-right' : 'panel-right-closed'} /></button>
  </div>
</header>
