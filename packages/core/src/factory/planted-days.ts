/**
 * Makes copies of saved days in which it is known what a rule can earn: nothing (`worthlessDays`),
 * or an edge of a known size (`daysWithEdge`). `planted-batch.ts` hides them among real candidates.
 *
 * How a worthless copy is made. Every price keeps the size of its real moves, minute by minute, and its
 * real spread, and loses their direction: at each moment one coin toss says whether all contracts, and the
 * index with them, move as they did or the other way. The result is then drawn at the contract's own last
 * price. So at every moment a price is exactly the chance that the contract wins, whatever was seen before,
 * and nothing that a rule reads helps it: it loses the spread and the fee. Three things follow.
 *
 * - An edge of the real days does not come along. Drawing a result at the last real price alone would
 *   keep it, because the way to that price already holds it.
 * - Whole days stay together. Two coins that moved as one still do, a wild day stays wild, and one draw
 *   settles all contracts that close at one moment. So worthless rules win and lose together, as they do
 *   in life, and a judge that takes each trade for a separate one is caught.
 * - A rule that is shown the next minute earns, because the next move is real money. So a lab that leaks
 *   the future lets a worthless rule pass. Made-up results behind real prices would not show that.
 *
 * What it is not. Bars do not say in which order prices came inside them, so a rule whose orders wait is
 * not worthless by construction here, and is refused (`plantProblem`). Strikes of one hour can cross, and
 * the index can end on the other side of the strike than the result says: each contract is still fair.
 * Whoever compares a copy with the public record sees that it is one. A judge must not look there.
 */
import type { MarketBars } from "../backtest"
import type { PriceBand } from "../market"
import { createRandom } from "../math/random"
import type { Rule } from "../rule"
import { holdsToResult } from "../rule"
import { isLadder } from "../rules/ladder"
import { replayRun, runSettings } from "../sim/backtest"
import type { BacktestInput } from "../sim/backtest"
import { movedOdds } from "../sim/robust"
import { snapDown, snapUp } from "../ticks"
import { PRICE_ONE } from "../units"
import type { Price } from "../units"
import { bandsOf } from "./program"

/** A run on contracts. The hours of a ladder rule are made of contracts later, so a copy starts from those. */
export type PlantInput = Omit<BacktestInput, "markets" | "account"> & {
  markets: readonly MarketBars[]
}

/** Twice the middle of the quote, so that it is a whole number. */
const TOP = 2 * PRICE_ONE

/**
 * Why nobody can say what this rule earns in a copy, in plain words. Null when it can be said.
 * `withEdge` asks for more: there the edge has to come out at exactly its size.
 */
export function plantProblem(
  rule: Rule,
  { withEdge }: { withEdge: boolean }
): string | null {
  const { order, exit, entry, size, maxEntries } = rule
  if (order.kind !== "take" || order.bidFirst !== undefined)
    return "Its orders wait, and bars do not say what a waiting order gets."
  if (exit.target !== null && exit.targetStyle === "wait")
    return "Its profit target waits, and bars do not say what a waiting order gets."
  if (!withEdge) return null
  if (isLadder(rule)) return "It trades the hour as one market."
  if (!holdsToResult(rule))
    return "It sells before the result, and the edge is in the result."
  if (maxEntries !== 1) return "It buys a contract more than once."
  // Odds that learn from the results would learn the edge, and change what is bought.
  if (
    size.kind !== "contracts" ||
    (entry.kind === "edge" && entry.odds === "blended")
  )
    return "What it buys depends on the results before."
  return null
}

interface Copy {
  market: MarketBars
  /** Twice the fair price of YES at the end of each bar. */
  middles: Int32Array
}

function refuse(rule: Rule, withEdge: boolean): void {
  const problem = plantProblem(rule, { withEdge })
  if (problem !== null)
    throw new Error(`This rule cannot be planted. ${problem}`)
}

const endOf = ({ openTs, closeTs, stepMs }: MarketBars, bar: number): number =>
  Math.min(closeTs, openTs + (bar + 1) * stepMs)

/** One draw for each of these moments, whatever the order they come in. */
function drawsFor(
  moments: Iterable<number>,
  seed: number
): (ts: number) => number {
  const random = createRandom(seed)
  const draws = new Map(
    [...new Set(moments)]
      .sort((a, b) => a - b)
      .map((ts) => [ts, random.uniform()])
  )
  return (ts) => {
    const draw = draws.get(ts)
    if (draw === undefined) throw new Error(`No draw was made for ${ts}.`)
    return draw
  }
}

function copyOf(
  real: MarketBars,
  bands: readonly PriceBand[],
  moveAt: (ts: number) => number,
  resultAt: (ts: number) => number
): Copy {
  const bars = real.bid.length
  const middles = new Int32Array(bars)
  const market: MarketBars = {
    ...real,
    bid: new Uint16Array(bars),
    ask: new Uint16Array(bars),
    low: new Uint16Array(bars),
    high: new Uint16Array(bars),
    bigNet: new Float32Array(bars),
    index: new Float64Array(bars),
  }
  /** The last middle that was quoted, in the real days and in the copy. Null before the first quote. */
  let was: number | null = null
  let is = PRICE_ONE
  let indexWas = 0
  let indexIs = 0
  for (let bar = 0; bar < bars; bar++) {
    const sign = moveAt(endOf(real, bar)) < 0.5 ? 1 : -1
    const bid = real.bid[bar] ?? 0
    // Nobody offers: buying would cost the whole dollar.
    const ask = real.ask[bar] || PRICE_ONE
    const isQuoted = bid > 0 || ask < PRICE_ONE
    const wasBefore: number = was ?? bid + ask
    const isBefore: number = was === null ? bid + ask : is
    if (isQuoted) {
      const middle = bid + ask
      // The same room both ways, or a price near an end would drift.
      const move = Math.min(
        Math.abs(middle - wasBefore),
        isBefore,
        TOP - isBefore
      )
      is = isBefore + sign * Math.sign(middle - wasBefore) * move
      was = middle
      // Outwards to a price that exists, so nobody buys below what a contract is worth.
      const wide = ask - bid
      market.bid[bar] = snapDown((is - wide) / 2, bands) ?? 0
      market.ask[bar] = snapUp((is + wide) / 2, bands) ?? 0
    }
    middles[bar] = is

    const turned = (price: number): number => {
      const moved = (isBefore + sign * (2 * price - wasBefore)) / 2
      return Math.min(PRICE_ONE - 1, Math.max(1, Math.round(moved)))
    }
    const low = real.low[bar] ?? 0
    const high = real.high[bar] ?? 0
    if (low > 0 && high > 0) {
      market.low[bar] = turned(sign > 0 ? low : high)
      market.high[bar] = turned(sign > 0 ? high : low)
    }
    market.bigNet[bar] = sign * (real.bigNet[bar] ?? 0)

    const index = real.index[bar] ?? 0
    if (index > 0) {
      indexIs = indexWas > 0 ? indexIs * (index / indexWas) ** sign : index
      indexWas = index
      market.index[bar] = indexIs
    }
  }
  // Our odds stay as far from the price as they were, and say nothing any more about what comes.
  const oddsFrom = (old: MarketBars): Uint16Array =>
    Uint16Array.from({ length: bars }, (_, bar) => movedOdds(market, old, bar))
  return {
    middles,
    market: {
      ...market,
      odds: oddsFrom(real),
      ...(real.nightly && {
        nightly: {
          ...real.nightly,
          odds: oddsFrom({ ...real, odds: real.nightly.odds }),
        },
      }),
      result: resultAt(real.closeTs) * TOP < is ? "yes" : "no",
    },
  }
}

/** A seed for each of the draws of one copy, so that none repeats another. */
function seedsFrom(seed: number): () => number {
  const random = createRandom(seed)
  return () => Math.floor(random.uniform() * 2 ** 32)
}

/** @param bands What every one of these markets takes. Left out, what its kind takes. */
function copiesOf(
  markets: readonly MarketBars[],
  bands: readonly PriceBand[] | undefined,
  nextSeed: () => number
): Copy[] {
  const moments = new Set<number>()
  for (const market of markets)
    for (let bar = 0; bar < market.bid.length; bar++)
      moments.add(endOf(market, bar))
  const moveAt = drawsFor(moments, nextSeed())
  const resultAt = drawsFor(
    markets.map(({ closeTs }) => closeTs),
    nextSeed()
  )
  return markets.map((market) =>
    copyOf(market, bands ?? bandsOf(market), moveAt, resultAt)
  )
}

/**
 * All that a program trades and reads as days on which no program that takes its prices earns anything,
 * whatever it sets against what: one toss moves every market of a moment, and one draw settles all that
 * close at a moment. A program whose orders wait is not worthless here (head of this file).
 */
export const worthlessMarkets = (
  markets: readonly MarketBars[],
  bands: readonly PriceBand[] | undefined,
  seed: number
): MarketBars[] =>
  copiesOf(markets, bands, seedsFrom(seed)).map(({ market }) => market)

/**
 * The same without what a trade costs: bid and ask are the fair price, a hundredth of a cent
 * apart. So with no fee a rule earns nothing on average and not less, which is the hardest
 * test of whoever looks for the best of many. Most of these prices are between two ticks.
 */
export const costFreeMarkets = (
  markets: readonly MarketBars[],
  seed: number
): MarketBars[] =>
  copiesOf(markets, undefined, seedsFrom(seed)).map(({ market, middles }) => {
    const isQuoted = (bar: number): boolean =>
      (market.bid[bar] ?? 0) > 0 || (market.ask[bar] ?? 0) > 0
    // Twice a price, so halved down: one of the two is the fair price itself, or both are half a unit off.
    const bid = Uint16Array.from(middles, (twice, bar) =>
      isQuoted(bar) ? Math.max(0, Math.floor((twice - 1) / 2)) : 0
    )
    // What is certain nobody offers: at the last price below a dollar it would be a gift.
    const ask = bid.map((one, bar) =>
      isQuoted(bar) && one + 1 < PRICE_ONE ? one + 1 : 0
    )
    return { ...market, bid, ask }
  })

/**
 * The markets of a run as days on which its rule is worth nothing, and any other rule that takes its
 * prices too. The same seed makes the same days.
 */
export function worthlessDays(input: PlantInput, seed: number): MarketBars[] {
  refuse(input.rule, false)
  return worthlessMarkets(input.markets, runSettings(input).bands, seed)
}

/**
 * Worthless days on which this one rule earns `edge` on each contract, on average and after the fee
 * and the spread, in price units (100 = 1¢). Now and then a contract that the rule buys is given to it,
 * just often enough: all else about the days stays worthless. The rule buys the same as without the edge,
 * because nothing shows it before the result.
 */
export function daysWithEdge(
  input: PlantInput,
  edge: Price,
  seed: number
): MarketBars[] {
  refuse(input.rule, true)
  if (!(edge > 0)) throw new Error("A planted edge is more than nothing.")
  const nextSeed = seedsFrom(seed)
  const { bands } = runSettings(input)
  const copies = copiesOf(input.markets, bands, nextSeed)
  const byTicker = new Map(copies.map((copy) => [copy.market.ticker, copy]))
  if (byTicker.size < copies.length)
    throw new Error("Two of these contracts have the same name.")
  const { trades } = replayRun({
    ...input,
    markets: copies.map(({ market }) => market),
  })
  if (trades.length === 0)
    throw new Error(
      "The rule buys nothing on these days, so it can have no edge."
    )
  const giftAt = drawsFor(
    trades.map(({ exitTs }) => exitTs),
    nextSeed()
  )
  const given = new Map<string, "yes" | "no">()
  for (const {
    ticker,
    side,
    entryTs,
    entryPrice,
    fees,
    qty,
    exitTs,
  } of trades) {
    const copy = byTicker.get(ticker)
    if (!copy) throw new Error(`There is no market for the trade of ${ticker}.`)
    const { openTs, stepMs } = copy.market
    const seen = Math.floor((entryTs - openTs) / stepMs) - 1
    const yes = (copy.middles[seen] ?? 0) / TOP
    const fair = side === "yes" ? yes : 1 - yes
    const wanted = (entryPrice + fees / qty + edge) / PRICE_ONE
    if (wanted > 1)
      throw new Error(
        `The rule pays ${entryPrice / 100}¢, and nothing that dear can earn ${edge / 100}¢ on average.`
      )
    if (giftAt(exitTs) < (wanted - fair) / (1 - fair)) given.set(ticker, side)
  }
  return copies.map(({ market }) => ({
    ...market,
    result: given.get(market.ticker) ?? market.result,
  }))
}
