export const TAB_DRAG_MIME = 'application/x-pynepad-tab'

let draggingTabKey = $state<string | null>(null)

export function getDraggingTabKey(): string | null {
  return draggingTabKey
}

export function setDraggingTabKey(key: string | null): void {
  draggingTabKey = key
}
