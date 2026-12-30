import { DOLLAR } from "@ktrader/core"
import type { CashPlace, CashTransfer } from "@ktrader/core"
import { describe, expect, it } from "vitest"

import { hearLists, nextMove, NO_MOVES } from "./cash-lists"
import type { CashBooks, CashLists } from "./cash-lists"
import { CashMoves } from "./cash-moves"

/** The exchange of the bot's markets, and the one where money is paid in. */
const HERE = 2
const MAIN = 0
const NOW = 1_800_000_000_000
const SECOND = 1_000
const MINUTE = 60_000
const HOUR = 60 * MINUTE

const place = (
  cash: number,
  shard = MAIN,
  changedTs = NOW - HOUR
): CashPlace => ({ shard, cash: cash * DOLLAR, changedTs })

let ids = 0
const transfer = (change: Partial<CashTransfer>): CashTransfer => ({
  id: `transfer-${++ids}`,
  clientId: null,
  from: HERE,
  to: MAIN,
  amount: 10 * DOLLAR,
  status: "complete",
  createdTs: NOW - MINUTE,
  ...change,
})

/** `transfers` as Kalshi lists them: the newest first. */
const lists = (
  places: CashPlace[],
  transfers: CashTransfer[] = [],
  askedAt = NOW
): CashLists => ({ places, transfers, askedAt })

/** What the bot would move after such lists. */
const moved = (one: CashLists, before: CashBooks = NO_MOVES) => {
  const { books, isClear } = hearLists(before, one, HERE)
  return isClear ? nextMove(books, one, HERE) : "not clear"
}

/** The bot's own moves carry this mark. */
const OWN = "6b747264-aaaa"

describe("the next move of cash", () => {
  it("is everything on the exchange that has the most, in hundredths of a cent", () => {
    expect(moved(lists([place(25.000_055), place(7, 1)]))).toEqual({
      from: MAIN,
      amount: 25_000_000,
    })
    expect(moved(lists([place(25), place(40, 1)]))).toEqual({
      from: 1,
      amount: 40 * DOLLAR,
    })
  })

  it("is none for less than a cent, or with nothing elsewhere", () => {
    expect(moved(lists([place(0.0099)]))).toBeNull()
    expect(moved(lists([place(0)]))).toBeNull()
    expect(moved(lists([]))).toBeNull()
  })

  it("waits until cash has been there for five seconds, because the list of the transfers may not have it yet", () => {
    expect(moved(lists([place(25, MAIN, NOW - 4 * SECOND)]))).toBeNull()
    expect(moved(lists([place(25, MAIN, NOW - 5 * SECOND)]))).not.toBeNull()
  })
})

describe("cash that a person moved by hand", () => {
  it("stays where they put it, and what lay there before does not", () => {
    const byHand = transfer({ amount: 10 * DOLLAR })
    const one = lists([place(25, MAIN, byHand.createdTs)], [byHand])
    expect(moved(one)).toEqual({ from: MAIN, amount: 15 * DOLLAR })
    const { books } = hearLists(NO_MOVES, one, HERE)
    expect(books).toEqual({
      open: null,
      seen: byHand.id,
      left: { [MAIN]: 10 * DOLLAR },
    })
    // Counted once, however often the list shows it.
    expect(hearLists(books, one, HERE).books).toEqual(books)
  })

  it("is no longer theirs once it is gone from there", () => {
    const byHand = transfer({ amount: 10 * DOLLAR })
    const left = { [MAIN]: 10 * DOLLAR }
    const before = { open: null, seen: byHand.id, left }
    // They took it out. What is paid in later is nobody's.
    const { books } = hearLists(before, lists([place(0)], [byHand]), HERE)
    expect(books.left).toEqual({})
    expect(moved(lists([place(30)], [byHand]), books)).toEqual({
      from: MAIN,
      amount: 30 * DOLLAR,
    })
    // They brought it back.
    const back = transfer({ from: MAIN, to: HERE, amount: 10 * DOLLAR })
    expect(moved(lists([place(5)], [back, byHand]), before)).toEqual({
      from: MAIN,
      amount: 5 * DOLLAR,
    })
  })

  it("is looked for one day back at the first look", () => {
    const old = transfer({ createdTs: NOW - 25 * HOUR })
    expect(moved(lists([place(10)], [old]))).not.toBeNull()
    const recent = transfer({ createdTs: NOW - 23 * HOUR })
    expect(moved(lists([place(10)], [recent]))).toBeNull()
  })

  it("is told from what the bot moved itself", () => {
    // The bot traded on the main exchange then.
    const own = transfer({ clientId: OWN })
    expect(moved(lists([place(10)], [own]))).not.toBeNull()
  })
})

describe("lists that do not fit together yet", () => {
  it("decide nothing while a transfer is on its way or seconds old", () => {
    const places = [place(25)]
    const pending = transfer({ status: "pending" })
    expect(moved(lists(places, [pending]))).toBe("not clear")
    const fresh = transfer({ createdTs: NOW - 4 * SECOND })
    expect(moved(lists(places, [fresh]))).toBe("not clear")
  })

  it("decide nothing while a balance is from before a transfer, for a minute at the most", () => {
    const byHand = transfer({ createdTs: NOW - 30 * SECOND })
    const stale = place(25, MAIN, NOW - HOUR)
    expect(moved(lists([stale], [byHand]))).toBe("not clear")
    const later = lists([stale], [byHand], NOW + 30 * SECOND)
    expect(moved(later)).toEqual({ from: MAIN, amount: 15 * DOLLAR })
  })
})

describe("a move that the books have open", () => {
  const open = {
    id: OWN,
    from: MAIN,
    to: HERE,
    amount: 25 * DOLLAR,
    decidedTs: NOW - 20 * SECOND,
  }
  const before = { ...NO_MOVES, open }

  it("goes out again as it is while Kalshi's list does not know it", () => {
    expect(moved(lists([place(25)]), before)).toBe("again")
    // More was paid in meanwhile. That is for the next move.
    expect(moved(lists([place(40)]), before)).toBe("again")
  })

  it("is given up when its cash is gone, once the list had a minute to say where to", () => {
    const gone = [place(5)]
    expect(moved(lists(gone), before)).toBeNull()
    expect(moved(lists(gone, [], NOW + MINUTE), before)).toBe("give up")
    const wrongWay = { ...before, open: { ...open, to: 5 } }
    expect(moved(lists([place(25)]), wrongWay)).toBeNull()
  })

  it("is given up after an hour in which nothing came of it", () => {
    expect(moved(lists([place(25)], [], NOW + HOUR), before)).toBe("give up")
  })

  it("is over when the list says how it ended", () => {
    const own = { clientId: OWN, from: MAIN, to: HERE, amount: open.amount }
    const pending = transfer({ ...own, status: "pending" })
    const waits = hearLists(before, lists([place(0)], [pending]), HERE)
    expect(waits).toMatchObject({ books: before, ended: null, isClear: false })
    for (const status of ["complete", "failed"] as const) {
      const ended = transfer({ ...own, status, createdTs: NOW - SECOND })
      const heard = hearLists(before, lists([place(0)], [ended]), HERE)
      expect(heard).toMatchObject({ books: { open: null }, ended })
    }
  })
})

describe("after moves that failed", () => {
  const failed = (createdTs: number) =>
    transfer({
      clientId: OWN,
      from: MAIN,
      to: HERE,
      status: "failed",
      createdTs,
    })

  it("waits half a minute, twice as long after each, and an hour at the most", () => {
    const at = (failures: number, waitedMs: number) => {
      const last = NOW - waitedMs
      const rows = Array.from({ length: failures }, (_, i) =>
        failed(last - i * HOUR)
      )
      return moved(lists([place(25)], rows))
    }
    expect(at(1, 29 * SECOND)).toBeNull()
    expect(at(1, 30 * SECOND)).not.toBeNull()
    expect(at(2, 59 * SECOND)).toBeNull()
    expect(at(2, 60 * SECOND)).not.toBeNull()
    expect(at(20, HOUR - SECOND)).toBeNull()
    expect(at(20, HOUR)).not.toBeNull()
  })

  it("counts only those since the last one that worked", () => {
    const worked = transfer({ clientId: OWN, from: MAIN, to: HERE })
    const rows = [failed(NOW - 40 * SECOND), worked, failed(NOW - HOUR)]
    const places = [place(25, MAIN, NOW - 35 * SECOND)]
    expect(moved(lists(places, rows))).not.toBeNull()
  })
})

describe("what one process knows", () => {
  const uuid = "01234567-89ab-4cde-8f01-23456789abcd"
  /** Kalshi answers the question that is out. */
  const hears = (
    moves: CashMoves,
    now: number,
    places: CashPlace[],
    transfers: CashTransfer[] = []
  ) => {
    expect(moves.isDue(now, NO_MOVES)).toBe(true)
    moves.places = places
    moves.answered(transfers)
  }
  const decide = (
    moves: CashMoves,
    books: CashBooks,
    now: number,
    may = true
  ) => moves.decide(books, HERE, now, may, uuid)

  it("names a move so that the list tells it from a person's", () => {
    const moves = new CashMoves()
    hears(moves, NOW, [place(25)])
    expect(decide(moves, NO_MOVES, NOW).send).toEqual({
      id: "6b747264-89ab-4cde-8f01-23456789abcd",
      from: MAIN,
      to: HERE,
      amount: 25 * DOLLAR,
      decidedTs: NOW,
    })
  })

  it("takes in what was moved, and moves nothing, while no run may", () => {
    const moves = new CashMoves()
    const byHand = transfer({})
    hears(moves, NOW, [place(25)], [byHand])
    const step = decide(moves, NO_MOVES, NOW, false)
    expect(step).toMatchObject({ send: null, books: { seen: byHand.id } })
  })

  it("comes to the same again until the books are saved, and to nothing after that", () => {
    const moves = new CashMoves()
    hears(moves, NOW, [place(25)])
    const step = decide(moves, NO_MOVES, NOW)
    expect(decide(moves, NO_MOVES, NOW)).toEqual(step)
    moves.done(step, NOW)
    expect(decide(moves, step.books, NOW)).toMatchObject({
      books: step.books,
      send: null,
    })
  })

  it("sends a move that nobody knows of again after half a minute, and a new process at once", () => {
    const moves = new CashMoves()
    hears(moves, NOW, [place(25)])
    const step = decide(moves, NO_MOVES, NOW)
    moves.done(step, NOW)
    for (const [after, sends] of [
      [15 * SECOND, false],
      [30 * SECOND, true],
    ] as const) {
      const now = NOW + after
      hears(moves, now, [place(25)])
      const { send } = decide(moves, step.books, now)
      expect(send).toEqual(sends ? step.send : null)
    }
    const other = new CashMoves()
    hears(other, NOW + 20 * SECOND, [place(25)])
    const { send } = decide(other, step.books, NOW + 20 * SECOND)
    expect(send).toEqual(step.send)
  })

  it("says a refusal once, waits longer each time, and tells the page why", () => {
    const moves = new CashMoves()
    let books = NO_MOVES
    let now = NOW
    const problems: (string | null)[] = []
    const waits: number[] = []
    for (let i = 0; i < 3; i++) {
      const began = now
      let sent = null
      while (sent === null) {
        now += 15 * SECOND
        hears(moves, now, [place(25)])
        const step = decide(moves, books, now)
        moves.done(step, now)
        ;({ books } = step)
        sent = step.send
      }
      waits.push(now - began)
      moves.told(sent, "Kalshi says no.")
      const step = decide(moves, books, now)
      moves.done(step, now)
      ;({ books } = step)
      expect(books.open).toBeNull()
      problems.push(step.problem)
    }
    expect(waits).toEqual([15 * SECOND, 30 * SECOND, 60 * SECOND])
    expect(problems).toEqual([
      expect.stringContaining("Kalshi says no."),
      null,
      null,
    ])
    expect(moves.stuckWords(books)).toContain("Kalshi says no.")
  })

  it("asks every fifteen seconds, and every two while a move or new cash is on its way", () => {
    const moves = new CashMoves()
    hears(moves, NOW, [place(25)])
    expect(moves.isDue(NOW + 14 * SECOND, NO_MOVES)).toBe(false)
    const { books } = decide(moves, NO_MOVES, NOW)
    expect(moves.isDue(NOW + 2 * SECOND, books)).toBe(true)
    // One question at a time.
    expect(moves.isDue(NOW + MINUTE, books)).toBe(false)
    moves.places = [place(25, MAIN, NOW + SECOND)]
    moves.answered([])
    expect(moves.isDue(NOW + 4 * SECOND, NO_MOVES)).toBe(true)
  })

  it("tells the page when a person left everything there, or when Kalshi says nothing", () => {
    const moves = new CashMoves()
    hears(moves, NOW, [place(10)])
    expect(moves.stuckWords(NO_MOVES)).toBeNull()
    const left = { [MAIN]: 10 * DOLLAR }
    expect(moves.stuckWords({ ...NO_MOVES, left })).toMatch(/by hand/)
    moves.answered(null, "Kalshi did not answer in time.")
    expect(moves.stuckWords(NO_MOVES)).toMatch(/in time/)
  })
})
