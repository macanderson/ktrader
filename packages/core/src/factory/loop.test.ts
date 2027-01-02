/** The loop of the factory on a ledger in memory: what it hands out, what it takes back, and what it may spend. */
import { describe, expect, it } from "vitest"

import type { JudgeLine } from "./book"
import { chainProblem } from "./ledger-chain"
import { isKind, rowOfLine } from "./ledger"
import { idleOf } from "./loop"
import { budgetOf, chanceOf, pickTicket, powerOf } from "./loop-pick"
import { LOOP } from "./settings"
import { madeUpLoop, ON } from "./testing/made-up-loop"
import { idea, ticket } from "./testing/rows"

const START = Date.UTC(2026, 10, 2)
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const done = { how: "done", cost: 5_000, usage: 10 } as const

const ticketOf = (loop: ReturnType<typeof madeUpLoop>, id: string) => {
  const row = loop.of(id)
  if (!row || !isKind(row, "ticket")) throw new Error(`no ticket ${id}`)
  return row
}

describe("one step", () => {
  it("asks for a test of each new idea, and for more ideas, once", () => {
    const loop = madeUpLoop(START)
    loop.write(idea("a"), idea("b"))
    expect(loop.step()).toEqual([
      "test:a waiting",
      "test:b waiting",
      "ideas:1 waiting",
    ])
    expect(loop.step()).toEqual([])
    expect(loop.links).toContainEqual({
      ...{ from: "a", to: "test:a", how: "tested_by" },
    })
    expect(chainProblem(null, loop.rows)).toBeNull()
  })

  it("takes a ticket back from a worker that died, and counts what it spent as the dearest known", () => {
    const loop = madeUpLoop(START)
    loop.write(idea("a", {}, { cost: 30_000, usage: 500 }))
    loop.step()
    expect(loop.take("worker-1")).toBe("test:a")
    loop.wait(LOOP.leaseMs - 1)
    expect(loop.step()).toEqual([])
    loop.wait(1)
    expect(loop.step()).toEqual(["test:a waiting"])
    expect(ticketOf(loop, "test:a")).toMatchObject({
      ...{ cost: null, usage: null },
      body: { failures: 1, hasBegun: true, lease: null },
    })
    const { spent } = budgetOf(loop.view(), ON.budget)
    expect(spent).toMatchObject({ dayCost: 60_000, monthUsage: 1_000 })
    // It is not dead after all. Somebody else may have the ticket by now.
    expect(loop.report("test:a", done)).toContain("does not have the ticket")
    expect(loop.take("worker-2")).toBe("test:a")
    expect(loop.report("test:a", done)).toContain("does not have the ticket")
  })

  it("leaves a ticket with a worker that says in time that it is still at work", () => {
    const loop = madeUpLoop(START)
    loop.write(idea("a"))
    loop.step()
    loop.take()
    for (let times = 0; times < 5; times++) {
      loop.wait(LOOP.leaseMs - MINUTE)
      const working = { how: "working", cost: 1, usage: 1 } as const
      expect(loop.report("test:a", working)).toBeNull()
      expect(loop.step()).toEqual([])
    }
  })

  it("puts a ticket to sleep that keeps failing, asks for a repair, and tries once more after it", () => {
    const loop = madeUpLoop(START)
    loop.write(idea("a"))
    loop.step()
    const fail = {
      how: "failed",
      error: "No data.",
      cost: 1,
      usage: 1,
    } as const
    for (let times = 0; times < LOOP.failures; times++) {
      expect(ticketOf(loop, "test:a").state).toBe("waiting")
      loop.take("worker-1", ON, ["test"])
      expect(loop.report("test:a", fail)).toBeNull()
    }
    expect(ticketOf(loop, "test:a")).toMatchObject({
      state: "asleep",
      body: { error: "No data.", failures: LOOP.failures },
    })
    expect(loop.step()).toEqual(["repair:test:a waiting"])
    expect(ticketOf(loop, "repair:test:a").body.task).toContain("No data.")
    // A repair goes before everything else.
    expect(loop.take()).toBe("repair:test:a")
    expect(loop.step()).toEqual([])
    expect(loop.report("repair:test:a", done)).toBeNull()
    expect(loop.step()).toEqual(["test:a waiting"])
    // One failure more, and an old repair does not count for it.
    loop.take("worker-1", ON, ["test"])
    loop.report("test:a", fail)
    expect(ticketOf(loop, "test:a").state).toBe("asleep")
    expect(loop.step()).toEqual(["repair:test:a waiting"])
  })

  it("lets a repair that fails rest for a week, and asks for no repair of it", () => {
    const loop = madeUpLoop(START)
    loop.write(ticket("repair:x", { job: "repair", failures: 2 }))
    loop.take("worker-1", ON, ["repair"])
    loop.report("repair:x", { how: "failed", cost: 1, usage: 1 })
    expect(ticketOf(loop, "repair:x").state).toBe("asleep")
    expect(loop.step()).toEqual(["ideas:1 waiting"])
    loop.wait(LOOP.repairSleepMs)
    expect(loop.step()).toEqual(["repair:x waiting"])
  })

  it("wakes an idea on its day, or when what it waits for has come", () => {
    const loop = madeUpLoop(START)
    const asleep = { state: "asleep" } as const
    const why = "No data yet."
    loop.write(
      idea("date", { sleep: { why, wake: { at: START + DAY } } }, asleep),
      idea(
        "fact",
        { sleep: { why, wake: { row: "b", state: "proven" } } },
        asleep
      ),
      idea("never", { sleep: { why, wake: null } }, asleep),
      idea("b", {}, { state: "testing" })
    )
    expect(loop.step()).toEqual(["ideas:1 waiting"])
    loop.write(idea("b", {}, { rev: 2, state: "proven" }))
    expect(loop.step()).toEqual(["fact new"])
    expect(loop.step()).toEqual(["test:fact waiting"])
    loop.wait(DAY)
    expect(loop.step()).toEqual(["date new"])
    expect(loop.of("never")?.state).toBe("asleep")
  })

  it("does not take a test for done before the ledger says what came of it", () => {
    const loop = madeUpLoop(START)
    loop.write(idea("a"))
    loop.step()
    loop.take()
    expect(loop.report("test:a", done)).toContain("Write down what came of it")
    loop.write(idea("a", {}, { rev: 2, state: "dead" }))
    expect(loop.report("test:a", { ...done, made: ["a"] })).toBeNull()
    expect(ticketOf(loop, "test:a").body.made).toEqual(["a"])
    expect(loop.step()).toEqual([])
  })

  it("drops a test that nobody has begun when its idea is dead", () => {
    const loop = madeUpLoop(START)
    loop.write(idea("a"))
    loop.step()
    loop.write(idea("a", {}, { rev: 2, state: "dead" }))
    expect(loop.step()).toEqual(["test:a dropped"])
    expect(loop.step()).toEqual([])
  })
})

describe("the judge's part", () => {
  const head = { form: "p2", judge: "abc" }
  const days = Array.from({ length: 28 }, (_, day) => START - (60 - day) * DAY)
  const frozen = (id: string): JudgeLine => ({
    ...{ ...head, kind: "freeze", at: 0, id, key: id, program: id },
    ...{ commit: "c", parameters: [], variables: [], trades: ["S"] },
    ...{ reads: [], orders: "take", numbers: null, warmDays: 0 },
    ...{ mostContracts: 1, pace: { trades: 1, days: 1 }, openUntil: 0 },
  })
  const reading = (fakesPassed: string[]): JudgeLine[] => [
    {
      ...{ ...head, kind: "started", at: START, ids: ["a"], days },
      ...{ seed: 1, isReplay: false },
    },
    {
      ...{ ...head, kind: "reading", at: START + 1, of: START, tries: 1 },
      results: [{ id: "a", word: "passed", sees: 2 }],
      check: {
        ...{ at: START + 1, statedRate: 0.01, fakes: 20, fakesPassed },
        ...{ fakesBroken: [], plantsFound: ["p"], plantsMissed: [] },
      },
      ...{ admits: true, numbers: null },
    },
  ]
  const write = (
    loop: ReturnType<typeof madeUpLoop>,
    lines: readonly JudgeLine[]
  ) => loop.write(...lines.map((line) => rowOfLine(line, "judge")))

  it("asks for a first reading, and marks one in doubt and asks for it again", () => {
    const loop = madeUpLoop(START)
    write(loop, [frozen("a")])
    expect(loop.step()).toContain("judge:a:new waiting")
    expect(loop.take()).toBe("judge:a:new")
    expect(loop.report("judge:a:new", done)).toContain("still asks")
    write(loop, reading(["f"]))
    expect(loop.report("judge:a:new", done)).toBeNull()
    const id = `reading:${(START + 1).toString()}`
    const again = `judge:a:${(START + 1).toString()}`
    expect(loop.step()).toEqual([`${id} in doubt`, `${again} waiting`])
    expect(loop.step()).toEqual([])
    expect(loop.of(id)).toMatchObject({ rev: 2, body: { kind: "reading" } })
    expect(ticketOf(loop, again).body.task).toContain("its batch")
  })

  it("asks for a batch with fakes and plants in a month that had none", () => {
    const late = START + (LOOP.plantsFromDay - 2) * DAY
    const loop = madeUpLoop(late - 1)
    expect(loop.step()).toEqual(["ideas:1 waiting"])
    loop.wait(1)
    expect(loop.step()).toEqual(["plants:2026-11 waiting"])
    expect(loop.step()).toEqual([])
    const other = madeUpLoop(late)
    write(other, [frozen("a"), ...reading([])])
    expect(other.step()).toEqual(["ideas:1 waiting"])
  })
})

describe("the next ticket", () => {
  it("is a repair, then the judge, then a test that has begun, then the best idea, then new ideas", () => {
    const loop = madeUpLoop(START)
    loop.write(
      ticket("ideas", { job: "ideas" }),
      idea("small", { paysCents: 0.1 }),
      idea("large", { paysCents: 3 }),
      ticket("test-small", { about: "small" }),
      ticket("test-large", { about: "large" }),
      ticket("half", { about: "small", hasBegun: true }),
      ticket("judge", { job: "judge" }),
      ticket("repair", { job: "repair" })
    )
    const order = ["repair", "judge", "half", "test-large", "test-small"]
    for (const id of [...order, "ideas", null]) expect(loop.take()).toBe(id)
  })

  it("goes by the record of the engine and the payer, and not by the author's word", () => {
    const loop = madeUpLoop(START)
    for (let n = 0; n < 10; n++)
      loop.write(
        idea(`good-${n.toString()}`, { engine: "good" }, { state: "proven" }),
        idea(`bad-${n.toString()}`, { engine: "bad" }, { state: "dead" })
      )
    const ideas = loop.rows.filter((row) => isKind(row, "idea"))
    const payer = "late buyers"
    const [good, none, bad] = ["good", "none", "bad"].map((engine) =>
      chanceOf({ engine, payer }, ideas)
    ) as [number, number, number]
    expect(good).toBeGreaterThan(none)
    expect(none).toBeGreaterThan(bad)
    expect(bad).toBeGreaterThan(0)
    expect(
      powerOf({ paysCents: 0.01, tradesADay: 1, testDays: 1 })
    ).toBeCloseTo(0.05, 2)
    expect(
      powerOf({ paysCents: 5, tradesADay: 100, testDays: 28 })
    ).toBeCloseTo(1, 3)
  })

  it("goes to no more workers than are wanted, but for what needs no model", () => {
    const loop = madeUpLoop(START)
    const nobody = { ...ON, workers: 0 }
    loop.write(
      ticket("repair", { job: "repair" }),
      ticket("ideas", { job: "ideas" }),
      ticket("judge", { job: "judge" }),
      ticket("test")
    )
    expect(loop.take("w", { ...ON, isOn: false })).toBeNull()
    expect(loop.take("w", nobody)).toBe("judge")
    expect(loop.take("w", nobody)).toBe("test")
    expect(loop.take("w", nobody)).toBeNull()
    expect(loop.take("w", { ...ON, workers: 1 })).toBe("repair")
    expect(loop.take("w", { ...ON, workers: 1 })).toBeNull()
  })
})

describe("the money", () => {
  const limited = (budget: Partial<typeof ON.budget>) => ({
    ...ON,
    budget: { ...ON.budget, ...budget },
  })

  it("leaves only repairs and the judge when one more ticket could pass a limit", () => {
    const loop = madeUpLoop(START)
    loop.write(
      idea("a", {}, { cost: 400_000, usage: 100 }),
      ticket("test"),
      ticket("judge", { job: "judge" })
    )
    for (const budget of [
      { dayCost: 799_999 },
      { monthCost: 799_999 },
      { dayUsage: 199 },
      { monthUsage: 199 },
    ]) {
      const wish = limited(budget)
      expect(budgetOf(loop.view(), wish.budget).near).toEqual(
        Object.keys(budget)
      )
      expect(pickTicket(loop.view(), wish)?.id).toBe("judge")
      expect(pickTicket(loop.view(), wish, ["test"])).toBeNull()
    }
    const enough = limited({ dayCost: 800_000, monthUsage: 200 })
    expect(pickTicket(loop.view(), enough, ["test"])?.id).toBe("test")
    // What is out may cost as much again, and it stands nowhere yet.
    expect(loop.take("w", enough, ["judge"])).toBe("judge")
    expect(pickTicket(loop.view(), enough, ["test"])).toBeNull()
    // No limit is set, so there is none.
    expect(pickTicket(loop.view(), ON, ["test"])?.id).toBe("test")
  })

  it("counts a cost that nobody reports, also when nothing is known yet", () => {
    const loop = madeUpLoop(START)
    loop.write(idea("a", {}, { cost: null, usage: null }))
    const { spent } = budgetOf(loop.view(), ON.budget)
    expect(spent.dayCost).toBe(LOOP.assumed.cost)
    expect(spent.monthUsage).toBe(LOOP.assumed.usage)
  })

  it("starts anew with the UTC day and the month", () => {
    const loop = madeUpLoop(START)
    loop.write(idea("a", {}, { cost: 7, usage: 7 }))
    loop.wait(DAY)
    expect(budgetOf(loop.view(), ON.budget).spent).toEqual({
      ...{ dayCost: 0, monthCost: 7, dayUsage: 0, monthUsage: 7 },
    })
  })
})

describe("standing still", () => {
  it("is a fault after two days without a test and a week without an idea, and never before it was on so long", () => {
    const loop = madeUpLoop(START)
    loop.write(idea("a"))
    const faults = (onSince = START) => idleOf(loop.view(), onSince, loop.now())
    loop.wait(LOOP.idleTestMs)
    expect(faults()).toEqual([])
    loop.wait(1)
    expect(faults()).toEqual([expect.stringContaining("48 hours")])
    expect(faults(loop.now() - HOUR)).toEqual([])
    loop.write(ticket("t", {}, { state: "done" }))
    expect(faults()).toEqual([])
    loop.write(
      ticket(
        "s",
        { error: "No disk.", sleep: { why: "x", wake: null } },
        { state: "asleep" }
      )
    )
    loop.wait(LOOP.idleIdeaMs)
    expect(faults()).toEqual([
      expect.stringContaining("s (No disk.)"),
      expect.stringContaining("7 days"),
    ])
  })
})
