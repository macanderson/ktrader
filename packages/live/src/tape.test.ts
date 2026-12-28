import type { Print } from "@ktrader/core"
import type { KalshiRest } from "@ktrader/kalshi/rest"
import type { Row } from "@ktrader/kalshi/wire"
import { describe, expect, it } from "vitest"

import { createTape, readTrades } from "./tape"
import { tradeRow } from "./testing/fake-kalshi"

const print = (n: number, ts = n, ticker = "A"): Print => ({
  id: `${ticker}${n}`,
  ticker,
  ts,
  price: 5_000,
  qty: 100,
  taker: "yes",
  block: false,
})
const range = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, i) => print(from + i))
const times = (event: { prints: readonly Print[] } | null) =>
  event?.prints.map(({ ts }) => ts)

describe("createTape", () => {
  it("passes every trade on once, oldest first", () => {
    const tape = createTape()
    expect(times(tape.add([print(3), print(1), print(2)]))).toEqual([1, 2, 3])
    expect(times(tape.add([print(2), print(4), print(4)]))).toEqual([4])
    expect(tape.add([print(2)])).toBeNull()
    expect(times(tape.snapshot())).toEqual([1, 2, 3, 4])
  })

  it("puts late trades where they belong", () => {
    const tape = createTape()
    tape.add([print(1), print(5)])
    expect(times(tape.add([print(3), print(6)]))).toEqual([3, 6])
    expect(times(tape.snapshot())).toEqual([1, 3, 5, 6])
  })

  it("knows the last price, whatever comes late and whatever was agreed on privately", () => {
    const tape = createTape()
    expect(tape.lastPrice("A")).toBeNull()
    tape.add([
      { ...print(5), price: 4_000 },
      { ...print(6), price: 4_100 },
      { ...print(7), price: 9_000, block: true },
    ])
    tape.add([{ ...print(4), price: 3_000 }], { A: 0 })
    expect(tape.lastPrice("A")).toBe(4_100)
    expect(tape.knownUntil("A")).toBe(7)
    // Of several trades in the same instant the last one counts.
    tape.add([
      { ...print(8, 9), price: 4_200 },
      { ...print(9, 9), price: 4_300 },
    ])
    expect(tape.lastPrice("A")).toBe(4_300)
  })

  it("says from when on nothing is missing, once and whenever that changes", () => {
    const tape = createTape()
    expect(tape.snapshot().completeFrom).toEqual({})
    expect(tape.add([], { A: 5 })).toEqual({
      type: "prints",
      prints: [],
      completeFrom: { A: 5 },
    })
    expect(tape.add([], { A: 5 })).toBeNull()
    expect(tape.add([print(9)], { A: 5 })).not.toHaveProperty("completeFrom")
    expect(tape.add([print(9)], { A: 8, B: 1 })).toMatchObject({
      completeFrom: { A: 8, B: 1 },
    })
    expect(tape.snapshot().completeFrom).toEqual({ A: 8, B: 1 })
  })

  it("forgets the oldest trades and tells only those who join later", () => {
    const tape = createTape(100)
    tape.add([], { A: 0, B: 110 })
    tape.add(range(0, 120))
    expect(tape.snapshot().completeFrom).toEqual({ A: 0, B: 110 })
    const event = tape.add([print(120)])
    // Whoever was listening has seen them all.
    expect(event).toEqual({ type: "prints", prints: [print(120)] })
    expect(times(tape.snapshot())).toEqual(times({ prints: range(21, 121) }))
    expect(tape.snapshot().completeFrom).toEqual({ A: 21, B: 110 })
    // A second copy of a forgotten trade must not count twice.
    expect(tape.add([print(5)])).toBeNull()
  })

  it("knows how far it got only after someone has read the past", () => {
    const tape = createTape()
    tape.add([print(5)])
    expect(tape.knownUntil("A")).toBeNull()
    tape.add([print(3), print(4)], { A: 0, B: 0 })
    expect(tape.knownUntil("A")).toBe(5)
    // Read, and nothing was there yet.
    expect(tape.knownUntil("B")).toBeNull()
  })

  it("drops the contracts nobody follows any more", () => {
    const tape = createTape()
    tape.add([print(1), print(2, 2, "B")], { A: 0, B: 0 })
    tape.keep(new Set(["B"]))
    expect(tape.snapshot()).toEqual({
      type: "prints",
      prints: [print(2, 2, "B")],
      completeFrom: { B: 0 },
    })
    expect(tape.lastPrice("A")).toBeNull()
    expect(tape.knownUntil("A")).toBeNull()
  })
})

describe("readTrades", () => {
  const { signal } = new AbortController()
  const spec = { ticker: "A", openTs: 1_000_000 }
  const refusal = new Error("too many requests")

  /** A list of trades, newest first, and the page Kalshi refuses. */
  function kalshi(prints: Print[], refusedPage = Infinity) {
    const asked: unknown[] = []
    const rows = prints.toReversed().map(tradeRow)
    const rest: Pick<KalshiRest, "list"> = {
      async list(path, field, { query, enough }) {
        asked.push([path, field, query])
        const found: Row[] = []
        for (let page = 1; ; page++) {
          await Promise.resolve()
          if (page === refusedPage) throw refusal
          const some = rows.slice(found.length, found.length + 1_000)
          found.push(...some)
          if (found.length === rows.length || enough?.(some)) return found
        }
      },
    }
    return { rest, asked }
  }
  const after = (from: number, count: number) =>
    range(spec.openTs + from, spec.openTs + from + count)

  it("starts at the open and says that everything since then is there", async () => {
    const { rest, asked } = kalshi(after(0, 4_200))
    expect(await readTrades(rest, spec, null, signal)).toEqual({
      ticker: "A",
      prints: after(0, 4_200),
      completeFrom: { A: 1_000_000 },
    })
    expect(asked).toEqual([
      [
        "/markets/trades",
        "trades",
        { ticker: "A", limit: 1_000, min_ts: 1_000 },
      ],
    ])
  })

  it("goes on from the last trade, with a little overlap", async () => {
    // Kalshi only knows whole seconds, so its list begins a little too early.
    const { rest, asked } = kalshi(after(56_000, 4_000))
    const last = spec.openTs + 59_500
    expect(await readTrades(rest, spec, last, signal)).toEqual({
      ticker: "A",
      prints: after(56_500, 3_500),
      completeFrom: {},
    })
    expect(asked).toMatchObject([[{}, {}, { min_ts: 1_056 }]])
  })

  it("says when there was more than five pages can hold", async () => {
    const { rest } = kalshi(after(0, 5_700))
    expect(await readTrades(rest, spec, null, signal)).toEqual({
      ticker: "A",
      prints: after(700, 5_000),
      completeFrom: { A: spec.openTs + 701 },
    })
  })

  it("is complete when five pages are exactly enough", async () => {
    const { rest } = kalshi(after(0, 5_000))
    expect(await readTrades(rest, spec, null, signal)).toMatchObject({
      completeFrom: { A: spec.openTs },
    })
  })

  it("is complete when even a cut list reaches back to the last known trade", async () => {
    const { rest } = kalshi(after(0, 5_700))
    const oldest = spec.openTs + 700
    expect(await readTrades(rest, spec, oldest, signal)).toMatchObject({
      completeFrom: {},
    })
    expect(await readTrades(rest, spec, oldest - 1, signal)).toMatchObject({
      completeFrom: { A: oldest + 1 },
    })
  })

  it("keeps the pages it has when Kalshi refuses the next one", async () => {
    const { rest } = kalshi(after(0, 5_000), 3)
    expect(await readTrades(rest, spec, null, signal)).toEqual({
      ticker: "A",
      prints: after(3_000, 2_000),
      completeFrom: { A: spec.openTs + 3_001 },
    })
  })

  it("fails when there is not a single page, or nobody waits any more", async () => {
    const { rest } = kalshi(after(0, 5_000), 1)
    await expect(readTrades(rest, spec, null, signal)).rejects.toBe(refusal)
    const late = kalshi(after(0, 5_000), 3)
    await expect(
      readTrades(late.rest, spec, null, AbortSignal.abort())
    ).rejects.toBe(refusal)
    // An empty page with more to come says nothing about what was traded.
    const empty: Pick<KalshiRest, "list"> = {
      list(_path, _field, { enough }) {
        enough?.([])
        return Promise.reject(refusal)
      },
    }
    await expect(readTrades(empty, spec, null, signal)).rejects.toBe(refusal)
  })
})
