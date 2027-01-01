import { setFlagsFromString } from "node:v8"
import { runInNewContext } from "node:vm"

import type { MarketBars } from "@ktrader/core"
import { BOT_REACTION } from "@ktrader/core"
import { DEFAULT_ACCOUNT } from "@ktrader/core/account"
import { runBacktest, startBacktest } from "@ktrader/core/sim/backtest"
import { runChecks, startChecks } from "@ktrader/core/sim/robust"
import { ruleWith } from "@ktrader/core/sim/testing"
import { bitcoinDays } from "@ktrader/core/testing/bitcoin-days"
import { packBars } from "@ktrader/db/bars"
import { describe, expect, it } from "vitest"

import { HeldDays } from "./held-days"

const DAY = 86_400_000
const FIRST = Date.UTC(2026, 9, 5)
const DAYS = bitcoinDays({ seed: 9, days: 12, firstDay: FIRST }).map(
  ({ hourly }) => hourly
)
const rule = ruleWith({ market: "above" })
const setup = {
  rule,
  reaction: BOT_REACTION,
  dataset: { id: "made-up", version: "1", lockedFrom: Infinity },
  locked: false,
  tried: 1,
  account: DEFAULT_ACCOUNT,
}

/** The days as a run has them, added in the order in which the downloads end. */
async function heldDays(): Promise<HeldDays> {
  const held = new HeldDays(setup)
  for (const at of [...DAYS.keys()].toReversed())
    await held.add(FIRST + (at + 1) * DAY, packBars(DAYS[at] ?? []))
  return held
}

describe("the days of a run", () => {
  it("come to the engine in order, whichever arrived first", async () => {
    const held = await heldDays()
    const whole = { ...setup, markets: DAYS.flat() }
    const backtest = startBacktest(setup, held.about().facts)
    await held.giveTo(backtest)
    const result = backtest.end()
    expect(result).toEqual(runBacktest(whole))
    expect(result.all.trades).toBeGreaterThan(20)
    const checks = startChecks(setup, held.about().facts)
    await held.giveTo(checks)
    expect(checks.end()).toEqual(runChecks(whole))
  })

  it("are in memory one at a time, and two for the checks", async () => {
    setFlagsFromString("--expose-gc")
    const collect = runInNewContext("gc") as () => void
    const held = await heldDays()
    for (const [running, atOnce] of [
      [startBacktest(setup, held.about().facts), 1],
      [startChecks(setup, held.about().facts), 2],
    ] as const) {
      const seen: WeakRef<object>[] = []
      await held.giveTo({
        add(markets: readonly MarketBars[], opensFrom) {
          const [first] = markets
          if (first) seen.push(new WeakRef(first.bid.buffer))
          running.add(markets, opensFrom)
        },
      })
      // What the last turn of the loop held is free after a turn of its own.
      await new Promise((resolve) => setTimeout(resolve))
      collect()
      expect(seen).toHaveLength(DAYS.length)
      const left = seen.filter((day) => day.deref() !== undefined).length
      expect(left).toBeLessThanOrEqual(atOnce)
      expect(running.end()).toBeDefined()
    }
  })

  it("say so when one of them arrived damaged", async () => {
    const packed = packBars(DAYS[0] ?? []).slice(0, -8)
    await expect(new HeldDays(setup).add(FIRST + DAY, packed)).rejects.toThrow(
      "A day of the data arrived damaged. Start the run again."
    )
  })
})
