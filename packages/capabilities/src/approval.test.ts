import { describe, expect, it } from "vitest"

import {
  ANSWER_WITHIN_MS,
  ask,
  type Approvals,
  type Asked,
  cardOf,
  decline,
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
  by: "button" as const,
  now,
})
const states = (approvals: Approvals) => approvals.map(({ state }) => state)

describe("approvals", () => {
  it("lets one attempt have a request, and only once", () => {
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
    expect(decline(done, "a", { by: "button", now: NOW + 2 })).toBeNull()
  })

  it("ends when nobody answers in time", () => {
    const list = ask([], asked("a"))
    const late = NOW + ANSWER_WITHIN_MS
    expect(stateAt(list[0]!, late - 1)).toBe("waiting")
    expect(stateAt(list[0]!, late)).toBe("expired")
    expect(take(list, "a", claim("x", late))).toBeNull()
  })

  it("replaces an older request about the same thing, and no other", () => {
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

  it("shows which change an agent made itself", () => {
    const own = asked("a", { capability: "bot_start", input: {} })
    const list = ask([], own)
    expect(cardOf(list[0]!, NOW)).toMatchObject({ byAgent: false })
    const by = { claim: "agent", by: null, now: NOW }
    const taken = take(list, "a", by) ?? []
    expect(parseApprovals(JSON.parse(JSON.stringify(taken)))).toEqual(taken)
    const end = { claim: "agent", ok: true, outcome: "Started." }
    const [done] = settle(taken, "a", end)
    expect(cardOf(done!, NOW)).toMatchObject({ state: "done", byAgent: true })
    const [approved] = take(ask([], asked("b")), "b", claim("owner")) ?? []
    expect(cardOf(approved!, NOW)).toMatchObject({ byAgent: false })
  })

  it("does not take what was declined", () => {
    const list = decline(ask([], asked("a")), "a", { by: "words", now: NOW })
    expect(take(list ?? [], "a", claim("x"))).toBeNull()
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
