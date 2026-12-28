import type { FairValue, PathPoint } from "@ktrader/core"

/** Where the price is likely to be at the close, and give or take how much. */
export type Landing = Pick<FairValue, "expected" | "sd">

const second = (ts: number) => Math.floor(ts / 1000)

/** One point per second, oldest first, which is what the chart needs. The latest reading of a second wins. */
export function bySecond(path: readonly PathPoint[]): PathPoint[] {
  const points: PathPoint[] = []
  for (const point of path) {
    const before = points.at(-1)
    if (before && second(point.ts) < second(before.ts)) continue
    if (before && second(point.ts) === second(before.ts)) points.pop()
    points.push(point)
  }
  return points
}

/** What a chart already shows. */
export interface Shown {
  from: number
  to: number
}

/**
 * The points to add to a chart that already shows part of the same path, so an
 * update costs one or two points and not nine hundred. Null means it is another
 * path and has to be drawn again.
 */
export function newPoints(
  shown: Shown | null,
  points: readonly PathPoint[]
): readonly PathPoint[] | null {
  const first = points[0]
  const last = points.at(-1)
  if (!shown || !first || !last) return null
  if (first.ts !== shown.from || last.ts < shown.to) return null
  // The last shown second is sent again: its reading may have changed since.
  return points.slice(
    points.findIndex((point) => second(point.ts) >= second(shown.to))
  )
}

/** The likely range, drawn as it opens up from the price now until the close. */
export function cone(
  from: Pick<PathPoint, "ts" | "index">,
  { expected, sd }: Landing,
  closeTs: number,
  steps = 24
): { ts: number; low: number; high: number }[] {
  if (closeTs <= from.ts) return []
  return Array.from({ length: steps + 1 }, (_, i) => {
    // Closer together at the start, where the range opens fastest.
    const share = (i / steps) ** 2
    const middle = from.index + (expected - from.index) * share
    // Uncertainty grows with the square root of time.
    const half = sd * Math.sqrt(share)
    return {
      ts: from.ts + (closeTs - from.ts) * share,
      low: middle - half,
      high: middle + half,
    }
  })
}
