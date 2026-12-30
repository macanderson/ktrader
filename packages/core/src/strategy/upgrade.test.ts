import { describe, expect, it } from "vitest"

import { EVERY_MINUTE } from "../rules/learned-odds"
import { SAMPLE_RULES } from "../testing/sample-rules"
import { ruleWith } from "../sim/testing"
import { parseBody, SCHEMA_VERSION, toBody } from "./body"
import { contentHash } from "./canonical"
import { FROZEN } from "./frozen"
import { readBody, upgradeBody, UPGRADES } from "./upgrade"
import type { OldBody, Upgrade } from "./upgrade"

/** Writing to it throws, so a step that is not pure cannot hide. */
function frozen<T>(value: T): T {
  if (typeof value === "object" && value !== null) {
    Object.values(value).forEach(frozen)
    Object.freeze(value)
  }
  return value
}

describe("readBody", () => {
  it.each(FROZEN)(
    "reads version $schemaVersion and leaves what is stored alone",
    ({ stored, hash }) => {
      const body = frozen(JSON.parse(stored) as OldBody)
      const read = readBody(body)
      expect(read).toMatchObject({
        ok: true,
        body: { schemaVersion: SCHEMA_VERSION },
      })
      expect(JSON.stringify(body)).toBe(stored)
      expect(contentHash(body)).toBe(hash)
    }
  )

  /** The order styles that came after the first engine. */
  const newer = [
    {
      id: "up-to-the-edge",
      rule: {
        ...EVERY_MINUTE,
        order: { kind: "take", maxSlippage: 0, upTo: "edge" },
      },
    },
    {
      id: "bid-first",
      rule: {
        ...EVERY_MINUTE,
        order: { kind: "take", maxSlippage: 10, bidFirst: 5 },
      },
    },
    {
      id: "bid-below-the-offer",
      rule: {
        ...EVERY_MINUTE,
        order: {
          kind: "take",
          maxSlippage: 10,
          bidFirst: 5,
          bidAt: "below_offer",
        },
      },
    },
    {
      id: "waits-for-the-minute",
      rule: {
        ...EVERY_MINUTE,
        entry: {
          kind: "edge",
          minEdge: 1,
          odds: "blended",
          waitsForMinute: true,
        },
      },
    },
  ] as const

  it.each([
    ...SAMPLE_RULES,
    { id: "every-minute", rule: EVERY_MINUTE },
    ...newer,
  ])("reads $id as it was saved", ({ rule }) => {
    const body = toBody(rule, "btc-15m")
    expect(readBody(JSON.parse(JSON.stringify(body)))).toEqual({
      ok: true,
      body,
    })
  })

  it("has a step from every older version", () => {
    for (let version = 1; version < SCHEMA_VERSION; version++)
      expect(UPGRADES[version]).toBeTypeOf("function")
  })

  const body = toBody(ruleWith(), "btc-15m")

  it("still reads a body that today's bounds would refuse", () => {
    const old = { ...body, cooldown: 1_000_000 }
    expect(parseBody(old).ok).toBe(false)
    expect(readBody(old)).toEqual({ ok: true, body: old })
  })

  it("reads a body that names the numbers behind its odds, and keeps its hash", () => {
    const nightly = {
      ...body,
      entry: { kind: "edge", minEdge: 1, odds: "model", numbers: "nightly" },
    }
    expect(readBody(nightly)).toEqual({ ok: true, body: nightly })
    const stored: unknown = JSON.parse(JSON.stringify(nightly))
    const read = readBody(stored)
    expect(read.ok && contentHash(read.body)).toBe(contentHash(nightly))
  })

  it("reads a body with a highest edge, keeps its hash, and rounds it as the engine does", () => {
    const small = {
      ...body,
      entry: { kind: "edge", minEdge: 0.5, maxEdge: 1, odds: "model" },
    }
    const read = readBody(JSON.parse(JSON.stringify(small)))
    expect(read).toEqual({ ok: true, body: small })
    expect(read.ok && contentHash(read.body)).toBe(contentHash(small))
    const of = (maxEdge?: number): string => {
      const other = { ...small, entry: { ...small.entry, maxEdge } }
      return contentHash(other)
    }
    expect(of(1.001)).toBe(of(1))
    expect(of(1.01)).not.toBe(of(1))
    // Not set is the same as left out.
    const { maxEdge: _most, ...entry } = small.entry
    const open = { ...small, entry }
    expect(of(undefined)).toBe(contentHash(open))
  })

  it("keeps a field that it does not know", () => {
    const newer = { ...body, later: 1 }
    expect(readBody(newer)).toEqual({ ok: true, body: newer })
  })

  const { filters: _filters, ...withoutFilters } = body
  it.each<[string, unknown, string]>([
    ["nothing", null, ""],
    ["a list", [], ""],
    [
      "a body without a version",
      { ...body, schemaVersion: undefined },
      "schemaVersion",
    ],
    ["version 0", { ...body, schemaVersion: 0 }, "schemaVersion"],
    ["half a version", { ...body, schemaVersion: 1.5 }, "schemaVersion"],
    ["a body from the future", { ...body, schemaVersion: 99 }, "schemaVersion"],
    ["a missing field", withoutFilters, "filters"],
    ["a word for a number", { ...body, cooldown: "30" }, "cooldown"],
    [
      "a word for the seconds at the bid",
      { ...body, order: { kind: "take", maxSlippage: 0, bidFirst: "5" } },
      "order.bidFirst",
    ],
    [
      "a place for the bid that nobody knows",
      {
        ...body,
        order: { kind: "take", maxSlippage: 0, bidFirst: 5, bidAt: "ask" },
      },
      "order.bidAt",
    ],
    [
      "a limit that nobody knows",
      { ...body, order: { kind: "take", maxSlippage: 0, upTo: "price" } },
      "order.upTo",
    ],
    [
      "a word for the highest edge",
      {
        ...body,
        entry: { kind: "edge", minEdge: 1, maxEdge: "2", odds: "model" },
      },
      "entry.maxEdge",
    ],
    [
      "a word for waiting for the minute",
      {
        ...body,
        entry: { kind: "edge", minEdge: 1, odds: "model", waitsForMinute: "1" },
      },
      "entry.waitsForMinute",
    ],
    [
      "numbers that nobody knows",
      {
        ...body,
        entry: { kind: "edge", minEdge: 1, odds: "model", numbers: "weekly" },
      },
      "entry.numbers",
    ],
  ])("refuses %s", (_name, stored, field) => {
    const read = readBody(stored)
    expect(read.ok ? null : read.problems[0]?.field).toBe(field)
  })
})

describe("a version 2 that does not exist yet", () => {
  /** A made-up change: seconds become milliseconds, and there is a new field. */
  const toSecond: Upgrade = ({ cooldown, ...rest }) => ({
    ...rest,
    cooldownMs: Number(cooldown) * 1_000,
    fresh: false,
  })
  const toThird: Upgrade = (body) => ({ ...body, fresh: null })
  const upgrades = { 1: toSecond, 2: toThird }
  const stored = (): OldBody => {
    const [first] = FROZEN
    if (!first) throw new Error("There is no frozen example.")
    return frozen(JSON.parse(first.stored) as OldBody)
  }

  it("does not change the hash of a body written at version 1", () => {
    const body = stored()
    const upgraded = upgradeBody(body, 2, upgrades)
    expect(upgraded).toMatchObject({
      schemaVersion: 2,
      cooldownMs: 30_000,
      fresh: false,
      market: "updown",
    })
    expect(upgraded).not.toHaveProperty("cooldown")
    expect(body.schemaVersion).toBe(1)
    expect(contentHash(body)).toBe(FROZEN[0]?.hash)
  })

  it("is passed on the way to version 3", () => {
    expect(upgradeBody(stored(), 3, upgrades)).toMatchObject({
      schemaVersion: 3,
      cooldownMs: 30_000,
      fresh: null,
    })
  })

  it("cannot be skipped", () => {
    expect(() => upgradeBody(stored(), 3, { 1: toSecond })).toThrow(/version 2/)
  })
})
