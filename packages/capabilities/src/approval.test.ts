import { describe, expect, it } from "vitest"

import {
  ANSWER_WITHIN_MS,
  ask,
  type Approvals,
  type Asked,
  cardOf,
  FILED_AT_ONCE,
  parseApprovals,
  settle,
  stateAt,
  take,
  toFile,
} from "./approval"

const NOW = 1_800_000_000_000
const asked = (id: string, over: Partial<Asked> = {}): Asked => ({
  id,
  capability: "bot_clear_order",
  input: { side: "real", clientId: "order-1" },
  summary: "Give up an order of the bot with real money.",
  details: [{ label: "Market", value: "KXBTC15M" }],
  via: "app",
  conversation: "talk",
  askedTs: NOW,
  ...over,
})
const claim = (name: string, now = NOW + 1) => ({
  claim: name,
  now,
})
const states = (approvals: Approvals) => approvals.map(({ state }) => state)

describe("approvals", () => {
  it("lets one attempt have a change, and only once", () => {
    const list = ask([], asked("a"))
    const taken = take(list, "a", claim("first"))
    expect(states(taken ?? [])).toEqual(["running"])
    expect(take(taken ?? [], "a", claim("second"))).toBeNull()
    // The store may run the same change again when its answer got lost.
    expect(take(taken ?? [], "a", claim("first"))).toBe(taken)
    const done = settle(taken ?? [], "a", {
      claim: "first",
      ok: true,
      outcome: "Sent.",
    })
    expect(states(done)).toEqual(["done"])
    expect(take(done, "a", claim("third"))).toBeNull()
  })

  it("ends when nobody takes it on in time", () => {
    const list = ask([], asked("a"))
    const late = NOW + ANSWER_WITHIN_MS
    expect(stateAt(list[0]!, late - 1)).toBe("waiting")
    expect(stateAt(list[0]!, late)).toBe("expired")
    expect(take(list, "a", claim("x", late))).toBeNull()
  })

  it("lets two changes at once both happen, also about the same thing", () => {
    const list = ask(ask([], asked("a")), asked("b"))
    expect(states(list)).toEqual(["waiting", "waiting"])
    const both = take(take(list, "b", claim("x")) ?? [], "a", claim("y"))
    expect(states(both ?? [])).toEqual(["running", "running"])
    // The store may run the same change again when its answer got lost.
    expect(ask(list, asked("a"))).toBe(list)
  })

  it("still reads what waited for a yes before 30 December 2026", () => {
    const [one] = ask([], asked("a"))
    const old = [
      { ...one!, state: "declined", answeredBy: "words", answeredTs: NOW },
      { ...one!, id: "b", state: "done", answeredBy: "button", claim: "x" },
      { ...one!, id: "c", state: "replaced" },
    ]
    const read = parseApprovals(old) ?? []
    expect(states(read)).toEqual(["declined", "done", "replaced"])
    expect(take(read, "a", claim("y"))).toBeNull()
    expect(cardOf(read[0]!, NOW)).toMatchObject({ state: "declined" })
  })

  it("lets nobody but the claimant write the outcome", () => {
    const taken = take(ask([], asked("a")), "a", claim("mine")) ?? []
    expect(settle(taken, "a", { claim: "yours", ok: true, outcome: "" })).toBe(
      taken
    )
  })

  it("drops nothing, reads back what it wrote however long it is, and refuses anything else", () => {
    let list: Approvals = []
    for (let i = 0; i < 130; i++) list = ask(list, asked(String(i)))
    expect(list).toHaveLength(130)
    expect(parseApprovals(JSON.parse(JSON.stringify(list)))).toEqual(list)
    expect(parseApprovals([{ ...list[0], extra: 1 }])).toBeNull()
    expect(parseApprovals([{ ...list[0], capability: 1 }])).toBeNull()
  })

  it("still reads an entry after its capability is gone, and shows its name", () => {
    const [one] = ask([], asked("a"))
    const [read] = parseApprovals([{ ...one!, capability: "bot_dance" }]) ?? []
    expect(cardOf(read!, NOW).title).toBe("bot_dance")
    expect(cardOf(one!, NOW).title).not.toBe("bot_clear_order")
  })
})

describe("what moves into the record", () => {
  const HOUR = 60 * 60_000
  /** Entries that ended, one a second. */
  const over = (count: number, from = 0): Approvals =>
    Array.from({ length: count }, (_, n) => {
      const id = String(from + n)
      const list = ask([], asked(id, { askedTs: NOW + n * 1_000 }))
      return settle(take(list, id, claim(id)) ?? [], id, {
        claim: id,
        ok: n % 2 === 0,
        outcome: "Done.",
      })[0]!
    })
  const ids = (approvals: Approvals) => approvals.map(({ id }) => id)

  it("is the oldest ten that are over, once twenty are", () => {
    const many = over(2 * FILED_AT_ONCE)
    expect(toFile(many.slice(1), NOW)).toEqual([])
    expect(ids(toFile(many, NOW))).toEqual(ids(many.slice(0, FILED_AT_ONCE)))
  })

  it("is nothing that somebody may still be at work on", () => {
    const open = ask(ask([], asked("waits")), asked("runs"))
    const list = [...(take(open, "runs", claim("x")) ?? []), ...over(20)]
    const early = ids(toFile(list, NOW + HOUR - 1))
    expect(early).toHaveLength(FILED_AT_ONCE)
    expect(early).not.toContain("waits")
    expect(early).not.toContain("runs")
    // After an hour nobody is.
    expect(ids(toFile(list, NOW + HOUR)).slice(0, 2)).toEqual(["waits", "runs"])
  })
})
