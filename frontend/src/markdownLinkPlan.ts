import { isMap, isScalar, parseDocument } from 'yaml'
import { markdownLinkRanges, type FrontmatterLinkMeta, type MarkdownLinkRange } from './markdownLinkRanges'

export interface SkippedLinkUpdate {
  path: string
  reason: string
}

interface FrontmatterScalarEdit {
  target: string
  replacement: string | null
  innerFrom: number
  innerTo: number
}

interface FrontmatterScalarGroup {
  meta: FrontmatterLinkMeta
  edits: FrontmatterScalarEdit[]
}

const MULTILINE_FRONTMATTER_REASON = 'multi-line YAML frontmatter value'

function canStayPlainYaml(value: string, inFlow: boolean): boolean {
  if (!value) return false
  if (/^\s|\s$/.test(value)) return false
  if (/[\r\n\u0085\u2028\u2029]/.test(value)) return false
  if (/:[\s]|:$/.test(value) || /[ \t]#/.test(value)) return false
  if (/^[-?:,[\]{}#&*!|>'"%@`]/.test(value)) return false
  if (inFlow && /[,[\]{}]/.test(value)) return false
  const doc = parseDocument(`k: ${value}`, { schema: 'core' })
  if (doc.errors.length !== 0 || doc.warnings.length !== 0 || !isMap(doc.contents)) return false
  if (doc.contents.items.length !== 1) return false
  const pairValue = doc.contents.items[0].value
  return isScalar(pairValue) && pairValue.type === 'PLAIN' && typeof pairValue.value === 'string' && pairValue.value === value
}

function escapeYamlDoubleQuoted(value: string): string {
  return JSON.stringify(value)
    .replace(/\u0085/g, '\\u0085')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

function encodeFrontmatterScalar(value: string, scalarType: string, inFlow: boolean): string {
  if (scalarType === 'QUOTE_DOUBLE') {
    return escapeYamlDoubleQuoted(value)
  }
  if (scalarType === 'QUOTE_SINGLE') {
    if (!/[\r\n\u0085\u2028\u2029]/.test(value)) return `'${value.replace(/'/g, "''")}'`
    return escapeYamlDoubleQuoted(value)
  }
  if (scalarType === 'PLAIN' && canStayPlainYaml(value, inFlow)) {
    return value
  }
  return escapeYamlDoubleQuoted(value)
}

/** Apply replacements returned in the same order as the collected targets, reporting any skipped frontmatter scalars. */
export function applyMarkdownTargetReplacementsWithReport(
  source: string,
  ranges: readonly MarkdownLinkRange[],
  replacements: readonly (string | null)[],
): { content: string; skippedReasons: string[] } {
  if (ranges.length !== replacements.length) throw new Error('Unexpected replacement count')

  const bodyEdits: { from: number; to: number; target: string; replacement: string | null }[] = []
  const scalarGroups = new Map<string, FrontmatterScalarGroup>()

  for (let index = 0; index < ranges.length; index++) {
    const range = ranges[index]
    const replacement = replacements[index]
    if (replacement !== null && typeof replacement !== 'string') throw new Error('Invalid Markdown target replacement')

    if (!range.frontmatter) {
      bodyEdits.push({ from: range.from, to: range.to, target: range.target, replacement })
      continue
    }

    const fm = range.frontmatter
    if (range.from !== fm.scalarFrom || range.to !== fm.scalarTo) {
      throw new Error('Invalid or stale Markdown target range')
    }
    const key = `${fm.scalarFrom}:${fm.scalarTo}`
    const existing = scalarGroups.get(key)
    if (!existing) {
      scalarGroups.set(key, {
        meta: fm,
        edits: [{ target: range.target, replacement, innerFrom: fm.innerFrom, innerTo: fm.innerTo }],
      })
    } else {
      if (
        existing.meta.rawScalar !== fm.rawScalar ||
        existing.meta.decodedScalar !== fm.decodedScalar ||
        existing.meta.scalarType !== fm.scalarType ||
        existing.meta.isMultiline !== fm.isMultiline ||
        existing.meta.inFlow !== fm.inFlow
      ) {
        throw new Error('Invalid or stale Markdown target range')
      }
      existing.edits.push({ target: range.target, replacement, innerFrom: fm.innerFrom, innerTo: fm.innerTo })
    }
  }

  const outerRanges: {
    from: number
    to: number
    kind: 'body' | 'scalar'
    bodyEdit?: { from: number; to: number; target: string; replacement: string | null }
    group?: FrontmatterScalarGroup
  }[] = []

  for (const bodyEdit of bodyEdits) {
    outerRanges.push({ from: bodyEdit.from, to: bodyEdit.to, kind: 'body', bodyEdit })
  }
  for (const group of scalarGroups.values()) {
    outerRanges.push({ from: group.meta.scalarFrom, to: group.meta.scalarTo, kind: 'scalar', group })
  }

  outerRanges.sort((a, b) => a.from - b.from || a.to - b.to)
  let previousEnd = 0
  for (const item of outerRanges) {
    if (!Number.isInteger(item.from) || !Number.isInteger(item.to) || item.from < previousEnd || item.to < item.from || item.to > source.length) {
      throw new Error('Invalid or stale Markdown target range')
    }
    if (item.kind === 'body') {
      if (source.slice(item.from, item.to) !== item.bodyEdit!.target) {
        throw new Error('Invalid or stale Markdown target range')
      }
    } else {
      if (source.slice(item.from, item.to) !== item.group!.meta.rawScalar) {
        throw new Error('Invalid or stale Markdown target range')
      }
    }
    previousEnd = item.to
  }

  const splices: { from: number; to: number; replacement: string }[] = []
  const skippedReasons: string[] = []

  for (const item of outerRanges) {
    if (item.kind === 'body') {
      const edit = item.bodyEdit!
      if (edit.replacement !== null && edit.replacement !== edit.target) {
        splices.push({ from: edit.from, to: edit.to, replacement: edit.replacement })
      }
      continue
    }

    const group = item.group!
    const { meta, edits } = group
    edits.sort((a, b) => a.innerFrom - b.innerFrom || a.innerTo - b.innerTo)
    let innerPrevEnd = 0
    for (const edit of edits) {
      if (
        !Number.isInteger(edit.innerFrom) ||
        !Number.isInteger(edit.innerTo) ||
        edit.innerFrom < innerPrevEnd ||
        edit.innerTo < edit.innerFrom ||
        edit.innerTo > meta.decodedScalar.length ||
        meta.decodedScalar.slice(edit.innerFrom, edit.innerTo) !== edit.target
      ) {
        throw new Error('Invalid or stale Markdown target range')
      }
      innerPrevEnd = edit.innerTo
    }

    const hasChange = edits.some((edit) => edit.replacement !== null && edit.replacement !== edit.target)
    if (!hasChange) continue

    if (meta.isMultiline) {
      if (!skippedReasons.includes(MULTILINE_FRONTMATTER_REASON)) {
        skippedReasons.push(MULTILINE_FRONTMATTER_REASON)
      }
      continue
    }

    let newScalarValue = meta.decodedScalar
    for (const edit of edits.slice().reverse()) {
      if (edit.replacement !== null && edit.replacement !== edit.target) {
        newScalarValue =
          newScalarValue.slice(0, edit.innerFrom) + edit.replacement + newScalarValue.slice(edit.innerTo)
      }
    }
    const encodedScalar = encodeFrontmatterScalar(newScalarValue, meta.scalarType, meta.inFlow)
    splices.push({ from: meta.scalarFrom, to: meta.scalarTo, replacement: encodedScalar })
  }

  splices.sort((a, b) => b.from - a.from || b.to - a.to)
  let content = source
  for (const splice of splices) {
    content = content.slice(0, splice.from) + splice.replacement + content.slice(splice.to)
  }
  return { content, skippedReasons }
}

/** Apply replacements returned in the same order as the collected targets. */
export function applyMarkdownTargetReplacements(
  source: string,
  ranges: readonly MarkdownLinkRange[],
  replacements: readonly (string | null)[],
): string {
  return applyMarkdownTargetReplacementsWithReport(source, ranges, replacements).content
}

interface NoteSnapshot { path: string; content: string; version: string; has_bom?: boolean }
interface PlanBridge {
  list_plan_notes(workspaceId: string): Promise<string[]>
  read_plan_notes(workspaceId: string, paths: string[], start: number, maxBytes: number, maxNotes: number): Promise<{ notes: NoteSnapshot[]; next_index: number }>
  plan_link_targets_batch(workspaceId: string, source: string, destination: string, notes: { path: string; targets: string[] }[]): Promise<(string | null)[][]>
}

/** Prepare note rewrites without changing any workspace file. */
export async function planMoveLinks(
  api: PlanBridge, workspaceId: string, source: string, destination: string, signal?: AbortSignal,
): Promise<{ rewrites: NoteSnapshot[]; snapshots: { path: string; version: string }[]; skipped: SkippedLinkUpdate[] }> {
  const paths = await api.list_plan_notes(workspaceId)
  signal?.throwIfAborted()
  const rewrites: NoteSnapshot[] = []
  const snapshots: { path: string; version: string }[] = []
  const skipped: SkippedLinkUpdate[] = []
  let index = 0
  while (index < paths.length) {
    const pending = paths.slice(index, index + 50)
    const batch = await api.read_plan_notes(workspaceId, pending, 0, 2_000_000, 50)
    signal?.throwIfAborted()
    if (batch.next_index <= 0 || batch.next_index > pending.length || batch.notes.length !== batch.next_index) throw new Error('Invalid note batch')
    snapshots.push(...batch.notes.map(({ path, version }) => ({ path, version })))
    const candidates = batch.notes.map(note => ({ note, ranges: markdownLinkRanges(note.content) })).filter(item => item.ranges.length)
    const replacements = candidates.length ? await api.plan_link_targets_batch(workspaceId, source, destination, candidates.map(({ note, ranges }) => ({ path: note.path, targets: ranges.map(range => range.target) }))) : []
    signal?.throwIfAborted()
    if (replacements.length !== candidates.length) throw new Error('Invalid target batch')
    for (const [position, { note, ranges }] of candidates.entries()) {
      const { content, skippedReasons } = applyMarkdownTargetReplacementsWithReport(note.content, ranges, replacements[position])
      if (content !== note.content) rewrites.push({ ...note, content })
      for (const reason of skippedReasons) skipped.push({ path: note.path, reason })
    }
    index += batch.next_index
    await new Promise<void>(resolve => setTimeout(resolve, 0))
    signal?.throwIfAborted()
  }
  return { rewrites, snapshots, skipped }
}
