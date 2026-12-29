import { describe, expect, it } from "vitest"

import { ruleWith } from "../sim/testing"
import { toBody } from "./body"
import { contentHash } from "./canonical"
import { ENGINE_VERSION, firstVersion, nextVersion } from "./version"

const body = toBody(ruleWith(), "btc-15m")
const changed = toBody(ruleWith({ cooldown: 30 }), "btc-15m")

describe("the versions of a strategy", () => {
  it("start with a draft of version 1", () => {
    expect(firstVersion("late", body)).toEqual({
      id: "late@1",
      strategyId: "late",
      n: 1,
      schemaVersion: 1,
      contentHash: contentHash(body),
      contractTypeId: "btc-15m",
      minEngineVersion: ENGINE_VERSION,
      publishedTs: null,
      withdrawnTs: null,
    })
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
