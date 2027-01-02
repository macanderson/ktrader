/** The factory as an agent gets it: a worker from its ticket to what came of it, and every refusal. */
import { idea } from "@ktrader/core/factory/testing/rows"
import { LOOP } from "@ktrader/core/factory/settings"
import { runFactory } from "@ktrader/live/jobs/factory"
import { systemClock } from "@ktrader/live/clock"
import { ensureSchema } from "@ktrader/db/client"
import { MIGRATIONS } from "@ktrader/db/migrations"
import { openTestDatabase } from "@ktrader/db/testing/database"
import { beforeEach, describe, expect, it } from "vitest"

import { labBench } from "../testing/lab"

const bench = labBench()
const { done, told, refused } = bench
/** Early in a month: later in it the loop asks for a batch with plants too. */
const NOW = Date.UTC(2027, 0, 5, 9)
const WHY = { reason: "To find more.", expected: "One idea a day." }
const SPENT = { cost: 500, usage: 40 }

let now = NOW
beforeEach(() => {
  now = NOW
  bench.tools.now = () => now
})
/** One run of the job on its timer. */
const loop = () =>
  runFactory({
    store: bench.tools.store,
    clock: { ...systemClock, now: () => now },
    deadline: now + 60_000,
    openDb: () => Promise.resolve(bench.test.db),
  })
const on = (more: object = {}) =>
  done("factory_set", { ...WHY, isOn: true, workers: 1, ...more })
/** A row as an agent sends it: without who wrote it. */
const row = (...given: Parameters<typeof idea>) => {
  const { by: _, ...rest } = idea(...given)
  return rest
}
const writeIdea = (...given: Parameters<typeof idea>) =>
  told("factory_write", { rows: [row(...given)] })
const stateOf = async (id: string) => {
  const { rows } = (await told("factory_read", { id })) as {
    rows: { state: string; by: string }[]
  }
  return rows.at(-1)?.state
}

it("takes a worker from a ticket to what came of it", async () => {
  await on()
  expect((await writeIdea("fade")).done).toBe(
    "Wrote 1 rows into the ledger of the factory."
  )
  await loop()
  expect(await told("factory_read", {})).toMatchObject({
    settings: { isOn: true, workers: 1, changedBy: "tester" },
    ...{ nextTicket: "test:fade", openTickets: 2, problems: [] },
    counts: { idea: { new: 1 }, ticket: { waiting: 2 } },
  })

  const taken = await told("factory_take", {})
  expect(taken.done).toContain(
    "The ticket test:fade is yours (test, about fade)"
  )
  expect(taken.done).toContain("Replay a month.")
  const report = { id: "test:fade", ...SPENT }
  await done("factory_report", { ...report, how: "working" })
  expect(
    (await refused("factory_report", { ...report, how: "done" })).error
  ).toContain("Write down what came of it first")

  const lesson = { text: "It fell back in no month.", from: ["fade"] }
  await done("factory_write", {
    rows: [
      row("fade", {}, { rev: 2, state: "dead" }),
      {
        ...{ id: "lesson:fade", rev: 1, kind: "lesson", state: "holds" },
        ...{ body: lesson, cost: 0, usage: 0 },
      },
    ],
    links: [{ from: "fade", to: "lesson:fade", how: "killed_by" }],
  })
  const made = ["lesson:fade"]
  await done("factory_report", { ...report, how: "done", made })
  expect(await stateOf("test:fade")).toBe("done")
  expect(await told("factory_read", { id: "lesson:fade" })).toMatchObject({
    rows: [{ by: "tester", body: lesson }],
    links: expect.arrayContaining([
      { from: "fade", to: "lesson:fade", how: "killed_by" },
      { from: "lesson:fade", to: "fade", how: "rests_on" },
      { from: "lesson:fade", to: "test:fade", how: "came_from" },
    ]) as unknown,
  })
  // The idea cost 1,000 twice, and the ticket 500 twice.
  expect(await told("factory_read", {})).toMatchObject({
    budget: { spent: { dayCost: 3_000, monthUsage: 280 } },
  })
})

it("finds what was tried before, and says so when it is written down again", async () => {
  await writeIdea("fade", { key: "late | jump" })
  expect(await told("factory_read", { text: "LATE | jump" })).toMatchObject({
    ...{ found: 1, rows: [{ id: "fade", state: "new" }] },
  })
  expect(await told("factory_read", { kind: "lesson" })).toMatchObject({
    found: 0,
  })
  expect((await writeIdea("fade-2", { key: "late | jump" })).done).toContain(
    "fade-2 has the key of fade"
  )
})

describe("taking a ticket", () => {
  it("is refused with the reason while none may go out", async () => {
    expect(await refused("factory_take", {})).toMatchObject({
      ...{ status: 409, reason: "no_ticket" },
      error: "The factory is off. factory_set turns it on.",
    })
    await on({ budget: { dayCost: 1 } })
    await writeIdea("a")
    await loop()
    expect((await refused("factory_take", {})).error).toContain("dayCost")
    await done("factory_set", { ...WHY, budget: { dayCost: null } })
    expect(
      (await refused("factory_take", { jobs: ["repair"] })).error
    ).toContain("2 tickets wait")
    await done("factory_take", {})
  })

  it("gives one ticket to one worker, also when two ask at once", async () => {
    await on({ workers: 0 })
    await writeIdea("a")
    await writeIdea("b")
    await loop()
    const both = await Promise.all([
      told("factory_take", {}),
      told("factory_take", {}),
    ])
    const ids = both.map(
      ({ done: says }) => /The ticket (\S+) is yours/.exec(String(says))?.[1]
    )
    expect(ids.sort()).toEqual(["test:a", "test:b"])
  })

  it("goes by what is out already, also when two ask at once", async () => {
    // Room for one: nobody knows yet what a test costs, so each is taken for 2 dollars.
    await on({ budget: { dayCost: 3_000_000 } })
    await writeIdea("a")
    await writeIdea("b")
    await loop()
    const both = await Promise.allSettled([
      done("factory_take", { jobs: ["test"] }),
      done("factory_take", { jobs: ["test"] }),
    ])
    expect(both.map(({ status }) => status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ])
    expect((await told("factory_read", { state: "leased" })).found).toBe(1)
  })

  it("lets a late worker write no result over that of the next one", async () => {
    await on()
    await writeIdea("a")
    await loop()
    await done("factory_take", {})
    now += LOOP.leaseMs
    await loop()
    bench.asker.agentId = "other"
    await done("factory_take", {})
    bench.asker.agentId = "tester"
    const late = { id: "test:a", how: "failed", error: "Too slow." }
    expect(
      await refused("factory_report", { ...late, cost: null, usage: null })
    ).toMatchObject({ status: 409, reason: "not_taken" })
  })
})

describe("writing", () => {
  const LINE = { kind: "refused", of: 5, id: "c@1", why: "No.", hasRead: false }

  it("takes each line of the judge once, and refuses what is none", async () => {
    const lines = [{ ...LINE, form: "f", judge: "j", at: 7 }]
    await done("factory_write", { lines })
    expect((await told("factory_write", { lines })).done).toContain(
      "1 were there already"
    )
    expect(await stateOf("refused:7:c@1")).toBe("refused")
    for (const wrong of [{}, { kind: "x", at: 1 }, { ...lines[0], why: 3 }])
      expect(await refused("factory_write", { lines: [wrong] })).toMatchObject({
        reason: "wrong_row",
      })
  })

  it("refuses a wrong body, a link to nowhere and an old rev, and writes nothing then", async () => {
    const good = row("good")
    for (const [input, reason] of [
      [{ rows: [good, { ...row("b"), body: {} }] }, "wrong_row"],
      [
        {
          rows: [good],
          links: [{ from: "good", to: "nowhere", how: "came_from" }],
        },
        "wrong_link",
      ],
      [
        { rows: [good], links: [{ from: "x", to: "good", how: "came_from" }] },
        "wrong_link",
      ],
      [{ rows: [good, row("c", {}, { rev: 2 })] }, "changed_meanwhile"],
    ] as const)
      expect(await refused("factory_write", input)).toMatchObject({ reason })
    expect(await refused("factory_read", { id: "good" })).toMatchObject({
      status: 404,
    })
    const to = "run:paper-1:order-1"
    await done("factory_write", {
      rows: [good],
      links: [{ from: "good", to, how: "came_from" }],
    })
    expect(await told("factory_read", { id: to })).toMatchObject({
      links: [{ from: "good" }],
    })
  })

  it("refuses an id that the loop may need, so nobody can stand in its way", async () => {
    await on()
    for (const id of ["ideas:1", "test:good", "reading:7"])
      expect(await refused("factory_write", { rows: [row(id)] })).toMatchObject(
        { reason: "wrong_row" }
      )
    await writeIdea("good")
    expect((await loop()).did.changed).toEqual([
      "test:good waiting",
      "ideas:1 waiting",
    ])
  })

  it("has no way to write a ticket by hand", async () => {
    const wrong = { ...row("t"), kind: "ticket" }
    await expect(done("factory_write", { rows: [wrong] })).rejects.toThrow()
  })
})

it("keeps the limits that were set, and asks for all of them once they are lost", async () => {
  await on({ budget: { dayCost: 7 } })
  await done("factory_set", { ...WHY, isOn: false })
  expect(await told("factory_read", {})).toMatchObject({
    settings: { isOn: false, budget: { dayCost: 7, monthCost: null } },
  })
  await bench.tools.store.write("factory/settings.json", "{}")
  expect(await told("factory_read", {})).toMatchObject({
    ...{ settings: null, budget: null, nextTicket: null },
    problems: [expect.stringContaining("cannot be read")],
  })
  expect(
    (await refused("factory_set", { ...WHY, isOn: true })).error
  ).toContain("Give every setting")
  await expect(done("factory_set", WHY)).rejects.toThrow("Say what to change")
})

it("says that the ledger is missing before its migration has run", async () => {
  const before = await openTestDatabase()
  try {
    const at = MIGRATIONS.findIndex(({ tag }) =>
      tag.endsWith("_factory_ledger")
    )
    await ensureSchema(before.db, MIGRATIONS.slice(0, at))
    bench.tools.openDb = () => Promise.resolve(before.db)
    for (const [name, input] of [
      ["factory_read", {}],
      ["factory_take", {}],
      ["factory_report", { id: "a", how: "done", ...SPENT, made: ["b"] }],
      ["factory_write", { rows: [row("a")] }],
    ] as const)
      expect(await refused(name, input), name).toMatchObject({
        reason: "no_ledger",
      })
  } finally {
    await before.close()
  }
})
