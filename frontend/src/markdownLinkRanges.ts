import { commonmarkLanguage } from '@codemirror/lang-markdown'
import { isAlias, isMap, isScalar, isSeq, parseDocument } from 'yaml'
import { findFrontmatterBounds } from './frontmatter.ts'

export interface FrontmatterLinkMeta {
  scalarFrom: number
  scalarTo: number
  scalarType: string
  rawScalar: string
  decodedScalar: string
  innerFrom: number
  innerTo: number
  isMultiline: boolean
  inFlow: boolean
}

export interface MarkdownLinkRange {
  from: number
  to: number
  target: string
  frontmatter?: FrontmatterLinkMeta
}

function normalizeLineEndings(text: string): { normalized: string; offsets: number[] } {
  // Lezer needs LF line endings; retain a map back to the original UTF-16 offsets.
  let normalized = ''
  const offsets = [0]
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\r') {
      if (text[i + 1] === '\n') i++
      normalized += '\n'
    } else {
      normalized += text[i]
    }
    offsets.push(i + 1)
  }
  return { normalized, offsets }
}

function extractMarkdownUrlRanges(
  text: string,
  stripIndentedPrefix: boolean,
): { from: number; to: number; target: string }[] {
  if (!text) return []
  const { normalized, offsets } = normalizeLineEndings(text)
  let parseStart = 0
  if (stripIndentedPrefix) {
    const leadingWs = normalized.match(/^[ \t]+/)?.[0].length ?? 0
    if (leadingWs >= 4 || normalized.slice(0, leadingWs).includes('\t')) {
      parseStart = leadingWs
    }
  }
  const parseSource = parseStart ? normalized.slice(parseStart) : normalized
  const found: { from: number; to: number; target: string }[] = []
  const tree = commonmarkLanguage.parser.parse(parseSource)
  tree.iterate({
    enter(node) {
      if (node.name !== 'URL') return
      const parent = node.node.parent?.name
      if (parent !== 'Link' && parent !== 'Image' && parent !== 'LinkReference') return
      const parentNode = node.node.parent
      const prefix = parseSource.slice(0, parentNode?.from ?? node.from)
      if (/(?<![\p{L}\p{N}_])(?:https?:\/\/|www\.)[^\s<>]*$/iu.test(prefix)) {
        throw new Error('Cannot safely update a link inside an automatic web address')
      }
      const from = offsets[parseStart + node.from]
      const to = offsets[parseStart + node.to]
      found.push({ from, to, target: text.slice(from, to) })
    },
  })
  return found
}

/** Find source ranges of Markdown link and image targets, including YAML frontmatter values and reference definitions. */
export function markdownLinkRanges(source: string): MarkdownLinkRange[] {
  const ranges: MarkdownLinkRange[] = []
  const bounds = findFrontmatterBounds(source)
  const bodyStart = bounds ? bounds.bodyStart : 0

  if (bounds) {
    const { normalized: innerNormalized, offsets: innerOffsets } = normalizeLineEndings(bounds.innerYaml)
    const doc = parseDocument(innerNormalized, { schema: 'core', uniqueKeys: true })
    if (doc.errors.length === 0 && isMap(doc.contents)) {
      const visited = new Set<unknown>()
      const walk = (node: unknown, inFlow: boolean) => {
        if (!node || typeof node !== 'object' || isAlias(node) || visited.has(node)) return
        visited.add(node)
        if (isMap(node)) {
          const nextFlow = inFlow || node.flow === true
          for (const pair of node.items) {
            walk(pair.value, nextFlow)
          }
          return
        }
        if (isSeq(node)) {
          const nextFlow = inFlow || node.flow === true
          for (const item of node.items) {
            walk(item, nextFlow)
          }
          return
        }
        if (
          isScalar(node) &&
          typeof node.value === 'string' &&
          (node.tag === undefined || node.tag === 'tag:yaml.org,2002:str') &&
          Array.isArray(node.range)
        ) {
          const scalarFrom = bounds.openEnd + innerOffsets[node.range[0]]
          const scalarTo = bounds.openEnd + innerOffsets[node.range[1]]
          const rawScalar = source.slice(scalarFrom, scalarTo)
          const scalarType = node.type ?? 'PLAIN'
          const decodedScalar = node.value
          const isMultiline =
            /[\r\n]/.test(rawScalar) || scalarType === 'BLOCK_LITERAL' || scalarType === 'BLOCK_FOLDED'
          for (const inner of extractMarkdownUrlRanges(decodedScalar, true)) {
            ranges.push({
              from: scalarFrom,
              to: scalarTo,
              target: decodedScalar.slice(inner.from, inner.to),
              frontmatter: {
                scalarFrom,
                scalarTo,
                scalarType,
                rawScalar,
                decodedScalar,
                innerFrom: inner.from,
                innerTo: inner.to,
                isMultiline,
                inFlow,
              },
            })
          }
        }
      }
      walk(doc.contents, false)
    }
  }

  const body = source.slice(bodyStart)
  for (const inner of extractMarkdownUrlRanges(body, false)) {
    const from = bodyStart + inner.from
    const to = bodyStart + inner.to
    ranges.push({ from, to, target: source.slice(from, to) })
  }
  return ranges
}
