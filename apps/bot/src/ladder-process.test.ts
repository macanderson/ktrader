/**
 * The bot's whole process with the real engine and a plan that has nothing but Bitcoin's
 * hourly levels above 98¢: from the nights in the store and the prices in the stream to
 * the order on paper. The odds here are the engine's own.
 */
import type { LiveEvent, MarketSpec } from "@ktrader/core"
import { CONTRACT } from "@ktrader/core"
import { openPositions } from "@ktrader/core/risk/account"
import { readBotStatus } from "@ktrader/db"
import { leaveNights } from "@ktrader/live/testing/nights"
import { expect, it } from "vitest"

import { LIMITS, OPEN, OWNER } from "./testing/bench"
import { processWith, START } from "./testing/bot-process"
import {
  DULL_LADDER,
  hourAt,
  ladderLeg,
  MINUTE,
  quotesOf,
  strikeAt,
  windowAt,
} from "./testing/ladder"
import type { Ladder } from "./testing/ladder"

const SERIES = "KXBTCD"
const CLOSE = OPEN + 15 * MINUTE
/** Bitcoin hardly moves, and stays at the strike of the window. */
const PRICE = 50_040
const closes = Array.from({ length: 1_500 }, (_, i) => ({
  ts: START - (1_500 - i) * MINUTE,
  close: PRICE + (i % 2) * 5,
}))
/** YES at 99 cents, two strikes below the price: nearly sure to win. Its odds are the engine's, so none are set here. */
const OFFERS: Ladder = { ...DULL_LADDER, 49_900: { ask: 99, odds: NaN } }

/** The process, and the one stream that it opens. As at Kalshi, Bitcoin's stream lists its 15-minute window and its hourly levels. */
function started(markets: readonly MarketSpec[]) {
  const listeners = new Set<(event: LiveEvent) => void>()
  const opened: (string | undefined)[] = []
  const events = (ts: number): LiveEvent[] => [
    quotesOf(OFFERS, ts, CLOSE),
    {
      type: "index",
      tick: { ts, provenTs: ts, value: PRICE, source: "official" },
    },
  ]
  const bot = processWith(
    {},
    {
      readMinutes: () => Promise.resolve({ closes }),
      openHub({ of }) {
        opened.push(of?.series)
        return {
          start: () => undefined,
          stop: () => undefined,
          on(listener) {
            listeners.add(listener)
            return () => listeners.delete(listener)
          },
          snapshot: () => [
            {
              type: "hello",
              mode: "socket",
              now: START,
              lifetimeMs: 3_600_000,
            },
            { type: "markets", markets: [...markets] },
          ],
        }
      },
    }
  )
  /** Lets time pass with fresh prices four times a second. */
  const run = async (ms: number): Promise<void> => {
    await bot.settle()
    for (let passed = 0; passed < ms; passed += 250) {
      for (const event of events(bot.now()))
        for (const listener of [...listeners]) listener(event)
      await bot.wait(250)
    }
  }
  return { bot, opened, run }
}

it("buys by the odds of the night alone, and gets the 15-minute window that the plan does not name", async () => {
  const hour = hourAt(CLOSE, { seriesTicker: SERIES })
  const { bot, opened, run } = started([windowAt(CLOSE, PRICE), ...hour])
  const seen = async () => ({
    held: openPositions((await bot.state())!.account).map(
      ({ ticker, qty }) => [ticker, qty] as const
    ),
    status: await readBotStatus(bot.store, OWNER),
  })
  const leg = { ...ladderLeg(), markets: [{ series: SERIES, share: 1 }] }
  await bot.arm({
    plan: { kind: "set", legs: [leg] },
    limits: { ...LIMITS, maxQuoteAgeMs: 5_000 },
  })
  await run(70_000)
  const before = await seen()
  expect(before.held).toEqual([])
  expect(before.status).toMatchObject({
    state: "running",
    nights: { [SERIES]: null },
    // At the end of the first minute, when the process starts, and at the end of the second.
    counts: { run: { no_odds: 2 } },
    problem: expect.stringContaining(
      "There are no nightly numbers for Bitcoin yet"
    ) as string,
  })

  // One night of Bitcoin, and nothing that was ever learned about the hourly levels.
  const midnight = Date.UTC(2026, 11, 28)
  await leaveNights(bot.store, "BTC", [midnight])
  await run(130_000)
  const after = await seen()
  expect(after.held).toEqual([[strikeAt(49_900, CLOSE), CONTRACT]])
  expect(after.status).toMatchObject({
    nights: { [SERIES]: midnight },
    problem: null,
    counts: { run: { bought: 1, markets: 1 } },
  })
  // The plan names the hourly series alone. One stream brings both.
  expect(opened).toEqual(["KXBTC15M"])
  expect(JSON.stringify(bot.lines)).not.toContain("cannot follow")
}, 60_000)
