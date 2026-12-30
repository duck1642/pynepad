<script lang="ts">
  import { onMount, untrack } from 'svelte'
  import '../styles/graph.css'
  import Icon from './Icon.svelte'
  import {
    buildSubgraph,
    decodeLayoutBinary,
    encodeLayoutBinary,
    parseGraphBinary,
    parseGraphQuery,
  } from '../graph/graphData'
  import { getOrCreateGraphCacheEntry } from '../graph/graphCache'
  import { GraphEngine, readGraphThemeFromDom } from '../graph/graphEngine'
  import {
    DEFAULT_GRAPH_FORCES,
    type GraphColorGroup,
    type GraphForces,
    type GraphSharedPrefs,
    type GraphSnapshot,
    type GraphStats,
    type GraphSubgraph,
  } from '../graph/types'

  let {
    mode = 'global',
    workspaceId,
    activeNotePath = null,
    indexRevision = 0,
    fpsCap = 60,
    themeKey = '',
    prefs = null,
    onOpenNote,
    onClose,
  }: {
    mode?: 'global' | 'local'
    workspaceId: string | null
    activeNotePath?: string | null
    indexRevision?: number
    fpsCap?: number
    themeKey?: string
    prefs?: GraphSharedPrefs | null
    onOpenNote: (path: string) => void | Promise<void>
    onClose?: () => void
  } = $props()

  const DEFAULT_GROUP_PALETTE = ['#84ba93', '#d8a05a', '#91cdd1', '#d97264', '#b996d8', '#c7c16c']
  let groupSeq = 0

  let localFallbackPrefs = $state<GraphSharedPrefs>({
    showOrphans: true,
    showUnresolved: true,
    showArrows: false,
    textFadeThreshold: 0,
    localDepth: 2,
    forces: { ...DEFAULT_GRAPH_FORCES },
    colorGroups: [],
  })
  let sharedPrefs = $derived(prefs ?? localFallbackPrefs)
  let query = $state('')
  let parsedTokens = $derived(parseGraphQuery(query))
  let settingsOpen = $state(false)
  let showFilterExamples = $state(false)
  let sectionsOpen = $state({
    filters: true,
    groups: false,
    display: true,
    forces: false,
  })

  let isLocal = $derived(mode === 'local')

  let loading = $state(false)
  let scanning = $state(false)
  let errorMessage = $state('')
  let webglError = $state('')
  let stats = $state<GraphStats>({
    nodeCount: 0,
    edgeCount: 0,
    totalNodes: 0,
    totalEdges: 0,
    settled: true,
    fpsCap: untrack(() => fpsCap),
  })

  let canvasHost = $state<HTMLDivElement | null>(null)
  let labelCanvas = $state<HTMLCanvasElement | null>(null)
  let viewRoot = $state<HTMLElement | null>(null)
  let popoverWrap = $state<HTMLDivElement | null>(null)
  let popoverMaxHeight = $state<number | null>(null)

  let engine: GraphEngine | null = null
  let snapshot: GraphSnapshot | null = null
  let currentSubgraph: GraphSubgraph | null = null
  let layoutCache: Map<string, [number, number]> = new Map()
  let graphUrl = ''
  let layoutUrl = ''
  let loadedWorkspaceId: string | null = null
  let destroyed = false
  let fetchToken = 0
  let retryTimer: number | null = null
  let saveTimer: number | null = null
  let forceTimer: number | null = null
  let hasDirtyLayout = false
  let layoutCacheLoadedFor: string | null = null

  function clearRetryTimer() {
    if (retryTimer !== null) {
      window.clearTimeout(retryTimer)
      retryTimer = null
    }
  }

  function clearSaveTimer() {
    if (saveTimer !== null) {
      window.clearTimeout(saveTimer)
      saveTimer = null
    }
  }

  function mergeLivePositionsIntoCache(positions?: Float32Array) {
    const sub = currentSubgraph
    if (!sub || sub.nodeCount === 0) return
    const live = positions ?? engine?.getPositions()
    if (!live || live.length < sub.nodeCount * 2) return
    let updated = false
    for (let i = 0; i < sub.nodeCount; i++) {
      const x = live[i * 2]
      const y = live[i * 2 + 1]
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue
      layoutCache.set(sub.paths[i].toLowerCase(), [x, y])
      updated = true
    }
    if (updated) hasDirtyLayout = true
  }

  async function saveLayoutNow(positions?: Float32Array, targetWorkspaceId?: string | null, targetLayoutUrl?: string) {
    const wsId = targetWorkspaceId ?? loadedWorkspaceId
    const url = targetLayoutUrl ?? layoutUrl
    if (!wsId || !url) return
    if (positions || !hasDirtyLayout) {
      mergeLivePositionsIntoCache(positions)
    }
    if (!hasDirtyLayout || layoutCache.size === 0) return
    hasDirtyLayout = false
    clearSaveTimer()

    const count = layoutCache.size
    const paths = new Array<string>(count)
    const packed = new Float32Array(count * 2)
    let idx = 0
    for (const [path, [x, y]] of layoutCache) {
      paths[idx] = path
      packed[idx * 2] = x
      packed[idx * 2 + 1] = y
      idx += 1
    }

    try {
      const payload = encodeLayoutBinary(paths, packed)
      const sep = url.includes('?') ? '&' : '?'
      await fetch(`${url}${sep}workspace_id=${encodeURIComponent(wsId)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: payload,
      })
    } catch {
      // Cache persistence is best-effort.
    }
  }

  function scheduleSaveLayout(positions: Float32Array) {
    mergeLivePositionsIntoCache(positions)
    clearSaveTimer()
    saveTimer = window.setTimeout(() => {
      saveTimer = null
      void saveLayoutNow()
    }, 600)
  }

  function applySubgraph(fit: boolean, reheat?: boolean) {
    if (!snapshot) {
      currentSubgraph = null
      stats = {
        nodeCount: 0,
        edgeCount: 0,
        totalNodes: 0,
        totalEdges: 0,
        settled: true,
        fpsCap,
      }
      if (engine) {
        engine.setSubgraph(
          {
            nodeCount: 0,
            edgeCount: 0,
            links: new Uint32Array(0),
            degrees: new Uint32Array(0),
            existing: new Uint8Array(0),
            paths: [],
            labels: [],
            tags: [],
            nodeIds: new Uint32Array(0),
            adjOffsets: new Uint32Array(1),
            adjTargets: new Uint32Array(0),
            edgeAdjOffsets: new Uint32Array(1),
            edgeAdjLinks: new Uint32Array(0),
            activeIndex: -1,
          },
          null,
          0,
          0,
          { fit: false, reheat: false },
        )
      }
      return
    }

    const next = buildSubgraph(snapshot, {
      scope: isLocal ? 'local' : 'global',
      activePath: activeNotePath,
      depth: sharedPrefs.localDepth,
      filters: {
        showOrphans: sharedPrefs.showOrphans,
        showUnresolved: sharedPrefs.showUnresolved,
        showArrows: sharedPrefs.showArrows,
        query: isLocal ? '' : query,
      },
    })
    currentSubgraph = next
    stats = {
      nodeCount: next.nodeCount,
      edgeCount: next.edgeCount,
      totalNodes: snapshot.nodeCount,
      totalEdges: snapshot.edgeCount,
      settled: false,
      fpsCap,
    }
    engine?.setSubgraph(next, layoutCache, snapshot.nodeCount, snapshot.edgeCount, { fit, reheat })
  }

  async function ensureUrls(wsId: string): Promise<boolean> {
    const entry = getOrCreateGraphCacheEntry(wsId)
    if (entry.graphUrl && entry.layoutUrl) {
      graphUrl = entry.graphUrl
      layoutUrl = entry.layoutUrl
      return true
    }
    const api = window.pywebview?.api
    if (!api?.get_graph_url || !api?.get_graph_layout_url) {
      errorMessage = 'Graph endpoints are unavailable in this environment.'
      return false
    }
    try {
      const [gUrl, lUrl] = await Promise.all([api.get_graph_url(), api.get_graph_layout_url()])
      if (destroyed || workspaceId !== wsId) return false
      graphUrl = gUrl || ''
      layoutUrl = lUrl || ''
      if (!graphUrl) {
        errorMessage = 'Graph endpoint URL is empty.'
        return false
      }
      entry.graphUrl = graphUrl
      entry.layoutUrl = layoutUrl
      return true
    } catch (error) {
      if (destroyed || workspaceId !== wsId) return false
      errorMessage = error instanceof Error ? error.message : 'Could not resolve graph endpoint URL.'
      return false
    }
  }

  async function fetchLayoutCacheOnce(wsId: string) {
    if (!layoutUrl || layoutCacheLoadedFor === wsId) return
    layoutCacheLoadedFor = wsId
    const entry = getOrCreateGraphCacheEntry(wsId)
    if (entry.layoutLoaded) {
      layoutCache = entry.layoutCache
      return
    }
    if (!entry.layoutPromise) {
      const sep = layoutUrl.includes('?') ? '&' : '?'
      entry.layoutPromise = fetch(`${layoutUrl}${sep}workspace_id=${encodeURIComponent(wsId)}`)
        .then(async (res) => {
          if (res.status === 200) {
            const buf = await res.arrayBuffer()
            const decoded = decodeLayoutBinary(buf)
            if (decoded) {
              for (const [k, v] of decoded) {
                if (!entry.layoutCache.has(k)) entry.layoutCache.set(k, v)
              }
            }
          }
          entry.layoutLoaded = true
          return entry.layoutCache
        })
        .catch(() => {
          entry.layoutLoaded = true
          return entry.layoutCache
        })
        .finally(() => {
          entry.layoutPromise = null
        })
    }
    const resolved = await entry.layoutPromise
    if (destroyed || workspaceId !== wsId) return
    layoutCache = resolved
  }

  async function loadGraphData(wsId: string, isRetry = false) {
    clearRetryTimer()
    const token = ++fetchToken
    const entry = getOrCreateGraphCacheEntry(wsId)
    const rev = indexRevision
    if (!isRetry) {
      loading = snapshot === null && entry.snapshot === null
      errorMessage = ''
    }

    const okUrls = graphUrl && layoutUrl && loadedWorkspaceId === wsId
      ? true
      : await ensureUrls(wsId)
    if (!okUrls || destroyed || token !== fetchToken) {
      loading = false
      return
    }

    if (loadedWorkspaceId !== wsId) {
      loadedWorkspaceId = wsId
      layoutCache = entry.layoutCache
      layoutCacheLoadedFor = null
      hasDirtyLayout = false
    }

    // Reuse in-memory snapshot across Global/Local mounts and split/collapse cycles.
    if (entry.snapshot && entry.indexRevision === rev && !isRetry) {
      await fetchLayoutCacheOnce(wsId)
      if (destroyed || token !== fetchToken || workspaceId !== wsId) return
      const isInitialLoad = snapshot === null
      snapshot = entry.snapshot
      scanning = false
      loading = false
      errorMessage = ''
      applySubgraph(isInitialLoad)
      return
    }

    try {
      const sep = graphUrl.includes('?') ? '&' : '?'
      let pendingSnapshot: Promise<GraphSnapshot | null>
      if (entry.snapshotPromise && entry.indexRevision === rev) {
        pendingSnapshot = entry.snapshotPromise
      } else {
        entry.indexRevision = rev
        pendingSnapshot = fetch(`${graphUrl}${sep}workspace_id=${encodeURIComponent(wsId)}`)
          .then(async (res) => {
            if (res.status === 202 || res.headers.get('X-Pyne-Ready') === '0') {
              return null
            }
            if (!res.ok) {
              throw new Error(`Could not load graph data (HTTP ${res.status}).`)
            }
            const buf = await res.arrayBuffer()
            const parsed = parseGraphBinary(buf)
            entry.snapshot = parsed
            return parsed
          })
          .finally(() => {
            if (entry.snapshotPromise === pendingSnapshot) {
              entry.snapshotPromise = null
            }
          })
        entry.snapshotPromise = pendingSnapshot
      }

      const [parsed] = await Promise.all([
        pendingSnapshot,
        fetchLayoutCacheOnce(wsId),
      ])
      if (destroyed || token !== fetchToken || workspaceId !== wsId) return

      if (!parsed) {
        scanning = true
        loading = false
        retryTimer = window.setTimeout(() => {
          retryTimer = null
          if (!destroyed && workspaceId === wsId) {
            void loadGraphData(wsId, true)
          }
        }, 650)
        return
      }

      const isInitialLoad = snapshot === null
      snapshot = parsed
      scanning = false
      loading = false
      errorMessage = ''
      applySubgraph(isInitialLoad)
    } catch (error) {
      if (destroyed || token !== fetchToken || workspaceId !== wsId) return
      scanning = false
      loading = false
      errorMessage = error instanceof Error ? error.message : 'Could not load graph data.'
    }
  }

  export function fitLocalGraph() {
    engine?.fitView(220)
  }

  export function setLocalDepth(next: number) {
    if (sharedPrefs.localDepth === next) return
    mergeLivePositionsIntoCache()
    sharedPrefs.localDepth = next
  }

  function handleForceInput(key: keyof GraphForces, value: number) {
    sharedPrefs.forces = { ...sharedPrefs.forces, [key]: value }
  }

  function resetForces() {
    sharedPrefs.forces = { ...DEFAULT_GRAPH_FORCES }
    if (forceTimer !== null) {
      window.clearTimeout(forceTimer)
      forceTimer = null
    }
    engine?.setForces(sharedPrefs.forces)
  }

  function handleClose() {
    void saveLayoutNow()
    onClose?.()
  }

  function addColorGroup() {
    const color = DEFAULT_GROUP_PALETTE[sharedPrefs.colorGroups.length % DEFAULT_GROUP_PALETTE.length]
    const next: GraphColorGroup = { id: `grp-${Date.now()}-${++groupSeq}`, query: '', color }
    sharedPrefs.colorGroups = [...sharedPrefs.colorGroups, next]
  }

  function updateColorGroup(id: string, patch: Partial<GraphColorGroup>) {
    sharedPrefs.colorGroups = sharedPrefs.colorGroups.map((g) => (g.id === id ? { ...g, ...patch } : g))
  }

  function removeColorGroup(id: string) {
    sharedPrefs.colorGroups = sharedPrefs.colorGroups.filter((g) => g.id !== id)
  }

  function handleKeydown(event: KeyboardEvent) {
    if (isLocal) return
    if (event.key !== 'Escape' || event.defaultPrevented) return
    if (settingsOpen) {
      event.preventDefault()
      event.stopPropagation()
      settingsOpen = false
      return
    }
    event.preventDefault()
    event.stopPropagation()
    handleClose()
  }

  function updatePopoverBounds() {
    if (!settingsOpen || !popoverWrap || !viewRoot) {
      popoverMaxHeight = null
      return
    }
    const anchorRect = popoverWrap.getBoundingClientRect()
    const rootRect = viewRoot.getBoundingClientRect()
    const available = Math.floor(rootRect.bottom - anchorRect.bottom - 18)
    popoverMaxHeight = Math.max(140, available)
  }

  $effect(() => {
    if (!settingsOpen) {
      popoverMaxHeight = null
      return
    }
    updatePopoverBounds()
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(updatePopoverBounds) : null
    if (ro && viewRoot) ro.observe(viewRoot)
    window.addEventListener('resize', updatePopoverBounds)
    return () => {
      ro?.disconnect()
      window.removeEventListener('resize', updatePopoverBounds)
    }
  })

  function handleOutsidePointerDown(event: PointerEvent) {
    if (!(event.target instanceof Node)) return
    if (settingsOpen && popoverWrap && !popoverWrap.contains(event.target)) {
      settingsOpen = false
    }
  }

  onMount(() => {
    destroyed = false
    if (canvasHost && labelCanvas) {
      engine = new GraphEngine({
        container: canvasHost,
        labelCanvas,
        theme: readGraphThemeFromDom(),
        forces: untrack(() => sharedPrefs.forces),
        fpsCap: untrack(() => fpsCap),
        showArrows: untrack(() => sharedPrefs.showArrows),
        textFadeThreshold: untrack(() => sharedPrefs.textFadeThreshold),
        callbacks: {
          onOpenNode: (index) => {
            const sub = currentSubgraph
            if (!sub || index < 0 || index >= sub.nodeCount) return
            const path = sub.paths[index]
            const existing = sub.existing[index] === 1
            if (!existing) return
            void saveLayoutNow()
            void onOpenNote(path)
          },
          onStats: (nextStats) => {
            stats = nextStats
          },
          onSettle: (positions) => {
            scheduleSaveLayout(positions)
          },
          onError: (msg) => {
            webglError = msg
          },
        },
      })
    }

    const themeObserver = new MutationObserver(() => {
      if (destroyed || !engine) return
      engine.setTheme(readGraphThemeFromDom())
    })
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'style'],
    })

    window.addEventListener('keydown', handleKeydown)
    window.addEventListener('pointerdown', handleOutsidePointerDown)

    return () => {
      destroyed = true
      clearRetryTimer()
      clearSaveTimer()
      if (forceTimer !== null) {
        window.clearTimeout(forceTimer)
        forceTimer = null
      }
      themeObserver.disconnect()
      window.removeEventListener('keydown', handleKeydown)
      window.removeEventListener('pointerdown', handleOutsidePointerDown)
      const saveWs = loadedWorkspaceId
      const saveUrl = layoutUrl
      const finalPositions = engine?.getPositions()
      engine?.destroy()
      engine = null
      void saveLayoutNow(finalPositions, saveWs, saveUrl)
    }
  })

  // Reload graph when workspace or indexRevision changes.
  let prevWorkspaceId: string | null = null
  $effect(() => {
    const wsId = workspaceId
    const _rev = indexRevision
    if (!wsId) {
      snapshot = null
      currentSubgraph = null
      prevWorkspaceId = null
      loadedWorkspaceId = null
      graphUrl = ''
      layoutUrl = ''
      errorMessage = ''
      scanning = false
      loading = false
      return
    }
    if (prevWorkspaceId && prevWorkspaceId !== wsId) {
      const oldWs = loadedWorkspaceId
      const oldUrl = layoutUrl
      const pos = engine?.getPositions()
      void saveLayoutNow(pos, oldWs, oldUrl)
      snapshot = null
      currentSubgraph = null
      graphUrl = ''
      layoutUrl = ''
    }
    prevWorkspaceId = wsId
    void loadGraphData(wsId)
  })

  // Rebuild local subgraph immediately when active note changes (no network call).
  let prevActivePath: string | null | undefined = undefined
  $effect(() => {
    const nextPath = activeNotePath
    if (prevActivePath === undefined) {
      prevActivePath = nextPath
      return
    }
    if (prevActivePath === nextPath) return
    prevActivePath = nextPath
    if (snapshot && isLocal) {
      mergeLivePositionsIntoCache()
      applySubgraph(true)
    }
  })

  // Apply shared filter/query updates smoothly.
  $effect(() => {
    const _orphans = sharedPrefs.showOrphans
    const _unresolved = sharedPrefs.showUnresolved
    const _query = isLocal ? '' : query
    if (!snapshot) return
    untrack(() => applySubgraph(false, false))
  })

  // Rebuild local subgraph when depth changes from shared prefs.
  let prevLocalDepth: number | null = null
  $effect(() => {
    const depth = sharedPrefs.localDepth
    if (prevLocalDepth === null) {
      prevLocalDepth = depth
      return
    }
    if (prevLocalDepth === depth) return
    prevLocalDepth = depth
    if (snapshot && isLocal) {
      untrack(() => applySubgraph(true))
    }
  })

  // Apply shared force updates (debounced so slider dragging stays smooth).
  let prevForcesKey = ''
  $effect(() => {
    const f = sharedPrefs.forces
    const key = `${f.repulsion}:${f.linkDistance}:${f.linkSpring}:${f.gravity}`
    if (!prevForcesKey) {
      prevForcesKey = key
      return
    }
    if (prevForcesKey === key) return
    prevForcesKey = key
    if (forceTimer !== null) window.clearTimeout(forceTimer)
    const nextForces: GraphForces = { ...f }
    forceTimer = window.setTimeout(() => {
      forceTimer = null
      engine?.setForces(nextForces)
    }, 60)
  })

  $effect(() => {
    const arrows = sharedPrefs.showArrows
    engine?.setShowArrows(arrows)
  })

  $effect(() => {
    const fade = sharedPrefs.textFadeThreshold
    engine?.setTextFadeThreshold(fade)
  })

  $effect(() => {
    const cap = fpsCap
    engine?.setFpsCap(cap)
  })

  $effect(() => {
    const _key = themeKey
    if (!engine) return
    engine.setTheme(readGraphThemeFromDom())
  })

  $effect(() => {
    const groups = sharedPrefs.colorGroups
    // Track inner fields so inline query/color edits update both Global and Local graphs live.
    void groups.map((g) => `${g.id}:${g.query}:${g.color}`).join('|')
    engine?.setColorGroups(groups)
  })

  let emptyMessage = $derived.by(() => {
    if (webglError || errorMessage || scanning || loading) return ''
    if (!workspaceId) return 'Select a workspace to explore note connections.'
    if (isLocal && !activeNotePath) return 'Open a Markdown note to inspect its local graph.'
    if (currentSubgraph && currentSubgraph.nodeCount === 0) {
      if (!isLocal && query.trim()) return `No notes match "${query.trim()}".`
      if (isLocal) return 'The active note is not in the current graph index.'
      return 'No notes found in this workspace yet.'
    }
    return ''
  })
</script>

<section class="graph-view" class:is-local={isLocal} aria-label={isLocal ? 'Local graph' : 'Graph view'} bind:this={viewRoot}>
  <div class="graph-stage">
    <div class="graph-canvas-host" bind:this={canvasHost}></div>
    <canvas class="graph-label-layer" bind:this={labelCanvas} aria-hidden="true"></canvas>

    {#if !isLocal}
      <div class="graph-floating-controls">
        <button
          type="button"
          class="graph-tool-button graph-float-btn"
          title="Fit graph to view"
          onclick={() => engine?.fitView(250)}
        >Fit</button>

        <div class="graph-popover-anchor" bind:this={popoverWrap}>
          <button
            type="button"
            class="graph-tool-button graph-tool-icon graph-float-btn"
            class:active={settingsOpen}
            aria-label="Graph display settings"
            aria-expanded={settingsOpen}
            title="Graph settings"
            onclick={() => { settingsOpen = !settingsOpen }}
          >
            <Icon name="settings" size={15} />
          </button>

          {#if settingsOpen}
            <div
              class="graph-popover"
              role="dialog"
              aria-label="Graph settings"
              style:--graph-popover-max-h={popoverMaxHeight !== null ? `${popoverMaxHeight}px` : undefined}
            >
              <div class="graph-popover-section">
                <button
                  type="button"
                  class="graph-section-toggle"
                  aria-expanded={sectionsOpen.filters}
                  onclick={() => { sectionsOpen.filters = !sectionsOpen.filters }}
                >
                  <span class="graph-section-chevron" aria-hidden="true">{sectionsOpen.filters ? '▾' : '▸'}</span>
                  <span class="graph-popover-title">Filters</span>
                  {#if parsedTokens.length > 0}
                    <span class="graph-section-badge">{parsedTokens.length}</span>
                  {/if}
                </button>
                {#if sectionsOpen.filters}
                  <div class="graph-section-body">
                    <div class="graph-filter-wrap">
                      <span class="graph-filter-icon" aria-hidden="true"><Icon name="search" size={14} /></span>
                      <input
                        class="graph-filter-input"
                        type="search"
                        aria-label="Filter graph nodes"
                        placeholder="Filter nodes…"
                        bind:value={query}
                      />
                      <button
                        type="button"
                        class="graph-filter-help-btn"
                        aria-label="Filter syntax examples"
                        aria-expanded={showFilterExamples}
                        title="Show filter examples"
                        onclick={() => { showFilterExamples = !showFilterExamples }}
                      >?</button>
                    </div>
                    {#if showFilterExamples}
                      <p class="graph-filter-examples">Combine rules with spaces: <code>+#tag</code>, <code>-#tag</code>, <code>path:docs/</code>, <code>name:note</code>, <code>-orphans</code>, <code>-unresolved</code>.</p>
                    {/if}
                    {#if parsedTokens.length > 0}
                      <div class="graph-query-tokens" aria-label="Active graph filters">
                        {#each parsedTokens as tok, idx (`${idx}:${tok.raw}`)}
                          <span class="graph-query-token" class:is-exclude={tok.sign === 'exclude'}>{tok.sign === 'exclude' ? '-' : '+'}{tok.raw.replace(/^[+-]/, '')}</span>
                        {/each}
                      </div>
                    {/if}
                    <label class="graph-toggle-row">
                      <span>Orphans</span>
                      <input type="checkbox" bind:checked={sharedPrefs.showOrphans} />
                    </label>
                    <label class="graph-toggle-row">
                      <span>Unresolved links</span>
                      <input type="checkbox" bind:checked={sharedPrefs.showUnresolved} />
                    </label>
                  </div>
                {/if}
              </div>

              <div class="graph-popover-section">
                <button
                  type="button"
                  class="graph-section-toggle"
                  aria-expanded={sectionsOpen.groups}
                  onclick={() => { sectionsOpen.groups = !sectionsOpen.groups }}
                >
                  <span class="graph-section-chevron" aria-hidden="true">{sectionsOpen.groups ? '▾' : '▸'}</span>
                  <span class="graph-popover-title">Groups</span>
                  {#if sharedPrefs.colorGroups.length > 0}
                    <span class="graph-section-badge">{sharedPrefs.colorGroups.length}</span>
                  {/if}
                </button>
                {#if sectionsOpen.groups}
                  <div class="graph-section-body">
                    <div class="graph-groups-header">
                      <span class="graph-groups-hint">First matching rule wins</span>
                      <button type="button" class="graph-group-add-btn" onclick={addColorGroup}>+ New</button>
                    </div>
                    {#if sharedPrefs.colorGroups.length === 0}
                      <p class="graph-groups-empty">Match by tag, path, name, or state.</p>
                    {:else}
                      <div class="graph-groups-list">
                        {#each sharedPrefs.colorGroups as group (group.id)}
                          <div class="graph-group-row">
                            <input
                              type="color"
                              class="graph-group-color"
                              aria-label="Group color"
                              value={group.color}
                              oninput={(e) => updateColorGroup(group.id, { color: e.currentTarget.value })}
                            />
                            <input
                              type="text"
                              class="graph-group-query"
                              aria-label="Group query"
                              placeholder="e.g. path:daily/"
                              value={group.query}
                              oninput={(e) => updateColorGroup(group.id, { query: e.currentTarget.value })}
                            />
                            <button
                              type="button"
                              class="graph-group-remove"
                              aria-label="Remove color group"
                              title="Remove group"
                              onclick={() => removeColorGroup(group.id)}
                            >×</button>
                          </div>
                        {/each}
                      </div>
                    {/if}
                  </div>
                {/if}
              </div>

              <div class="graph-popover-section">
                <button
                  type="button"
                  class="graph-section-toggle"
                  aria-expanded={sectionsOpen.display}
                  onclick={() => { sectionsOpen.display = !sectionsOpen.display }}
                >
                  <span class="graph-section-chevron" aria-hidden="true">{sectionsOpen.display ? '▾' : '▸'}</span>
                  <span class="graph-popover-title">Display</span>
                </button>
                {#if sectionsOpen.display}
                  <div class="graph-section-body">
                    <label class="graph-toggle-row">
                      <span>Arrows</span>
                      <input type="checkbox" bind:checked={sharedPrefs.showArrows} />
                    </label>
                    <label class="graph-slider-row">
                      <span class="graph-slider-label"><span>Text fade</span><strong>{sharedPrefs.textFadeThreshold > 0 ? `+${sharedPrefs.textFadeThreshold.toFixed(1)}` : sharedPrefs.textFadeThreshold.toFixed(1)}</strong></span>
                      <input
                        type="range"
                        aria-label="Text fade threshold"
                        min="-3"
                        max="3"
                        step="0.1"
                        bind:value={sharedPrefs.textFadeThreshold}
                      />
                    </label>
                  </div>
                {/if}
              </div>

              <div class="graph-popover-section">
                <button
                  type="button"
                  class="graph-section-toggle"
                  aria-expanded={sectionsOpen.forces}
                  onclick={() => { sectionsOpen.forces = !sectionsOpen.forces }}
                >
                  <span class="graph-section-chevron" aria-hidden="true">{sectionsOpen.forces ? '▾' : '▸'}</span>
                  <span class="graph-popover-title">Forces</span>
                </button>
                {#if sectionsOpen.forces}
                  <div class="graph-section-body">
                    <label class="graph-slider-row">
                      <span class="graph-slider-label"><span>Repel</span><strong>{sharedPrefs.forces.repulsion.toFixed(2)}</strong></span>
                      <input
                        type="range"
                        min="0.1"
                        max="3.0"
                        step="0.05"
                        value={sharedPrefs.forces.repulsion}
                        oninput={(e) => handleForceInput('repulsion', Number(e.currentTarget.value))}
                      />
                    </label>
                    <label class="graph-slider-row">
                      <span class="graph-slider-label"><span>Link distance</span><strong>{Math.round(sharedPrefs.forces.linkDistance)}</strong></span>
                      <input
                        type="range"
                        min="5"
                        max="60"
                        step="1"
                        value={sharedPrefs.forces.linkDistance}
                        oninput={(e) => handleForceInput('linkDistance', Number(e.currentTarget.value))}
                      />
                    </label>
                    <label class="graph-slider-row">
                      <span class="graph-slider-label"><span>Link force</span><strong>{sharedPrefs.forces.linkSpring.toFixed(2)}</strong></span>
                      <input
                        type="range"
                        min="0.1"
                        max="2.5"
                        step="0.05"
                        value={sharedPrefs.forces.linkSpring}
                        oninput={(e) => handleForceInput('linkSpring', Number(e.currentTarget.value))}
                      />
                    </label>
                    <label class="graph-slider-row">
                      <span class="graph-slider-label"><span>Center force</span><strong>{sharedPrefs.forces.gravity.toFixed(2)}</strong></span>
                      <input
                        type="range"
                        min="0"
                        max="1.0"
                        step="0.02"
                        value={sharedPrefs.forces.gravity}
                        oninput={(e) => handleForceInput('gravity', Number(e.currentTarget.value))}
                      />
                    </label>
                    <div class="graph-popover-actions">
                      <button type="button" class="graph-tool-button" onclick={resetForces}>Reset forces</button>
                    </div>
                  </div>
                {/if}
              </div>
            </div>
          {/if}
        </div>
      </div>
    {/if}

    {#if webglError}
      <div class="graph-overlay-message" role="alert">
        <h3>Graph view unavailable</h3>
        <p>{webglError}</p>
      </div>
    {:else if errorMessage}
      <div class="graph-overlay-message" role="alert">
        <h3>Could not load graph</h3>
        <p>{errorMessage}</p>
        {#if workspaceId}
          <button type="button" class="graph-tool-button" onclick={() => workspaceId && void loadGraphData(workspaceId)}>Retry</button>
        {/if}
      </div>
    {:else if scanning}
      <div class="graph-overlay-message" aria-live="polite">
        <h3>Index scanning...</h3>
        <p>Building workspace links. Graph view will appear automatically when ready.</p>
      </div>
    {:else if loading}
      <div class="graph-overlay-message" aria-live="polite">
        <p>Loading graph...</p>
      </div>
    {:else if emptyMessage}
      <div class="graph-overlay-message" aria-live="polite">
        <p>{emptyMessage}</p>
      </div>
    {/if}

  </div>
  <footer class="graph-status-bar graph-status-pill" aria-live="polite">
    <span class="graph-status-counts">
      <span class="graph-status-dot" class:busy={scanning || loading || !stats.settled} aria-hidden="true"></span>
      {#if isLocal}
        <span>{stats.nodeCount} {stats.nodeCount === 1 ? 'note' : 'notes'} · {stats.edgeCount} {stats.edgeCount === 1 ? 'link' : 'links'}</span>
      {:else}
        <span>{stats.nodeCount} {stats.nodeCount === 1 ? 'note' : 'notes'} · {stats.edgeCount} {stats.edgeCount === 1 ? 'link' : 'links'} · FPS cap {stats.fpsCap}</span>
      {/if}
    </span>
  </footer>
</section>
