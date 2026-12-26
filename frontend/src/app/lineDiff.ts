export type LineChange =
  | { kind: 'equal'; oldLine: string; newLine: string; oldNumber: number; newNumber: number }
  | { kind: 'delete'; oldLine: string; oldNumber: number }
  | { kind: 'insert'; newLine: string; newNumber: number }

const MAX_DIFF_CELLS = 1_000_000

/** A small, dependency-free LCS diff. Large changed regions are grouped as remove/add. */
export function diffLines(before: string, after: string): LineChange[] {
  const oldLines = before.split(/\r?\n/)
  const newLines = after.split(/\r?\n/)
  let prefix = 0
  while (prefix < oldLines.length && prefix < newLines.length && oldLines[prefix] === newLines[prefix]) prefix++
  let suffix = 0
  while (suffix < oldLines.length - prefix && suffix < newLines.length - prefix
    && oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]) suffix++

  const oldMiddle = oldLines.slice(prefix, oldLines.length - suffix)
  const newMiddle = newLines.slice(prefix, newLines.length - suffix)
  const cells = (oldMiddle.length + 1) * (newMiddle.length + 1)
  const pairs: Array<[number, number]> = []
  if (cells <= MAX_DIFF_CELLS) {
    const width = newMiddle.length + 1
    const table = new Uint32Array(cells)
    for (let i = oldMiddle.length - 1; i >= 0; i--) {
      for (let j = newMiddle.length - 1; j >= 0; j--) {
        const at = i * width + j
        table[at] = oldMiddle[i] === newMiddle[j]
          ? table[(i + 1) * width + j + 1] + 1
          : Math.max(table[(i + 1) * width + j], table[i * width + j + 1])
      }
    }
    let i = 0
    let j = 0
    while (i < oldMiddle.length && j < newMiddle.length) {
      if (oldMiddle[i] === newMiddle[j]) { pairs.push([i++, j++]); continue }
      if (table[(i + 1) * width + j] >= table[i * width + j + 1]) i++
      else j++
    }
  }

  const changes: LineChange[] = []
  let i = 0
  let j = 0
  let oldNumber = 1
  let newNumber = 1
  const equal = (oldLine: string, newLine: string) => {
    changes.push({ kind: 'equal', oldLine, newLine, oldNumber: oldNumber++, newNumber: newNumber++ })
  }
  const remove = (oldLine: string) => changes.push({ kind: 'delete', oldLine, oldNumber: oldNumber++ })
  const insert = (newLine: string) => changes.push({ kind: 'insert', newLine, newNumber: newNumber++ })

  for (let p = 0; p < prefix; p++) equal(oldLines[p], newLines[p])
  for (const [matchI, matchJ] of pairs) {
    while (i < matchI) remove(oldMiddle[i++])
    while (j < matchJ) insert(newMiddle[j++])
    equal(oldMiddle[i], newMiddle[j])
    i++; j++
  }
  while (i < oldMiddle.length) remove(oldMiddle[i++])
  while (j < newMiddle.length) insert(newMiddle[j++])
  for (let p = suffix; p > 0; p--) equal(oldLines[oldLines.length - p], newLines[newLines.length - p])
  return changes
}
