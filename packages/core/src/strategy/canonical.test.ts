import { describe, expect, it } from "vitest"

import type { Rule } from "../rule"
import { ruleWith } from "../sim/testing"
import { SCHEMA_VERSION, toBody } from "./body"
import { canonicalText, contentHash } from "./canonical"
import type { AnyBody } from "./canonical"
import { FROZEN } from "./frozen"

const hashOf = (rule: Rule): string => contentHash(toBody(rule, "btc-15m"))

describe("the frozen examples", () => {
  it("are there for every schema version, one each", () => {
    expect(FROZEN.map(({ schemaVersion }) => schemaVersion)).toEqual(
      Array.from({ length: SCHEMA_VERSION }, (_, i) => i + 1)
    )
  })

  it.each(FROZEN)(
    "of version $schemaVersion keeps its hash",
    ({ schemaVersion, stored, hash }) => {
      const body = JSON.parse(stored) as AnyBody
      expect(body.schemaVersion).toBe(schemaVersion)
      expect(contentHash(body)).toBe(hash)
      // The text is a body too, and the same one.
      const again = JSON.parse(canonicalText(body)) as AnyBody
      expect(contentHash(again)).toBe(hash)
    }
  )
})

describe("canonicalText", () => {
  it("sorts the keys and leaves out what is not set", () => {
    const body = { schemaVersion: 1, b: { d: null, c: "¢" }, a: undefined }
    expect(canonicalText(body)).toBe(
      '{"b":{"c":"¢","d":null},"schemaVersion":1}'
    )
  })

  it("rounds prices to a hundredth of a cent and turns -0 into 0", () => {
    const body = {
      schemaVersion: 1,
      order: { offset: -0.000001 },
      exit: { target: 4.12999999 },
    }
    expect(canonicalText(body)).toBe(
      '{"exit":{"target":4.13},"order":{"offset":0},"schemaVersion":1}'
    )
  })

  it("refuses what JSON cannot say", () => {
    for (const broken of [NaN, Infinity, 1n, () => 1])
      expect(() =>
        canonicalText({ schemaVersion: 1, broken } as AnyBody)
      ).toThrow()
    expect(() => canonicalText({ schemaVersion: 99 })).toThrow(/99/)
  })
})

describe("contentHash", () => {
  const priced = (max: number): Rule =>
    ruleWith({ filters: { price: { min: 30, max } } })
  const moved = (bps: number): Rule =>
    ruleWith({
      entry: { kind: "bitcoin_move", bps, seconds: 10, stance: "follow" },
    })

  it("is another one as soon as the engine can tell the difference", () => {
    expect(hashOf(priced(70.000001))).toBe(hashOf(priced(70)))
    expect(hashOf(priced(70.01))).not.toBe(hashOf(priced(70)))
    // The engine compares moves of Bitcoin as they were typed.
    expect(hashOf(moved(2.500001))).not.toBe(hashOf(moved(2.5)))
    expect(contentHash(toBody(ruleWith(), "btc-hourly"))).not.toBe(
      hashOf(ruleWith())
    )
  })

  it("does not move when the numbers behind the odds are left out, and names another strategy when they are set", () => {
    const edge = { kind: "edge", minEdge: 1, odds: "model" } as const
    const fixed = ruleWith({ entry: edge })
    const unset = ruleWith({ entry: { ...edge, numbers: undefined } })
    const nightly = ruleWith({ entry: { ...edge, numbers: "nightly" } })
    expect(hashOf(unset)).toBe(hashOf(fixed))
    expect(canonicalText(toBody(unset, "btc-15m"))).not.toContain("numbers")
    expect(hashOf(nightly)).not.toBe(hashOf(fixed))
    expect(canonicalText(toBody(nightly, "btc-15m"))).toContain(
      '"entry":{"kind":"edge","minEdge":1,"numbers":"nightly","odds":"model"}'
    )
  })
})
