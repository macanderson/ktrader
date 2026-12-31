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

/** What somebody else moved to the main exchange, still there. */
const theirs = (dollars: number, ts = NOW - MINUTE) => ({
  shard: MAIN,
  amount: dollars * DOLLAR,
  ts,
})

describe("cash that somebody else than the bot moved", () => {
  it("stays where they put it, and what lay there before does not", () => {
    const byHand = transfer({ amount: 10 * DOLLAR })
    const one = lists([place(25, MAIN, byHand.createdTs)], [byHand])
    expect(moved(one)).toEqual({ from: MAIN, amount: 15 * DOLLAR })
    const { books } = hearLists(NO_MOVES, one, HERE)
    expect(books).toEqual({
      open: null,
      seen: byHand.id,
      left: [theirs(10)],
    })
    // Counted once, however often the list shows it.
    expect(hearLists(books, one, HERE).books).toEqual(books)
  })

  it("is no longer theirs once it is gone from there", () => {
    const byHand = transfer({ amount: 10 * DOLLAR })
    const left = [theirs(10)]
    const before = { open: null, seen: byHand.id, left }
    // They took it out. What is paid in later is nobody's.
    const { books } = hearLists(before, lists([place(0)], [byHand]), HERE)
    expect(books.left).toEqual([])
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

  it("is cash like any other a day later, each part a day after it was moved", () => {
    // Kalshi moves cash by itself too, for an order placed in its app, and what the order does not use stays there.
    const first = transfer({ createdTs: NOW - 23 * HOUR })
    const second = transfer({ amount: 4 * DOLLAR })
    const at = (afterMs: number) => {
      const now = NOW + afterMs
      const { books } = hearLists(
        NO_MOVES,
        lists([place(14)], [second, first]),
        HERE
      )
      return moved(lists([place(14)], [second, first], now), books)
    }
    expect(at(0)).toBeNull()
    expect(at(HOUR - SECOND)).toBeNull()
    expect(at(HOUR)).toEqual({ from: MAIN, amount: 10 * DOLLAR })
    expect(at(24 * HOUR)).toEqual({ from: MAIN, amount: 14 * DOLLAR })
  })

  it("is used up from the oldest part on", () => {
    const [old, young] = [theirs(10, NOW - 20 * HOUR), theirs(4)]
    const before = { open: null, seen: null, left: [old, young] }
    const { books } = hearLists(before, lists([place(6)]), HERE)
    expect(books.left).toEqual([{ ...old, amount: 2 * DOLLAR }, young])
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
    expect(moved(lists(gone, [], NOW + MINUTE), before)).toBe("gone")
    const wrongWay = { ...before, open: { ...open, to: 5 } }
    expect(moved(lists([place(25)]), wrongWay)).toBeNull()
  })

  it("is given up after an hour in which nothing came of it", () => {
    expect(moved(lists([place(25)], [], NOW + HOUR), before)).toBe("no end")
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
    elsewhere: CashPlace[],
    transfers: CashTransfer[] = [],
    here = 0
  ) => {
    expect(moves.isDue(now, NO_MOVES, false)).toBe(true)
    moves.answered({ here: here * DOLLAR, elsewhere }, transfers)
  }
  const decide = (
    moves: CashMoves,
    books: CashBooks,
    now: number,
    may = true
  ) => moves.decide(books, HERE, now, may, uuid)
  /** One look, and its books are saved. */
  const look = (moves: CashMoves, books: CashBooks, now: number) => {
    const step = decide(moves, books, now)
    moves.done(step, now)
    return step
  }
  /** A process that has just asked Kalshi to move the $25 on the main exchange. */
  const asking = () => {
    const moves = new CashMoves()
    hears(moves, NOW, [place(25)])
    const { books, send } = look(moves, NO_MOVES, NOW)
    if (send === null) throw new Error("Nothing is moved.")
    return { moves, books, send }
  }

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
        const step = look(moves, books, now)
        ;({ books } = step)
        sent = step.send
      }
      waits.push(now - began)
      moves.heard(sent, "Kalshi says no.")
      const step = look(moves, books, now)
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
    expect(moves.stuckWords(books, HERE, now)).toContain("Kalshi says no.")
  })

  it("waits after a refusal that it takes in together with new lists", () => {
    const { moves, books, send } = asking()
    hears(moves, NOW + 15 * SECOND, [place(25)])
    moves.heard(send, "Kalshi says no.")
    const now = NOW + 16 * SECOND
    const step = look(moves, books, now)
    expect(step).toMatchObject({ send: null, books: { open: null } })
    // Nothing is due before half a minute has passed since the refusal.
    for (const [after, sends] of [
      [29 * SECOND, false],
      [45 * SECOND, true],
    ] as const) {
      hears(moves, now + after, [place(25)])
      const next = decide(moves, step.books, now + after)
      expect(next.send !== null).toBe(sends)
    }
  })

  it("waits after a move that Kalshi's newest list says has failed", () => {
    const { moves, books, send } = asking()
    const row = { clientId: send.id, from: MAIN, to: HERE, amount: send.amount }
    // By the time of the list it is over long enough to be tried again. The bot learns of it only now.
    const failed = transfer({ ...row, status: "failed", createdTs: NOW })
    hears(moves, NOW + MINUTE, [place(25)], [failed])
    const step = look(moves, books, NOW + MINUTE)
    expect(step).toMatchObject({
      send: null,
      failed: { from: MAIN },
      books: { open: null },
    })
  })

  it("asks every fifteen seconds, and every two while a move or new cash is on its way or a turn is near", () => {
    const moves = new CashMoves()
    hears(moves, NOW, [place(25)])
    expect(moves.isDue(NOW + 14 * SECOND, NO_MOVES, false)).toBe(false)
    const { books } = decide(moves, NO_MOVES, NOW)
    expect(moves.isDue(NOW + 2 * SECOND, books, false)).toBe(true)
    // One question at a time.
    expect(moves.isDue(NOW + MINUTE, books, true)).toBe(false)
    const elsewhere = [place(25, MAIN, NOW + SECOND)]
    moves.answered({ here: 0, elsewhere }, [])
    expect(moves.isDue(NOW + 4 * SECOND, NO_MOVES, false)).toBe(true)
    moves.answered({ here: 0, elsewhere: [place(25)] }, [])
    expect(moves.isDue(NOW + 6 * SECOND, NO_MOVES, false)).toBe(false)
    expect(moves.isDue(NOW + 6 * SECOND, NO_MOVES, true)).toBe(true)
    moves.answered({ here: 0, elsewhere: [place(25)] }, [])
  })

  it("asks at once after an order that was refused for lack of money, and is short until that question is over", () => {
    const moves = new CashMoves()
    const ends = [
      () => {
        moves.answered({ here: 0, elsewhere: [place(25)] }, [])
      },
      () => {
        moves.missed(null, "No answer.", NOW)
      },
    ]
    expect(moves.isShort).toBe(false)
    for (const end of ends) {
      moves.isDue(NOW, NO_MOVES, false)
      moves.ranShort()
      // The answer that is on its way is from before the refusal.
      end()
      expect(moves.isShort).toBe(true)
      expect(moves.isDue(NOW, NO_MOVES, false)).toBe(true)
      expect(moves.isShort).toBe(true)
      end()
      expect(moves.isShort).toBe(false)
      expect(moves.isDue(NOW, NO_MOVES, false)).toBe(false)
    }
  })

  it("asks at once when a move is over, because the balances are from before the list", () => {
    const { moves, books, send } = asking()
    const over = transfer({ clientId: send.id, from: MAIN, to: HERE })
    hears(moves, NOW + 15 * SECOND, [place(0)], [over])
    look(moves, books, NOW + 15 * SECOND)
    expect(moves.isDue(NOW + 15 * SECOND, NO_MOVES, false)).toBe(true)
  })

  describe("when the clock of this computer is set back", () => {
    const now = NOW - HOUR
    const elsewhere = [place(25, MAIN, now - HOUR)]

    it("asks Kalshi again after its usual wait", () => {
      const moves = new CashMoves()
      hears(moves, NOW, elsewhere)
      moves.setBack(HOUR)
      expect(moves.isDue(now + 14 * SECOND, NO_MOVES, false)).toBe(false)
      expect(moves.isDue(now + 15 * SECOND, NO_MOVES, false)).toBe(true)
    })

    it("tries again after its usual wait what was refused or not answered", () => {
      for (const isRefused of [true, false]) {
        const { moves, books, send } = asking()
        if (isRefused) moves.heard(send, "Kalshi says no.")
        const known = look(moves, books, NOW)
        moves.setBack(HOUR)
        hears(moves, now + 15 * SECOND, elsewhere)
        const early = look(moves, known.books, now + 15 * SECOND)
        expect(early.send).toBeNull()
        hears(moves, now + 30 * SECOND, elsewhere)
        const due = look(moves, early.books, now + 30 * SECOND)
        expect(due.send).not.toBeNull()
      }
    })

    it("gives a move up after its usual hour", () => {
      const { moves, books } = asking()
      const { books: known } = look(moves, books, now)
      expect(known.open).toMatchObject({ decidedTs: now })
      hears(moves, now + HOUR, elsewhere)
      const step = look(moves, known, now + HOUR)
      expect(step).toMatchObject({ books: { open: null } })
    })

    it("tells the page after a minute that Kalshi does not answer", () => {
      const moves = new CashMoves()
      moves.missed(null, "No answer.", NOW)
      moves.setBack(HOUR)
      const words = (after: number) =>
        moves.stuckWords(NO_MOVES, HERE, now + after)
      expect(words(MINUTE - SECOND)).toBeNull()
      expect(words(MINUTE)).toContain("No answer.")
    })
  })

  it("leaves the cash on an exchange where another bot of the account trades", () => {
    const moves = new CashMoves()
    const elsewhere = [place(40, 3), place(25)]
    hears(moves, NOW, elsewhere)
    const { send } = moves.decide(NO_MOVES, HERE, NOW, true, uuid, [3])
    expect(send).toMatchObject({ from: MAIN, amount: 25 * DOLLAR })
    expect(moves.stuckWords(NO_MOVES, HERE, NOW, [3])).toBeNull()
    expect(moves.stuckWords(NO_MOVES, HERE, NOW, [3, MAIN])).toBe(
      "Another of your bots trades with it there."
    )
    const none = moves.decide(NO_MOVES, HERE, NOW, true, uuid, [3, MAIN])
    expect(none.send).toBeNull()
  })

  it("tells the page when somebody else moved everything there", () => {
    const moves = new CashMoves()
    hears(moves, NOW, [place(10)])
    expect(moves.stuckWords(NO_MOVES, HERE, NOW)).toBeNull()
    const books = { ...NO_MOVES, left: [theirs(10)] }
    expect(moves.stuckWords(books, HERE, NOW)).toMatch(/by hand/)
    // What the newest list says counts before the books have it.
    hears(moves, NOW + 15 * SECOND, [place(10)], [transfer({})])
    expect(moves.stuckWords(NO_MOVES, HERE, NOW)).toMatch(/by hand/)
  })
})

describe("a move that has no end", () => {
  const uuids = Array.from(
    { length: 9 },
    (_, i) => `01234567-89ab-4cde-8f01-23456789abc${i}`
  )
  /**
   * Looks every 15 seconds for so long. `answer` is what comes of each request, and
   * `list` what Kalshi's list of transfers shows.
   */
  const lives = (
    forMs: number,
    answer: (moves: CashMoves, sent: NonNullable<CashBooks["open"]>) => void,
    list: (now: number) => CashTransfer[] | null = () => []
  ) => {
    const moves = new CashMoves()
    const names = new Set<string>()
    const said: string[] = []
    let books = NO_MOVES
    let stuckAt: number | null = null
    let now = NOW
    for (; now <= NOW + forMs; now += 15 * SECOND) {
      if (moves.isDue(now, books, false)) {
        const split = { here: 0, elsewhere: [place(60)] }
        const transfers = list(now)
        if (transfers) moves.answered(split, transfers)
        else moves.missed(split, "Kalshi did not answer in time.", now)
      }
      const step = moves.decide(books, HERE, now, true, uuids[names.size] ?? "")
      moves.done(step, now)
      ;({ books } = step)
      if (step.problem !== null) said.push(step.problem)
      if (step.send) {
        names.add(step.send.id)
        answer(moves, step.send)
      }
      const words = moves.stuckWords(books, HERE, now)
      if (words !== null) stuckAt ??= now
      if (stuckAt !== null) expect(words).not.toBeNull()
    }
    return { moves, books, names, said, stuckAt: (stuckAt ?? Infinity) - NOW }
  }

  it("is said at once in the log and after a minute on the page while Kalshi answers nothing of use, and after each hour that it was tried", () => {
    const { names, said, stuckAt } = lives(5 * HOUR, (moves, sent) => {
      moves.unheard(sent, "Kalshi answered with status 503.")
    })
    expect(stuckAt).toBe(MINUTE)
    expect(names.size).toBe(5)
    expect(said[0]).toBe(
      "The bot asked Kalshi to move $60.00 from Kalshi's main exchange and does not know what came of it. Kalshi answered with status 503. The bot asks again."
    )
    // One line for each move that nobody answers, and one when the first of them is given up for the same reason.
    expect(said).toHaveLength(6)
    expect(said[1]).toBe(
      "$60.00 could not be moved from Kalshi's main exchange. Kalshi answered with status 503. The bot goes on and tries again later."
    )
  })

  it("is said when Kalshi took it in and its list never shows it", () => {
    const { said, stuckAt } = lives(5 * MINUTE, (moves, sent) => {
      moves.heard(sent, null)
    })
    expect(stuckAt).toBe(MINUTE)
    expect(said).toEqual([
      expect.stringContaining("Kalshi's list does not show the move."),
    ])
  })

  it("is said when Kalshi has a transfer on its way for more than a minute, whoever asked for it", () => {
    const slow = transfer({ status: "pending", createdTs: NOW })
    const { said, stuckAt, names } = lives(
      5 * MINUTE,
      () => undefined,
      () => [slow]
    )
    expect(names.size).toBe(0)
    expect(stuckAt).toBe(MINUTE)
    expect(said).toEqual([
      "Kalshi has had $10.00 on its way from Kalshi's exchange for crypto predictions to Kalshi's main exchange for more than a minute. The bot moves nothing else until that is over.",
    ])
  })

  it("is said when Kalshi does not list what was moved for a minute", () => {
    const { said, stuckAt } = lives(
      5 * MINUTE,
      () => undefined,
      () => null
    )
    expect(stuckAt).toBe(MINUTE)
    expect(said).toEqual([
      expect.stringContaining("Kalshi did not answer in time."),
    ])
  })

  it("is no trouble any more once the cash has arrived", () => {
    const { moves, books } = lives(2 * MINUTE, (one, sent) => {
      one.unheard(sent, "Kalshi answered with status 503.")
    })
    const now = NOW + 10 * MINUTE
    expect(moves.stuckWords(books, HERE, now)).not.toBeNull()
    const arrived = transfer({ clientId: books.open?.id ?? null, to: HERE })
    expect(moves.isDue(now, books, false)).toBe(true)
    moves.answered({ here: 60 * DOLLAR, elsewhere: [place(0)] }, [arrived])
    const step = moves.decide(books, HERE, now, true, "")
    expect(step).toMatchObject({ arrived, problem: null })
    expect(moves.stuckWords(step.books, HERE, now)).toBeNull()
  })
})

describe("the cash that is on its way here", () => {
  const send = {
    id: OWN,
    from: MAIN,
    to: HERE,
    amount: 25 * DOLLAR,
    decidedTs: NOW,
  }
  const open = { ...NO_MOVES, open: send }
  const row = { clientId: OWN, from: MAIN, to: HERE, amount: send.amount }
  /** After Kalshi's two answers. `here` is what the first one says of the bot's exchange. */
  const knows = (
    here: number,
    elsewhere: CashPlace[],
    transfers: CashTransfer[] = []
  ) => {
    const moves = new CashMoves()
    moves.answered({ here: here * DOLLAR, elsewhere }, transfers)
    return moves
  }
  const coming = (moves: CashMoves, books: CashBooks, booked: number) =>
    moves.coming(books, HERE, booked * DOLLAR) / DOLLAR

  it("is all that nobody left on the other exchanges", () => {
    const places = [place(25), place(7, 1)]
    expect(coming(knows(10, places), NO_MOVES, 10)).toBe(32)
    const books = { ...NO_MOVES, left: [theirs(20)] }
    expect(coming(knows(10, places), books, 10)).toBe(12)
    expect(coming(knows(10, places, [transfer({})]), NO_MOVES, 10)).toBe(22)
  })

  it("is nothing before Kalshi has said what was moved, or where nothing is", () => {
    const moves = new CashMoves()
    expect(coming(moves, NO_MOVES, 10)).toBe(0)
    moves.answered({ here: 0, elsewhere: [place(25)] }, null)
    expect(coming(moves, NO_MOVES, 10)).toBe(0)
    expect(coming(knows(10, []), NO_MOVES, 10)).toBe(0)
  })

  it("stays the same sum while a move is under way, and is never counted twice", () => {
    const pending = transfer({ ...row, status: "pending" })
    const complete = transfer({ ...row, status: "complete" })
    // Asked for, and still where it was.
    const asked = knows(10, [place(25)])
    asked.heard(send, null)
    expect(coming(asked, open, 10)).toBe(25)
    expect(asked.elsewhere(open, HERE)).toBe(25 * DOLLAR)
    // Gone from there, and not here yet.
    const between = knows(10, [place(0)], [pending])
    expect(coming(between, open, 10)).toBe(25)
    expect(between.elsewhere(open, HERE)).toBe(25 * DOLLAR)
    const unlisted = knows(10, [place(0)])
    unlisted.heard(send, null)
    expect(coming(unlisted, open, 10)).toBe(25)
    // The books have it already, and Kalshi's answer is from before.
    expect(coming(asked, open, 35)).toBe(0)
    // Here for both.
    expect(coming(knows(35, [place(0)], [complete]), open, 35)).toBe(0)
  })
})
