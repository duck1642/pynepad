import { isAlias, isMap, isScalar, isSeq, parseDocument, type Pair, type Scalar, type YAMLMap, type YAMLSeq } from 'yaml'
import { findFrontmatterBounds, parseFrontmatter, type FrontmatterBounds } from './frontmatter.ts'

export interface TextEdit {
  from: number
  to: number
  insert: string
}

export interface EditableFrontmatterItem {
  index: number
  editable: boolean
  canRemoveItem: boolean
  rawText: string
}

export interface EditableFrontmatterField {
  key: string
  kind: 'scalar' | 'list'
  editable: boolean
  canAddItem: boolean
  rawText: string
  items?: EditableFrontmatterItem[]
}

interface ParsedFrontmatterAst {
  bounds: FrontmatterBounds
  innerNormalized: string
  innerOffsets: number[]
  eol: string
  map: YAMLMap<unknown, unknown>
}

function normalizeLineEndings(text: string): { normalized: string; offsets: number[] } {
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

const YAML_UNSAFE_PLAIN_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\r\n\u0085\u2028\u2029]/

function escapeYamlDoubleQuoted(value: string): string {
  return JSON.stringify(value)
    .replace(/\x7f/g, '\\u007f')
    .replace(/\u0085/g, '\\u0085')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

function canStayPlainYaml(value: string, inFlow: boolean): boolean {
  if (!value) return false
  if (/^\s|\s$/.test(value)) return false
  if (YAML_UNSAFE_PLAIN_RE.test(value)) return false
  if (/:[\s]|:$/.test(value) || /[ \t]#/.test(value)) return false
  if (/^[-?:,[\]{}#&*!|>'"%@`]/.test(value)) return false
  if (inFlow && /[,[\]{}]/.test(value)) return false
  const doc = parseDocument(`k: ${value}`, { schema: 'core' })
  if (doc.errors.length !== 0 || doc.warnings.length !== 0 || !isMap(doc.contents)) return false
  if (doc.contents.items.length !== 1) return false
  const pairValue = doc.contents.items[0].value
  return isScalar(pairValue) && pairValue.type === 'PLAIN' && typeof pairValue.value === 'string' && pairValue.value === value
}

export function encodeYamlScalar(value: string, preferredStyle: string, inFlow: boolean): string {
  if (value === '') return '""'
  if (preferredStyle === 'QUOTE_DOUBLE') {
    return escapeYamlDoubleQuoted(value)
  }
  if (preferredStyle === 'QUOTE_SINGLE') {
    if (!YAML_UNSAFE_PLAIN_RE.test(value)) return `'${value.replace(/'/g, "''")}'`
    return escapeYamlDoubleQuoted(value)
  }
  if (preferredStyle === 'PLAIN' && canStayPlainYaml(value, inFlow)) {
    return value
  }
  return escapeYamlDoubleQuoted(value)
}

function encodeYamlKey(key: string): string {
  if (
    key &&
    !/^\s|\s$/.test(key) &&
    !YAML_UNSAFE_PLAIN_RE.test(key) &&
    !/:[\s]|:$/.test(key) &&
    !/[ \t]#/.test(key) &&
    !/^[-?:,[\]{}#&*!|>'"%@`]/.test(key)
  ) {
    const doc = parseDocument(`${key}: v`, { schema: 'core' })
    if (doc.errors.length === 0 && doc.warnings.length === 0 && isMap(doc.contents) && doc.contents.items.length === 1) {
      const pairKey = doc.contents.items[0].key
      if (isScalar(pairKey) && pairKey.type === 'PLAIN' && typeof pairKey.value === 'string' && pairKey.value === key) {
        return key
      }
    }
  }
  return escapeYamlDoubleQuoted(key)
}

function applyTextEdit(text: string, edit: TextEdit): string {
  return text.slice(0, edit.from) + edit.insert + text.slice(edit.to)
}

function validateEdit(docText: string, edit: TextEdit): TextEdit | null {
  if (!Number.isInteger(edit.from) || !Number.isInteger(edit.to) || edit.from < 0 || edit.to < edit.from || edit.to > docText.length) {
    return null
  }
  const next = applyTextEdit(docText, edit)
  return parseFrontmatter(next).kind === 'valid' ? edit : null
}

function parseFrontmatterAst(docText: string): ParsedFrontmatterAst | null {
  const bounds = findFrontmatterBounds(docText)
  if (!bounds) return null
  const { normalized: innerNormalized, offsets: innerOffsets } = normalizeLineEndings(bounds.innerYaml)
  const doc = parseDocument(innerNormalized, { schema: 'core', uniqueKeys: true })
  if (doc.errors.length !== 0 || !isMap(doc.contents)) return null
  const eol = docText.slice(bounds.blockFrom, bounds.blockTo).includes('\r\n') ? '\r\n' : '\n'
  return {
    bounds,
    innerNormalized,
    innerOffsets,
    eol,
    map: doc.contents,
  }
}

function getPairKey(pair: Pair<unknown, unknown>): string | null {
  if (!isScalar(pair.key)) return null
  const val = pair.key.value
  if (val === null || val === undefined) return String(val)
  if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') return String(val)
  return null
}

function findPair(map: YAMLMap<unknown, unknown>, fieldKey: string): Pair<unknown, unknown> | null {
  for (const pair of map.items) {
    if (getPairKey(pair) === fieldKey) return pair
  }
  return null
}

function inspectScalarNode(node: unknown, innerNormalized: string): { editable: boolean; rawText: string; scalar?: Scalar<unknown> } {
  if (!node || typeof node !== 'object' || isAlias(node) || !isScalar(node)) {
    return { editable: false, rawText: '' }
  }
  if (node.anchor) return { editable: false, rawText: '' }
  if (node.tag !== undefined && node.tag !== 'tag:yaml.org,2002:str') {
    return { editable: false, rawText: '' }
  }
  if (node.type === 'BLOCK_LITERAL' || node.type === 'BLOCK_FOLDED') {
    return { editable: false, rawText: '' }
  }
  if (!node.range) return { editable: false, rawText: '' }
  const [from, to] = node.range
  if (from < 0 || to < from || to > innerNormalized.length) {
    return { editable: false, rawText: '' }
  }
  const rawSlice = innerNormalized.slice(from, to)
  if (/[\r\n]/.test(rawSlice)) {
    return { editable: false, rawText: '' }
  }
  let rawText = ''
  if (node.value === null || node.value === undefined) {
    rawText = ''
  } else if (typeof node.value === 'string') {
    rawText = node.value
  } else if (typeof node.value === 'number' || typeof node.value === 'boolean') {
    rawText = String(node.value)
  } else if (node.value instanceof Date) {
    rawText = node.value.toISOString()
  } else {
    return { editable: false, rawText: '' }
  }
  return { editable: true, rawText, scalar: node }
}

function isEditableSeq(node: unknown): node is YAMLSeq<unknown> {
  if (!node || typeof node !== 'object' || isAlias(node) || !isSeq(node)) return false
  if (node.anchor) return false
  if (node.tag !== undefined && node.tag !== 'tag:yaml.org,2002:seq') return false
  return Boolean(node.range)
}

function lineStartOf(text: string, pos: number): number {
  if (pos <= 0) return 0
  return text.lastIndexOf('\n', pos - 1) + 1
}

function lineEndOf(text: string, pos: number): number {
  const nl = text.indexOf('\n', pos)
  return nl === -1 ? text.length : nl
}

function getBlockItemBounds(innerNormalized: string, item: unknown): { lineStart: number; lineEnd: number; indent: string } | null {
  if (!item || typeof item !== 'object' || !('range' in item)) return null
  const range = (item as { range?: [number, number, number] | null }).range
  if (!range) return null
  const [start, valueEnd, nodeEnd] = range
  const lineStart = lineStartOf(innerNormalized, start)
  const trimmedEnd = (() => {
    let end = Math.max(valueEnd, nodeEnd)
    while (end > start && innerNormalized[end - 1] === '\n') end--
    return end
  })()
  const lineEnd = lineEndOf(innerNormalized, Math.max(start, trimmedEnd))
  const startLineEnd = lineEndOf(innerNormalized, start)
  if (lineEnd !== startLineEnd) return null
  const line = innerNormalized.slice(lineStart, lineEnd)
  const match = /^([ \t]*)-(?:$|[ \t])/.exec(line)
  if (!match) return null
  return { lineStart, lineEnd, indent: match[1] }
}

function getLastBlockItemInsertion(innerNormalized: string, seq: YAMLSeq<unknown>): { insertAt: number; indent: string } | null {
  if (seq.items.length === 0) return null
  const last = seq.items[seq.items.length - 1]
  if (!last || typeof last !== 'object' || !('range' in last)) return null
  const range = (last as { range?: [number, number, number] | null }).range
  if (!range) return null
  const [start, valueEnd, nodeEnd] = range
  const firstLineStart = lineStartOf(innerNormalized, start)
  const firstLine = innerNormalized.slice(firstLineStart, lineEndOf(innerNormalized, start))
  const match = /^([ \t]*)-(?:$|[ \t])/.exec(firstLine)
  if (!match) return null
  let end = Math.max(valueEnd, nodeEnd)
  while (end > start && innerNormalized[end - 1] === '\n') end--
  const insertAt = lineEndOf(innerNormalized, Math.max(start, end))
  return { insertAt, indent: match[1] }
}

function getFlowBrackets(innerNormalized: string, seq: YAMLSeq<unknown>): { openBracket: number; closeBracket: number } | null {
  if (!seq.range) return null
  const [seqFrom, seqTo] = seq.range
  const openBracket = innerNormalized.indexOf('[', seqFrom)
  const closeBracket = innerNormalized.lastIndexOf(']', seqTo - 1)
  if (openBracket === -1 || closeBracket === -1 || openBracket < seqFrom || closeBracket <= openBracket) {
    return null
  }
  return { openBracket, closeBracket }
}

function findFlowRemovalRange(innerNormalized: string, seq: YAMLSeq<unknown>, itemIndex: number): { from: number; to: number } | null {
  const brackets = getFlowBrackets(innerNormalized, seq)
  if (!brackets) return null
  const item = seq.items[itemIndex]
  if (!item || typeof item !== 'object' || !('range' in item)) return null
  const range = (item as { range?: [number, number, number] | null }).range
  if (!range) return null
  const [itemFrom, itemTo] = range
  if (seq.items.length === 1) {
    const inside = innerNormalized.slice(brackets.openBracket + 1, brackets.closeBracket)
    if (inside.includes('#')) return null
    return { from: brackets.openBracket + 1, to: brackets.closeBracket }
  }
  if (itemIndex === 0) {
    const next = seq.items[1]
    const nextRange = next && typeof next === 'object' && 'range' in next ? (next as { range?: [number, number, number] | null }).range : null
    if (!nextRange) return null
    const between = innerNormalized.slice(itemTo, nextRange[0])
    if (!/^\s*,\s*$/.test(between)) return null
    return { from: itemFrom, to: nextRange[0] }
  }
  const prev = seq.items[itemIndex - 1]
  const prevRange = prev && typeof prev === 'object' && 'range' in prev ? (prev as { range?: [number, number, number] | null }).range : null
  if (!prevRange) return null
  const between = innerNormalized.slice(prevRange[1], itemFrom)
  if (!/^\s*,\s*$/.test(between)) return null
  return { from: prevRange[1], to: itemTo }
}

function getKeyColonPos(innerNormalized: string, pair: Pair<unknown, unknown>): number | null {
  if (!isScalar(pair.key) || !pair.key.range) return null
  const keyEnd = pair.key.range[1]
  const colonPos = innerNormalized.indexOf(':', keyEnd)
  if (colonPos === -1) return null
  if (colonPos > lineEndOf(innerNormalized, keyEnd)) return null
  return colonPos
}

function canRemoveBlockItem(innerNormalized: string, pair: Pair<unknown, unknown>, seq: YAMLSeq<unknown>, itemIndex: number): boolean {
  const itemBounds = getBlockItemBounds(innerNormalized, seq.items[itemIndex])
  if (!itemBounds) return false
  if (seq.items.length === 1) {
    return getKeyColonPos(innerNormalized, pair) !== null
  }
  return true
}

function getFlowAddPlacement(innerNormalized: string, seq: YAMLSeq<unknown>): { from: number; to: number; prefix: string } | null {
  const brackets = getFlowBrackets(innerNormalized, seq)
  if (!brackets) return null
  const beforeClose = innerNormalized.slice(brackets.openBracket + 1, brackets.closeBracket)
  if (beforeClose.includes('\n')) return null
  if (seq.items.length === 0) {
    if (beforeClose.includes('#')) return null
    return { from: brackets.openBracket + 1, to: brackets.closeBracket, prefix: '' }
  }
  const last = seq.items[seq.items.length - 1]
  const lastRange = last && typeof last === 'object' && 'range' in last ? (last as { range?: [number, number, number] | null }).range : null
  if (!lastRange) return null
  const afterLast = innerNormalized.slice(lastRange[1], brackets.closeBracket)
  if (afterLast.includes('#')) return null
  const trimmedBeforeClose = beforeClose.trimEnd()
  if (trimmedBeforeClose.endsWith(',')) {
    const hasSpaceAfterComma = /,\s+$/.test(beforeClose)
    return { from: brackets.closeBracket, to: brackets.closeBracket, prefix: hasSpaceAfterComma ? '' : ' ' }
  }
  const lastNonWs = brackets.openBracket + 1 + trimmedBeforeClose.length
  return { from: lastNonWs, to: lastNonWs, prefix: ', ' }
}

function canAddToSeq(innerNormalized: string, seq: YAMLSeq<unknown>): boolean {
  if (seq.flow === true) {
    return getFlowAddPlacement(innerNormalized, seq) !== null
  }
  return getLastBlockItemInsertion(innerNormalized, seq) !== null
}

function toDocPos(ast: ParsedFrontmatterAst, normalizedPos: number): number {
  return ast.bounds.openEnd + ast.innerOffsets[normalizedPos]
}

export function inspectEditableFrontmatter(docText: string): EditableFrontmatterField[] {
  const ast = parseFrontmatterAst(docText)
  if (!ast) return []
  const fields: EditableFrontmatterField[] = []
  for (const pair of ast.map.items) {
    const key = getPairKey(pair)
    if (key === null) continue
    const val = pair.value
    if (isSeq(val)) {
      const seqEditable = isEditableSeq(val)
      const items: EditableFrontmatterItem[] = val.items.map((item, index) => {
        const inspected = seqEditable ? inspectScalarNode(item, ast.innerNormalized) : { editable: false, rawText: '' }
        const canRemoveItem = seqEditable && (
          val.flow === true
            ? findFlowRemovalRange(ast.innerNormalized, val, index) !== null
            : canRemoveBlockItem(ast.innerNormalized, pair, val, index)
        )
        return {
          index,
          editable: inspected.editable,
          canRemoveItem,
          rawText: inspected.rawText,
        }
      })
      fields.push({
        key,
        kind: 'list',
        editable: false,
        canAddItem: seqEditable && canAddToSeq(ast.innerNormalized, val),
        rawText: '',
        items,
      })
      continue
    }
    const inspected = inspectScalarNode(val, ast.innerNormalized)
    fields.push({
      key,
      kind: 'scalar',
      editable: inspected.editable,
      canAddItem: false,
      rawText: inspected.rawText,
    })
  }
  return fields
}

export function planEditScalarField(docText: string, fieldKey: string, nextValue: string): TextEdit | null {
  const ast = parseFrontmatterAst(docText)
  if (!ast) return null
  const pair = findPair(ast.map, fieldKey)
  if (!pair) return null
  const inspected = inspectScalarNode(pair.value, ast.innerNormalized)
  if (!inspected.editable || !inspected.scalar?.range) return null
  const [from, to] = inspected.scalar.range
  const encoded = encodeYamlScalar(nextValue, inspected.scalar.type ?? 'PLAIN', ast.map.flow === true)
  let insert = encoded
  if (from === to) {
    if (from > 0 && ast.innerNormalized[from - 1] === ':') insert = ` ${insert}`
    if (ast.innerNormalized[to] === '#') insert = `${insert} `
  }
  const edit = validateEdit(docText, {
    from: toDocPos(ast, from),
    to: toDocPos(ast, to),
    insert,
  })
  if (!edit) return null
  const nextAst = parseFrontmatterAst(applyTextEdit(docText, edit))
  if (!nextAst) return null
  const prevKeys = ast.map.items.map(getPairKey)
  const nextKeys = nextAst.map.items.map(getPairKey)
  if (prevKeys.length !== nextKeys.length || prevKeys.some((key, index) => key !== nextKeys[index])) {
    return null
  }
  const nextPair = findPair(nextAst.map, fieldKey)
  if (!nextPair) return null
  const nextInspected = inspectScalarNode(nextPair.value, nextAst.innerNormalized)
  if (!nextInspected.editable || nextInspected.rawText !== nextValue) return null
  return edit
}

export function planEditListItem(docText: string, fieldKey: string, itemIndex: number, nextValue: string): TextEdit | null {
  const ast = parseFrontmatterAst(docText)
  if (!ast) return null
  const pair = findPair(ast.map, fieldKey)
  if (!pair || !isEditableSeq(pair.value)) return null
  const seq = pair.value
  if (itemIndex < 0 || itemIndex >= seq.items.length) return null
  const inspected = inspectScalarNode(seq.items[itemIndex], ast.innerNormalized)
  if (!inspected.editable || !inspected.scalar?.range) return null
  const [from, to] = inspected.scalar.range
  const encoded = encodeYamlScalar(nextValue, inspected.scalar.type ?? 'PLAIN', seq.flow === true)
  let insert = encoded
  if (from === to) {
    if (from > 0 && ast.innerNormalized[from - 1] === '-' && seq.flow !== true) insert = ` ${insert}`
    if (ast.innerNormalized[to] === '#') insert = `${insert} `
  }
  return validateEdit(docText, {
    from: toDocPos(ast, from),
    to: toDocPos(ast, to),
    insert,
  })
}

export function planAddListItem(docText: string, fieldKey: string, newValue: string): TextEdit | null {
  const ast = parseFrontmatterAst(docText)
  if (!ast) return null
  const pair = findPair(ast.map, fieldKey)
  if (!pair || !isEditableSeq(pair.value)) return null
  const seq = pair.value

  if (seq.flow === true) {
    const placement = getFlowAddPlacement(ast.innerNormalized, seq)
    if (!placement) return null
    const encoded = encodeYamlScalar(newValue, 'PLAIN', true)
    return validateEdit(docText, {
      from: toDocPos(ast, placement.from),
      to: toDocPos(ast, placement.to),
      insert: `${placement.prefix}${encoded}`,
    })
  }

  const insertion = getLastBlockItemInsertion(ast.innerNormalized, seq)
  if (!insertion) return null
  const encoded = encodeYamlScalar(newValue, 'PLAIN', false)
  return validateEdit(docText, {
    from: toDocPos(ast, insertion.insertAt),
    to: toDocPos(ast, insertion.insertAt),
    insert: `${ast.eol}${insertion.indent}- ${encoded}`,
  })
}

export function planRemoveListItem(docText: string, fieldKey: string, itemIndex: number): TextEdit | null {
  const ast = parseFrontmatterAst(docText)
  if (!ast) return null
  const pair = findPair(ast.map, fieldKey)
  if (!pair || !isEditableSeq(pair.value)) return null
  const seq = pair.value
  if (itemIndex < 0 || itemIndex >= seq.items.length) return null

  if (seq.flow === true) {
    const removal = findFlowRemovalRange(ast.innerNormalized, seq, itemIndex)
    if (!removal) return null
    return validateEdit(docText, {
      from: toDocPos(ast, removal.from),
      to: toDocPos(ast, removal.to),
      insert: '',
    })
  }

  const itemBounds = getBlockItemBounds(ast.innerNormalized, seq.items[itemIndex])
  if (!itemBounds) return null
  if (seq.items.length === 1) {
    const colonPos = getKeyColonPos(ast.innerNormalized, pair)
    if (colonPos === null) return null
    const keyLineEnd = lineEndOf(ast.innerNormalized, colonPos)
    const afterColon = ast.innerNormalized.slice(colonPos + 1, keyLineEnd).trimStart()
    const head = afterColon.startsWith('#') ? ` [] ${afterColon}` : ' []'
    const betweenLines = itemBounds.lineStart > keyLineEnd + 1
      ? ast.innerNormalized.slice(keyLineEnd + 1, itemBounds.lineStart)
      : ''
    const soloItem = seq.items[0]
    const soloRange = soloItem && typeof soloItem === 'object' && 'range' in soloItem
      ? (soloItem as { range?: [number, number, number] | null }).range
      : null
    const tailAfterItem = soloRange && soloRange[1] <= itemBounds.lineEnd
      ? ast.innerNormalized.slice(soloRange[1], itemBounds.lineEnd).trimStart()
      : ''
    const itemComment = tailAfterItem.startsWith('#') ? tailAfterItem : ''
    let insert = head
    if (betweenLines || itemComment) {
      const preservedBetween = betweenLines.replace(/\n/g, ast.eol)
      if (itemComment) {
        insert = `${head}${ast.eol}${preservedBetween}${itemBounds.indent}${itemComment}`
      } else {
        insert = `${head}${ast.eol}${preservedBetween.slice(0, -ast.eol.length)}`
      }
    }
    return validateEdit(docText, {
      from: toDocPos(ast, colonPos + 1),
      to: toDocPos(ast, itemBounds.lineEnd),
      insert,
    })
  }

  if (itemBounds.lineEnd < ast.innerNormalized.length && ast.innerNormalized[itemBounds.lineEnd] === '\n') {
    return validateEdit(docText, {
      from: toDocPos(ast, itemBounds.lineStart),
      to: toDocPos(ast, itemBounds.lineEnd + 1),
      insert: '',
    })
  }
  const removeFrom = itemBounds.lineStart > 0 && ast.innerNormalized[itemBounds.lineStart - 1] === '\n'
    ? itemBounds.lineStart - 1
    : itemBounds.lineStart
  return validateEdit(docText, {
    from: toDocPos(ast, removeFrom),
    to: toDocPos(ast, itemBounds.lineEnd),
    insert: '',
  })
}

export function planAddProperty(docText: string, key: string, value: string): TextEdit | null {
  if (!key || key.trim().length === 0) return null
  const ast = parseFrontmatterAst(docText)
  if (!ast) return null
  for (const pair of ast.map.items) {
    if (getPairKey(pair) === key) return null
  }
  const encodedKey = encodeYamlKey(key)
  const encodedValue = encodeYamlScalar(value, 'PLAIN', false)
  const closeFrom = ast.bounds.closeFrom
  const insert = `${encodedKey}: ${encodedValue}${ast.eol}`
  return validateEdit(docText, {
    from: closeFrom,
    to: closeFrom,
    insert,
  })
}
