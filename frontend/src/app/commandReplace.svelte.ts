import type {
  ContentSearchCaseMode,
  ReplaceFailure,
  ReplacePreviewResponse,
  ReplaceTarget,
  SearchSnapshot,
} from '../sharedTypes'
import type { PaletteMode } from './paletteModes'

export interface CommandReplaceDeps {
  getWorkspaceId: () => string | null
  getActiveMode: () => PaletteMode
  getRawQuery: () => string
  getCaseMode: () => ContentSearchCaseMode
  getRegexMode: () => boolean
  getPathFilter: () => string | null
  getExtensions: () => string[] | null
  getDirtySnapshots: () => SearchSnapshot[]
  onFilesReplaced: (paths: string[]) => void
  onAfterApplySearch: () => void
  openDropdown: () => void
}

export class CommandReplaceController {
  open = $state(false)
  query = $state('')
  loading = $state(false)
  applying = $state(false)
  preview = $state<ReplacePreviewResponse | null>(null)
  selected = $state<Record<string, boolean>>({})
  status = $state('')
  error = $state(false)
  failures = $state<ReplaceFailure[]>([])

  private token = 0
  private applyToken = 0
  private deps: CommandReplaceDeps

  selectedTargets = $derived<ReplaceTarget[]>(
    (this.preview?.files ?? [])
      .filter((file) => this.selected[file.path])
      .map((file) => ({ path: file.path, version: file.version })),
  )

  selectedMatchCount = $derived(
    (this.preview?.files ?? [])
      .filter((file) => this.selected[file.path])
      .reduce((sum, file) => sum + file.match_count, 0),
  )

  constructor(deps: CommandReplaceDeps) {
    this.deps = deps
  }

  reset() {
    this.token += 1
    this.applyToken += 1
    this.loading = false
    this.applying = false
    this.preview = null
    this.selected = {}
    this.status = ''
    this.error = false
    this.failures = []
  }

  clearPreview() {
    if (this.preview || this.status || this.loading) {
      this.token += 1
      this.loading = false
      this.preview = null
      this.selected = {}
      if (!this.applying) {
        this.status = ''
        this.error = false
        this.failures = []
      }
    }
  }

  toggle() {
    this.open = !this.open
    this.deps.openDropdown()
    if (!this.open) {
      this.reset()
    }
  }

  async runPreview() {
    const id = this.deps.getWorkspaceId()
    const query = this.deps.getRawQuery()
    if (!id || this.deps.getActiveMode() !== 'content' || !query || this.applying) return
    const previewApi = window.pywebview?.api?.preview_workspace_replace
    if (!previewApi) {
      this.error = true
      this.status = 'Workspace replace is unavailable.'
      return
    }
    const token = ++this.token
    this.loading = true
    this.preview = null
    this.selected = {}
    this.status = ''
    this.error = false
    this.failures = []
    const activeCaseMode = this.deps.getCaseMode()
    const activeRegexMode = this.deps.getRegexMode()
    const activePathFilter = this.deps.getPathFilter()
    const activeExtensions = this.deps.getExtensions()
    const dirtyPaths = this.deps.getDirtySnapshots().map((snapshot) => snapshot.path)
    try {
      const result = await previewApi(
        id,
        query,
        this.query,
        activeCaseMode,
        activePathFilter,
        activeExtensions,
        activeRegexMode,
        dirtyPaths,
      )
      if (token !== this.token || id !== this.deps.getWorkspaceId() || this.deps.getActiveMode() !== 'content') return
      this.preview = result
      if (result.error) {
        this.error = true
        this.status = result.error
        return
      }
      const initialSelection: Record<string, boolean> = {}
      for (const file of result.files) initialSelection[file.path] = true
      this.selected = initialSelection
      if (result.files.length === 0) {
        this.status = 'No matches to replace.'
      } else if (result.truncated) {
        this.status = 'Showing the first 500 matching files.'
      }
    } catch (error) {
      if (token === this.token && id === this.deps.getWorkspaceId()) {
        this.error = true
        this.status = 'Replace preview failed.'
      }
      console.error(error)
    } finally {
      if (token === this.token) this.loading = false
    }
  }

  async applyPreview() {
    const id = this.deps.getWorkspaceId()
    const query = this.deps.getRawQuery()
    const targets = this.selectedTargets
    if (!id || !this.preview || targets.length === 0 || this.applying) return
    const applyApi = window.pywebview?.api?.apply_workspace_replace
    if (!applyApi) {
      this.error = true
      this.status = 'Workspace replace is unavailable.'
      return
    }
    const token = ++this.applyToken
    this.applying = true
    this.error = false
    this.status = 'Applying replacements...'
    try {
      const result = await applyApi(
        id,
        query,
        this.query,
        targets,
        this.deps.getCaseMode(),
        this.deps.getRegexMode(),
      )
      if (id !== this.deps.getWorkspaceId()) return
      if (token === this.applyToken) {
        this.preview = null
        this.selected = {}
        if (result.updated.length > 0) {
          this.deps.onFilesReplaced(result.updated)
        }
        if (result.failures.length > 0) {
          this.error = true
          this.failures = result.failures
          this.status = `Replaced ${result.total_replacements} match(es) in ${result.updated.length} file(s); ${result.failures.length} file(s) failed.`
        } else {
          this.error = false
          this.status = `Replaced ${result.total_replacements} match(es) in ${result.updated.length} file(s).`
        }
        if (this.deps.getActiveMode() === 'content' && this.deps.getRawQuery().length > 0) {
          this.deps.onAfterApplySearch()
        }
      } else if (result.updated.length > 0) {
        this.deps.onFilesReplaced(result.updated)
      }
    } catch (error) {
      if (token === this.applyToken && id === this.deps.getWorkspaceId()) {
        this.error = true
        this.status = 'Replace failed.'
      }
      console.error(error)
    } finally {
      if (token === this.applyToken) this.applying = false
    }
  }
}
