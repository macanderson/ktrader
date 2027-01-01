/**
 * Two bots that trade the same strategy, side by side: whether both paid the same. This is how
 * real money is held against paper. `docs/bot.md`, "A look at some days".
 *
 * A pair is a trade that both made, so it says nothing about the trades that only one of them
 * got. And two orders that wait at the same limit cost the same whenever both fill: what
 * differs there is whether they fill. So the kinds of orders, the fees and the trades that
 * one bot made alone stand beside the average.
 */
import { tradingDay } from "../learning/margins"
import type { Side } from "../market"
import { COMPARE_DAYS, COMPARE_TRADES } from "../strategy/compare"
import { CENT } from "../units"
import type { Micros, Qty } from "../units"
import { averageOf, readRuns, UNKNOWN } from "./bot-look"
import type { LookAverage, LookedRun, LookSpan } from "./bot-look"

/** What real orders may pay above those on paper, on average: the gate for real money. */
export const REAL_OVER_PAPER = 0.3 * CENT

/**
 * The dearest pair that "within" has to rule out. Pairs at the same price have a small margin
 * whatever the rare dear one costs, so the margin alone calls too much "within".
 */
const DEAREST_PAIR = 10 * CENT
/**
 * As many pairs as it takes that one of the dearest would have shown with 95% certainty, if
 * such pairs were frequent enough to reach the gate by themselves: three times one in
 * `DEAREST_PAIR / REAL_OVER_PAPER`.
 */
export const WITHIN_PAIRS = Math.ceil((3 * DEAREST_PAIR) / REAL_OVER_PAPER)
/** A margin below this is none: nothing varied, so nothing can be said about what varies. In price units. */
const NO_MARGIN = 1e-6

export interface PairDay {
  /** The New York day on which their contracts closed. */
  day: string
  pairs: number
  moments: number
  /** The differences of its pairs without the fee, added up, in price units. */
  sum: number
}

/** The trades that one of the two made alone, while the other traded that strategy there. */
export interface Alone {
  trades: number
  contracts: Qty
  /** Those that wait for their result. They are not in `pnl`. */
  open: number
  pnl: Micros
}

export interface LookPairs {
  /** What the first bot paid above the other for a contract, in price units and without the fee, over the trades that both made. Each pair counts the same, however large. */
  over: LookAverage | null
  /** The same with the fees of the purchases. An order that waits pays none on most series. */
  overWithFee: LookAverage | null
  /** `over` by how the two bought: both took at once, both waited, or anything else. Pairs without their fills in the log are in none. */
  kinds: {
    bothTook: LookAverage | null
    bothWaited: LookAverage | null
    other: LookAverage | null
  }
  /** Which part of the contracts of these pairs each bot bought with orders that waited, 0 to 1. Null where the log has no fill. */
  waited: { first: number | null; other: number | null }
  /**
   * Whether `over` stays within `REAL_OVER_PAPER`. False from `COMPARE_TRADES` pairs on, when all
   * of the margin lies above it. True takes more, because a dear pair is rare: `WITHIN_PAIRS`
   * pairs at `COMPARE_TRADES` moments on `COMPARE_DAYS` days, and a margin. Null otherwise.
   */
  isWithin: boolean | null
  /** The pairs by day, so that several spans can be read as one. */
  days: PairDay[]
  onlyFirst: Alone
  onlyOther: Alone
}

/** What one bot bought with one strategy on one side of one contract. */
interface Bought {
  hash: string
  ticker: string
  closeTs: number
  fromTs: number
  value: Micros
  fees: Micros
  qty: Qty
  /** Null while some of it is open. */
  pnl: Micros | null
  /** By the log: the contracts of its orders that filled, and those of them that took at once. */
  logged: Qty
  taken: Qty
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

/** Each trade once, by strategy, contract and side. What two runs of a bot bought there is one trade here. */
function boughtBy(
  runs: readonly LookedRun[],
  span: LookSpan
): Map<string, Bought> {
  const nameOf = (hash: string, ticker: string, side: Side): string =>
    `${hash} ${ticker} ${side}`
  const { orders, trades } = readRuns(runs, span)
  const found = new Map<string, Bought>()
  for (const { hash, trade, closeTs } of trades) {
    if (hash === UNKNOWN) continue
    const { ticker, side, bought, pnl } = trade
    const name = nameOf(hash, ticker, side)
    const known = found.get(name) ?? {
      ...{ hash, ticker, closeTs, fromTs: bought.fromTs },
      ...{ value: 0, fees: 0, qty: 0, pnl: 0, logged: 0, taken: 0 },
    }
    known.fromTs = Math.min(known.fromTs, bought.fromTs)
    known.value += bought.value
    known.fees += bought.fees
    known.qty += bought.qty
    known.pnl = known.pnl === null || pnl === null ? null : known.pnl + pnl
    found.set(name, known)
  }
  for (const { hash, line, cost, taken } of orders) {
    const one = found.get(nameOf(hash, line.ticker, line.side))
    if (!one) continue
    one.logged += cost.filledQty
    one.taken += taken
  }
  return found
}

const kindOf = (...both: readonly Bought[]): keyof LookPairs["kinds"] | null =>
  both.some(({ logged }) => logged === 0)
    ? null
    : both.every(({ logged, taken }) => taken === logged)
      ? "bothTook"
      : both.every(({ taken }) => taken === 0)
        ? "bothWaited"
        : "other"

const waitedOf = (bought: readonly Bought[]): number | null => {
  const logged = bought.reduce((sum, one) => sum + one.logged, 0)
  const taken = bought.reduce((sum, one) => sum + one.taken, 0)
  return logged === 0 ? null : (logged - taken) / logged
}

const aloneOf = (bought: readonly Bought[]): Alone => ({
  trades: bought.length,
  contracts: bought.reduce((sum, { qty }) => sum + qty, 0),
  open: bought.filter(({ pnl }) => pnl === null).length,
  pnl: bought.reduce((sum, { pnl }) => sum + (pnl ?? 0), 0),
})

function verdictOn(over: LookAverage | null): boolean | null {
  if (over === null || over.margin === null || over.count < COMPARE_TRADES)
    return null
  const { average, margin, count, moments, days } = over
  if (average - margin > REAL_OVER_PAPER) return false
  return count >= WITHIN_PAIRS &&
    moments >= COMPARE_TRADES &&
    days >= COMPARE_DAYS &&
    margin > NO_MARGIN &&
    average + margin <= REAL_OVER_PAPER
    ? true
    : null
}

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
  const [mine, theirs] = [boughtBy(first, span), boughtBy(other, span)]
  const alone = (
    own: typeof mine,
    others: typeof mine,
    runs: readonly LookedRun[]
  ): Alone =>
    aloneOf(
      [...own].flatMap(([name, one]) =>
        !others.has(name) &&
        wasOn(runs, one.hash, seriesOf(one.ticker), one.fromTs)
          ? [one]
          : []
      )
    )
  const pairs = [...mine].flatMap(([name, own]) => {
    const twin = theirs.get(name)
    if (!twin) return []
    const each = (of: (one: Bought) => number): number =>
      of(own) / own.qty - of(twin) / twin.qty
    return [
      {
        ...{ own, twin, closeTs: own.closeTs, kind: kindOf(own, twin) },
        price: each(({ value }) => value),
        withFee: each(({ value, fees }) => value + fees),
      },
    ]
  })
  const average = (
    of: (pair: (typeof pairs)[number]) => number,
    kind?: keyof LookPairs["kinds"]
  ): LookAverage | null =>
    averageOf(
      pairs
        .filter((pair) => kind === undefined || pair.kind === kind)
        .map((pair) => ({ closeTs: pair.closeTs, value: of(pair), qty: 1 }))
    )
  const priceOf = ({ price }: (typeof pairs)[number]): number => price

  const days = new Map<string, PairDay & { closes: Set<number> }>()
  for (const { closeTs, price } of pairs) {
    const day = tradingDay(closeTs)
    const one = days.get(day) ?? {
      ...{ day, pairs: 0, moments: 0, sum: 0, closes: new Set<number>() },
    }
    one.pairs++
    one.sum += price
    one.closes.add(closeTs)
    days.set(day, one)
  }

  const over = average(priceOf)
  return {
    over,
    overWithFee: average(({ withFee }) => withFee),
    kinds: {
      bothTook: average(priceOf, "bothTook"),
      bothWaited: average(priceOf, "bothWaited"),
      other: average(priceOf, "other"),
    },
    waited: {
      first: waitedOf(pairs.map(({ own }) => own)),
      other: waitedOf(pairs.map(({ twin }) => twin)),
    },
    isWithin: verdictOn(over),
    days: [...days.values()]
      .map(({ closes, ...day }) => ({ ...day, moments: closes.size }))
      .sort((a, b) => (a.day < b.day ? -1 : 1)),
    onlyFirst: alone(mine, theirs, other),
    onlyOther: alone(theirs, mine, first),
  }
}
