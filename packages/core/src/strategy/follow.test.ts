import { describe, expect, it } from "vitest"

import { ruleWith } from "../sim/testing"
import { toBody } from "./body"
import { dueUpgrade } from "./follow"
import type { StrategyPin } from "./follow"
import { ENGINE_VERSION, firstVersion } from "./version"
import type { StrategyVersion } from "./version"

const pin: StrategyPin = {
  strategyId: "late",
  versionId: "late@1",
  follow: { kind: "channel", channel: "stable" },
}
const head: StrategyVersion = {
  ...firstVersion("late", toBody(ruleWith(), "btc-15m")),
  id: "late@2",
  n: 2,
  publishedTs: 1,
}
const approved = { kind: "manual", approvedVersionId: "late@2" } as const

describe("dueUpgrade", () => {
  it("moves to the version that the owner agreed to", () => {
    expect(dueUpgrade(pin, head, true, approved)).toBe(head)
  })

  it("waits while the bot holds a position", () => {
    expect(dueUpgrade(pin, head, false, approved)).toBeNull()
  })

  it("stays until the owner asks, and for the version they saw", () => {
    for (const approvedVersionId of [null, "late@1", "late@3"])
      expect(
        dueUpgrade(pin, head, true, { kind: "manual", approvedVersionId })
      ).toBeNull()
  })

  it("never moves a pinned bot", () => {
    const follow = { kind: "pinned", versionId: "late@1" } as const
    expect(dueUpgrade({ ...pin, follow }, head, true, approved)).toBeNull()
  })

  it.each<[string, StrategyVersion | null]>([
    ["nothing", null],
    ["a draft", { ...head, publishedTs: null }],
    ["a withdrawn version", { ...head, withdrawnTs: 2 }],
    ["another strategy", { ...head, strategyId: "early" }],
    [
      "one for a newer engine",
      { ...head, minEngineVersion: ENGINE_VERSION + 1 },
    ],
  ])("does not move to %s", (_name, channelHead) => {
    expect(dueUpgrade(pin, channelHead, true, approved)).toBeNull()
  })

  it("does not move to the version it already trades", () => {
    const now = { ...pin, versionId: "late@2" }
    expect(dueUpgrade(now, head, true, approved)).toBeNull()
  })
})
