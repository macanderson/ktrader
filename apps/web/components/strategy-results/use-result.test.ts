import { describe, expect, it } from "vitest"

import type { StrategyResult } from "@/app/strategies/load"

import { type Found, keep, type Kept, shownFor } from "./use-result"

const found = (title: string): Found => ({
  results: [{ title } as StrategyResult],
})
const NOTHING: Kept = { of: null, value: null, problem: null }

describe("the answers about one strategy", () => {
  const read = keep(NOTHING, "first", { value: found("First"), problem: null })

  it("stay while the same strategy is asked for again", () => {
    const asked = keep(read, "first", { value: null, problem: "No answer." })
    expect(shownFor(asked, "first")).toEqual({
      value: found("First"),
      problem: "No answer.",
    })
  })

  it("are never shown for another one", () => {
    expect(shownFor(read, "second")).toEqual({ value: null, problem: null })
    // Also not when the question about the other one gets no answer.
    const failed = keep(read, "second", { value: null, problem: "No answer." })
    expect(shownFor(failed, "second")).toEqual({
      value: null,
      problem: "No answer.",
    })
  })

  it("make way for the newer ones", () => {
    const next = keep(read, "second", { value: found("Second"), problem: null })
    expect(shownFor(next, "second").value).toEqual(found("Second"))
    expect(shownFor(next, "first").value).toBeNull()
  })
})
