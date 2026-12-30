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
  })

  it("does not pass an old reading off as current", () => {
    const recent = createRecent()
    recent.add({ ts: T, value: 1 })
    expect(recent.at(T + 15_000)).toBe(1)
    expect(recent.at(T + 16_000)).toBeNull()
  })

  it("keeps the last reading of each second, whatever order they came in", () => {
    const recent = createRecent()
    recent.add({ ts: T + 100, value: 1 })
    recent.add({ ts: T + 900, value: 2 })
    recent.add({ ts: T + 500, value: 3 })
    expect(recent.at(T + 999)).toBe(2)
    // From a second that has none.
    recent.add({ ts: T - 1_000, value: 4 })
    expect(recent.at(T - 1)).toBe(4)
    expect(recent.at(T + 999)).toBe(2)
  })

  it("goes on after one with a date from the future", () => {
    const recent = createRecent()
    recent.add({ ts: T + 600_000, value: 1 })
    recent.add({ ts: T, value: 2 })
    expect(recent.at(T)).toBe(2)
    recent.add({ ts: T + 600_500, value: 3 })
    expect(recent.at(T + 600_500)).toBe(3)
  })

  it("forgets readings older than its span instead of mixing them in", () => {
    const recent = createRecent(60_000)
    recent.add({ ts: T, value: 1 })
    recent.add({ ts: T + 60_000, value: 2 })
    expect(recent.at(T)).toBeNull()
    expect(recent.at(T + 60_000)).toBe(2)
  })
})
