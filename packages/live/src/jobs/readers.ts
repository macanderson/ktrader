/**
 * What the pages read. One loader for everything the jobs write, so that a page
 * never has to know a document's name or a table.
 *
 * A loader that takes a store reads private file storage: cheap, and as fresh as
 * the job's last run. A loader that takes a database reads Postgres, which only
 * changes every quarter of an hour: a page should keep its answer that long
 * instead of asking on every visit.
 *
 * In Next.js, `await connection()` comes first. See `@ktrader/db`.
 */
import type {
  CalibrationBin,
  MarketKind,
  ParentOrder,
  ScoreLine,
  TierResult,
} from "@ktrader/core"
import { newYorkDay, newYorkDayStart } from "@ktrader/core"
import { calibrationBins } from "@ktrader/core/learning/calibration"
import { scoreboard } from "@ktrader/core/learning/scoreboard"
import { joinOutcomes } from "@ktrader/core/records/prediction"
import type {
  Db,
  DocumentStore,
  JournalEntry,
  PredictionQuery,
  TierDay,
  TierTotal,
} from "@ktrader/db"
import {
  listPredictions,
  listTierDays,
  listWhaleOrders,
  readMinutes,
  sumTiers,
} from "@ktrader/db"

import { PAST_SERIES } from "../bars"
import { readTrust } from "../trust"
import { readArchiveDay, readArchiveState } from "./archive"
import type { ArchiveDay, ArchiveState } from "./archive"
import { readDatasets, readHistoryState } from "./history"
import type { DatasetReading } from "./history"
import { readNewsDocument } from "./news"
import type { NewsPage } from "./news"
import { readScan } from "./scan"
import type { ScanDocument } from "./scan"
import { sealedMarkets } from "./seal"

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

/**
 * Which prediction of a contract is scored: the one made with five to six
 * minutes left. The job writes one a minute, so this is one per contract. By
 * then there is something to say, and still time to act on it.
 */
export const SCORED_SECONDS_LEFT = { min: 300, max: 359 }
/** The last page of predictions a scoreboard reads: 200,000 of them. */
const MOST_PAGES = 40

/**
 * The News page: what is scheduled, the headlines, and whether the sources
 * answer. `ts` is when the job last had something new. Null before its first
 * run. One read from file storage, a minute old at most.
 */
export async function loadNews(
  store: DocumentStore
): Promise<{ ts: number; page: NewsPage } | null> {
  const saved = await readNewsDocument(store)
  if (!saved) return null
  const { ts, ...page } = saved
  return { ts, page }
}

export interface RecentJournal {
  /** Newest first. The result is null while it is not known, or was found before this stretch. */
  entries: JournalEntry[]
  /** What each size class did in the markets that finished in this stretch. */
  tierResults: TierResult[]
  /** Orders of the two biggest size classes in those markets, newest first. */
  whaleOrders: ParentOrder[]
  /** When the newest prediction was made. Null when there is none. */
  ts: number | null
}

/**
 * The last minutes of the journal, from file storage: what Postgres does not
 * have yet. Costs one read for every minute asked for, and reaches back eight
 * hours at most. An hour by default.
 */
export async function loadRecentJournal(
  store: DocumentStore,
  now: number,
  minutes = 60
): Promise<RecentJournal> {
  const found = await readMinutes(store, now - (minutes - 1) * MINUTE, now)
  const results = new Map(found.outcomes.map((one) => [one.ticker, one]))
  const entries = found.predictions
    .map((prediction) => ({
      prediction,
      outcome: results.get(prediction.ticker) ?? null,
    }))
    .sort(
      (a, b) =>
        b.prediction.ts - a.prediction.ts ||
        (a.prediction.ticker < b.prediction.ticker ? -1 : 1)
    )
  return {
    entries,
    tierResults: found.tierResults,
    whaleOrders: [...found.whaleOrders].sort((a, b) => b.ts - a.ts),
    ts: entries[0]?.prediction.ts ?? null,
  }
}

export interface ScoresQuery {
  /** How far back the results count. 30 days unless said otherwise. */
  days?: number
  kind?: MarketKind
  /** See `SCORED_SECONDS_LEFT`. */
  secondsLeft?: { min: number; max: number }
}

export interface Scores {
  /** One line for every source of odds. Null until results are in. */
  scores: ScoreLine[] | null
  /** The combined odds, the ones the calls are based on. */
  score: ScoreLine | null
  /** How often things given these odds happened, for the combined odds. */
  bins: CalibrationBin[]
  /** Predictions with a result that were read for this. */
  scored: number
}

/**
 * How good the odds have been, from Postgres. For the Lab page, and part of the
 * Journal page. Reads one prediction per finished contract.
 */
export async function loadScores(
  db: Db,
  now: number,
  { days = 30, kind, secondsLeft = SCORED_SECONDS_LEFT }: ScoresQuery = {}
): Promise<Scores> {
  const settled: JournalEntry[] = []
  let cursor: string | null = null
  for (let page = 0; page < MOST_PAGES; page++) {
    const { rows, next } = await listPredictions(db, {
      cursor,
      limit: 5_000,
      from: now - days * DAY,
      kind,
      settled: true,
      features: false,
      secondsLeft,
    })
    settled.push(...rows)
    cursor = next
    if (cursor === null) break
  }
  const resolved = joinOutcomes(
    settled.map(({ prediction }) => prediction),
    settled.flatMap(({ outcome }) => outcome ?? [])
  )
  const scores = scoreboard(resolved)
  return {
    scores: scores.length > 0 ? scores : null,
    score: scores.find(({ source }) => source === "blended") ?? null,
    bins: calibrationBins(resolved, "blended"),
    scored: settled.length,
  }
}

export interface JournalQuery extends ScoresQuery {
  /** Which predictions to list. The newest 200 without what they rested on, unless said otherwise. */
  entries?: PredictionQuery
}

/** Fits `JournalData` of the Journal page as it is. */
export interface JournalPage extends Pick<Scores, "score" | "bins"> {
  /** Newest first. */
  entries: JournalEntry[]
  /** For the next page of entries. Null on the last one. */
  next: string | null
  /** Largest size first, over the same days as the score. */
  tiers: TierTotal[]
  /** When the newest prediction in Postgres was made: a quarter of an hour old at most while the jobs run. */
  ts: number | null
}

/**
 * The Journal page, from Postgres: the score, the predictions with their
 * results, and big orders against small ones. For the newest minutes, add
 * `loadRecentJournal`.
 */
export async function loadJournal(
  db: Db,
  now: number,
  { entries, ...query }: JournalQuery = {}
): Promise<JournalPage> {
  const { days = 30, kind } = query
  const [scores, listed, tiers, newest] = await Promise.all([
    loadScores(db, now, query),
    listPredictions(db, { limit: 200, features: false, kind, ...entries }),
    sumTiers(db, { from: now - days * DAY, kind }),
    listPredictions(db, { limit: 1, features: false }),
  ])
  return {
    score: scores.score,
    bins: scores.bins,
    entries: listed.rows,
    next: listed.next,
    tiers,
    ts: newest.rows[0]?.prediction.ts ?? null,
  }
}

export interface FlowHistory {
  /** Midnight in New York at the start of the first day counted. */
  from: number
  /** Largest size first, over all the days asked for. */
  totals: TierTotal[]
  /** Day by day, newest first: the same markets as in `totals`. */
  days: TierDay[]
  /** The newest orders of the two biggest size classes. */
  whales: ParentOrder[]
}

/**
 * What the size classes did in finished markets, from Postgres. For the Flow
 * page, next to what it shows live. 30 trading days in New York, today
 * included, and 50 orders unless said otherwise.
 *
 * Markets of the sealed weeks are in no total, no day and no list before the
 * day their test is due (`sealedMarkets`).
 */
export async function loadFlowHistory(
  db: Db,
  now: number,
  {
    days = 30,
    orders = 50,
    kind,
  }: { days?: number; orders?: number; kind?: MarketKind } = {}
): Promise<FlowHistory> {
  const leftOut = sealedMarkets(now)
  // From the middle of the day, so that a clock change cannot land it on the wrong side of midnight.
  const from = newYorkDayStart(
    newYorkDayStart(now) + DAY / 2 - (days - 1) * DAY
  )
  const firstDay = newYorkDay(from + DAY / 2)
  const [totals, byDay, whales] = await Promise.all([
    sumTiers(db, { from, kind, leftOut }),
    listTierDays(db, { limit: days, kind, leftOut }),
    listWhaleOrders(db, { limit: orders, leftOut }),
  ])
  return {
    from,
    totals,
    // The list goes by the newest day with a market in it, which can be long ago.
    days: byDay.rows.filter(({ day }) => day >= firstDay),
    whales: whales.rows,
  }
}

/**
 * Every backtest dataset with its shards, and how far the history job has come.
 * For the Backtest page. Read a shard with `readShard` and `unpackBars`, and ask
 * `isLocked` before a rule may see it. From file storage.
 */
export const loadDatasets = (store: DocumentStore): Promise<DatasetReading[]> =>
  readDatasets(store)

/**
 * What the last scan found: twins, locks, the other coins' markets and a log of
 * earlier finds. Null before the first scan. One read from file storage, five
 * minutes old at most.
 */
export const loadScan = (store: DocumentStore): Promise<ScanDocument | null> =>
  readScan(store)

/** How far the archive has come, series by series. One read from file storage. */
export const loadArchive = (store: DocumentStore): Promise<ArchiveState> =>
  readArchiveState(store)

/**
 * One day of one series from the archive, with every market's minutes. Null
 * when it was never saved, and while the day is sealed (`isSealedDay`).
 */
export const loadArchiveDay = (
  store: DocumentStore,
  series: string,
  day: string,
  now: number
): Promise<ArchiveDay | null> => readArchiveDay(store, series, day, now)

/** How fresh everything is. Every moment is in epoch ms, and null when the job has not written yet. */
export interface Freshness {
  /** When the news job last had something new. */
  news: number | null
  /** When the scan last read prices. */
  scan: number | null
  /** By series: what closed by then has been learned from. */
  learned: Record<string, number | null>
  /** By dataset: every day that ended by then is in. */
  datasets: Record<string, number>
  /** By series: every day that ended by then is in the archive. */
  archive: Record<string, number>
}

/** One look at how far every job has come, for a status line. Six small reads from file storage. */
export async function loadFreshness(store: DocumentStore): Promise<Freshness> {
  const [news, scan, history, archive, ...trust] = await Promise.all([
    readNewsDocument(store),
    readScan(store),
    readHistoryState(store),
    readArchiveState(store),
    ...PAST_SERIES.map((series) => readTrust(store, series)),
  ])
  return {
    news: news?.ts ?? null,
    scan: scan?.ts ?? null,
    learned: Object.fromEntries(
      PAST_SERIES.map((series, i) => [series, trust[i]?.through ?? null])
    ),
    datasets: history.through,
    archive: archive.through,
  }
}
