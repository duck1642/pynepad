import type {
  AppearancePatch,
  DeletionMode,
  LinkUpdateScope,
  NoteMode,
  SupportedDeletionMode,
} from '../sharedTypes'
import type { AppearanceState } from './bridgeTypes'
import {
  defaultAppearance,
  markdownColorVarMap,
  normalizeAppearance,
  toCssFontStack,
} from './appearance'
import { validateTemplateDateFormat } from './templates'

export type WorkspaceNoticeKind = 'info' | 'progress' | 'warning' | 'error'

export interface WorkspaceSettingsDeps {
  getWorkspaceId: () => string | null
  isLoadingWorkspace: () => boolean
  isMoving: () => boolean
  isTabsLocked: () => boolean
  isSettingsTabOpen: () => boolean
  setSettingsMessage: (text: string) => void
  setWorkspaceMessage: (text: string, kind?: WorkspaceNoticeKind) => void
  clearWorkspaceMessage: () => void
}

export interface WorkspacePreferencesPayload {
  automatic_link_update?: boolean
  link_update_scope?: string
  new_notes_folder?: string
  attachment_folder?: string
  default_note_mode?: NoteMode
  templates_folder?: string | null
  template_date_format?: string
  template_time_format?: string
  deletion_mode?: string
  appearance: Parameters<typeof normalizeAppearance>[0]
}

export class WorkspaceSettingsController {
  appearance = $state<AppearanceState>(defaultAppearance)
  appearanceSaving = $state(false)
  private committedAppearance: AppearanceState = defaultAppearance
  private pendingAppearancePatches: { id: string; patch: AppearancePatch }[] = []
  private appearanceSaveQueue: Promise<void> = Promise.resolve()

  creationFolder = $state('')
  creationFolderInput = $state('.')
  folderSettingsMessage = $state('')

  attachmentFolder = $state('.attachments')
  attachmentFolderInput = $state('.attachments')
  attachmentFolderSaving = $state(false)
  attachmentFolderMessage = $state('')

  defaultNoteMode = $state<NoteMode>('live')
  defaultNoteModeSaving = $state(false)
  defaultNoteModeError = $state('')

  templatesFolder = $state<string | null>(null)
  templateDateFormat = $state('YYYY-MM-DD')
  templateTimeFormat = $state('HH:mm')
  templateSettingsSaving = $state(false)
  templateSettingsMessage = $state('')

  deletionMode = $state<DeletionMode>('recycle_bin')
  deletionModeSaving = $state(false)
  deletionModeMessage = $state('')

  automaticLinkUpdate = $state(true)
  automaticLinkUpdateSaving = $state(false)
  linkUpdateScope = $state<LinkUpdateScope>('skip_hidden')
  linkUpdateScopeSaving = $state(false)
  linkUpdateMessage = $state('')

  private deps: WorkspaceSettingsDeps

  constructor(deps: WorkspaceSettingsDeps) {
    this.deps = deps
  }

  reset() {
    this.folderSettingsMessage = ''
    this.appearance = { ...defaultAppearance, file_icons: { set: 'minimal', extensions: {} } }
    this.committedAppearance = this.appearance
    this.pendingAppearancePatches = []
    this.appearanceSaving = false
    this.creationFolder = ''
    this.creationFolderInput = '.'
    this.attachmentFolder = '.attachments'
    this.attachmentFolderInput = '.attachments'
    this.attachmentFolderSaving = false
    this.attachmentFolderMessage = ''
    this.defaultNoteMode = 'live'
    this.defaultNoteModeSaving = false
    this.defaultNoteModeError = ''
    this.templatesFolder = null
    this.templateDateFormat = 'YYYY-MM-DD'
    this.templateTimeFormat = 'HH:mm'
    this.templateSettingsSaving = false
    this.templateSettingsMessage = ''
    this.deletionMode = 'recycle_bin'
    this.deletionModeSaving = false
    this.deletionModeMessage = ''
    this.automaticLinkUpdate = true
    this.automaticLinkUpdateSaving = false
    this.linkUpdateScope = 'skip_hidden'
    this.linkUpdateScopeSaving = false
    this.linkUpdateMessage = ''
  }

  applyLoadedPreferences(preferences: WorkspacePreferencesPayload) {
    this.automaticLinkUpdate = preferences.automatic_link_update !== false
    this.linkUpdateScope = preferences.link_update_scope === 'include_hidden' ? 'include_hidden' : 'skip_hidden'
    this.creationFolder = !preferences.new_notes_folder || preferences.new_notes_folder === '.' ? '' : preferences.new_notes_folder
    this.creationFolderInput = preferences.new_notes_folder || '.'
    this.attachmentFolder = preferences.attachment_folder || '.attachments'
    this.attachmentFolderInput = this.attachmentFolder
    this.defaultNoteMode = preferences.default_note_mode ?? 'live'
    this.templatesFolder = preferences.templates_folder ?? null
    this.templateDateFormat = preferences.template_date_format || 'YYYY-MM-DD'
    this.templateTimeFormat = preferences.template_time_format || 'HH:mm'
    this.deletionMode = preferences.deletion_mode === 'permanent' || preferences.deletion_mode === 'custom_folder'
      ? preferences.deletion_mode
      : 'recycle_bin'
    this.appearance = normalizeAppearance(preferences.appearance)
    this.committedAppearance = this.appearance
    this.pendingAppearancePatches = []
  }

  applyAppearanceStyles(root: HTMLElement) {
    const appearance = this.appearance
    root.dataset.surface = appearance.surface_mode
    root.style.setProperty('--page-width', appearance.page_width)
    root.style.setProperty('--font-body', toCssFontStack('body', appearance.fonts.body))
    root.style.setProperty('--font-mono', toCssFontStack('monospace', appearance.fonts.monospace))
    root.style.setProperty('--font-size-body', `${appearance.font_sizes.body}px`)
    root.style.setProperty('--font-size-mono', `${appearance.font_sizes.monospace}px`)
    root.style.setProperty('--font-weight-body', String(appearance.font_weights.body))
    root.style.setProperty('--font-weight-mono', String(appearance.font_weights.monospace))

    const activeOverrides = appearance.theme_overrides[appearance.theme] ?? {}
    for (const [role, cssVar] of markdownColorVarMap) {
      const value = activeOverrides[role]
      if (typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value)) {
        root.style.setProperty(cssVar, value)
      } else {
        root.style.removeProperty(cssVar)
      }
    }

    const md = appearance.markdown
    root.style.setProperty('--md-task-decoration', md.strike_completed ? 'line-through' : 'none')
    root.style.setProperty('--md-link-decoration', md.link_underline ? 'underline' : 'none')
    if (md.heading_font && md.heading_font.length > 0) {
      root.style.setProperty('--md-heading-font', toCssFontStack('body', md.heading_font))
    } else {
      root.style.removeProperty('--md-heading-font')
    }
    if (md.heading_weight !== null) {
      root.style.setProperty('--md-heading-weight', String(md.heading_weight))
    } else {
      root.style.removeProperty('--md-heading-weight')
    }
    root.style.setProperty('--md-heading-style', md.heading_italic ? 'italic' : 'normal')
    if (md.blockquote_weight !== null) {
      root.style.setProperty('--md-blockquote-weight', String(md.blockquote_weight))
    } else {
      root.style.removeProperty('--md-blockquote-weight')
    }
    root.style.setProperty('--md-blockquote-style', md.blockquote_italic ? 'italic' : 'normal')
    root.style.setProperty(
      '--md-table-stripe-bg',
      md.table_striped ? 'color-mix(in srgb, var(--ink) 4.5%, transparent)' : 'transparent',
    )
    root.style.setProperty(
      '--md-frontmatter-font',
      md.frontmatter_font === 'body'
        ? 'var(--font-body)'
        : md.frontmatter_font === 'mono'
          ? 'var(--font-mono)'
          : 'var(--font-ui)',
    )
  }

  setAppearance(patch: AppearancePatch): Promise<void> {
    const api = window.pywebview?.api
    const id = this.deps.getWorkspaceId()
    if (!api || !id) return Promise.resolve()
    const entry = { id, patch }
    this.pendingAppearancePatches.push(entry)
    this.appearanceSaving = true
    this.appearance = { ...this.appearance, ...patch }
    this.deps.clearWorkspaceMessage()
    this.deps.setSettingsMessage('')
    const run = async () => {
      try {
        if (id !== this.deps.getWorkspaceId()) return
        await api.set_workspace_appearance(id, patch)
        if (id === this.deps.getWorkspaceId()) {
          this.committedAppearance = { ...this.committedAppearance, ...patch }
        }
      } catch (error) {
        const index = this.pendingAppearancePatches.indexOf(entry)
        if (index !== -1) this.pendingAppearancePatches.splice(index, 1)
        if (id === this.deps.getWorkspaceId()) {
          let next = { ...this.committedAppearance }
          for (const queued of this.pendingAppearancePatches) {
            if (queued.id === id) next = { ...next, ...queued.patch }
          }
          this.appearance = next
          this.deps.setSettingsMessage('Could not save appearance settings.')
          if (!this.deps.isSettingsTabOpen()) {
            this.deps.setWorkspaceMessage('Could not save appearance settings.')
          }
        }
        console.error(error)
        return
      } finally {
        const index = this.pendingAppearancePatches.indexOf(entry)
        if (index !== -1) this.pendingAppearancePatches.splice(index, 1)
        if (this.pendingAppearancePatches.length === 0) this.appearanceSaving = false
      }
    }
    this.appearanceSaveQueue = this.appearanceSaveQueue.then(run, run)
    return this.appearanceSaveQueue
  }

  async setDefaultNoteMode(mode: NoteMode) {
    const api = window.pywebview?.api
    const id = this.deps.getWorkspaceId()
    if (!api || !id || this.deps.isLoadingWorkspace() || this.defaultNoteModeSaving || mode === this.defaultNoteMode) return
    this.defaultNoteModeSaving = true
    this.defaultNoteModeError = ''
    try {
      await api.set_default_note_mode(id, mode)
      if (id === this.deps.getWorkspaceId()) this.defaultNoteMode = mode
    } catch (error) {
      if (id === this.deps.getWorkspaceId()) this.defaultNoteModeError = 'Could not save the default Markdown note mode.'
      console.error(error)
    } finally {
      if (id === this.deps.getWorkspaceId()) this.defaultNoteModeSaving = false
    }
  }

  async setDeletionMode(mode: SupportedDeletionMode) {
    const api = window.pywebview?.api
    const id = this.deps.getWorkspaceId()
    if (!api?.set_deletion_mode || !id || this.deletionModeSaving || this.deps.isMoving() || this.deps.isTabsLocked()) return
    this.deletionModeSaving = true
    this.deletionModeMessage = ''
    try {
      await api.set_deletion_mode(id, mode)
      if (id !== this.deps.getWorkspaceId()) return
      this.deletionMode = mode
      this.deletionModeMessage = 'Deletion mode saved.'
    } catch (error) {
      if (id === this.deps.getWorkspaceId()) this.deletionModeMessage = 'Could not save deletion mode.'
      console.error(error)
    } finally {
      if (id === this.deps.getWorkspaceId()) this.deletionModeSaving = false
    }
  }

  async setAutomaticLinkUpdate(enabled: boolean) {
    const api = window.pywebview?.api
    const id = this.deps.getWorkspaceId()
    if (!api?.set_automatic_link_update || !id || this.automaticLinkUpdateSaving || this.deps.isMoving() || this.deps.isTabsLocked()) return
    this.automaticLinkUpdateSaving = true
    this.linkUpdateMessage = ''
    try {
      await api.set_automatic_link_update(id, enabled)
      if (id !== this.deps.getWorkspaceId()) return
      this.automaticLinkUpdate = enabled
      this.linkUpdateMessage = enabled ? 'Automatic link updates enabled.' : 'Automatic link updates disabled.'
    } catch (error) {
      if (id === this.deps.getWorkspaceId()) this.linkUpdateMessage = 'Could not save automatic link update setting.'
      console.error(error)
    } finally {
      if (id === this.deps.getWorkspaceId()) this.automaticLinkUpdateSaving = false
    }
  }

  async setLinkUpdateScope(scope: LinkUpdateScope) {
    const api = window.pywebview?.api
    const id = this.deps.getWorkspaceId()
    if (!api?.set_link_update_scope || !id || this.linkUpdateScopeSaving || this.deps.isMoving() || this.deps.isTabsLocked()) return
    this.linkUpdateScopeSaving = true
    this.linkUpdateMessage = ''
    try {
      await api.set_link_update_scope(id, scope)
      if (id !== this.deps.getWorkspaceId()) return
      this.linkUpdateScope = scope
      this.linkUpdateMessage = 'Link update scope saved.'
    } catch (error) {
      if (id === this.deps.getWorkspaceId()) this.linkUpdateMessage = 'Could not save link update scope.'
      console.error(error)
    } finally {
      if (id === this.deps.getWorkspaceId()) this.linkUpdateScopeSaving = false
    }
  }

  async saveCreationFolder() {
    const id = this.deps.getWorkspaceId()
    if (!id) return
    try {
      const folder = this.creationFolderInput.trim() || '.'
      await window.pywebview?.api?.set_new_items_folder(id, folder)
      if (id !== this.deps.getWorkspaceId()) return
      this.creationFolder = folder === '.' ? '' : folder
      this.creationFolderInput = folder
      this.folderSettingsMessage = 'Default folder saved.'
    } catch (error) {
      this.folderSettingsMessage = 'Choose an existing folder inside the workspace.'
      console.error(error)
    }
  }

  async saveAttachmentFolder(folder?: string): Promise<void> {
    const api = window.pywebview?.api
    const id = this.deps.getWorkspaceId()
    if (!api?.set_attachment_folder || !id || this.attachmentFolderSaving) return
    const requested = (folder ?? this.attachmentFolderInput).trim()
    this.attachmentFolderSaving = true
    this.attachmentFolderMessage = ''
    try {
      const savedFolder = await api.set_attachment_folder(id, requested || null)
      if (id !== this.deps.getWorkspaceId()) return
      this.attachmentFolder = savedFolder
      this.attachmentFolderInput = savedFolder
      this.attachmentFolderMessage = 'Attachment folder saved.'
    } catch (error) {
      if (id === this.deps.getWorkspaceId()) {
        this.attachmentFolderMessage = 'Choose a workspace-relative folder without links or parent traversal.'
      }
      console.error(error)
    } finally {
      if (id === this.deps.getWorkspaceId()) this.attachmentFolderSaving = false
    }
  }

  async saveTemplateSettings(folder: string, dateFormat: string, timeFormat: string): Promise<boolean> {
    const api = window.pywebview?.api
    const id = this.deps.getWorkspaceId()
    if (!api?.set_template_settings || !id || this.templateSettingsSaving) return false
    this.templateSettingsMessage = ''
    const dateFormatError = validateTemplateDateFormat(dateFormat)
    if (dateFormatError) {
      const message = `Date format: ${dateFormatError}`
      this.templateSettingsMessage = message
      if (!this.deps.isSettingsTabOpen()) this.deps.setWorkspaceMessage(message, 'error')
      return false
    }
    const timeFormatError = validateTemplateDateFormat(timeFormat)
    if (timeFormatError) {
      const message = `Time format: ${timeFormatError}`
      this.templateSettingsMessage = message
      if (!this.deps.isSettingsTabOpen()) this.deps.setWorkspaceMessage(message, 'error')
      return false
    }
    this.templateSettingsSaving = true
    try {
      const result = await api.set_template_settings(id, folder.trim() || null, dateFormat, timeFormat)
      if (id !== this.deps.getWorkspaceId()) return false
      this.templatesFolder = result.templates_folder
      this.templateDateFormat = result.template_date_format
      this.templateTimeFormat = result.template_time_format
      this.templateSettingsMessage = 'Template settings saved.'
      return true
    } catch (error) {
      if (id === this.deps.getWorkspaceId()) {
        const message = error instanceof Error
          ? error.message
          : 'Could not save template settings. Check the folder and date/time formats.'
        this.templateSettingsMessage = message
        if (!this.deps.isSettingsTabOpen()) this.deps.setWorkspaceMessage(message, 'error')
      }
      console.error(error)
      return false
    } finally {
      if (id === this.deps.getWorkspaceId()) this.templateSettingsSaving = false
    }
  }
}
