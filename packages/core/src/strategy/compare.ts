/**
 * Whether a bot makes with a strategy what its test says it should.
 *
 * Both sides are averages for one contract, and both can be off. A bot is only said to be
 * behind or ahead when the two lie further apart than both margins together allow.
 */
import type { BacktestStats, BacktestTrade } from "../backtest"
import { paidFor } from "../market"
import type { Side } from "../market"
import { mergeTallies, openedQty, tradeOf } from "../records/bot-trades"
import type { BotTrade, TradeTally } from "../records/bot-trades"
import type { LedgerTrade } from "../records/run-ledger"
import type { Rule } from "../rule"
import { parseRule } from "../rules/schema"
import {
  type DayTally,
  joinDays,
  summarize,
  summarizeDays,
  tallyDays,
} from "../sim/stats"
import type { Micros, Qty } from "../units"
import { bodyHash } from "./catalog"

/** With fewer trades or days than this on either side, the averages say nothing yet. */
export const COMPARE_TRADES = 30
export const COMPARE_DAYS = 5

export type Comparison =
  /** There is no test with a trade. */
  | { kind: "no_test" }
  /** No bot trade with a known result yet. */
  | { kind: "no_trades" }
  /** One of the two is too short to compare. */
  | { kind: "too_few"; side: "live" | "test"; trades: number; days: number }
  | {
      kind: "behind" | "in_line" | "ahead"
      /** What the bot makes on one contract above its test, in price units. Below zero when it makes less. */
      difference: number
      /** How far that difference can be off, with 95% certainty. */
      margin: number
    }

export type Average = Pick<BacktestStats, "trades" | "days" | "net" | "margin">

const isShort = ({ trades, days }: Average): boolean =>
  trades < COMPARE_TRADES || days < COMPARE_DAYS

export function compareWithTest(
  live: Average | null,
  test: Average | null
): Comparison {
  if (test === null || test.trades === 0) return { kind: "no_test" }
  if (live === null || live.trades === 0) return { kind: "no_trades" }
  for (const [side, one] of [
    ["live", live],
    ["test", test],
  ] as const)
    if (isShort(one))
      return { kind: "too_few", side, trades: one.trades, days: one.days }
  const difference = live.net - test.net
  // The errors of two separate averages add up as squares.
  const margin = Math.hypot(live.margin, test.margin)
  return {
    kind:
      Math.abs(difference) <= margin
        ? "in_line"
        : difference < 0
          ? "behind"
          : "ahead",
    difference,
    margin,
  }
}

/** What a bot made with one strategy on one series, day by day, and the test there. */
export interface Compared {
  /** `liveDays` of its trades there. */
  days: readonly DayTally[]
  test: Average | null
}

export interface Together {
  /** What the bot makes on a contract over all of them. Null without a trade that a test stands beside. */
  live: BacktestStats | null
  /** What the tests made of the same mix: each counts by as many contracts as the bot bought there. */
  test: Average | null
  /** What the bot would have made with those contracts at the averages of the tests. */
  promised: Micros
  comparison: Comparison
}

/**
 * One answer for several strategies or coins: for an asset class, for example. Trades
 * without a test beside them are left out, or the two sides would be about different markets.
 *
 * Coins rise and fall together, so the trades of a day on all of them are one observation,
 * and the errors of the tests are added up as they are and not as squares. A verdict over
 * seven coins is not surer than that.
 */
export function compareTogether(parts: readonly Compared[]): Together {
  const both = parts.flatMap(({ days, test }) =>
    days.length > 0 && test !== null && test.trades > 0 ? [{ days, test }] : []
  )
  if (both.length === 0) {
    const isTested = parts.some(({ test }) => test !== null && test.trades > 0)
    return {
      ...{ live: null, test: null, promised: 0 },
      comparison: { kind: isTested ? "no_trades" : "no_test" },
    }
  }
  const live = summarizeDays(
    both.reduce<DayTally[]>((all, { days }) => joinDays(all, days), [])
  )
  const bought = both.map(({ days, test }) => ({
    test,
    qty: days.reduce((sum, day) => sum + day.qty, 0),
  }))
  const qty = bought.reduce((sum, one) => sum + one.qty, 0)
  const mixed = (of: (test: Average) => number): number =>
    bought.reduce((sum, one) => sum + one.qty * of(one.test), 0) / qty
  const test: Average = {
    trades: both.reduce((sum, one) => sum + one.test.trades, 0),
    // The tests cover the same nights, so their days are not added up.
    days: Math.max(...both.map((one) => one.test.days)),
    net: mixed(({ net }) => net),
    margin: mixed(({ margin }) => margin),
  }
  return {
    ...{ live, test, promised: Math.round(test.net * qty) },
    comparison: compareWithTest(live, test),
  }
}

/**
 * The trade of a market in the shape of a tested one. What a sale or the other side brought is in
 * `pnl`. Which side was first is not in a tally, so with purchases on both `entryPrice` is the
 * average of them all.
 *
 * @param qty The contracts that it counts.
 */
const asTested = (trade: BotTrade, traded: Qty, qty: Qty): BacktestTrade[] => {
  const { ticker, ts, fees, pnl, result, side, price } = trade
  if (pnl === null || result === null || traded === 0) return []
  // Of a trade on both sides the one that won is shown, and YES where neither did.
  const shown: Side = side !== "both" ? side : result === "no" ? "no" : "yes"
  const isSold = qty < traded
  return [
    {
      ticker,
      side: shown,
      entryTs: ts,
      entryPrice: price,
      exitTs: ts,
      exitPrice: isSold
        ? trade.paid / trade.qty + (pnl + fees) / qty
        : paidFor(shown, result),
      exit: "result",
      qty,
      fees,
      pnl,
      waited: false,
    },
  ]
}

/** A bot's trades with a result, in the shape of tested ones, the first one first. `qtyOf` says how many contracts each counts. */
const settledTrades = (
  tallies: readonly TradeTally[],
  qtyOf: (trade: BotTrade) => Qty
): BacktestTrade[] =>
  mergeTallies(tallies)
    .flatMap((tally) => {
      const trade = tradeOf(tally)
      return asTested(trade, tally.yesQty + tally.noQty, qtyOf(trade))
    })
    .sort((a, b) => a.entryTs - b.entryTs)

/**
 * The same with the contracts that a replay counts (`openedQty`). YES is set off against NO
 * within an account and never between two: a bot that holds YES and another that holds NO
 * have two contracts.
 */
function replayedTrades<T extends TradeTally>(
  tallies: readonly T[],
  accountOf: (tally: T) => string
): BacktestTrade[] {
  const accounts = new Map<string, T[]>()
  for (const tally of tallies) {
    const account = accountOf(tally)
    const own = accounts.get(account)
    if (own) own.push(tally)
    else accounts.set(account, [tally])
  }
  const opened = new Map<string, Qty>()
  for (const own of accounts.values())
    for (const tally of mergeTallies(own)) {
      const { ticker, yesQty, noQty } = tally
      const qty = openedQty(yesQty, noQty, tradeOf(tally).qty)
      opened.set(ticker, (opened.get(ticker) ?? 0) + qty)
    }
  return settledTrades(tallies, ({ ticker }) => opened.get(ticker) ?? 0)
}

const ONE_ACCOUNT = (): string => ""

/**
 * The same numbers for a bot's trades as for a test. Trades without a result are left out.
 *
 * @param accountOf Whose trade it is. Left out, all are of one account.
 */
export const liveStats = <T extends TradeTally>(
  tallies: readonly T[],
  accountOf: (tally: T) => string = ONE_ACCOUNT
): BacktestStats => summarize(replayedTrades(tallies, accountOf))

/** The same trades day by day, by the New York day of their last fill: what `recentEdges` in `recent.ts` takes. */
export const liveDays = <T extends TradeTally>(
  tallies: readonly T[],
  accountOf: (tally: T) => string = ONE_ACCOUNT
): DayTally[] => tallyDays(replayedTrades(tallies, accountOf))

/**
 * Those days with every contract that was bought, as `tradeOf` counts them: for what the
 * contracts cost (`returnsOf` in `../records/returns.ts`). To hold an average for one contract
 * against a test, take `liveDays`.
 */
export const boughtDays = (tallies: readonly TradeTally[]): DayTally[] =>
  tallyDays(settledTrades(tallies, ({ qty }) => qty))

/**
 * The trades of a ledger that are over in the shape of tested ones, the first one first. What was
 * sold early counts with the price of the sale.
 *
 * A rule that gets out by buying the other side has two trades in a ledger, one for each side. A
 * replay has one, with the contracts of `openedQty`, and so it is here. `entryPrice` is then the
 * average of both sides, as it is for a tally.
 *
 * @param strategyOf Only trades of the same strategy are set off against each other.
 */
export function replayedLedger(
  trades: readonly LedgerTrade[],
  strategyOf: (trade: LedgerTrade) => string | null = ({ leg }) => leg
): BacktestTrade[] {
  const markets = new Map<string, Over[]>()
  for (const trade of trades) {
    if (trade.pnl === null) continue
    const name = `${strategyOf(trade) ?? ""} ${trade.ticker}`
    const one = { ...trade, pnl: trade.pnl }
    const group = markets.get(name)
    if (group) group.push(one)
    else markets.set(name, [one])
  }
  return [...markets.values()]
    .flatMap(asTestedTrades)
    .sort((a, b) => a.entryTs - b.entryTs)
}

/** The same numbers for the trades of a ledger that are over. */
export const ledgerStats = (
  ...ledger: Parameters<typeof replayedLedger>
): BacktestStats => summarize(replayedLedger(...ledger))

/** A trade of a ledger that is over. */
type Over = LedgerTrade & { pnl: Micros }

/** What one strategy did on one market: one trade where a side was set off against the other, and else each as it is. */
function asTestedTrades(group: readonly Over[]): BacktestTrade[] {
  const sum = (of: (trade: Over) => number): number =>
    group.reduce((total, trade) => total + of(trade), 0)
  // Selling NO is buying YES, and the other way round.
  const taken = (of: Side): Qty =>
    sum(({ side, bought, sold }) =>
      side === of ? bought.qty : (sold?.qty ?? 0)
    )
  const bought = sum((trade) => trade.bought.qty)
  const qty = openedQty(taken("yes"), taken("no"), bought)
  const [first] = group
  // Nothing was set off. So it is too wherever all of them bought the same side.
  if (!first || qty === bought) return group.map(asTestedTrade)
  const [fees, pnl] = [sum((trade) => trade.fees), sum((trade) => trade.pnl)]
  const entryPrice = sum((trade) => trade.bought.value) / bought
  const ends = group.map(asTestedTrade)
  return [
    {
      ticker: first.ticker,
      side: first.result === "no" ? "no" : "yes",
      entryTs: Math.min(...ends.map(({ entryTs }) => entryTs)),
      entryPrice,
      exitTs: Math.max(...ends.map(({ exitTs }) => exitTs)),
      exitPrice: entryPrice + (pnl + fees) / qty,
      exit: "result",
      ...{ qty, fees, pnl, waited: false },
    },
  ]
}

const asTestedTrade = ({
  ticker,
  side,
  bought,
  sold,
  payout,
  closeTs,
  fees,
  pnl,
}: Over): BacktestTrade => ({
  ticker,
  side,
  entryTs: bought.fromTs,
  entryPrice: bought.price,
  exitTs: closeTs ?? sold?.toTs ?? bought.toTs,
  exitPrice: ((sold?.value ?? 0) + (payout ?? 0)) / bought.qty,
  exit: "result",
  qty: bought.qty,
  fees,
  pnl,
  waited: false,
})

/** A strategy of a run, and the account that traded it: `legRuns` in `run-legs.ts` names both. */
export interface AccountRun {
  id: string
  rule: Rule
  account: string
}

/** The account behind each tally of these runs. */
export function accountsOf(
  runs: readonly AccountRun[]
): (tally: { runId: string }) => string {
  const accounts = new Map(runs.map(({ id, account }) => [id, account]))
  return ({ runId }) => accounts.get(runId) ?? runId
}

/** The fills of every rule that the runs traded, by its `bodyHash`. Runs whose rule cannot be read are left out. */
export function talliesByStrategy<T extends TradeTally & { runId: string }>(
  runs: readonly { id: string; rule: Rule }[],
  tallies: readonly T[]
): Map<string, T[]> {
  const hashes = new Map(
    runs.flatMap(({ id, rule }) =>
      parseRule(rule).ok ? [[id, bodyHash(rule)] as const] : []
    )
  )
  const groups = new Map<string, T[]>()
  for (const tally of tallies) {
    const hash = hashes.get(tally.runId)
    if (hash === undefined) continue
    // Pushed, as everywhere a long record is grouped: a copy of the group for each line costs its square.
    const group = groups.get(hash)
    if (group) group.push(tally)
    else groups.set(hash, [tally])
  }
  return groups
}

/** What a bot did in one part of the markets that a strategy trades: the contracts of one coin, for example. */
export interface LivePart {
  /** `liveStats` of its trades there. */
  each: BacktestStats
  /** The markets it traded there, those without a result included. */
  markets: number
  /** `liveDays` of its trades there. */
  days: DayTally[]
}

/**
 * What each rule that the runs traded did, by its `bodyHash`, for every part of its markets
 * by itself, so that the trades on one coin are held against the test on that coin. `partOf` names the part that a
 * ticker belongs to. A part without a fill is not in the answer. The runs may be those of
 * several bots: what two of them trade on one market is one trade, with the contracts of both.
 */
export function liveByPart(
  runs: readonly AccountRun[],
  tallies: readonly (TradeTally & { runId: string })[],
  partOf: (ticker: string) => string
): Map<string, Map<string, LivePart>> {
  const accountOf = accountsOf(runs)
  return new Map(
    Array.from(talliesByStrategy(runs, tallies), ([hash, group]) => {
      const parts = new Map<string, typeof group>()
      for (const tally of group) {
        const part = partOf(tally.ticker)
        const fills = parts.get(part)
        if (fills) fills.push(tally)
        else parts.set(part, [tally])
      }
      return [
        hash,
        new Map(
          Array.from(parts, ([part, fills]): [string, LivePart] => [
            part,
            {
              each: liveStats(fills, accountOf),
              markets: mergeTallies(fills).length,
              days: liveDays(fills, accountOf),
            },
          ])
        ),
      ]
    })
  )
}
