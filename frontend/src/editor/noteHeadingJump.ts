import type { Marked } from 'marked'
import DOMPurify from 'dompurify'
import { parseFrontmatter } from './frontmatter'
import type { FlatOutlineHeading } from '../sharedTypes'

export function findHeadingPosition(
  docText: string,
  outline: readonly FlatOutlineHeading[],
  headingId: string,
  markdownParser: Marked,
): number | undefined {
  const heading = outline.find((item) => item.id === headingId)
  if (!heading) return undefined
  const positions: number[] = []
  // CodeMirror positions count normalized line breaks as one character.
  const fm = parseFrontmatter(docText)
  const body = fm.kind === 'none' ? docText : docText.slice(fm.bodyStart)
  const tokens = markdownParser.lexer(body)
  let offset = fm.kind === 'none' ? 0 : fm.bodyStart
  for (const token of tokens) {
    if (token.type === 'heading') {
      const template = document.createElement('template')
      template.innerHTML = DOMPurify.sanitize(markdownParser.parser([token]))
      const parsed = template.content.querySelector('h1,h2,h3,h4,h5,h6')
      if (parsed?.textContent?.trim() === heading.label && Number(parsed.tagName.slice(1)) === heading.level) {
        positions.push(offset)
      }
    }
    offset += token.raw.length
  }
  const matches = outline.filter((item) => item.label === heading.label && item.level === heading.level)
  // Avoid jumping to the wrong heading if raw HTML produced an indistinguishable entry.
  if (matches.length !== positions.length) return undefined
  return positions[matches.findIndex((item) => item.id === headingId)]
}
