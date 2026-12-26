export type LineChange =
  | { kind: 'equal'; oldLine: string; newLine: string; oldNumber: number; newNumber: number }
  | { kind: 'delete'; oldLine: string; oldNumber: number }
  | { kind: 'insert'; newLine: string; newNumber: number }

const MAX_EDIT_DISTANCE = 2048

function myersMatchPairs(
  oldLines: string[],
  newLines: string[],
): Array<[number, number]> | null {
  const n = oldLines.length
  const m = newLines.length
  const maxD = Math.min(n + m, MAX_EDIT_DISTANCE)
  const v = new Int32Array(2 * maxD + 1)
  const trace: Int32Array[] = []
  let foundD = -1

  for (let d = 0; d <= maxD; d++) {
    trace.push(v.slice(maxD - d, maxD + d + 1))
    for (let k = -d; k <= d; k += 2) {
      const idx = maxD + k
      let x: number
      if (k === -d || (k !== d && v[idx - 1] < v[idx + 1])) {
        x = v[idx + 1]
      } else {
        x = v[idx - 1] + 1
      }
      let y = x - k
      while (x < n && y < m && oldLines[x] === newLines[y]) {
        x++
        y++
      }
      v[idx] = x
      if (x >= n && y >= m) {
        foundD = d
        break
      }
    }
    if (foundD >= 0) break
  }

  if (foundD < 0) return null

  const pairs: Array<[number, number]> = []
  let x = n
  let y = m
  for (let d = foundD; d >= 0; d--) {
    const snap = trace[d]
    const k = x - y
    let prevK: number
    if (d === 0) {
      prevK = 0
    } else if (k === -d || (k !== d && snap[d + k - 1] < snap[d + k + 1])) {
      prevK = k + 1
    } else {
      prevK = k - 1
    }
    const prevX = d === 0 ? 0 : snap[d + prevK]
    const prevY = prevX - prevK
    while (x > prevX && y > prevY) {
      x--
      y--
      if (x < n && y < m) pairs.push([x, y])
    }
    if (d > 0) {
      x = prevX
      y = prevY
    }
  }
  pairs.reverse()
  return pairs
}

/** A small, dependency-free Myers O((N+M)D) diff. Very large edit distances fall back to remove/add. */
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
  const pairs = oldMiddle.length > 0 && newMiddle.length > 0
    ? (myersMatchPairs(oldMiddle, newMiddle) ?? [])
    : []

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
