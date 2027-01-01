import type { ThemeId } from '../../sharedTypes'

export type FontPreset = { id: string; label: string; stack: string[]; matches?: string[] }

export const builtInThemes: { value: ThemeId; label: string }[] = [
  { value: 'warm-charcoal', label: 'Warm Charcoal' },
  { value: 'warm-paper', label: 'Warm Paper' },
  { value: 'sage-dark', label: 'Sage Dark' },
  { value: 'sage-light', label: 'Sage Light' },
]

export const uiFontPresets: FontPreset[] = [
  { id: 'system', label: 'System UI', stack: ['Segoe UI', 'system-ui', '-apple-system', 'sans-serif'], matches: ['system-ui', 'Segoe UI'] },
  { id: 'inter', label: 'Inter', stack: ['Inter', 'Segoe UI', 'system-ui', 'sans-serif'], matches: ['Inter'] },
  { id: 'humanist', label: 'Humanist Sans', stack: ['Calibri', 'Trebuchet MS', 'Segoe UI', 'sans-serif'], matches: ['Calibri'] },
]

export const bodyFontPresets: FontPreset[] = [
  { id: 'palatino', label: 'Palatino (Serif)', stack: ['Palatino Linotype', 'Book Antiqua', 'Georgia', 'serif'], matches: ['serif', 'Palatino Linotype'] },
  { id: 'georgia', label: 'Georgia (Serif)', stack: ['Georgia', 'Cambria', 'Times New Roman', 'serif'], matches: ['Georgia'] },
  { id: 'sans', label: 'System Sans', stack: ['Segoe UI', 'system-ui', '-apple-system', 'sans-serif'], matches: ['Segoe UI', 'system-ui'] },
  { id: 'mono', label: 'Monospace', stack: ['Cascadia Code', 'Consolas', 'Courier New', 'monospace'], matches: ['Cascadia Code', 'monospace'] },
]

export const monoFontPresets: FontPreset[] = [
  { id: 'cascadia', label: 'Cascadia / Consolas', stack: ['Cascadia Code', 'Consolas', 'Courier New', 'monospace'], matches: ['monospace', 'Cascadia Code', 'Consolas'] },
  { id: 'jetbrains', label: 'JetBrains / Fira Mono', stack: ['JetBrains Mono', 'Fira Code', 'Cascadia Code', 'Consolas', 'monospace'], matches: ['JetBrains Mono', 'Fira Code'] },
  { id: 'courier', label: 'Courier', stack: ['Courier New', 'Consolas', 'monospace'], matches: ['Courier New'] },
]

export const fontWeightOptions: { value: number; label: string }[] = [
  { value: 300, label: 'Light' },
  { value: 400, label: 'Regular' },
  { value: 500, label: 'Medium' },
  { value: 600, label: 'Semibold' },
]

export const markdownFontWeightOptions: { value: number; label: string }[] = [
  ...fontWeightOptions,
  { value: 700, label: 'Bold' },
  { value: 800, label: 'Extra Bold' },
]

export function activeFontPreset(presets: FontPreset[], stack: string[]): FontPreset | undefined {
  const primary = stack[0] ?? ''
  return presets.find((preset) => preset.stack[0] === primary || preset.matches?.includes(primary))
}

export function fontDisplayLabel(presets: FontPreset[], stack: string[]): string {
  return activeFontPreset(presets, stack)?.label ?? stack[0] ?? 'Default'
}

export function weightLabel(weight: number): string {
  return fontWeightOptions.find((option) => option.value === weight)?.label ?? String(weight)
}

export function markdownWeightLabel(weight: number | null): string {
  if (weight === null) return 'Theme default'
  return markdownFontWeightOptions.find((option) => option.value === weight)?.label ?? String(weight)
}
