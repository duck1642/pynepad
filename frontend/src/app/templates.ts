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

export function formatTemplateDate(date: Date, format: string): string {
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
