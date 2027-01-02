import { describe, expect, it } from "vitest"

import { rightsProblem } from "./rights"
import type { SourceId, SourceRight } from "./rights"
import { NOW } from "./testing"

const right = (changes: Partial<SourceRight> = {}): SourceRight => ({
  source: "kalshi",
  use: "derived",
  untilTs: null,
  evidence: "document-1",
  ...changes,
})
const problem = (
  rights: SourceRight[],
  sources: SourceId[] = ["kalshi"],
  now = NOW
): string | null =>
  rightsProblem({ name: "Sample", sources }, rights, "derived", now)

describe("the right to use a source", () => {
  it("is there when it is on record", () => {
    expect(problem([right()])).toBeNull()
  })

  it("is not there by itself", () => {
    expect(problem([])).toBe(
      "Sample has no valid right to sell numbers worked out from data from kalshi."
    )
  })

  it("is for one use only", () => {
    expect(problem([right({ use: "internal" })])).not.toBeNull()
    expect(problem([right({ use: "display" })])).not.toBeNull()
  })

  it("is over at its end", () => {
    expect(problem([right({ untilTs: NOW + 1 })])).toBeNull()
    expect(problem([right({ untilTs: NOW })])).not.toBeNull()
    // A newer one takes its place.
    expect(problem([right({ untilTs: NOW }), right()])).toBeNull()
  })

  it("needs a document", () => {
    expect(problem([right({ evidence: "" })])).not.toBeNull()
    expect(problem([right({ evidence: " " })])).not.toBeNull()
  })

  it("is needed for every source", () => {
    const sources: SourceId[] = ["kalshi", "kraken"]
    expect(problem([right()], sources)).toMatch(/kraken/)
    expect(problem([right(), right({ source: "kraken" })], sources)).toBeNull()
  })

  it("for Kalshi's own data does not cover the prices that it only relays", () => {
    const sources: SourceId[] = ["kalshi", "pyth"]
    expect(problem([right()], sources)).toMatch(/pyth/)
  })

  it("is not there for a contract type that hides its sources", () => {
    expect(problem([right()], [])).toBe("Sample does not name its sources.")
  })
})
