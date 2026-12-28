import { describe, expect, it } from "vitest"

import { lifetimeOf } from "./lifetime"

const now = 1_800_000_000_000
const base = { now, maxDuration: 800, deadline: undefined, seconds: null }

describe("lifetimeOf", () => {
  it("ends ten seconds before the limit", () => {
    expect(lifetimeOf(base)).toBe(790_000)
  })

  it("believes the platform when it names a deadline", () => {
    // A plan that allows less than the route asks for.
    const deadline = new Date(now + 300_000)
    expect(lifetimeOf({ ...base, deadline })).toBe(290_000)
    expect(lifetimeOf({ ...base, deadline: new Date(now + 1) })).toBe(0)
  })

  it("ends early on request, never late", () => {
    expect(lifetimeOf({ ...base, seconds: "8" })).toBe(8_000)
    expect(lifetimeOf({ ...base, seconds: "0.5" })).toBe(500)
    expect(lifetimeOf({ ...base, seconds: "99999" })).toBe(790_000)
  })

  it.each(["", "0", "-5", "soon", "NaN", "Infinity"])(
    "ignores ?seconds=%s",
    (seconds) => {
      expect(lifetimeOf({ ...base, seconds })).toBe(790_000)
    }
  )
})
