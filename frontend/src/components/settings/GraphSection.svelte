<script lang="ts">
  import { untrack } from 'svelte'

  let {
    graphFps = 60,
    graphFpsSaving = false,
    graphFpsMessage = '',
    editorPreferencesLoaded,
    searching,
    showGraphFps,
    onSetGraphFps,
  }: {
    graphFps?: number
    graphFpsSaving?: boolean
    graphFpsMessage?: string
    editorPreferencesLoaded: boolean
    searching: boolean
    showGraphFps: boolean
    onSetGraphFps?: (fps: number) => void | Promise<void>
  } = $props()

  let graphFpsDraft = $state(untrack(() => graphFps))
  $effect(() => {
    graphFpsDraft = graphFps
  })
</script>

<section class="settings-group" data-settings-group="graph">
  <div class="settings-group-header">
    <h2>Graph</h2>
    {#if searching}<span class="settings-group-scope">Application</span>{/if}
  </div>
  <div class="settings-group-items">
    {#if showGraphFps}
      <div class="setting-row" class:is-modified={graphFpsDraft !== 60}>
        <div class="setting-info">
          <div class="setting-title"><span class="setting-cat">Graph:</span><label class="setting-label" for="settings-graph-fps">Maximum frame rate</label></div>
          <span class="setting-desc">Caps graph rendering and layout updates. Common rates: 30, 48, 60, 72, 90, 120, 144 FPS.</span>
          {#if graphFpsMessage}
            <span class="setting-feedback setting-feedback-error" role="alert">{graphFpsMessage}</span>
          {/if}
        </div>
        <div class="setting-control setting-slider-control">
          <input
            id="settings-graph-fps"
            class="setting-range-input"
            type="range"
            min="30"
            max="144"
            step="1"
            aria-label="Graph frame rate cap"
            disabled={!editorPreferencesLoaded || graphFpsSaving}
            value={graphFpsDraft}
            oninput={(event) => { graphFpsDraft = Number(event.currentTarget.value) }}
            onchange={(event) => { void onSetGraphFps?.(Number(event.currentTarget.value)) }}
          />
          <span class="setting-slider-value" aria-live="polite">{graphFpsDraft} FPS</span>
        </div>
      </div>
    {/if}
  </div>
</section>
