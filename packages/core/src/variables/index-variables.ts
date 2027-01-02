/**
 * More about the official index than its speed (`registry.ts`): its level, how old it is, how much it swung, which way
 * it went, how far it ranged, its largest single move, and the moves of the indexes that the others are read against.
 */
import { INDEX_EVERY } from "./history"
import type { Variable } from "./registry"
import { indexName, reachOf, swingStepOf } from "./settings"
import type { VariableSettings } from "./settings"
import type { View } from "./view"

/**
 * A proposal, not measured: with more than one reading in 20 missing, a span is not known. Its swing would be that of
 * another span, and its range could lack the end that matters.
 */
const LEAST_KNOWN = 0.95

/**
 * Whether a span of so many moves is known although a reading is missing. The first or the last one is a part of one move
 * and any other of two: `lost` says which of them a number can do without.
 */
const withHoles = (moves: number, lost: 1 | 2 = 1): boolean =>
  moves - lost >= LEAST_KNOWN * moves

/** What `swingOf` reads of the index. */
export const swingReads = (span: number, age: number) => ({
  ago: age + span,
  withHoles: withHoles(span / (swingStepOf(span) ?? span)),
})

/** What a span of readings comes to. A move is the one between two neighbours that are both known, as a share of the first. */
interface Path {
  first: number | null
  last: number | null
  low: number
  high: number
  moves: number
  squares: number
  /** All moves without their signs. */
  way: number
  /** The largest move, with its sign. */
  largest: number
}

/** Several variables look at the same readings of a second. */
const PATHS = new WeakMap<readonly (number | null)[], Path | null>()

/** The index over one span. Null when too much of it is missing. */
function pathOf(
  view: View,
  from: number,
  to: number,
  step: number
): Path | null {
  const readings = view.indexPath(from, to, step)
  const known = PATHS.get(readings)
  if (known !== undefined) return known
  const path = readPath(readings)
  PATHS.set(readings, path)
  return path
}

/** One pass and no lists: for the index this runs up to seven times a second over up to 961 readings. */
function readPath(readings: readonly (number | null)[]): Path | null {
  const path: Path = {
    first: readings[0] ?? null,
    last: readings.at(-1) ?? null,
    low: Infinity,
    high: -Infinity,
    moves: 0,
    squares: 0,
    way: 0,
    largest: 0,
  }
  let before: number | null = null
  for (const now of readings) {
    if (now !== null) {
      path.low = Math.min(path.low, now)
      path.high = Math.max(path.high, now)
      if (before !== null) {
        const move = now / before - 1
        path.moves += 1
        path.squares += move * move
        path.way += Math.abs(move)
        if (Math.abs(move) > Math.abs(path.largest)) path.largest = move
      }
    }
    before = now
  }
  return path.moves < LEAST_KNOWN * (readings.length - 1) ? null : path
}

/** One standard deviation of a second's move, as a share of the index, by the moves of a span. Null when it is not known. */
export function swingOf(view: View, span: number, age: number): number | null {
  const step = swingStepOf(span)
  const path = step === null ? null : pathOf(view, age + span, age, step)
  return path && step !== null
    ? Math.sqrt(path.squares / (path.moves * step))
    : null
}

const moveOf = (before: number | null, now: number | null): number | null =>
  before === null || now === null ? null : now / before - 1

export function moreIndexOf(settings: VariableSettings): Variable[] {
  const {
    ageSeconds,
    spansSeconds,
    indexSpansSeconds = [],
    leadingIndexes = [],
  } = settings
  const age = ageSeconds.index
  const base = {
    version: 1,
    of: "index",
    inputs: { index: age },
    unit: "usual",
  } as const

  const longer = indexSpansSeconds.flatMap((span): Variable[] => {
    const step = swingStepOf(span) ?? span
    const over = `over the last ${span} s`
    const path = (view: View) => pathOf(view, age + span, age, step)
    const readsFrom = { index: swingReads(span, age) }
    const read = `Readings every ${step} s. Null when more than 1 in 20 are missing`
    return [
      {
        ...base,
        name: `index_move_${span}s`,
        // Two readings, and null without one of them.
        readsFrom: { index: { ago: age + span } },
        rawUnit: "share of the index",
        meaning: `Move of the official index ${over}, up above zero.`,
        raw: (view) => moveOf(view.index(age + span), view.index(age)),
      },
      {
        ...base,
        name: `index_swing_${span}s`,
        readsFrom,
        rawUnit: "share of the index for the root of a second",
        meaning: `How much the index swung ${over}: the root of the average squared move, brought to one second. ${read}.`,
        raw: (view) => swingOf(view, span, age),
      },
      {
        ...base,
        name: `index_trend_${span}s`,
        // Null without the first reading or the last one.
        readsFrom: {
          index: { ago: age + span, withHoles: withHoles(span / step, 2) },
        },
        rawUnit: "share",
        unit: "itself",
        meaning: `The move ${over} as a share of the way: 1 straight up, -1 straight down, near 0 back and forth. ${read}.`,
        raw(view) {
          const seen = path(view)
          const move = seen && moveOf(seen.first, seen.last)
          if (move === null || seen === null) return null
          // A move in percent of its start can be a little more than the sum of its steps.
          return seen.way === 0 ? 0 : Math.max(-1, Math.min(1, move / seen.way))
        },
      },
      {
        ...base,
        name: `index_range_${span}s`,
        readsFrom,
        rawUnit: "share of the index",
        meaning: `Highest less lowest reading ${over}. ${read}.`,
        raw(view) {
          const seen = path(view)
          if (!seen || seen.last === null) return null
          const { low, high } = seen
          return (high - low) / seen.last
        },
      },
      {
        ...base,
        name: `index_place_in_range_${span}s`,
        readsFrom,
        rawUnit: "share",
        unit: "itself",
        meaning: `Where the index stands between the lowest (0) and the highest (1) reading ${over}. ${read}, or the index stood still.`,
        raw(view) {
          const seen = path(view)
          if (!seen || seen.last === null) return null
          const { low, high } = seen
          return high === low ? null : (seen.last - low) / (high - low)
        },
      },
    ]
  })

  /** The largest move of one second says when it jumped, in multiples of what is usual for this index at this hour. */
  const jumps = spansSeconds
    .filter((span) => span > 1)
    .map((span): Variable => ({
      ...base,
      name: `index_largest_move_${span}s`,
      readsFrom: { index: { ago: age + span, withHoles: withHoles(span) } },
      rawUnit: "share of the index",
      meaning: `The largest move from one second to the next over the last ${span} s, with its sign: a jump stands out against what is usual. Null when more than 1 in 20 readings are missing.`,
      raw: (view) => pathOf(view, age + span, age, 1)?.largest ?? null,
    }))

  const leaders = leadingIndexes.flatMap((id) =>
    [...new Set([...spansSeconds, ...indexSpansSeconds])].map(
      (span): Variable => ({
        ...base,
        name: `move_of_${indexName(id)}_${span}s`,
        readsFrom: { index: { ago: age + span } },
        rawUnit: "share of that index",
        meaning: `Move of the index ${id} over the last ${span} s, beside each index, up above zero.`,
        raw: (view) =>
          moveOf(view.indexOf(id, age + span), view.indexOf(id, age)),
      })
    )
  )

  return [
    {
      ...base,
      name: "index_level",
      rawUnit: "units of the index",
      meaning: "The official index.",
      raw: (view) => view.index(age),
    },
    {
      ...base,
      name: "index_age",
      // When the newest reading was lost it says the age of the one before.
      readsFrom: {
        index: {
          ago: (reachOf(settings).index - INDEX_EVERY) / 1_000,
          withHoles: true,
        },
      },
      rawUnit: "seconds",
      unit: "itself",
      meaning: `How old the newest reading is that a bot can use, which is at least ${age} s. Null when it is older than anything here looks back.`,
      raw: (view) => view.indexAge(age),
    },
    ...longer,
    ...jumps,
    ...leaders,
  ]
}
