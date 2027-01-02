/**
 * An idea from its card to the verdict of the judge and the lesson from it, without a person: stand-ins take the tickets the
 * way every worker does (`workOnce`), and the loop runs on its timer between them. No model, no session, no live system.
 */
import { ideaIdOf } from "@ktrader/core/factory/answers"
import { drawIdeas, seedOf } from "@ktrader/core/factory/dice"
import type { TicketJob } from "@ktrader/core/factory/ledger"
import { LOOP } from "@ktrader/core/factory/settings"
import type { Work } from "@ktrader/core/factory/ticket-work"
import type { WorkerKind } from "@ktrader/core/factory/workers"
import {
  card,
  freezeLine,
  readingLines,
} from "@ktrader/core/factory/testing/rows"
import { systemClock } from "@ktrader/live/clock"
import {
  NoTicket,
  Refused,
  workOnce,
} from "@ktrader/live/factory-loop/work-once"
import type { Call, Worked } from "@ktrader/live/factory-loop/work-once"
import { runFactory } from "@ktrader/live/jobs/factory"
import { beforeEach, expect, it } from "vitest"

import { labBench, SAMPLE } from "../testing/lab"

import { invoke } from "./invoke"

const bench = labBench()
const { done, told, refused } = bench
/** Early in a month: later in it the loop asks for a batch with plants too. */
const NOW = Date.UTC(2027, 0, 5, 9)
const KEY = "late buyers | a jump | s | minutes"
const IDEA = ideaIdOf(KEY)
const SPENT = { cost: 1_000, usage: 10 }

let now = NOW
beforeEach(async () => {
  now = NOW
  bench.tools.now = () => now
  await done("factory_set", {
    ...{ reason: "To find more.", expected: "One idea a day." },
    ...{ isOn: true, workers: 2 },
  })
})
/** One run of the job on its timer. */
const loop = async () => {
  const { did } = await runFactory({
    store: bench.tools.store,
    clock: { ...systemClock, now: () => now },
    deadline: now + 60_000,
    openDb: () => Promise.resolve(bench.test.db),
  })
  return did.changed
}

const callAs =
  (agentId: string): Call =>
  async (name, input) => {
    const answer = await invoke(name, input, { ...bench.asker, agentId })
    if (answer.ok) return answer.value.value
    const { reason, error } = answer.refusal as {
      reason: string
      error: string
    }
    throw reason === "no_ticket" ? new NoTicket(error) : new Refused(error)
  }
/** A worker asks once. Answers the ticket that it ended and what it heard, or null. */
const asks = (
  name: string,
  work: (work: Work, call: Call) => Worked | Promise<Worked>,
  { kind = "session", jobs }: { kind?: WorkerKind; jobs?: TicketJob[] } = {}
) =>
  workOnce(callAs(name), {
    kind,
    ...(jobs && { jobs }),
    work: async (ticket) => work(ticket, callAs(name)),
    every: () => () => undefined,
  })
const answers = (answer: unknown) => (): Worked => ({ answer, ...SPENT })
const idle = () => {
  throw new Error("It should have no ticket.")
}
const stateOf = async (id: string) => {
  const { rows } = (await told("factory_read", { id })) as {
    rows: { state: string }[]
  }
  return rows.at(-1)?.state
}
const program = (id: string) => ({
  ...freezeLine(id, KEY, now),
  // What only the judge's own ledger keeps of a line.
  ...{ run: "1", by: "a session", token: "t", reference: null },
})

it("takes an idea from its card to the verdict, with stand-ins for every worker", async () => {
  // Both ask before there is work, so the loop knows that they are there.
  expect(await asks("critic", idle, { jobs: ["critique"] })).toBeNull()
  expect(await loop()).toEqual(["ideas:1 waiting"])

  const author = await asks("author", async ({ job, context, form }, call) => {
    expect({ job, isForm: form !== null }).toEqual({
      job: "ideas",
      isForm: true,
    })
    expect(context).toContain("Your starting point")
    // It cannot look at what was tried before.
    for (const input of [{}, { text: "jump" }, { id: "ideas" }])
      await expect(call("factory_read", input)).rejects.toThrow("spoil it")
    return { answer: { ideas: [card(KEY)] }, ...SPENT }
  })
  expect(author?.says).toContain(`The ticket ideas:1 is done now.`)
  expect(author?.says).toContain(`${IDEA} new`)
  expect(await callAs("author")("factory_read", { id: IDEA })).toBeTruthy()

  expect(await loop()).toContain(`critique:${IDEA} waiting`)
  expect(await asks("author", idle, { jobs: ["critique"] })).toBeNull()
  const critic = await asks(
    "critic",
    ({ context }) => {
      expect(context).toContain("A jump.")
      expect(context).not.toMatch(/author|papers@1|chance/)
      return answers({ killTest: "Count.", killIf: "Below 3.", testDays: 2 })()
    },
    { jobs: ["critique"] }
  )
  expect(critic?.says).toContain("is done now")

  expect(await loop()).toContain(`test:${IDEA} waiting`)
  await done("experiment_register", SAMPLE)
  const coder = await asks(
    "coder",
    async ({ task }, call) => {
      expect(task).toContain("Count.")
      await call("factory_write", { lines: [program("late-1")] })
      const found = "3.4 cents, error 0.9, 2 versions tried."
      const frozen = { end: "frozen", found, candidate: "late-1" }
      return answers({ ...frozen, experiment: SAMPLE.id })()
    },
    { jobs: ["test"] }
  )
  expect(coder?.says).toContain(`${IDEA} frozen`)

  expect(await loop()).toContain("judge:late-1:new waiting")
  const judge = await asks(
    "judge-runner",
    async ({ form }, call) => {
      expect(form).toBeNull()
      const lines = readingLines("late-1", "not passed", now)
      await call("factory_write", { lines })
      return { cost: 0, usage: 0 }
    },
    { kind: "lab", jobs: ["judge"] }
  )
  expect(judge?.says).toContain("is done now")

  expect(await loop()).toContain(`${IDEA} dead`)
  expect(await told("factory_read", { id: IDEA })).toMatchObject({
    links: expect.arrayContaining([
      { from: IDEA, to: `reading:${(NOW + 1).toString()}`, how: "killed_by" },
    ]) as unknown,
  })
  expect(await loop()).toContain(`learn:${IDEA} waiting`)
  const child = "slow makers | a jump | s | minutes"
  const reader = await asks(
    "reader",
    ({ context }) => {
      expect(context).toContain("not passed")
      return answers({ lesson: "Count first.", ideas: [card(child)] })()
    },
    { jobs: ["learn"] }
  )
  expect(reader?.says).toContain(`${ideaIdOf(child)} new`)
  expect(await told("factory_read", {})).toMatchObject({
    problems: [],
    counts: {
      idea: { dead: 1, new: 1 },
      lesson: { holds: 2 },
      reading: { counts: 1 },
    },
    workers: expect.arrayContaining([
      expect.objectContaining({ name: "judge-runner", kind: "lab" }),
    ]) as unknown,
  })
})

it("has ideas without a model, and no model is asked to be chance", async () => {
  expect(await asks("box", idle, { kind: "lab" })).toBeNull()
  await loop()
  const drawn = drawIdeas(seedOf("x"), 3)
  const box = await asks("box", answers({ ideas: drawn }), {
    ...{ kind: "lab", jobs: ["ideas"] },
  })
  expect(box?.id).toBe("ideas:1")
  expect(
    await told("factory_read", { id: ideaIdOf(drawn[0]?.key ?? "") })
  ).toMatchObject({ rows: [{ body: { engine: "dice@1" }, by: "box" }] })
})

it("fails a ticket whose answer does not fit, or whose worker broke, and asks for a repair", async () => {
  await loop()
  const wrong = await asks("author", answers({ ideas: "many" }))
  expect(wrong?.says).toContain("ideas:1 is waiting now")
  expect(wrong?.says).toContain("does not fit")
  for (let run = 1; run < LOOP.failures; run++)
    await asks("author", () => {
      throw new Error("The model is down.")
    })
  expect(await stateOf("ideas:1")).toBe("asleep")
  expect(await loop()).toEqual(["repair:ideas:1 waiting"])
  await asks("mechanic", ({ task, context }) => {
    expect(task).toContain("The model is down.")
    expect(context).toContain("Come up with new ideas")
    return answers({ cause: "No key.", mended: "It has one." })()
  })
  expect(await stateOf("mended:ideas:1")).toBe("holds")
  expect(await loop()).toEqual(["ideas:1 waiting"])
})

it("takes no result of a test that the registry does not know", async () => {
  await loop()
  await asks("author", answers({ ideas: [card(KEY)] }))
  await loop()
  await callAs("coder")("factory_take", { jobs: ["test"] })
  bench.asker.agentId = "coder"
  const answer = { end: "dead", found: "Nothing.", experiment: "unknown" }
  expect(
    await refused("factory_report", {
      ...{ id: `test:${IDEA}`, how: "done", ...SPENT, answer },
    })
  ).toMatchObject({ reason: "no_experiment" })
  expect(await stateOf(IDEA)).toBe("new")
})

it("gives a ticket back when the last report is refused, with the reason and what it has cost", async () => {
  await loop()
  await asks("author", answers({ ideas: [card(KEY)] }))
  await loop()
  const answer = { end: "dead", found: "Nothing.", experiment: "unknown" }
  const spent = { cost: 900_000, usage: 5_000 }
  const ended = await asks("coder", () => ({ answer, ...spent }), {
    jobs: ["test"],
  })
  expect(ended?.says).toContain(`test:${IDEA} is waiting now`)
  expect(await told("factory_read", { id: `test:${IDEA}` })).toMatchObject({
    rows: expect.arrayContaining([
      expect.objectContaining({
        ...{ state: "waiting", ...spent, by: "coder" },
        body: expect.objectContaining({
          error: expect.stringContaining("no experiment unknown") as string,
        }) as unknown,
      }),
    ]) as unknown,
  })

  // A judge that forgot its lines, and a worker whose ticket is somebody else's by now.
  await callAs("coder")("factory_write", { lines: [program("late-1")] })
  await loop()
  const judge = await asks("box", () => ({ cost: 7, usage: 0 }), {
    ...{ kind: "lab", jobs: ["judge"] },
  })
  expect(judge?.says).toContain("is waiting now")
  const late = await asks(
    "coder",
    async () => {
      now += LOOP.leaseMs
      await loop()
      return { answer, ...spent }
    },
    { jobs: ["test"] }
  )
  expect(late?.says).toContain("does not have the ticket")
})
