/**
 * `event_ages_read`: how old the market's events were when the bot had them, from what its threads saved
 * (`packages/db/src/bot-event-ages.ts`). It adds up and picks with `packages/core/src/records/event-ages.ts`.
 *
 * Whoever comes in through a capability is an agent. The counts of a series are a summary of its markets' data, so
 * a series that is sealed for an agent (`packages/live/src/jobs/seal.ts`) is left out before anything is added up,
 * and so is the index that its markets settle on.
 */
import {
  AGE_MS,
  mergeAges,
  pickAge,
  type AgeRecord,
  type AgeRow,
} from "@ktrader/core/records/event-ages"
import { readEventAges } from "@ktrader/db"
import { COINS } from "@ktrader/kalshi/series-rows"
import { isSealedFor, mayBeSealed, SEALED_WORDS } from "@ktrader/live/jobs/seal"

import { type Reader, yes } from "./handler"

const DAY = 86_400_000

const BITCOIN_INDEX = COINS.find(({ id }) => id === "BTC")?.index

/**
 * Only the name of a series is known here, not when its markets close: one that may have sealed markets is left out
 * whole. Of the indexes only that of Bitcoin, which the sealed markets settle on.
 */
const isSealed = ({ series, stream }: AgeRow): boolean =>
  stream === "index"
    ? series === BITCOIN_INDEX && isSealedFor("agent")
    : mayBeSealed(series, null, "agent")

const dayName = (day: number): string =>
  new Date(day * DAY).toISOString().slice(0, 10)

export const readAges: Reader<"event_ages_read"> = async (
  { days, lastDay, share, leastDays, leastEvents },
  { viewer, tools }
) => {
  const last = Math.floor(
    (lastDay === undefined ? tools.now() : Date.parse(lastDay)) / DAY
  )
  const first = last - days + 1
  // A day more: a late event of the next one can have made seconds of the last one wrong.
  const records = await readEventAges(tools.store, viewer, {
    fromTs: first * DAY,
    toTs: (last + 2) * DAY,
  })
  const isLeftOut = records.some(({ rows }) => rows.some(isSealed))
  const open: AgeRecord[] = records.map((record) => ({
    ...record,
    rows: record.rows.filter((row) => !isSealed(row)),
  }))
  const merged = mergeAges(open).filter(
    ({ day }) => day >= first && day <= last
  )
  const series = new Map<string, typeof merged>()
  for (const one of merged) {
    const key = `${one.series} ${one.stream}`
    series.set(key, [...(series.get(key) ?? []), one])
  }
  const pick = (stream: "book" | "trades") =>
    pickAge(merged, { stream, share, leastDays, leastEvents })
  return yes({
    from: dayName(first),
    to: dayName(last),
    ...(isLeftOut && { sealed: SEALED_WORDS }),
    asked: { share, leastDays, leastEvents },
    pick: { book: pick("book"), trades: pick("trades") },
    agesMs: AGE_MS,
    // Last, so that a long answer is cut off here.
    series: [...series]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([, some]) => ({
        series: some[0]?.series,
        stream: some[0]?.stream,
        days: some
          .sort((a, b) => a.day - b.day || a.watcher.localeCompare(b.watcher))
          .map(({ series: _, stream: __, day, ...rest }) => ({
            day: dayName(day),
            ...rest,
          })),
      })),
  })
}
