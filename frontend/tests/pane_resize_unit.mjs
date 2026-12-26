import assert from 'node:assert/strict'
import {
  MAX_SPLIT_RATIO,
  MIN_SPLIT_RATIO,
  MINIMUM_CONTENTS_WIDTH,
  MINIMUM_FILES_WIDTH,
  clampPanelWidth,
  clampSplitRatio,
  computePanelWidths,
  visiblePanels,
  handleSplitResizeKeydown,
} from '../src/app/paneResize.ts'

// clampSplitRatio
assert.equal(clampSplitRatio(0), MIN_SPLIT_RATIO)
assert.equal(clampSplitRatio(-0.5), MIN_SPLIT_RATIO)
assert.equal(clampSplitRatio(MIN_SPLIT_RATIO), MIN_SPLIT_RATIO)
assert.equal(clampSplitRatio(0.45), 0.45)
assert.equal(clampSplitRatio(MAX_SPLIT_RATIO), MAX_SPLIT_RATIO)
assert.equal(clampSplitRatio(1.2), MAX_SPLIT_RATIO)

assert.deepEqual(visiblePanels(900, 300, true, true), { files: true, contents: true })
assert.deepEqual(visiblePanels(650, 300, true, true), { files: true, contents: false })
assert.deepEqual(visiblePanels(480, 300, true, true), { files: false, contents: false })
assert.deepEqual(visiblePanels(480, 300, true, true, 'right'), { files: false, contents: true })
assert.deepEqual(visiblePanels(720, 368, true, true), { files: true, contents: false })

// Narrow windows still constrain the two panel widths.
assert.deepEqual(
  computePanelWidths({
    layoutWidth: 720,
    filePanelOpen: true,
    showRightPanel: true,
    filesWidth: 300,
    contentsWidth: 250,
    overhead: 80,
    minEditorWidth: 300,
  }),
  { files: 180, contents: 160 },
)

// computePanelWidths: closed panels yield zero widths
assert.deepEqual(
  computePanelWidths({
    layoutWidth: 1200,
    filePanelOpen: false,
    showRightPanel: false,
    filesWidth: 264,
    contentsWidth: 224,
    overhead: 60,
    minEditorWidth: 300,
  }),
  { files: 0, contents: 0 },
)

// computePanelWidths: fits comfortably when space is ample
assert.deepEqual(
  computePanelWidths({
    layoutWidth: 1200,
    filePanelOpen: true,
    showRightPanel: true,
    filesWidth: 264,
    contentsWidth: 224,
    overhead: 60,
    minEditorWidth: 300,
  }),
  { files: 264, contents: 224 },
)

// computePanelWidths: tight space reserves MINIMUM_CONTENTS_WIDTH before capping files
assert.deepEqual(
  computePanelWidths({
    layoutWidth: 800,
    filePanelOpen: true,
    showRightPanel: true,
    filesWidth: 400,
    contentsWidth: 300,
    overhead: 60,
    minEditorWidth: 300,
  }),
  // available = 800 - 60 - 300 = 440; files = min(400, 440 - 160) = 280; contents = min(300, 440 - 280) = 160
  { files: 280, contents: MINIMUM_CONTENTS_WIDTH },
)

// computePanelWidths: tiny layout never produces negative widths
assert.deepEqual(
  computePanelWidths({
    layoutWidth: 721,
    filePanelOpen: true,
    showRightPanel: true,
    filesWidth: 264,
    contentsWidth: 224,
    overhead: 500,
    minEditorWidth: 300,
  }),
  { files: 0, contents: 0 },
)

// computePanelWidths: right panel closed lets files use full available space
assert.deepEqual(
  computePanelWidths({
    layoutWidth: 800,
    filePanelOpen: true,
    showRightPanel: false,
    filesWidth: 500,
    contentsWidth: 224,
    overhead: 60,
    minEditorWidth: 300,
  }),
  { files: 440, contents: 0 },
)

// clampPanelWidth: enforces minimum and maximum respecting opposite panel and editor min width
assert.equal(
  clampPanelWidth({
    side: 'left',
    width: 50,
    layoutWidth: 1200,
    overhead: 60,
    minEditorWidth: 300,
    currentWidths: { files: 264, contents: 224 },
  }),
  MINIMUM_FILES_WIDTH,
)
assert.equal(
  clampPanelWidth({
    side: 'left',
    width: 900,
    layoutWidth: 1000,
    overhead: 60,
    minEditorWidth: 300,
    currentWidths: { files: 264, contents: 200 },
  }),
  // available = 1000 - 60 - 300 = 640; max left = 640 - 200 = 440
  440,
)
assert.equal(
  clampPanelWidth({
    side: 'right',
    width: 40,
    layoutWidth: 1200,
    overhead: 60,
    minEditorWidth: 300,
    currentWidths: { files: 264, contents: 224 },
  }),
  MINIMUM_CONTENTS_WIDTH,
)
assert.equal(
  clampPanelWidth({
    side: 'right',
    width: 900,
    layoutWidth: 1000,
    overhead: 60,
    minEditorWidth: 300,
    currentWidths: { files: 260, contents: 224 },
  }),
  // available = 640; max right = 640 - 260 = 380
  380,
)

// handleSplitResizeKeydown: ArrowLeft / ArrowRight step by 0.05, clamp, and preventDefault
function runKey(key, ratio) {
  let prevented = false
  const updates = []
  handleSplitResizeKeydown(
    {
      key,
      preventDefault() {
        prevented = true
      },
    },
    ratio,
    (next) => updates.push(next),
  )
  return { prevented, updates }
}

assert.deepEqual(runKey('ArrowLeft', 0.5), { prevented: true, updates: [0.45] })
assert.deepEqual(runKey('ArrowRight', 0.5), { prevented: true, updates: [0.55] })
assert.deepEqual(runKey('ArrowLeft', 0.22), { prevented: true, updates: [MIN_SPLIT_RATIO] })
assert.deepEqual(runKey('ArrowRight', 0.78), { prevented: true, updates: [MAX_SPLIT_RATIO] })
assert.deepEqual(runKey('ArrowLeft', 0.3), { prevented: true, updates: [0.25] })
assert.deepEqual(runKey('ArrowRight', 0.35), { prevented: true, updates: [0.4] })

// Current contract only binds ArrowLeft/ArrowRight; other keys remain unhandled
for (const key of ['Home', 'End', 'PageUp', 'PageDown', 'Enter', 'ArrowUp', 'a']) {
  assert.deepEqual(runKey(key, 0.5), { prevented: false, updates: [] }, `unexpected handling for ${key}`)
}

console.log('pane_resize_unit checks passed')
