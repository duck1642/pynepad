import { Marked, type Token, type Tokens } from 'marked'
import { parseFrontmatter } from './frontmatter.ts'
import type { FlatOutlineHeading } from './sharedTypes'

const outlineParser = new Marked()

function decodeBasicEntities(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number(dec)
      return Number.isFinite(code) ? String.fromCodePoint(code) : _m
    })
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = parseInt(hex, 16)
      return Number.isFinite(code) ? String.fromCodePoint(code) : _m
    })
}

function inlineTokensToText(tokens: readonly Token[] | undefined, fallback = ''): string {
  if (!tokens || tokens.length === 0) return fallback
  let out = ''
  for (const token of tokens) {
    switch (token.type) {
      case 'text': {
        const textToken = token as Tokens.Text
        if (textToken.tokens && textToken.tokens.length > 0) {
          out += inlineTokensToText(textToken.tokens, textToken.text)
        } else {
          out += decodeBasicEntities(textToken.text)
        }
        break
      }
      case 'escape':
        out += (token as Tokens.Escape).text
        break
      case 'codespan':
        out += decodeBasicEntities((token as Tokens.Codespan).text)
        break
      case 'strong':
      case 'em':
      case 'del':
      case 'link': {
        const container = token as { tokens?: Token[]; text?: string }
        out += inlineTokensToText(container.tokens, decodeBasicEntities(container.text ?? ''))
        break
      }
      case 'image':
        out += (token as Tokens.Image).text
        break
      case 'br':
        out += ' '
        break
      case 'html':
        break
      default: {
        const generic = token as { tokens?: Token[]; text?: string; raw?: string }
        if (generic.tokens && generic.tokens.length > 0) {
          out += inlineTokensToText(generic.tokens)
        } else if (typeof generic.text === 'string') {
          out += decodeBasicEntities(generic.text)
        }
        break
      }
    }
  }
  return out
}

export function slugifyHeading(text: string): string {
  return (
    text
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}_\-\s]/gu, '')
      .replace(/\s/g, '-') || 'section'
  )
}

export function extractOutlineFromMarkdown(content: string): FlatOutlineHeading[] {
  if (!content) return []
  const fm = parseFrontmatter(content)
  const body = fm.kind === 'none' ? content : content.slice(fm.bodyStart)
  if (!body) return []

  const tokens = outlineParser.lexer(body)
  const headings = new Map<string, number>()
  const usedIds = new Set<string>()
  const result: FlatOutlineHeading[] = []

  const walk = (nodes: readonly Token[], insideListOrQuote: boolean) => {
    for (const token of nodes) {
      if (token.type === 'heading') {
        const heading = token as Tokens.Heading
        const label = inlineTokensToText(heading.tokens, heading.text).trim()
        const slug = slugifyHeading(label)
        let count = headings.get(slug) ?? 0
        let id = count ? `${slug}-${count}` : slug
        while (usedIds.has(id)) {
          count += 1
          id = `${slug}-${count}`
        }
        usedIds.add(id)
        headings.set(slug, count + 1)
        if (!insideListOrQuote && id && label) {
          result.push({ id, label, level: heading.depth })
        }
        continue
      }
      if (token.type === 'blockquote') {
        const quote = token as Tokens.Blockquote
        if (quote.tokens) walk(quote.tokens, true)
        continue
      }
      if (token.type === 'list') {
        const list = token as Tokens.List
        for (const item of list.items) {
          if (item.tokens) walk(item.tokens, true)
        }
      }
    }
  }

  walk(tokens, false)
  return result
}
