import type { Order, Position } from "@ktrader/core"
import { DEFAULT_LIMITS, DOLLAR, NEW_RUN_SIZES } from "@ktrader/core"
import { openAccount } from "@ktrader/core/risk/account"
import { market, orderWith, ruleWith } from "@ktrader/core/sim/testing"
import type { BotSaved, SavedRun } from "@ktrader/db"
import { describe, expect, it } from "vitest"

import {
  accountOf,
  booksOf,
  isNewStart,
  nextSizes,
  runIdOf,
  shardOf,
  sizesOf,
  usefulRuns,
} from "./saved"
import type { PastRun } from "./saved"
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

describe("how a run sizes its orders", () => {
  const ended = { ...run, endedTs: 500 }
  const comeback = { tries: 1, nextTs: 505 }

  it("is the way of the older bot for a run that says nothing about it", () => {
    expect(sizesOf(run)).toEqual({})
    expect(sizesOf({ ...run, sizes: { hundredths: true } })).toEqual({
      hundredths: true,
    })
  })

  it("is the new way for the first run, and for every run that the owner starts", () => {
    expect(nextSizes(null, 1)).toBe(NEW_RUN_SIZES)
    expect(nextSizes(ended, 600)).toBe(NEW_RUN_SIZES)
    // The owner did not wait for the bot to start again by itself.
    expect(nextSizes({ ...ended, comeback }, 600)).toBe(NEW_RUN_SIZES)
  })

  it("stays what it was for a run that the bot starts again by itself", () => {
    expect(nextSizes({ ...ended, comeback }, 1)).toEqual({})
    const sizes = { hundredths: true, withinBook: true } as const
    expect(nextSizes({ ...ended, comeback, sizes }, 1)).toEqual(sizes)
  })
})

describe("whether the owner has started the bot again", () => {
  const ended = { ...run, endedTs: 500 }

  it("is told by the start that the run had used up, whatever the clocks said", () => {
    const used = { ...ended, usedArmedTs: 900 }
    expect(isNewStart(used, 900)).toBe(false)
    // Dated before the end of the run by a clock that was right.
    expect(isNewStart(used, 400)).toBe(true)
    expect(isNewStart(used, 901)).toBe(true)
  })

  it("is told by the dates when an older version of the bot ended the run", () => {
    expect(isNewStart(ended, 500)).toBe(false)
    expect(isNewStart(ended, 501)).toBe(true)
    // Read back from a document in which the date is no number.
    const broken = { ...old([]), run: { ...ended, usedArmedTs: "soon" } }
    const { books } = booksOf(broken)
    expect(books.run).not.toHaveProperty("usedArmedTs")
  })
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
    expect(books).toMatchObject({
      pastRuns: [],
      equity: [],
      signalBreak: null,
      groups: [],
    })
  })

  it("is about Kalshi's exchange for crypto until it names another one", () => {
    const { books } = booksOf(old([]))
    expect(shardOf(books)).toBe(2)
    expect(books).not.toHaveProperty("shard")
    const named = (shard: unknown) =>
      shardOf(booksOf(Object.assign(old([]), { shard })).books)
    expect(named(5)).toBe(5)
    // What is no such number says nothing.
    expect(["5", -1, 2.5, null].map(named)).toEqual([2, 2, 2, 2])
  })

  it("gives what is held to the last run when nobody noted who bought it, or the note does not fit", () => {
    const held = (ticker: string, qty: number): Position => ({
      ticker,
      qty,
      cost: qty * 5_000,
      realized: 0,
      fees: 0,
    })
    const document = old([])
    const saved = {
      ...document,
      markets: { C: market({ ticker: "C" }) },
      account: {
        ...document.account,
        positions: { A: held("A", 300), B: held("B", 200), C: held("C", 0) },
      },
    }
    const last = { A: { rabcx: held("A", 300) }, B: { rabcx: held("B", 200) } }
    expect(booksOf(saved).books.shares).toEqual(last)
    const noted = {
      A: { rfirst: held("A", 100), rabcx: held("A", 200) },
      // An older bot traded on and left this behind.
      B: { rfirst: held("B", 100) },
      // Two runs on opposite sides: both still need the result.
      C: { rfirst: held("C", 100), rabcx: held("C", -100) },
    }
    const mixed = { ...saved, shares: noted }
    expect(booksOf(mixed).books.shares).toEqual({
      A: noted.A,
      B: last.B,
      C: noted.C,
    })
    // Without the market nobody will ever hear that result.
    expect(booksOf({ ...mixed, markets: {} }).books.shares).toEqual({
      A: noted.A,
      B: last.B,
    })
  })

  it("keeps what a person holds by hand apart, as long as the note fits the account", () => {
    const held = (ticker: string, qty: number): Position => ({
      ticker,
      qty,
      cost: Math.abs(qty) * 5_000,
      realized: 0,
      fees: 0,
    })
    const document = old([])
    const tickers = ["BESIDE", "ALONE", "SOLD", "OLD", "BROKEN"]
    const saved = {
      ...document,
      markets: Object.fromEntries(
        tickers.map((ticker) => [ticker, market({ ticker })])
      ),
      account: {
        ...document.account,
        positions: {
          BESIDE: held("BESIDE", 150),
          ALONE: held("ALONE", 70),
          SOLD: held("SOLD", 0),
          OLD: held("OLD", 300),
          BROKEN: held("BROKEN", 40),
        },
      },
      shares: {
        BESIDE: { rabcx: held("BESIDE", 100) },
        SOLD: { rabcx: held("SOLD", 100) },
        // An older bot traded on and left this and its note behind.
        OLD: { rabcx: held("OLD", 100) },
      },
      byHand: { BESIDE: 50, ALONE: 70, SOLD: -100, OLD: 20, BROKEN: "40" },
    }
    const { shares, byHand } = booksOf(saved).books
    expect(shares).toEqual({
      BESIDE: saved.shares.BESIDE,
      SOLD: saved.shares.SOLD,
      OLD: { rabcx: held("OLD", 300) },
      BROKEN: { rabcx: held("BROKEN", 40) },
    })
    expect(byHand).toEqual({ BESIDE: 50, ALONE: 70, SOLD: -100 })
  })

  it("leaves out what it cannot read of its note about moves of cash, and never sends a move that it guessed", () => {
    const open = {
      id: "6b747264-aaaa",
      from: 0,
      to: 2,
      amount: 5 * DOLLAR,
      decidedTs: 1,
    }
    const left = { shard: 0, amount: DOLLAR, ts: 1 }
    const note = { open, seen: "transfer-1", left: [left] }
    const read = (cashMoves: unknown) =>
      booksOf({ ...old([]), cashMoves } as BotSaved).books.cashMoves
    expect(read(note)).toEqual(note)
    expect(read(undefined)).toBeUndefined()
    for (const damaged of ["text", 7, []]) expect(read(damaged)).toBeUndefined()
    const broken: Record<string, unknown>[] = [
      { id: 7 },
      { from: -1 },
      { to: "2" },
      { amount: 0.5 },
      { decidedTs: null },
    ]
    for (const part of broken)
      expect(read({ ...note, open: { ...open, ...part } })).toEqual({
        ...note,
        open: null,
      })
    expect(read({ open: "x", seen: 3, left: { 0: DOLLAR } })).toEqual({
      open: null,
      seen: null,
      left: [],
    })
    const parts = [{ ...left, shard: "0" }, left, { ...left, amount: NaN }, 5]
    expect(read({ ...note, left: parts })).toEqual(note)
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

describe("an earlier run", () => {
  const past = (id: string, isSaved = true): PastRun => ({
    row: {
      id,
      mode: "paper",
      plan: { kind: "rule", rule: run.rule, counted: false, checksum: null },
      limits: DEFAULT_LIMITS,
      limitChanges: [],
      startedTs: 1,
      updatedTs: 2,
      endedTs: 2,
      stopReason: "stopped_by_owner",
      pnl: 0,
      fees: 0,
    },
    isSaved,
  })
  const { books } = booksOf(old([]))

  it("is kept while it is the last run, is not saved, has a point of its curve waiting, or a result to come", () => {
    const pastRuns = [
      past("rabcx"),
      past("runsaved", false),
      past("rpoint"),
      past("rbought"),
      past("rdone"),
    ]
    const position = { ticker: "A", qty: 100, cost: 1, realized: 0, fees: 0 }
    const shares = { A: { rbought: position } }
    const equity = [{ runId: "rpoint", ts: 2, pnl: 0 }]
    expect(
      usefulRuns({ ...books, pastRuns, equity, shares }).map(
        ({ row }) => row.id
      )
    ).toEqual(["rabcx", "runsaved", "rpoint", "rbought"])
  })

  it("is counted with its own books after a change of mode", () => {
    const paper = openAccount(100 * DOLLAR)
    const demo = openAccount(5 * DOLLAR)
    expect(accountOf({ mode: "paper", account: paper, shelved: {} }, run)).toBe(
      paper
    )
    expect(
      accountOf({ mode: "demo", account: demo, shelved: { paper } }, run)
    ).toBe(paper)
  })
})
