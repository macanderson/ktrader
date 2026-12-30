import { describe, expect, it } from "vitest"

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

  it("is the fourth one for odds from the numbers that are learned each night, whatever the order", () => {
    const edge = { kind: "edge", minEdge: 1, odds: "model" } as const
    const nightly = { ...edge, numbers: "nightly" } as const
    expect(engineNeeded({ entry: edge, order: take })).toBe(1)
    expect(engineNeeded({ entry: nightly, order: take })).toBe(4)
    expect(
      engineNeeded({ entry: nightly, order: { ...take, bidFirst: 5 } })
    ).toBe(4)
    // A field that is there and not set is a field that is left out.
    expect(
      engineNeeded({ entry: { ...edge, numbers: undefined }, order: take })
    ).toBe(1)
  })
})

describe("a bot's engine, against the rule that it is given", () => {
  const take = { kind: "take", maxSlippage: 0 } as const
  const entry = { kind: "edge", minEdge: 1, odds: "model" } as const
  const plain = { entry, order: take }
  const upToEdge = { entry, order: { ...take, upTo: "edge" } } as const
  const bidsFirst = { entry, order: { ...take, maxSlippage: 10, bidFirst: 5 } }

  it("is new enough for every rule when it is the engine of this code", () => {
    for (const rule of [plain, upToEdge, bidsFirst])
      expect(engineGap({ engine: ENGINE_VERSION }, rule)).toBeNull()
  })

  it("is too old for what came after it, and the gap names both engines", () => {
    expect(engineGap({ engine: 1 }, plain)).toBeNull()
    expect(engineGap({ engine: 1 }, upToEdge)).toEqual({ needed: 2, has: 1 })
    expect(engineGap({ engine: 2 }, upToEdge)).toBeNull()
    expect(engineGap({ engine: 2 }, bidsFirst)).toEqual({ needed: 3, has: 2 })
    expect(engineGap({ engine: 3 }, bidsFirst)).toBeNull()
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
    // One that this engine cannot trade says so, and `dueUpgrade` leaves it out.
    const edge = { kind: "edge", minEdge: 1, odds: "model" } as const
    const entry = { ...edge, numbers: "nightly" } as const
    const nightly = toBody(ruleWith({ entry }), "btc-15m")
    expect(firstVersion("late", nightly).minEngineVersion).toBe(4)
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
