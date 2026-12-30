/** Below this share of its own length, what a column adds to the ones before it is noise. */
const TOO_LITTLE = 1e-12

/**
 * The weights with which the columns come closest to `target`, by the sum of the
 * squared misses. Null when they are not settled: a column that says the same as
 * the ones before it, or fewer rows than columns.
 *
 * Householder reflections and not the normal equations: those square the error, and
 * averages over overlapping stretches of time are close to each other.
 */
export function leastSquares(
  columns: readonly ArrayLike<number>[],
  target: ArrayLike<number>
): number[] | null {
  const rows = target.length
  const width = columns.length
  if (rows < width) return null
  // The target goes through the same steps as a column.
  const all = [...columns, target].map((column) => Float64Array.from(column))
  const at = (column: number, row: number): number => all[column]?.[row] ?? 0

  for (let k = 0; k < width; k++) {
    const column = all[k] ?? new Float64Array()
    const whole = Math.sqrt(sumOfProducts(column, column, 0))
    const left = Math.sqrt(sumOfProducts(column, column, k))
    if (!(left > TOO_LITTLE * whole)) return null
    const mirrored = at(k, k) > 0 ? -left : left
    const mirror = column.slice()
    mirror[k] = at(k, k) - mirrored
    const length = sumOfProducts(mirror, mirror, k)
    for (const other of all.slice(k + 1)) {
      const step = (2 * sumOfProducts(mirror, other, k)) / length
      for (let row = k; row < rows; row++)
        other[row] = (other[row] ?? 0) - step * (mirror[row] ?? 0)
    }
    column[k] = mirrored
  }

  const weights = new Array<number>(width).fill(0)
  for (let k = width - 1; k >= 0; k--) {
    let rest = at(width, k)
    for (let j = k + 1; j < width; j++) rest -= at(j, k) * (weights[j] ?? 0)
    weights[k] = rest / at(k, k)
  }
  return weights
}

function sumOfProducts(a: Float64Array, b: Float64Array, from: number): number {
  let sum = 0
  for (let row = from; row < a.length; row++)
    sum += (a[row] ?? 0) * (b[row] ?? 0)
  return sum
}
