import { tick } from 'svelte'
import type {
  MetadataFacetsResult,
  MetadataMalformedNote,
  MetadataNoteMatch,
} from '../sharedTypes'
import type { PaletteMode } from './paletteModes'

const DEFAULT_MAX_METADATA_BADGES = 6

export function formatMetadataPropertyKey(key: string): string {
  if (/[\s:=~"']|^#/.test(key)) {
    return `"${key.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
  }
  return key
}

export function noteBadges(
  match: MetadataNoteMatch,
  maxBadges = DEFAULT_MAX_METADATA_BADGES,
): { props: { key: string; value: string }[]; tags: string[]; overflow: number } {
  const propCap = Math.max(0, maxBadges - Math.min(match.tags.length, 3))
  const props = match.properties.slice(0, propCap)
  const tagCap = Math.max(0, maxBadges - props.length)
  const tags = match.tags.slice(0, tagCap)
  const overflow = (match.properties.length - props.length) + (match.tags.length - tags.length)
  return { props, tags, overflow }
}

export interface CommandMetadataDeps {
  getWorkspaceId: () => string | null
  getActiveMode: () => PaletteMode
  getQuery: () => string
  getPrefix: () => string
  setQueryText: (value: string) => void
  openDropdown: () => void
  focusInputAtEnd: () => void
  focusInput: () => void
}

export class CommandMetadataController {
  loading = $state(false)
  loaded = $state(false)
  queryLoaded = $state(false)
  ready = $state(true)
  results = $state<MetadataNoteMatch[]>([])
  total = $state(0)
  truncated = $state(false)
  error = $state<string | null>(null)
  awaitingValue = $state(false)
  facets = $state<MetadataFacetsResult>({ ready: true, property_keys: [], tags: [], malformed_notes: [] })
  malformed = $state<MetadataMalformedNote[]>([])
  stale = false

  private token = 0
  private timer: ReturnType<typeof setTimeout> | undefined
  private deps: CommandMetadataDeps

  constructor(deps: CommandMetadataDeps) {
    this.deps = deps
  }

  dispose() {
    clearTimeout(this.timer)
    this.timer = undefined
    this.token += 1
  }

  reset() {
    clearTimeout(this.timer)
    this.timer = undefined
    this.token += 1
    this.loading = false
    this.loaded = false
    this.queryLoaded = false
    this.ready = true
    this.results = []
    this.total = 0
    this.truncated = false
    this.error = null
    this.awaitingValue = false
    this.stale = false
    this.facets = { ready: true, property_keys: [], tags: [], malformed_notes: [] }
    this.malformed = []
  }

  runSearch(immediate = false) {
    clearTimeout(this.timer)
    this.timer = undefined
    const token = ++this.token
    const id = this.deps.getWorkspaceId()
    if (!id || this.deps.getActiveMode() !== 'metadata') return
    const query = this.deps.getQuery()
    this.error = null
    this.awaitingValue = false
    this.stale = false
    if (!query) {
      this.results = []
      this.total = 0
      this.truncated = false
      this.queryLoaded = false
      const facetsApi = window.pywebview?.api?.list_metadata_facets
      if (!facetsApi) {
        this.loading = false
        this.loaded = true
        this.ready = true
        this.error = 'Metadata filter is unavailable.'
        return
      }
      this.loading = true
      void (async () => {
        try {
          const result = await facetsApi(id)
          if (
            token !== this.token
            || id !== this.deps.getWorkspaceId()
            || this.deps.getActiveMode() !== 'metadata'
            || this.deps.getQuery() !== ''
          ) return
          this.facets = result
          this.ready = result.ready
          this.malformed = result.malformed_notes ?? []
          this.error = null
          this.loaded = true
        } catch (error) {
          if (
            token !== this.token
            || id !== this.deps.getWorkspaceId()
            || this.deps.getActiveMode() !== 'metadata'
            || this.deps.getQuery() !== ''
          ) return
          this.ready = true
          this.loaded = true
          this.error = 'Could not load metadata facets.'
          console.error(error)
        } finally {
          if (token === this.token) this.loading = false
        }
      })()
      return
    }
    const queryApi = window.pywebview?.api?.query_note_metadata
    if (!queryApi) {
      this.loading = false
      this.queryLoaded = true
      this.ready = true
      this.results = []
      this.total = 0
      this.truncated = false
      this.malformed = []
      this.error = 'Metadata filter is unavailable.'
      return
    }
    this.loading = true
    const execute = async () => {
      try {
        const result = await queryApi(id, query)
        if (
          token !== this.token
          || id !== this.deps.getWorkspaceId()
          || this.deps.getActiveMode() !== 'metadata'
          || this.deps.getQuery() !== query
        ) return
        this.ready = result.ready
        this.results = result.results ?? []
        this.total = result.total ?? this.results.length
        this.truncated = Boolean(result.truncated)
        this.error = result.error ?? null
        this.malformed = result.malformed_notes ?? []
        this.queryLoaded = true
      } catch (error) {
        if (
          token !== this.token
          || id !== this.deps.getWorkspaceId()
          || this.deps.getActiveMode() !== 'metadata'
          || this.deps.getQuery() !== query
        ) return
        this.ready = true
        this.queryLoaded = true
        this.results = []
        this.total = 0
        this.truncated = false
        this.error = 'Metadata search failed.'
        console.error(error)
      } finally {
        if (token === this.token) this.loading = false
      }
    }
    if (immediate) {
      void execute()
    } else {
      this.timer = setTimeout(() => {
        this.timer = undefined
        void execute()
      }, 120)
    }
  }

  async applyPropertyFacet(key: string) {
    clearTimeout(this.timer)
    this.timer = undefined
    this.token += 1
    this.loading = false
    this.queryLoaded = false
    this.results = []
    this.total = 0
    this.truncated = false
    this.error = null
    this.awaitingValue = true
    const token = `${formatMetadataPropertyKey(key)}=`
    const trimmed = this.deps.getQuery()
    this.deps.setQueryText(`${this.deps.getPrefix()}${trimmed ? `${trimmed} ${token}` : token}`)
    this.deps.openDropdown()
    await tick()
    this.deps.focusInputAtEnd()
  }

  async applyTagFacet(tag: string) {
    const token = `#${tag}`
    const trimmed = this.deps.getQuery()
    if (this.awaitingValue && trimmed) {
      this.deps.setQueryText(`${this.deps.getPrefix()}${token} ${trimmed}`)
      this.deps.openDropdown()
      await tick()
      this.deps.focusInputAtEnd()
      return
    }
    this.deps.setQueryText(`${this.deps.getPrefix()}${trimmed ? `${trimmed} ${token}` : token}`)
    this.deps.openDropdown()
    this.runSearch(true)
    await tick()
    this.deps.focusInput()
  }
}
