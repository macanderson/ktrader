/**
 * Finds a variable that knows the future. Everything that comes after a look is replaced
 * by something else, the result too, and the variable is asked again: what it says at
 * that look may not change. A search without this check finds its own leaks first, because
 * nothing earns as much.
 */
import type { MarketBars } from "../backtest"
import type { Random } from "../math/random"
import type { Looks } from "./looks"
import type { SearchVariable } from "./variables"

/** The market as it looks to somebody who has only seen it up to a bar, with a made-up rest. */
export function withOtherFuture(
  market: MarketBars,
  bar: number,
  random: Random
): MarketBars {
  const from = bar + 1
  const other = <Column extends Uint16Array | Float32Array | Float64Array>(
    column: Column,
    value: () => number
  ): Column => {
    const copy = column.slice() as Column
    for (let at = from; at < copy.length; at++) copy[at] = value()
    return copy
  }
  const price = (): number => 100 + Math.floor(random.uniform() * 97) * 100
  const last = market.index[bar] ?? 1
  const { nightly } = market
  return {
    ...market,
    bid: other(market.bid, price),
    ask: other(market.ask, price),
    low: other(market.low, price),
    high: other(market.high, price),
    odds: other(market.odds, price),
    bigNet: other(market.bigNet, () => 1_000 * random.normal()),
    index: other(market.index, () => last * (1 + 0.01 * random.normal())),
    ...(nightly && {
      nightly: { ...nightly, odds: other(nightly.odds, price) },
    }),
    result: market.result === "yes" ? "no" : "yes",
  }
}

/** Looks at which the variable said something else once the future was another one. None for a sound one. */
export function leaksOf(
  variable: SearchVariable,
  looks: Looks,
  random: Random
): number {
  let leaks = 0
  for (const market of looks.markets)
    for (let bar = 0; bar < looks.each; bar++) {
      const other = withOtherFuture(market, bar, random)
      for (const lookback of variable.lookbacks ?? [0])
        for (const side of [0, 1] as const) {
          const was = variable.read(market, bar, side, lookback, looks)
          const is = variable.read(other, bar, side, lookback, looks)
          if (!Object.is(was, is)) leaks++
        }
    }
  return leaks
}
