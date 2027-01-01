import { Facet, type EditorState } from '@codemirror/state'

/**
 * Marks a CodeMirror EditorView as rendering Markdown in Read mode:
 * Live Preview decorations stay active, syntax markers never reveal on cursor
 * movement, links open on primary click, and editing widgets stay locked.
 */
export const readModeFacet = Facet.define<boolean, boolean>({
  combine: (values) => values.some(Boolean),
})

export function isReadMode(state: { facet?: EditorState['facet'] }): boolean {
  return typeof state.facet === 'function' ? state.facet(readModeFacet) : false
}
