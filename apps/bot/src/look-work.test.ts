/**
 * What a look costs. All bots on paper share one thread with the line to Kalshi, and each of
 * them looks up to fifty times a second. Work that every look does again makes the messages of
 * all of them late.
 */
import type { Rule } from "@ktrader/core"
import { hashOf } from "@ktrader/core/rules/hash"
import { findVersion } from "@ktrader/core/strategy/catalog"
import { expect, it, vi } from "vitest"

import { sha256 } from "../../../packages/core/src/strategy/sha256"
import { bench, CASH, LIMITS, market, OPEN } from "./testing/bench"

vi.mock("@ktrader/core/rules/hash", { spy: true })
vi.mock("../../../packages/core/src/strategy/sha256", { spy: true })

it("names the strategies of a run once, and not again at every look", async () => {
  const bitcoin = market({ ticker: "BTC15-1", seriesTicker: "BTC15" })
  const rules = ["learned-odds@12", "above-98@3"].map((id): Rule => {
    const rule = findVersion(id)?.rule
    if (!rule) throw new Error(`The catalog lacks ${id}.`)
    return structuredClone(rule)
  })
  const desk = bench(OPEN + 60_000)
  await desk.control({
    enabled: true,
    mode: "paper",
    limits: LIMITS,
    armedTs: desk.now,
    armedUntil: desk.now + 3_600_000,
    flattenOnStop: false,
    plan: {
      kind: "set",
      legs: rules.map((rule, n) => ({
        id: `s${n}`,
        rule,
        markets: [{ series: "BTC15", share: 0.5 }],
      })),
    },
  })
  const trader = desk.trader("one")
  desk.list(bitcoin)
  const look = async (): Promise<void> => {
    desk.quote(bitcoin.ticker, 40, 42)
    await desk.run(500)
  }
  for (let n = 0; n < 20; n++) await look()
  expect(trader.state?.run?.legs).toHaveLength(2)
  expect(trader.state?.account.cash).toBe(CASH)
  const callsOf = (): number =>
    vi.mocked(hashOf).mock.calls.length + vi.mocked(sha256).mock.calls.length
  const before = callsOf()
  expect(before).toBeGreaterThan(0)
  for (let n = 0; n < 50; n++) await look()
  expect((await desk.status())?.legs?.map(({ id }) => id)).toEqual(["s0", "s1"])
  // Commands that are read again are another object, so they are named again: once in ten looks.
  expect(callsOf() - before).toBeLessThanOrEqual(5)
})
