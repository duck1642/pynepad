import type { MarkdownConfig } from '@lezer/markdown'
import type { MarkedExtension, Token } from 'marked'

export type HighlightColor = { id: string; hex: string; archived?: boolean; is_default?: boolean }

export const DEFAULT_HIGHLIGHT_COLORS: HighlightColor[] = [
  { id: 'red', hex: '#e78981' },
  { id: 'orange', hex: '#e5aa75' },
  { id: 'yellow', hex: '#e2c968', is_default: true },
  { id: 'green', hex: '#a3cd8a' },
  { id: 'blue', hex: '#89bce5' },
  { id: 'purple', hex: '#c49cdb' },
]

const HIGHLIGHT_NAME_PREFIX_RE = /^([a-z0-9_-]{1,32}):([\s\S]*)$/i
const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i
const highlightDelimiter = { resolve: 'PyneHighlight', mark: 'PyneHighlightMark' }

export function buildHighlightColorMap(colors: HighlightColor[]): Map<string, string> {
  const map = new Map<string, string>()
  for (const item of colors) {
    const id = item.id.trim().toLowerCase()
    const hex = item.hex.trim().toLowerCase()
    if (id && HEX_COLOR_RE.test(hex) && !map.has(id)) {
      map.set(id, hex)
      if (item.is_default) map.set('default', hex)
    }
  }
  return map
}

export function parseHighlightBody(
  body: string,
  colorMap: Map<string, string>,
): { colorId: string; hex: string; prefixLength: number; text: string } | null {
  const defaultHex = colorMap.get('default') ?? '#e2c968'
  const named = HIGHLIGHT_NAME_PREFIX_RE.exec(body)
  if (named) {
    const candidateId = named[1].toLowerCase()
    const hex = colorMap.get(candidateId)
    if (hex) {
      if (!named[2].trim()) return null
      return { colorId: candidateId, hex, prefixLength: named[1].length + 1, text: named[2] }
    }
  }
  if (!body.trim()) return null
  return { colorId: 'default', hex: defaultHex, prefixLength: 0, text: body }
}

/** Parse == delimiters as inline Markdown, so code and escapes retain precedence. */
export const highlightMarkdown: MarkdownConfig = {
  defineNodes: ['PyneHighlight', 'PyneHighlightMark'],
  parseInline: [{
    name: 'PyneHighlight',
    after: 'Emphasis',
    parse(cx, next, pos) {
      if (next !== 61 || cx.char(pos + 1) !== 61 || cx.char(pos - 1) === 61 || cx.char(pos + 2) === 61) return -1
      const before = cx.slice(pos - 1, pos)
      const after = cx.slice(pos + 2, pos + 3)
      return cx.addDelimiter(highlightDelimiter, pos, pos + 2, Boolean(after) && !/\s/.test(after), Boolean(before) && !/\s/.test(before))
    },
  }],
}

function findInlineLinkEnd(src: string, start: number): number {
  let i = start + 1
  let bracketDepth = 1
  while (i < src.length) {
    const ch = src[i]
    if (ch === '\\') { i += 2; continue }
    if (ch === '\n') return -1
    if (ch === '`') {
      let run = 0
      while (i + run < src.length && src[i + run] === '`') run++
      let j = i + run
      let closed = -1
      while (j < src.length) {
        if (src[j] === '`') {
          let closeRun = 0
          while (j + closeRun < src.length && src[j + closeRun] === '`') closeRun++
          if (closeRun === run) { closed = j + closeRun; break }
          j += closeRun
        } else j++
      }
      i = closed !== -1 ? closed : i + run
      continue
    }
    if (ch === '[') bracketDepth++
    else if (ch === ']') {
      bracketDepth--
      if (bracketDepth === 0) break
    }
    i++
  }
  if (bracketDepth !== 0 || src[i + 1] !== '(') return -1
  let j = i + 2
  let parenDepth = 1
  while (j < src.length) {
    const ch = src[j]
    if (ch === '\\') { j += 2; continue }
    if (ch === '\n') return -1
    if (ch === '(') parenDepth++
    else if (ch === ')') {
      parenDepth--
      if (parenDepth === 0) return j + 1
    }
    j++
  }
  return -1
}

function findHighlightClose(src: string): number {
  let i = 2
  while (i < src.length) {
    if (src[i] === '\\') {
      i += 2
      continue
    }
    if (src[i] === '[') {
      const linkEnd = findInlineLinkEnd(src, i)
      if (linkEnd !== -1) {
        i = linkEnd
        continue
      }
    }
    if (src[i] === '`') {
      let run = 0
      while (i + run < src.length && src[i + run] === '`') run++
      let j = i + run
      let closedAt = -1
      while (j < src.length) {
        if (src[j] === '`') {
          let closeRun = 0
          while (j + closeRun < src.length && src[j + closeRun] === '`') closeRun++
          if (closeRun === run) {
            closedAt = j + closeRun
            break
          }
          j += closeRun
        } else {
          j++
        }
      }
      i = closedAt !== -1 ? closedAt : i + run
      continue
    }
    if (src[i] === '=') {
      let j = i
      while (j < src.length && src[j] === '=') j++
      if (j - i === 2 && !/\s/.test(src[i - 1])) return i
      i = j
      continue
    }
    i++
  }
  return -1
}

/** Read-mode rendering uses the normal inline lexer and is sanitized by the caller. */
export function createHighlightMarked(getColors: () => HighlightColor[]): MarkedExtension {
  return {
    extensions: [{
      name: 'pyneHighlight',
      level: 'inline',
      start(src) { return src.indexOf('==') },
      tokenizer(src) {
        if (!src.startsWith('==')) return undefined
        if (src[2] === '=') {
          const eqRun = /^={3,}/.exec(src)
          return eqRun ? { type: 'text', raw: eqRun[0], text: eqRun[0] } : undefined
        }
        if (!src[2] || /\s/.test(src[2])) return undefined
        const closeAt = findHighlightClose(src)
        if (closeAt === -1) return undefined
        const colorMap = buildHighlightColorMap(getColors())
        const parsed = parseHighlightBody(src.slice(2, closeAt), colorMap)
        if (!parsed) return undefined
        return {
          type: 'pyneHighlight',
          raw: src.slice(0, closeAt + 2),
          text: parsed.text,
          hex: parsed.hex,
          colorId: parsed.colorId,
          tokens: this.lexer.inlineTokens(parsed.text),
        }
      },
      renderer(token) {
        const hex = typeof token.hex === 'string' && HEX_COLOR_RE.test(token.hex) ? token.hex : '#e2c968'
        const colorAttr = typeof token.colorId === 'string' && token.colorId !== 'default' ? ` data-highlight="${token.colorId}"` : ''
        return `<mark class="note-highlight"${colorAttr} style="--hl-color: ${hex}">${this.parser.parseInline(token.tokens as Token[])}</mark>`
      },
    }],
  }
}
