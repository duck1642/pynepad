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
      <span class="status-group" title="Unicode code points, including line endings">
        <span>{activeDocumentInfo.characters.toLocaleString()} chars</span>
        <span>{activeDocumentInfo.lines.toLocaleString()} lines</span>
      </span>
      {#if activeDocumentInfo.cursor}
        <span class="status-group">
          <span>Ln {activeDocumentInfo.cursor.line}, Col {activeDocumentInfo.cursor.column}</span>
          {#if activeDocumentInfo.cursor.selected}<span>Sel: {activeDocumentInfo.cursor.selected} chars</span>{/if}
        </span>
      {/if}
      <span class="status-group">
        <span>{activeDocumentInfo.encoding}</span>
        {#if activeDocumentInfo.lineEnding}<span>{activeDocumentInfo.lineEnding}</span>{/if}
      </span>
      <span class="status-group">
        <span>{activeDocumentInfo.language}</span>
      </span>
    </div>
  {/if}
</footer>

<style>
  .status-details {
    gap: 0;
  }

  .status-group {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 0 10px;
  }

  .status-group:last-child {
    padding-right: 0;
  }

  .status-group + .status-group {
    border-left: 1px solid var(--border);
  }
</style>
