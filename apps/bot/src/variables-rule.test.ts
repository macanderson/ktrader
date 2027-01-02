/**
 * Run as the engine that has the wiring for such rules (12): this code says 11 and refuses
 * them, `stake-model.test.ts` of the core. Rules that name a model over variables, in a trader that does not score models: it has
 * no odds of one, not even those of the engine. So a rule that buys by a model buys
 * nothing, and one whose stake goes by a model buys nothing with a Kelly stake.
 */
import type { BotControl, Rule } from "@ktrader/core"
import { CONTRACT } from "@ktrader/core"
import { describe, expect, it, vi } from "vitest"

import { bench, market, ruleWith } from "./testing/bench"

vi.mock("@ktrader/core/strategy/version", async (original) => ({
  ...(await original<object>()),
  ENGINE_VERSION: 12,
}))

const HASH = "a".repeat(64)
const edge = { kind: "edge", minEdge: 5, odds: "model" } as const
const usual = ruleWith({ entry: edge })

const A = market({ ticker: "BTC15-1", seriesTicker: "BTC15" })
const B = market({ ticker: "ETH15-1", seriesTicker: "ETH15" })
const on = (series: string) => [{ series, share: 1 }]

/** Contracts of YES that `rule` holds on A, and the usual rule of the same run on B. */
async function heldBeside(rule: Rule, one = bench()): Promise<number[]> {
  const trader = one.trader("a", {
    series: { updown: "BTC15", above: "BTCHOUR" },
  })
  one.list(A, B)
  // The engine puts YES at 10%, so a rule that reads its odds buys NO.
  for (const { ticker } of [A, B]) {
    one.setOdds(ticker, 0.1)
    one.quote(ticker, 48, 50)
  }
  const both: Partial<BotControl> = {
    plan: {
      kind: "set",
      legs: [
        { id: "named", rule, markets: on("BTC15") },
        { id: "usual", rule: usual, markets: on("ETH15") },
      ],
    },
  }
  await one.arm(usual, both)
  await one.run(5_000)
  return [A, B].map(
    ({ ticker }) =>
      (trader.state?.account.positions[ticker]?.qty ?? 0) / CONTRACT
  )
}

describe("a rule that names a model over variables", () => {
  it("buys nothing by the engine's odds when the model decides what is bought", async () => {
    const scored = ruleWith({
      entry: { ...edge, numbers: "variables", modelVersion: HASH },
    })
    const one = bench()
    const asked = vi.spyOn(one.engine, "view")
    expect(await heldBeside(scored, one)).toEqual([0, -1])
    // The engine is not asked for numbers that it does not know.
    expect(asked.mock.calls.map(([, , numbers]) => numbers)).not.toContain(
      "variables"
    )
  })

  it("buys nothing with a Kelly stake by the model, of any kind of entry", async () => {
    const size = {
      kind: "kelly",
      fraction: 0.5,
      bankroll: 4,
      cap: null,
    } as const
    const always = { kind: "always", side: "no" } as const
    for (const entry of [edge, always]) {
      const plain = ruleWith({ entry, size })
      expect((await heldBeside(plain))[0], entry.kind).toBeLessThan(0)
      expect(
        await heldBeside({ ...plain, stakeModelVersion: HASH }),
        entry.kind
      ).toEqual([0, -1])
    }
  })
})
