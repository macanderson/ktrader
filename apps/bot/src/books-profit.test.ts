/**
 * What the trader writes down about a run is enough to find a result that it had wrong: the
 * daily check of the books (`compareProfit`) replays the fills and compares the curve. The
 * rows here come from the trader itself, so a change of what it writes shows here first.
 */
import type { Ending } from "@ktrader/core"
import { endedDays } from "@ktrader/core/records/books-check"
import { compareProfit, heldMarkets } from "@ktrader/core/records/books-profit"
import type { RunBooks } from "@ktrader/core/records/books-profit"
import type { BotHistory } from "@ktrader/db"
import { describe, expect, it } from "vitest"

import { bench, market, ruleWith } from "./testing/bench"

const TICKER = "TEST-1"
const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
/** Buys one YES contract at the price on offer and holds it to the result. */
const TAKE = ruleWith()

/** The rows of every run as the database holds them after these saves. */
function runsOf(saves: readonly BotHistory[]): RunBooks[] {
  const ids = new Set(saves.map(({ run }) => run.id))
  return [...ids].map((runId) => {
    const own = saves.filter(({ run }) => run.id === runId)
    const { startedTs = 0, endedTs = null } = own.at(-1)?.run ?? {}
    const once = <T>(rows: readonly T[], key: (row: T) => string | number) => [
      ...new Map(rows.map((row) => [key(row), row])).values(),
    ]
    return {
      ...{ runId, startedTs, endedTs },
      curve: once(
        own.flatMap(({ equity = [] }) => equity),
        ({ ts }) => ts
      ),
      fills: once(
        own.flatMap(({ fills = [] }) => fills),
        ({ id }) => id
      ),
    }
  })
}

/**
 * One run buys YES at 50 cents and is stopped. The next one buys nothing, and its end sells
 * what the first one had bought. So each of them has a share in a market on which the
 * account holds nothing. Then the bot hears this result.
 */
async function twoRuns(heard: Ending | null) {
  const desk = bench()
  const saves: BotHistory[] = []
  const trader = desk.trader("a", {
    saveHistory: (history) => {
      saves.push(history)
      return Promise.resolve()
    },
  })
  desk.list(market())
  desk.quote(TICKER, 48, 50)
  await desk.arm(TAKE)
  await desk.run(8_000)
  await desk.control({ enabled: false })
  await desk.run(8_000)
  await desk.arm(TAKE, { flattenOnStop: true })
  await desk.run(8_000)
  desk.quote(TICKER, 47, 49)
  await desk.control({ enabled: false })
  await desk.run(8_000)
  expect(desk.sends).toHaveLength(2)
  const closeTs = desk.now
  if (heard !== null) {
    desk.list(market({ status: "determined", result: heard }))
    await desk.run(4_000)
  }
  expect(trader.status?.runId).toBeDefined()
  /** What the check says the day after, when Kalshi published this one. */
  const check = (published: Ending) =>
    runsOf(saves).flatMap((run) =>
      compareProfit(endedDays(closeTs, closeTs + DAY + MINUTE), run, {
        results: new Map([
          [TICKER, { closeTs, settledTs: closeTs + MINUTE, result: published }],
        ]),
        closes: new Map([[TICKER, closeTs]]),
        afterMs: 3 * 60 * MINUTE,
      })
    )
  return { runs: runsOf(saves), check }
}

describe("the check of what the trader wrote down", () => {
  it("agrees with a bot that went by the result that Kalshi published", async () => {
    for (const result of ["yes", "no"] as const) {
      const { runs, check } = await twoRuns(result)
      expect(runs.map(heldMarkets)).toEqual([[TICKER], [TICKER]])
      expect(check(result)).toMatchObject([
        { gap: null, unknown: [] },
        { gap: null, unknown: [] },
      ])
    }
  })

  it("finds the result that the bot had wrong, or never got, in both runs", async () => {
    const wrong = (await twoRuns("yes")).check("no")
    expect(wrong).toMatchObject([
      { gap: { ticker: TICKER, booked: 482_500, kalshi: -517_500 } },
      { gap: { ticker: TICKER, booked: -547_500, kalshi: 452_500 } },
    ])
    const never = (await twoRuns(null)).check("yes")
    expect(never).toMatchObject([
      { gap: { booked: -17_500, kalshi: 482_500 } },
      { gap: { booked: -17_500, kalshi: -547_500 } },
    ])
  })
})
