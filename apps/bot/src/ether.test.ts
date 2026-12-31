/**
 * The bot on a coin other than Bitcoin, from the stream to the order. Whatever it
 * trades by is the coin's own: the last hours, the numbers of the price model, the
 * official index, and what was learned from results.
 */
import type { LiveEvent, SignalLine } from "@ktrader/core"
import { createEngine } from "@ktrader/core/live/engine"
import { learnedWith } from "@ktrader/core/learning/testing"
import type { MinuteClose } from "@ktrader/core/pricing/volatility"
import { EVERY_MINUTE } from "@ktrader/core/rules/learned-odds"
import { createRandom } from "@ktrader/core/testing/random"
import { readBotStatus, readSignals } from "@ktrader/db"
import { expect, it } from "vitest"

import { OWNER, ruleWith } from "./testing/bench"
import {
  BITCOIN,
  ETHER,
  LOOK_MS,
  marketOf,
  onEther,
  processWith,
  START,
  tickerOf,
} from "./testing/bot-process"
import type { Started } from "./testing/bot-process"
import { leaveLearning } from "./testing/learning"

const MINUTE = 60_000
const TICKER = tickerOf(ETHER)
/** Above the strike, so YES is worth more than the 50 cents that it costs. */
const PRICE = 3_004

/** Ether at the end of every minute, made up: a day of small steps that ends at `PRICE`, where it stays. */
function closesUntil(now: number): MinuteClose[] {
  const random = createRandom(7)
  const closes: MinuteClose[] = []
  let close = PRICE
  for (let ts = START; closes.length < 1_500; ts -= MINUTE) {
    closes.unshift({ ts, close })
    close *= Math.exp(0.0006 * random.normal())
  }
  for (let ts = START + MINUTE; ts <= now; ts += MINUTE)
    closes.push({ ts, close: PRICE })
  return closes
}

/** The process, and the coins whose last hours it asked for. With `known`, no later minute than that comes from there. */
function onOtherCoins(known = Infinity) {
  const asked = new Set<string | undefined>()
  const bot = processWith(
    {},
    {
      readMinutes(now, coin) {
        asked.add(coin?.id)
        const closes =
          coin?.id === "ETH" ? closesUntil(Math.min(now, known)) : []
        return Promise.resolve({ closes, statuses: [] })
      },
    }
  )
  bot.index.price = PRICE
  return { bot, asked }
}

const signalsOf = async (bot: Started) =>
  (await readSignals(bot.store, OWNER)).flatMap(({ line }) =>
    line.kind === "signal" ? [line] : []
  )

/** The odds of YES at one moment from an engine that is told by hand what the bot heard, as if it were about `coin`. */
function oddsOf(coin: string, ts: number): number | null {
  const engine = createEngine({
    coin,
    closes: closesUntil(START),
    learned: {},
    events: [],
    settings: { bankroll: 0, risk: "standard" },
  })
  const events: LiveEvent[] = [
    { type: "hello", mode: "socket", now: START, lifetimeMs: 3_600_000 },
    { type: "markets", markets: [{ ...marketOf(ETHER), coin }] },
  ]
  // The bot looks before the reading of that moment arrives.
  for (let at = START; at < ts; at += LOOK_MS)
    events.push({
      type: "index",
      coin,
      tick: { ts: at, provenTs: at, value: PRICE, source: "official" },
    })
  for (const event of events) engine.push(event)
  return engine.view(TICKER, ts)?.model ?? null
}

it("buys an Ether contract on the odds of Ether's own numbers", async () => {
  const { bot, asked } = onOtherCoins()
  const rule = ruleWith({
    entry: { kind: "edge", minEdge: 1, odds: "model" },
    every: 60,
  })
  await bot.arm({ plan: onEther(rule) })
  await bot.run(5_000)

  expect(bot.followed()).toEqual([BITCOIN, ETHER])
  expect(asked).toEqual(new Set(["BTC", "ETH"]))
  const [signal, ...more] = await signalsOf(bot)
  expect(more).toEqual([])
  expect(signal).toMatchObject({
    leg: "eth",
    ticker: TICKER,
    side: "yes",
    index: PRICE,
  } satisfies Partial<SignalLine>)
  const odds = signal?.model ?? 0
  expect(odds).toBeCloseTo(oddsOf("ETH", signal?.ts ?? 0) ?? NaN, 9)
  // The same facts with Bitcoin's numbers give other odds.
  expect(odds).not.toBeCloseTo(oddsOf("BTC", signal?.ts ?? 0) ?? NaN, 3)
  // Nothing was learned about it yet.
  expect(signal).not.toHaveProperty("through")

  // The page shows the odds that the bot bought on, and the paper account holds the contract.
  const status = await readBotStatus(bot.store, OWNER)
  expect(status?.turns).toMatchObject([
    { ticker: TICKER, side: "yes", refused: null, sides: [{ odds }, {}] },
  ])
  const state = await bot.state()
  expect(Object.keys(state?.account.positions ?? {})).toEqual([TICKER])
})

it.each([
  ["waits for the minute", { waitsForMinute: true } as const, 0],
  // As every rule did that there was before one could wait.
  ["does not wait", {}, MINUTE],
])(
  "decides each turn of a rule that %s by odds that are as old as that",
  async (_what, waits, ageMs) => {
    // Only a reading of the index can end a minute here. The process looks at the exact turn, and that reading comes right after its look.
    const { bot } = onOtherCoins(START)
    const rule = ruleWith({
      ...EVERY_MINUTE,
      entry: { kind: "edge", minEdge: 1, odds: "model", ...waits },
    })
    await bot.arm({ plan: onEther(rule) })
    await bot.run(3 * MINUTE)
    const turns = (await readBotStatus(bot.store, OWNER))?.turns ?? []
    expect(turns.length).toBeGreaterThan(2)
    for (const { minuteAgeMs = NaN } of turns.slice(-2)) {
      expect(minuteAgeMs).toBeGreaterThan(ageMs - 1_000)
      expect(minuteAgeMs).toBeLessThan(ageMs + 1_000)
    }
  }
)

it("goes by what was learned about Ether, and never by what was learned about Bitcoin", async () => {
  const { bot } = onOtherCoins()
  const learned = learnedWith(0.9, 0.02, START)
  await leaveLearning(bot.store, START, learned, BITCOIN)
  await bot.arm({ plan: onEther(EVERY_MINUTE) })
  await bot.run(2 * MINUTE)
  // Bitcoin's results give our odds a large say. For Ether they give none, so Kalshi's price stands and nothing is worth its price.
  const before = await readBotStatus(bot.store, OWNER)
  expect(before?.turns?.length).toBeGreaterThan(1)
  for (const { ticker, why } of before?.turns ?? [])
    expect({ ticker, why }).toEqual({ ticker: TICKER, why: "no signal" })
  expect(await signalsOf(bot)).toEqual([])

  await leaveLearning(bot.store, START, learned, ETHER)
  await bot.run(2 * MINUTE)
  const [signal] = await signalsOf(bot)
  expect(signal).toMatchObject({ ticker: TICKER, side: "yes" })
  expect(signal?.through).toBe(START)
  // Nine tenths of the way from Kalshi's price to our own odds.
  expect(signal?.blended).toBeGreaterThan(0.55)
  expect(signal?.blended).toBeLessThan(signal?.model ?? 0)
})
