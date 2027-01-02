/**
 * What the pages read. One loader for everything the jobs write, so that a page
 * never has to know a document's name or a table.
 *
 * A loader that takes a store reads private file storage: cheap, and as fresh as
 * the job's last run. A loader that takes a database reads Postgres, which only
 * changes every quarter of an hour: a page should keep its answer that long
 * instead of asking on every visit. It takes the store as well, because the old days
 * of Postgres can be packed there (`packages/db/src/journal-packed.ts`). It asks the store
 * for nothing that Postgres still has, so it works while file storage is down.
 *
 * In Next.js, `await connection()` comes first. See `@ktrader/db`.
 *
 * The sealed weeks (`seal.ts`) stay shut here, so that no page has to think of
 * them: until they are opened, `loadRecentJournal`, `loadScores`, `loadPicks`,
 * `loadJournal`, `loadFlowHistory` and `loadWeights` give out
 * no score, total, order or history that rests on a sealed market, and no
 * result of one. `loadArchiveDay` gives out no sealed day. Each goes by the
 * `now` and the `caller` it is given, and asks `seal.ts` what is sealed then for them.
 *
 * A person sees a prediction about a sealed contract without its result. An agent does not
 * get it at all: Kalshi's price in the last minutes tells the result.
 */
import type {
  CalibrationBin,
  MarketKind,
  OddsSource,
  ParentOrder,
  PickRecord,
  Price,
  ScoreLine,
  TierResult,
} from "@ktrader/core"
import { newYorkDay, newYorkDayStart } from "@ktrader/core"
import { calibrationBins } from "@ktrader/core/learning/calibration"
import { scorePicks } from "@ktrader/core/learning/picks"
import { scoreboard } from "@ktrader/core/learning/scoreboard"
import type { Night } from "@ktrader/core/learning/trust"
import type { Numbers } from "@ktrader/core/pricing/nightly"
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
  listSettledPicks,
  listTierDays,
  listWhaleOrders,
  OldDaysError,
  payoutsOf,
  readMinutes,
  SCORED_SECONDS_LEFT,
  sumTiers,
} from "@ktrader/db"
import {
  type ContractChoice,
  EVERY_CONTRACT,
  isChosen,
  isEveryContract,
  seriesChosen,
} from "@ktrader/kalshi/contract-choice"
import { coinOfTicker } from "@ktrader/kalshi/coins"

import { PAST_SERIES } from "../bars"
import type { PastSeries } from "../bars"
import { readEarlierDays } from "../earlier-days"
import type { EarlierDays } from "../earlier-days"
import { readNightsState } from "../nights"
import type { NightsState } from "../nights"
import { readTrust } from "../trust"
import type { TrustState } from "../trust"
import { readArchiveDay, readArchiveState } from "./archive"
import type { ArchiveDay, ArchiveState } from "./archive"
import { readHistoryState } from "./history"
import { readNewsDocument } from "./news"
import type { NewsPage } from "./news"
import {
  type Caller,
  isSealedMarket,
  sealedAfter,
  sealedFor,
  sealedFrom,
  sealedSeries,
} from "./seal"

const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE

export { SCORED_SECONDS_LEFT }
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

/** A prediction with its result, as a page may show it. */
export interface JournalLine extends JournalEntry {
  /** True while the result is held back, because the contract is sealed. The result is null then. */
  held: boolean
  /**
   * What one YES contract paid, for a contract that was settled between yes and no.
   * Its result stays null: neither side was right. Left out for every other one.
   */
  payout?: Price
}

/** Adds what they paid to the contracts without a result. Not to one that is held back. */
export const withPayouts = (
  lines: readonly JournalLine[],
  payouts: ReadonlyMap<string, Price>
): JournalLine[] =>
  lines.map((line) => {
    const payout = payouts.get(line.prediction.ticker)
    return payout === undefined || line.outcome || line.held
      ? line
      : { ...line, payout }
  })

/** Takes the result off a prediction about a sealed contract. */
const withoutSealed =
  (now: number, caller: Caller) =>
  ({ prediction, outcome }: JournalEntry): JournalLine => {
    const held = isSealedMarket(
      prediction.seriesTicker,
      prediction.closeTs,
      now,
      caller
    )
    return { prediction, outcome: held ? null : outcome, held }
  }

/** "KXBTC15M-26DEC281215-15" is of the series "KXBTC15M". */
const seriesOf = (ticker: string): string => ticker.split("-", 1)[0] ?? ""

export interface RecentJournal {
  /** Newest first. The result is null while it is not known, was found before this stretch, or is held back. */
  entries: JournalLine[]
  /** What each size class did in the markets that finished in this stretch. Sealed markets are left out. */
  tierResults: TierResult[]
  /** Orders of the two biggest size classes, newest first. One in a sealed market is left out, whenever it was placed. */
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
  caller: Caller,
  minutes = 60
): Promise<RecentJournal> {
  const found = await readMinutes(store, now - (minutes - 1) * MINUTE, now)
  const results = new Map(found.outcomes.map((one) => [one.ticker, one]))
  // A market that is still open is no history: its odds are what a bot trades by.
  const isShut = ({
    seriesTicker,
    closeTs,
  }: {
    seriesTicker: string
    closeTs: number
  }) => closeTs <= now && closeTs > sealedAfter(seriesTicker, caller)
  const entries = found.predictions
    .filter((prediction) => !isShut(prediction))
    .map((prediction) => ({
      prediction,
      outcome: results.get(prediction.ticker) ?? null,
    }))
    .map(withoutSealed(now, caller))
    .sort(
      (a, b) =>
        b.prediction.ts - a.prediction.ts ||
        (a.prediction.ticker < b.prediction.ticker ? -1 : 1)
    )
  return {
    entries,
    tierResults: found.tierResults.filter(
      ({ ticker, closeTs }) =>
        !isSealedMarket(seriesOf(ticker), closeTs, now, caller)
    ),
    whaleOrders: found.whaleOrders
      // An order counts by the moment its market closes, not by when it was placed.
      .filter(
        ({ ticker, ts, msToClose }) =>
          !isSealedMarket(seriesOf(ticker), ts + msToClose, now, caller)
      )
      .sort((a, b) => b.ts - a.ts),
    ts: entries[0]?.prediction.ts ?? null,
  }
}

export interface ScoresQuery {
  /** How far back the results count. 30 days unless said otherwise. */
  days?: number
  kind?: MarketKind
  /** See `SCORED_SECONDS_LEFT`. */
  secondsLeft?: { min: number; max: number }
  /** Which contracts count. All of them unless said otherwise. */
  choice?: ContractChoice
  /** Whose odds `bins` is about. The combined ones unless said otherwise. */
  odds?: OddsSource
}

export interface Scores {
  /** One line for every source of odds. Null until results are in. */
  scores: ScoreLine[] | null
  /** The combined odds, the ones the calls are based on. */
  score: ScoreLine | null
  /** How often things given these odds happened, for the odds that were asked for. */
  bins: CalibrationBin[]
  /** Predictions with a result that were read for this. */
  scored: number
  /** `score` over every contract. The same one while the choice leaves nothing out. */
  everyScore: ScoreLine | null
  /** The series of every contract with a result in these days, chosen or not. */
  series: string[]
}

/**
 * How good the odds have been, from Postgres. For the Lab page, and part of the
 * Journal page. Reads one prediction per finished contract. Sealed contracts are
 * not read, so they are in no score.
 */
export async function loadScores(
  db: Db,
  store: DocumentStore,
  now: number,
  caller: Caller,
  {
    days = 30,
    kind,
    secondsLeft = SCORED_SECONDS_LEFT,
    choice = EVERY_CONTRACT,
    odds = "blended",
  }: ScoresQuery = {}
): Promise<Scores> {
  // All of them are read whatever is chosen: the score of the whole stands beside it.
  const settled: JournalEntry[] = []
  let cursor: string | null = null
  for (let page = 0; page < MOST_PAGES; page++) {
    const { rows, next } = await listPredictions(db, store, {
      cursor,
      limit: 5_000,
      from: now - days * DAY,
      kind,
      settled: true,
      features: false,
      secondsLeft,
      leftOut: sealedSeries(now, caller),
    })
    settled.push(...rows)
    cursor = next
    if (cursor === null) break
  }
  const chosen = settled.filter(({ prediction }) =>
    isChosen(choice, prediction.seriesTicker)
  )
  const resolved = resolvedOf(chosen)
  const scores = scoreboard(resolved)
  const score = blendedOf(scores)
  return {
    scores: scores.length > 0 ? scores : null,
    score,
    bins: calibrationBins(resolved, odds),
    scored: chosen.length,
    everyScore: isEveryContract(choice)
      ? score
      : blendedOf(scoreboard(resolvedOf(settled))),
    series: [
      ...new Set(settled.map(({ prediction }) => prediction.seriesTicker)),
    ],
  }
}

const resolvedOf = (settled: readonly JournalEntry[]) =>
  joinOutcomes(
    settled.map(({ prediction }) => prediction),
    settled.flatMap(({ outcome }) => outcome ?? [])
  )

/** The line of the combined odds, the ones the calls are based on. */
const blendedOf = (scores: readonly ScoreLine[]): ScoreLine | null =>
  scores.find(({ source }) => source === "blended") ?? null

/** What a question to Postgres says about the choice. Undefined for every contract. */
const seriesIn = (choice: ContractChoice): string[] | undefined =>
  isEveryContract(choice) ? undefined : seriesChosen(choice)

/**
 * How the picks on the card turned out, from Postgres. For the Journal page.
 *
 * Only the 15-minute contracts, one pick of each: the one made with five to six
 * minutes left, like the predictions that are scored. The levels and ranges of an
 * hour are left out, because most of them are far from the price and right
 * without any skill. Null until a pick has a result. Sealed contracts are not read.
 */
export async function loadPicks(
  db: Db,
  store: DocumentStore,
  now: number,
  caller: Caller,
  {
    days = 30,
    choice = EVERY_CONTRACT,
  }: Pick<ScoresQuery, "days" | "choice"> = {}
): Promise<PickRecord | null> {
  return scorePicks(
    await listSettledPicks(db, store, {
      from: now - days * DAY,
      kind: "updown",
      series: seriesIn(choice),
      secondsLeft: SCORED_SECONDS_LEFT,
      leftOut: sealedSeries(now, caller),
    })
  )
}

export interface JournalQuery extends ScoresQuery {
  /** Which predictions to list. The newest 200 without what they rested on, unless said otherwise. */
  entries?: PredictionQuery
}

/** Fits `JournalData` of the Journal page as it is. */
export interface JournalPage extends Pick<
  Scores,
  "score" | "bins" | "everyScore" | "series"
> {
  /** Newest first. A prediction about a sealed contract comes without its result. */
  entries: JournalLine[]
  /** For the next page of entries. Null on the last one. */
  next: string | null
  /**
   * True when `entries` is empty because it needs days that are packed in file storage, and
   * those could not be read. Everything else on the page is there.
   */
  oldDaysMissing: boolean
  /** How the picks turned out, over the same days as the score. Null until one has a result. */
  picks: PickRecord | null
  /** Largest size first, over the same days as the score. Sealed contracts are not counted. */
  tiers: TierTotal[]
  /** When the newest prediction in Postgres was made: a quarter of an hour old at most while the jobs run. */
  ts: number | null
}

/**
 * The Journal page, from Postgres: the score, the predictions with their
 * results, and big orders against small ones. For the newest minutes, add
 * `loadRecentJournal`, and `withPayouts` with the `notedPayouts` of file storage. Ask `heldBack(now)` what to say about the sealed weeks.
 */
export async function loadJournal(
  db: Db,
  store: DocumentStore,
  now: number,
  caller: Caller,
  { entries, ...query }: JournalQuery = {}
): Promise<JournalPage> {
  const { days = 30, kind, choice = EVERY_CONTRACT } = query
  const series = seriesIn(choice)
  const [scores, picks, listed, tiers, newest] = await Promise.all([
    loadScores(db, store, now, caller, query),
    loadPicks(db, store, now, caller, { days, choice }),
    listPredictions(db, store, {
      ...{ limit: 200, features: false, kind, series },
      ...entries,
      leftOut: sealedFor(caller),
    }).catch((error: unknown) => {
      if (error instanceof OldDaysError) return null
      throw error
    }),
    sumTiers(db, store, {
      ...{ from: now - days * DAY, kind, series },
      leftOut: sealedSeries(now, caller),
    }),
    listPredictions(db, store, { limit: 1, features: false }),
  ])
  const lines = (listed?.rows ?? []).map(withoutSealed(now, caller))
  const open = lines.flatMap(({ prediction, outcome, held }) =>
    outcome || held ? [] : [prediction.ticker]
  )
  return {
    score: scores.score,
    everyScore: scores.everyScore,
    series: scores.series,
    bins: scores.bins,
    picks,
    entries: withPayouts(lines, await payoutsOf(db, [...new Set(open)])),
    next: listed?.next ?? null,
    oldDaysMissing: listed === null,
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
 * day they are opened (`sealedSeries`). An order counts by the moment its
 * market closed, not by when it was placed.
 */
export async function loadFlowHistory(
  db: Db,
  store: DocumentStore,
  now: number,
  caller: Caller,
  {
    days = 30,
    orders = 50,
    kind,
  }: { days?: number; orders?: number; kind?: MarketKind } = {}
): Promise<FlowHistory> {
  const leftOut = sealedSeries(now, caller)
  // From the middle of the day, so that a clock change cannot land it on the wrong side of midnight.
  const from = newYorkDayStart(
    newYorkDayStart(now) + DAY / 2 - (days - 1) * DAY
  )
  const firstDay = newYorkDay(from + DAY / 2)
  const [totals, byDay, whales] = await Promise.all([
    sumTiers(db, store, { from, kind, leftOut }),
    listTierDays(db, store, { limit: days, kind, leftOut }),
    listWhaleOrders(db, store, { limit: orders, leftOut }),
  ])
  return {
    from,
    totals,
    // The list goes by the newest day with a market in it, which can be long ago.
    days: byDay.rows.filter(({ day }) => day >= firstDay),
    whales: whales.rows,
  }
}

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
  now: number,
  caller: Caller
): Promise<ArchiveDay | null> => readArchiveDay(store, series, day, now, caller)

/** How fresh everything is. Every moment is in epoch ms, and null when the job has not written yet. */
export interface Freshness {
  /** When the news job last had something new. */
  news: number | null
  /** By series: what closed by then has been learned from. */
  learned: Record<string, number | null>
  /**
   * The same for the odds of the nightly numbers, by series whose coin has a night. Null
   * until the history job has begun with it: a rule that needs this trust buys nothing then.
   */
  nightly: Record<string, number | null>
  /** By series: when the trust in those odds began. Left out where nobody wrote it down. */
  nightlyBegun: Record<string, number>
  /** By series: how far back the nights job has gone through the days before learning began. */
  earlierDays: Record<string, EarlierDays>
  /** By series that has learned something: the UTC day of the newest market it took in (`isUntaught` in `trust.ts`). */
  taughtDay: Record<string, number>
  /** By coin: midnight of the newest night whose numbers are there. */
  nights: Record<string, number>
  /** By coin: when its last nights came (`NightsState`). */
  came: NonNullable<NightsState["came"]>
  /** By dataset: every day that ended by then is in. */
  datasets: Record<string, number>
  /** By series: every day that ended by then is in the archive. */
  archive: Record<string, number>
  /**
   * What the bot's server learned last in place of the minute job (`learned` and
   * `nightly`, by series) and the nights job (by coin): how far the job itself had come
   * before.
   */
  standInFrom: Record<"learned" | "nightly" | "nights", Record<string, number>>
}

const throughOf = (
  trust: readonly (readonly [string, TrustState | null])[]
): Record<string, number | null> =>
  Object.fromEntries(
    trust.map(([series, state]) => [series, state?.through ?? null])
  )
/** By series, where the document has it. */
const momentsOf = (
  field: "standInFrom" | "begunTs",
  trust: readonly (readonly [string, TrustState | null])[]
): Record<string, number> =>
  Object.fromEntries(
    trust.flatMap(([series, state]) => {
      const ts = state?.[field]
      return ts === undefined ? [] : [[series, ts]]
    })
  )

/** One look at how far every job has come, for `/api/jobs/health`. A few small reads from file storage. */
export async function loadFreshness(store: DocumentStore): Promise<Freshness> {
  const readAll = (numbers?: Numbers) =>
    Promise.all(
      PAST_SERIES.map(
        async (series) =>
          [series, await readTrust(store, series, numbers)] as const
      )
    )
  const [news, nights, history, archive, earlierDays, usual, every] =
    await Promise.all([
      readNewsDocument(store),
      readNightsState(store),
      readHistoryState(store),
      readArchiveState(store),
      readEarlierDays(store),
      readAll(),
      readAll("nightly"),
    ])
  const nightly = every.filter(
    ([series]) => (coinOfTicker(series)?.id ?? "") in nights.nights
  )
  return {
    news: news?.ts ?? null,
    learned: throughOf(usual),
    nightly: throughOf(nightly),
    nightlyBegun: momentsOf("begunTs", nightly),
    earlierDays,
    taughtDay: Object.fromEntries(
      usual.flatMap(([series, state]) => {
        const day = state?.learned?.day
        return day === undefined ? [] : [[series, day]]
      })
    ),
    nights: nights.nights,
    came: nights.came ?? {},
    datasets: history.through,
    archive: archive.through,
    standInFrom: {
      learned: momentsOf("standInFrom", usual),
      nightly: momentsOf("standInFrom", nightly),
      nights: nights.standInFrom ?? {},
    },
  }
}

/** How far our own odds were trusted on one series, night by night. */
export interface Weights {
  series: PastSeries
  /**
   * Oldest first. Each night says what was learned from the days before it. A
   * night that rests on sealed markets is left out. So is the night that
   * begins with the seal: a market that was open across that midnight may have
   * counted towards it.
   */
  nights: Night[]
  /** Nights that were left out. */
  held: number
}

/**
 * The nightly learner's weights with their history, for the Lab page: one entry
 * for every series that something was learned about. One small read from file
 * storage for each series.
 */
export async function loadWeights(
  store: DocumentStore,
  now: number,
  caller: Caller
): Promise<Weights[]> {
  const found = await Promise.all(
    PAST_SERIES.map(async (series) => ({
      series,
      state: await readTrust(store, series),
    }))
  )
  return found.flatMap(({ series, state }) => {
    if (!state) return []
    const nights = state.nights.filter(
      ({ ts }) => ts < sealedFrom(series, now, caller)
    )
    return [{ series, nights, held: state.nights.length - nights.length }]
  })
}
