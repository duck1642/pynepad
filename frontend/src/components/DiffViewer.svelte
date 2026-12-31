<script lang="ts">
  import { diffLines, type LineChange } from '../app/lineDiff'

  let {
    open = false,
    title = 'Compare versions',
    beforeLabel = 'Saved version',
    afterLabel = 'Current edits',
    beforeText = '',
    afterText = '',
    onClose,
  }: {
    open?: boolean
    title?: string
    beforeLabel?: string
    afterLabel?: string
    beforeText?: string
    afterText?: string
    onClose: () => void
  } = $props()

  type DiffRow = {
    id: number
    kind: 'equal' | 'delete' | 'insert' | 'change'
    oldLine?: string
    newLine?: string
    oldNumber?: number
    newNumber?: number
    changeIndex: number
  }

  let view = $state<'unified' | 'side-by-side'>('unified')
  let dialogEl = $state<HTMLDivElement>()
  let firstPane = $state<HTMLDivElement>()
  let secondPane = $state<HTMLDivElement>()
  let activeScrollSource: HTMLDivElement | null = null
  let scrollSyncFrame = 0
  let applyingScroll = false
  let lastSyncedTarget: HTMLDivElement | null = null
  let lastSyncedTop = 0
  let lastSyncedLeft = 0
  let changes = $derived(diffLines(beforeText, afterText))

  function createRows(input: LineChange[]): DiffRow[] {
    const rows: DiffRow[] = []
    let i = 0
    let changeIndex = -1
    while (i < input.length) {
      const item = input[i]
      if (item.kind === 'equal') {
        rows.push({ id: rows.length, kind: 'equal', oldLine: item.oldLine, newLine: item.newLine, oldNumber: item.oldNumber, newNumber: item.newNumber, changeIndex: -1 })
        i++
        continue
      }
      changeIndex++
      const removed: Extract<LineChange, { kind: 'delete' }>[] = []
      const inserted: Extract<LineChange, { kind: 'insert' }>[] = []
      while (i < input.length && input[i].kind !== 'equal') {
        const current = input[i++]
        if (current.kind === 'delete') removed.push(current)
        else if (current.kind === 'insert') inserted.push(current)
      }
      const count = Math.max(removed.length, inserted.length)
      for (let j = 0; j < count; j++) {
        const oldLine = removed[j]
        const newLine = inserted[j]
        rows.push({
          id: rows.length,
          kind: oldLine && newLine ? 'change' : oldLine ? 'delete' : 'insert',
          oldLine: oldLine?.oldLine,
          newLine: newLine?.newLine,
          oldNumber: oldLine?.oldNumber,
          newNumber: newLine?.newNumber,
          changeIndex,
        })
      }
    }
    return rows
  }

  let rows = $derived(createRows(changes))
  let changeCount = $derived(new Set(rows.filter((row) => row.changeIndex >= 0).map((row) => row.changeIndex)).size)
  let currentChange = $state(-1)

  $effect(() => {
    if (!open) return
    currentChange = -1
    requestAnimationFrame(() => dialogEl?.focus())
  })

  function navigate(delta: number) {
    if (!changeCount) return
    currentChange = currentChange < 0
      ? (delta > 0 ? 0 : changeCount - 1)
      : (currentChange + delta + changeCount) % changeCount
    const target = document.querySelector<HTMLElement>(`[data-diff-change="${currentChange}"]`)
    target?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }

  function syncScroll(source: HTMLDivElement, target?: HTMLDivElement) {
    if (!target || applyingScroll) return
    if (
      source === lastSyncedTarget
      && Math.abs(source.scrollTop - lastSyncedTop) < 1
      && Math.abs(source.scrollLeft - lastSyncedLeft) < 1
    ) {
      return
    }
    activeScrollSource = source
    if (scrollSyncFrame) return
    scrollSyncFrame = requestAnimationFrame(() => {
      scrollSyncFrame = 0
      const from = activeScrollSource
      activeScrollSource = null
      if (!from) return
      const to = from === firstPane ? secondPane : firstPane
      if (!to) return
      applyingScroll = true
      try {
        to.scrollTop = from.scrollTop
        to.scrollLeft = from.scrollLeft
        lastSyncedTarget = to
        lastSyncedTop = to.scrollTop
        lastSyncedLeft = to.scrollLeft
      } finally {
        applyingScroll = false
      }
    })
  }

  function parts(value: string | undefined, other: string | undefined) {
    if (value === undefined) return { head: '', changed: '', tail: '' }
    if (other === undefined) return { head: '', changed: value, tail: '' }
    const a = Array.from(value)
    const b = Array.from(other)
    let start = 0
    while (start < a.length && start < b.length && a[start] === b[start]) start++
    let end = 0
    while (end < a.length - start && end < b.length - start
      && a[a.length - 1 - end] === b[b.length - 1 - end]) end++
    return {
      head: a.slice(0, start).join(''),
      changed: a.slice(start, a.length - end).join(''),
      tail: end ? a.slice(a.length - end).join('') : '',
    }
  }

  function handleKeys(event: KeyboardEvent) {
    if (event.key === 'Escape') { event.preventDefault(); onClose() }
    else if (event.altKey && event.key === 'ArrowDown') { event.preventDefault(); navigate(1) }
    else if (event.altKey && event.key === 'ArrowUp') { event.preventDefault(); navigate(-1) }
    else if (event.key === 'Tab' && dialogEl) {
      const focusable = Array.from(dialogEl.querySelectorAll<HTMLElement>('button:not(:disabled), [href], [tabindex]:not([tabindex="-1"])'))
      if (!focusable.length) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
  }
</script>

{#snippet wordLine(value: string | undefined, other: string | undefined)}
  {@const p = parts(value, other)}
  {p.head}{#if p.changed}<mark>{p.changed}</mark>{/if}{p.tail}
{/snippet}

<div class="diff-backdrop" role="presentation" hidden={!open}>
    <div class="diff-dialog" bind:this={dialogEl} role="dialog" aria-modal="true" aria-label={title} onkeydown={handleKeys} tabindex="-1">
      <header class="diff-toolbar">
        <div class="diff-title"><strong>{title}</strong><span>{changeCount} changes</span></div>
        <div class="diff-controls">
          <div class="diff-mode" role="group" aria-label="Diff layout">
            <button aria-pressed={view === 'unified'} onclick={() => view = 'unified'}>Unified</button>
            <button aria-pressed={view === 'side-by-side'} onclick={() => view = 'side-by-side'}>Side by Side</button>
          </div>
          <button class="diff-nav" disabled={!changeCount} aria-label="Previous change" title="Previous change (Alt+↑)" onclick={() => navigate(-1)}>↑</button>
          <button class="diff-nav" disabled={!changeCount} aria-label="Next change" title="Next change (Alt+↓)" onclick={() => navigate(1)}>↓</button>
          <button class="diff-close" aria-label="Close comparison" onclick={onClose}>×</button>
        </div>
      </header>
      {#if view === 'unified'}
        <div class="diff-labels"><span>{beforeLabel}</span><span>{afterLabel}</span></div>
        <div class="diff-rows" bind:this={firstPane}>
          {#each rows as row (row.id)}
            {#if row.kind === 'equal'}
              <div class="diff-row diff-equal"><span class="diff-number">{row.oldNumber}</span><span class="diff-number">{row.newNumber}</span><span class="diff-sign"> </span><code>{row.newLine}</code></div>
            {:else if row.kind === 'delete'}
              <div class="diff-row diff-delete" class:diff-active-change={row.changeIndex === currentChange} data-diff-change={row.changeIndex}><span class="diff-number">{row.oldNumber}</span><span class="diff-number"></span><span class="diff-sign">−</span><code>{#each [parts(row.oldLine, undefined)] as p}<mark>{p.changed}</mark>{/each}</code></div>
            {:else if row.kind === 'insert'}
              <div class="diff-row diff-insert" class:diff-active-change={row.changeIndex === currentChange} data-diff-change={row.changeIndex}><span class="diff-number"></span><span class="diff-number">{row.newNumber}</span><span class="diff-sign">+</span><code><mark>{row.newLine}</mark></code></div>
            {:else}
              <div class="diff-row diff-delete diff-word" class:diff-active-change={row.changeIndex === currentChange} data-diff-change={row.changeIndex}><span class="diff-number">{row.oldNumber}</span><span class="diff-number"></span><span class="diff-sign">−</span><code>{@render wordLine(row.oldLine, row.newLine)}</code></div>
              <div class="diff-row diff-insert diff-word" class:diff-active-change={row.changeIndex === currentChange} data-diff-change={row.changeIndex}><span class="diff-number"></span><span class="diff-number">{row.newNumber}</span><span class="diff-sign">+</span><code>{@render wordLine(row.newLine, row.oldLine)}</code></div>
            {/if}
          {/each}
        </div>
      {:else}
        <div class="diff-side-labels"><span>{beforeLabel}</span><span>{afterLabel}</span></div>
        <div class="diff-side-panes">
          <div class="diff-rows" bind:this={firstPane} onscroll={(event) => syncScroll(event.currentTarget, secondPane)}>
            {#each rows as row (row.id)}
              <div class="diff-row diff-side-row" class:diff-delete={row.kind === 'delete' || row.kind === 'change'} class:diff-equal={row.kind === 'equal'} class:diff-active-change={row.changeIndex === currentChange} data-diff-change={row.changeIndex >= 0 ? row.changeIndex : undefined}>
                <span class="diff-number">{row.oldNumber}</span><code>{@render wordLine(row.oldLine, row.newLine)}</code>
              </div>
            {/each}
          </div>
          <div class="diff-rows" bind:this={secondPane} onscroll={(event) => syncScroll(event.currentTarget, firstPane)}>
            {#each rows as row (row.id)}
              <div class="diff-row diff-side-row" class:diff-insert={row.kind === 'insert' || row.kind === 'change'} class:diff-equal={row.kind === 'equal'} class:diff-active-change={row.changeIndex === currentChange} data-diff-change={row.changeIndex >= 0 ? row.changeIndex : undefined}>
                <span class="diff-number">{row.newNumber}</span><code>{@render wordLine(row.newLine, row.oldLine)}</code>
              </div>
            {/each}
          </div>
        </div>
      {/if}
      <footer class="diff-footer">Read only · Esc to close · Alt+↑ / Alt+↓ to navigate changes</footer>
    </div>
</div>

<style>
  .diff-backdrop {
    position: fixed;
    inset: 0;
    z-index: calc(var(--z-modal) + 10);
    display: grid;
    place-items: center;
    padding: 18px;
    background: var(--backdrop-bg);
  }

  .diff-backdrop[hidden] {
    display: none;
  }

  .diff-dialog {
    display: flex;
    flex-direction: column;
    width: min(1120px, 96vw);
    height: min(840px, 92vh);
    overflow: hidden;
    border: 1px solid var(--border-mid);
    border-radius: var(--radius-panel);
    background: var(--bg-paper);
    color: var(--ink);
    box-shadow: var(--shadow-pop);
    outline: none;
  }

  .diff-toolbar,
  .diff-controls,
  .diff-title,
  .diff-mode,
  .diff-labels,
  .diff-side-labels {
    display: flex;
    align-items: center;
  }

  .diff-toolbar {
    justify-content: space-between;
    gap: 16px;
    min-height: 52px;
    padding: 8px 14px;
    border-bottom: 1px solid var(--border);
    background: var(--bg-panel);
  }

  .diff-title {
    gap: 14px;
    min-width: 0;
  }

  .diff-title strong {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .diff-title span,
  .diff-footer {
    color: var(--ink-muted);
    font-size: var(--text-sm);
  }

  .diff-controls {
    gap: 6px;
  }

  .diff-mode {
    gap: 2px;
    padding: 2px;
    border: 1px solid var(--border);
    border-radius: var(--radius-control);
    background: var(--bg-app);
  }

  .diff-mode button {
    min-height: calc(var(--control-h) - 5px);
    padding: 0 9px;
    border: 1px solid transparent;
    border-radius: var(--radius-row);
    background: transparent;
    color: var(--ink-muted);
    font: inherit;
    font-size: var(--text-md);
    line-height: 1;
    cursor: pointer;
    transition:
      background-color var(--dur-fast) var(--ease-standard),
      color var(--dur-fast) var(--ease-standard);
  }

  .diff-mode button:hover:not(:disabled) {
    background: var(--bg-hover);
    color: var(--ink);
  }

  .diff-mode button[aria-pressed='true'] {
    background: var(--accent-soft);
    color: var(--accent-ink);
    font-weight: 600;
  }

  .diff-nav,
  .diff-close {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: var(--control-h);
    height: var(--control-h);
    padding: 0;
    border-radius: var(--radius-control);
    background: transparent;
    font: inherit;
    cursor: pointer;
    transition:
      background-color var(--dur-fast) var(--ease-standard),
      border-color var(--dur-fast) var(--ease-standard),
      color var(--dur-fast) var(--ease-standard);
  }

  .diff-nav {
    border: 1px solid var(--border-mid);
    color: var(--ink);
  }

  .diff-nav:hover:not(:disabled) {
    border-color: var(--border-strong);
    background: var(--bg-hover);
  }

  .diff-close {
    border: 1px solid transparent;
    color: var(--ink-muted);
    font-size: 20px;
    line-height: 1;
  }

  .diff-close:hover:not(:disabled) {
    background: var(--bg-hover);
    color: var(--ink);
  }

  .diff-controls button:disabled {
    opacity: 0.45;
    cursor: default;
  }

  .diff-labels,
  .diff-side-labels {
    justify-content: space-between;
    min-height: 30px;
    padding: 4px 12px;
    border-bottom: 1px solid var(--border);
    background: var(--bg-panel);
    color: var(--ink-muted);
    font-size: var(--text-sm);
  }

  .diff-side-labels span {
    width: 50%;
  }

  .diff-rows {
    flex: 1;
    min-height: 0;
    overflow: auto;
    font-family: var(--font-mono);
    font-size: var(--text-base);
    line-height: 1.55;
    scrollbar-gutter: stable;
  }

  .diff-row {
    display: grid;
    grid-template-columns: 4.25em 4.25em 1.5em minmax(max-content, 1fr);
    min-height: 21px;
    padding-right: 12px;
    white-space: pre;
  }

  .diff-number {
    padding-right: 10px;
    color: var(--ink-faint);
    text-align: right;
    user-select: none;
  }

  .diff-sign {
    color: var(--ink-faint);
    text-align: center;
  }

  .diff-row code {
    font: inherit;
  }

  .diff-row mark {
    border-radius: var(--radius-sm);
    background: color-mix(in srgb, var(--accent) 22%, transparent);
    color: inherit;
  }

  .diff-delete {
    background: color-mix(in srgb, var(--error) 11%, transparent);
  }

  .diff-delete .diff-sign {
    color: var(--error);
  }

  .diff-insert {
    background: color-mix(in srgb, var(--accent) 12%, transparent);
  }

  .diff-insert .diff-sign {
    color: var(--accent);
  }

  .diff-active-change {
    box-shadow: inset 3px 0 var(--accent);
  }

  .diff-side-panes {
    display: flex;
    flex: 1;
    min-height: 0;
    overflow: hidden;
  }

  .diff-side-panes > .diff-rows {
    width: 50%;
    border-right: 1px solid var(--border);
  }

  .diff-side-panes > .diff-rows:last-child {
    border-right: 0;
  }

  .diff-side-row {
    grid-template-columns: 4.25em minmax(max-content, 1fr);
    min-height: 22px;
    padding-right: 10px;
  }

  .diff-side-row code {
    padding-left: 3px;
  }

  .diff-footer {
    display: flex;
    align-items: center;
    min-height: 28px;
    padding: 0 12px;
    border-top: 1px solid var(--border);
    background: var(--bg-panel);
  }

  @media (max-width: 650px) {
    .diff-backdrop {
      padding: 0;
    }

    .diff-dialog {
      width: 100vw;
      height: 100vh;
      border-radius: 0;
    }

    .diff-title span {
      display: none;
    }

    .diff-controls {
      gap: 2px;
    }

    .diff-mode button {
      padding: 0 6px;
    }

    .diff-row {
      grid-template-columns: 3em 3em 1.25em minmax(max-content, 1fr);
    }

    .diff-side-row {
      grid-template-columns: 3em minmax(max-content, 1fr);
    }

    .diff-footer {
      font-size: var(--text-xs);
    }
  }
</style>
