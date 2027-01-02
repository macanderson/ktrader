import { expect, it } from "vitest"

import type { BacktestTrade, MarketBars } from "../backtest"
import { BOT_REACTION } from "../rule"
import { fairMarkets } from "../sim/testing"
import { agreementOf } from "./agreement"
import { followsIndex } from "./planted-batch"
import { runProgram } from "./program"
import { readingStats, wordOf } from "./reading"
import { ruleProgram } from "./rule-program"
import { AGREEMENT } from "./settings"

const DAY = 86_400_000
const READ = 28
const markets = fairMarkets({
  seed: 5,
  count: (READ + AGREEMENT.days + 1) * 96,
  bars: 15,
  stepMs: 60_000,
})
/** A moment in a day: the rest of that day does not count. */
const admittedAt = markets[0]!.openTs + READ * DAY
const until = (Math.ceil(admittedAt / DAY) + AGREEMENT.days) * DAY
const tradesIn = (trades: readonly MarketBars[]): BacktestTrade[] =>
  runProgram(ruleProgram(followsIndex(markets[0]!), BOT_REACTION), {
    ...{ trades, orders: "take", resultWaitMs: 60_000 },
    delayMs: BOT_REACTION.delayMs,
  }).trades
const before = markets.filter(({ openTs }) => openTs < admittedAt)
const live = tradesIn(markets.filter(({ openTs }) => openTs >= admittedAt))
/** The index of each minute was saved under the one before. */
const early = before.map((market) => ({
  ...market,
  index: market.index.map((value, bar) => market.index[bar + 1] ?? value),
}))

it("puts a program in doubt that passed on days that were saved early, once the live days are there", () => {
  expect(wordOf(tradesIn(early), 1, READ).word).toBe("passed")
  const at = (end: number) =>
    agreementOf(live, { read: READ, admittedAt, until: end }, AGREEMENT)
  expect(at(until - 1)).toBeNull()
  expect(at(until)).toBe("in doubt")
  // Whatever comes later, the look was taken.
  expect(at(until + 30 * DAY)).toBe("in doubt")
})

it("agrees where the live days show the edge by themselves", () => {
  // In these days it wins twice as often as it loses.
  const [one] = live
  const good = Array.from({ length: AGREEMENT.days * 10 }, (_, n) => ({
    ...one!,
    entryTs: until - (n + 1) * (DAY / 10),
    pnl: n % 3 === 0 ? -500_000 : 500_000,
  }))
  const at = (trades: readonly BacktestTrade[], read: number, end = until) =>
    agreementOf(trades, { read, admittedAt, until: end }, AGREEMENT)
  expect(at(good, READ)).toBe("agrees")
  // Too little was bought to show anything.
  expect(at(good.slice(0, 99), READ)).toBe("in doubt")
  // Who read twice the days may have shown a smaller edge.
  expect(at(good, 2 * READ)).toBeNull()
  expect(at(good, 2 * READ, until + AGREEMENT.days * DAY)).not.toBeNull()
})

it("counts whole days from the admission on, no more than it asks for, against the bar", () => {
  const [one] = live
  const start = until - AGREEMENT.days * DAY
  const trades = Array.from({ length: AGREEMENT.days * 4 }, (_, n) => ({
    ...one!,
    entryTs: start + (n * DAY) / 4,
    pnl: n % 5 < 2 ? -500_000 : 500_000,
  }))
  const { t } = readingStats(trades, AGREEMENT.days)
  const at = (all: readonly BacktestTrade[], bar: number, read = READ) =>
    agreementOf(
      all,
      { read, admittedAt, until: until + DAY },
      { days: AGREEMENT.days, bar }
    )
  expect(at(trades, t)).toBe("agrees")
  expect(at(trades, t + 0.01)).toBe("in doubt")
  // A reading of fewer days than the number was found with does not make the look come sooner.
  expect(at(trades, t, READ / 2)).toBe("agrees")
  const lost = Array.from({ length: 50 }, () => ({ ...one!, pnl: -500_000 }))
  const around = [start - 1, until].flatMap((entryTs) =>
    lost.map((trade) => ({ ...trade, entryTs }))
  )
  expect(at([...trades, ...around], t)).toBe("agrees")
})
