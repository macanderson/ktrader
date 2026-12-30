/**
 * Holds a day of a test that is traded again in an account of another size (`tradeDay`) to
 * the same day traded there by the account itself (`runSetAccount`), to the millionth of a dollar.
 *
 * The tally of the edge is off here: a day keeps the share of the stake that it had in its
 * test, and a run that starts on that day has none yet. Each day has a series of its own with one
 * look, because the draw of a look is another one in another run.
 */
import { describe, expect, it } from "vitest"

import type { AccountSettings } from "../account"
import type { MarketBars, TestMarket } from "../backtest"
import { trustOn } from "../learning/trust"
import { createRandom } from "../math/random"
import type { MoneySizing } from "../money"
import { STANDARD_FEES } from "../risk/account"
import { BOT_REACTION } from "../rule"
import type { Rule } from "../rule"
import { EVERY_MINUTE } from "../rules/learned-odds"
import { FINE_TAILS } from "../ticks"
import { CONTRACT, DOLLAR } from "../units"
import { drawDays, playSetAccount, rangeOf } from "./account"
import type { SetAccountInput } from "./account"
import { kScoresOf } from "./k-scores"
import { startMarket } from "./replay"
import { barsFrom, ladderHour, OPEN, ruleWith } from "./testing"
import type { Row } from "./testing"

const MINUTE = 60_000
const QUARTER = 15 * MINUTE
const DAY = 86_400_000

const ODDS = { kind: "edge", minEdge: 1, odds: "model" } as const
const EVERY_TURN: Rule = { ...EVERY_MINUTE, entry: ODDS }
const turns = (changes: Partial<Rule>): Rule => ({ ...EVERY_TURN, ...changes })
const ONCE = ruleWith({ entry: ODDS })

/** Markets of one day whose price walks at random, with odds that know a little of the result. Some end between bars, some prices run away from an order. */
function walk(day: number, count = 24): MarketBars[] {
  const random = createRandom(100 + day)
  return Array.from({ length: count }, (_, at) => {
    let middle = 30 + Math.floor(40 * random.uniform())
    const isUp = random.uniform() < middle / 100 + 0.05
    const odds: number[] = []
    const rows = Array.from({ length: 15 }, (): Row => {
      middle = Math.min(
        90,
        Math.max(10, middle + Math.round(6 * (random.uniform() - 0.5)))
      )
      odds.push(
        100 * middle +
          Math.round(1_500 * (random.uniform() - 0.35)) * (isUp ? 1 : -1)
      )
      return [middle - 1, middle + 1, middle - 4, middle + 4]
    })
    return barsFrom(rows, {
      ticker: `DAY${day}-${at}`,
      openTs: OPEN + day * DAY + at * QUARTER,
      odds: Uint16Array.from(odds),
      result: isUp ? "yes" : "no",
    })
  })
}

/** Hours of one day with four levels each, at prices like those of `walk`. */
const hours = (day: number): TestMarket[] =>
  Array.from({ length: 6 }, (_, at) => {
    const hour = { openTs: OPEN + day * DAY + (4 * at + 3) * QUARTER }
    return ladderHour(
      ...walk(10 * day + at, 4).map((bars, n): MarketBars => ({
        ...{ ...bars, ...hour, closeTs: hour.openTs + QUARTER },
        ...{ kind: "above", floorStrike: 50_000 + 100 * n },
        ticker: `DAY${day}-${at}-${n}`,
      }))
    )
  })

interface Case {
  rules: readonly Rule[]
  money?: Partial<AccountSettings["money"]>
  settings?: Partial<AccountSettings>
  /** What the one look of every day offers, in contracts. */
  offer?: number
  daysOf?: (day: number) => readonly TestMarket[][]
}

const DAYS = 3
const HALF_KELLY: MoneySizing = { kind: "kelly", fraction: 0.5 }

function inputOf(
  { rules, money, settings, offer, daysOf }: Case,
  days: readonly number[],
  start: number
): SetAccountInput {
  const all = days.map((day) =>
    daysOf ? daysOf(day) : rules.map(() => walk(day))
  )
  const markets = all.flat(2)
  return {
    parts: rules.map((rule, part) => ({
      rule,
      share: 1,
      markets: all.flatMap((day) => day[part] ?? []),
      fees: STANDARD_FEES,
      start: (one, hooks) =>
        startMarket(one, {
          rule,
          delayMs: BOT_REACTION.delayMs,
          fees: STANDARD_FEES,
          bands: FINE_TAILS,
          trust: trustOn([], OPEN),
          isQuiet: () => false,
          ...hooks,
        }),
    })),
    from: Math.min(...markets.map(({ openTs }) => openTs)),
    to: Math.max(...markets.map(({ closeTs }) => closeTs)),
    settings: {
      start,
      money: {
        sizing: HALF_KELLY,
        minTrade: 0,
        maxTrade: null,
        edge: { follows: false, priorOrders: 10, halfLifeDays: 0 },
        ...money,
      },
      mostContracts: null,
      ...(offer !== undefined && {
        offers: Object.fromEntries(
          days.map((day) => [`DAY${day}`, [offer * CONTRACT]])
        ),
      }),
      ...settings,
    },
    seed: 1,
  }
}

const START = 1_000 * DOLLAR

describe("a day that is traded again in an account of another size", () => {
  it.each<[string, Case]>([
    ["buys the whole Kelly stake", { rules: [EVERY_TURN] }],
    ["is held to its looks at the book", { rules: [EVERY_TURN], offer: 40 }],
    [
      "has one buy in each market",
      { rules: [ONCE], offer: 40, money: { sizing: HALF_KELLY } },
    ],
    [
      "pauses after a buy",
      { rules: [turns({ maxEntries: 3, cooldown: 180 })], offer: 1e6 },
    ],
    [
      "pauses after a buy TIGHT",
      { rules: [turns({ maxEntries: 3, cooldown: 180 })], offer: 40 },
    ],
    [
      "sells",
      { rules: [ruleWith({ entry: ODDS, exit: { target: 6, stop: 5 }, maxEntries: 3 })], offer: 1e6, money: { sizing: { kind: "percent", percent: 2 } } },
    ],
    [
      "waits",
      { rules: [ruleWith({ entry: ODDS, order: { kind: "wait", offset: 0, cancelAfter: 120, cancelOnMove: null }, maxEntries: 3 })], offer: 1e6, money: { sizing: { kind: "percent", percent: 2 } } },
    ],
    [
      "bids first",
      { rules: [turns({ every: 120, order: { kind: "take", maxSlippage: 1, bidFirst: 60 } })], offer: 60 },
    ],
    [
      "puts a part of the account in every trade",
      {
        rules: [EVERY_TURN],
        offer: 200,
        money: { sizing: { kind: "percent", percent: 2 } },
      },
    ],
    [
      "puts more in every trade than the cash pays for",
      {
        rules: [EVERY_TURN],
        money: { sizing: { kind: "percent", percent: 30 } },
      },
    ],
    [
      "buys the same number of contracts",
      {
        rules: [EVERY_TURN],
        money: { sizing: { kind: "contracts", contracts: 7 } },
      },
    ],
    [
      "spends the same sum",
      {
        rules: [EVERY_TURN],
        offer: 30,
        money: { sizing: { kind: "dollars", dollars: 20 * DOLLAR } },
      },
    ],
    [
      "has a largest order",
      { rules: [EVERY_TURN], settings: { mostContracts: 25 } },
    ],
    [
      "has a smallest and a largest trade",
      {
        rules: [EVERY_TURN],
        offer: 300,
        money: { minTrade: 5 * DOLLAR, maxTrade: 90 * DOLLAR },
      },
    ],
    [
      "has two strategies that share every look",
      { rules: [EVERY_TURN, ONCE], offer: 60 },
    ],
    [
      "has two strategies on opposite sides",
      {
        rules: [
          EVERY_TURN,
          ruleWith({ entry: { kind: "always", side: "no" } }),
        ],
        offer: 60,
      },
    ],
    [
      "has a rule that trades all levels of an hour",
      {
        rules: [turns({ market: "ladder" })],
        offer: 60,
        daysOf: (day) => [hours(day)],
      },
    ],
  ])("makes what a run makes of it that %s", (_, one) => {
    const { days, result } = playSetAccount(
      inputOf(one, Array.from({ length: DAYS }, (_, day) => day), START)
    )
    let sum = START
    for (let day = 0; day < DAYS; day++) sum += days.again(day, sum)
    expect(sum).toBe(result.end)
    expect(result.orders).toBeGreaterThan(20)
    const accounts = [0.004, 0.3, 4, 37, 250, 1_000, 9_000, 4e5, 3e7]
    const differs: unknown[] = []
    for (let day = 0; day < DAYS; day++)
      for (const dollars of accounts) {
        const start = dollars * DOLLAR
        const really = playSetAccount(inputOf(one, [day], start)).result
        const again = days.again(day, start)
        if (again !== really.end - start)
          differs.push([day, dollars, again, really.end - start])
      }
    expect(differs).toEqual([])
  })
})

void rangeOf
void kScoresOf
void drawDays
