import { isolateHistory } from '@codemirror/commands'
import type { EditorState, Transaction } from '@codemirror/state'

const DATE_PARTS: Record<string, (date: Date) => string> = {
  YYYY: (date) => String(date.getFullYear()).padStart(4, '0'),
  YY: (date) => String(date.getFullYear()).slice(-2),
  MM: (date) => String(date.getMonth() + 1).padStart(2, '0'),
  M: (date) => String(date.getMonth() + 1),
  DD: (date) => String(date.getDate()).padStart(2, '0'),
  D: (date) => String(date.getDate()),
  HH: (date) => String(date.getHours()).padStart(2, '0'),
  H: (date) => String(date.getHours()),
  mm: (date) => String(date.getMinutes()).padStart(2, '0'),
  m: (date) => String(date.getMinutes()),
  ss: (date) => String(date.getSeconds()).padStart(2, '0'),
  s: (date) => String(date.getSeconds()),
}

const DATE_PART_TOKEN = /YYYY|YY|MM|M|DD|D|HH|H|mm|m|ss|s/g
const DATE_PART_RUN_LENGTHS: Record<string, readonly number[]> = {
  Y: [2, 4],
  M: [1, 2],
  D: [1, 2],
  H: [1, 2],
  m: [1, 2],
  s: [1, 2],
}

const FORMAT_HELP =
  'Use only YYYY, YY, MM, M, DD, D, HH, H, mm, m, ss, s, plus punctuation or spaces. Month names, ordinal tokens, and bracketed Moment literals are not supported.'

export function validateTemplateDateFormat(format: string): string | null {
  if (!format || format.length > 100 || /[\r\n\0]/.test(format)) {
    return 'Template date/time formats must be 1 to 100 characters on one line.'
  }

  for (let index = 0; index < format.length;) {
    const character = format[index]
    if (character === '[' || character === ']') {
      return `Unsupported template date/time format. ${FORMAT_HELP}`
    }
    if (!/\p{L}/u.test(character)) {
      index++
      continue
    }

    let end = index + 1
    while (format[end] === character) end++
    const allowedLengths = DATE_PART_RUN_LENGTHS[character]
    if (!allowedLengths?.includes(end - index)) {
      let wordStart = index
      while (wordStart > 0 && /\p{L}/u.test(format[wordStart - 1])) wordStart--
      let wordEnd = end
      while (wordEnd < format.length && /\p{L}/u.test(format[wordEnd])) wordEnd++
      return `Unsupported template date/time format near "${format.slice(wordStart, wordEnd)}". ${FORMAT_HELP}`
    }
    index = end
  }

  return null
}

export function formatTemplateDate(date: Date, format: string): string {
  const error = validateTemplateDateFormat(format)
  if (error) throw new Error(error)
  return format.replace(DATE_PART_TOKEN, (token, offset: number, source: string) => {
    const tokenLetter = token[0].toLowerCase()
    const before = source[offset - 1]?.toLowerCase()
    const after = source[offset + token.length]?.toLowerCase()
    if (before === tokenLetter || after === tokenLetter) return token
    return DATE_PARTS[token]?.(date) ?? token
  })
}

export type TemplateValues = {
  title: string
  dateFormat: string
  timeFormat: string
  now?: Date
}

export function interpolateTemplate(source: string, values: TemplateValues): string {
  const now = values.now ?? new Date()
  return source.replace(/\{\{(title|date|time)(?::([^{}]*))?\}\}/g, (placeholder, name: string, customFormat?: string) => {
    if (name === 'title') return values.title
    const format = customFormat ?? (name === 'date' ? values.dateFormat : values.timeFormat)
    return formatTemplateDate(now, format)
  })
}

export function createTemplateInsertion(state: EditorState, text: string): Transaction | null {
  if (!text) return null
  const { from, to } = state.selection.main
  const inserted = state.toText(text)
  return state.update({
    changes: { from, to, insert: text },
    selection: { anchor: from + inserted.length },
    userEvent: 'input.type',
    annotations: isolateHistory.of('full'),
  })
}
