import { bodyHash, STRATEGIES } from "@ktrader/core/strategy/catalog"
import { describe, expect, it } from "vitest"

import type { StrategyRef } from "./names"
import { refInPath, strategyPath, versionPath } from "./version-path"

const lastPart = (path: string): string => path.slice("/strategies/".length)

describe("the page of a strategy", () => {
  it("has a short address for a version, which leads back to it", () => {
    const version = STRATEGIES[0]?.versions[0]
    if (!version) throw new Error("The catalog is empty.")
    const path = versionPath(bodyHash(version.rule))
    expect(path).toBe(`/strategies/${version.id}`)
    expect(refInPath(lastPart(path ?? ""))).toBe(`version:${version.id}`)
  })

  it("names every other rule in full", () => {
    for (const ref of [
      "saved:4f0c",
      "run:paper-2026.b00001/odds",
    ] as StrategyRef[]) {
      const part = lastPart(strategyPath(ref))
      expect(part).not.toContain("/")
      expect(refInPath(part)).toBe(ref)
    }
  })

  it("has none for a rule outside the catalog, and survives a broken address", () => {
    expect(versionPath("nothing")).toBeNull()
    expect(refInPath("%E0%A4%A")).toBe("%E0%A4%A")
  })
})
