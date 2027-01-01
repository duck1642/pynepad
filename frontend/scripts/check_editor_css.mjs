import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const failures = []

function read(relPath) {
  return fs.readFileSync(path.join(root, relPath), 'utf8')
}

function lineOf(text, index) {
  return text.slice(0, index).split('\n').length
}

// Rule 1: No 0.01ms transition-duration or transition: all in motion.css
{
  const rel = 'src/styles/motion.css'
  const text = read(rel)
  const badDuration = /transition-duration\s*:\s*0\.0*1ms/i.exec(text)
  if (badDuration) {
    failures.push(
      `${rel}:${lineOf(text, badDuration.index)}  Found "${badDuration[0]}".\n`
      + 'Rule: use "transition-duration: 0s !important;" in prefers-reduced-motion. '
      + '0.01ms with implicit transition-property: all makes CodeMirror measure stale geometry (#19).',
    )
  }
  const badAll = /transition\s*:\s*all\b/i.exec(text)
  if (badAll) {
    failures.push(
      `${rel}:${lineOf(text, badAll.index)}  Found "${badAll[0]}".\n`
      + 'Rule: do not use "transition: all" globally; it can trigger transitions on editor geometry (#19).',
    )
  }
}

// Rule 2: Main editor caret & selection rules in editorCore.ts must be direct-child scoped
{
  const rel = 'src/editor/editorCore.ts'
  const text = read(rel)
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const keyMatch = /^\s*'([^']+)'\s*:\s*\{/.exec(line)
    if (!keyMatch) continue
    const selectors = keyMatch[1].split(',').map((s) => s.trim())
    for (const sel of selectors) {
      if (/\.(cm-cursor|cm-dropCursor|cm-selectionBackground)\b/.test(sel) && !/&(?:\.[\w-]+)*\s*>\s*\.cm-scroller\s*>/.test(sel)) {
        failures.push(
          `${rel}:${i + 1}  "${sel}" is not scoped to the main editor.\n`
          + 'Rule: main editor caret/selection styles must use "& > .cm-scroller > ..." '
          + 'so they do not leak into table cell subviews (see #17, #22).',
        )
      }
    }
  }
}

// Rule 3: Closed native modal <dialog> must be hidden in primitives.css
{
  const rel = 'src/styles/primitives.css'
  const text = read(rel)
  if (!/dialog\.modal-dialog:not\(\[open\]\)\s*\{[^}]*display\s*:\s*none/i.test(text)) {
    failures.push(
      `${rel}  Missing "dialog.modal-dialog:not([open]) { display: none; }".\n`
      + 'Rule: .modal-dialog sets display: flex; without :not([open]) closed native <dialog> elements intercept clicks.',
    )
  }
}

// Rule 4: Table cell subview caret must not use negative marginLeft
{
  const rel = 'src/editor/tables/subview.ts'
  const text = read(rel)
  const cursorBlock = /'\.cm-cursor,\s*\.cm-dropCursor'\s*:\s*\{([^}]*)\}/.exec(text)
  if (cursorBlock && /marginLeft\s*:\s*['"]-/.test(cursorBlock[1])) {
    failures.push(
      `${rel}:${lineOf(text, cursorBlock.index)}  Negative marginLeft on table cell caret.\n`
      + 'Rule: table cell subview caret must use marginLeft: "0" so it is not clipped at the left edge (#22).',
    )
  }
}

if (failures.length > 0) {
  console.error('Editor CSS guard failed:\n')
  for (const f of failures) {
    console.error(f + '\n')
  }
  process.exit(1)
}

console.log('Editor CSS guard passed (4 rules checked)')
