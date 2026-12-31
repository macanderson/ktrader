/**
 * Finished markets that nobody has to ask Kalshi for again. `withSavedBars` puts this
 * around the loader of learning and of the history job, which want the same markets:
 *
 * - The saved days of the datasets (`history.ts`). Whoever learns gets them through `saved`,
 *   without Kalshi and without its lease.
 * - The parts of a day, for what is over but in no dataset yet. Each part is kept as soon
 *   as it is read. So a run that is cut off loses one part and not a day, and what one job
 *   has read the other one finds.
 *
 * A part is read from Kalshi again where what is kept of it could lack something for good:
 * - It is not kept while an event of it has no result, until its day is due. The history
 *   job then reads the day once, and what is missing there never comes into the dataset.
 * - It is no answer to somebody who wants the nightly odds when it was read before its coin
 *   had the night. What is read then takes its place.
 *
 * "jobs/parts/<dataset>/<end>.json" is a part. The history job removes those of a day once
 * the day is saved (`forgetParts`).
 */
import type { MarketBars } from "@ktrader/core"
import type { DatasetManifest, DocumentStore } from "@ktrader/db"
import {
  jsonDocument,
  loadDataset,
  packBars,
  readShard,
  unpackBars,
} from "@ktrader/db"
import { isMoment, isText, listOf, shape } from "@ktrader/db/check"
import { upDownOf } from "@ktrader/kalshi/coins"

import type { BarsLoader, PastSeries } from "../bars"
import { RESULT_WAIT_MS } from "../bars"
import { haveOddsOf } from "../nightly-odds"
import { endOf } from "./saved-days"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
/** Days that stay in memory: the trust, the strategies and the nightly numbers go through the same ones one after the other. */
const DAYS_IN_MEMORY = 4

/** The dataset of a series, by its id. Runs and saved days are filed under it, so it never changes. */
export const datasetOf = (series: PastSeries): string =>
  upDownOf(series)?.dataset ?? "btc-hourly"

/**
 * How much time a part covers. Six hours of 15-minute windows are what Kalshi answers at
 * once. Every hour of price levels costs as much as those six hours.
 */
const lengthOf = (series: PastSeries): number =>
  upDownOf(series) ? 6 * HOUR : 2 * HOUR

/** Where the parts wait of a dataset, or of a series of the archive. The name of each begins with its end. */
export const partsFolder = (of: string): string => `jobs/parts/${of}/`

interface Part {
  bars: MarketBars[]
  /** The close times of the events that had no result. */
  waiting: number[]
}

const dayEndOf = (ts: number): number => Math.ceil(ts / DAY) * DAY

const isSaved = shape<{ bars: string; waiting: number[] }>({
  bars: isText,
  waiting: listOf(isMoment),
})

const documentOf = (dataset: string, end: number) =>
  jsonDocument<Part>(
    `${partsFolder(dataset)}${end}.json`,
    (saved) => {
      if (!isSaved(saved)) return null
      try {
        const bars = unpackBars(Buffer.from(saved.bars, "base64"))
        return { bars, waiting: saved.waiting }
      } catch {
        return null
      }
    },
    ({ bars, waiting }) => ({
      bars: Buffer.from(packBars(bars)).toString("base64"),
      waiting,
    })
  )

/**
 * Removes the parts of every day that ended by `dayEnd`: those of a dataset, or of a series
 * of the archive (`archive.ts`). A run that ended before it came to this left some behind,
 * and they go with those of the next day.
 */
export async function forgetParts(
  store: DocumentStore,
  of: string,
  dayEnd: number
): Promise<void> {
  const prefix = partsFolder(of)
  const old: string[] = []
  let next: string | null = null
  do {
    const page = await store.list(prefix, next)
    for (const { name } of page.documents)
      if (parseInt(name.slice(prefix.length), 10) <= dayEnd) old.push(name)
    next = page.next
  } while (next !== null)
  await store.remove(old)
}

/**
 * `getStore` is asked at every call, because the store is not there yet when a route is built.
 * `partsOf` names the folder of a series' parts. Whoever reads days that no other job reads
 * gives a name of its own, or the history job removes them with the parts of older days.
 */
export function withSavedBars(
  getStore: () => DocumentStore,
  load: BarsLoader,
  now: () => number = Date.now,
  partsOf: (series: PastSeries) => string = datasetOf
): BarsLoader {
  const isOver = (ts: number): boolean => ts + RESULT_WAIT_MS <= now()

  /** By the name of the shard, which is made from its contents. */
  const inMemory = new Map<string, MarketBars[]>()
  /** The markets of a day. Null when the day is not saved, or cannot be read. */
  const dayOf = async (
    manifest: DatasetManifest,
    dayEnd: number
  ): Promise<MarketBars[] | null> => {
    if (manifest.emptyDays?.some(({ to }) => to === dayEnd)) return []
    const shard = manifest.shards.find((one) => endOf(one) === dayEnd)
    if (!shard) return null
    const known = inMemory.get(shard.name)
    if (known) return known
    const packed = await readShard(getStore(), manifest, shard)
    if (!packed) return null
    const bars = unpackBars(packed)
    inMemory.set(shard.name, bars)
    for (const name of [...inMemory.keys()].slice(0, -DAYS_IN_MEMORY))
      inMemory.delete(name)
    return bars
  }

  const saved: BarsLoader["saved"] = async ({ series, from, to, numbers }) => {
    const first = dayEndOf(from)
    if (!isOver(first)) return null
    const manifest = await loadDataset(getStore(), datasetOf(series))
    if (!manifest) return null
    const bars: MarketBars[] = []
    let reached: number | null = null
    for (let dayEnd = first; dayEnd < to + DAY; dayEnd += DAY) {
      const day = await dayOf(manifest, dayEnd)
      if (!day || !haveOddsOf(day, numbers)) break
      bars.push(
        ...day.filter(({ closeTs }) => closeTs >= from && closeTs <= to)
      )
      reached = Math.min(dayEnd, to)
    }
    return reached === null ? null : { bars, to: reached }
  }

  const inParts: BarsLoader = async (
    { series, from, to, numbers },
    signal,
    onWaiting,
    beforePart
  ) => {
    const length = lengthOf(series)
    const found: MarketBars[] = []
    let next = from
    for (;;) {
      const end = Math.ceil(next / length) * length
      if (next > to || !isOver(end)) break
      const document = documentOf(partsOf(series), end)
      let part = (await document.load(getStore())).value
      if (!part || !haveOddsOf(part.bars, numbers)) {
        await beforePart?.()
        const waiting: number[] = []
        const period = { series, from: end - length + MINUTE, to: end }
        const bars = await load(period, signal, (ts) => waiting.push(ts))
        part = { bars, waiting }
        // When nothing at all came back, the next run asks again.
        const isWhole = waiting.length === 0 || isOver(dayEndOf(end))
        if (bars.length > 0 && isWhole) await document.save(getStore(), part)
      }
      const isWanted = (ts: number): boolean => ts >= from && ts <= to
      found.push(...part.bars.filter(({ closeTs }) => isWanted(closeTs)))
      for (const ts of part.waiting) if (isWanted(ts)) onWaiting?.(ts)
      next = end + MINUTE
    }
    if (next > to) return found
    // Results are still coming in, so nobody could use this again.
    await beforePart?.()
    const rest = await load({ series, from: next, to }, signal, onWaiting)
    return [...found, ...rest]
  }

  const { archiveEnd } = load
  return Object.assign(inParts, { saved }, archiveEnd && { archiveEnd })
}
