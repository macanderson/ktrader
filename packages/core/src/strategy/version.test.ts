import { describe, expect, it } from "vitest"

import type { Rule } from "../rule"
import { LADDER_ABOVE_98 } from "../rules/ladder-above-98"
import { ruleWith } from "../sim/testing"
import { toBody } from "./body"
import { contentHash } from "./canonical"
import {
  ENGINE_VERSION,
  engineGap,
  engineNeeded,
  firstVersion,
  nextVersion,
} from "./version"

const body = toBody(ruleWith(), "btc-15m")
const changed = toBody(ruleWith({ cooldown: 30 }), "btc-15m")

describe("the engine that a rule needs", () => {
  const take = { kind: "take", maxSlippage: 10 } as const
  const ALWAYS = { kind: "always", side: "yes" } as const
  const needed = (order: Parameters<typeof engineNeeded>[0]["order"]) =>
    engineNeeded({ entry: ALWAYS, order })

  it("is the first one for everything that the first one could do", () => {
    expect(needed({ kind: "take", maxSlippage: 0 })).toBe(1)
    expect(needed(take)).toBe(1)
    const wait = { kind: "wait", offset: 0, cancelAfter: 60 } as const
    expect(needed({ ...wait, cancelOnMove: null })).toBe(1)
  })

  it("is a newer one for an order that an older engine cannot read", () => {
    expect(needed({ kind: "take", maxSlippage: 0, upTo: "edge" })).toBe(2)
    expect(needed({ ...take, bidFirst: 5 })).toBe(3)
    expect(
      needed({ kind: "take", maxSlippage: 0, upTo: "edge", bidFirst: 5 })
    ).toBe(3)
  })

  it("is never newer than the engine of this code", () => {
    expect(needed({ ...take, bidFirst: 5 })).toBeLessThanOrEqual(ENGINE_VERSION)
  })

  it("is the fourth one for a size that an older engine cannot read", () => {
    const sized = (size: Rule["size"]) =>
      engineNeeded({ entry: ALWAYS, order: take, size })
    const kelly = { kind: "kelly", fraction: 0.5, bankroll: 100 } as const
    // Where the older engines stop: 10,000 contracts, $10,000, and from 1% to 100% of the Kelly stake.
    for (const size of [
      { kind: "contracts", contracts: 10_000 },
      { kind: "dollars", dollars: 10_000 },
      { ...kelly, fraction: 1, cap: null },
      { ...kelly, fraction: 0.01, cap: 10_000 },
      { kind: "kelly", fraction: 1, maxDollars: 10_000 },
    ] as const)
      expect(sized(size)).toBe(1)
    for (const size of [
      { kind: "contracts", contracts: 10_001 },
      { kind: "dollars", dollars: 10_000.01 },
      { ...kelly, fraction: 1.01, cap: null },
      { ...kelly, fraction: 0.009, cap: null },
      { ...kelly, cap: 10_000.01 },
      { ...kelly, bankroll: 10_000.01, cap: null },
      { kind: "kelly", fraction: 1, maxDollars: 10_000.01 },
    ] as const)
      expect(sized(size)).toBe(4)
    // They stop at 100 buys of one contract as well.
    const often = (maxEntries: number) =>
      engineNeeded({ entry: ALWAYS, order: take, maxEntries })
    expect(often(100)).toBe(1)
    expect(often(101)).toBe(4)
    // The newest thing in a rule decides, and a body without a size asks for nothing.
    const size = { kind: "contracts", contracts: 10_001 } as const
    const order = { ...take, bidFirst: 5 }
    expect(engineNeeded({ entry: ALWAYS, order, size })).toBe(4)
    expect(engineNeeded({ entry: ALWAYS, order })).toBe(3)
    expect(ENGINE_VERSION).toBeGreaterThanOrEqual(4)
  })

  it("is the fifth one for odds from the numbers that are learned each night, whatever the order", () => {
    const edge = { kind: "edge", minEdge: 1, odds: "model" } as const
    const nightly = { ...edge, numbers: "nightly" } as const
    expect(engineNeeded({ entry: edge, order: take })).toBe(1)
    expect(engineNeeded({ entry: nightly, order: take })).toBe(5)
    expect(
      engineNeeded({ entry: nightly, order: { ...take, bidFirst: 5 } })
    ).toBe(5)
    const size = { kind: "contracts", contracts: 10_001 } as const
    expect(engineNeeded({ entry: nightly, order: take, size })).toBe(5)
    // A field that is there and not set is a field that is left out.
    expect(
      engineNeeded({ entry: { ...edge, numbers: undefined }, order: take })
    ).toBe(1)
  })

  it("is the sixth one for all strikes of an hour as one market, whatever else it asks for", () => {
    const edge = { kind: "edge", minEdge: 1, odds: "model" } as const
    const of = (market: Rule["market"]) =>
      engineNeeded({ market, entry: edge, order: take })
    expect(of("ladder")).toBe(6)
    // An older engine trades each of these as it always did.
    for (const market of ["updown", "above", "range"] as const)
      expect(of(market)).toBe(1)
    expect(engineNeeded(LADDER_ABOVE_98)).toBe(6)
    expect(engineGap({ engine: 5 }, LADDER_ABOVE_98)).toEqual({
      needed: 6,
      has: 5,
    })
    expect(engineGap({ engine: 6 }, LADDER_ABOVE_98)).toBeNull()
  })

  it("is the seventh one for a rule with a highest edge, whatever the order", () => {
    const small = {
      kind: "edge",
      minEdge: 0.5,
      maxEdge: 1,
      odds: "blended",
    } as const
    const rule = { entry: small, order: take }
    expect(engineNeeded(rule)).toBe(7)
    expect(
      engineNeeded({ entry: { ...small, maxEdge: undefined }, order: take })
    ).toBe(1)
    // An engine from before would buy the large edges too, or refuse all of its commands.
    for (let engine = 1; engine < 7; engine++)
      expect(engineGap({ engine }, rule)).toEqual({ needed: 7, has: engine })
    expect(engineGap({ engine: 7 }, rule)).toBeNull()
  })

  it("is the seventh one for a first bid one step below the offer, whatever else it asks for", () => {
    const below = { ...take, bidFirst: 5, bidAt: "below_offer" } as const
    expect(needed(below)).toBe(7)
    const nightly = {
      kind: "edge",
      minEdge: 1,
      odds: "model",
      numbers: "nightly",
    } as const
    expect(engineNeeded({ entry: nightly, order: below })).toBe(7)
    // A field that is there and not set is a field that is left out.
    expect(needed({ ...below, bidAt: undefined })).toBe(3)
    // No engine from before reads it, or it would bid at the best bid as if nothing were said.
    const rule = { entry: nightly, order: below }
    for (let engine = 1; engine < 7; engine++)
      expect(engineGap({ engine }, rule)).toEqual({ needed: 7, has: engine })
    expect(engineGap({}, rule)).toEqual({ needed: 7, has: 1 })
    expect(engineGap({ engine: 7 }, rule)).toBeNull()
  })

  it("is the eighth one for a turn that waits for its minute, whatever else it asks for", () => {
    const edge = { kind: "edge", minEdge: 1, odds: "model" } as const
    const waits = { ...edge, waitsForMinute: true } as const
    const below = { ...take, bidFirst: 5, bidAt: "below_offer" } as const
    for (const order of [take, below])
      expect(engineNeeded({ entry: waits, order })).toBe(8)
    expect(
      engineNeeded({
        entry: { ...edge, waitsForMinute: undefined },
        order: take,
      })
    ).toBe(1)
    // An older engine would decide at once, or refuse all of its commands.
    const rule = { entry: waits, order: take }
    expect(engineGap({ engine: 7 }, rule)).toEqual({ needed: 8, has: 7 })
    expect(engineGap({ engine: 8 }, rule)).toBeNull()
  })
})

describe("a bot's engine, against the rule that it is given", () => {
  const take = { kind: "take", maxSlippage: 0 } as const
  const entry = { kind: "edge", minEdge: 1, odds: "model" } as const
  const plain = { entry, order: take }
  const upToEdge = { entry, order: { ...take, upTo: "edge" } } as const
  const larger = {
    ...plain,
    size: { kind: "contracts", contracts: 20_000 },
  } as const
  const bidsFirst = { entry, order: { ...take, maxSlippage: 10, bidFirst: 5 } }

  it("is new enough for every rule when it is the engine of this code", () => {
    for (const rule of [plain, upToEdge, bidsFirst, larger])
      expect(engineGap({ engine: ENGINE_VERSION }, rule)).toBeNull()
  })

  it("is too old for what came after it, and the gap names both engines", () => {
    expect(engineGap({ engine: 1 }, plain)).toBeNull()
    expect(engineGap({ engine: 1 }, upToEdge)).toEqual({ needed: 2, has: 1 })
    expect(engineGap({ engine: 2 }, upToEdge)).toBeNull()
    expect(engineGap({ engine: 2 }, bidsFirst)).toEqual({ needed: 3, has: 2 })
    expect(engineGap({ engine: 3 }, bidsFirst)).toBeNull()
    expect(engineGap({ engine: 3 }, larger)).toEqual({ needed: 4, has: 3 })
    expect(engineGap({ engine: 4 }, larger)).toBeNull()
  })

  it("is the first engine when the status does not say which", () => {
    expect(engineGap({}, plain)).toBeNull()
    expect(engineGap({}, upToEdge)).toEqual({ needed: 2, has: 1 })
    expect(engineGap({}, bidsFirst)).toEqual({ needed: 3, has: 1 })
  })

  it("is the first engine when the status names something that is no number of an engine", () => {
    for (const engine of [Number.NaN, 2.5, "3", null])
      expect(
        engineGap({ engine } as Parameters<typeof engineGap>[0], upToEdge)
      ).toEqual({ needed: 2, has: 1 })
  })

  it("stands in nobody's way while no bot has reported", () => {
    expect(engineGap(null, bidsFirst)).toBeNull()
  })
})

describe("the versions of a strategy", () => {
  it("start with a draft of version 1", () => {
    expect(firstVersion("late", body)).toEqual({
      id: "late@1",
      strategyId: "late",
      n: 1,
      schemaVersion: 1,
      contentHash: contentHash(body),
      contractTypeId: "btc-15m",
      minEngineVersion: 1,
      publishedTs: null,
      withdrawnTs: null,
    })
  })

  it("ask for no newer engine than their body needs", () => {
    const take = { kind: "take", maxSlippage: 0 } as const
    const asks = (order: Parameters<typeof engineNeeded>[0]["order"]) => {
      const next = nextVersion(
        firstVersion("late", body),
        toBody(ruleWith({ order, cooldown: 30, every: 60 }), "btc-15m")
      )
      return next.ok ? next.version.minEngineVersion : null
    }
    expect(asks(take)).toBe(1)
    expect(asks({ ...take, upTo: "edge" })).toBe(2)
    expect(asks({ ...take, bidFirst: 5 })).toBe(3)
    expect(asks({ ...take, bidFirst: 5, bidAt: "below_offer" })).toBe(7)
  })

  it("count up, and the next one is a draft again", () => {
    const first = {
      ...firstVersion("late", body),
      publishedTs: 1,
      withdrawnTs: 2,
    }
    expect(nextVersion(first, changed)).toEqual({
      ok: true,
      version: {
        ...firstVersion("late", changed),
        id: "late@2",
        n: 2,
      },
    })
  })

  it("refuse a body that says the same", () => {
    const first = firstVersion("late", body)
    const resized = toBody(
      ruleWith({ size: { kind: "contracts", contracts: 9 } }),
      "btc-15m"
    )
    for (const same of [body, resized])
      expect(nextVersion(first, same)).toEqual({
        ok: false,
        problem: "Nothing has changed since version 1.",
      })
  })

  it("stay with one contract type", () => {
    const moved = toBody(ruleWith({ cooldown: 30 }), "btc-hourly")
    expect(nextVersion(firstVersion("late", body), moved)).toMatchObject({
      ok: false,
      problem: expect.stringContaining("btc-hourly") as string,
    })
  })
})
