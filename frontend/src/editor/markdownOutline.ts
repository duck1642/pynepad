import { Marked, type Token, type Tokens } from 'marked'
import { parseFrontmatter } from './frontmatter.ts'
import type { FlatOutlineHeading } from '../sharedTypes'

const outlineParser = new Marked()
let entityDecoder: HTMLTextAreaElement | null = null

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
  mdash: '\u2014',
  ndash: '\u2013',
  copy: '\u00a9',
  reg: '\u00ae',
  trade: '\u2122',
  hellip: '\u2026',
}

function decodeHtmlEntities(value: string): string {
  if (!value.includes('&')) return value
  return value.replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-zA-Z][a-zA-Z0-9]+));/gi, (match, dec, hex, name) => {
    if (typeof document !== 'undefined') {
      if (!entityDecoder) entityDecoder = document.createElement('textarea')
      entityDecoder.innerHTML = match
      return entityDecoder.value
    }
    if (dec !== undefined) {
      const code = Number(dec)
      if (!Number.isInteger(code) || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
        return match
      }
      return String.fromCodePoint(code)
    }
    if (hex !== undefined) {
      const code = parseInt(hex, 16)
      if (!Number.isInteger(code) || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
        return match
      }
      return String.fromCodePoint(code)
    }
    if (name !== undefined && Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, name)) {
      return NAMED_ENTITIES[name]
    }
    return match
  })
}

function codespanLiteralText(raw: string, fallback: string): string {
  const match = /^(`+)([\s\S]*?)\1$/.exec(raw)
  if (!match) return fallback
  let inner = match[2].replace(/\r?\n/g, ' ')
  if (inner.length >= 2 && inner.startsWith(' ') && inner.endsWith(' ') && inner.trim().length > 0) {
    inner = inner.slice(1, -1)
  }
  return inner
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
          out += decodeHtmlEntities(textToken.text)
        }
        break
      }
      case 'escape':
        out += (token as Tokens.Escape).text
        break
      case 'codespan': {
        const code = token as Tokens.Codespan
        out += codespanLiteralText(code.raw, code.text)
        break
      }
      case 'strong':
      case 'em':
      case 'del':
      case 'link': {
        const container = token as { tokens?: Token[]; text?: string }
        out += inlineTokensToText(container.tokens, decodeHtmlEntities(container.text ?? ''))
        break
      }
      case 'image':
      case 'br':
      case 'html':
        break
      default: {
        const generic = token as { tokens?: Token[]; text?: string }
        if (generic.tokens && generic.tokens.length > 0) {
          out += inlineTokensToText(generic.tokens)
        } else if (typeof generic.text === 'string') {
          out += decodeHtmlEntities(generic.text)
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
        if (!insideListOrQuote && label) {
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
