/**
 * The days from before a dataset began, for backtests alone. `history.ts` begins a dataset
 * 45 days back and what learns, scores and trades goes by it, so older days never go into
 * it. They stand in a list of their own, "datasets/earlier/<id>.json", and `keepEarlierDay`
 * is the only way in. Whoever tests a rule reads both as one (`loadWholeDatasets`).
 *
 * Two jobs add to it, each newest day first: `earlier-days.ts` keeps what it learned from,
 * and `earlier-datasets.ts` reads what is left.
 */
import type { MarketBars } from "@ktrader/core"
import type { DatasetManifest, DocumentStore, EmptyDay } from "@ktrader/db"
import {
  addToEarlierDataset,
  loadDataset,
  loadEarlierDataset,
  saveShard,
} from "@ktrader/db"

import { eventsIn } from "../bars"
import { EMPTY_DAYS } from "../earlier-days"
import { DATASETS, readDatasets } from "./history"
import type { DatasetReading } from "./history"
import { dayOfClose, endOf } from "./saved-days"
import { withStrikesOfDay } from "./window-strikes"

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

/** The midnight at which the first day of a dataset begins. Its earlier days end there or before. */
export const beginningOfDataset = ({ info, shards }: DatasetManifest): number =>
  (shards[0] ? endOf(shards[0]) : (dayOfClose(info.from + 1) + 1) * DAY) - DAY

/** "empty": Kalshi has no markets of it. "unread": it could not be read, for too long to wait for it. */
export type DayKept = "markets" | "empty" | "unread"

/** Every day in a manifest by its last midnight. */
export const daysIn = (
  manifest: DatasetManifest | null
): Map<number, DayKept> =>
  new Map([
    ...(manifest?.shards ?? []).map((one) => [endOf(one), "markets"] as const),
    ...(manifest?.emptyDays ?? []).map(
      ({ to, isUnread }) => [to, isUnread ? "unread" : "empty"] as const
    ),
  ])

/** Whether these days, newest first, end in so many empty ones that the series had not begun yet. */
export const isBeforeTheSeries = (days: readonly DayKept[]): boolean =>
  days.length >= EMPTY_DAYS &&
  days.slice(-EMPTY_DAYS).every((day) => day === "empty")

/**
 * Keeps the markets of the UTC day that ended at `dayEnd`. False when the dataset has not
 * begun, or has that day itself. A day that is there already stays as it is. Without `bars`
 * the day could not be read.
 */
export async function keepEarlierDay(
  store: DocumentStore,
  id: string,
  dayEnd: number,
  bars: readonly MarketBars[] | null
): Promise<boolean> {
  const plan = DATASETS.find((one) => one.id === id)
  const own = plan && (await loadDataset(store, id))
  if (!plan || !own || dayEnd > beginningOfDataset(own)) return false
  const from = dayEnd - DAY
  const events = eventsIn({
    series: plan.series,
    from: from + MINUTE,
    to: dayEnd,
  })
  const missingEvents = Math.max(
    0,
    events - new Set(bars?.map(({ closeTs }) => closeTs)).size
  )
  const shards = bars?.length
    ? [
        {
          ...(await saveShard(
            store,
            id,
            plan.windows === undefined
              ? bars
              : await withStrikesOfDay(
                  store,
                  bars,
                  await loadWholeDataset(store, plan.windows),
                  dayEnd
                )
          )),
          missingEvents,
        },
      ]
    : []
  const emptyDays: EmptyDay[] = bars?.length
    ? []
    : [{ from, to: dayEnd, missingEvents, ...(!bars && { isUnread: true }) }]
  const { title, kind, stepMs, lockedFrom, source } = own.info
  await addToEarlierDataset(
    store,
    { id, title, kind, stepMs, lockedFrom, source },
    shards,
    emptyDays,
    (a, b) => endOf(a) === endOf(b)
  )
  return true
}

export interface WholeDataset extends DatasetReading {
  /** The dataset with the earlier days that lie before it without a gap. */
  whole: DatasetManifest
  /** Whether the first day in it is the first one of the series. False while older days are still to come. */
  isComplete: boolean
}

/**
 * Joins a dataset with its earlier days. They count back from its first day up to the first
 * one that was not read yet: a test must not rest on a span with a hole that nobody tells.
 */
export function withEarlierDays(
  own: DatasetManifest,
  earlier: DatasetManifest | null
): Pick<WholeDataset, "whole" | "isComplete"> {
  const days = daysIn(earlier)
  const reached: DayKept[] = []
  let begin = beginningOfDataset(own)
  for (let day = days.get(begin); day; day = days.get(begin)) {
    reached.push(day)
    begin -= DAY
  }
  const isComplete = isBeforeTheSeries(reached)
  const first = beginningOfDataset(own)
  const isJoined = (one: { to: number }): boolean =>
    endOf(one) > begin && endOf(one) <= first
  const shards = (earlier?.shards ?? []).filter(isJoined)
  const [oldest] = shards
  if (!oldest) return { whole: own, isComplete }
  const total = (of: "markets" | "bytes"): number =>
    shards.reduce((sum, shard) => sum + shard[of], own.info[of])
  return {
    whole: {
      ...own,
      info: {
        ...own.info,
        from: oldest.from,
        markets: total("markets"),
        bytes: total("bytes"),
        // A day that is saved never changes, so the number of them says which ones they are.
        version: `${own.info.version}-${shards.length}`,
      },
      shards: [...shards, ...own.shards],
      // The empty ones before the first day with markets are no days of the series.
      emptyDays: [
        ...(earlier?.emptyDays ?? []).filter(
          (day) => isJoined(day) && day.to > oldest.from
        ),
        ...(own.emptyDays ?? []),
      ],
    },
    isComplete,
  }
}

/** One dataset with its earlier days. Null when there is none with this id. */
export async function loadWholeDataset(
  store: DocumentStore,
  id: string
): Promise<DatasetManifest | null> {
  const [own, earlier] = await Promise.all([
    loadDataset(store, id),
    loadEarlierDataset(store, id),
  ])
  return own && withEarlierDays(own, earlier).whole
}

/** `readDatasets`, each with its earlier days. */
export const loadWholeDatasets = async (
  store: DocumentStore
): Promise<WholeDataset[]> =>
  Promise.all(
    (await readDatasets(store)).map(async (reading) => ({
      ...reading,
      ...withEarlierDays(
        reading.manifest,
        await loadEarlierDataset(store, reading.manifest.info.id)
      ),
    }))
  )
