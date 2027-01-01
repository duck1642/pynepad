<script lang="ts">
  import type { DocumentInfo } from '../sharedTypes'

  let {
    selectedNote,
    selectedWorkspace,
    activeDocumentInfo,
    hasActiveTab,
  }: {
    selectedNote: string | null
    selectedWorkspace: string | null
    activeDocumentInfo: DocumentInfo | undefined
    hasActiveTab: boolean
  } = $props()
</script>

<footer class="status-bar">
  <span class="status-path" title={selectedNote ?? selectedWorkspace ?? ''}>{selectedNote ?? selectedWorkspace ?? 'No workspace selected'}</span>
  {#if activeDocumentInfo && hasActiveTab}
    <div class="status-details" aria-label="Active document information">
      <span title="Unicode code points, including line endings">{activeDocumentInfo.characters.toLocaleString()} chars · {activeDocumentInfo.lines.toLocaleString()} lines</span>
      {#if activeDocumentInfo.cursor}
        <span>Ln {activeDocumentInfo.cursor.line}, Col {activeDocumentInfo.cursor.column}{#if activeDocumentInfo.cursor.selected} · Sel: {activeDocumentInfo.cursor.selected} chars{/if}</span>
      {/if}
      <span>{activeDocumentInfo.encoding}</span>
      {#if activeDocumentInfo.lineEnding}<span>{activeDocumentInfo.lineEnding}</span>{/if}
      <span>{activeDocumentInfo.language}</span>
    </div>
  {/if}
</footer>
