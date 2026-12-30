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
    // The archive holds nothing that the event does not list.
    const markets = vi.fn(() => Promise.resolve([]))
    const find = resultFinder({ event, markets } as never, tell)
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

  /** Kalshi some months later: the event still answers, without its markets. They are in the archive. */
  function archived(changes: Partial<MarketSpec> | null) {
    const tell = vi.fn<(problem: string) => void>()
    const event = vi.fn(() => Promise.resolve({ title: "", markets: [] }))
    const markets = vi.fn(() =>
      Promise.resolve([
        { spec: market({ ticker: "OTHER", result: "yes" }) },
        ...(changes ? [{ spec: market(changes) }] : []),
      ])
    )
    const find = resultFinder({ event, markets } as never, tell)
    return { find: () => find(market()), tell, event, markets }
  }

  it.each<[string, Partial<MarketSpec>, number]>([
    ["yes", { status: "settled", result: "yes" }, 10_000],
    ["no", { status: "settled", result: "no" }, 0],
    ["a value in between", { status: "settled", payout: 4_000 }, 4_000],
  ])(
    "looks in the archive when the event no longer lists the market: %s",
    async (_, spec, payout) => {
      const { find, markets } = archived(spec)
      expect(await find()).toBe(payout)
      expect(markets.mock.calls).toEqual([
        [{ eventTicker: "TEST", archive: true }],
      ])
    }
  )

  it("does not ask the archive while the event lists the market", async () => {
    const tell = vi.fn<(problem: string) => void>()
    const event = vi.fn(() =>
      Promise.resolve({ title: "", markets: [{ spec: market() }] })
    )
    const markets = vi.fn(() => Promise.resolve([]))
    const find = resultFinder({ event, markets } as never, tell)
    expect(await find(market())).toBeNull()
    expect(markets).not.toHaveBeenCalled()
  })

  it("waits when the archive does not list the market either", async () => {
    const { find, markets } = archived(null)
    expect(await find()).toBeNull()
    expect(markets).toHaveBeenCalledTimes(1)
  })
})
