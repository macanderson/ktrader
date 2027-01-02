/** The loop of the factory on a ledger in memory: what it hands out, what it takes back, and what it may spend. */
import { describe, expect, it } from "vitest"

import { bookOf } from "./book"
import type { ReadingLine } from "./book"
import type { PlantCheck } from "./planted-batch"
import { chainProblem } from "./ledger-chain"
import { isKind, linesIn, rowOfLine } from "./ledger"
import type { Draft, TicketJob, WrittenLine } from "./ledger"
import { budgetOf, chanceOf, idleOf, pickTicket, powerOf } from "./loop-pick"
import { BOOK, LOOP } from "./settings"
import { madeUpLoop, ON } from "./testing/made-up-loop"
import { idea, ticket } from "./testing/rows"

const START = Date.UTC(2026, 10, 2)
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const done = { how: "done", cost: 5_000, usage: 10 } as const

/** A ticket that was done, and what its one run has cost. */
const ran = (id: string, job: TicketJob, cost: number, usage = 0): Draft =>
  ticket(
    id,
    { job, runs: 1, spent: { cost, usage } },
    { state: "done", cost, usage }
  )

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
    loop.write(
      ran("before", "test", 30_000, 500),
      idea("a", {}, { cost: 0, usage: 0 })
    )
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
      idea("b", {}, { state: "frozen" })
    )
    expect(loop.step()).toEqual(["ideas:1 waiting"])
    loop.write(idea("b", {}, { rev: 2, state: "proven" }))
    expect(loop.step()).toEqual(["fact new"])
    expect(loop.step()).toEqual(["test:fact waiting"])
    loop.wait(DAY)
    expect(loop.step()).toEqual(["date new"])
    expect(loop.of("never")?.state).toBe("asleep")
  })

  it("wakes a sleeper also when what it waits for has come and gone between two steps", () => {
    const loop = madeUpLoop(START)
    const wake = { row: "b", state: "frozen" }
    loop.write(
      idea("b", {}, { state: "probation" }),
      idea("s", { sleep: { why: "x", wake } }, { state: "asleep" })
    )
    expect(loop.step()).toEqual(["ideas:1 waiting"])
    loop.write(
      idea("b", {}, { rev: 2, state: "frozen" }),
      idea("b", {}, { rev: 3, state: "probation" })
    )
    expect(loop.step()).toEqual(["s new"])
    // What had come before it lay down again does not wake it.
    const again = { sleep: { why: "x", wake } }
    loop.write(idea("s", again, { rev: 3, state: "asleep" }))
    expect(loop.step()).toEqual([])
  })

  it("can write every ticket, whatever the rows that it is about hold", () => {
    const loop = madeUpLoop(START)
    const id = "a".repeat(300)
    // The last letter that is kept would be half of one.
    const long = `${"x".repeat(LOOP.partLetters - 1)}${"\u{1f600}".repeat(500)}`
    const most = "y".repeat(20_000)
    loop.write(idea(id, { killTest: long, killIf: most }), idea("b"))
    expect(loop.step()).toContain(`test:${id} waiting`)
    expect(ticketOf(loop, `test:${id}`).body.task).not.toMatch(
      /[\uD800-\uDFFF]/
    )
    for (let times = 0; times < LOOP.failures; times++) {
      loop.write({
        ...ticketOf(loop, `test:${id}`),
        ...{ rev: 2 + 2 * times, state: "leased", by: "w" },
        body: {
          ...ticketOf(loop, `test:${id}`).body,
          ...{ runs: times + 1, lease: { holder: "w", until: loop.now() + 1 } },
        },
      })
      const failed = { how: "failed", error: most, cost: 1, usage: 1 } as const
      expect(loop.report(`test:${id}`, failed, "w")).toBeNull()
    }
    expect(loop.step()).toEqual([`repair:test:${id} waiting`])
  })

  it("does not take a test for done before the ledger says what came of it", () => {
    const loop = madeUpLoop(START)
    loop.write(idea("a"))
    loop.step()
    loop.take()
    expect(loop.report("test:a", done)).toContain("Write down what came of it")
    // To have begun is no result.
    loop.write(idea("a", {}, { rev: 2, state: "testing" }))
    expect(loop.report("test:a", done)).toContain("Write down what came of it")
    expect(loop.step()).toEqual([])
    loop.write(idea("a", {}, { rev: 3, state: "dead" }))
    expect(loop.report("test:a", { ...done, made: ["a"] })).toBeNull()
    expect(ticketOf(loop, "test:a").body.made).toEqual(["a"])
    expect(loop.step()).toEqual([])
  })

  it("asks again for the test of an idea that is being tested and has no ticket any more", () => {
    const loop = madeUpLoop(START)
    loop.write(
      idea("a", {}, { state: "testing" }),
      ticket("test:a", { runs: 4 }, { state: "done" })
    )
    expect(loop.step()).toContain("test:a waiting")
    // Its runs are counted on, so that no two of them have one name.
    loop.take()
    expect(ticketOf(loop, "test:a").body.runs).toBe(5)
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
  const frozen = (id: string): WrittenLine => ({
    ...{ ...head, kind: "freeze", at: 0, id, key: id, program: id },
    ...{ commit: "c", parameters: [], variables: [], trades: ["S"] },
    ...{ reads: [], orders: "take", numbers: null, warmDays: 0 },
    ...{ mostContracts: 1, pace: { trades: 1, days: 1 }, openUntil: 0 },
  })
  const reading = (fakesPassed: string[]): [WrittenLine, WrittenLine] => [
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
    lines: readonly WrittenLine[]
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

  it("does not take a reading for done that has only begun, and asks for its answer when nobody has it", () => {
    const loop = madeUpLoop(START)
    const [started, answer] = reading([])
    write(loop, [frozen("a"), frozen("b")])
    loop.step()
    expect(loop.take()).toBe("judge:a:new")
    write(loop, [{ ...started, ids: ["a", "b"] } as WrittenLine])
    expect(loop.step()).toEqual(["judge:b:new dropped"])
    expect(loop.report("judge:a:new", done)).toContain("has no answer yet")
    // The worker lives and has the ticket, so nobody else is asked.
    for (let waited = 0; waited < LOOP.answerMs; waited += LOOP.leaseMs / 2) {
      loop.wait(LOOP.leaseMs / 2)
      const working = { how: "working", cost: 0, usage: 0 } as const
      expect(loop.report("judge:a:new", working)).toBeNull()
    }
    expect(loop.step()).toEqual([])
    // A start that came in by itself is left for a day, for whoever began it.
    const other = madeUpLoop(START)
    write(other, [frozen("a"), started])
    expect(other.step()).toEqual(["ideas:1 waiting"])
    other.wait(LOOP.answerMs)
    const id = `judge:started:${START.toString()}`
    expect(other.step()).toEqual([`${id} waiting`])
    expect(ticketOf(other, id).body.task).toContain("It waits for: a")
    expect(other.take()).toBe(id)
    expect(other.report(id, done)).toContain("has no answer yet")
    write(other, [answer])
    expect(other.report(id, done)).toBeNull()
    expect(other.step()).toEqual([])
  })

  it("says the days that a candidate may not read as spans", () => {
    const loop = madeUpLoop(START)
    write(loop, [frozen("a"), { ...frozen("b"), key: "a" } as WrittenLine])
    write(loop, reading([]))
    loop.step()
    const first = new Date(days[0] ?? 0).toISOString().slice(0, 10)
    const last = new Date(days.at(-1) ?? 0).toISOString().slice(0, 10)
    expect(ticketOf(loop, "judge:b:new").body.task).toContain(
      `these days: ${first} to ${last}.`
    )
  })

  describe("the batch of a month without candidates", () => {
    const sealed = { sealed: 1, key: "YQ==", iv: "YQ==", tag: "YQ==" } as const
    const batch = (
      check: Partial<PlantCheck>,
      at = START + 2
    ): Extract<Draft, { kind: "plant" }> => ({
      ...{ id: "batch:2026-11", rev: 1, kind: "plant", state: "checked" },
      ...{ by: "judge", cost: 0, usage: 0 },
      body: {
        ...{ batch: "2026-11", form: BOOK.form, judge: "abc" },
        key: { ...sealed, body: "YQ==" },
        check: {
          ...{ at, statedRate: 0.01, fakes: 20, fakesPassed: [] },
          ...{ fakesBroken: [], plantsFound: ["p"], plantsMissed: [] },
          ...check,
        },
      },
    })
    const id = `reading:${(START + 1).toString()}`
    /** A reading that counts, behind a check that was not clean. */
    const before = (...given: Parameters<typeof batch>) => {
      const loop = madeUpLoop(START)
      write(loop, [frozen("a"), ...reading([])])
      loop.step()
      expect(loop.of(id)?.state).toBe("counts")
      loop.write(batch(...given))
      return loop
    }

    it("switches the first reading off as that of any other batch, and takes back what was let in", () => {
      const fakesPassed = Array.from(
        { length: 20 },
        (_, n) => `f${n.toString()}`
      )
      const loop = before({ fakesPassed, canary: "alarm" })
      expect(loop.step()).toEqual([`${id} in doubt`])
      expect(bookOf(linesIn(loop.view().rows), BOOK)).toMatchObject({
        firstReading: "off",
      })
    })

    it("puts the readings after the last good check in doubt, and has them read again", () => {
      const loop = madeUpLoop(START)
      loop.write(batch({ fakesPassed: ["f"] }, START - 1))
      const [started, answer] = reading([])
      // It broke one fake, so it is no good check, and the trouble of the month goes on.
      const check = { ...(answer as ReadingLine).check, fakesBroken: ["g"] }
      write(loop, [frozen("a"), started, { ...answer, check } as WrittenLine])
      expect(loop.step()).toEqual([
        `${id} in doubt`,
        `judge:a:${(START + 1).toString()} waiting`,
        "ideas:1 waiting",
      ])
    })

    it("says nothing of another judge, and may have the time of a reading", () => {
      const loop = before({ fakesPassed: ["f"] }, START + 1)
      expect(loop.step()).toEqual([])
      const row = batch({ canary: "alarm" })
      const other = madeUpLoop(START)
      write(other, [frozen("a"), ...reading([])])
      other.write({ ...row, body: { ...row.body, form: "p1" } })
      expect(other.step()).toEqual(["ideas:1 waiting"])
    })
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
      ran("before", "test", 400_000, 100),
      ran("before-2", "judge", 0),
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
      expect(budgetOf(loop.view(), wish.budget).next.test.near).toEqual(
        Object.keys(budget)
      )
      expect(pickTicket(loop.view(), wish)?.id).toBe("judge")
      expect(pickTicket(loop.view(), wish, ["test"])).toBeNull()
    }
    const enough = limited({ dayCost: 800_000, monthUsage: 200 })
    expect(pickTicket(loop.view(), enough, ["test"])?.id).toBe("test")
    // What is out may cost as much again, and it stands nowhere yet.
    loop.write(ticket("test-2"))
    expect(loop.take("w", enough, ["test"])).toBe("test")
    expect(pickTicket(loop.view(), enough, ["test"])).toBeNull()
    // No limit is set, so there is none.
    expect(pickTicket(loop.view(), ON, ["test"])?.id).toBe("test-2")
  })

  it("takes what one more may cost from a whole run, and not from one report", () => {
    const loop = madeUpLoop(START)
    const wish = limited({ dayCost: 10_000_000 })
    loop.write(ran("before", "test", 1_000_000), ticket("t1"), ticket("t2"))
    expect(loop.take("w", wish)).toBe("t1")
    const report = { cost: 1_000_000, usage: 0 }
    for (let times = 0; times < 7; times++) {
      expect(loop.report("t1", { how: "working", ...report }, "w")).toBeNull()
      expect(budgetOf(loop.view(), wish.budget).next.test.cost).toBe(
        (times + 1) * 1_000_000
      )
    }
    // 8 were spent, and a run is known to cost 7 by now.
    expect(pickTicket(loop.view(), wish)).toBeNull()
    expect(pickTicket(loop.view(), limited({ dayCost: 15_000_000 }))?.id).toBe(
      "t2"
    )
  })

  it("counts a run once for which nobody says it, however often it reports", () => {
    const loop = madeUpLoop(START)
    loop.write(ran("before", "test", 3_000), ticket("t"))
    for (let run = 1; run <= 2; run++) {
      loop.take("w")
      const unsaid = { cost: null, usage: null }
      for (let times = 0; times < 5; times++)
        loop.report("t", { how: "working", ...unsaid }, "w")
      loop.report("t", { how: "failed", error: "x", ...unsaid }, "w")
      expect(budgetOf(loop.view(), ON.budget).spent.dayCost).toBe(
        3_000 * (run + 1)
      )
    }
  })

  it("is not stopped for good by one run that cost more than a limit, or by a small limit", () => {
    const loop = madeUpLoop(START)
    const wish = limited({ dayCost: 10_000_000 })
    loop.write(
      ran("dear", "ideas", 12_000_000),
      ticket("t"),
      ticket("i", { job: "ideas" })
    )
    loop.wait(DAY)
    // Ideas are dear. That says nothing about tests.
    expect(pickTicket(loop.view(), wish)?.id).toBe("t")
    expect(pickTicket(loop.view(), wish, ["ideas"])).toBeNull()
    loop.wait(LOOP.idleIdeaMs)
    const idle = idleOf(
      loop.view(),
      { onSince: START, budget: limited({ dayCost: 0 }).budget },
      loop.now()
    )
    expect(idle).toHaveLength(2)
    for (const problem of idle) expect(problem).toContain("limit dayCost")
    expect(pickTicket(loop.view(), wish, ["ideas"])?.id).toBe("i")
    // Less than what an unknown run is taken for, and one still goes out. Then it waits for what that one costs.
    const small = limited({ dayCost: 1_000_000 })
    const other = madeUpLoop(START)
    other.write(ticket("t1"), ticket("t2"))
    expect(other.take("w", small)).toBe("t1")
    expect(other.take("w", small)).toBeNull()
    expect(
      other.report("t1", { how: "done", cost: 9, usage: 9 }, "w")
    ).toBeNull()
    expect(other.take("w", small)).toBe("t2")
    // Nothing may be spent, and nobody knows what it costs.
    const none = madeUpLoop(START)
    none.write(ticket("t"))
    expect(none.take("w", limited({ dayCost: 0 }))).toBeNull()
    none.write(ran("free", "test", 0))
    expect(none.take("w", limited({ dayCost: 0 }))).toBe("t")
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
    const faults = (onSince = START, budget = ON.budget) =>
      idleOf(loop.view(), { onSince, budget }, loop.now())
    loop.wait(LOOP.idleTestMs)
    expect(faults()).toEqual([])
    loop.wait(1)
    expect(faults()).toEqual([expect.stringContaining("48 hours")])
    // A limit that keeps every test in is the cause, so it is named.
    const limit = { ...ON.budget, monthCost: 0 }
    expect(faults(START, limit)).toEqual([expect.stringContaining("monthCost")])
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
