import { tick } from 'svelte'
import type { InspectorDropPosition, InspectorPanelId } from './inspectorSlots'

export type DockTarget = { id: string; position: InspectorDropPosition; index?: number }
const easing = 'cubic-bezier(.18,.76,.2,1)'

// Hit-test the original layout throughout a gesture. Moving previews must not
// change their own targets or trigger WebGL canvas resizes.
export function startDockDrag(
  down: PointerEvent, stack: HTMLElement, panel: InspectorPanelId, label: string,
  commit: (target: DockTarget) => void,
) {
  const button = down.currentTarget as HTMLElement
  const origin = button.getBoundingClientRect()
  const bounds = stack.getBoundingClientRect()
  const panes = Array.from(stack.querySelectorAll<HTMLElement>('.inspector-slot'), el => ({
    el, id: el.dataset.slotId!, rect: el.getBoundingClientRect(),
    header: el.querySelector('.outline-header')!.getBoundingClientRect(),
    tabs: Array.from(el.querySelectorAll<HTMLElement>('[data-dock-tab]'), tab => ({
      el: tab, rect: tab.getBoundingClientRect(),
    })),
  }))
  const source = panes.find(p => p.el.contains(button))!
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
  const ghost = document.createElement('div')
  ghost.className = 'inspector-drag-tab'
  ghost.textContent = label
  ghost.setAttribute('aria-hidden', 'true')
  ghost.style.fontSize = getComputedStyle(button).fontSize
  const overlay = document.createElement('div')
  overlay.className = 'inspector-drop-overlay'
  overlay.setAttribute('aria-hidden', 'true')
  const events = new AbortController()
  const opts = { signal: events.signal, capture: true }
  let pending: DockTarget | null = null
  let timer: number | undefined
  let active = false
  let width = 0
  let cleanupFlight: (() => void) | undefined

  function locate(x: number, y: number): DockTarget | null {
    if (x < bounds.left || x > bounds.right || y < bounds.top || y > bounds.bottom) return null
    const pane = panes.find(p => y >= p.rect.top - 2 && y <= p.rect.bottom + 2)
    if (!pane) return null
    const { id, rect, tabs } = pane
    if (pane.el.classList.contains('collapsed')) {
      return pane === source ? null : { id, position: 'center' }
    }
    if (y >= rect.top && y <= pane.header.bottom) {
      const index = tabs.filter(t => t.el !== button && x > t.rect.left + t.rect.width / 2).length
      if (pane === source && tabs[index]?.el === button) return null
      return { id, position: 'center', index }
    }
    const fraction = (y - rect.top) / rect.height
    const position = fraction < .28 ? 'top' : fraction > .72 ? 'bottom' : 'center'
    if (pane === source && (position === 'center' || tabs.length === 1)) return null
    if (position !== 'center' && source.tabs.length === 1 &&
      panes.indexOf(source) === panes.indexOf(pane) + (position === 'top' ? -1 : 1)) return null
    return { id, position }
  }

  function clearPreview() {
    for (const p of panes) {
      p.el.classList.remove('receiving-tab')
      p.el.style.removeProperty('translate')
      p.el.style.removeProperty('clip-path')
      p.el.style.removeProperty('opacity')
      for (const t of p.tabs) t.el.style.removeProperty('translate')
    }
    button.classList.remove('inserting')
  }

  function show(target: DockTarget | null) {
    clearPreview()
    if (!target) { overlay.remove(); return }
    const pane = panes.find(p => p.id === target.id)!
    const { position, index } = target
    let { top, left, height, width: w } = pane.rect
    if (index !== undefined) {
      const others = pane.tabs.filter(t => t.el !== button)
      const gap = parseFloat(getComputedStyle(pane.tabs[0].el.parentElement!).columnGap) || 4
      let lineX: number
      if (others.length === 0) {
        lineX = pane.tabs[0].rect.left - Math.min(3, gap / 2 + 1)
      } else if (index <= 0) {
        lineX = others[0].rect.left - Math.min(3, gap / 2 + 1)
      } else if (index >= others.length) {
        lineX = others[others.length - 1].rect.right + Math.min(3, gap / 2 + 1)
      } else {
        lineX = (others[index - 1].rect.right + others[index].rect.left) / 2
      }
      left = Math.max(bounds.left + 4, Math.min(lineX, bounds.right - 4))
      top = pane.header.top
      height = pane.header.height
      overlay.dataset.position = 'insert'
      Object.assign(overlay.style, {
        top: top - bounds.top + 'px',
        left: left - bounds.left - 1 + 'px',
        width: '2px',
        height: height + 'px',
      })
      if (!overlay.isConnected) {
        stack.append(overlay)
        if (!reduced) overlay.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 120 })
      }
      return
    } else if (position !== 'center') {
      if (source.tabs.length === 1) {
        // Moving a whole pane preserves its height.
        const from = panes.indexOf(source), to = panes.indexOf(pane)
        const shift = from < to ? -1 : 1
        top = (position === 'top' ? pane.rect.top : pane.rect.bottom + 4)
          - (from < to ? source.rect.height + 4 : 0)
        height = source.rect.height
        source.el.style.opacity = '0'
        for (const [i, p] of panes.entries()) {
          if (i === from) continue
          const moves = from < to ? i > from && i <= to - Number(position === 'top')
            : i < from && i >= to + Number(position === 'bottom')
          if (moves) p.el.style.translate = '0 ' + shift * (height + 4) + 'px'
        }
      } else {
        height = (height - 4) * .45
        const cut = height + 4
        pane.el.style.clipPath = 'inset(0 0 ' + cut + 'px 0 round var(--radius-panel))'
        if (position === 'top') pane.el.style.translate = '0 ' + cut + 'px'
        else top = pane.rect.bottom - height
      }
    }
    overlay.dataset.position = index === undefined ? position : 'insert'
    Object.assign(overlay.style, {
      top: top - bounds.top + 3 + 'px', left: left - bounds.left + 3 + 'px',
      width: Math.max(0, w - 6) + 'px', height: Math.max(0, height - 6) + 'px',
    })
    if (!overlay.isConnected) {
      stack.append(overlay)
      if (!reduced) overlay.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 150 })
    }
  }

  function move(event: PointerEvent) {
    if (event.pointerId !== down.pointerId) return
    const { clientX: x, clientY: y } = event
    if (!active) {
      if (Math.hypot(x - down.clientX, y - down.clientY) < 5) return
      active = true
      stack.setPointerCapture(event.pointerId)
      stack.classList.add('dock-dragging')
      button.classList.add('is-dragging')
      document.body.append(ghost)
      width = ghost.offsetWidth
      if (!reduced) ghost.animate([{ opacity: .5, translate: '0 3px' }, { opacity: 1, translate: '0 0' }], { duration: 95, easing })
    }
    const left = x - (down.clientX - origin.left) / origin.width * width
    const top = y - (down.clientY - origin.top) / origin.height * 30
    ghost.style.transform = 'translate(' + Math.max(0, Math.min(innerWidth - width, left)) + 'px,' + Math.max(0, Math.min(innerHeight - 30, top)) + 'px)'
    const target = locate(x, y)
    if (pending?.id === target?.id && pending?.position === target?.position && pending?.index === target?.index) return
    pending = target
    clearTimeout(timer)
    if (target && target.position !== 'center') timer = window.setTimeout(() => show(target), 110)
    else show(target)
  }

  async function finish(apply: boolean) {
    if (events.signal.aborted) return
    events.abort()
    clearTimeout(timer)
    if (!active) return
    if (stack.hasPointerCapture(down.pointerId)) stack.releasePointerCapture(down.pointerId)
    const target = apply ? pending : null
    if (target || reduced) stack.classList.remove('dock-dragging')
    clearPreview()
    overlay.remove()
    button.classList.remove('is-dragging')
    if (target) commit(target)
    await tick()
    const dest = stack.querySelector<HTMLElement>('[data-dock-tab="' + panel + '"]')
    if (target && dest) {
      const strip = dest.closest<HTMLElement>('.dock-tab-strip')
      if (strip) {
        const box = dest.getBoundingClientRect()
        const visible = strip.getBoundingClientRect()
        strip.scrollLeft += Math.min(0, box.left - visible.left) + Math.max(0, box.right - visible.right)
      }
    }
    if (!reduced && dest?.isConnected) {
      const end = target ? dest.getBoundingClientRect() : origin
      const duration = target ? 165 : 185
      const transform = 'translate(' + end.left + 'px,' + (end.top + (end.height - 30) / 2) + 'px)'
      const flight = ghost.animate([{}, { transform, width: end.width + 'px', paddingInline: '0px',
        background: 'transparent', boxShadow: 'none', color: getComputedStyle(dest).color }],
        { duration, easing, fill: 'forwards' })
      const reveal = dest.animate([{ opacity: 0 }, { opacity: 0, offset: .9 }, { opacity: 1 }], { duration, easing })
      cleanupFlight = () => { flight.cancel(); reveal.cancel(); ghost.remove(); stack.classList.remove('dock-dragging') }
      await flight.finished.catch(() => {})
      if (!cleanupFlight) return
      cleanupFlight = undefined
    }
    ghost.remove()
    if (!target && !stack.hasPointerCapture(down.pointerId)) stack.classList.remove('dock-dragging')
  }

  const cancel = () => { void finish(false) }
  window.addEventListener('pointermove', move, opts)
  window.addEventListener('pointerup', e => {
    if (e.pointerId !== down.pointerId) return
    if (active) move(e)
    void finish(true)
  }, opts)
  window.addEventListener('pointercancel', e => { if (e.pointerId === down.pointerId) cancel() }, opts)
  stack.addEventListener('lostpointercapture', e => { if (e.target === stack && e.pointerId === down.pointerId) cancel() }, opts)
  window.addEventListener('keydown', e => {
    if (e.key === 'Escape' && active) { e.preventDefault(); e.stopPropagation(); cancel() }
  }, opts)
  window.addEventListener('blur', cancel, { signal: events.signal })
  window.addEventListener('resize', cancel, opts)
  return () => {
    cancel()
    cleanupFlight?.()
    cleanupFlight = undefined
  }
}
