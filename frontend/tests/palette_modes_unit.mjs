import assert from 'node:assert/strict'
import {
  DEFAULT_PALETTE_PREFIXES,
  buildPalettePrefixOverrides,
  isValidPalettePrefixChar,
  parsePaletteInput,
  resolvePalettePrefixes,
  validatePalettePrefixDraft,
} from '../src/app/paletteModes.ts'

// Default file mode
assert.deepEqual(parsePaletteInput(''), { mode: 'file', prefix: '', query: '', rawQuery: '', escaped: false })
assert.deepEqual(parsePaletteInput('alpha.md'), { mode: 'file', prefix: '', query: 'alpha.md', rawQuery: 'alpha.md', escaped: false })

// Command mode: >zoom and > zoom give same query
assert.deepEqual(parsePaletteInput('>zoom'), { mode: 'command', prefix: '>', query: 'zoom', rawQuery: 'zoom', escaped: false })
assert.deepEqual(parsePaletteInput('> zoom'), { mode: 'command', prefix: '>', query: 'zoom', rawQuery: ' zoom', escaped: false })

// Content mode preserves rawQuery whitespace verbatim (provisional '%' default)
assert.deepEqual(parsePaletteInput('%  hello '), { mode: 'content', prefix: '%', query: 'hello', rawQuery: '  hello ', escaped: false })

// Metadata, heading, line modes
assert.deepEqual(parsePaletteInput('@status=pending #work'), { mode: 'metadata', prefix: '@', query: 'status=pending #work', rawQuery: 'status=pending #work', escaped: false })
assert.deepEqual(parsePaletteInput('#Architecture'), { mode: 'heading', prefix: '#', query: 'Architecture', rawQuery: 'Architecture', escaped: false })
assert.deepEqual(parsePaletteInput(':42'), { mode: 'line', prefix: ':', query: '42', rawQuery: '42', escaped: false })

// Backslash literal escape
assert.deepEqual(parsePaletteInput('\\%literal.md'), { mode: 'file', prefix: '', query: '%literal.md', rawQuery: '%literal.md', escaped: true })
assert.deepEqual(parsePaletteInput('\\\\double'), { mode: 'file', prefix: '', query: '\\double', rawQuery: '\\double', escaped: true })

// Only first character is interpreted as prefix
assert.deepEqual(parsePaletteInput('notes%draft'), { mode: 'file', prefix: '', query: 'notes%draft', rawQuery: 'notes%draft', escaped: false })

// Custom prefix overrides
const custom = resolvePalettePrefixes({ content: '!', command: ';' })
assert.equal(custom.content, '!')
assert.equal(custom.command, ';')
assert.equal(custom.metadata, DEFAULT_PALETTE_PREFIXES.metadata)
assert.deepEqual(parsePaletteInput('!needle', custom), { mode: 'content', prefix: '!', query: 'needle', rawQuery: 'needle', escaped: false })
assert.deepEqual(parsePaletteInput('%needle', custom), { mode: 'file', prefix: '', query: '%needle', rawQuery: '%needle', escaped: false })

// Prefix validation and override builder
assert.equal(isValidPalettePrefixChar('!'), true)
assert.equal(isValidPalettePrefixChar('>'), true)
assert.equal(isValidPalettePrefixChar('~'), true)
assert.equal(isValidPalettePrefixChar('$'), true)
assert.equal(isValidPalettePrefixChar(''), false)
assert.equal(isValidPalettePrefixChar('!!'), false)
assert.equal(isValidPalettePrefixChar('a'), false)
assert.equal(isValidPalettePrefixChar('1'), false)
assert.equal(isValidPalettePrefixChar(' '), false)
assert.equal(isValidPalettePrefixChar('\\'), false)
assert.equal(isValidPalettePrefixChar('\n'), false)

assert.equal(validatePalettePrefixDraft({ ...DEFAULT_PALETTE_PREFIXES }), null)
assert.equal(validatePalettePrefixDraft({ ...DEFAULT_PALETTE_PREFIXES, command: '?', content: '>' }), null)
assert.match(validatePalettePrefixDraft({ ...DEFAULT_PALETTE_PREFIXES, content: '>' }) ?? '', /both Commands and Content/)
assert.match(validatePalettePrefixDraft({ ...DEFAULT_PALETTE_PREFIXES, content: 'a' }) ?? '', /Content prefix must be/)
assert.match(validatePalettePrefixDraft({ ...DEFAULT_PALETTE_PREFIXES, content: '\\' }) ?? '', /Content prefix must be/)

assert.deepEqual(buildPalettePrefixOverrides({ ...DEFAULT_PALETTE_PREFIXES }), {})
assert.deepEqual(buildPalettePrefixOverrides({ ...DEFAULT_PALETTE_PREFIXES, content: '!' }), { content: '!' })
assert.deepEqual(
  buildPalettePrefixOverrides({ ...DEFAULT_PALETTE_PREFIXES, command: '?', content: '>' }),
  { command: '?', content: '>' },
)

console.log('palette modes unit checks passed')
