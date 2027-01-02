/**
 * The look at what a bot traded in some days: whether its orders paid what it saw, what the
 * contracts were worth three minutes later, what they made, and how likely luck alone does
 * as well. `bot-pairs.ts` holds two bots side by side.
 *
 * It only tells. `docs/bot.md`, "A look at some days", says how to read it.
 *
 * Everything belongs to the moment at which its contract closes. Averages are for one
 * contract and weighted by contracts. A New York day is one observation, as everywhere
 * (`learning/margins.ts`): the trades of a day share their luck.
 */
import type { PriceAfter, SignalCost, SignalEntry, SignalLine } from "../bot"
import { isSaleSignal, signalCosts } from "../bot"
import { eventOf, growthOf, worthByResult } from "../capture/growth"
import type { Growth } from "../capture/growth"
import { marginOf, tradingDay } from "../learning/margins"
import type { Weighed } from "../learning/margins"
import type { Random } from "../math/random"
import { ledgerStats } from "../strategy/compare"
import { CENT, PRICE_ONE } from "../units"
import type { Micros, Qty } from "../units"
import { luckOf } from "./luck"
import type { LedgerTrade } from "./run-ledger"

const DAY = 86_400_000
/** From this price on a side is a favorite: where `learned-odds@12` and its kin begin to buy. */
export const FAVORITE_FROM = 70 * CENT
const THROWS = 9_999

/** A run of the bot, with what it did in the days of the look or longer. */
export interface LookedRun {
  /** From when to when it traded. */
  fromTs: number
  toTs: number
  legs: readonly {
    id: string | null
    /** `bodyHash` of its rule. */
    hash: string
    trades: (series: string) => boolean
  }[]
  /** Its ledger (`runLedger`). */
  trades: readonly LedgerTrade[]
  /** The lines of the signal log about it. */
  signals: readonly SignalEntry[]
}

/** An average for one contract, in price units, with how far it can be off with 95% certainty. */
export interface LookAverage {
  average: number
  /** Null while nobody can say: all of it closed on one day, or next to all of its contracts did. */
  margin: number | null
  /** The orders, trades or pairs in it. */
  count: number
  /** The moments at which they closed, and the New York days. */
  moments: number
  days: number
}

export interface LookPart {
  /** Orders that went out, and those that bought something. */
  orders: number
  filled: number
  contracts: Qty
  /** The price paid minus the best offer at the signal. Null when nothing filled, or nobody had offered. */
  overSeen: LookAverage | null
  /** The price three minutes later minus what a contract cost with its fee. Null where the series waits for a test. */
  gain3m: LookAverage | null
  /** The same without the orders whose price rests on a quote with an empty side (`empty_side_filled_in`). */
  gain3mBothSides: LookAverage | null
  /** Where that price comes from, for each order that bought something on an open series. */
  priceAfter: Record<PriceAfter, number>
  /** Orders that bought something on a series that waits for a test. They are in no other number about the price afterwards. */
  waiting: number
  /** What the trades that are over made for one contract after fees. The margin knows that a favorite has its loss still ahead (`summarizeDays`). */
  made: { average: number; margin: number; trades: number; days: number } | null
  pnl: Micros
}

export interface LookDay {
  /** A day in UTC, by the close of the contracts. */
  day: string
  signals: number
  orders: number
  filled: number
  /** Signals that the limits refused. */
  refused: number
}

export interface BotLook {
  /** How long the bot traded in the span, in days. Growth is for a day of this, and for one whole day at least. */
  daysOn: number
  growth: Growth
  /** See `luckOf`. Null without a result whose stake is known. */
  luck: number | null
  /** Trades that wait for their result. They are in no growth, no luck and no profit. */
  open: number
  all: LookPart
  /** What cost `FAVORITE_FROM` or more. An order that bought nothing counts by its limit. */
  favorites: LookPart
  strategies: (LookPart & { hash: string })[]
  days: LookDay[]
  /** Of what orders took at once: the contracts, and how many of them the book had on offer at the signal up to the limit of the order. Null where no such order had a book beside it. */
  book: { taken: Qty; onOffer: Qty } | null
}

type Signal = Extract<SignalLine, { kind: "signal" }>

interface Order {
  hash: string
  line: Signal & { order: NonNullable<Signal["order"]> }
  cost: SignalCost
  /** Contracts that it took at once, so not as an order that waited. */
  taken: Qty
}

interface Trade {
  hash: string
  trade: LedgerTrade
  /** `closesOf`. */
  closeTs: number
}

export interface LookSpan {
  /** Contracts that close from here on and before `toTs`. */
  fromTs: number
  toTs: number
}

/** In place of the hash of a strategy that the run does not name. */
export const UNKNOWN = "unknown"
const hashOf = ({ legs }: LookedRun, leg: string | null): string =>
  legs.find(({ id }) => id === leg)?.hash ?? UNKNOWN

/**
 * When the contract of a trade closes. A trade whose signal is missing does not say so itself:
 * what settles on the same number closes with it, and without such a one its last fill counts.
 */
export function closesOf(
  runs: readonly Pick<LookedRun, "trades" | "signals">[]
): (trade: LedgerTrade) => number {
  const closes = new Map<string, number>()
  for (const { trades, signals } of runs) {
    for (const { line } of signals)
      if (line.kind === "signal") closes.set(eventOf(line.ticker), line.closeTs)
    for (const { ticker, closeTs } of trades)
      if (closeTs !== null) closes.set(eventOf(ticker), closeTs)
  }
  return ({ ticker, closeTs, bought }) =>
    closeTs ?? closes.get(eventOf(ticker)) ?? bought.toTs
}

/** An average by contracts. What closed on the same New York day is one observation. */
export function averageOf(
  values: readonly { closeTs: number; value: number; qty: number }[]
): LookAverage | null {
  const qty = values.reduce((sum, one) => sum + one.qty, 0)
  if (qty <= 0) return null
  const average =
    values.reduce((sum, { value, qty: of }) => sum + value * of, 0) / qty
  const days = new Map<string, Weighed>()
  for (const { closeTs, value, qty: of } of values) {
    const day = tradingDay(closeTs)
    const { weight, off } = days.get(day) ?? { weight: 0, off: 0 }
    days.set(day, { weight: weight + of, off: off + (value - average) * of })
  }
  return {
    average,
    margin: marginOf([...days.values()]),
    count: values.length,
    moments: new Set(values.map(({ closeTs }) => closeTs)).size,
    days: days.size,
  }
}

const PRICES_AFTER: Record<PriceAfter, number> = {
  both_sides: 0,
  empty_side_filled_in: 0,
  empty_side_left_out: 0,
  market_closed: 0,
  not_seen: 0,
}

function partOf(
  orders: readonly Order[],
  trades: readonly Trade[],
  isOpenSeries: (ticker: string) => boolean
): LookPart {
  const bought = orders.filter(({ cost }) => cost.filledQty > 0)
  const open = bought.filter(({ cost }) => isOpenSeries(cost.ticker))
  const valued =
    (valueOf: (cost: SignalCost) => number | null) =>
    ({ line, cost }: Order) => {
      const value = valueOf(cost)
      return value === null
        ? []
        : [{ closeTs: line.closeTs, value, qty: cost.filledQty }]
    }
  const priceAfter = { ...PRICES_AFTER }
  for (const { cost } of open) priceAfter[cost.after3m]++
  const over = trades.flatMap(({ trade }) => (trade.pnl === null ? [] : trade))
  // The leg of a run is no name across runs, and two rules are never set off against each other.
  const hashes = new Map(trades.map(({ hash, trade }) => [trade, hash]))
  const stats =
    over.length === 0
      ? null
      : ledgerStats(over, (trade) => hashes.get(trade) ?? null)
  return {
    orders: orders.length,
    filled: bought.length,
    contracts: bought.reduce((sum, { cost }) => sum + cost.filledQty, 0),
    overSeen: averageOf(
      bought.flatMap(
        valued(({ paid, quoted }) =>
          paid === null || quoted === null ? null : paid - quoted
        )
      )
    ),
    gain3m: averageOf(open.flatMap(valued(({ gain3m }) => gain3m))),
    gain3mBothSides: averageOf(
      open.flatMap(
        valued(({ after3m, gain3m }) =>
          after3m === "both_sides" ? gain3m : null
        )
      )
    ),
    priceAfter,
    waiting: bought.length - open.length,
    made: stats && {
      average: stats.net,
      margin: stats.margin,
      trades: stats.trades,
      days: stats.days,
    },
    pnl: over.reduce((sum, { pnl }) => sum + (pnl ?? 0), 0),
  }
}

/** What the book of a signal had on offer for its side, up to the limit of its order. Null without a book. */
function onOffer({ side, book, order }: Order["line"]): Qty | null {
  if (book === null) return null
  // Whoever buys NO takes the bids for YES.
  const levels = (side === "yes" ? book.asks : book.bids).filter(([price]) =>
    side === "yes" ? price <= order.price : price >= order.price
  )
  return levels.reduce((sum, [, qty]) => sum + qty, 0)
}

const favorite = (price: number): boolean => price >= FAVORITE_FROM
const limitOf = ({ side, order: { price } }: Order["line"]): number =>
  side === "yes" ? price : PRICE_ONE - price

/** Everything that the runs did on contracts of the span. The sale that a rule leaves at its target has a signal too, and is no purchase: it is in no number here. */
export function readRuns(
  runs: readonly LookedRun[],
  { fromTs, toTs }: LookSpan
): { signals: Signal[]; orders: Order[]; trades: Trade[] } {
  const isIn = (ts: number): boolean => ts >= fromTs && ts < toTs
  const [signals, orders, trades]: [Signal[], Order[], Trade[]] = [[], [], []]
  const closeOf = closesOf(runs)
  for (const run of runs) {
    const taken = new Map<number, Qty>()
    for (const { line } of run.signals)
      if (line.kind === "fill" && !line.maker)
        taken.set(line.signal, (taken.get(line.signal) ?? 0) + line.qty)
    const costs = new Map(signalCosts(run.signals).map((one) => [one.seq, one]))
    for (const { seq, line } of run.signals) {
      if (line.kind !== "signal" || !isIn(line.closeTs)) continue
      if (isSaleSignal(line)) continue
      signals.push(line)
      const { order, leg = null } = line
      const cost = costs.get(seq)
      if (order && cost)
        orders.push({
          hash: hashOf(run, leg),
          line: { ...line, order },
          cost,
          taken: taken.get(seq) ?? 0,
        })
    }
    for (const trade of run.trades) {
      const closeTs = closeOf(trade)
      if (isIn(closeTs))
        trades.push({ hash: hashOf(run, trade.leg), trade, closeTs })
    }
  }
  return { signals, orders, trades }
}

const dayOf = (ts: number): string => new Date(ts).toISOString().slice(0, 10)

function daysOf(signals: readonly Signal[], orders: readonly Order[]) {
  const days = new Map<string, LookDay>()
  const at = (ts: number): LookDay => {
    const day = dayOf(ts)
    const known = days.get(day) ?? {
      ...{ day, signals: 0, orders: 0, filled: 0, refused: 0 },
    }
    days.set(day, known)
    return known
  }
  for (const { closeTs, order } of signals) {
    const one = at(closeTs)
    one.signals++
    if (order) one.orders++
    else one.refused++
  }
  for (const { line, cost } of orders)
    if (cost.filledQty > 0) at(line.closeTs).filled++
  return [...days.values()].sort((a, b) => (a.day < b.day ? -1 : 1))
}

/** The time that the runs traded inside the span, in days. */
const daysOnOf = (
  runs: readonly LookedRun[],
  { fromTs, toTs }: LookSpan
): number =>
  runs.reduce(
    (sum, run) =>
      sum +
      Math.max(0, Math.min(run.toTs, toTs) - Math.max(run.fromTs, fromTs)),
    0
  ) / DAY

/**
 * @param isOpenSeries Whether the price some minutes after a signal on this ticker may be told. It may not while a test of the series has to stay fair.
 * @param random Seeded, so that the same days give the same answer.
 */
export function lookAt(
  runs: readonly LookedRun[],
  span: LookSpan,
  isOpenSeries: (ticker: string) => boolean,
  random: Pick<Random, "uniform">
): BotLook {
  const { signals, orders, trades } = readRuns(runs, span)
  const daysOn = daysOnOf(runs, span)

  const inSpan = new Set(trades.map(({ trade }) => trade))
  const grownRuns = runs.map((run) => ({
    signals: run.signals,
    trades: run.trades.filter((trade) => inSpan.has(trade)),
    legName: (leg: string | null) => hashOf(run, leg),
  }))
  const whole: Growth = growthOf(grownRuns)
  const worth = worthByResult(grownRuns)
  // A bot that ran for two hours has not shown what a day of it brings.
  const log = whole.log === null ? null : whole.log / Math.max(1, daysOn)

  const middles = new Map<string, number>()
  for (const { line } of orders) {
    const { ticker, side, quote } = line
    if (quote.bid === null || quote.ask === null) continue
    const yes = (quote.bid + quote.ask) / 2
    const price = side === "yes" ? yes : PRICE_ONE - yes
    const name = `${ticker} ${side}`
    middles.set(name, Math.max(middles.get(name) ?? 0, price))
  }
  const thrown = trades.flatMap(({ trade, closeTs }) => {
    const { ticker, side, bought, sold, fees, pnl } = trade
    const result = eventOf(ticker)
    const before = worth.get(result) ?? null
    if (pnl === null || before === null || before <= 0) return []
    const middle = middles.get(`${ticker} ${side}`) ?? 0
    return [
      {
        ...{ ticker, result, side, qty: bought.qty, worth: before },
        ...{ fromTs: bought.fromTs, closeTs },
        cost: bought.value + fees,
        sold: sold && {
          ...{ qty: sold.qty, fees: sold.fees },
          value: sold.value - sold.fees,
        },
        chance: Math.min(1, Math.max(bought.price, middle) / PRICE_ONE),
      },
    ]
  })

  const part = (isIn: (hash: string, price: number) => boolean): LookPart =>
    partOf(
      orders.filter(({ hash, line, cost }) =>
        isIn(hash, cost.paid ?? limitOf(line))
      ),
      trades.filter(({ hash, trade }) => isIn(hash, trade.bought.price)),
      isOpenSeries
    )
  const hashes = [...orders, ...trades].map(({ hash }) => hash)
  const booked = orders.flatMap(({ line, taken }) => {
    const offered = taken > 0 ? onOffer(line) : null
    return offered === null
      ? []
      : [{ taken, onOffer: Math.min(taken, offered) }]
  })
  return {
    daysOn,
    growth: {
      log,
      share: log === null ? null : Math.exp(log) - 1,
      timesAWeek: log === null ? null : Math.exp(7 * log),
      results: whole.results,
      unknown: whole.unknown,
      pnl: whole.pnl,
    },
    luck: whole.log === null ? null : luckOf(thrown, whole.log, random, THROWS),
    open: trades.filter(({ trade }) => trade.pnl === null).length,
    all: part(() => true),
    favorites: part((_, price) => favorite(price)),
    strategies: [...new Set(hashes)].map((hash) => ({
      hash,
      ...part((one) => one === hash),
    })),
    days: daysOf(signals, orders),
    book:
      booked.length === 0
        ? null
        : booked.reduce((sum, one) => ({
            taken: sum.taken + one.taken,
            onOffer: sum.onOffer + one.onOffer,
          })),
  }
}
