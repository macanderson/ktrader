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
 *
 * The sealed weeks (`seal.ts`) stay shut here, so that no page has to think of
 * them: until they are opened, `loadRecentJournal`, `loadScores`, `loadPicks`,
 * `loadJournal`, `loadFlowHistory`, `loadWeights` and `loadPlaybook` give out
 * no score, total, order or history that rests on a sealed market, and no
 * result of one. `loadArchiveDay` gives out no sealed day. Each goes by the
 * `now` it is given, and asks `seal.ts` what is sealed then.
 */
import type {
  CalibrationBin,
  Choice,
  MarketKind,
  ParentOrder,
  PickRecord,
  ScoreLine,
  TierResult,
} from "@ktrader/core"
import { newYorkDay, newYorkDayStart } from "@ktrader/core"
import { calibrationBins } from "@ktrader/core/learning/calibration"
import { scorePicks } from "@ktrader/core/learning/picks"
import { scoreboard } from "@ktrader/core/learning/scoreboard"
import type { Night } from "@ktrader/core/learning/trust"
import { joinOutcomes } from "@ktrader/core/records/prediction"
import type {
  Db,
  DocumentStore,
  JournalEntry,
  PredictionQuery,
  TierDay,
  TierTotal,
  Viewer,
} from "@ktrader/db"
import {
  listPredictions,
  listSettledPicks,
  listTierDays,
  listWhaleOrders,
  readMinutes,
  sumTiers,
} from "@ktrader/db"

import { openBefore, PAST_SERIES, STEPS } from "../bars"
import type { PastSeries } from "../bars"
import { choiceFor, readPlaybook } from "../playbook"
import type { Pick as PlaybookPick, Playbook } from "../playbook"
import { readTrust } from "../trust"
import { readArchiveDay, readArchiveState } from "./archive"
import type { ArchiveDay, ArchiveState } from "./archive"
import { readDatasets, readHistoryState } from "./history"
import type { DatasetReading } from "./history"
import { readNewsDocument } from "./news"
import type { NewsPage } from "./news"
import { heldBack, isSealedMarket, sealedFrom, sealedSeries } from "./seal"
import type { HeldBack } from "./seal"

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

/** A prediction with its result, as a page may show it. */
export interface JournalLine extends JournalEntry {
  /** True while the result is held back, because the contract is sealed. The result is null then. */
  held: boolean
}

/** Takes the result off a prediction about a sealed contract. */
const withoutSealed =
  (now: number) =>
  ({ prediction, outcome }: JournalEntry): JournalLine => {
    const held = isSealedMarket(
      prediction.seriesTicker,
      prediction.closeTs,
      now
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
  minutes = 60
): Promise<RecentJournal> {
  const found = await readMinutes(store, now - (minutes - 1) * MINUTE, now)
  const results = new Map(found.outcomes.map((one) => [one.ticker, one]))
  const entries = found.predictions
    .map((prediction) => ({
      prediction,
      outcome: results.get(prediction.ticker) ?? null,
    }))
    .map(withoutSealed(now))
    .sort(
      (a, b) =>
        b.prediction.ts - a.prediction.ts ||
        (a.prediction.ticker < b.prediction.ticker ? -1 : 1)
    )
  return {
    entries,
    tierResults: found.tierResults.filter(
      ({ ticker, closeTs }) => !isSealedMarket(seriesOf(ticker), closeTs, now)
    ),
    whaleOrders: found.whaleOrders
      // An order counts by the moment its market closes, not by when it was placed.
      .filter(
        ({ ticker, ts, msToClose }) =>
          !isSealedMarket(seriesOf(ticker), ts + msToClose, now)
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
 * Journal page. Reads one prediction per finished contract. Sealed contracts are
 * not read, so they are in no score.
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
      leftOut: sealedSeries(now),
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
  now: number,
  { days = 30 }: Pick<ScoresQuery, "days"> = {}
): Promise<PickRecord | null> {
  return scorePicks(
    await listSettledPicks(db, {
      from: now - days * DAY,
      kind: "updown",
      secondsLeft: SCORED_SECONDS_LEFT,
      leftOut: sealedSeries(now),
    })
  )
}

export interface JournalQuery extends ScoresQuery {
  /** Which predictions to list. The newest 200 without what they rested on, unless said otherwise. */
  entries?: PredictionQuery
}

/** Fits `JournalData` of the Journal page as it is. */
export interface JournalPage extends Pick<Scores, "score" | "bins"> {
  /** Newest first. A prediction about a sealed contract comes without its result. */
  entries: JournalLine[]
  /** For the next page of entries. Null on the last one. */
  next: string | null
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
 * `loadRecentJournal`. Ask `heldBack(now)` what to say about the sealed weeks.
 */
export async function loadJournal(
  db: Db,
  now: number,
  { entries, ...query }: JournalQuery = {}
): Promise<JournalPage> {
  const { days = 30, kind } = query
  const [scores, picks, listed, tiers, newest] = await Promise.all([
    loadScores(db, now, query),
    loadPicks(db, now, { days }),
    listPredictions(db, { limit: 200, features: false, kind, ...entries }),
    sumTiers(db, { from: now - days * DAY, kind, leftOut: sealedSeries(now) }),
    listPredictions(db, { limit: 1, features: false }),
  ])
  return {
    score: scores.score,
    bins: scores.bins,
    picks,
    entries: listed.rows.map(withoutSealed(now)),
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
 * day they are opened (`sealedSeries`). An order counts by the moment its
 * market closed, not by when it was placed.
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
  const leftOut = sealedSeries(now)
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
  /** By series: what closed by then has been learned from. */
  learned: Record<string, number | null>
  /** By dataset: every day that ended by then is in. */
  datasets: Record<string, number>
  /** By series: every day that ended by then is in the archive. */
  archive: Record<string, number>
}

/** One look at how far every job has come, for `/api/jobs/health`. Five small reads from file storage. */
export async function loadFreshness(store: DocumentStore): Promise<Freshness> {
  const [news, history, archive, ...trust] = await Promise.all([
    readNewsDocument(store),
    readHistoryState(store),
    readArchiveState(store),
    ...PAST_SERIES.map((series) => readTrust(store, series)),
  ])
  return {
    news: news?.ts ?? null,
    learned: Object.fromEntries(
      PAST_SERIES.map((series, i) => [series, trust[i]?.through ?? null])
    ),
    datasets: history.through,
    archive: archive.through,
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
 * for every series that something was learned about. Two small reads from file
 * storage.
 */
export async function loadWeights(
  store: DocumentStore,
  now: number
): Promise<Weights[]> {
  const found = await Promise.all(
    PAST_SERIES.map(async (series) => ({
      series,
      state: await readTrust(store, series),
    }))
  )
  return found.flatMap(({ series, state }) => {
    if (!state) return []
    const nights = state.nights.filter(({ ts }) => ts < sealedFrom(series, now))
    return [{ series, nights, held: state.nights.length - nights.length }]
  })
}

/** A rule and the part of its full size it may trade. Nobody when the rule is null. */
export interface Duty {
  ruleId: string | null
  share: number
}

export interface PlaybookReading {
  /** Every window that closed by then has been counted. */
  through: number
  /** When the window opened that is open at `now`: the one the pick is for. */
  openTs: number
  /**
   * Who may trade that window, in a calm market and in a wild one. Null while
   * the record is behind: nobody trades then.
   */
  duty: { calm: Duty; wild: Duty } | null
  /**
   * The open of the first window of the unbroken run that `duty` belongs to.
   * Null when that cannot be said: the record is behind, a calm and a wild
   * market differ, or nobody was picked for as long as the record goes back.
   */
  since: number | null
  /**
   * How each rule did on paper, as its outlook in a usual market, the best
   * first. Null while the record is behind, and while it rests on sealed
   * windows: then `held` says until when.
   */
  choice: Choice | null
  held: HeldBack | null
}

/**
 * Which rule of the playbook is on duty, since when, and how each one did on
 * paper. For the card on the Now page and for the Bot page. Null when there is
 * no record yet, or it was made with other rules. One read from file storage.
 */
export async function loadPlaybook(
  store: DocumentStore,
  viewer: Viewer,
  playbook: Playbook,
  now: number
): Promise<PlaybookReading | null> {
  const state = await readPlaybook(store, viewer, playbook)
  if (!state) return null
  const { series } = playbook
  const openTs = Math.floor(now / STEPS[series]) * STEPS[series]
  const at = (move: number | null): Choice | null =>
    choiceFor(state, playbook, openTs, move)
  const [calm, wild, usual] = [at(0), at(Infinity), at(null)]
  const duty = calm && wild ? { calm: dutyOf(calm), wild: dutyOf(wild) } : null
  // The record counts a sealed window as soon as it goes past the seal.
  const isSealed = state.through > sealedFrom(series, now)
  return {
    through: state.through,
    openTs,
    duty,
    since:
      duty && duty.calm.ruleId === duty.wild.ruleId
        ? sinceWhen(series, state.picks, duty.calm.ruleId, openTs)
        : null,
    choice: isSealed ? null : usual,
    held: isSealed ? heldBack(now) : null,
  }
}

const dutyOf = ({ ruleId, share }: Choice): Duty => ({ ruleId, share })

/**
 * The picks only name the windows somebody was picked for, and end with the
 * last window whose result is in: one or two before the open one.
 */
function sinceWhen(
  series: PastSeries,
  picks: readonly PlaybookPick[],
  ruleId: string | null,
  openTs: number
): number | null {
  const last = picks.at(-1)
  if (ruleId === null)
    return last ? Math.min(last.openTs + STEPS[series], openTs) : null
  let since = openTs
  const oldest = openBefore(series, openBefore(series, openTs))
  for (let i = picks.length - 1; i >= 0; i--) {
    const pick = picks[i]
    // A window in between that nobody was picked for ends the run.
    const isNext =
      i === picks.length - 1
        ? pick !== undefined && pick.openTs >= oldest
        : pick?.openTs === openBefore(series, since)
    if (!pick || !isNext || pick.ruleId !== ruleId) break
    since = pick.openTs
  }
  return since
}
