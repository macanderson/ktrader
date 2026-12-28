import { describe, expect, it } from "vitest"
import { createRecent } from "./recent"

const T = 1_798_416_000_000

describe("createRecent", () => {
  it("answers with the reading in force at that moment, never a later one", () => {
    const recent = createRecent()
    recent.add({ ts: T + 200, value: 1 })
    recent.add({ ts: T + 3_200, value: 4 })
    expect(recent.at(T - 1)).toBeNull()
    expect(recent.at(T + 2_900)).toBe(1)
    expect(recent.at(T + 3_199)).toBe(1)
    expect(recent.at(T + 3_900)).toBe(4)
    expect(recent.last).toEqual({ ts: T + 3_200, value: 4 })
  })

  it("does not pass an old reading off as current", () => {
    const recent = createRecent()
    recent.add({ ts: T, value: 1 })
    expect(recent.at(T + 15_000)).toBe(1)
    expect(recent.at(T + 16_000)).toBeNull()
  })

  it("ignores late readings and lets a newer one replace its own second", () => {
    const recent = createRecent()
    recent.add({ ts: T + 100, value: 1 })
    recent.add({ ts: T + 900, value: 2 })
    recent.add({ ts: T + 500, value: 3 })
    expect(recent.at(T + 999)).toBe(2)
  })

  it("forgets readings older than its span instead of mixing them in", () => {
    const recent = createRecent(60_000)
    recent.add({ ts: T, value: 1 })
    recent.add({ ts: T + 60_000, value: 2 })
    expect(recent.at(T)).toBeNull()
    expect(recent.at(T + 60_000)).toBe(2)
  })
})
