import { syntaxTree } from '@codemirror/language'
import { isolateHistory } from '@codemirror/commands'
import { EditorSelection } from '@codemirror/state'
import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view'
import { icons } from '../components/icons'
import { findFrontmatterBounds } from './frontmatter'
import {
  DEFAULT_HIGHLIGHT_COLORS,
  buildHighlightColorMap,
  parseHighlightBody,
  type HighlightColor,
} from './highlightSyntax'
import { insertLink, wrapSelection } from './markdownEditor'

export type SelectionToolbarOptions = { mode: 'off' | 'auto' | 'context'; delay: number }

function svgIcon(name: keyof typeof icons, extraClass = ''): string {
  const cls = extraClass ? ` class="${extraClass}"` : ''
  return `<svg${cls} viewBox="0 0 24 24" aria-hidden="true">${icons[name]}</svg>`
}

/** Keep toolbar actions on the same CodeMirror document and selection. */
export function selectionToolbarExtension(
  options: () => SelectionToolbarOptions,
  getHighlightColors: () => HighlightColor[] = () => DEFAULT_HIGHLIGHT_COLORS,
) {
  return ViewPlugin.fromClass(class {
    private toolbar: HTMLDivElement | null = null
    private colorsPopover: HTMLDivElement | null = null
    private highlightButton: HTMLButtonElement | null = null
    private timer: ReturnType<typeof setTimeout> | undefined
    private dismissed = false
    private selecting = false
    private mouseSelection = false
    private reposition?: () => void
    private outside = (event: PointerEvent) => {
      if (this.toolbar && !this.toolbar.contains(event.target as Node)) this.hide()
    }
    private closeOnScroll = (event: Event) => {
      if (event.target instanceof Node && this.toolbar?.contains(event.target)) return
      this.hide()
    }
    private releaseSelection = () => {
      if (!this.selecting) return
      this.selecting = false
      if (options().mode === 'auto' && this.editorHasFocus()) this.schedule()
    }
    private editorHasFocus(): boolean {
      return this.view.hasFocus || this.view.contentDOM.contains(document.activeElement)
    }
    private editorKeyDown = (event: KeyboardEvent) => {
      this.mouseSelection = false
      if (event.key === 'Escape' && this.handleEscape()) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    constructor(private view: EditorView) {
      document.addEventListener('pointerdown', this.outside, true)
      document.addEventListener('mouseup', this.releaseSelection)
      document.addEventListener('pointerup', this.releaseSelection)
      document.addEventListener('pointercancel', this.releaseSelection)
      window.addEventListener('blur', this.releaseSelection)
      window.addEventListener('scroll', this.closeOnScroll, true)
      window.addEventListener('resize', this.closeOnScroll)
      this.view.contentDOM.addEventListener('keydown', this.editorKeyDown, true)
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.selectionSet) {
        this.hide()
        this.dismissed = false
        if (options().mode === 'auto' && !this.selecting) this.schedule()
      } else if (options().mode !== 'auto') {
        if (this.timer !== undefined) {
          clearTimeout(this.timer)
          this.timer = undefined
        }
        if (this.toolbar && options().mode === 'off') this.hide()
      }
    }
    private eligible(): boolean {
      const { state } = this.view
      const selection = state.selection.main
      if (state.readOnly || state.selection.ranges.length !== 1 || selection.empty) return false
      if (state.doc.lineAt(selection.from).number !== state.doc.lineAt(selection.to).number) return false
      const firstLine = state.doc.line(1).text.replace(/^\uFEFF/, '')
      const fm = /^---[ \t]*$/.test(firstLine) ? findFrontmatterBounds(state.doc.toString()) : null
      if (fm && selection.from < fm.blockTo) return false
      const tree = syntaxTree(state)
      const findAncestor = (pos: number, side: -1 | 1, names: readonly string[]) => {
        for (let node = tree.resolveInner(pos, side); node; node = node.parent!) {
          if (names.includes(node.name)) return node
          if (!node.parent) break
        }
        return null
      }
      // Block-level code regions are never eligible for inline formatting.
      if (
        findAncestor(selection.from, 1, ['FencedCode', 'CodeBlock'])
        || findAncestor(selection.to, -1, ['FencedCode', 'CodeBlock'])
      ) return false
      // Exclude InlineCode/Image only when the entire selection stays inside the same node,
      // so selections spanning inline code or touching its boundary remain eligible.
      const containedExcluded = ['InlineCode', 'Image'] as const
      const startNode = findAncestor(selection.from, 1, containedExcluded)
      if (startNode && startNode.from <= selection.from && startNode.to >= selection.to) return false
      const endNode = findAncestor(selection.to, -1, containedExcluded)
      if (endNode && endNode.from <= selection.from && endNode.to >= selection.to) return false
      return true
    }
    private schedule() {
      clearTimeout(this.timer)
      this.timer = undefined
      if (!this.eligible()) return
      this.timer = setTimeout(() => {
        this.timer = undefined
        if (!this.dismissed && options().mode === 'auto' && this.editorHasFocus()) this.show(false)
      }, options().delay)
    }
    private hide() {
      clearTimeout(this.timer)
      this.timer = undefined
      const toolbar = this.toolbar
      this.toolbar = null
      this.colorsPopover = null
      this.highlightButton = null
      this.reposition = undefined
      toolbar?.remove()
    }
    private handleEscape(): boolean {
      if (this.colorsPopover && !this.colorsPopover.hidden) {
        this.colorsPopover.hidden = true
        this.highlightButton?.setAttribute('aria-expanded', 'false')
        this.reposition?.()
        return true
      }
      if (this.toolbar) {
        this.dismissed = true
        this.hide()
        return true
      }
      return false
    }
    private show(context: boolean, anchor?: { x: number; y: number }) {
      if ((!context && options().mode !== 'auto') || !this.eligible() || !this.editorHasFocus()) return
      this.hide()
      const selection = this.view.state.selection.main
      const from = this.view.coordsAtPos(selection.from, 1)
      const to = this.view.coordsAtPos(selection.to, -1)
      if (!from || !to) return

      const palette = getHighlightColors()
      const colorMap = buildHighlightColorMap(palette)

      const resolveHighlightRange = (view: EditorView): {
        replaceFrom: number
        replaceTo: number
        innerText: string
        colorId: string | null
        alreadyHighlighted: boolean
      } | null => {
        const { from: selFrom, to: selTo } = view.state.selection.main
        const selected = view.state.sliceDoc(selFrom, selTo)
        if (!selected) return null
        const parseBody = (body: string) => {
          const named = /^([a-z0-9_-]{1,32}):([\s\S]+)$/i.exec(body)
          if (named && colorMap.has(named[1].toLowerCase())) {
            return { colorId: named[1].toLowerCase(), innerText: named[2] }
          }
          return { colorId: 'default', innerText: body }
        }
        // Case 1: full ==[name:]text== selected
        const fullMatch = /^==([\s\S]*?)==$/.exec(selected)
        if (fullMatch && fullMatch[1] && !fullMatch[1].includes('==')) {
          const parsed = parseBody(fullMatch[1])
          if (!parsed.innerText.trim()) return null
          return { replaceFrom: selFrom, replaceTo: selTo, ...parsed, alreadyHighlighted: true }
        }
        // Case 2: inner text selected inside ==[name:]text==
        const suffix = view.state.sliceDoc(selTo, Math.min(selTo + 2, view.state.doc.length))
        if (suffix === '==' && !selected.includes('==')) {
          const line = view.state.doc.lineAt(selFrom)
          const before = view.state.sliceDoc(line.from, selFrom)
          const openIdx = before.lastIndexOf('==')
          if (openIdx !== -1) {
            const prefix = before.slice(openIdx + 2)
            if (!prefix) {
              const parsed = parseBody(selected)
              if (!parsed.innerText.trim()) return null
              return { replaceFrom: line.from + openIdx, replaceTo: selTo + 2, ...parsed, alreadyHighlighted: true }
            }
            const nameMatch = /^([a-z0-9_-]{1,32}):$/i.exec(prefix)
            if (nameMatch && colorMap.has(nameMatch[1].toLowerCase())) {
              return { replaceFrom: line.from + openIdx, replaceTo: selTo + 2, colorId: nameMatch[1].toLowerCase(), innerText: selected, alreadyHighlighted: true }
            }
          }
        }
        return { replaceFrom: selFrom, replaceTo: selTo, colorId: null, innerText: selected, alreadyHighlighted: false }
      }

      const applyHighlight = (colorId: string | null) => {
        const view = this.view
        const resolved = resolveHighlightRange(view)
        if (!resolved) { this.hide(); return }
        const { replaceFrom, replaceTo, innerText, colorId: currentId, alreadyHighlighted } = resolved
        if (!alreadyHighlighted) {
          let overlapsHighlight = false
          syntaxTree(view.state).iterate({
            from: replaceFrom,
            to: replaceTo,
            enter: (node) => {
              if (node.name === 'PyneHighlight' && node.from < replaceTo && node.to > replaceFrom) {
                const body = view.state.sliceDoc(node.from + 2, node.to - 2)
                if (parseHighlightBody(body, colorMap)) {
                  overlapsHighlight = true
                  return false
                }
              }
            },
          })
          if (overlapsHighlight) { this.hide(); return }
        }
        if (colorId === null || (alreadyHighlighted && currentId === colorId)) {
          if (!alreadyHighlighted) { this.hide(); return }
          this.hide()
          view.focus()
          view.dispatch({
            changes: { from: replaceFrom, to: replaceTo, insert: innerText },
            selection: EditorSelection.range(replaceFrom, replaceFrom + innerText.length),
            annotations: isolateHistory.of('full'),
            userEvent: 'input.format',
          })
          return
        }
        const prefix = colorId === 'default' ? '' : `${colorId}:`
        const inserted = `==${prefix}${innerText}==`
        const innerStart = replaceFrom + 2 + prefix.length
        this.hide()
        view.focus()
        view.dispatch({
          changes: { from: replaceFrom, to: replaceTo, insert: inserted },
          selection: EditorSelection.range(innerStart, innerStart + innerText.length),
          annotations: isolateHistory.of('full'),
          userEvent: 'input.format',
        })
      }

      const toolbar = document.createElement('div')
      toolbar.className = 'selection-format-toolbar'
      toolbar.setAttribute('role', context ? 'menu' : 'toolbar')
      toolbar.setAttribute('aria-label', 'Selection formatting')
      toolbar.addEventListener('pointerdown', (event) => event.preventDefault())
      toolbar.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
          if (this.colorsPopover && !this.colorsPopover.hidden) {
            event.preventDefault()
            event.stopPropagation()
            this.handleEscape()
            return
          }
          event.preventDefault()
          event.stopPropagation()
          this.dismissed = true
          this.view.contentDOM.focus({ preventScroll: true })
          this.view.focus()
          this.hide()
          return
        }
        if (
          event.key === 'ArrowRight'
          || event.key === 'ArrowDown'
          || event.key === 'ArrowLeft'
          || event.key === 'ArrowUp'
          || event.key === 'Home'
          || event.key === 'End'
        ) {
          const buttons = Array.from(toolbar.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')).filter((btn) => {
            return !btn.closest('[hidden]')
          })
          if (!buttons.length) return
          event.preventDefault()
          event.stopPropagation()
          const current = buttons.indexOf(document.activeElement as HTMLButtonElement)
          if (event.key === 'Home') buttons[0].focus()
          else if (event.key === 'End') buttons[buttons.length - 1].focus()
          else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
            buttons[current === -1 ? 0 : (current + 1) % buttons.length].focus()
          } else {
            buttons[current <= 0 ? buttons.length - 1 : current - 1].focus()
          }
        }
      })
      toolbar.addEventListener('focusout', (event) => {
        const next = event.relatedTarget as Node | null
        if (next && (toolbar.contains(next) || this.view.dom.contains(next))) return
        this.hide()
      })

      const actions: Array<[string, string, (view: EditorView) => boolean]> = [
        ['<strong>B</strong>', 'Bold', wrapSelection('**')],
        ['<em>I</em>', 'Italic', wrapSelection('*')],
        ['<del>S</del>', 'Strikethrough', wrapSelection('~~')],
        [svgIcon('link'), 'Link', insertLink],
        [svgIcon('code'), 'Inline code', wrapSelection('`')],
      ]
      for (const [html, title, action] of actions) {
        const button = document.createElement('button')
        button.type = 'button'
        button.innerHTML = html
        button.title = title
        button.setAttribute('aria-label', title)
        button.addEventListener('click', () => {
          this.hide()
          this.view.focus()
          this.view.dispatch({ annotations: isolateHistory.of('before') })
          action(this.view)
          this.view.dispatch({ annotations: isolateHistory.of('after') })
        })
        toolbar.append(button)
      }

      const colors = document.createElement('div')
      colors.className = 'selection-highlight-colors'
      colors.hidden = true
      this.colorsPopover = colors

      const quick = document.createElement('button')
      quick.type = 'button'
      quick.className = 'quick-highlight'
      quick.title = 'Default highlight'
      quick.setAttribute('aria-label', quick.title)
      quick.innerHTML = svgIcon('palette')
      quick.style.setProperty('--quick-color', colorMap.get('default') ?? '#e2c968')
      quick.addEventListener('click', () => applyHighlight('default'))

      const highlight = document.createElement('button')
      highlight.type = 'button'
      highlight.innerHTML = svgIcon('chevron-down', 'selection-toolbar-chevron')
      highlight.title = 'Highlight color'
      highlight.setAttribute('aria-label', 'Highlight color')
      highlight.setAttribute('aria-expanded', 'false')
      this.highlightButton = highlight
      highlight.addEventListener('click', () => {
        colors.hidden = !colors.hidden
        highlight.setAttribute('aria-expanded', String(!colors.hidden))
        this.reposition?.()
      })
      toolbar.append(quick, highlight)

      const currentHighlight = resolveHighlightRange(this.view)
      const swatches = document.createElement('div')
      swatches.className = 'selection-highlight-swatches'
      for (const item of palette) {
        if (item.archived) continue
        const button = document.createElement('button')
        button.type = 'button'
        button.title = item.id
        button.setAttribute('aria-label', `${item.id} highlight`)
        button.style.backgroundColor = item.hex
        if (currentHighlight?.alreadyHighlighted && currentHighlight.colorId === item.id) {
          button.classList.add('is-active')
        }
        button.addEventListener('click', () => applyHighlight(item.id))
        swatches.append(button)
      }
      colors.append(swatches)

      const clearBtn = document.createElement('button')
      clearBtn.type = 'button'
      clearBtn.className = 'selection-highlight-clear'
      clearBtn.innerHTML = svgIcon('x')
      clearBtn.title = 'Clear highlight'
      clearBtn.setAttribute('aria-label', 'Clear highlight')
      clearBtn.addEventListener('click', () => applyHighlight(null))
      colors.append(clearBtn)

      toolbar.append(colors)
      document.body.append(toolbar)
      this.toolbar = toolbar
      const end = selection.head === selection.from ? from : to
      const center = this.mouseSelection ? end.left : (from.left + to.right) / 2
      this.reposition = () => {
        const box = toolbar.getBoundingClientRect()
        if (anchor) {
          const preferredLeft = anchor.x
          const preferredTop = anchor.y + 6
          const top = preferredTop + box.height + 4 <= window.innerHeight ? preferredTop : anchor.y - box.height - 6
          toolbar.style.left = `${Math.max(4, Math.min(window.innerWidth - box.width - 4, preferredLeft))}px`
          toolbar.style.top = `${Math.max(4, Math.min(window.innerHeight - box.height - 4, top))}px`
          return
        }
        const above = from.top - box.height - 8
        const below = to.bottom + 8
        const top = above >= 4 || from.top > window.innerHeight - to.bottom ? above : below
        toolbar.style.left = `${Math.max(4, Math.min(window.innerWidth - box.width - 4, center - box.width / 2))}px`
        toolbar.style.top = `${Math.max(4, Math.min(window.innerHeight - box.height - 4, top))}px`
      }
      this.reposition()
      if (context) {
        toolbar.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
      }
    }
    destroy() {
      this.hide()
      document.removeEventListener('pointerdown', this.outside, true)
      document.removeEventListener('mouseup', this.releaseSelection)
      document.removeEventListener('pointerup', this.releaseSelection)
      document.removeEventListener('pointercancel', this.releaseSelection)
      window.removeEventListener('blur', this.releaseSelection)
      window.removeEventListener('scroll', this.closeOnScroll, true)
      window.removeEventListener('resize', this.closeOnScroll)
      this.view.contentDOM.removeEventListener('keydown', this.editorKeyDown, true)
    }
    onContextMenu(event: MouseEvent) {
      if (options().mode !== 'context' || !this.eligible() || !this.editorHasFocus()) return false
      if (event.target instanceof Element && event.target.closest('.cm-lp-table-block, .cm-lp-text-embed, .cm-lp-note-embed')) {
        return false
      }
      event.preventDefault()
      event.stopPropagation()
      const anchor = event.clientX > 0 || event.clientY > 0 ? { x: event.clientX, y: event.clientY } : undefined
      this.show(true, anchor)
      return true
    }
    onMouseDown(event: MouseEvent) {
      if (event.button === 0) {
        this.mouseSelection = true
        this.selecting = true
      }
      this.hide()
      return false
    }
    onBlur(event: FocusEvent) {
      const next = event.relatedTarget as Node | null
      if (next && this.toolbar?.contains(next)) return false
      this.hide()
      return false
    }
  }, { eventHandlers: {
    contextmenu(event) { return this.onContextMenu(event) },
    mousedown(event) { return this.onMouseDown(event) },
    blur(event) { return this.onBlur(event) },
  } })
}
