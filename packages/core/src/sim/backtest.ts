/**
 * Tests a rule on finished markets and sums up what came of it.
 *
 * `replayMarket` trades one market. This file picks the markets, refuses rules
 * that the data cannot answer for, and breaks the result down.
 *
 * `runBacktest` tests one rule. `runSetBacktest` tests several in one account, with the
 * same replay, fees and seed.
 */
import type { AccountSettings, SetAccountResult } from "../account"
import type {
  BacktestResult,
  BacktestStats,
  BacktestTrade,
  CalendarDay,
  DatasetInfo,
  FirstBids,
  MarketBars,
  TestMarket,
} from "../backtest"
import { learnFrom, trustOn } from "../learning/trust"
import { wasQuiet } from "../live/calendar"
import type { FeeSchedule, PriceBand } from "../market"
import type { KnownEvent } from "../news"
import type { PlanMarket } from "../plan-legs"
import { marketsWith, numbersOf } from "../pricing/nightly"
import { STANDARD_FEES } from "../risk/account"
import type { Reaction, Rule } from "../rule"
import { isLadder } from "../rules/ladder"
import { parseRule } from "../rules/schema"
import { entrySize } from "../rules/signal"
import { FINE_TAILS, WHOLE_CENTS } from "../ticks"
import { newYorkDay, newYorkDayStart } from "../time"
import { CENT } from "../units"
import { accountProblem, runAccount, runSetAccount } from "./account"
import type { AccountPart } from "./account"
import { basisOf } from "./k-scores"
import { contractsOf, ladderHours } from "./ladder-hour"
import { replayMarket, startMarket } from "./replay"
import type { ReplaySettings } from "./replay"
import { TURN_MS } from "./rule-engine"
import { judge, neededT, summarize } from "./stats"

export interface BacktestInput {
  rule: Rule
  reaction: Reaction
  dataset: Pick<DatasetInfo, "id" | "version" | "lockedFrom">
  /**
   * Everything at hand. Trades happen on one side of the lock only, and in markets
   * the rule is for. How far our own odds could be trusted is learned from all that
   * came before, so a run on the locked weeks needs the open ones too. A ladder rule
   * gets the saved levels here, or the hours that `marketsFor` made of them.
   */
  markets: readonly TestMarket[]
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
   * A sum of money to trade the rule with. The markets are then also replayed
   * together on one account, with every trade sized as the bot sizes it. The
   * numbers per contract stay those of the rule's own size.
   */
  account?: AccountSettings
  /** For the range of what the account could have ended with: the same seed draws the same days. */
  seed?: number
}

/** Bars longer than this many seconds often go through both of two quotes. */
const COARSE = 5
const PRICE_BUCKET = 10 * CENT
const MAX_EQUITY_POINTS = 400
const MAX_TRADES = 200
/** The seed for drawing an account's days again, when the run names none: the same run then shows the same range. */
const FIRST_SEED = 1
const DAY = 86_400_000

/** What the replay of a run's markets gives, before anything is summed up. */
export interface BacktestRun {
  /** The markets the rule was tested on: those of its kind, on its side of the lock. */
  markets: TestMarket[]
  /** Every trade, in the order they ended. */
  trades: BacktestTrade[]
  /** Waiting orders to get in that never filled. */
  unfilled: number
  /** Orders to get in that were to trade at once, and found their price gone or nobody there. */
  missed: number
  /** Only for a rule that bids first. */
  bids?: FirstBids
  /** Parts of the rule that had no effect, because their data is missing. */
  ignored: BacktestResult["ignored"]
}

/**
 * Replays every market of a run at the rule's own size, and gives every trade.
 * `runBacktest` sums up what comes out of here, so whoever needs all the trades
 * gets the very ones that the result is made of. Throws in plain words when the
 * rule cannot be tested on this data.
 */
export function replayRun(input: BacktestInput): BacktestRun {
  const { wanted: _, accountSettingsOf: __, ...run } = replayAll(input)
  return run
}

/**
 * What a run sets alike in the replay of every market: the rule, how long its
 * orders are on their way, the fees and the steps of a price. It is said here
 * once, so that a check which replays other markets trades them the way the run
 * trades its own.
 */
export function runSettings(
  input: BacktestInput
): Pick<ReplaySettings, "rule" | "delayMs" | "fees" | "bands"> {
  const { rule, reaction } = input
  return {
    rule,
    delayMs: reaction.delayMs,
    fees: input.fees ?? STANDARD_FEES,
    bands: input.bands ?? (rule.market === "updown" ? FINE_TAILS : WHOLE_CENTS),
  }
}

interface Replayed extends BacktestRun {
  /** The markets in which the rule asked for a size at least once. In the others no size could change a thing. */
  wanted: TestMarket[]
  /** How a market is replayed for an account. */
  accountSettingsOf: (market: TestMarket) => ReplaySettings
}

function replayAll(input: BacktestInput): Replayed {
  const { rule, reaction, dataset, locked, tried, account } = input
  const isTested = ({ closeTs }: TestMarket): boolean =>
    closeTs > dataset.lockedFrom === locked
  const known = marketsFor(rule, input.markets)
  const markets = known.filter(isTested)
  const problem = backtestProblem(
    rule,
    // Where none is left for the rule, only the markets as they came can say why.
    markets.length > 0 ? markets : input.markets.filter(isTested),
    account
  )
  if (problem !== null) throw new Error(problem)
  if (!(reaction.delayMs >= 0 && reaction.delayMs < Infinity))
    throw new Error("The reaction time has to be zero or more.")
  if (!(tried >= 1))
    throw new Error(
      "This rule counts as a try itself, so there is at least one."
    )

  const usesBlend = oddsUsed(rule) === "blended"
  // An account that sizes by the edge reads the blended odds, whatever the rule itself reads.
  const accountBlends =
    usesBlend ||
    (account?.money.sizing.kind === "kelly" && rule.entry.kind !== "edge")
  const learn = (blends: boolean) =>
    learnFrom(null, blends ? contractsOf(known) : []).nights
  const nights = learn(usesBlend)
  const accountNights = accountBlends === usesBlend ? nights : learn(true)
  const eventsOf = newsOf(input.calendar ?? [])
  const news = rule.filters.skipNews ? markets.map(eventsOf) : []
  const same = runSettings(input)
  const settingsOn =
    (trusted: typeof nights) =>
    (market: TestMarket): ReplaySettings => {
      const events = rule.filters.skipNews ? (eventsOf(market) ?? []) : []
      return {
        ...same,
        trust: trustOn(trusted, market.openTs),
        isQuiet: (ts) => wasQuiet(events, ts),
      }
    }
  const settingsOf = settingsOn(nights)

  const wanted = new Set<TestMarket>()
  const replays = markets.map((market) =>
    replayMarket(
      market,
      account
        ? {
            ...settingsOf(market),
            // Until a rule first asks for a size, it does the same whatever the size is.
            sizeOf: (...asked) => {
              wanted.add(market)
              return entrySize(...asked)
            },
          }
        : settingsOf(market)
    )
  )
  const bids = replays.flatMap((replay) => replay.bids ?? [])
  const sum = (of: keyof FirstBids): number =>
    bids.reduce((so, one) => so + one[of], 0)
  return {
    markets,
    trades: replays.flatMap((replay) => replay.trades).sort(inOrder),
    unfilled: replays.reduce((sum, replay) => sum + replay.unfilled, 0),
    missed: replays.reduce((sum, replay) => sum + replay.missed, 0),
    ...(bids.length > 0 && {
      bids: { sent: sum("sent"), filled: sum("filled"), unseen: sum("unseen") },
    }),
    ignored: news.includes(null) ? ["skipNews"] : [],
    wanted: [...wanted],
    accountSettingsOf: settingsOn(accountNights),
  }
}

/** How a market of a run is replayed with the sizes that an account gives it. */
const startIn =
  ({ accountSettingsOf }: Replayed): AccountPart["start"] =>
  (market, hooks) =>
    startMarket(market, { ...accountSettingsOf(market), ...hooks })

/** Throws in plain words when the rule cannot be tested on this data. */
export function runBacktest(input: BacktestInput): BacktestResult {
  const { rule, reaction, dataset, locked, tried, account } = input
  const run = replayAll(input)
  const { markets, trades } = run
  /** Whether the rule trades 15 minutes, so that a minute is a large part of them. */
  const isQuarter = rule.market === "updown" || isLadder(rule)

  const split = halfway(markets)
  const all = summarize(trades)
  const firstHalf = summarize(trades.filter((one) => one.entryTs < split))
  const secondHalf = summarize(trades.filter((one) => one.entryTs >= split))
  const needed = neededT(tried, all.days)

  const start = markets.reduce((ts, one) => Math.min(ts, one.openTs), Infinity)
  const end = markets.reduce((ts, one) => Math.max(ts, one.closeTs), start)
  const closeOf = new Map(
    contractsOf(markets).map((one) => [one.ticker, one.closeTs])
  )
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
    bySecondsLeft: ranges(trades, isQuarter ? 60 : 300, secondsLeft),
    equity: equity(trades, start),
    trades: trades.slice(-MAX_TRADES),
    unfilled: run.unfilled,
    missed: run.missed,
    ...(run.bids && { bids: run.bids }),
    verdict: judge(all, firstHalf, secondHalf, needed),
    tried,
    neededT: needed,
    ignored: run.ignored,
    ...(account && {
      account: runAccount({
        rule,
        markets: run.wanted,
        from: start,
        to: end,
        settings: account,
        fees: input.fees ?? STANDARD_FEES,
        start: startIn(run),
        seed: input.seed ?? FIRST_SEED,
        basis: basisOf(trades, { from: start, to: end, isLocked: locked }),
      }),
    }),
  }
}

/** One strategy of a set on one series, with the data of that series. */
export interface SetBacktestPart
  extends
    Pick<PlanMarket, "share" | "grows">,
    Pick<
      BacktestInput,
      "rule" | "dataset" | "markets" | "calendar" | "fees" | "bands"
    > {}

export interface SetBacktestInput extends Pick<
  BacktestInput,
  "reaction" | "locked" | "seed"
> {
  /** In the order of the set. */
  parts: readonly SetBacktestPart[]
  account: AccountSettings
}

export interface SetBacktestResult {
  /** The first open and the last close on the days that were tested. */
  from: number
  to: number
  /** How many days (UTC, as the data is saved) were tested. */
  days: number
  /**
   * In the order of the set: the first open of a strategy that joined on a later day than
   * the first one of the test, because its data begins there. Null for the others.
   */
  joined: (number | null)[]
  account: SetAccountResult
}

/**
 * Tests several strategies in one account, as a bot trades them. The head of
 * `sim/account.ts` says what they share. What came before the first day still teaches how
 * far our own odds can be trusted, as in `runBacktest`. Throws in plain words when the set
 * cannot be tested on this data.
 *
 * The days are those of the first strategy. One whose data begins later joins on its first
 * day (`joined`): so sets that begin with the same strategy are tested on the same days,
 * and their scores can be compared, however short the data of a small part is. From the
 * day that a strategy has joined, a day without data of it is left out: the set would
 * stand there for a strategy that nobody could test.
 */
export function runSetBacktest({
  parts,
  account,
  seed = FIRST_SEED,
  ...rest
}: SetBacktestInput): SetBacktestResult {
  const runs = parts.map((part) => ({
    part,
    run: replayAll({ ...rest, ...part, account, tried: 1 }),
  }))
  const dayOf = ({ closeTs }: TestMarket): number => Math.ceil(closeTs / DAY)
  const known = runs.map(({ run }) => {
    const has = new Set(run.markets.map(dayOf))
    return { has, begins: Math.min(...has) }
  })
  const days = new Set(
    [...(known[0]?.has ?? [])].filter((day) =>
      known.every(({ has, begins }) => day < begins || has.has(day))
    )
  )
  if (![...days].some((day) => known.every(({ has }) => has.has(day))))
    throw new Error(
      "There is no day for which every strategy of this set has data."
    )
  const isTested = (market: TestMarket): boolean => days.has(dayOf(market))
  const opened = (markets: readonly TestMarket[]): number =>
    markets.reduce((ts, one) => Math.min(ts, one.openTs), Infinity)
  const byPart = runs.map(({ run }) => run.markets.filter(isTested))
  const tested = byPart.flat()
  const from = opened(tested)
  const to = tested.reduce((ts, one) => Math.max(ts, one.closeTs), from)
  const first = Math.min(...days)
  const names = byPart.map(
    (markets) => new Set(contractsOf(markets).map(({ ticker }) => ticker))
  )
  return {
    from,
    to,
    days: days.size,
    joined: byPart.map((markets, at) =>
      (known[at]?.begins ?? 0) > first ? opened(markets) : null
    ),
    account: runSetAccount({
      parts: runs.map(({ part, run }) => ({
        rule: part.rule,
        share: part.share,
        ...(part.grows && { grows: part.grows }),
        markets: run.wanted.filter(isTested),
        fees: part.fees ?? STANDARD_FEES,
        start: startIn(run),
      })),
      from,
      to,
      settings: account,
      seed,
      basis: basisOf(
        runs.flatMap(({ run }, at) =>
          run.trades.filter(({ ticker }) => names[at]?.has(ticker))
        ),
        { from, to, isLocked: rest.locked }
      ),
    }),
  }
}

/**
 * The events whose quiet time touches a market. Null when no day speaks for the
 * whole of it. The price levels of an hour share one answer.
 */
function newsOf(
  calendar: readonly CalendarDay[]
): (market: TestMarket) => readonly KnownEvent[] | null {
  // A quiet time can begin on the day before its event.
  const all = calendar.flatMap(({ events }) => events)
  const known = new Map<string, readonly KnownEvent[] | null>()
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
 * The markets that a rule trades, with the odds from the numbers that it asks for. For a
 * ladder rule each hour of the saved levels is one. It does no harm to call this twice:
 * its own hours come back as the same objects.
 */
export function marketsFor(
  rule: Rule,
  markets: readonly TestMarket[]
): TestMarket[] {
  const numbers = numbersOf(rule)
  const contracts: MarketBars[] = []
  const hours: TestMarket[] = []
  for (const market of markets)
    if (market.kind === "ladder") hours.push(market)
    else contracts.push(market)
  return isLadder(rule)
    ? [...hours, ...ladderHours(contracts, numbers)]
    : marketsWith(
        numbers,
        contracts.filter(({ kind }) => kind === rule.market)
      )
}

/**
 * Why bars with one price every `step` seconds cannot answer a rule, in words for its
 * owner. Null when they can. It acts between two bars, or needs to know what came first in one.
 */
export function barsProblem(
  {
    market,
    entry,
    order,
    exit,
    every,
    filters: { secondsLeft },
  }: Pick<Rule, "market" | "entry" | "order" | "exit" | "every" | "filters">,
  step: number
): string | null {
  const tooFew = `This data has one price every ${step} seconds, too few for this rule.`
  const times: [words: string, seconds: number | null][] = [
    ["Its signal looks back", "seconds" in entry ? entry.seconds : null],
    ["Its orders wait", order.kind === "wait" ? order.cancelAfter : null],
    ["It sells after", exit.after],
    ["Before the close it leaves itself", exit.beforeClose],
  ]
  for (const [words, seconds] of times)
    if (seconds !== null && seconds < step)
      return `${tooFew} ${words} ${seconds} seconds.`
  // A turn is only taken up to `TURN_MS` late, so longer bars miss the turns between two ends.
  const isLong = step * 1_000 > TURN_MS
  if (every !== undefined && isLong && every % step !== 0)
    return `${tooFew} It buys every ${every} seconds.`
  // The replay asks where a bar ends before the close: never at the open. A 15-minute market, and
  // the quarter that a ladder rule trades, is open for 900 seconds, as long as the widest window.
  // A waiting order expires at the least time left, so it has to go out before that.
  const apart = every ?? step
  const least =
    order.kind === "wait" ? secondsLeft.min + 1 : Math.max(secondsLeft.min, 1)
  const first = Math.ceil(least / apart) * apart
  const mostLeft =
    market === "updown" || market === "ladder"
      ? Math.min(secondsLeft.max, 900 - step)
      : secondsLeft.max
  // A rule in turns without any turn in its window never buys with a bot either,
  // and short bars see the turn at the open, late by less than `TURN_MS`.
  if (
    first > mostLeft &&
    (every === undefined || (isLong && first <= secondsLeft.max))
  )
    return every === undefined
      ? `${tooFew} It buys only between ${secondsLeft.min} and ${secondsLeft.max} seconds before the close.`
      : `${tooFew} It buys every ${every} seconds, and between ${secondsLeft.min} and ${secondsLeft.max} seconds before the close only at the open, where no bar ends.`
  if (entry.kind === "always" && entry.side === "both" && step > COARSE)
    return `This data has one price every ${step} seconds. That does not show which of two quotes would fill first.`
  return null
}

/**
 * Why the days that the data job saved cannot answer a rule: they have one price a minute
 * (`barsOf` in packages/live/src/bars.ts) and no sizes of orders. Null when they can.
 */
export function savedDaysProblem(rule: Rule): string | null {
  return rule.entry.kind === "big_orders"
    ? "The saved days do not say how large orders were, so this rule could never trade there."
    : barsProblem(rule, 60)
}

/**
 * Why a rule cannot be tested on these markets, in words for its owner. Null when
 * it can. A rule that acts between two bars would get an answer that means nothing.
 * With an account, also why that account cannot trade the rule.
 */
export function backtestProblem(
  rule: Rule,
  all: readonly TestMarket[],
  account?: AccountSettings
): string | null {
  const parsed = parseRule(rule)
  if (!parsed.ok)
    return parsed.problems[0]?.message ?? "This is not a valid rule."
  const markets = contractsOf(marketsFor(rule, all))
  if (markets.length === 0)
    return isLadder(rule) && all.some(({ kind }) => kind === "above")
      ? "This data does not say yet which levels of an hour this rule looks at. The data job adds that by itself."
      : "There is no data for this kind of market."
  if (oddsUsed(rule) !== null && !markets.some(hasOwnOdds))
    return "This rule needs ktrader's own odds, and this data comes without them."
  if (account) {
    const unfit = accountProblem(account)
    if (unfit !== null) return unfit
    if (account.money.sizing.kind === "kelly" && !markets.some(hasOwnOdds))
      return "Sizing by the edge needs ktrader's own odds, and this data comes without them. Choose another size for the trades."
  }

  const { entry, order } = rule
  const unanswered = barsProblem(
    rule,
    markets.reduce((ms, one) => Math.max(ms, one.stepMs), 0) / 1_000
  )
  if (unanswered !== null) return unanswered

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
function halfway(markets: readonly TestMarket[]): number {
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
