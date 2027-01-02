/**
 * The capture ledger of one UTC day of closes: the saved days of the open series are
 * replayed for every published strategy, and held against what the bot wrote down.
 *
 * Only reads, and works everything out again each time it is asked. What it could not read
 * is named, and then left out of every sum: `SeriesCapture.why` and `leftOut`.
 *
 * What is sealed is decided by `jobs/seal.ts` alone, for the one who asks, before anything is
 * read. Of a sealed day it shows the bot's own trades and nothing else. What the bot traded on
 * a series of no coin that ktrader follows is in no number, only the name of the series: the
 * currencies among them are under a running test, and nobody keeps their days.
 */
import { captureLedger } from "@ktrader/core/capture/ledger"
import type { CaptureLedger, CapturedRun } from "@ktrader/core/capture/ledger"
import { growthOf } from "@ktrader/core/capture/growth"
import type { GrownRun, GrowthReport } from "@ktrader/core/capture/growth"
import { atRecordedPrice, possibleSignals } from "@ktrader/core/capture/signals"
import type {
  CapturedVersion,
  PossibleSignal,
} from "@ktrader/core/capture/signals"
import type {
  MarketBars,
  Micros,
  Price,
  SignalEntry,
  SignalLine,
} from "@ktrader/core"
import type { Ending, Side } from "@ktrader/core/market"
import { BOT_REACTION } from "@ktrader/core/rule"
import { isLadder } from "@ktrader/core/rules/ladder"
import { savedDaysProblem } from "@ktrader/core/sim/backtest"
import { isLeftOutFor, needsOf } from "@ktrader/core/watch/candidate-day"
import type { DocumentStore } from "@ktrader/db"
import { coinOfTicker, seriesOf } from "@ktrader/kalshi/coins"

import type { CandidateGapReason } from "../candidate-gaps"
import { readCandidateSeriesDay } from "../jobs/candidate-series-day"
import type { CandidateSeriesRead } from "../jobs/candidate-series-day"
import { DATASETS, readHistoryState } from "../jobs/history"
import type { HistoryState } from "../jobs/history"
import { dayOfClose } from "../jobs/saved-days"
import { isSealedDay } from "../jobs/seal"
import type { Caller } from "../jobs/seal"
import { readQuietTimes } from "../news-days"
import { seriesOfMarket } from "../strategies"

const DAY = 86_400_000

/**
 * The best offer for a side at a moment, from the recorder. Null when there was none, and
 * undefined when nobody recorded it, or when it is still sealed.
 */
export type OfferAt = (
  ticker: string,
  side: Side,
  ts: number
) => Promise<Price | null | undefined>

export interface CaptureRequest {
  store: DocumentStore
  /** `dayOfClose`. */
  place: number
  /** Who asks, and when: that decides what is sealed (`jobs/seal.ts`). */
  caller: Caller
  now: number
  versions: readonly CapturedVersion[]
  /** The runs of the bot that touch the day, without the deleted ones. */
  runs: readonly (CapturedRun & Pick<GrownRun, "legName">)[]
  /** How markets that the bot traded ended, as the database knows it. */
  results: ReadonlyMap<string, Ending>
  /** Left out, the prices are those of the minute bars. */
  offerAt?: OfferAt
}

export interface Coverage {
  /** Markets in which somebody traded. */
  traded: number
  /** Of them, those with our own odds and a published strategy that could be replayed on them. */
  priced: number
}

/** `no_strikes`: the saved hours do not say yet which levels a ladder rule looks at (`jobs/window-strikes.ts`). */
export type LeftOutReason = CandidateGapReason | "no_strikes"

export interface SeriesCapture extends Coverage {
  series: string
  /** Why nothing of the series could be read for the day. Null when it was. */
  why: CandidateGapReason | null
  /** By hash: published strategies that could not be replayed on it, because the store lacks something that they go by. */
  leftOut: { version: string; why: LeftOutReason }[]
}

/** What the bot traded itself on a series that is in no other number of the ledger. */
export interface OwnTrades {
  series: string
  /** `sealed`: `jobs/seal.ts`. `not_read`: nobody keeps its days, or `SeriesCapture.why`. */
  why: "sealed" | "not_read"
  trades: number
  /** Trades whose result is not known yet. They are not in `pnl`. */
  unsettled: number
  pnl: Micros
}

export interface CaptureDay {
  /** The UTC day in which the markets closed, "2026-12-30". */
  day: string
  /** Of the bot's own trades, on every series of a coin. */
  growth: GrowthReport
  coverage: Coverage & {
    /** `priced` as a part of `traded`. Null when nobody traded. */
    share: number | null
  }
  ledger: CaptureLedger
  series: SeriesCapture[]
  ownTrades: OwnTrades[]
  /** Series that are sealed on that day for the one who asks. */
  sealed: string[]
  /** Series of no coin, which the bot trades and of which nothing is shown. */
  shut: string[]
  /** Published strategies that no bar a minute can answer, or that trade only what is sealed or not kept. By hash. */
  notReplayed: string[]
  /** How many signals have the price that the recorder wrote down. The others have that of the minute bars. */
  atRecordedPrice: number
}

const hasTraded = ({ high }: MarketBars): boolean =>
  high.some((price) => price > 0)
const hasStrike = ({ windowStrike }: MarketBars): boolean =>
  windowStrike !== undefined
const hasOdds = ({ odds }: MarketBars): boolean =>
  odds.some((chance) => chance > 0)

/**
 * The newest day that at least half of the saved series have in the store. One series whose
 * days no longer come does not stop the ledger: it is named with `why`. Null without any day.
 */
export function newestCaptureDay({
  through,
}: Pick<HistoryState, "through">): number | null {
  const ends = DATASETS.map(({ id }) => through[id] ?? 0).sort((a, b) => b - a)
  const end = ends[Math.ceil(ends.length / 2) - 1] ?? 0
  return end === 0 ? null : end / DAY - 1
}

/** The day of one series: how many markets were covered, and every signal of the strategies that could be replayed. */
function replay(
  { day, lacking }: CandidateSeriesRead,
  versions: readonly CapturedVersion[]
): { seen: SeriesCapture; possible: PossibleSignal[] } {
  const { series, markets, leftOut: missing } = day
  const seen: SeriesCapture = {
    ...{ series, traded: 0, priced: 0, leftOut: [] },
    why: lacking.find(({ who }) => who === "every")?.why ?? null,
  }
  if (seen.why !== null) return { seen, possible: [] }
  const possible: PossibleSignal[] = []
  let isReplayed = false
  for (const version of versions) {
    const { rule } = version
    if (!seriesOfMarket(rule.market).some((one) => one === series)) continue
    const needs = needsOf(rule)
    const lack = lacking.find(({ who }) => isLeftOutFor([who], needs))
    if (lack && isLeftOutFor(missing, needs)) {
      seen.leftOut.push({ version: version.hash, why: lack.why })
      continue
    }
    if (isLadder(rule) && markets.length > 0 && !markets.some(hasStrike)) {
      seen.leftOut.push({ version: version.hash, why: "no_strikes" })
      continue
    }
    isReplayed = true
    possible.push(...possibleSignals(version, day))
  }
  const traded = markets.filter(hasTraded)
  seen.traded = traded.length
  seen.priced = isReplayed ? traded.filter(hasOdds).length : 0
  return { seen, possible }
}

/** The signals that `isIn` takes, each with the line that says how its order ended. That line names no contract. */
function signalsWhere(
  entries: readonly SignalEntry[],
  isIn: (line: Extract<SignalLine, { kind: "signal" }>) => boolean
): SignalEntry[] {
  const orders = new Set<string>()
  for (const { line } of entries)
    if (line.kind === "signal" && line.order && isIn(line))
      orders.add(line.order.clientId)
  return entries.filter(
    ({ line }) =>
      (line.kind === "signal" && isIn(line)) ||
      (line.kind === "order" && orders.has(line.clientId))
  )
}

async function atRecordedPrices(
  signals: readonly PossibleSignal[],
  results: ReadonlyMap<string, Ending>,
  offerAt: OfferAt
): Promise<{ signals: PossibleSignal[]; count: number }> {
  let count = 0
  const priced: PossibleSignal[] = []
  // One after the other: the recorder's files are read by the hour, and the next signal is most often in the same one.
  for (const signal of signals) {
    const { ticker, side, ts, limit } = signal
    const result = results.get(ticker)
    const offer =
      limit === null || result === undefined
        ? undefined
        : await offerAt(ticker, side, ts + BOT_REACTION.delayMs)
    if (offer === undefined || result === undefined) priced.push(signal)
    else {
      count++
      priced.push(atRecordedPrice(signal, result, offer))
    }
  }
  return { signals: priced, count }
}

/** Rejects when the store does not answer. */
export async function readCaptureDay({
  store,
  place,
  caller,
  now,
  versions: published,
  runs: all,
  results: known,
  offerAt,
}: CaptureRequest): Promise<CaptureDay> {
  const day = new Date(place * DAY).toISOString().slice(0, 10)
  const isSealed = (name: string): boolean =>
    isSealedDay(name, day, now, caller)
  const kept = DATASETS.map((one) => one.series)
  const open = kept.filter((name) => !isSealed(name))
  const versions = published.filter(
    ({ rule }) =>
      savedDaysProblem(rule) === null &&
      seriesOfMarket(rule.market).some((one) => open.includes(one))
  )
  const needs = versions.map(({ rule }) => needsOf(rule))
  const [history, quietTimes] = await Promise.all([
    readHistoryState(store),
    readQuietTimes(store, place),
  ])
  const wants = {
    nightly: needs.some(({ numbers }) => numbers === "nightly"),
    fixedTrust: needs.some((one) => one.trust && one.numbers === undefined),
    nightlyTrust: needs.some((one) => one.trust && one.numbers === "nightly"),
    quietTimes,
  }
  const results = new Map(known)
  const series: SeriesCapture[] = []
  const replayed: PossibleSignal[] = []
  // One after the other: a day of one series fills some megabytes.
  for (const name of open) {
    // The second lock: a day that is sealed does not count, and is then not read.
    const read = await readCandidateSeriesDay(
      ...([store, history, name, place, wants] as const),
      (one) => (isSealed(one) ? Infinity : 0)
    )
    for (const { ticker, result } of read.day.markets)
      results.set(ticker, result)
    const { seen, possible } = replay(read, versions)
    series.push(seen)
    for (const signal of possible) replayed.push(signal)
  }
  const { signals: possible, count } = offerAt
    ? await atRecordedPrices(replayed, results, offerAt)
    : { signals: replayed, count: 0 }

  const isRead = (ticker: string): boolean =>
    series.some((one) => one.series === seriesOf(ticker) && one.why === null)
  const isShown = (ticker: string): boolean => coinOfTicker(ticker) !== null
  const isOfDay = ({ closeTs }: { closeTs: number }): boolean =>
    dayOfClose(closeTs) === place
  const runs = all.map((run) => ({
    ...run,
    signals: signalsWhere(run.signals, isOfDay),
  }))
  // The fills know no close, and the signals behind them do.
  const ofDay = new Set(
    runs.flatMap(({ signals }) =>
      signals.flatMap(({ line }) => (line.kind === "signal" ? line.ticker : []))
    )
  )
  const tradesOfDay = ({ trades }: CapturedRun) =>
    trades.filter(({ ticker, closeTs }) =>
      closeTs === null ? ofDay.has(ticker) : isOfDay({ closeTs })
    )
  const of =
    (isIn: (ticker: string) => boolean) =>
    <T extends { ticker: string }>(list: readonly T[]): T[] =>
      list.filter(({ ticker }) => isIn(ticker))
  const signalsOf = (isIn: (ticker: string) => boolean, run: CapturedRun) =>
    signalsWhere(run.signals, ({ ticker }) => isIn(ticker))

  const ledger = captureLedger({
    ...{ versions, possible, results, seriesOf },
    runs: runs.map((run) => ({
      ...run,
      signals: signalsOf(isRead, run),
      trades: of(isRead)(tradesOfDay(run)),
      fills: of(isRead)(run.fills),
      turns: run.turns && { ...run.turns, list: of(isRead)(run.turns.list) },
    })),
  })
  const shown = runs.map((run) => ({
    trades: of(isShown)(tradesOfDay(run)),
    signals: signalsOf(isShown, run),
    legName: run.legName,
  }))
  const apart = shown
    .flatMap(({ trades }) => trades)
    .filter(({ ticker }) => !isRead(ticker))
  const traded = series.reduce((sum, one) => sum + one.traded, 0)
  const priced = series.reduce((sum, one) => sum + one.priced, 0)
  return {
    day,
    growth: growthOf(shown),
    coverage: { traded, priced, share: traded === 0 ? null : priced / traded },
    ledger,
    series,
    ownTrades: [...new Set(apart.map(({ ticker }) => seriesOf(ticker)))]
      .sort()
      .map((name): OwnTrades => {
        const own = apart.filter(({ ticker }) => seriesOf(ticker) === name)
        return {
          series: name,
          why: isSealed(name) ? "sealed" : "not_read",
          trades: own.length,
          unsettled: own.filter(({ pnl }) => pnl === null).length,
          pnl: own.reduce((sum, { pnl }) => sum + (pnl ?? 0), 0),
        }
      }),
    sealed: kept.filter(isSealed),
    shut: [
      ...new Set([...ofDay].filter((one) => !isShown(one)).map(seriesOf)),
    ].sort(),
    notReplayed: published
      .filter((one) => !versions.includes(one))
      .map(({ hash }) => hash),
    atRecordedPrice: count,
  }
}
