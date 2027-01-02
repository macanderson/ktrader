/**
 * All rows of the lake that a day of one asset is made of, as one list in the order in which a bot would have had them:
 * which questions of `lake/` are asked, from when on, and how their answers are put together. `ask-lake.ts` asks them.
 */
import type { Stream } from "@ktrader/core/variables/events"
import type { Registry } from "@ktrader/core/variables/registry"

import { arrivedNs } from "./lake-events"
import type { LakeRow } from "./lake-events"
import { LISTED_AHEAD_MS } from "./lake-facts"
import { LONGEST_OPEN_MS } from "./lake-minutes"
import type { TalliedAsset } from "./tallies"

/** What is asked: `market` has the books and trades of a series, `life` and `minute` the rest of it. */
export interface Asked {
  asset: string
  of: TalliedAsset["of"] | "life" | "minute"
  /** For `minute` alone: only markets that were still open at this moment, in ms. */
  stillTs?: number
}

export interface Lake {
  /** `minutesFrom`: the start of the first hour whose minute bars are needed, in ms. */
  check(
    day: number,
    minutesFrom: number
  ): Promise<{
    /** Who asks. `author` gets no row of the last weeks, and is not told so. */
    login: string
    /** Files of the day and of what it needs before it whose rows nobody gets yet. */
    hidden: number
    /** How many hours have their minute bars, from `minutesFrom` to the end of the day. */
    minuteHours: number
  }>
  rows(asked: Asked, from: number, until: number): AsyncIterable<LakeRow>
}

const MINUTE_MS = 60_000
/** The tape asks for every book once an hour, so after an hour each one is known. */
const WARM_UP_MS = 60 * 60_000
/** An index is known from its next reading on, but its longest span has to be whole by midnight. */
export const warmUpOf = (
  { settings: { indexSpansSeconds } }: Registry,
  { of }: Pick<TalliedAsset, "of">
): number =>
  of === "market"
    ? WARM_UP_MS
    : Math.max(WARM_UP_MS, (indexSpansSeconds?.at(-1) ?? 0) * 1_000)

/**
 * The start of the first minute whose bar a tally reads at `from`. Its variables of minutes, those with the unit "usual",
 * look back over `minuteSpans` and no further. A bar that is missing changes the tally, so `nightly.ts` waits for all of them.
 */
export function firstMinuteOf(
  { settings: { ageSeconds, minuteSpans = [] } }: Registry,
  from: number
): number {
  const known = from - (ageSeconds.minutes ?? 0) * 1_000
  const newestEnd = known - (known % MINUTE_MS)
  return newestEnd - ((minuteSpans.at(-1) ?? 0) + 1) * MINUTE_MS
}

/** Several lists that are sorted by `arrivedNs`, as one. */
export async function* inOneLine(
  lists: readonly AsyncIterable<LakeRow>[]
): AsyncGenerator<LakeRow> {
  const readers = lists.map((list) => list[Symbol.asyncIterator]())
  const heads = await Promise.all(readers.map((reader) => reader.next()))
  for (;;) {
    let next = -1
    let least: bigint | null = null
    heads.forEach((head, i) => {
      const ns = head.done ? null : BigInt(arrivedNs(head.value))
      if (ns !== null && (least === null || ns < least)) [next, least] = [i, ns]
    })
    const [head, reader] = [heads[next], readers[next]]
    if (!head || head.done || !reader) return
    yield head.value
    heads[next] = await reader.next()
  }
}

/**
 * Whether rows of a stream are asked for. A tally holds the sizes of the variables with the unit "usual" alone, and a stream
 * that only the others read changes none of them: so a night does not read a month of listings for nothing.
 */
export const isAskedFor = (
  { variables }: Registry,
  stream: Stream,
  forTallies: boolean
): boolean =>
  variables.some(
    ({ inputs, unit }) =>
      inputs[stream] !== undefined && (unit === "usual" || !forTallies)
  )

/**
 * The rows of an asset from `from` on, and for an index those of the indexes that it is read against. For a market also
 * what was said of it and its minute bars, when a variable reads them, and both from long before `from`: give `from` as
 * `startTs` to `fillSecondTable`. With `forTallies` only what a tally needs: no facts, and no bar from before its spans.
 */
export function rowsFor(
  lake: Lake,
  registry: Registry,
  { asset, of }: Pick<TalliedAsset, "asset" | "of">,
  from: number,
  until: number,
  { forTallies = false } = {}
): AsyncIterable<LakeRow> {
  const lists = [lake.rows({ asset, of }, from, until)]
  if (of === "index") {
    for (const id of registry.settings.leadingIndexes ?? [])
      if (id !== asset) lists.push(lake.rows({ asset: id, of }, from, until))
  } else {
    if (isAskedFor(registry, "facts", forTallies))
      lists.push(
        lake.rows({ asset, of: "life" }, from - LISTED_AHEAD_MS, until)
      )
    if (isAskedFor(registry, "minutes", forTallies))
      lists.push(
        lake.rows(
          { asset, of: "minute", stillTs: from },
          forTallies ? firstMinuteOf(registry, from) : from - LONGEST_OPEN_MS,
          until
        )
      )
  }
  return lists.length === 1 && lists[0] ? lists[0] : inOneLine(lists)
}
