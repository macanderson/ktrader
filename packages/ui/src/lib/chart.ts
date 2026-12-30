/**
 * Geometry shared by the kit's own charts. Everything is drawn in percent of the
 * plot, 0 to 100 with y growing downwards as in SVG, so a chart fits any width
 * without measuring the page.
 */

/** Maps [from, to] onto 0 to 100. A range with no width puts everything in the middle. */
export function scale(from: number, to: number): (value: number) => number {
  if (from === to) return () => 50
  return (value) => ((value - from) / (to - from)) * 100
}

/** Round values (1, 2 or 5 times a power of ten) inside [min, max], about `count` of them. */
export function ticks(min: number, max: number, count = 4): number[] {
  if (!(max > min)) return [min]
  const rough = (max - min) / count
  const power = 10 ** Math.floor(Math.log10(rough))
  const step =
    [1, 2, 5, 10].map((n) => n * power).find((size) => size >= rough) ??
    10 * power
  const first = Math.ceil(min / step)
  const last = Math.floor(max / step)
  return Array.from(
    { length: last - first + 1 },
    // Multiplying each time keeps 0.1 + 0.2 style errors out of the labels.
    (_, i) => Number(((first + i) * step).toPrecision(12))
  )
}

/** Stretches [min, max] so the line does not touch the edge of the plot. */
export function pad(min: number, max: number, share = 0.08): [number, number] {
  const room = (max - min) * share || Math.abs(max) * share || 1
  return [min - room, max + room]
}

const round = (value: number) => Math.round(value * 100) / 100

export type Point = readonly [x: number, y: number]

export const linePath = (points: readonly Point[]): string =>
  points
    .map(([x, y], i) => `${i === 0 ? "M" : "L"}${round(x)} ${round(y)}`)
    .join("")

/** The area between a line and a horizontal baseline. */
export function areaPath(points: readonly Point[], baseline: number): string {
  const first = points[0]
  const last = points.at(-1)
  if (!first || !last) return ""
  return `${linePath(points)}L${round(last[0])} ${round(baseline)}L${round(first[0])} ${round(baseline)}Z`
}

/**
 * At most about `most` items that still show every spike: the lowest and highest
 * of each stretch, plus the first and the last.
 */
export function thin<T>(
  items: readonly T[],
  most: number,
  valueOf: (item: T) => number
): readonly T[] {
  if (items.length <= most) return items
  const kept: T[] = []
  const stretches = Math.max(1, Math.floor(most / 2) - 1)
  const inner = items.length - 2
  const keep = (item: T | undefined) => {
    if (item !== undefined && kept.at(-1) !== item) kept.push(item)
  }
  keep(items[0])
  for (let s = 0; s < stretches; s++) {
    const from = 1 + Math.floor((s * inner) / stretches)
    const to = 1 + Math.floor(((s + 1) * inner) / stretches)
    let low = from
    let high = from
    for (let i = from; i < to; i++) {
      const value = valueOf(items[i] as T)
      if (value < valueOf(items[low] as T)) low = i
      if (value > valueOf(items[high] as T)) high = i
    }
    keep(items[Math.min(low, high)])
    keep(items[Math.max(low, high)])
  }
  keep(items.at(-1))
  return kept
}

/**
 * Cuts a series, oldest first, wherever two neighbours are more than `step`
 * milliseconds apart. A line through both would show values that nobody knows.
 */
export function stretches<T extends { ts: number }>(
  points: readonly T[],
  step: number
): T[][] {
  const found: T[][] = []
  for (const point of points) {
    const line = found.at(-1)
    const before = line?.at(-1)
    if (line && before && point.ts - before.ts <= step) line.push(point)
    else found.push([point])
  }
  return found
}

/** Index of the position closest to `x`. -1 when there are none. */
export function nearest(positions: readonly number[], x: number): number {
  let best = -1
  let distance = Infinity
  positions.forEach((position, i) => {
    const away = Math.abs(position - x)
    if (away < distance) {
      best = i
      distance = away
    }
  })
  return best
}
