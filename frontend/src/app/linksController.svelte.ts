import type { IndexStatus, LinkResult } from '../sharedTypes'

export interface LinksControllerDeps {
  getWorkspaceId: () => string | null
  getActiveMarkdownPath: () => string | null
  onIndexRevisionBump: () => void
}

export class LinksController {
  indexStatus = $state<IndexStatus>({ state: 'scanning', processed: 0, total: null, error: null })
  backlinks = $state<LinkResult[]>([])
  outgoingLinks = $state<LinkResult[]>([])
  unresolvedLinks = $state<LinkResult[]>([])
  backlinksLoading = $state(false)
  unresolvedLoading = $state(false)
  backlinksError = $state('')
  outgoingError = $state('')
  unresolvedError = $state('')

  private backlinksForPath: string | null = null
  private lastLinksWorkspaceId: string | null = null
  private unresolvedLoadedForWorkspace: string | null = null
  private unresolvedLoadedForRevision = -1
  private unresolvedInFlightKey: string | null = null
  private backlinkRequestToken = 0
  private unresolvedRequestToken = 0
  private deps: LinksControllerDeps

  constructor(deps: LinksControllerDeps) {
    this.deps = deps
  }

  resetUnresolved() {
    this.unresolvedRequestToken += 1
    this.unresolvedLinks = []
    this.unresolvedLoading = false
    this.unresolvedError = ''
    this.unresolvedLoadedForWorkspace = null
    this.unresolvedLoadedForRevision = -1
    this.unresolvedInFlightKey = null
  }

  resetAll() {
    this.backlinkRequestToken += 1
    this.indexStatus = { state: 'scanning', processed: 0, total: null, error: null }
    this.backlinks = []
    this.outgoingLinks = []
    this.backlinksForPath = null
    this.backlinksLoading = false
    this.backlinksError = ''
    this.outgoingError = ''
    this.lastLinksWorkspaceId = null
    this.resetUnresolved()
  }

  sync(id: string | null, notePath: string | null, revision: number) {
    const token = ++this.backlinkRequestToken
    const api = window.pywebview?.api
    if (id !== this.lastLinksWorkspaceId) {
      this.lastLinksWorkspaceId = id
      this.resetUnresolved()
    }
    if (notePath !== this.backlinksForPath) {
      this.backlinks = []
      this.outgoingLinks = []
      this.backlinksForPath = null
    }
    this.backlinksError = ''
    this.outgoingError = ''
    if (!id || !api?.get_index_status) {
      this.indexStatus = { state: 'ready', processed: 0, total: 0, error: null }
      this.backlinks = []
      this.outgoingLinks = []
      this.backlinksForPath = null
      this.backlinksLoading = false
      this.resetUnresolved()
      return
    }
    this.backlinksLoading = Boolean(notePath && this.backlinksForPath !== notePath)
    void (async () => {
      try {
        const status = await api.get_index_status!(id)
        if (token !== this.backlinkRequestToken || id !== this.deps.getWorkspaceId()) return
        this.indexStatus = status
        if (status.state === 'ready') {
          const unresolvedKey = `${id}\0${revision}`
          const needsUnresolved =
            (id !== this.unresolvedLoadedForWorkspace || revision !== this.unresolvedLoadedForRevision)
            && this.unresolvedInFlightKey !== unresolvedKey
          if (needsUnresolved) {
            const uToken = ++this.unresolvedRequestToken
            this.unresolvedInFlightKey = unresolvedKey
            this.unresolvedLoading = true
            this.unresolvedError = ''
            void (async () => {
              try {
                const result = api.get_unresolved_links ? await api.get_unresolved_links(id, null) : []
                if (uToken !== this.unresolvedRequestToken || id !== this.deps.getWorkspaceId()) return
                this.unresolvedLinks = result
                this.unresolvedLoadedForWorkspace = id
                this.unresolvedLoadedForRevision = revision
              } catch (error) {
                if (uToken !== this.unresolvedRequestToken || id !== this.deps.getWorkspaceId()) return
                this.unresolvedLinks = []
                this.unresolvedError = 'Could not load unresolved links.'
                this.unresolvedLoadedForWorkspace = id
                this.unresolvedLoadedForRevision = revision
                console.error(error)
              } finally {
                if (uToken === this.unresolvedRequestToken) {
                  this.unresolvedInFlightKey = null
                  this.unresolvedLoading = false
                }
              }
            })()
          }
          if (notePath && notePath === this.deps.getActiveMarkdownPath()) {
            const [incomingResult, outgoingResult] = await Promise.allSettled([
              api.get_backlinks ? api.get_backlinks(id, notePath) : Promise.resolve<LinkResult[]>([]),
              api.get_outgoing_links ? api.get_outgoing_links(id, notePath) : Promise.resolve<LinkResult[]>([]),
            ])
            if (token !== this.backlinkRequestToken || id !== this.deps.getWorkspaceId() || notePath !== this.deps.getActiveMarkdownPath()) return
            if (incomingResult.status === 'fulfilled') {
              this.backlinks = incomingResult.value
              this.backlinksError = ''
            } else {
              this.backlinks = []
              this.backlinksError = 'Could not load backlinks.'
              console.error(incomingResult.reason)
            }
            if (outgoingResult.status === 'fulfilled') {
              this.outgoingLinks = outgoingResult.value
              this.outgoingError = ''
            } else {
              this.outgoingLinks = []
              this.outgoingError = 'Could not load outgoing links.'
              console.error(outgoingResult.reason)
            }
            this.backlinksForPath = incomingResult.status === 'fulfilled' && outgoingResult.status === 'fulfilled'
              ? notePath
              : null
          } else {
            this.backlinks = []
            this.outgoingLinks = []
            this.backlinksError = ''
            this.outgoingError = ''
            this.backlinksForPath = null
          }
        } else {
          this.backlinks = []
          this.outgoingLinks = []
          this.backlinksForPath = null
          this.resetUnresolved()
        }
        this.backlinksLoading = false
      } catch (error) {
        if (token !== this.backlinkRequestToken || id !== this.deps.getWorkspaceId()) return
        this.backlinks = []
        this.outgoingLinks = []
        this.backlinksForPath = null
        this.backlinksLoading = false
        this.resetUnresolved()
        this.backlinksError = 'Could not load backlinks.'
        this.outgoingError = 'Could not load backlinks.'
        this.unresolvedError = 'Could not load backlinks.'
        console.error(error)
      }
    })()
  }

  async rebuild() {
    const api = window.pywebview?.api
    const id = this.deps.getWorkspaceId()
    if (!api?.rebuild_backlink_index || !id) return
    this.backlinksError = ''
    this.outgoingError = ''
    this.unresolvedError = ''
    try {
      await api.rebuild_backlink_index(id)
      this.deps.onIndexRevisionBump()
    } catch (error) {
      if (id === this.deps.getWorkspaceId()) {
        this.backlinksError = 'Could not rebuild backlink index.'
        this.outgoingError = 'Could not rebuild backlink index.'
        this.unresolvedError = 'Could not rebuild backlink index.'
      }
      console.error(error)
    }
  }
}
