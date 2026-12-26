import { tick } from 'svelte'
import type { InputPromptSpec } from '../components/InputPrompt.svelte'
import type { DocumentEditorHandle, DocumentTab } from './bridgeTypes'
import { formatTemplateDate, interpolateTemplate } from './templates'

export interface TemplatePickerState {
  token: number
  workspaceId: string
  tabKey: string
  folder: string
  files: string[]
  loading: boolean
  error: string
}

export interface TemplateControllerDeps {
  getWorkspaceId: () => string | null
  getActiveTabKey: () => string | null
  getActiveTab: () => DocumentTab | null
  getTabs: () => DocumentTab[]
  getEditor: (key: string) => DocumentEditorHandle | undefined
  isLockedOrMoving: () => boolean
  normalizePathKey: (path: string) => string
  getTemplatesFolder: () => string | null
  getDateFormat: () => string
  getTimeFormat: () => string
  saveTemplateSettings: (folder: string, dateFormat: string, timeFormat: string) => Promise<boolean>
  askInputPrompt: (spec: InputPromptSpec) => Promise<string | null>
  setWorkspaceMessage: (text: string, kind?: 'info' | 'progress' | 'warning' | 'error') => void
}

export class TemplateController {
  picker = $state<TemplatePickerState | null>(null)
  private generation = 0
  private deps: TemplateControllerDeps

  constructor(deps: TemplateControllerDeps) {
    this.deps = deps
  }

  reset() {
    this.generation += 1
    this.picker = null
  }

  async configureFolder(): Promise<boolean> {
    const id = this.deps.getWorkspaceId()
    if (!id) return false
    const value = await this.deps.askInputPrompt({
      title: 'Templates folder',
      placeholder: 'templates',
      hint: 'Workspace-relative. Leave empty to disable template insertion.',
      initialValue: this.deps.getTemplatesFolder() ?? '',
      confirmLabel: 'Save folder',
      selectMode: 'all',
    })
    if (id !== this.deps.getWorkspaceId() || value === null) return false
    return await this.deps.saveTemplateSettings(value, this.deps.getDateFormat(), this.deps.getTimeFormat())
  }

  closePicker() {
    const tabKey = this.picker?.tabKey
    this.generation += 1
    this.picker = null
    if (tabKey) void tick().then(() => this.deps.getEditor(tabKey)?.focusEditor?.())
  }

  async configureFolderFromPicker() {
    this.closePicker()
    if (await this.configureFolder() && this.deps.getTemplatesFolder()) {
      await this.openPicker()
    }
  }

  async openPicker() {
    const api = window.pywebview?.api
    const id = this.deps.getWorkspaceId()
    const tab = this.deps.getActiveTab()
    if (!api?.list_templates || !id || !tab || tab.kind !== 'markdown' || this.deps.isLockedOrMoving()) return
    if (!this.deps.getTemplatesFolder() && !(await this.configureFolder())) return
    if (!this.deps.getTemplatesFolder()) return
    if (id !== this.deps.getWorkspaceId() || tab.key !== this.deps.getActiveTabKey()) return
    const token = ++this.generation
    const picker: TemplatePickerState = {
      token,
      workspaceId: id,
      tabKey: tab.key,
      folder: this.deps.getTemplatesFolder() ?? '',
      files: [],
      loading: true,
      error: '',
    }
    this.picker = picker
    try {
      const files = await api.list_templates(id)
      if (token !== this.generation || id !== this.deps.getWorkspaceId() || tab.key !== this.deps.getActiveTabKey()) return
      this.picker = {
        ...picker,
        files: files.filter((path) => this.deps.normalizePathKey(path) !== this.deps.normalizePathKey(tab.path)),
        loading: false,
      }
    } catch (error) {
      if (token === this.generation) {
        this.picker = {
          ...picker,
          loading: false,
          error: error instanceof Error ? error.message : 'Could not list templates.',
        }
      }
    }
  }

  async insertSelected(path: string) {
    const picker = this.picker
    const api = window.pywebview?.api
    if (!picker || !api || !picker.files.includes(path)) return
    const { token, workspaceId: id, tabKey } = picker
    const tab = this.deps.getTabs().find((item) => item.key === tabKey)
    const editor = this.deps.getEditor(tabKey)
    if (!tab || tab.kind !== 'markdown' || !editor?.insertTextAtCursor) return
    if (this.deps.normalizePathKey(path) === this.deps.normalizePathKey(tab.path)) {
      this.picker = { ...picker, error: 'The current note cannot be inserted as its own template.' }
      return
    }
    try {
      const snapshot = await api.read_template(id, path)
      if (this.generation !== token || this.deps.getWorkspaceId() !== id || this.deps.getActiveTabKey() !== tabKey) return
      const title = tab.path.split(/[\\/]/).pop()?.replace(/\.md$/i, '') ?? tab.path
      const text = interpolateTemplate(snapshot.content, {
        title,
        dateFormat: this.deps.getDateFormat(),
        timeFormat: this.deps.getTimeFormat(),
        now: new Date(),
      })
      if (text.length === 0) {
        this.closePicker()
        return
      }
      if (!editor.insertTextAtCursor(text)) {
        this.picker = { ...picker, error: 'Switch to Live or Source mode before inserting a template.' }
        return
      }
      this.closePicker()
    } catch (error) {
      if (this.generation === token) {
        this.picker = {
          ...picker,
          error: error instanceof Error ? error.message : 'Could not read the template.',
        }
      }
    }
  }

  insertCurrentValue(kind: 'date' | 'time') {
    const tab = this.deps.getActiveTab()
    const tabKey = this.deps.getActiveTabKey()
    if (tab?.kind !== 'markdown' || !tabKey) return
    const editor = this.deps.getEditor(tabKey)
    if (!editor?.insertTextAtCursor) return
    try {
      const now = new Date()
      const format = kind === 'date' ? this.deps.getDateFormat() : this.deps.getTimeFormat()
      if (!editor.insertTextAtCursor(formatTemplateDate(now, format))) {
        this.deps.setWorkspaceMessage('Switch to Live or Source mode before inserting the date or time.', 'warning')
      }
    } catch (error) {
      this.deps.setWorkspaceMessage(
        error instanceof Error ? error.message : 'The template date/time format is unsupported.',
        'warning',
      )
    }
  }
}
