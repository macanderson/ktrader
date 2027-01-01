/**
 * Two bots that trade the same strategy, side by side: whether both paid the same. This is how
 * real money is held against paper. `docs/bot.md`, "A look at some days".
 */
import type { Side } from "../market"
import { COMPARE_TRADES } from "../strategy/compare"
import { CENT } from "../units"
import { averageOf, closeOf, readRuns, UNKNOWN } from "./bot-look"
import type { LookAverage, LookedRun, LookSpan } from "./bot-look"
import type { LedgerTrade } from "./run-ledger"

/** What real orders may pay above those on paper, on average: the gate for real money. */
export const REAL_OVER_PAPER = 0.3 * CENT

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
