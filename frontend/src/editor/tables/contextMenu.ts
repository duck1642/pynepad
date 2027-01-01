import type { EditorView } from '@codemirror/view'

const activeTableMenus = new WeakMap<HTMLElement, () => void>()
let dismissActiveTableMenu: (() => void) | null = null

export function dismissTableMenu(block: HTMLElement): void {
  activeTableMenus.get(block)?.()
}

export interface OpenTableContextMenuOptions {
  block: HTMLElement
  view: EditorView
  event: MouseEvent
  isHeader: boolean
  canDeleteColumn: boolean
  onDeleteRow: () => void
  onDeleteColumn: () => void
}

export function openTableContextMenu(options: OpenTableContextMenuOptions): void {
  const { block, view, event, isHeader, canDeleteColumn, onDeleteRow, onDeleteColumn } = options
  if (view.state.readOnly) return
  event.preventDefault()
  event.stopPropagation()
  dismissActiveTableMenu?.()

  const menu = document.createElement('div')
  menu.className = 'cm-lp-table-menu'
  menu.setAttribute('role', 'menu')
  menu.tabIndex = -1
  let closed = false

  const getEnabledItems = () =>
    Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'))

  const close = () => {
    if (closed) return
    closed = true
    document.removeEventListener('pointerdown', onOutsidePointerDown, true)
    document.removeEventListener('contextmenu', onOutsideContextMenu, true)
    document.removeEventListener('keydown', onKeyDown, true)
    window.removeEventListener('blur', close)
    window.removeEventListener('scroll', close, true)
    window.removeEventListener('resize', close)
    menu.remove()
    if (dismissActiveTableMenu === close) dismissActiveTableMenu = null
    if (activeTableMenus.get(block) === close) activeTableMenus.delete(block)
  }

  const onOutsidePointerDown = (pointerEvent: PointerEvent) => {
    if (pointerEvent.target instanceof Node && menu.contains(pointerEvent.target)) return
    close()
  }

  const onOutsideContextMenu = (ctxEvent: MouseEvent) => {
    if (ctxEvent.target instanceof Node && menu.contains(ctxEvent.target)) return
    close()
  }

  const onKeyDown = (keyEvent: KeyboardEvent) => {
    if (keyEvent.key === 'Escape') {
      keyEvent.preventDefault()
      keyEvent.stopPropagation()
      close()
      return
    }
    if (
      keyEvent.key === 'ArrowDown'
      || keyEvent.key === 'ArrowUp'
      || keyEvent.key === 'Home'
      || keyEvent.key === 'End'
    ) {
      keyEvent.preventDefault()
      keyEvent.stopPropagation()
      const items = getEnabledItems()
      if (items.length === 0) return
      const activeIdx = items.indexOf(document.activeElement as HTMLButtonElement)
      if (keyEvent.key === 'Home') {
        items[0].focus()
      } else if (keyEvent.key === 'End') {
        items[items.length - 1].focus()
      } else if (keyEvent.key === 'ArrowDown') {
        items[activeIdx === -1 ? 0 : (activeIdx + 1) % items.length].focus()
      } else {
        items[activeIdx === -1 ? items.length - 1 : (activeIdx - 1 + items.length) % items.length].focus()
      }
    }
  }

  const addMenuItem = (label: string, disabled: boolean, onAction: () => void, danger = false) => {
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.className = danger ? 'cm-lp-table-menu-item danger' : 'cm-lp-table-menu-item'
    btn.setAttribute('role', 'menuitem')
    btn.textContent = label
    btn.disabled = disabled
    btn.addEventListener('mousedown', (mouseEvent) => {
      mouseEvent.preventDefault()
      mouseEvent.stopPropagation()
    })
    btn.addEventListener('click', (clickEvent) => {
      clickEvent.preventDefault()
      clickEvent.stopPropagation()
      if (disabled) return
      close()
      if (!block.isConnected || view.state.readOnly) return
      onAction()
      view.focus()
    })
    menu.appendChild(btn)
  }

  if (!isHeader) {
    addMenuItem('Delete row', false, onDeleteRow, true)
  }
  addMenuItem('Delete column', !canDeleteColumn, onDeleteColumn, true)

  menu.style.left = `${event.clientX}px`
  menu.style.top = `${event.clientY}px`
  document.body.appendChild(menu)
  const rect = menu.getBoundingClientRect()
  const maxLeft = Math.max(8, window.innerWidth - rect.width - 8)
  const maxTop = Math.max(8, window.innerHeight - rect.height - 8)
  menu.style.left = `${Math.max(8, Math.min(event.clientX, maxLeft))}px`
  menu.style.top = `${Math.max(8, Math.min(event.clientY, maxTop))}px`

  document.addEventListener('pointerdown', onOutsidePointerDown, true)
  document.addEventListener('contextmenu', onOutsideContextMenu, true)
  document.addEventListener('keydown', onKeyDown, true)
  window.addEventListener('blur', close)
  window.addEventListener('scroll', close, true)
  window.addEventListener('resize', close)
  dismissActiveTableMenu = close
  activeTableMenus.set(block, close)
  const firstEnabled = getEnabledItems()[0]
  if (firstEnabled) firstEnabled.focus()
  else menu.focus()
}
