import { describe, expect, it } from "vitest"

import type { BacktestTrade, CalendarDay, MarketBars } from "../backtest"
import { logit, sigmoid } from "../learning/odds"
import { learnFrom, trustOn } from "../learning/trust"
import { normCdf } from "../math/normal"
import { createRandom } from "../math/random"
import type { KnownEvent } from "../news"
import { BOT_REACTION, HAND_REACTION } from "../rule"
import type { Rule } from "../rule"
import { EVERY_MINUTE } from "../rules/learned-odds"
import { WHOLE_CENTS } from "../ticks"
import { errorsForTries } from "../tries"
import { CENT, CONTRACT } from "../units"
import type { Micros } from "../units"
import { DEFAULT_ACCOUNT } from "../account"
import { replayRun, runBacktest, runSettings } from "./backtest"
import type { BacktestInput } from "./backtest"
import { replayMarket } from "./replay"
import {
  edgeOverTime,
  everyTrade,
  fadingOf,
  heldToResult,
  laterFills,
  luckBar,
  luckOf,
  luckRuns,
  readsSignals,
  replayOn,
  runChecks,
  settledAgain,
  standingAmong,
  walkForward,
  withLaterFills,
  withOldSignals,
  withWorseFills,
} from "./robust"
import type { Draws } from "./robust"
import { summarize, summarizeDays, tallyDays } from "./stats"
import { barsFrom, CLOSE, fairMarkets, OPEN, ruleWith } from "./testing"
import type { Row } from "./testing"

const DAY = 86_400_000
const NEVER = Number.MAX_SAFE_INTEGER
const MIDNIGHT = OPEN - (OPEN % DAY)

const inputOf = (
  rule: Rule,
  markets: readonly MarketBars[],
  changes: Partial<BacktestInput> = {}
): BacktestInput => ({
  rule,
  markets,
  reaction: BOT_REACTION,
  dataset: { id: "test", version: "1", lockedFrom: NEVER },
  locked: false,
  tried: 1,
  ...changes,
})

/** One market a day in which YES costs 50¢ after the first bar. Every third one loses. */
const dailyFor = (days: number): MarketBars[] =>
  Array.from({ length: days }, (_, day) =>
    barsFrom(
      Array.from({ length: 15 }, () => [48, 50] as const),
      {
        ticker: `TEST-${day}`,
        openTs: OPEN + day * DAY,
        result: day % 3 === 0 ? "no" : "yes",
      }
    )
  )
const daily = dailyFor(60)
/** 48.25¢ after the fee when it wins, and -51.75¢ when it loses. */
const WIN = 482_500
const LOSS = -517_500
const FEE = 17_500

/**
 * Forty windows a day for fifty days. YES costs between 30¢ and 70¢, three cents
 * more to buy and three cents less to sell. Our own odds know more than the price:
 * they stand up to one in log-odds away from it, and the result goes by them.
 */
const informed = ((): MarketBars[] => {
  const random = createRandom(7)
  return Array.from({ length: 50 * 40 }, (_, i) => {
    const mid = 30 + Math.floor(41 * random.uniform())
    const own = sigmoid(logit(mid / 100) + 2 * (random.uniform() - 0.5))
    return barsFrom(
      Array.from({ length: 15 }, () => [mid - 3, mid + 3] as const),
      {
        ticker: `TEST-${i}`,
        openTs: MIDNIGHT + (i * DAY) / 40,
        odds: new Uint16Array(15).fill(Math.round(own * 10_000)),
        result: random.uniform() < own ? "yes" : "no",
      }
    )
  })
})()
const byBothOdds = ruleWith({
  entry: { kind: "edge", minEdge: 1, odds: "blended" },
})

/** Numbers to draw, in this order and then from the start again. */
const drawing = (...numbers: number[]): Draws & { drawn: number } => {
  const draws = {
    drawn: 0,
    uniform: () => numbers[draws.drawn++ % numbers.length] ?? 0,
  }
  return draws
}

/** One contract of YES bought at 50¢ a minute after the open and held to the result, which it won. */
const trade = (changes: Partial<BacktestTrade> = {}): BacktestTrade => ({
  ticker: "TEST-1",
  side: "yes",
  entryTs: OPEN + 60_000,
  entryPrice: 5_000,
  exitTs: CLOSE,
  exitPrice: 10_000,
  exit: "result",
  qty: CONTRACT,
  fees: FEE,
  pnl: WIN,
  waited: false,
  ...changes,
})

/** One contract traded on each of these days after the first, with these profits. */
const tradesOn = (profits: Record<number, Micros>): BacktestTrade[] =>
  Object.entries(profits).map(([day, pnl]) =>
    trade({
      ticker: `TEST-${day}`,
      entryTs: OPEN + Number(day) * DAY,
      exitTs: CLOSE + Number(day) * DAY,
      pnl,
    })
  )
const daysOn = (profits: Record<number, Micros>) => tallyDays(tradesOn(profits))
/** The same profit on each day from `from` to just before `to`, a little more on odd days and a little less on even ones. */
const steady = (
  from: number,
  to: number,
  pnl: Micros
): Record<number, Micros> =>
  Object.fromEntries(
    Array.from({ length: to - from }, (_, i) => [
      from + i,
      pnl + (i % 2 ? 100_000 : -100_000),
    ])
  )

describe("everyTrade and replayOn", () => {
  /**
   * The same trades as `runBacktest` made, and all of them. And the same again
   * when the run's own markets are traded in place of themselves.
   */
  const expectTheSame = (input: BacktestInput): BacktestTrade[] => {
    const result = runBacktest(input)
    const trades = everyTrade(input)
    expect(summarize(trades)).toEqual(result.all)
    expect(trades.slice(-result.trades.length)).toEqual(result.trades)
    expect(replayOn(input, replayRun(input).markets)).toEqual(trades)
    return trades
  }

  it("gives the trades that a result leaves out", () => {
    const input = inputOf(ruleWith(), dailyFor(300))
    expect(runBacktest(input).trades).toHaveLength(200)
    expect(expectTheSame(input)).toHaveLength(300)
  })

  it("trusts our own odds just as far as runBacktest does", () => {
    const trades = expectTheSame(inputOf(byBothOdds, informed))
    // Two weeks of watching, and then it trades.
    expect(trades.length).toBeGreaterThan(100)
    expect(trades[0]?.entryTs).toBeGreaterThan(MIDNIGHT + 14 * DAY)
  })

  it("stays on its side of the lock", () => {
    const dataset = {
      id: "test",
      version: "1",
      lockedFrom: MIDNIGHT + 40 * DAY,
    }
    const open = expectTheSame(inputOf(byBothOdds, informed, { dataset }))
    const locked = expectTheSame(
      inputOf(byBothOdds, informed, { dataset, locked: true })
    )
    expect(open.every(({ exitTs }) => exitTs <= dataset.lockedFrom)).toBe(true)
    expect(locked.every(({ exitTs }) => exitTs > dataset.lockedFrom)).toBe(true)
    expect([...open, ...locked]).toEqual(
      everyTrade(inputOf(byBothOdds, informed))
    )
  })

  it("stays out of the news that runBacktest stays out of", () => {
    // Of the seven days of its quiet time the first was over when it became known.
    const event: KnownEvent = {
      id: "test",
      quietFrom: OPEN + 2 * DAY,
      quietTo: OPEN + 9 * DAY,
      knownFrom: OPEN + 3 * DAY,
    }
    // The last ten days are missing from the calendar: nobody knows what was due then.
    const calendar: CalendarDay[] = daily
      .slice(0, 50)
      .map(({ openTs, closeTs }, day) => ({
        from: openTs,
        to: closeTs,
        events: day === 3 ? [event] : [],
      }))
    const careful = ruleWith({ filters: { skipNews: true } })
    expect(expectTheSame(inputOf(careful, daily, { calendar }))).toHaveLength(
      60 - 6
    )
  })

  it("takes the fees, the prices and the pace it is given", () => {
    const markets = fairMarkets({
      seed: 3,
      count: 400,
      bars: 15,
      stepMs: 60_000,
    })
    const patient = ruleWith({
      order: { kind: "wait", offset: 1, cancelAfter: 120, cancelOnMove: 5 },
      exit: { after: 120 },
      maxEntries: 3,
    })
    const trades = expectTheSame(
      inputOf(patient, markets, {
        reaction: { kind: "hand", delayMs: 6_000 },
        fees: { kind: "quadratic", multiplier: 0.5 },
        bands: WHOLE_CENTS,
      })
    )
    expect(trades.length).toBeGreaterThan(200)
  })

  it("refuses what runBacktest refuses, in the same words", () => {
    const wrongKind = inputOf(ruleWith({ market: "above" }), daily)
    expect(() => everyTrade(wrongKind)).toThrow(
      "There is no data for this kind of market."
    )
    const backwards = inputOf(ruleWith(), daily, {
      reaction: { kind: "bot", delayMs: -1 },
    })
    expect(() => everyTrade(backwards)).toThrow(/zero or more/)
    expect(() => runBacktest(backwards)).toThrow(/zero or more/)
    for (const input of [wrongKind, backwards])
      expect(() => replayOn(input, daily)).toThrow(
        (() => {
          try {
            runBacktest(input)
          } catch (error) {
            return (error as Error).message
          }
          return "runBacktest did not refuse"
        })()
      )
  })

  it("leaves the money of a run out", () => {
    const input = inputOf(ruleWith(), daily)
    const trades = everyTrade(input)
    expect(everyTrade({ ...input, account: DEFAULT_ACCOUNT })).toEqual(trades)
    // An account that cannot trade stops the result in dollars, and no trade of the rule.
    const broke = { ...input, account: { ...DEFAULT_ACCOUNT, start: 0 } }
    expect(() => runBacktest(broke)).toThrow(/some money/)
    expect(everyTrade(broke)).toEqual(trades)
  })

  it("trades other markets with the trust that the real ones earned", () => {
    const input = inputOf(byBothOdds, informed)
    const real = everyTrade(input)
    const madeUp = withOldSignals(informed)
    // Learned on signals that say nothing, the trust is gone and the rule with it.
    const learnedAgain = everyTrade(inputOf(byBothOdds, madeUp))
    expect(learnedAgain.length).toBeLessThan(real.length * 0.2)
    // With the trust of the real markets it trades about as often as before.
    const trusted = replayOn(input, madeUp)
    expect(trusted.length).toBeGreaterThan(real.length * 0.7)
    expect(trusted.length).toBeLessThan(real.length * 1.3)
  })
})

describe("settledAgain", () => {
  it("settles a trade as a fair bet at the price it paid", () => {
    const yes = trade({ entryPrice: 6_000 })
    expect(settledAgain([yes], drawing(0.59))).toEqual([
      { ...yes, exitPrice: 10_000, pnl: 4_000 * CONTRACT - FEE },
    ])
    expect(settledAgain([yes], drawing(0.6))).toEqual([
      { ...yes, exitPrice: 0, pnl: -6_000 * CONTRACT - FEE },
    ])
    // NO at 30¢ wins 3 times in 10: when YES, at 70¢, does not.
    const no = trade({ side: "no", entryPrice: 3_000 })
    expect(settledAgain([no], drawing(0.69))).toEqual([
      { ...no, exitPrice: 0, pnl: -3_000 * CONTRACT - FEE },
    ])
    expect(settledAgain([no], drawing(0.7))).toEqual([
      { ...no, exitPrice: 10_000, pnl: 7_000 * CONTRACT - FEE },
    ])
  })

  it("leaves a trade alone that got out before the result", () => {
    const sold = trade({ exit: "target", exitPrice: 5_500, pnl: 30_000 })
    const draws = drawing(0.99)
    expect(settledAgain([sold], draws)).toEqual([sold])
    expect(draws.drawn).toBe(0)
  })

  it("decides trades that ended at the same moment with one draw", () => {
    const trades = [
      trade({ ticker: "A", entryPrice: 6_000 }),
      trade({ ticker: "B", entryPrice: 3_000 }),
      trade({ ticker: "C", side: "no", entryPrice: 6_000 }),
      trade({ ticker: "D", entryPrice: 3_000, exitTs: CLOSE + 1 }),
    ]
    // 0.5 for the first three: YES wins where it cost more than 50¢. Then 0.1 for the last.
    const draws = drawing(0.5, 0.1)
    expect(
      settledAgain(trades, draws).map(({ exitPrice }) => exitPrice)
    ).toEqual([10_000, 0, 10_000, 10_000])
    expect(draws.drawn).toBe(2)
  })

  it("gives a real trade its real profit when the result is the real one", () => {
    const trades = everyTrade(inputOf(ruleWith(), daily))
    expect(trades).toHaveLength(60)
    // YES wins below its price, so 0 lets it win and 0.9999 lets it lose.
    const asItWas = drawing(...trades.map(({ pnl }) => (pnl > 0 ? 0 : 0.9999)))
    expect(settledAgain(trades, asItWas)).toEqual(trades)
  })
})

describe("a trade that sold a part before the result", () => {
  /** Buys 3 YES at 50¢ in three minutes, sells 2 of them at 48¢ in two later ones, and holds 1 to the result. */
  const partlySold = (result: "yes" | "no"): BacktestTrade => {
    const odds = new Uint16Array(15).fill(4_900)
    odds.fill(7_000, 0, 3)
    odds.fill(2_000, 5, 7)
    const rule: Rule = {
      ...EVERY_MINUTE,
      entry: { kind: "edge", minEdge: 1, odds: "model" },
    }
    const bars = barsFrom(
      Array.from({ length: 15 }, (): Row => [48, 50]),
      { odds, result }
    )
    const trades = everyTrade(inputOf(rule, [bars]))
    expect(trades).toHaveLength(1)
    const [only] = trades
    if (!only) throw new Error("There is no trade.")
    return only
  }

  it("says how much of it was sold, and for what", () => {
    expect(partlySold("yes")).toMatchObject({
      exit: "result",
      qty: 3 * CONTRACT,
      sold: { qty: 2 * CONTRACT, received: 2 * CONTRACT * 4_800 },
    })
  })

  it("keeps what the sale brought when it is settled again", () => {
    const [won, lost] = [partlySold("yes"), partlySold("no")]
    expect(won.pnl - lost.pnl).toBe(1_000_000)
    for (const trade of [won, lost]) {
      expect(settledAgain([trade], drawing(0.1))).toEqual([won])
      expect(settledAgain([trade], drawing(0.9))).toEqual([lost])
      const { low, high } = luckOf([trade], createRandom(1), 200)
      expect([low, high]).toEqual([lost.pnl, won.pnl])
    }
  })

  it("is read by the luck check as if all of it had been held", () => {
    const whole = (result: "yes" | "no") =>
      heldToResult(
        [partlySold("yes")],
        [{ ticker: "TEST-1", closeTs: CLOSE, result }]
      )
    const { sold: _, ...bought } = partlySold("yes")
    const paid = bought.entryPrice * bought.qty + bought.fees
    expect(whole("yes")).toEqual([
      { ...bought, exitPrice: 10_000, pnl: 10_000 * bought.qty - paid },
    ])
    expect(whole("no")).toEqual([{ ...bought, exitPrice: 0, pnl: -paid }])
  })

  it("loses a cent on what it bought and on what it sold, and none on the result", () => {
    const won = partlySold("yes")
    const [worse] = withWorseFills([won])
    expect(won.pnl - (worse?.pnl ?? 0)).toBe(50_000)
    expect(worse?.sold?.received).toBe(2 * CONTRACT * 4_700)
  })
})

describe("heldToResult", () => {
  const ended = (result: "yes" | "no" | 3_000) => [
    { ticker: "TEST-1", closeTs: CLOSE, result },
  ]
  const stopped = trade({
    exit: "stop",
    exitTs: CLOSE - 60_000,
    exitPrice: 4_000,
    pnl: -100_000 - FEE,
  })

  it("pays a trade that got out early what its market paid at the close", () => {
    expect(heldToResult([stopped], ended("yes"))).toEqual([trade()])
    // NO of a market that was settled between yes and no gets the rest of the dollar.
    expect(heldToResult([{ ...stopped, side: "no" }], ended(3_000))).toEqual([
      trade({ side: "no", exitPrice: 7_000, pnl: 2_000 * CONTRACT - FEE }),
    ])
  })

  it("leaves a trade alone that was held, whole, to its result", () => {
    const held = [trade()]
    expect(heldToResult(held, [])[0]).toBe(held[0])
  })

  it("asks for the result of every trade that got out", () => {
    expect(() => heldToResult([stopped], [])).toThrow(
      "There is no result for the trade of TEST-1."
    )
  })
})

describe("standingAmong", () => {
  it("says how many made-up results a real one beat", () => {
    expect(standingAmong(5, [1, 2, 3, 9])).toEqual({
      runs: 4,
      rank: 2,
      beaten: 0.75,
    })
    expect(standingAmong(10, [1, 2, 3, 9])).toMatchObject({
      rank: 1,
      beaten: 1,
    })
    expect(standingAmong(0, [1, 2, 3, 9])).toMatchObject({ rank: 5, beaten: 0 })
  })

  it("counts one that is just as good as better", () => {
    expect(standingAmong(3, [1, 3, 3, 9])).toEqual({
      runs: 4,
      rank: 4,
      beaten: 0.25,
    })
  })

  it("has nothing to say without made-up results", () => {
    expect(standingAmong(3, [])).toEqual({ runs: 0, rank: 1, beaten: 0 })
  })
})

describe("luckBar", () => {
  it("asks a result to beat 976 of 1,000 runs after one try", () => {
    // With the real one, 25 of 1,001 are then as good or better: one in forty, which is one in twenty both ways.
    expect(luckBar(1, 1_000)).toBe(976)
    expect(luckBar(1, 39)).toBe(39)
    expect(luckBar(1, 38)).toBeNull()
    expect(luckBar(1, 0)).toBeNull()
  })

  it("asks for more after every try on the same data", () => {
    expect(luckBar(2, 1_000)).toBe(989)
    expect(luckBar(10, 1_000)).toBe(999)
    expect(luckBar(25, 1_000)).toBe(1_000)
    // After 26 tries a result that beats all 1,000 runs is not sure enough.
    expect(luckBar(26, 1_000)).toBeNull()
    expect(luckBar(26, 20_000)).toBe(19_982)
  })

  it("shares out the same chance as the bar of the result itself", () => {
    for (const tries of [1, 2, 10, 50, 500]) {
      const runs = 40 * tries * 250 - 1
      const needed = luckBar(tries, runs)
      // That many of the runs lie below a result that is `errorsForTries` standard errors above the middle.
      expect((needed ?? 0) / (runs + 1)).toBeCloseTo(
        normCdf(errorsForTries(tries)),
        6
      )
    }
  })

  it("takes a whole number of tries, and one at least", () => {
    for (const tries of [0, -1, 1.5, Number.NaN])
      expect(() => luckBar(tries, 1_000)).toThrow(
        "The number of tries has to be a whole number, and at least one."
      )
  })
})

describe("luckRuns", () => {
  it("is 1,000 runs for the first tries, and more as the bar rises", () => {
    expect([1, 5, 6, 10, 50, 100, 5_000].map(luckRuns)).toEqual([
      1_000, 1_000, 1_200, 2_000, 10_000, 20_000, 20_000,
    ])
  })

  it("is enough to tell for 500 tries, with room for runs that do as well up to 100", () => {
    for (const tries of [1, 2, 5, 6, 25, 26, 99, 100]) {
      const runs = luckRuns(tries)
      // Five runs at least may do as well, the real one among them.
      expect(runs - (luckBar(tries, runs) ?? 0)).toBeGreaterThanOrEqual(4)
    }
    expect(luckBar(500, luckRuns(500))).toBe(20_000)
    expect(luckBar(501, luckRuns(501))).toBeNull()
  })
})

describe("luckOf", () => {
  it("is what settledAgain adds up to", () => {
    const trades = everyTrade(inputOf(ruleWith(), daily))
    const once = luckOf(trades, createRandom(5), 1)
    const again = settledAgain(trades, createRandom(5))
    expect(once.middle).toBe(again.reduce((sum, { pnl }) => sum + pnl, 0))
    expect(once).toMatchObject({ runs: 1, low: once.middle, high: once.middle })
  })

  it("loses the fees on average, and nothing else", () => {
    const trades = everyTrade(inputOf(ruleWith(), daily))
    const luck = luckOf(trades, createRandom(1), 2_000)
    expect(luck).toMatchObject({ early: 0, qty: 60 * CONTRACT })
    expect(luck.real).toBe(40 * WIN + 20 * LOSS)
    // 60 fair bets of 50¢ each: one standard deviation of their sum is $3.87.
    expect(luck.middle).toBeGreaterThan(-60 * FEE - 500_000)
    expect(luck.middle).toBeLessThan(-60 * FEE + 500_000)
    expect(luck.low).toBeLessThan(-60 * FEE - 5_000_000)
    expect(luck.high).toBeGreaterThan(-60 * FEE + 5_000_000)
    // Two wins in three at 50¢ is more than luck gives: 2.6 standard deviations.
    expect(luck.beaten).toBeGreaterThan(0.98)
    expect(luck.rank).toBeLessThan(40)
  })

  it("keeps what trades made that got out before the result", () => {
    const sold = trade({ exit: "stop", exitPrice: 4_000, pnl: -120_000 })
    expect(luckOf([sold, sold], createRandom(1), 10)).toEqual({
      runs: 10,
      rank: 11,
      beaten: 0,
      tries: 1,
      // Ten runs cannot show one chance in forty.
      needed: null,
      early: 2,
      qty: 2 * CONTRACT,
      real: -240_000,
      low: -240_000,
      middle: -240_000,
      high: -240_000,
    })
  })

  it("puts trades that were fair bets anywhere among the made-up runs", () => {
    // Twenty sets of 300 trades at prices from 10¢ to 90¢, each won as often as its price says.
    const random = createRandom(4)
    const places = Array.from({ length: 20 }, () => {
      const trades = Array.from({ length: 300 }, (_, i) => {
        const entryPrice = 1_000 + 100 * Math.floor(81 * random.uniform())
        const won = random.uniform() * 10_000 < entryPrice
        return trade({
          ticker: `TEST-${i}`,
          exitTs: CLOSE + i,
          entryPrice,
          exitPrice: won ? 10_000 : 0,
          fees: 0,
          pnl: ((won ? 10_000 : 0) - entryPrice) * CONTRACT,
        })
      })
      return luckOf(trades, random, 200).beaten
    })
    // Now high, now low, and half of the runs beaten on average.
    expect(Math.min(...places)).toBeLessThan(0.2)
    expect(Math.max(...places)).toBeGreaterThan(0.8)
    const average = places.reduce((sum, one) => sum + one, 0) / places.length
    expect(average).toBeGreaterThan(0.35)
    expect(average).toBeLessThan(0.65)
  })

  it("does not put a rule without an edge above the made-up runs", () => {
    const markets = fairMarkets({
      seed: 11,
      count: 2_000,
      bars: 15,
      stepMs: 60_000,
    })
    // It buys at a fair price plus half the spread, so it does a little worse than luck.
    const trades = everyTrade(inputOf(ruleWith(), markets))
    expect(trades).toHaveLength(2_000)
    expect(luckOf(trades, createRandom(2), 1_000).beaten).toBeLessThan(0.5)
  })

  it("puts a rule that knows more than the price above them all", () => {
    const trades = everyTrade(inputOf(byBothOdds, informed))
    expect(luckOf(trades, createRandom(2), 1_000)).toMatchObject({
      rank: 1,
      beaten: 1,
    })
  })

  it("draws the same runs from the same seed", () => {
    const trades = everyTrade(inputOf(ruleWith(), daily))
    expect(luckOf(trades, createRandom(9), 100)).toEqual(
      luckOf(trades, createRandom(9), 100)
    )
    expect(luckOf(trades, createRandom(9), 100)).not.toEqual(
      luckOf(trades, createRandom(10), 100)
    )
  })
})

describe("the luck check of a rule that gets out before the result", () => {
  /**
   * 600 contracts that are each bought at 50¢, and half of them end YES: no entry is
   * better than a fair bet. In 500 of them the bid then moves to `moved`, and the rule
   * gets out. Of those, `movedWins` in every 5 end YES. The other 100 are held.
   */
  const evenEntries = (
    moved: number,
    movedWins: number,
    heldResult: "yes" | "no"
  ): MarketBars[] =>
    Array.from({ length: 600 }, (_, i) => {
      const isHeld = i % 6 === 0
      // The place of a contract among those in which the price moves.
      const place = i - Math.floor(i / 6) - 1
      return barsFrom(
        Array.from({ length: 15 }, (_, bar): Row =>
          isHeld || bar < 2 ? [48, 50] : [moved, moved + 2]
        ),
        {
          ticker: `TEST-${i}`,
          openTs: OPEN + i * 15 * 60_000,
          result: isHeld ? heldResult : place % 5 < movedWins ? "yes" : "no",
        }
      )
    })

  const checksOf = (exit: Partial<Rule["exit"]>, markets: MarketBars[]) => {
    // A contract that costs 20¢ or more can fall by 10¢.
    const rule = ruleWith({ filters: { price: { min: 20, max: 90 } }, exit })
    return runChecks(inputOf(rule, markets), { runs: 400 })
  }

  it("does not call a stop more than luck, which keeps only the winners", () => {
    // 100 held trades win 50¢, 500 lose 10¢ at the stop: nothing, before fees.
    const { luck, real } = checksOf({ stop: 10 }, evenEntries(40, 2, "yes"))
    expect(real.trades).toBe(600)
    expect(luck.early).toBe(500)
    // Both came out even before fees, and the fees count alike for both.
    expect(luck.real).toBe(real.pnl)
    expect(luck.beaten).toBeGreaterThan(0.3)
    expect(luck.beaten).toBeLessThan(0.7)
  })

  it("does not fail a target for keeping only the losers", () => {
    // 500 trades win 10¢ at the target, 100 held ones lose 50¢: nothing, before fees.
    const { luck, real } = checksOf(
      { target: 10, targetStyle: "take" },
      evenEntries(60, 3, "no")
    )
    expect(real.trades).toBe(600)
    expect(luck.early).toBe(500)
    expect(luck.beaten).toBeGreaterThan(0.3)
    expect(luck.beaten).toBeLessThan(0.7)
  })
})

describe("readsSignals", () => {
  it("is true for a rule that reads more than Kalshi's prices", () => {
    const reading: Partial<Rule>[] = [
      { entry: { kind: "edge", minEdge: 1, odds: "model" } },
      { entry: { kind: "edge", minEdge: 1, odds: "blended" } },
      { entry: { kind: "bitcoin_move", bps: 2, seconds: 60, stance: "fade" } },
      { entry: { kind: "last_window", sd: 1, stance: "follow" } },
      {
        entry: {
          kind: "big_orders",
          dollars: 500,
          seconds: 60,
          stance: "follow",
        },
      },
      { size: { kind: "kelly", fraction: 0.5, bankroll: 100, cap: null } },
      { order: { kind: "wait", offset: 1, cancelAfter: 60, cancelOnMove: 5 } },
    ]
    for (const changes of reading)
      expect(readsSignals(ruleWith(changes))).toBe(true)
  })

  it("is false for a rule that goes by the price alone", () => {
    const blind: Partial<Rule>[] = [
      {},
      { entry: { kind: "leader", pick: "leader" } },
      { entry: { kind: "price_move", move: 3, seconds: 60, stance: "fade" } },
      {
        order: { kind: "wait", offset: 1, cancelAfter: 60, cancelOnMove: null },
      },
    ]
    for (const changes of blind)
      expect(readsSignals(ruleWith(changes))).toBe(false)
  })
})

describe("withOldSignals", () => {
  const yesterday = barsFrom(
    [
      [39, 41, 38, 42],
      [39, 41],
      [39, 41],
    ],
    {
      ticker: "OLD",
      odds: Uint16Array.of(5_000, 4_000, 4_500),
      bigNet: Float32Array.of(1, 2, 3),
      index: Float64Array.of(101, 102, 103),
      history: new Float64Array(30).fill(100),
      expectedMove: 12,
      lastWindowSd: -2,
      result: "yes",
    }
  )
  const today = barsFrom(
    [
      [49, 51, 45, 55],
      [59, 61],
      [0, 61],
    ],
    {
      ticker: "NEW",
      openTs: OPEN + DAY,
      odds: Uint16Array.of(9_000, 9_000, 9_000),
      bigNet: Float32Array.of(7, 8, 9),
      index: Float64Array.of(201, 202, 203),
      history: new Float64Array(30).fill(200),
      expectedMove: 30,
      lastWindowSd: 3,
      result: "no",
    }
  )

  it("keeps a market's prices and result, and reads what was known a day earlier", () => {
    const [, made] = withOldSignals([yesterday, today])
    expect(made).toEqual({
      ...today,
      // At 40¢ we said 50%: 0.405 log-odds more. That much more than 50¢ is 60%.
      // Then we agreed with the price, so we agree with today's 60¢.
      // And where today has no price, there are no odds.
      odds: Uint16Array.of(6_000, 6_000, 0),
      bigNet: yesterday.bigNet,
      index: yesterday.index,
      history: yesterday.history,
      expectedMove: 12,
      lastWindowSd: -2,
    })
  })

  it("leaves a market without signals when nothing was open a day earlier", () => {
    const [made] = withOldSignals([yesterday, today])
    expect(made).toEqual({
      ...yesterday,
      odds: new Uint16Array(3),
      bigNet: new Float32Array(3),
      index: new Float64Array(3),
      history: new Float64Array(30),
      expectedMove: null,
      lastWindowSd: null,
    })
  })

  it("has no odds where the old market had no price or no odds", () => {
    const blank = {
      ...yesterday,
      bid: Uint16Array.of(0, 3_900, 3_900),
      odds: Uint16Array.of(5_000, 0, 4_500),
    }
    const [, made] = withOldSignals([blank, today])
    expect(made?.odds).toEqual(Uint16Array.of(0, 0, 0))
  })

  it("goes back as many days as it is told", () => {
    const lastWeek = { ...yesterday, openTs: OPEN - 6 * DAY, lastWindowSd: 7 }
    const markets = [lastWeek, yesterday, today]
    const sdOf = (days: number) =>
      withOldSignals(markets, days).map(({ lastWindowSd }) => lastWindowSd)
    expect(sdOf(1)).toEqual([null, null, -2])
    expect(sdOf(7)).toEqual([null, null, 7])
    expect(sdOf(6)).toEqual([null, 7, null])
  })

  it("never reads signals from later days", () => {
    expect(() => withOldSignals([yesterday, today], -1)).toThrow(
      "Old signals are zero or more days old."
    )
    expect(() => withOldSignals([yesterday, today], NaN)).toThrow(
      /zero or more/
    )
    // Zero days old are a market's own signals, moved by nothing.
    expect(withOldSignals([yesterday], 0)).toEqual([yesterday])
  })

  it("finds the earlier market among everything at hand", () => {
    const [made] = withOldSignals([today], 1, [yesterday, today])
    expect(made?.lastWindowSd).toBe(-2)
    expect(withOldSignals([today])[0]?.lastWindowSd).toBeNull()
  })

  it("only takes a market of the same kind, pace and length", () => {
    const others: Partial<MarketBars>[] = [
      { kind: "above" },
      { stepMs: 30_000 },
      { odds: new Uint16Array(4) },
      { openTs: OPEN + 60_000 },
    ]
    for (const changes of others) {
      const [, made] = withOldSignals([{ ...yesterday, ...changes }, today])
      expect(made?.lastWindowSd).toBeNull()
    }
  })

  it("pairs the price levels of an hour in the order of their prices", () => {
    const level = (
      ticker: string,
      floorStrike: number,
      day: number
    ): MarketBars => ({
      ...yesterday,
      kind: "above",
      ticker,
      floorStrike,
      openTs: OPEN + day * DAY,
      lastWindowSd: floorStrike,
    })
    const old = [level("B", 50_500, 0), level("A", 49_000, 0)]
    const now = [
      level("Z", 50_000, 1),
      level("Y", 51_000, 1),
      level("X", 52_000, 1),
    ]
    const made = withOldSignals([...old, ...now]).slice(2)
    // The lowest goes with the lowest. With more levels than a day earlier, it starts again.
    expect(made.map(({ lastWindowSd }) => lastWindowSd)).toEqual([
      49_000, 50_500, 49_000,
    ])
  })
})

describe("walkForward", () => {
  // The first day is 28 December 2026: four days of December, then January from day 4, February from day 35.
  it("gives each month on its own", () => {
    const days = daysOn({
      ...steady(0, 4, 300_000),
      ...steady(4, 35, -100_000),
      ...steady(35, 41, 200_000),
    })
    const { blocks, profitable, worst } = walkForward(days)
    expect(blocks.map(({ from, to }) => [from, to])).toEqual([
      ["2026-12-28", "2026-12-31"],
      ["2027-01-01", "2027-01-31"],
      ["2027-02-01", "2027-02-06"],
    ])
    expect(blocks.map(({ stats }) => [stats.trades, stats.pnl])).toEqual([
      [4, 1_200_000],
      [31, -3_200_000],
      [6, 1_200_000],
    ])
    expect(profitable).toBeCloseTo(2 / 3, 12)
    expect(worst).toBe(blocks[1])
  })

  it("gives each block of so many days, counted from the first trade", () => {
    const days = daysOn({
      2: 100_000,
      3: 100_000,
      8: -50_000,
      9: 100_000,
      30: 0,
    })
    const { blocks, profitable, worst } = walkForward(days, 7)
    expect(blocks.map(({ from, to, stats }) => [from, to, stats.pnl])).toEqual([
      ["2026-12-30", "2027-01-05", 150_000],
      ["2027-01-06", "2027-01-06", 100_000],
      ["2027-01-27", "2027-01-27", 0],
    ])
    expect(profitable).toBeCloseTo(2 / 3, 12)
    expect(worst?.from).toBe("2027-01-27")
  })

  it("says that the later half held up", () => {
    const walk = walkForward(daysOn(steady(0, 40, 300_000)))
    expect(walk.earlier).toMatchObject({ days: 20, net: 3_000 })
    expect(walk.later).toMatchObject({ days: 20, net: 3_000 })
    expect(walk.halves.drop).toBe(0)
    expect(walk.holds).toBe("yes")
  })

  it("says that the later half made less than chance allows", () => {
    const walk = walkForward(
      daysOn({
        ...{ 0: 200_000, 1: 400_000, 2: 200_000, 3: 400_000, 4: 300_000 },
        ...{ 5: 0, 6: 200_000, 7: 0, 8: 200_000, 9: 100_000 },
      })
    )
    expect(walk.earlier.net).toBe(3_000)
    expect(walk.later.net).toBe(1_000)
    expect(walk.halves.drop).toBe(2_000)
    // Each half is off by 447 at one standard error, both together by 632. Eight
    // degrees of freedom take 2.306 of those.
    expect(walk.halves.margin).toBeCloseTo(2.306004 * Math.sqrt(400_000), 2)
    expect(walk.holds).toBe("weaker")
  })

  it("says that the later half lost money", () => {
    const walk = walkForward(
      daysOn({ ...steady(0, 10, 300_000), ...steady(10, 20, -50_000) })
    )
    expect(walk.later.net).toBe(-500)
    expect(walk.holds).toBe("no")
  })

  it("does not compare halves of fewer than five days", () => {
    const walk = walkForward(
      daysOn({ ...steady(0, 4, 300_000), ...steady(4, 9, -300_000) })
    )
    expect(walk.earlier.days).toBe(4)
    expect(walk.holds).toBe("too_few")
  })

  it("has nothing to say without a trade", () => {
    expect(walkForward([])).toMatchObject({
      blocks: [],
      profitable: 0,
      worst: null,
      holds: "too_few",
    })
  })

  it("takes days in any order, also split in two", () => {
    const days = daysOn(steady(0, 12, 100_000))
    const mixed = [...days.slice(6), ...days.slice(0, 6), ...days.slice(3, 5)]
    const twice = daysOn({ ...steady(0, 12, 100_000), 3: 400_000, 4: 0 })
    expect(walkForward(mixed).blocks[0]?.stats.pnl).toBe(
      walkForward(twice).blocks[0]?.stats.pnl
    )
    expect(walkForward(mixed).blocks.map(({ from }) => from)).toEqual([
      "2026-12-28",
      "2027-01-01",
    ])
  })

  it("refuses a block that is no whole number of days", () => {
    expect(() => walkForward([], 0)).toThrow(/whole number of days/)
    expect(() => walkForward([], 2.5)).toThrow(/whole number of days/)
  })
})

describe("edgeOverTime", () => {
  /** The same profit on each day from `from` to just before `to`. */
  const flat = (from: number, to: number, pnl: Micros) =>
    Object.fromEntries(
      Array.from({ length: to - from }, (_, i) => [from + i, pnl])
    )

  it("follows what a contract made over the 30 days up to each day", () => {
    const days = daysOn({
      ...flat(0, 30, 100_000),
      ...flat(30, 60, -100_000),
    })
    const { points, now, best } = edgeOverTime(days)
    expect(points).toHaveLength(31)
    points.forEach((point, i) => {
      const { net, margin, trades, pnl } = summarizeDays(days.slice(i, i + 30))
      expect(point).toEqual({
        ...{ day: days[i + 29]?.day, days: 30 },
        ...{ net, margin, trades, pnl },
      })
    })
    expect(points[0]).toMatchObject({ day: "2027-01-26", net: 1_000 })
    // Fifteen good days and fifteen bad ones.
    expect(points[15]).toMatchObject({ day: "2027-02-10", net: 0 })
    expect(points[30]).toMatchObject({
      ...{ day: "2027-02-25", net: -1_000, margin: 0 },
    })
    expect(now).toBe(points[30])
    expect(best).toBe(points[0])
  })

  it("lets no lucky first days be the best it ever was", () => {
    const days = daysOn({ 0: 9_000_000, ...flat(1, 60, 100_000) })
    const { points, best } = edgeOverTime(days)
    // The first day made 90 times as much. It counts as one day of the first 30.
    expect(points[0]).toMatchObject({ day: "2027-01-26", days: 30 })
    expect(best).toBe(points[0])
    expect(best?.net).toBeCloseTo((90_000 + 29 * 1_000) / 30, 6)
  })

  it("has a point for a day without a trade, because an old day leaves its window", () => {
    const { points } = edgeOverTime(
      daysOn({ ...flat(0, 5, 100_000), ...flat(5, 7, 300_000), 9: 300_000 }),
      7
    )
    expect(points.map(({ day, days, pnl }) => [day, days, pnl])).toEqual([
      ["2027-01-03", 7, 1_100_000],
      ["2027-01-04", 6, 1_000_000],
      ["2027-01-05", 5, 900_000],
      ["2027-01-06", 5, 1_100_000],
    ])
  })

  it("has no point for a day with fewer than five days of trades behind it", () => {
    const { points, now, best } = edgeOverTime(
      daysOn({ ...flat(0, 7, 100_000), ...flat(20, 27, 100_000) }),
      7
    )
    expect(points.map(({ day, days }) => [day, days])).toEqual([
      ["2027-01-03", 7],
      ["2027-01-04", 6],
      ["2027-01-05", 5],
      ["2027-01-21", 5],
      ["2027-01-22", 6],
      ["2027-01-23", 7],
    ])
    expect(now).toBe(points[5])
    // All of them made the same. The newest says when it was last that good.
    expect(best).toBe(points[5])
    for (const few of [[], daysOn(flat(0, 4, 100_000))])
      expect(edgeOverTime(few, 4)).toEqual({
        points: [],
        now: null,
        best: null,
      })
  })

  it("goes from the first to the last day of the data, not of the trades", () => {
    const days = daysOn(flat(3, 10, 100_000))
    const { points, now, best } = edgeOverTime(days, 7, {
      from: "2026-12-28",
      until: "2027-01-12",
    })
    // The window of 2 January holds four days with a trade, too few for a point.
    expect(points.map(({ day }) => day)).toEqual([
      ...["2027-01-04", "2027-01-05", "2027-01-06", "2027-01-07"],
      "2027-01-08",
    ])
    // Nothing traded in the days before the end, so nothing says what a contract makes now.
    expect(now).toBeNull()
    expect(best).toBe(points.at(-1))
  })
})

describe("fadingOf", () => {
  it("says that the newest 30 days made less than chance allows", () => {
    const fading = fadingOf(
      daysOn({ ...steady(0, 40, 100_000), ...steady(40, 70, -50_000) })
    )
    expect(fading.before).toMatchObject({ days: 40, net: 1_000 })
    expect(fading.recent).toMatchObject({ days: 30, net: -500 })
    expect(fading.drop).toBe(1_500)
    expect(fading.margin).toBeLessThan(1_500)
    expect(fading.answer).toBe("fading")
  })

  it("says that they held when the difference could be chance", () => {
    const profits = steady(0, 70, 100_000)
    const lower = { ...profits, 69: (profits[69] ?? 0) - 300_000 }
    const fading = fadingOf(daysOn(lower))
    expect(fading.drop).toBe(100)
    expect(fading.margin).toBeGreaterThan(100)
    expect(fading.answer).toBe("holding")
    // More in the newest days is never fading.
    const higher = fadingOf(
      daysOn({ ...steady(0, 40, 0), ...steady(40, 70, 900_000) })
    )
    expect(higher).toMatchObject({ drop: -9_000, answer: "holding" })
  })

  it("does not say with fewer than five days on one side", () => {
    const few = fadingOf(
      daysOn({ ...steady(0, 40, 100_000), ...steady(66, 70, -900_000) })
    )
    expect(few.recent.days).toBe(4)
    expect(few.answer).toBe("too_few")
    expect(fadingOf(daysOn(steady(0, 20, 100_000))).answer).toBe("too_few")
    expect(fadingOf([])).toMatchObject({ answer: "too_few", drop: 0 })
  })

  it("counts the newest days back from the end of the data", () => {
    const days = daysOn({
      ...steady(0, 40, 100_000),
      ...steady(40, 50, -50_000),
    })
    // The last trade was on 15 February. To the data's end on 10 March it made none.
    expect(fadingOf(days, 30)).toMatchObject({
      before: { days: 20 },
      recent: { days: 30 },
    })
    expect(fadingOf(days, 30, "2027-03-10")).toMatchObject({
      before: { days: 43 },
      recent: { days: 7 },
    })
    expect(fadingOf(days, 30, "2027-04-10")).toMatchObject({
      recent: { days: 0, trades: 0 },
      answer: "too_few",
    })
  })

  it("takes a window of any length", () => {
    const days = daysOn({
      ...steady(0, 20, 100_000),
      ...steady(20, 30, -50_000),
    })
    expect(fadingOf(days, 10)).toMatchObject({
      before: { days: 20 },
      recent: { days: 10 },
      answer: "fading",
    })
  })
})

describe("withLaterFills", () => {
  it("lets every order arrive a second later, or as much as is said", () => {
    const input = inputOf(ruleWith(), daily)
    expect(withLaterFills(input)).toEqual({
      ...input,
      reaction: { kind: "bot", delayMs: 1_250 },
    })
    expect(withLaterFills(input, 5_000).reaction.delayMs).toBe(5_250)
    expect(input.reaction).toBe(BOT_REACTION)
  })

  it("pays what the bars show by the time the order arrives", () => {
    // YES costs 50¢ at the end of the third bar and 60¢ a minute later. Until that
    // minute is over the bars show 50¢, and an order pays that, however late it is.
    const rising = Array.from({ length: 60 }, (_, day) =>
      barsFrom(
        [
          [0, 0],
          [0, 0],
          [48, 50],
          ...Array.from({ length: 12 }, () => [58, 60] as const),
        ],
        { ticker: `TEST-${day}`, openTs: OPEN + day * DAY }
      )
    )
    const paid = (trades: readonly BacktestTrade[]) => [
      trades.length,
      ...new Set(trades.map(({ entryPrice }) => entryPrice)),
    ]
    const upToTen = ruleWith({ order: { kind: "take", maxSlippage: 10 } })
    const withRoom = inputOf(upToTen, rising)
    expect(paid(everyTrade(withRoom))).toEqual([60, 5_000])
    expect(paid(everyTrade(withLaterFills(withRoom, 30_000)))).toEqual([
      60, 5_000,
    ])
    // A minute later the bars show 60¢, and the order pays them.
    expect(paid(everyTrade(withLaterFills(withRoom, 60_000)))).toEqual([
      60, 6_000,
    ])
    // An order that may pay no more than the 50¢ it saw finds 60¢ then and buys
    // nothing. The rule looks again and pays the 60¢ that stay.
    const noRoom = inputOf(ruleWith(), rising)
    expect(paid(everyTrade(noRoom))).toEqual([60, 5_000])
    expect(paid(everyTrade(withLaterFills(noRoom, 60_000)))).toEqual([
      60, 6_000,
    ])
    // Half a minute later it pays its 50¢: inside a bar no order misses for its
    // price. That is the kind end.
    expect(paid(everyTrade(withLaterFills(noRoom, 30_000)))).toEqual([
      60, 5_000,
    ])
    // The hard end takes the move as done before the order. It buys nothing, and
    // the rule looks again and pays the 60¢ that stay.
    const hard = laterFills(noRoom, 30_000)
    expect(paid(hard.trades)).toEqual([60, 6_000])
    expect(hard.missed.orders).toBe(60)
  })
})

describe("laterFills", () => {
  /** One market a day in which YES costs 48¢ to 50¢ for the first minute, and what is given after it. */
  const moving = (then: Row, changes: Partial<MarketBars> = {}): MarketBars[] =>
    Array.from({ length: 3 }, (_, day) =>
      barsFrom([[48, 50], ...Array.from({ length: 14 }, () => then)], {
        ticker: `TEST-${day}`,
        openTs: OPEN + day * DAY,
        ...changes,
      })
    )
  const NOTHING_MISSED = { orders: 0, qty: 0, paper: 0 }
  const paid = (trades: readonly BacktestTrade[]) =>
    trades.map(({ entryPrice, pnl }) => [entryPrice, pnl])
  /** The run a second later as the replay has it: every order fills. */
  const plainly = (input: BacktestInput) => everyTrade(withLaterFills(input))

  it("buys nothing with an order that allows no more than the price it saw, once that price is gone", () => {
    // YES costs 50¢ when the rule decides and 55¢ a minute later.
    const input = inputOf(ruleWith(), moving([53, 55]))
    // The bars still show 50¢ when the order arrives, so the replay fills there.
    expect(paid(everyTrade(input))).toEqual([
      [5_000, WIN],
      [5_000, WIN],
      [5_000, WIN],
    ])
    expect(paid(plainly(input))).toEqual(paid(everyTrade(input)))
    // Here the three orders find nothing at 50¢. A minute later the rule sees
    // that it holds nothing, and at its next look it pays the 55¢ that stay.
    const { trades, missed } = laterFills(input)
    expect(missed).toEqual({ orders: 3, qty: 3 * CONTRACT, paper: 3 * WIN })
    expect(trades.map(({ entryPrice }) => entryPrice)).toEqual([
      5_500, 5_500, 5_500,
    ])
    expect(trades.map(({ entryTs }) => entryTs - OPEN)).toEqual([
      3 * 60_000 + 1_250,
      DAY + 3 * 60_000 + 1_250,
      2 * DAY + 3 * 60_000 + 1_250,
    ])
  })

  it("never buys while the price keeps running away from it", () => {
    // Five cents more every minute, from 50¢ up to 95¢. The rule pays 90¢ at most.
    const running = Array.from({ length: 3 }, (_, day) =>
      barsFrom(
        Array.from({ length: 15 }, (_, bar) => {
          const ask = Math.min(95, 50 + 5 * bar)
          return [ask - 2, ask] as const
        }),
        { ticker: `TEST-${day}`, openTs: OPEN + day * DAY }
      )
    )
    const input = inputOf(ruleWith(), running)
    expect(plainly(input).map(({ entryPrice }) => entryPrice)).toEqual([
      5_000, 5_000, 5_000,
    ])
    const { trades, missed } = laterFills(input)
    expect(trades).toEqual([])
    // An order every other minute, at 50¢, 60¢ and so on up to 90¢: five in each market.
    expect(missed).toMatchObject({ orders: 15, qty: 15 * CONTRACT })
    // Each of them would have won. At 50¢ that is 48.25¢ after the fee, at 90¢ still more than 9¢.
    expect(missed.paper).toBeGreaterThan(15 * 90_000)
    expect(missed.paper).toBeLessThan(15 * WIN)
  })

  it("says what the missed orders would have made, won or lost", () => {
    const lost = inputOf(ruleWith(), moving([53, 55], { result: "no" }))
    expect(laterFills(lost).missed).toEqual({
      orders: 3,
      qty: 3 * CONTRACT,
      paper: 3 * LOSS,
    })
    const five = ruleWith({ size: { kind: "contracts", contracts: 5 } })
    const larger = inputOf(five, moving([53, 55]))
    const asItIs = everyTrade(larger)
    expect(asItIs.map(({ qty }) => qty)).toEqual([500, 500, 500])
    // Just what the same orders make in the run that fills them at the price they saw.
    expect(laterFills(larger).missed).toEqual({
      orders: 3,
      qty: 1_500,
      paper: asItIs.reduce((sum, { pnl }) => sum + pnl, 0),
    })
  })

  it("counts a missed order at what the market paid when it settled between yes and no", () => {
    // YES paid 80¢ here. Bought at the 50¢ it saw, a YES contract made 30¢ less the fee.
    const between = inputOf(ruleWith(), moving([53, 55], { result: 8_000 }))
    const asItIs = everyTrade(between)
    expect(paid(asItIs)).toEqual([
      [5_000, 30 * CENT * CONTRACT - FEE],
      [5_000, 30 * CENT * CONTRACT - FEE],
      [5_000, 30 * CENT * CONTRACT - FEE],
    ])
    expect(laterFills(between).missed).toEqual({
      orders: 3,
      qty: 3 * CONTRACT,
      paper: 3 * (30 * CENT * CONTRACT - FEE),
    })
    // NO cost 52¢ and got the 20¢ that were left of the dollar.
    const buysNo = ruleWith({ entry: { kind: "always", side: "no" } })
    const forNo = inputOf(buysNo, moving([43, 45], { result: 8_000 }))
    const [first] = everyTrade(forNo)
    expect(first).toMatchObject({ side: "no", entryPrice: 5_200 })
    const each = (2_000 - 5_200) * CONTRACT - (first?.fees ?? 0)
    expect(first?.pnl).toBe(each)
    expect(laterFills(forNo).missed).toEqual({
      orders: 3,
      qty: 3 * CONTRACT,
      paper: 3 * each,
    })
  })

  it("fills the order when its price stayed or came back", () => {
    for (const then of [
      [48, 50],
      [43, 45],
    ] as const) {
      const input = inputOf(ruleWith(), moving(then))
      const { trades, missed } = laterFills(input)
      expect(trades).toHaveLength(3)
      expect(trades).toEqual(plainly(input))
      expect(missed).toEqual(NOTHING_MISSED)
    }
  })

  it("fills an order that has room for a step, wherever the price went", () => {
    const withRoom = ruleWith({ order: { kind: "take", maxSlippage: 1 } })
    const input = inputOf(withRoom, moving([73, 75]))
    const { trades, missed } = laterFills(input)
    expect(trades).toHaveLength(3)
    expect(trades).toEqual(plainly(input))
    expect(missed).toEqual(NOTHING_MISSED)
  })

  it("fills an order that may pay up to 10¢ more, at the price that the bars show", () => {
    const upToTen = ruleWith({ order: { kind: "take", maxSlippage: 10 } })
    // The minute that ends at 75¢ is not over when the order arrives. Until then the bars show 50¢.
    const fast = inputOf(upToTen, moving([73, 75]))
    expect(everyTrade(fast).map(({ entryPrice }) => entryPrice)).toEqual([
      5_000, 5_000, 5_000,
    ])
    expect(laterFills(fast).missed).toEqual(NOTHING_MISSED)
    expect(paid(laterFills(fast).trades)).toEqual([
      [5_000, WIN],
      [5_000, WIN],
      [5_000, WIN],
    ])
    // The same with a minute that ends at 55¢.
    const slow = inputOf(upToTen, moving([53, 55]))
    expect(laterFills(slow).missed).toEqual(NOTHING_MISSED)
    expect(paid(laterFills(slow).trades)).toEqual([
      [5_000, WIN],
      [5_000, WIN],
      [5_000, WIN],
    ])
    // The same order with no room buys nothing at 50¢ in either market.
    for (const input of [fast, slow])
      expect(laterFills({ ...input, rule: ruleWith() }).missed.orders).toBe(3)
  })

  it("counts a price as gone when nobody is left to sell", () => {
    const input = inputOf(ruleWith(), moving([98, 0]))
    expect(laterFills(input)).toEqual({
      trades: [],
      missed: { orders: 3, qty: 3 * CONTRACT, paper: 3 * WIN },
    })
  })

  it("has nothing to say about the last price of a market", () => {
    // The rule may only buy in the last minute, and no bar comes after that one.
    const lastMinute = ruleWith({
      filters: { secondsLeft: { min: 0, max: 60 } },
    })
    const input = inputOf(lastMinute, moving([53, 55]))
    const { trades, missed } = laterFills(input)
    expect(trades).toEqual(plainly(input))
    expect(missed).toEqual(NOTHING_MISSED)
  })

  it("does the same for the side that buys NO", () => {
    const buysNo = ruleWith({ entry: { kind: "always", side: "no" } })
    // NO costs 52¢ when the rule decides. The bid for YES falls, so NO costs 57¢ a minute later.
    const dearer = inputOf(buysNo, moving([43, 45]))
    const asItIs = everyTrade(dearer)
    expect(asItIs.map(({ side, entryPrice }) => [side, entryPrice])).toEqual([
      ["no", 5_200],
      ["no", 5_200],
      ["no", 5_200],
    ])
    const later = laterFills(dearer)
    expect(later.missed).toEqual({
      orders: 3,
      qty: 3 * CONTRACT,
      paper: asItIs.reduce((sum, { pnl }) => sum + pnl, 0),
    })
    // A minute later the rule pays the 57¢ that stay.
    expect(
      later.trades.map(({ side, entryPrice }) => [side, entryPrice])
    ).toEqual([
      ["no", 5_700],
      ["no", 5_700],
      ["no", 5_700],
    ])
    // And where NO got cheaper, the order fills.
    const cheaper = inputOf(buysNo, moving([53, 55]))
    expect(laterFills(cheaper).trades).toEqual(plainly(cheaper))
    expect(laterFills(cheaper).missed).toEqual(NOTHING_MISSED)
  })

  it("leaves an order that gets out as the replay has it", () => {
    // Bought at 50¢. Then the bid falls to 40¢ and on to 30¢: the stop sells into a falling price.
    const falling = Array.from({ length: 3 }, (_, day) =>
      barsFrom(
        [
          [48, 50],
          [48, 50],
          [40, 42],
          ...Array.from({ length: 12 }, () => [30, 32] as const),
        ],
        { ticker: `TEST-${day}`, openTs: OPEN + day * DAY }
      )
    )
    const input = inputOf(ruleWith({ exit: { stop: 5 } }), falling)
    const { trades, missed } = laterFills(input)
    expect(trades.map(({ exit }) => exit)).toEqual(["stop", "stop", "stop"])
    expect(trades).toEqual(plainly(input))
    expect(missed).toEqual(NOTHING_MISSED)
  })

  it("counts an order that found its price gone as one of the buys of a rule that buys in turns", () => {
    const inTurns = (maxEntries: number): BacktestInput =>
      inputOf(ruleWith({ every: 60, maxEntries }), moving([53, 55]))
    expect(plainly(inTurns(1)).map(({ entryPrice }) => entryPrice)).toEqual([
      5_000, 5_000, 5_000,
    ])
    // The one buy of each market went out and found its price gone, as the bot's order does.
    const once = laterFills(inTurns(1))
    expect(once.missed).toEqual({
      orders: 3,
      qty: 3 * CONTRACT,
      paper: 3 * WIN,
    })
    expect(once.trades).toEqual([])
    // With a second buy to make, the next turn pays the 55¢ that stay.
    const twice = laterFills(inTurns(2))
    expect(twice.missed).toEqual(once.missed)
    expect(twice.trades.map(({ entryPrice }) => entryPrice)).toEqual([
      5_500, 5_500, 5_500,
    ])
    expect(twice.trades.map(({ entryTs }) => entryTs - OPEN)).toEqual([
      2 * 60_000 + 1_250,
      DAY + 2 * 60_000 + 1_250,
      2 * DAY + 2 * 60_000 + 1_250,
    ])
  })

  it("counts the very orders that the replay lets miss, and no other", () => {
    const markets = fairMarkets({
      seed: 3,
      count: 400,
      bars: 15,
      stepMs: 60_000,
    })
    const input = inputOf(ruleWith(), markets)
    // The replay's own hard case, market by market: it alone says which order trades.
    const trust = trustOn(learnFrom(null, []).nights, OPEN)
    const hard = markets.map((market) =>
      replayMarket(market, {
        ...runSettings(withLaterFills(input)),
        trust,
        isQuiet: () => false,
        gone: "by the next bar",
      })
    )
    const count = (pick: (one: (typeof hard)[number]) => number): number =>
      hard.reduce((sum, one) => sum + pick(one), 0)
    const { trades, missed } = laterFills(input)
    expect(missed.orders).toBe(count((one) => one.missed))
    expect(missed.orders).toBeGreaterThan(50)
    expect(trades).toHaveLength(count((one) => one.trades.length))
  })

  it("counts no order with room, also where the bars show its price gone", () => {
    // A minute and a half later a bar has ended since the rule decided. It shows
    // 55¢, which is past the 51¢ that the order may pay, so the order buys nothing
    // in the run as it is too. The rule looks again and pays 55¢.
    const withRoom = ruleWith({ order: { kind: "take", maxSlippage: 1 } })
    const input = inputOf(withRoom, moving([53, 55]))
    const { trades, missed } = laterFills(input, 90_000)
    expect(trades.map(({ entryPrice }) => entryPrice)).toEqual([
      5_500, 5_500, 5_500,
    ])
    expect(trades).toEqual(everyTrade(withLaterFills(input, 90_000)))
    expect(missed).toEqual(NOTHING_MISSED)
  })

  it("takes the same hard case where a person places the orders", () => {
    const byHand = inputOf(ruleWith(), moving([53, 55]), {
      reaction: HAND_REACTION,
    })
    // Seven seconds after the decision the bars still show 50¢.
    expect(plainly(byHand).map(({ entryPrice }) => entryPrice)).toEqual([
      5_000, 5_000, 5_000,
    ])
    // In the hard case the price was gone by then. The rule looks again and pays 55¢.
    const { trades, missed } = laterFills(byHand)
    expect(trades.map(({ entryPrice }) => entryPrice)).toEqual([
      5_500, 5_500, 5_500,
    ])
    expect(missed).toEqual({ orders: 3, qty: 3 * CONTRACT, paper: 3 * WIN })
  })

  it("is the run a second later where every order has room", () => {
    const withRoom = ruleWith({ order: { kind: "take", maxSlippage: 5 } })
    const markets = fairMarkets({
      seed: 3,
      count: 400,
      bars: 15,
      stepMs: 60_000,
    })
    const input = inputOf(withRoom, markets)
    const { trades, missed } = laterFills(input)
    expect(trades.length).toBeGreaterThan(300)
    expect(trades).toEqual(plainly(input))
    expect(missed).toEqual(NOTHING_MISSED)
    // The same markets with no room: some orders find their price gone.
    const none = laterFills(inputOf(ruleWith(), markets))
    expect(none.missed.orders).toBeGreaterThan(50)
    expect(none.trades.length).toBeLessThan(trades.length)
  })

  it("can be later by more than a second, and leaves the money of a run out", () => {
    const input = inputOf(ruleWith(), moving([48, 50]))
    expect(laterFills(input, 30_000).trades).toEqual(
      everyTrade(withLaterFills(input, 30_000))
    )
    expect(laterFills({ ...input, account: DEFAULT_ACCOUNT })).toEqual(
      laterFills(input)
    )
  })

  it("refuses what the backtest refuses", () => {
    const needsOdds = ruleWith({
      entry: { kind: "edge", minEdge: 2, odds: "model" },
    })
    const input = inputOf(needsOdds, daily)
    expect(() => laterFills(input)).toThrow(
      "This rule needs ktrader's own odds, and this data comes without them."
    )
  })
})

describe("withWorseFills", () => {
  it("makes a trade that was held to the result pay a cent more", () => {
    const held = trade()
    expect(withWorseFills([held])).toEqual([
      { ...held, entryPrice: 5_100, pnl: WIN - CENT * CONTRACT },
    ])
  })

  it("also gives a cent less to a trade that got out earlier", () => {
    const sold = trade({
      exit: "target",
      exitPrice: 5_500,
      qty: 3 * CONTRACT,
      pnl: 97_500,
    })
    expect(withWorseFills([sold])).toEqual([
      {
        ...sold,
        entryPrice: 5_100,
        exitPrice: 5_400,
        pnl: 97_500 - 2 * CENT * 3 * CONTRACT,
      },
    ])
    expect(withWorseFills([sold], 25)[0]).toMatchObject({
      entryPrice: 5_025,
      exitPrice: 5_475,
      pnl: 97_500 - 2 * 25 * 3 * CONTRACT,
    })
  })

  it("never pays more than a dollar or gets less than nothing", () => {
    const dear = trade({ entryPrice: 9_950, pnl: 5_000 - FEE })
    expect(withWorseFills([dear])[0]).toMatchObject({
      entryPrice: 10_000,
      pnl: 5_000 - FEE - 50 * CONTRACT,
    })
    const cheap = trade({ exit: "stop", exitPrice: 30, pnl: -497_000 - FEE })
    expect(withWorseFills([cheap])[0]).toMatchObject({
      exitPrice: 0,
      pnl: -497_000 - FEE - (CENT + 30) * CONTRACT,
    })
  })
})

describe("the checks of a rule that goes by the numbers of each night", () => {
  const nightly = ruleWith({
    entry: { kind: "edge", minEdge: 1, odds: "blended", numbers: "nightly" },
  })
  /** The odds that know something are those of the nights. The usual ones know nothing. */
  const markets = informed.map((bars, i): MarketBars => ({
    ...bars,
    odds: bars.bid,
    nightly: {
      odds: bars.odds,
      expectedMove: null,
      lastWindowSd: (i % 5) - 2,
    },
  }))
  const onlyNightly = markets.map(
    ({ nightly: known, ...bars }): MarketBars => ({ ...bars, ...known })
  )

  it("answer what they answer for its twin where these are the only odds", () => {
    const settings = { runs: 50 }
    const found = runChecks(inputOf(nightly, markets), settings)
    expect(found).toEqual(runChecks(inputOf(byBothOdds, onlyNightly), settings))
    expect(found.real.trades).toBeGreaterThan(100)
    expect(found.oldSignals?.[0]?.stats.trades).toBeGreaterThan(100)
  })

  it("give it signals of another day that know nothing of the market's own", () => {
    const old = withOldSignals(markets, 1)
    expect(old.some((bars) => bars.nightly !== undefined)).toBe(false)
    // Whatever is handed in, the rule trades on the odds that it asks for.
    expect(replayOn(inputOf(nightly, markets), markets)).toEqual(
      everyTrade(inputOf(nightly, markets))
    )
  })
})

describe("runChecks", () => {
  const input = inputOf(byBothOdds, informed)
  const checks = runChecks(input, { seed: 1 })
  const trades = everyTrade(input)
  /** In New York the first window opens on the evening of 27 December, and the last one closes on 15 February at 18:39. */
  const data = { from: "2026-12-27", until: "2027-02-15" }

  it("starts from the run itself", () => {
    expect(checks.real).toEqual(runBacktest(input).all)
    expect(checks.real.net).toBeGreaterThan(300)
  })

  it("says that luck did not make it", () => {
    expect(checks.luck).toEqual(luckOf(trades, createRandom(1)))
    expect(checks.luck).toMatchObject({
      runs: 1_000,
      rank: 1,
      beaten: 1,
      tries: 1,
      needed: 976,
    })
  })

  it("asks more of the luck test after more tries, with more runs", () => {
    const tenth = runChecks({ ...input, tried: 10 }, { seed: 1 })
    expect(tenth.luck).toEqual(luckOf(trades, createRandom(1), 2_000, 10))
    expect(tenth.luck).toMatchObject({ runs: 2_000, tries: 10, needed: 1_996 })
    // Told how many runs to make, it makes that many, and says what they can tell.
    const few = runChecks({ ...input, tried: 10 }, { seed: 1, runs: 100 })
    expect(few.luck).toMatchObject({ runs: 100, tries: 10, needed: null })
    // Nothing else of the checks depends on the tries.
    expect({ ...tenth, luck: null }).toEqual({ ...checks, luck: null })
  })

  it("says that the rule loses on signals that are a day old", () => {
    const [old] = checks.oldSignals ?? []
    expect(checks.oldSignals).toHaveLength(1)
    expect(old?.days).toBe(1)
    // It trades about as often, because the old signals disagree with the price as often.
    expect(old?.stats.trades).toBeGreaterThan(checks.real.trades * 0.7)
    expect(old?.stats.trades).toBeLessThan(checks.real.trades * 1.3)
    // And it loses what a trade costs: the fee and half the spread, 2.7¢ together.
    expect(old?.stats.net).toBeLessThan(0)
    expect(old?.stats.net).toBeGreaterThan(-600)
  })

  it("runs once for each age of the signals that is asked for", () => {
    const more = runChecks(input, {
      runs: 10,
      daysBack: [1, 2, 7],
    })
    expect(more.oldSignals?.map(({ days }) => days)).toEqual([1, 2, 7])
    expect(more.oldSignals?.[0]).toEqual(checks.oldSignals?.[0])
    for (const { stats } of more.oldSignals ?? [])
      expect(stats.net).toBeLessThan(0)
    expect(more.luck.runs).toBe(10)
  })

  it("has no old signals for a rule that reads only the price", () => {
    const blind = runChecks(inputOf(ruleWith(), daily), {
      runs: 10,
    })
    expect(blind.oldSignals).toBeNull()
    expect(blind.real.trades).toBe(60)
  })

  it("goes through the months and the days", () => {
    const days = tallyDays(trades)
    expect(checks.months).toEqual(walkForward(days))
    expect(checks.months.blocks.map(({ from }) => from.slice(0, 7))).toEqual([
      "2027-01",
      "2027-02",
    ])
    expect(checks.months.holds).toBe("yes")
    expect(checks.window).toBe(30)
    expect(checks.edge).toEqual(edgeOverTime(days, 30, data))
    expect(checks.edge.points[0]?.day).toBe("2027-01-25")
    expect(checks.fading).toEqual(fadingOf(days, 30, data.until))
    expect(checks.fading.answer).toBe("holding")
  })

  it("gives one number for the newest days, as the end of the edge and as the check", () => {
    const { now, points } = checks.edge
    const { net, margin, trades, days, pnl } = checks.fading.recent
    expect(now).toEqual({ day: "2027-02-15", net, margin, trades, days, pnl })
    expect(points.at(-1)).toBe(now)
  })

  it("follows the edge over the window it is given", () => {
    const short = runChecks(input, {
      runs: 10,
      window: 10,
    })
    const days = tallyDays(trades)
    expect(short.window).toBe(10)
    expect(short.edge).toEqual(edgeOverTime(days, 10, data))
    expect(short.fading).toEqual(fadingOf(days, 10, data.until))
  })

  it("says what later and worse fills leave of it", () => {
    // Every price of these markets stays where it is, so no order finds its price gone.
    expect(checks.later).toEqual({
      ms: 1_000,
      stats: runBacktest(withLaterFills(input)).all,
      missed: { orders: 0, qty: 0, paper: 0 },
    })
    expect(checks.worse).toEqual({
      by: CENT,
      stats: summarize(withWorseFills(trades)),
    })
    // Every trade here is one contract held to the result: a cent less each.
    expect(checks.worse.stats.net).toBeCloseTo(checks.real.net - CENT, 6)
    const harder = runChecks(input, {
      runs: 10,
      laterMs: 30_000,
      worseBy: 5 * CENT,
    })
    expect(harder.later).toEqual({
      ms: 30_000,
      stats: runBacktest(withLaterFills(input, 30_000)).all,
      missed: { orders: 0, qty: 0, paper: 0 },
    })
    expect(harder.worse.stats.net).toBeCloseTo(checks.real.net - 5 * CENT, 6)
  })

  it("counts the orders that found their price gone, and what was made without them", () => {
    const markets = fairMarkets({
      seed: 3,
      count: 400,
      bars: 15,
      stepMs: 60_000,
    })
    const moving = inputOf(ruleWith(), markets)
    const { later, real } = runChecks(moving, { runs: 10 })
    const run = laterFills(moving)
    expect(later).toEqual({
      ms: 1_000,
      stats: summarize(run.trades),
      missed: run.missed,
    })
    expect(later.missed.orders).toBeGreaterThan(50)
    // A rule that found its price gone looks again, so it still trades most markets.
    expect(later.stats.trades).toBeLessThanOrEqual(real.trades)
    expect(later.stats.trades).toBeGreaterThan(real.trades / 2)
  })

  it("is the same whatever money the run has", () => {
    expect(runChecks({ ...input, account: DEFAULT_ACCOUNT })).toEqual(checks)
    const broke = { ...input, account: { ...DEFAULT_ACCOUNT, start: 0 } }
    expect(runChecks(broke)).toEqual(checks)
  })

  it("gives the same answers for the same seed, as plain data", () => {
    expect(runChecks(input)).toEqual(checks)
    expect(runChecks(input, { seed: 2 }).luck).not.toEqual(checks.luck)
    expect(JSON.parse(JSON.stringify(checks))).toEqual(checks)
  })

  it("stays on its side of the lock, also for the old signals", () => {
    const dataset = {
      id: "test",
      version: "1",
      lockedFrom: MIDNIGHT + 40 * DAY,
    }
    const settings = { runs: 10, daysBack: [1] }
    const open = runChecks(inputOf(byBothOdds, informed, { dataset }), settings)
    // What comes after the lock changes nothing before it.
    const cut = informed.filter(({ closeTs }) => closeTs <= dataset.lockedFrom)
    expect(open).toEqual(
      runChecks(inputOf(byBothOdds, cut), {
        ...settings,
      })
    )
    const locked = runChecks(
      inputOf(byBothOdds, informed, { dataset, locked: true }),
      settings
    )
    expect(locked.real.trades).toBe(checks.real.trades - open.real.trades)
    // The first locked day reads the signals of the last open one.
    expect(locked.oldSignals?.[0]?.stats.trades).toBeGreaterThan(
      locked.real.trades * 0.7
    )
  })

  it("refuses a rule that the data cannot answer for", () => {
    expect(() => runChecks(inputOf(byBothOdds, daily), { seed: 1 })).toThrow(
      /needs ktrader's own odds/
    )
  })
})
