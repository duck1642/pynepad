import { DEFAULT_HIGHLIGHT_COLORS, type HighlightColor } from '../editor/highlightSyntax'
import type { EditorPreferences, InterfaceFont } from '../sharedTypes'
import { defaultEditorPreferences } from './appearance'
import { resolvePalettePrefixes } from './paletteModes'
import { resolveShortcuts } from './shortcuts'

export interface AppSettingsDeps {
  onSettingsMessage: (text: string) => void
}

export class AppSettingsController {
  blockedExtensions = $state('')
  blockedMessage = $state('')
  blockedSaving = $state(false)
  private blockedPendingCount = 0
  private blockedSaveQueue: Promise<boolean> = Promise.resolve(true)

  editorPreferences = $state<EditorPreferences>(defaultEditorPreferences)
  editorPreferencesLoaded = $state(false)
  editorPreferenceSaving = $state<Partial<Record<keyof EditorPreferences, boolean>>>({})

  debugEnabled = $state(false)
  debugSaving = $state(false)
  debugMessage = $state('')

  shortcutOverrides = $state<Record<string, string>>({})
  shortcutsSaving = $state(false)
  shortcutsMessage = $state('')
  effectiveShortcuts = $derived(resolveShortcuts(this.shortcutOverrides))

  palettePrefixOverrides = $state<Record<string, string>>({})
  palettePrefixesSaving = $state(false)
  palettePrefixesMessage = $state('')
  palettePrefixesError = $state(false)
  effectivePalettePrefixes = $derived(resolvePalettePrefixes(this.palettePrefixOverrides))

  zoomPercent = $state(100)
  interfaceFont = $state<InterfaceFont>({ family: ['system-ui'], size: 13, weight: 400 })
  interfaceFontSaving = $state(false)

  async setInterfaceFont(patch: Partial<InterfaceFont>) {
    const api = window.pywebview?.api
    if (!api?.set_interface_font || this.interfaceFontSaving) return
    const next = { ...this.interfaceFont, ...patch }
    this.interfaceFontSaving = true
    this.deps.onSettingsMessage('')
    try {
      await api.set_interface_font(next)
      this.interfaceFont = next
    } catch {
      this.deps.onSettingsMessage('Could not save interface font.')
    } finally {
      this.interfaceFontSaving = false
    }
  }

  tabSize = $state(4)
  tabSizeSaving = $state(false)
  tabSizeMessage = $state('')

  graphFps = $state(60)
  graphFpsSaving = $state(false)
  graphFpsMessage = $state('')

  selectionToolbar = $state<{ mode: 'off' | 'auto' | 'context'; delay: number }>({ mode: 'off', delay: 500 })
  selectionToolbarSaving = $state(false)
  selectionToolbarMessage = $state('')

  highlightColors = $state<HighlightColor[]>(DEFAULT_HIGHLIGHT_COLORS.map((item) => ({ ...item })))
  highlightColorsSaving = $state(false)
  highlightColorsMessage = $state('')

  private deps: AppSettingsDeps

  constructor(deps: AppSettingsDeps) {
    this.deps = deps
  }

  async loadAppSettings(): Promise<string[] | null> {
    const api = window.pywebview?.api
    if (!api) return null
    const settings = await api.get_settings()
    this.blockedExtensions = (settings.blocked_extensions ?? []).join(', ')
    this.editorPreferences = { ...defaultEditorPreferences, ...settings.editor }
    this.debugEnabled = settings.debug ?? false
    this.shortcutOverrides = settings.shortcuts ?? {}
    this.palettePrefixOverrides = settings.palette_prefixes ?? {}
    this.zoomPercent = typeof settings.zoom === 'number' ? settings.zoom : 100
    if (settings.interface_font) this.interfaceFont = settings.interface_font
    this.tabSize = typeof settings.tab_size === 'number' ? settings.tab_size : 4
    this.graphFps = typeof settings.graph_fps === 'number'
      ? Math.max(30, Math.min(144, Math.round(settings.graph_fps)))
      : 60
    this.selectionToolbar = settings.selection_toolbar ?? { mode: 'off', delay: 500 }
    this.highlightColors = Array.isArray(settings.highlight_colors) && settings.highlight_colors.length > 0
      ? settings.highlight_colors
      : DEFAULT_HIGHLIGHT_COLORS.map((item) => ({ ...item }))
    this.editorPreferencesLoaded = true
    return settings.workspaces
  }

  refreshZoom() {
    void window.pywebview?.api?.get_zoom?.().then((val) => {
      if (typeof val === 'number') this.zoomPercent = val
    }).catch(() => {})
  }

  async handleZoomIn() {
    const api = window.pywebview?.api
    if (!api?.zoom_in) return
    try {
      const next = await api.zoom_in()
      if (typeof next === 'number') this.zoomPercent = next
    } catch (error) { console.error(error) }
  }

  async handleZoomOut() {
    const api = window.pywebview?.api
    if (!api?.zoom_out) return
    try {
      const next = await api.zoom_out()
      if (typeof next === 'number') this.zoomPercent = next
    } catch (error) { console.error(error) }
  }

  async handleResetZoom() {
    const api = window.pywebview?.api
    if (!api?.reset_zoom) return
    try {
      const next = await api.reset_zoom()
      if (typeof next === 'number') this.zoomPercent = next
    } catch (error) { console.error(error) }
  }

  async updateSelectionToolbar(next: { mode: 'off' | 'auto' | 'context'; delay: number }) {
    const api = window.pywebview?.api
    if (!api?.set_selection_toolbar || this.selectionToolbarSaving) return
    this.selectionToolbarSaving = true
    this.selectionToolbarMessage = ''
    try { this.selectionToolbar = await api.set_selection_toolbar(next.mode, next.delay) }
    catch (error) { this.selectionToolbarMessage = 'Could not save selection toolbar settings.'; console.error(error) }
    finally { this.selectionToolbarSaving = false }
  }

  async updateHighlightColors(next: HighlightColor[]) {
    const api = window.pywebview?.api
    if (!api?.set_highlight_colors || this.highlightColorsSaving) return
    this.highlightColorsSaving = true
    this.highlightColorsMessage = ''
    try { this.highlightColors = await api.set_highlight_colors(next) }
    catch (error) {
      this.highlightColorsMessage = error instanceof Error ? error.message : 'Could not save highlight colors.'
      console.error(error)
    } finally { this.highlightColorsSaving = false }
  }

  async updateTabSize(nextSize: number) {
    const clamped = Math.max(2, Math.min(8, Math.round(nextSize)))
    const api = window.pywebview?.api
    if (!api?.set_tab_size) {
      this.tabSize = clamped
      return
    }
    if (this.tabSizeSaving) return
    this.tabSizeSaving = true
    this.tabSizeMessage = ''
    try {
      const saved = await api.set_tab_size(clamped)
      this.tabSize = typeof saved === 'number' ? saved : clamped
    } catch (error) {
      this.tabSizeMessage = 'Could not save tab size.'
      console.error(error)
    } finally {
      this.tabSizeSaving = false
    }
  }

  async updateGraphFps(nextFps: number) {
    const clamped = Math.max(30, Math.min(144, Math.round(nextFps)))
    const api = window.pywebview?.api
    if (!api?.set_graph_fps) {
      this.graphFps = clamped
      return
    }
    if (this.graphFpsSaving) return
    this.graphFpsSaving = true
    this.graphFpsMessage = ''
    try {
      const saved = await api.set_graph_fps(clamped)
      this.graphFps = typeof saved === 'number' ? Math.max(30, Math.min(144, Math.round(saved))) : clamped
    } catch (error) {
      this.graphFpsMessage = 'Could not save graph frame rate.'
      console.error(error)
    } finally {
      this.graphFpsSaving = false
    }
  }

  async updateShortcuts(nextOverrides: Record<string, string>) {
    const api = window.pywebview?.api
    if (!api?.set_shortcuts || this.shortcutsSaving) return
    this.shortcutsSaving = true
    this.shortcutsMessage = ''
    try {
      const saved = await api.set_shortcuts(nextOverrides)
      this.shortcutOverrides = saved ?? nextOverrides
      this.shortcutsMessage = 'Shortcuts saved.'
    } catch (error) {
      this.shortcutsMessage = 'Could not save keyboard shortcuts.'
      console.error(error)
    } finally {
      this.shortcutsSaving = false
    }
  }

  async updatePalettePrefixes(nextOverrides: Record<string, string>) {
    const api = window.pywebview?.api
    if (!api?.set_palette_prefixes || this.palettePrefixesSaving) return
    this.palettePrefixesSaving = true
    this.palettePrefixesMessage = ''
    this.palettePrefixesError = false
    try {
      const saved = await api.set_palette_prefixes(nextOverrides)
      this.palettePrefixOverrides = saved ?? nextOverrides
      this.palettePrefixesMessage = 'Search prefixes saved.'
      this.palettePrefixesError = false
    } catch (error) {
      this.palettePrefixesError = true
      this.palettePrefixesMessage = error instanceof Error && error.message ? error.message : 'Could not save search prefixes.'
      console.error(error)
    } finally {
      this.palettePrefixesSaving = false
    }
  }

  async setDebug(input: HTMLInputElement) {
    const api = window.pywebview?.api
    if (!api || this.debugSaving) return
    const enabled = input.checked
    this.debugSaving = true
    this.debugMessage = ''
    try {
      await api.set_debug(enabled)
      this.debugEnabled = enabled
      this.debugMessage = 'Restart the application to apply this change.'
    } catch (error) {
      input.checked = this.debugEnabled
      this.debugMessage = 'Could not save debug settings.'
      console.error(error)
    } finally { this.debugSaving = false }
  }

  async setEditorPreference(key: keyof EditorPreferences, input: HTMLInputElement) {
    const api = window.pywebview?.api
    if (!api || this.editorPreferenceSaving[key]) return
    const value = input.checked
    this.editorPreferenceSaving = { ...this.editorPreferenceSaving, [key]: true }
    this.deps.onSettingsMessage('')
    try {
      await api.set_editor_preference(key, value)
      this.editorPreferences = { ...this.editorPreferences, [key]: value }
    } catch (error) {
      input.checked = this.editorPreferences[key]
      this.deps.onSettingsMessage('Could not save editor settings.')
      console.error(error)
    } finally { this.editorPreferenceSaving = { ...this.editorPreferenceSaving, [key]: false } }
  }

  updateBlockedExtensions(transform: (current: string[]) => string[]): Promise<boolean> {
    const run = this.blockedSaveQueue.then(async () => {
      const api = window.pywebview?.api
      if (!api || !this.editorPreferencesLoaded) return false
      const current = this.blockedExtensions.split(/[\s,]+/).map((item) => item.trim()).filter(Boolean)
      const next = transform(current)
      if (next.length === current.length && next.every((item, index) => item === current[index])) return true
      this.blockedMessage = ''
      try {
        await api.set_blocked_extensions(next)
        this.blockedExtensions = next.join(', ')
        this.blockedMessage = 'Blocked extensions saved.'
        return true
      } catch (error) {
        this.blockedMessage = 'Could not save blocked extensions. Use extensions such as .exe.'
        console.error(error)
        return false
      }
    })
    this.blockedPendingCount += 1
    this.blockedSaving = true
    this.blockedSaveQueue = run.then(() => true, () => false)
    return run.finally(() => {
      this.blockedPendingCount -= 1
      this.blockedSaving = this.blockedPendingCount > 0
    })
  }
}
