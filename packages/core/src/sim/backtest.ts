/**
 * Tests a rule on finished markets and sums up what came of it.
 *
 * `replayMarket` trades one market. This file picks the markets, refuses rules
 * that the data cannot answer for, and breaks the result down.
 */
import type { AccountSettings } from "../account"
import type {
  BacktestResult,
  BacktestStats,
  BacktestTrade,
  CalendarDay,
  DatasetInfo,
  MarketBars,
} from "../backtest"
import { learnFrom, trustOn } from "../learning/trust"
import { isQuiet } from "../live/calendar"
import type { FeeSchedule, PriceBand } from "../market"
import type { CalendarEvent } from "../news"
import { STANDARD_FEES } from "../risk/account"
import type { Reaction, Rule } from "../rule"
import { parseRule } from "../rules/schema"
import { FINE_TAILS, WHOLE_CENTS } from "../ticks"
import { newYorkDay, newYorkDayStart } from "../time"
import { CENT } from "../units"
import { replayMarket } from "./replay"
import type { ReplaySettings } from "./replay"
import { judge, neededT, summarize } from "./stats"

export interface BacktestInput {
  rule: Rule
  reaction: Reaction
  dataset: Pick<DatasetInfo, "id" | "version" | "lockedFrom">
  /**
   * Everything at hand. Trades happen on one side of the lock only, and in markets
   * the rule is for. How far our own odds could be trusted is learned from all that
   * came before, so a run on the locked weeks needs the open ones too.
   */
  markets: readonly MarketBars[]
  /** Set for the one run on the locked weeks, which then uses only those. */
  locked: boolean
  /** Different rules tried on this dataset so far, this one included. */
  tried: number
  /**
   * The scheduled events, day by day. A rule that skips news trades straight
   * through the days that are missing here, and the result says so.
   */
  calendar?: readonly CalendarDay[]
  /** What the series charges and which prices it takes, if not the usual. */
  fees?: FeeSchedule
  bands?: PriceBand[]
  /**
   * A sum of money to trade the rule with. The markets are then also replayed in
   * the order they open, on one account, with every trade sized as the bot sizes
   * it. The numbers per contract stay those of the rule's own size.
   */
  account?: AccountSettings
}

/** Bars longer than this many seconds often go through both of two quotes. */
const COARSE = 5
const PRICE_BUCKET = 10 * CENT
const MAX_EQUITY_POINTS = 400
const MAX_TRADES = 200

/** Throws in plain words when the rule cannot be tested on this data. */
export function runBacktest(input: BacktestInput): BacktestResult {
  const { rule, reaction, dataset, locked, tried } = input
  const known = input.markets.filter(({ kind }) => kind === rule.market)
  const markets = known.filter(
    ({ closeTs }) => closeTs > dataset.lockedFrom === locked
  )
  const problem = backtestProblem(rule, markets)
  if (problem !== null) throw new Error(problem)
  if (!(reaction.delayMs >= 0 && reaction.delayMs < Infinity))
    throw new Error("The reaction time has to be zero or more.")
  if (!(tried >= 1))
    throw new Error(
      "This rule counts as a try itself, so there is at least one."
    )

  const isUpdown = rule.market === "updown"
  const { nights } = learnFrom(null, oddsUsed(rule) === "blended" ? known : [])
  const settings: Omit<ReplaySettings, "trust" | "isQuiet"> = {
    rule,
    delayMs: reaction.delayMs,
    fees: input.fees ?? STANDARD_FEES,
    bands: input.bands ?? (isUpdown ? FINE_TAILS : WHOLE_CENTS),
  }
  const news = rule.filters.skipNews
    ? markets.map(newsOf(input.calendar ?? []))
    : []
  const replays = markets.map((market, i) => {
    const events = news[i] ?? []
    return replayMarket(market, {
      ...settings,
      trust: trustOn(nights, market.openTs),
      isQuiet: (ts) => isQuiet(events, ts),
    })
  })
  const trades = replays.flatMap((replay) => replay.trades).sort(inOrder)

  const split = halfway(markets)
  const all = summarize(trades)
  const firstHalf = summarize(trades.filter((one) => one.entryTs < split))
  const secondHalf = summarize(trades.filter((one) => one.entryTs >= split))
  const needed = neededT(tried, all.days)

  const start = markets.reduce((ts, one) => Math.min(ts, one.openTs), Infinity)
  const closeOf = new Map(markets.map((one) => [one.ticker, one.closeTs]))
  const secondsLeft = ({ ticker, entryTs }: BacktestTrade): number =>
    ((closeOf.get(ticker) ?? entryTs) - entryTs) / 1_000
  return {
    datasetId: dataset.id,
    datasetVersion: dataset.version,
    rule,
    reaction,
    locked,
    all,
    firstHalf,
    secondHalf,
    byMonth: grouped(trades, ({ entryTs }) =>
      newYorkDay(entryTs).slice(0, "2026-12".length)
    ).map(([month, stats]) => ({ month, stats })),
    byPrice: ranges(trades, PRICE_BUCKET, ({ entryPrice }) => entryPrice),
    bySecondsLeft: ranges(trades, isUpdown ? 60 : 300, secondsLeft),
    equity: equity(trades, start),
    trades: trades.slice(-MAX_TRADES),
    unfilled: replays.reduce((sum, replay) => sum + replay.unfilled, 0),
    verdict: judge(all, firstHalf, secondHalf, needed),
    tried,
    neededT: needed,
    ignored: news.includes(null) ? ["skipNews"] : [],
  }
}

/**
 * The events whose quiet time touches a market. Null when no day speaks for the
 * whole of it. The price levels of an hour share one answer.
 */
function newsOf(
  calendar: readonly CalendarDay[]
): (market: MarketBars) => readonly CalendarEvent[] | null {
  // A quiet time can begin on the day before its event.
  const all = calendar.flatMap(({ events }) => events)
  const known = new Map<string, readonly CalendarEvent[] | null>()
  return ({ openTs, closeTs }) => {
    const key = `${openTs}-${closeTs}`
    const before = known.get(key)
    if (before !== undefined) return before
    const isKnown = calendar.some(
      ({ from, to }) => from <= openTs && closeTs <= to
    )
    const found = isKnown
      ? all.filter(
          ({ quietFrom, quietTo }) => quietFrom < closeTs && quietTo > openTs
        )
      : null
    known.set(key, found)
    return found
  }
}

/** Which odds decide about the side or the size, if any do. */
function oddsUsed({ entry, size }: Rule): "model" | "blended" | null {
  if (entry.kind === "edge") return entry.odds
  return size.kind === "kelly" ? "blended" : null
}

/**
 * Why a rule cannot be tested on these markets, in words for its owner. Null when
 * it can. A rule that acts between two bars would get an answer that means nothing.
 */
export function backtestProblem(
  rule: Rule,
  all: readonly MarketBars[]
): string | null {
  const parsed = parseRule(rule)
  if (!parsed.ok)
    return parsed.problems[0]?.message ?? "This is not a valid rule."
  const markets = all.filter(({ kind }) => kind === rule.market)
  if (markets.length === 0) return "There is no data for this kind of market."
  if (oddsUsed(rule) !== null && !markets.some(hasOwnOdds))
    return "This rule needs ktrader's own odds, and this data comes without them."

  const { entry, order, exit } = rule
  const step = markets.reduce((ms, one) => Math.max(ms, one.stepMs), 0) / 1_000
  const times: [words: string, seconds: number | null][] = [
    ["Its signal looks back", "seconds" in entry ? entry.seconds : null],
    ["Its orders wait", order.kind === "wait" ? order.cancelAfter : null],
    ["It sells after", exit.after],
    ["Before the close it leaves itself", exit.beforeClose],
  ]
  for (const [words, seconds] of times)
    if (seconds !== null && seconds < step)
      return `This data has one price every ${step} seconds, too few for this rule. ${words} ${seconds} seconds.`
  if (entry.kind === "always" && entry.side === "both" && step > COARSE)
    return `This data has one price every ${step} seconds. That does not show which of two quotes would fill first.`

  const watchesBitcoin =
    entry.kind === "bitcoin_move" ||
    (order.kind === "wait" && order.cancelOnMove !== null)
  if (watchesBitcoin && markets.every(({ index }) => index.every(isMissing)))
    return "This data does not say where Bitcoin was."
  if (
    entry.kind === "last_window" &&
    markets.every(({ lastWindowSd }) => lastWindowSd === null)
  )
    return "This data does not go back far enough to say how Bitcoin moved in the window before."
  if (
    entry.kind === "big_orders" &&
    markets.every(({ bigNet }) => bigNet.every(isMissing))
  )
    return "This data does not say how large orders were."
  return null
}

/** How a bar says that it does not know. */
const isMissing = (value: number): boolean => value === 0

const hasOwnOdds = ({ odds }: MarketBars): boolean => !odds.every(isMissing)

const compare = <T extends string | number>(a: T, b: T): number =>
  a < b ? -1 : a > b ? 1 : 0

const inOrder = (a: BacktestTrade, b: BacktestTrade): number =>
  a.exitTs - b.exitTs || a.entryTs - b.entryTs || compare(a.ticker, b.ticker)

/** The New York midnight closest to the middle one of the markets, so that no day is split in two. */
function halfway(markets: readonly MarketBars[]): number {
  const opens = markets.map(({ openTs }) => openTs).sort(compare)
  const middle = opens[Math.floor(opens.length / 2)] ?? 0
  return newYorkDayStart(middle + 12 * 3_600_000)
}

function grouped<K extends string | number>(
  trades: readonly BacktestTrade[],
  keyOf: (trade: BacktestTrade) => K
): [K, BacktestStats][] {
  const groups = new Map<K, BacktestTrade[]>()
  for (const trade of trades) {
    const key = keyOf(trade)
    const group = groups.get(key)
    if (group) group.push(trade)
    else groups.set(key, [trade])
  }
  return Array.from(groups, ([key, group]): [K, BacktestStats] => [
    key,
    summarize(group),
  ]).sort(([a], [b]) => compare(a, b))
}

const ranges = (
  trades: readonly BacktestTrade[],
  width: number,
  valueOf: (trade: BacktestTrade) => number
): { from: number; to: number; stats: BacktestStats }[] =>
  grouped(trades, (trade) => Math.floor(valueOf(trade) / width) * width).map(
    ([from, stats]) => ({ from, to: from + width, stats })
  )

/** The profit after each trade, with points left out when there are more than a chart can show. */
function equity(
  trades: readonly BacktestTrade[],
  from: number
): BacktestResult["equity"] {
  const points = [{ ts: from, pnl: 0 }]
  let pnl = 0
  for (const trade of trades) {
    pnl += trade.pnl
    points.push({ ts: trade.exitTs, pnl })
  }
  const every = Math.ceil(points.length / MAX_EQUITY_POINTS)
  return points.filter((_, i) => i % every === 0 || i === points.length - 1)
}
