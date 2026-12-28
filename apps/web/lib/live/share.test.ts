import { describe, expect, it } from "vitest"

import { share } from "./share"

const desk = () => ({
  ts: 1,
  index: { value: 50_000, change1h: null as number | null },
  rows: [
    { ticker: "A", quote: { bid: 10, ask: 11 } },
    { ticker: "B", quote: { bid: 20, ask: 21 } },
  ],
})

describe("sharing the unchanged parts", () => {
  it("returns the old object when nothing changed", () => {
    const before = desk()
    expect(share(before, desk())).toBe(before)
  })

  it("replaces only what changed and everything around it", () => {
    const before = desk()
    const next = desk()
    if (next.rows[1]) next.rows[1].quote.bid = 19
    const shared = share(before, next)
    expect(shared).not.toBe(before)
    expect(shared.index).toBe(before.index)
    expect(shared.rows).not.toBe(before.rows)
    expect(shared.rows[0]).toBe(before.rows[0])
    expect(shared.rows[1]).not.toBe(before.rows[1])
    expect(shared.rows[1]?.quote).toEqual({ bid: 19, ask: 21 })
  })

  it("does not touch the old object", () => {
    const before = desk()
    const next = desk()
    next.ts = 2
    next.index.change1h = 5
    share(before, next)
    expect(before).toEqual(desk())
  })

  it("notices lists that grew or shrank", () => {
    const before = [{ a: 1 }, { a: 2 }]
    const longer = share(before, [{ a: 1 }, { a: 2 }, { a: 3 }])
    expect(longer).toHaveLength(3)
    expect(longer[1]).toBe(before[1])
    const shorter = share(before, [{ a: 1 }])
    expect(shorter).toEqual([{ a: 1 }])
    expect(share([], [])).toEqual([])
  })

  it("tells null, missing, zero and lists apart", () => {
    expect(share({ a: null }, { a: undefined })).toEqual({ a: undefined })
    const missing = share({ a: 1 }, { b: undefined } as object)
    expect(Object.keys(missing)).toEqual(["b"])
    expect(share({ a: undefined }, { b: undefined })).toHaveProperty("b")
    expect(share({ a: 0 }, { a: null })).toEqual({ a: null })
    expect(share([], {})).toEqual({})
    expect(share({}, [])).toEqual([])
    expect(share(null, desk())).toEqual(desk())
    expect(share(desk(), null)).toBeNull()
  })

  it("never takes a Map or a Date for unchanged, because it cannot see inside", () => {
    const before = { odds: new Map([["A", 1]]), day: new Date(1) }
    const next = { odds: new Map([["A", 2]]), day: new Date(2) }
    const shared = share(before, next)
    expect(shared.odds.get("A")).toBe(2)
    expect(shared.day.getTime()).toBe(2)
  })

  it("treats a number that is not a number as equal to itself", () => {
    const before = { odds: Number.NaN }
    expect(share(before, { odds: Number.NaN })).toBe(before)
  })
})
