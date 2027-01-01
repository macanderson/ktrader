/**
 * The look at what a bot traded in some days: whether its orders paid what it saw, what the
 * contracts were worth three minutes later, what they made, and how likely luck alone does
 * as well. And whether two bots that trade the same strategy paid the same (`pairsOf`):
 * that is how real money is held against paper.
 *
 * It only tells. `docs/bot.md`, "A look at some days", says how to read it.
 *
 * Everything belongs to the moment at which its contract closes. Averages are for one
 * contract and weighted by contracts. Contracts that close at the same moment are one
 * observation, because coins rise and fall together.
 */
import type { SignalCost, SignalEntry, SignalLine } from "../bot"
import { signalCosts } from "../bot"
import { eventOf, growthOf, worthByResult } from "../capture/growth"
import type { Growth } from "../capture/growth"
import { errorsFor95 } from "../learning/margins"
import type { Side } from "../market"
import type { Random } from "../math/random"
import { COMPARE_TRADES, ledgerStats } from "../strategy/compare"
import { CENT, PRICE_ONE } from "../units"
import type { Micros, Qty } from "../units"
import { luckOf } from "./luck"
import type { LedgerTrade } from "./run-ledger"

const DAY = 86_400_000
/** From this price on a side is a favorite: where `learned-odds@12` and its kin begin to buy. */
export const FAVORITE_FROM = 70 * CENT
/** What real orders may pay above those on paper, on average: the gate for real money. */
export const REAL_OVER_PAPER = 0.3 * CENT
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
  /** Null while all of it closed at one moment, and nobody can say. */
  margin: number | null
  /** The orders, trades or pairs in it. */
  count: number
  /** The moments at which they closed. */
  moments: number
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
  /** Orders that bought something and have no such price: the market had closed, or nobody saw it. */
  withoutPriceAfter: number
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
}

export interface LookSpan {
  /** Contracts that close from here on and before `toTs`. */
  fromTs: number
  toTs: number
}

const UNKNOWN = "unknown"
const hashOf = ({ legs }: LookedRun, leg: string | null): string =>
  legs.find(({ id }) => id === leg)?.hash ?? UNKNOWN

/** A trade whose signal is missing has no close. It then counts by its last fill. */
const closeOf = ({ closeTs, bought }: LedgerTrade): number =>
  closeTs ?? bought.toTs

/** An average by contracts. What closed at the same moment is one observation. */
export function averageOf(
  values: readonly { closeTs: number; value: number; qty: number }[]
): LookAverage | null {
  const qty = values.reduce((sum, one) => sum + one.qty, 0)
  if (qty <= 0) return null
  const average =
    values.reduce((sum, { value, qty: of }) => sum + value * of, 0) / qty
  const off = new Map<number, number>()
  for (const { closeTs, value, qty: of } of values)
    off.set(closeTs, (off.get(closeTs) ?? 0) + (value - average) * of)
  const moments = off.size
  const spread = [...off.values()].reduce((sum, one) => sum + one ** 2, 0)
  return {
    average,
    margin:
      moments < 2
        ? null
        : (errorsFor95(moments) *
            Math.sqrt((spread * moments) / (moments - 1))) /
          qty,
    count: values.length,
    moments,
  }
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
  const gains = open.flatMap(valued(({ gain3m }) => gain3m))
  const over = trades.flatMap(({ trade }) => (trade.pnl === null ? [] : trade))
  const stats = over.length === 0 ? null : ledgerStats(over)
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
    gain3m: averageOf(gains),
    withoutPriceAfter: open.length - gains.length,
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

/** Everything that the runs did on contracts of the span. */
function readRuns(
  runs: readonly LookedRun[],
  { fromTs, toTs }: LookSpan
): { signals: Signal[]; orders: Order[]; trades: Trade[] } {
  const isIn = (ts: number): boolean => ts >= fromTs && ts < toTs
  const [signals, orders, trades]: [Signal[], Order[], Trade[]] = [[], [], []]
  for (const run of runs) {
    const taken = new Map<number, Qty>()
    for (const { line } of run.signals)
      if (line.kind === "fill" && !line.maker)
        taken.set(line.signal, (taken.get(line.signal) ?? 0) + line.qty)
    const costs = new Map(signalCosts(run.signals).map((one) => [one.seq, one]))
    for (const { seq, line } of run.signals) {
      if (line.kind !== "signal" || !isIn(line.closeTs)) continue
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
    for (const trade of run.trades)
      if (isIn(closeOf(trade)))
        trades.push({ hash: hashOf(run, trade.leg), trade })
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
  const thrown = trades.flatMap(({ trade }) => {
    const { ticker, side, bought, fees, pnl } = trade
    const result = eventOf(ticker)
    const before = worth.get(result) ?? null
    if (pnl === null || before === null || before <= 0) return []
    const middle = middles.get(`${ticker} ${side}`) ?? 0
    return [
      {
        ...{ ticker, result, side, qty: bought.qty, worth: before },
        closeTs: closeOf(trade),
        cost: bought.value + fees,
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

export interface LookPairs {
  /** What the first bot paid above the other, in price units and without the fee, over the trades that both made. Each pair counts the same. */
  over: LookAverage | null
  /** Whether that stays within `REAL_OVER_PAPER`. Null while the margin leaves it open, and with fewer pairs than `COMPARE_TRADES`. */
  isWithin: boolean | null
  /** Trades that only one of them made while both traded that strategy there. */
  onlyFirst: number
  onlyOther: number
}

/** Whether a bot traded this strategy on this series at that moment. */
const wasOn = (
  runs: readonly LookedRun[],
  hash: string,
  series: string,
  ts: number
): boolean =>
  runs.some(
    ({ fromTs, toTs, legs }) =>
      fromTs <= ts &&
      ts <= toTs &&
      legs.some((leg) => leg.hash === hash && leg.trades(series))
  )

/**
 * The same trades of two bots side by side: one strategy on one side of one contract.
 *
 * @param seriesOf The series that a ticker belongs to.
 */
export function pairsOf(
  first: readonly LookedRun[],
  other: readonly LookedRun[],
  span: LookSpan,
  seriesOf: (ticker: string) => string
): LookPairs {
  const nameOf = (hash: string, ticker: string, side: Side): string =>
    `${hash} ${ticker} ${side}`
  /** Each trade once. What two runs of a bot bought there is one trade here. */
  const merged = (runs: readonly LookedRun[]) => {
    const found = new Map<
      string,
      { trade: LedgerTrade; hash: string; value: number; qty: number }
    >()
    for (const { hash, trade } of readRuns(runs, span).trades) {
      if (hash === UNKNOWN) continue
      const name = nameOf(hash, trade.ticker, trade.side)
      const known = found.get(name) ?? { trade, hash, value: 0, qty: 0 }
      known.value += trade.bought.value
      known.qty += trade.bought.qty
      found.set(name, known)
    }
    return found
  }
  const [mine, theirs] = [merged(first), merged(other)]
  const alone = (
    own: typeof mine,
    others: typeof mine,
    runs: readonly LookedRun[]
  ): number =>
    [...own].filter(
      ([name, { trade, hash }]) =>
        !others.has(name) &&
        wasOn(runs, hash, seriesOf(trade.ticker), trade.bought.fromTs)
    ).length
  const over = averageOf(
    [...mine].flatMap(([name, { trade, value, qty }]) => {
      const twin = theirs.get(name)
      return twin
        ? [
            {
              closeTs: closeOf(trade),
              value: value / qty - twin.value / twin.qty,
              qty: 1,
            },
          ]
        : []
    })
  )
  // Two pairs at the same prices have no margin at all, and show nothing.
  const margin = over && over.count >= COMPARE_TRADES ? over.margin : null
  return {
    over,
    isWithin:
      over === null || margin === null
        ? null
        : over.average + margin <= REAL_OVER_PAPER
          ? true
          : over.average - margin > REAL_OVER_PAPER
            ? false
            : null,
    onlyFirst: alone(mine, theirs, other),
    onlyOther: alone(theirs, mine, first),
  }
}
