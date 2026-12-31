/**
 * How the bot's trades turned out: wins and losses, what they brought, and what
 * was paid for them.
 *
 * One trade is one contract market, however many orders and fills went into it:
 * the market has one result, so it is won or lost once. A trade counts once its
 * result is known. Profit is after fees everywhere.
 */
import { paidFor } from "../market"
import type { Ending, Side } from "../market"
import { CENT, PRICE_ONE } from "../units"
import type { Micros, Price, Qty } from "../units"

/** The fills of one market, added up. */
export interface TradeTally {
  ticker: string
  /** The time of the last fill. */
  ts: number
  /** Null while it is not known. */
  result: Ending | null
  /** Contracts of YES that were bought, and price times contracts. */
  yesQty: Qty
  yesValue: Micros
  /** Contracts of YES that were sold, which is the same as buying NO, and the YES price times contracts. */
  noQty: Qty
  noValue: Micros
  fees: Micros
  /**
   * The part of the four sums above that only closed what was held: the sale at a target or
   * a stop. It is in the money, but it is no contract that was bought. Missing when nothing
   * was sold, and where nobody asked for it.
   */
  closed?: BoughtAndSold
}

/** Contracts and money on both sides of the book. */
export type BoughtAndSold = Pick<
  TradeTally,
  "yesQty" | "yesValue" | "noQty" | "noValue"
>

/** Two of them as one, and undefined where neither is there. */
export const joinClosed = (
  a: BoughtAndSold | undefined,
  b: BoughtAndSold | undefined
): BoughtAndSold | undefined =>
  a && b
    ? {
        yesQty: a.yesQty + b.yesQty,
        yesValue: a.yesValue + b.yesValue,
        noQty: a.noQty + b.noQty,
        noValue: a.noValue + b.noValue,
      }
    : (a ?? b)

export interface BotTrade {
  ticker: string
  ts: number
  side: Side | "both"
  qty: Qty
  /** What the contracts cost, without fees. */
  paid: Micros
  /**
   * What the contracts that opened it cost. A sale at a target or a stop buys the other
   * side, which `paid` counts too. Missing when nothing was sold.
   */
  bought?: Micros
  /** What one contract cost on average, in price units. */
  price: Price
  fees: Micros
  result: Ending | null
  /** Null while the result is not known. */
  pnl: Micros | null
}

/** The trades of a group: all with one side, or all in one range of prices. */
export interface TradeGroup {
  settled: number
  wins: number
  /** From 0 to 1. Null without a settled trade. */
  winRate: number | null
  paid: Micros
  net: Micros
}

/** What was paid for one contract: below 40 cents, from 40 to 60, and above 60. */
export type PriceRange = "low" | "middle" | "high"

export interface TradeStats extends TradeGroup {
  losses: number
  /** Trades that ended with exactly nothing won or lost. */
  even: number
  /** From 0 to 1. Null without a settled trade. */
  lossRate: number | null
  /** Trades whose result is not known yet. They are in no other number here. */
  waiting: number
  /** The share of trades that has to win for wins and losses of this size to cancel out. Null until there is one of each. */
  neededWinRate: number | null
  fees: Micros
  /** Profit as a share of everything paid. */
  returnOnPaid: number | null
  /** What an average win brought and an average loss cost, both as amounts above zero. */
  averageWin: Micros | null
  averageLoss: Micros | null
  /** Everything the wins brought. The losses are not taken off. */
  won: Micros
  /**
   * Dollars won for each dollar lost. Null until something was won or lost.
   *
   * Without a loss (`losses` is 0) it is an estimate, and a page says so: it counts one
   * loss of what an average trade cost with its fees, which is all a losing trade loses.
   * The ratio itself has no end then.
   */
  profitFactor: number | null
  best: BotTrade | null
  worst: BotTrade | null
  averagePaid: Micros | null
  largestPaid: Micros | null
  /** The wins or the losses in a row that the newest trade is part of. */
  streak: { kind: "win" | "loss"; count: number } | null
  longestWins: number
  longestLosses: number
  bySide: Record<BotTrade["side"], TradeGroup>
  byPrice: Record<PriceRange, TradeGroup>
}

const costOf = ({ yesValue, noQty, noValue }: BoughtAndSold): Micros =>
  yesValue + noQty * PRICE_ONE - noValue

/**
 * One trade from its fills. Contracts of both sides are no special case: of each
 * pair the two together pay a dollar, whatever the result, and so the sums come out
 * the same as when the exchange sets the two off against each other.
 */
export function tradeOf(tally: TradeTally): BotTrade {
  const { ticker, ts, result, yesQty, noQty, fees } = tally
  const { closed } = tally
  const qty = yesQty + noQty
  const paid = costOf(tally)
  const payout =
    result === null
      ? null
      : yesQty * paidFor("yes", result) + noQty * paidFor("no", result)
  return {
    ticker,
    ts,
    side: noQty === 0 ? "yes" : yesQty === 0 ? "no" : "both",
    qty,
    paid,
    price: qty === 0 ? 0 : Math.round(paid / qty),
    // A sale of all of it closed what another run held, and so it stands for itself.
    ...(closed &&
      closed.yesQty + closed.noQty < qty && { bought: paid - costOf(closed) }),
    fees,
    result,
    pnl: payout === null ? null : payout - paid - fees,
  }
}

/** Tallies of the same market as one, for a market that more than one run traded. */
export function mergeTallies(tallies: readonly TradeTally[]): TradeTally[] {
  const merged = new Map<string, TradeTally>()
  for (const tally of tallies) {
    const known = merged.get(tally.ticker)
    const closed = joinClosed(known?.closed, tally.closed)
    merged.set(
      tally.ticker,
      known
        ? {
            ticker: tally.ticker,
            ts: Math.max(known.ts, tally.ts),
            result: known.result ?? tally.result,
            yesQty: known.yesQty + tally.yesQty,
            yesValue: known.yesValue + tally.yesValue,
            noQty: known.noQty + tally.noQty,
            noValue: known.noValue + tally.noValue,
            fees: known.fees + tally.fees,
            ...(closed && { closed }),
          }
        : tally
    )
  }
  return [...merged.values()]
}

type Settled = BotTrade & { pnl: Micros }

const sum = (values: readonly number[]): number =>
  values.reduce((total, value) => total + value, 0)

const share = (part: number, whole: number): number | null =>
  whole === 0 ? null : part / whole

const average = (values: readonly Micros[]): Micros | null =>
  values.length === 0 ? null : Math.round(sum(values) / values.length)

function factorOf(
  settled: readonly Settled[],
  won: Micros,
  lost: Micros
): number | null {
  if (lost > 0 || won === 0) return share(won, lost)
  const stake = average(
    settled.map(({ bought, paid, fees }) => (bought ?? paid) + fees)
  )
  return share(won, stake ?? 0)
}

function groupOf(trades: readonly Settled[]): TradeGroup {
  const wins = trades.filter(({ pnl }) => pnl > 0).length
  return {
    settled: trades.length,
    wins,
    winRate: share(wins, trades.length),
    paid: sum(trades.map(({ paid }) => paid)),
    net: sum(trades.map(({ pnl }) => pnl)),
  }
}

const rangeOf = ({ price }: BotTrade): PriceRange =>
  price < 40 * CENT ? "low" : price <= 60 * CENT ? "middle" : "high"

export function tradeStats(trades: readonly BotTrade[]): TradeStats {
  const settled = trades
    .filter((trade): trade is Settled => trade.pnl !== null)
    .sort((a, b) => a.ts - b.ts)
  const all = groupOf(settled)
  const won = settled.flatMap(({ pnl }) => (pnl > 0 ? [pnl] : []))
  const lost = settled.flatMap(({ pnl }) => (pnl < 0 ? [-pnl] : []))
  const averageWin = average(won)
  const averageLoss = average(lost)

  type Streak = NonNullable<TradeStats["streak"]>
  let streak = null as Streak | null
  const longest = { win: 0, loss: 0 }
  for (const { pnl } of settled) {
    if (pnl === 0) {
      streak = null
      continue
    }
    const kind: Streak["kind"] = pnl > 0 ? "win" : "loss"
    streak = { kind, count: streak?.kind === kind ? streak.count + 1 : 1 }
    longest[kind] = Math.max(longest[kind], streak.count)
  }

  const byPnl = [...settled].sort((a, b) => b.pnl - a.pnl)
  const paid = settled.map((trade) => trade.paid)
  const ofSide = (side: BotTrade["side"]): TradeGroup =>
    groupOf(settled.filter((trade) => trade.side === side))
  const ofRange = (range: PriceRange): TradeGroup =>
    groupOf(settled.filter((trade) => rangeOf(trade) === range))
  return {
    ...all,
    losses: lost.length,
    even: settled.length - won.length - lost.length,
    lossRate: share(lost.length, settled.length),
    waiting: trades.length - settled.length,
    neededWinRate:
      averageWin === null || averageLoss === null
        ? null
        : averageLoss / (averageWin + averageLoss),
    fees: sum(settled.map(({ fees }) => fees)),
    returnOnPaid: share(all.net, all.paid),
    averageWin,
    averageLoss,
    won: sum(won),
    profitFactor: factorOf(settled, sum(won), sum(lost)),
    best: byPnl.at(0) ?? null,
    worst: byPnl.at(-1) ?? null,
    averagePaid: average(paid),
    largestPaid: paid.length === 0 ? null : Math.max(...paid),
    streak,
    longestWins: longest.win,
    longestLosses: longest.loss,
    bySide: { yes: ofSide("yes"), no: ofSide("no"), both: ofSide("both") },
    byPrice: {
      low: ofRange("low"),
      middle: ofRange("middle"),
      high: ofRange("high"),
    },
  }
}

/** What became of the orders of one or more runs. */
export interface OrderTally {
  sent: number
  /** Filled to the last contract, only in part, and not at all. */
  filled: number
  partly: number
  unfilled: number
  /** Still waiting for their end. */
  open: number
  qty: Qty
  filledQty: Qty
}

export interface OrderStats extends OrderTally {
  /** The share of the contracts asked for that were bought. Null without an order. */
  fillRate: number | null
}

export function orderStats(tallies: readonly OrderTally[]): OrderStats {
  const total = (key: keyof OrderTally): number =>
    sum(tallies.map((tally) => tally[key]))
  const qty = total("qty")
  const filledQty = total("filledQty")
  return {
    sent: total("sent"),
    filled: total("filled"),
    partly: total("partly"),
    unfilled: total("unfilled"),
    open: total("open"),
    qty,
    filledQty,
    fillRate: share(filledQty, qty),
  }
}
