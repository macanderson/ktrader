import type { Order } from "@ktrader/core"
import { DOLLAR } from "@ktrader/core"
import { orderWith, ruleWith } from "@ktrader/core/sim/testing"
import type { BotSaved, SavedRun } from "@ktrader/db"
import { describe, expect, it } from "vitest"

import { booksOf, runIdOf } from "./saved"
import { freshState } from "./trader"

const run: SavedRun = {
  id: "rabcx",
  mode: "paper",
  startedTs: 1,
  endedTs: null,
  stopReason: null,
  note: "",
  rule: ruleWith(),
  checksum: `r1-${"0".repeat(28)}`,
  counted: false,
  carried: 0,
}
const order = (clientId: string): Order => orderWith({ clientId })

/** A document as a bot wrote it that did not know what `Books` adds. */
const old = (orders: Order[]): BotSaved => ({
  ...freshState(100 * DOLLAR),
  lease: { holder: "a", startedTs: 0, endsTs: null, leaseUntil: 0 },
  run,
  unsaved: { orders, fills: [] },
})

describe("the saved state", () => {
  it("finds the run of an order by its id, also for one that sells after a stop", () => {
    expect(runIdOf("rabc-TEST-1-1", ["rabcx", "rabc"])).toBe("rabc")
    expect(runIdOf("rabcx-TEST-1-1", ["rabcx", "rabc"])).toBe("rabcx")
    expect(runIdOf("rabcxx-TEST-1-1", ["rabcx", "rabc"])).toBe("rabcx")
    expect(runIdOf("rother-TEST-1-1", ["rabcx", "rabc"])).toBe(null)
  })

  it("loads when an older bot wrote it, and counts what names no run it knows", () => {
    const { books, lost } = booksOf(
      old([order("rabcx-TEST-1-1"), order("rgone-TEST-1-1")])
    )
    expect(books.unsaved.orders).toEqual([
      { ...order("rabcx-TEST-1-1"), runId: "rabcx" },
    ])
    expect(lost).toBe(1)
    expect(books).toMatchObject({ pastRuns: [], equity: [], signalBreak: null })
  })

  it("reads back what it wrote, and leaves out what makes no sense", () => {
    const { books } = booksOf(old([order("rabcx-TEST-1-1")]))
    const full = {
      ...books,
      equity: [{ runId: "rabcx", ts: 2, pnl: 3 }],
      signalBreak: { ts: 4, why: "It was changed." },
    }
    const copy = JSON.parse(JSON.stringify(full)) as BotSaved
    expect(booksOf(copy)).toEqual({ books: full, lost: 0 })
    const odd = { ...copy, pastRuns: [null, {}], equity: 7, signalBreak: "no" }
    expect(booksOf(odd).books).toMatchObject({
      pastRuns: [],
      equity: [],
      signalBreak: null,
    })
  })
})
