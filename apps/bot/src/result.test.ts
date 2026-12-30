import type { MarketSpec } from "@ktrader/core"
import { market } from "@ktrader/core/sim/testing"
import { describe, expect, it, vi } from "vitest"

import { resultFinder } from "./result"

describe("the lookup of a result", () => {
  function finder(changes: Partial<MarketSpec>) {
    const tell = vi.fn<(problem: string) => void>()
    const answer = {
      title: "",
      markets: [
        { spec: market({ ticker: "OTHER", result: "yes" }) },
        { spec: market(changes) },
      ],
    }
    const event = vi.fn(() => Promise.resolve(answer))
    const find = resultFinder({ event } as never, tell)
    return { find: () => find(market()), tell, event }
  }

  it.each<[string, Partial<MarketSpec>, number | null]>([
    ["yes", { status: "settled", result: "yes" }, 10_000],
    ["no", { status: "settled", result: "no" }, 0],
    ["a value in between", { status: "settled", payout: 4_000 }, 4_000],
    ["no result yet", { status: "closed" }, null],
  ])("answers with what a YES contract paid: %s", async (_, spec, payout) => {
    const { find, tell, event } = finder(spec)
    expect(await find()).toBe(payout)
    expect(event).toHaveBeenCalledWith("TEST")
    expect(tell).not.toHaveBeenCalled()
  })

  it("says once that a market is decided without a value", async () => {
    const { find, tell } = finder({ status: "settled" })
    expect(await find()).toBeNull()
    expect(await find()).toBeNull()
    expect(tell.mock.calls).toEqual([
      [
        "Kalshi has decided TEST-1 and does not say what a contract pays, or names a value that is not between $0 and $1.",
      ],
    ])
  })

  it("waits when Kalshi does not list the market", async () => {
    const { find } = finder({ ticker: "SOMETHING-ELSE" })
    expect(await find()).toBeNull()
  })
})
