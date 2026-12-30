import { describe, expect, it } from "vitest"

import {
  ANSWER_WITHIN_MS,
  ask,
  type Approvals,
  type Asked,
  cardOf,
  parseApprovals,
  settle,
  stateAt,
  take,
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

  it("replaces an older entry about the same thing, and no other", () => {
    let list = ask([], asked("a"))
    list = ask(
      list,
      asked("b", { input: { side: "paper", clientId: "order-1" } })
    )
    list = ask(list, asked("c", { conversation: "another" }))
    list = ask(
      list,
      asked("d", { input: { side: "real", clientId: "order-1", minutes: 60 } })
    )
    expect(states(list)).toEqual(["replaced", "waiting", "waiting", "waiting"])
    expect(take(list, "a", claim("x"))).toBeNull()
  })

  it("still reads what waited for a yes before 30 December 2026", () => {
    const [one] = ask([], asked("a"))
    const old = [
      { ...one!, state: "declined", answeredBy: "words", answeredTs: NOW },
      { ...one!, id: "b", state: "done", answeredBy: "button", claim: "x" },
    ]
    const read = parseApprovals(old) ?? []
    expect(states(read)).toEqual(["declined", "done"])
    expect(take(read, "a", claim("y"))).toBeNull()
    expect(cardOf(read[0]!, NOW)).toMatchObject({ state: "declined" })
  })

  it("lets nobody but the claimant write the outcome", () => {
    const taken = take(ask([], asked("a")), "a", claim("mine")) ?? []
    expect(settle(taken, "a", { claim: "yours", ok: true, outcome: "" })).toBe(
      taken
    )
  })

  it("reads back what it wrote, keeps the newest 100 and refuses anything else", () => {
    let list: Approvals = []
    for (let i = 0; i < 130; i++) list = ask(list, asked(String(i)))
    expect(list).toHaveLength(100)
    expect(parseApprovals(JSON.parse(JSON.stringify(list)))).toEqual(list)
    expect(parseApprovals([{ ...list[0], capability: "rm" }])).toBeNull()
    expect(parseApprovals([{ ...list[0], extra: 1 }])).toBeNull()
  })
})
