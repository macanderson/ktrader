/** The way of an idea through the tickets of the loop: who gets which, what each is told, and what its answer comes to. */
import { describe, expect, it } from "vitest"

import { ideaIdOf } from "./answers"
import { DICE } from "./engines"
import { isKind, rowOfLine } from "./ledger"
import type { LedgerRow } from "./ledger"
import { chainProblem } from "./ledger-chain"
import { limitOf, pickTicket } from "./loop-pick"
import { LOOP } from "./settings"
import { madeUpLoop, ON } from "./testing/made-up-loop"
import { card, freezeLine, idea, readingLines, ticket } from "./testing/rows"
import { blindOf } from "./ticket-work"
import { WORKERS } from "./workers"
import type { Present, WorkerKind } from "./workers"

const START = Date.UTC(2026, 10, 2)
const KEY = "late buyers | a jump | s | minutes"
const IDEA = ideaIdOf(KEY)
const who = (name: string, kind: WorkerKind = "session"): Present => ({
  ...{ name, kind, ...WORKERS[kind] },
})
const both = [who("author"), who("critic")]
type Loop = ReturnType<typeof madeUpLoop>
const ticketOf = (loop: Loop, id: string) => {
  const row = loop.of(id)
  if (!row || !isKind(row, "ticket")) throw new Error(`no ticket ${id}`)
  return row
}
const ideaOf = (loop: Loop, id = IDEA) => {
  const row = loop.of(id)
  if (!row || !isKind(row, "idea")) throw new Error(`no idea ${id}`)
  return row
}
const tested = { found: "Nothing is left.", experiment: "late-buyers" }
/** A loop in which the test of the idea is out. */
const inTest = (): Loop => {
  const loop = madeUpLoop(START)
  loop.write(idea(IDEA, { key: KEY }))
  loop.step()
  expect(loop.take("coder")).toBe(`test:${IDEA}`)
  return loop
}

describe("an idea", () => {
  it("goes from its card to the word of the judge and to a lesson", () => {
    const loop = madeUpLoop(START)
    expect(loop.step(both)).toEqual(["ideas:1 waiting"])
    expect(loop.take("author")).toBe("ideas:1")
    expect(loop.answer("ideas:1", { ideas: [card(KEY)] }, "author")).toEqual([])
    expect(loop.links).toContainEqual({
      ...{ from: IDEA, to: "ideas:1", how: "came_from" },
    })

    // Its author is no critic of it.
    expect(loop.step(both)).toContain(`critique:${IDEA} waiting`)
    expect(loop.take("author", ON, ["critique"])).toBeNull()
    expect(loop.take("critic", ON, ["critique"])).toBe(`critique:${IDEA}`)
    const sharper = { killTest: "Count.", killIf: "Below 3.", testDays: 2 }
    expect(loop.answer(`critique:${IDEA}`, sharper, "critic")).toEqual([])
    expect(ideaOf(loop)).toMatchObject({ state: "new", body: sharper })

    expect(loop.step(both)).toContain(`test:${IDEA} waiting`)
    expect(ticketOf(loop, `test:${IDEA}`).body.task).toContain("Count.")
    expect(loop.take("coder", ON, ["test"])).toBe(`test:${IDEA}`)
    loop.write(rowOfLine(freezeLine("c-1", KEY), "judge"))
    const frozen = { end: "frozen", ...tested, candidate: "c-1" }
    expect(loop.answer(`test:${IDEA}`, frozen, "coder")).toEqual([])
    expect(ideaOf(loop).state).toBe("frozen")

    expect(loop.step(both)).toContain("judge:c-1:new waiting")
    expect(loop.take("lab", ON, ["judge"])).toBe("judge:c-1:new")
    loop.write(
      ...readingLines("c-1", "not passed", START).map((line) =>
        rowOfLine(line, "judge")
      )
    )
    const done = { how: "done", cost: 0, usage: 0 } as const
    expect(loop.report("judge:c-1:new", done, "lab")).toBeNull()

    expect(loop.step(both)).toContain(`${IDEA} dead`)
    expect(loop.links).toContainEqual({
      ...{ from: IDEA, how: "killed_by" },
      to: `reading:${(START + 1).toString()}`,
    })
    expect(loop.step(both)).toContain(`learn:${IDEA} waiting`)
    expect(loop.take("reader", ON, ["learn"])).toBe(`learn:${IDEA}`)
    expect(loop.workOf(`learn:${IDEA}`).context).toContain(
      "The judge's first reading of c-1: not passed."
    )
    const child = "slow makers | a jump | s | minutes"
    const lesson = { lesson: "Count first.", ideas: [card(child)] }
    expect(loop.answer(`learn:${IDEA}`, lesson, "reader")).toEqual([])
    expect(loop.of(`learned:${IDEA}`)?.body).toMatchObject({
      text: "Count first.",
    })
    expect(loop.links).toContainEqual({
      ...{ from: ideaIdOf(child), to: IDEA, how: "came_from" },
    })
    // Nobody is asked twice for what is there.
    loop.step(both)
    expect(loop.step(both)).toEqual([])
    expect(chainProblem(null, loop.rows)).toBeNull()
  })

  it("follows the judge: on probation when it was let in, proven on new days, and tested again when its program broke", () => {
    const at = (word: Parameters<typeof readingLines>[1], orders = "take") => {
      const loop = madeUpLoop(START)
      const freeze = { ...freezeLine("c-1", KEY), orders } as ReturnType<
        typeof freezeLine
      >
      loop.write(
        idea(IDEA, { key: KEY }, { state: "frozen" }),
        ...[freeze, ...readingLines("c-1", word, START)].map((line) =>
          rowOfLine(line, "judge")
        )
      )
      loop.step()
      return loop
    }
    const passed = at("passed")
    expect(ideaOf(passed).state).toBe("probation")
    const live = { earned: ["c-1"], stopped: [], agreed: [], doubted: [] }
    passed.write(
      rowOfLine(
        {
          ...{ form: "p2", judge: "abc", kind: "forward", at: START + 2 },
          ...{ day: START, live: "saved", ...live, missing: [] },
          numbers: null,
        },
        "judge"
      )
    )
    expect(passed.step()).toContain(`${IDEA} proven`)
    expect(ideaOf(at("broken")).state).toBe("testing")
    // It passed, and a first reading lets no order in that waits: no end, and no reason to test it again.
    const waits = at("passed", "wait")
    expect(ideaOf(waits)).toMatchObject({ state: "asleep" })
    expect(ideaOf(waits).body.sleep?.why).toContain("admits nobody")
    expect(waits.step()).toEqual([])
  })

  it("lives again when the word that ended it is in doubt, and the next one decides", () => {
    const loop = madeUpLoop(START)
    const read = (id: string, word: "passed" | "not passed", at: number) => {
      const [started, reading] = readingLines(id, word, at)
      if (reading.kind !== "reading") throw new Error(reading.kind)
      return (missed: string[]) => {
        const plants = { plantsFound: missed.length > 0 ? [] : ["p"] }
        const check = { ...reading.check, ...plants, plantsMissed: missed }
        loop.write(
          ...[started, { ...reading, check }].map((line) =>
            rowOfLine(line, "judge")
          )
        )
      }
    }
    loop.write(
      idea(IDEA, { key: KEY }, { state: "frozen" }),
      idea("tested", { key: "a|b|c|d" }, { state: "dead", by: "coder" }),
      ...[
        freezeLine("c-1", KEY),
        freezeLine("c-2", "e|f|g|h", 1),
        freezeLine("c-3", "a|b|c|d", 2),
      ].map((line) => rowOfLine(line, "judge"))
    )
    read("c-1", "not passed", START)(["p"])
    loop.step()
    expect(ideaOf(loop).state).toBe("dead")

    read("c-2", "not passed", START + 10)(["p"])
    expect(loop.step()).toContain(`${IDEA} frozen`)
    expect(loop.step()).toEqual([])
    expect(loop.workOf(`judge:c-1:${(START + 1).toString()}`).task).toContain(
      "its batch"
    )

    read("c-1", "passed", START + 20)([])
    expect(loop.step()).toContain(`${IDEA} probation`)
    expect(loop.step()).not.toContain(`${IDEA} dead`)
    // What a test has ended stays ended, whatever the judge says of a program with its key.
    read("c-3", "passed", START + 30)([])
    loop.step()
    expect(ideaOf(loop, "tested").state).toBe("dead")
  })
})

describe("an answer", () => {
  it("that does not fit the form counts as a failure of its ticket, and the next worker hears why", () => {
    const loop = madeUpLoop(START)
    loop.step()
    for (const answer of [
      { ideas: [{ ...card(KEY), extra: 1 }] },
      { ideas: [card("no parts")] },
      "Here are my ideas.",
    ]) {
      expect(loop.take("author")).toBe("ideas:1")
      const [says] = loop.answer("ideas:1", answer, "author")
      expect(says).toContain("does not fit")
      expect(loop.rows.some((row) => isKind(row, "idea"))).toBe(false)
    }
    expect(ticketOf(loop, "ideas:1")).toMatchObject({
      state: "asleep",
      body: { failures: LOOP.failures },
    })
    expect(loop.step()).toEqual(["repair:ideas:1 waiting"])
    expect(loop.take("mechanic")).toBe("repair:ideas:1")
    expect(loop.workOf("repair:ideas:1").context).toContain("new ideas")
    const repair = { cause: "A worker without a form.", mended: "It has one." }
    loop.answer("repair:ideas:1", repair, "mechanic")
    expect(loop.of("mended:ideas:1")?.state).toBe("holds")
    expect(loop.step()).toEqual(["ideas:1 waiting"])
  })

  it("leaves out ideas that were tried, and counts as a failure when nothing of it is new", () => {
    const loop = madeUpLoop(START)
    loop.write(idea("old", { key: KEY }, { state: "dead" }))
    loop.step()
    loop.take("author")
    const again = card("Late  Buyers | A jump | S | Minutes")
    expect(loop.answer("ideas:1", { ideas: [again] }, "author")).toEqual([
      expect.stringContaining("known already"),
    ])
    expect(loop.take("author")).toBe("ideas:1")
    const more = { ideas: [again, card("a|b|c|d"), card("A | b | c | d")] }
    expect(loop.answer("ideas:1", more, "author")).toHaveLength(2)
    expect(ticketOf(loop, "ideas:1").body.made).toEqual([ideaIdOf("a|b|c|d")])
  })

  it("is refused from somebody who has lost the ticket, and nothing of it is written", () => {
    const loop = inTest()
    loop.wait(LOOP.leaseMs)
    loop.step()
    const before = loop.rows.length
    const end = { end: "dead", ...tested }
    expect(loop.answer(`test:${IDEA}`, end, "coder")).toEqual([
      expect.stringContaining("does not have the ticket"),
    ])
    expect(loop.rows).toHaveLength(before)
  })

  it("says what came of a test, and code does the rest", () => {
    const dead = inTest()
    expect(
      dead.answer(`test:${IDEA}`, { end: "dead", ...tested }, "coder")
    ).toEqual([])
    expect(ideaOf(dead).state).toBe("dead")
    expect(dead.links).toContainEqual({
      ...{ from: IDEA, to: `found:${IDEA}`, how: "killed_by" },
    })
    expect(dead.links).toContainEqual({
      ...{ from: `found:${IDEA}`, to: "experiment:late-buyers" },
      how: "rests_on",
    })

    const asleep = inTest()
    const wake = { at: START + 1_000_000 }
    asleep.answer(`test:${IDEA}`, { end: "asleep", ...tested, wake }, "coder")
    expect(ideaOf(asleep).body.sleep?.wake).toEqual(wake)
    asleep.wait(1_000_000)
    expect(asleep.step()).toContain(`${IDEA} new`)
    expect(asleep.step(both)).toContain(`test:${IDEA} waiting`)
    expect(asleep.workOf(`test:${IDEA}`).context).toContain("Found before")

    for (const [answer, problem] of [
      [{ end: "frozen", ...tested, candidate: "c-9" }, "no frozen program"],
      [{ end: "frozen", ...tested, candidate: "other" }, "with the key"],
      [
        { end: "asleep", ...tested, wake: { row: "x", state: "done" } },
        "no row",
      ],
      [
        { end: "asleep", ...tested, wake: { row: IDEA, state: "done" } },
        "never is",
      ],
      [{ end: "dead", found: "x" }, "experiment"],
      [{ end: "won", ...tested }, "end"],
    ] as const) {
      const loop = inTest()
      loop.write(rowOfLine(freezeLine("other", "a|b|c|d"), "judge"))
      expect(loop.answer(`test:${IDEA}`, answer, "coder")).toEqual([
        expect.stringContaining(problem),
      ])
      expect(ticketOf(loop, `test:${IDEA}`).body.failures).toBe(1)
      expect(ideaOf(loop).state).toBe("new")
    }
  })

  it("is the only way to end a critique or a lesson", () => {
    const loop = madeUpLoop(START)
    loop.write(ticket("critique:a", { job: "critique", about: "a" }))
    loop.take("critic", ON, ["critique"])
    const done = { how: "done", cost: 0, usage: 0 } as const
    expect(loop.report("critique:a", done, "critic")).toContain("in answer")
  })
})

describe("who gets a ticket", () => {
  it("is only asked for a critique while somebody is there who did not write the idea", () => {
    const loop = madeUpLoop(START)
    const fresh = (by: string) => idea(IDEA, { key: KEY }, { by })
    loop.write(fresh("author"))
    expect(loop.step([who("author"), who("box", "lab")])).toContain(
      `test:${IDEA} waiting`
    )
    const other = madeUpLoop(START)
    other.write(fresh("author"))
    expect(other.step(both)).toContain(`critique:${IDEA} waiting`)
    // The critic has gone. The test goes on without it.
    expect(other.step([])).toEqual([
      `critique:${IDEA} dropped`,
      `test:${IDEA} waiting`,
    ])
    // What chance wrote is not for a critic.
    const drawn = madeUpLoop(START)
    drawn.write(idea(IDEA, { key: KEY, engine: DICE }))
    expect(drawn.step(both)).toContain(`test:${IDEA} waiting`)
  })

  it("keeps no idea from its test when its critique fails again and again", () => {
    const loop = madeUpLoop(START)
    loop.write(
      idea(IDEA, { key: KEY }),
      ticket(
        `critique:${IDEA}`,
        {
          ...{ job: "critique", about: IDEA, failures: LOOP.failures },
          sleep: { why: "x", wake: null },
        },
        { state: "asleep" }
      )
    )
    expect(loop.step(both)).toContain(`test:${IDEA} waiting`)
  })

  it("is somebody who can: chance has its ideas drawn by a program, and the others are for a model", () => {
    const loop = madeUpLoop(START)
    const box = who("box", "lab")
    expect(loop.step([box])).toEqual(["ideas:1 waiting"])
    expect(ticketOf(loop, "ideas:1").body.engine).toBe(DICE)
    expect(loop.take("s", ON, undefined, WORKERS.session)).toBeNull()
    // The box has gone, and a session is there: nobody waits for it.
    expect(loop.step([who("s")])).toEqual(["ideas:1 dropped"])
    expect(loop.step([who("s")])).toEqual(["ideas:2 waiting"])
    expect(ticketOf(loop, "ideas:2").body.engine).not.toBe(DICE)
    expect(loop.take("box", ON, undefined, WORKERS.lab)).toBeNull()
    expect(loop.take("s", ON, undefined, WORKERS.session)).toBe("ideas:2")
    // No worker with a model is wanted, and a program still draws.
    const none = { ...ON, workers: 0 }
    loop.write(ticket("ideas:3", { job: "ideas", engine: DICE }))
    expect(loop.take("box", none, undefined, WORKERS.lab)).toBe("ideas:3")
  })
})

describe("a critique", () => {
  it("is never for the author, also after the loop has woken the idea", () => {
    const loop = madeUpLoop(START)
    const sleep = { why: "Too early.", wake: { at: START + 1_000 } }
    loop.write(
      idea(IDEA, { key: KEY, sleep }, { state: "asleep", by: "author" })
    )
    loop.wait(1_000)
    expect(loop.step([who("author")])).toContain(`${IDEA} new`)
    expect(ideaOf(loop).by).not.toBe("author")
    expect(loop.step([who("author")])).toContain(`test:${IDEA} waiting`)

    const other = madeUpLoop(START)
    other.write(
      idea(IDEA, { key: KEY, sleep }, { state: "asleep", by: "author" })
    )
    other.wait(1_000)
    other.step(both)
    expect(other.step(both)).toContain(`critique:${IDEA} waiting`)
    expect(other.take("author", ON, ["critique"])).toBeNull()
    expect(other.take("critic", ON, ["critique"])).toBe(`critique:${IDEA}`)
  })

  it("holds up no test when somebody asks for tickets all the time and never takes this one", () => {
    const loop = madeUpLoop(START)
    loop.write(idea(IDEA, { key: KEY }))
    loop.step(both)
    loop.wait(LOOP.critiqueMs - 1)
    expect(loop.step(both)).toEqual([])
    loop.wait(1)
    expect(loop.step(both)).toEqual([
      `critique:${IDEA} dropped`,
      `test:${IDEA} waiting`,
    ])
    expect(loop.step(both)).toEqual([])
  })
})

describe("what a worker is told", () => {
  it("gives the author its starting point alone, and the critic no author", () => {
    const loop = madeUpLoop(START)
    loop.write(
      idea("secret", { mechanism: "Tried before." }, { state: "dead" }),
      idea(
        "card",
        {
          key: KEY,
          mechanism: "A jump fades.",
          engine: "payer@1",
          chance: 0.77,
        },
        { by: "somebody" }
      )
    )
    loop.step(both)
    const author = loop.workOf("ideas:1")
    expect(author.context).toContain("Your starting point")
    expect(JSON.stringify(author)).not.toMatch(/Tried before|secret|A jump/)
    expect(author.form).toMatchObject({ type: "object", required: ["ideas"] })
    const critic = loop.workOf("critique:card")
    expect(critic.context).toContain("A jump fades.")
    expect(JSON.stringify(critic)).not.toMatch(/payer@1|0\.77|somebody/)
  })

  it("keeps from the next author what the last one gave back, and not from the repair", () => {
    const loop = madeUpLoop(START)
    loop.write(idea("idea-of-1999", { key: KEY }, { state: "dead" }))
    loop.step()
    for (let run = 0; run < LOOP.failures; run++) {
      expect(loop.take(`author-${run.toString()}`)).toBe("ideas:1")
      const work = JSON.stringify(loop.workOf("ideas:1"))
      expect(work).not.toMatch(/late buyers|1999|failed before/)
      const answer = { ideas: [card(KEY)] }
      const [says] = loop.answer(
        ...(["ideas:1", answer, `author-${run.toString()}`] as const)
      )
      expect(says).not.toMatch(/1999|dead/)
    }
    loop.step()
    expect(loop.workOf("repair:ideas:1").task).toContain("late buyers")
  })

  it("keeps them from reading more while they have the ticket, and nobody else", () => {
    const loop = madeUpLoop(START)
    loop.step()
    const rows = (): readonly LedgerRow[] => loop.view().rows
    expect(blindOf(rows(), "author")).toBeNull()
    loop.take("author")
    expect(blindOf(rows(), "author")?.id).toBe("ideas:1")
    expect(blindOf(rows(), "coder")).toBeNull()
    loop.answer("ideas:1", { ideas: [card(KEY)] }, "author")
    expect(blindOf(rows(), "author")).toBeNull()
    expect(blindOf(inTest().view().rows, "coder")).toBeNull()
  })

  it("is never longer than a page", () => {
    const loop = madeUpLoop(START)
    const long = "x".repeat(4_000)
    loop.write(
      idea("card", {
        ...{ mechanism: long, payer: long, footprint: long, prediction: long },
        ...{ killTest: long, killIf: long, data: [long], opens: long },
      })
    )
    loop.step(both)
    const { context } = loop.workOf("critique:card")
    expect(context?.length).toBeLessThanOrEqual(LOOP.contextLetters)
    expect(context).toContain("Key: ")
  })
})

describe("what a run may spend", () => {
  it("is what is left of the limits, and a run that passes it ends", () => {
    const loop = madeUpLoop(START)
    const wish = { ...ON, budget: { ...ON.budget, dayCost: 1_000_000 } }
    loop.write(
      ticket(
        "before",
        { runs: 1, spent: { cost: 400_000, usage: 0 } },
        { state: "done", cost: 400_000 }
      ),
      ticket("t"),
      ticket("judge", { job: "judge" })
    )
    expect(limitOf(loop.view(), wish.budget, "judge").cost).toBeNull()
    expect(limitOf(loop.view(), ON.budget, "test")).toEqual({
      ...{ cost: null, usage: null },
    })
    expect(pickTicket(loop.view(), wish, ["test"])?.id).toBe("t")
    loop.take("w", wish, ["test"])
    const limit = { cost: 600_000, usage: null }
    expect(ticketOf(loop, "t").body.lease?.limit).toEqual(limit)
    expect(loop.workOf("t").limit).toEqual(limit)
    const working = { how: "working", cost: 600_000, usage: 1 } as const
    expect(loop.report("t", working, "w")).toBeNull()
    expect(ticketOf(loop, "t").body.lease?.limit).toEqual(limit)
    expect(loop.report("t", { ...working, cost: 1 }, "w")).toBeNull()
    expect(ticketOf(loop, "t")).toMatchObject({
      ...{ state: "waiting", body: { failures: 1 } },
    })
    expect(ticketOf(loop, "t").body.error).toContain("spent more")
  })
})
