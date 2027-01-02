/** The shepherd as a worker of the factory: what wakes it, what it is told, and that it goes the way of every worker. */
import { ideaIdOf } from "@ktrader/core/factory/answers"
import { LOOP } from "@ktrader/core/factory/settings"
import { card, idea } from "@ktrader/core/factory/testing/rows"
import { systemClock } from "@ktrader/live/clock"
import { runFactory } from "@ktrader/live/jobs/factory"
import { beforeEach, expect, it, vi } from "vitest"

import { invoke } from "../capabilities/invoke"
import { labBench } from "../testing/lab"
import { OWNER } from "../testing/tools"

import { runShepherd } from "./job"
import { readWakes } from "./store"
import { type Think, type Thought, wakingMessage } from "./turn"

const bench = labBench()
/** Early in a month: later in it the loop asks for a batch with plants too. */
const START = Date.UTC(2027, 0, 5, 13)
const QUARTER = 15 * 60_000
const KEY = "late buyers | a jump | s | minutes"
const ENV = {
  SHEPHERD_WAKE_LIMIT_USD: "2",
  STELLA_URL: "https://stella.test",
  STELLA_TOKEN: "a-made-up-token",
}
const GOOD: Thought = {
  ...{ report: "Research: done.", problem: null, asked: [], costUsd: 0.1 },
  ...{ countedUsd: 0.1, models: ["maker/large"] },
}

let now = START
let think: ReturnType<typeof vi.fn<Think>>
beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined)
  now = START
  bench.tools.now = () => now
  think = vi.fn<Think>().mockResolvedValue(GOOD)
  await bench.done("factory_set", {
    ...{ reason: "To find more.", expected: "One idea a day." },
    ...{ isOn: true, workers: 1 },
  })
})
const job = () => ({
  store: bench.tools.store,
  clock: { ...systemClock, now: () => now },
  deadline: now + 800_000,
})
const wakeWith = async (env: object) => {
  now += QUARTER
  const { did } = await runShepherd(job(), {
    viewer: () => Promise.resolve(OWNER),
    tools: () => ({ ...bench.tools, env: { ...ENV, ...env } }),
    think,
  })
  return did.wake
}
const loop = () =>
  runFactory({ ...job(), openDb: () => Promise.resolve(bench.test.db) })

it("takes a ticket when nothing else waits, without the brief that would spoil it", async () => {
  await loop()
  const tickets = { SHEPHERD_TAKES_TICKETS: "yes" }
  expect(await wakeWith(tickets)).toMatchObject({ ticket: null })
  think.mockImplementation(async (wake, asker, limits) => {
    const ask = async (name: string, input: object): Promise<string> => {
      const answer = await invoke(name, input, asker)
      if (!answer.ok) throw new Error(answer.refusal.error)
      return JSON.stringify(answer.value.value)
    }
    expect(wakingMessage(wake, limits, now)).toMatch(
      /for a ticket of the factory(?![^]*The brief, read)/
    )
    expect(await ask("factory_take", { kind: "shepherd" })).toContain(
      "The ticket ideas:1 is yours"
    )
    expect(await ask("factory_read", { id: "ideas:1" })).toContain(
      "Your starting point"
    )
    await expect(ask("factory_read", {})).rejects.toThrow("spoil it")
    await ask("factory_report", {
      ...{ id: "ideas:1", how: "done", cost: null, usage: null },
      answer: { ideas: [card(KEY)] },
    })
    return GOOD
  })
  expect(await wakeWith(tickets)).toMatchObject({
    ...{ day: null, alarms: [], research: null, ticket: "ideas:1" },
  })
  const { wakes } = await readWakes(bench.tools.store, OWNER, {
    ...{ before: null, most: 1 },
  })
  expect(wakes[0]?.wake).toMatchObject({
    ...{ brief: [], why: { ticket: { id: "ideas:1", run: 1 } } },
  })
  expect(await bench.told("factory_read", { id: ideaIdOf(KEY) })).toMatchObject(
    { rows: [{ by: "shepherd", state: "new" }] }
  )
  // It wrote the idea, so it is not asked for its critique, and it writes no code for its test.
  await loop()
  think.mockResolvedValue(GOOD)
  expect(await wakeWith(tickets)).toMatchObject({ ticket: "ideas:2" })
})

it("is not counted on for a critique that it was woken for and did not take", async () => {
  const tickets = { SHEPHERD_TAKES_TICKETS: "yes" }
  await wakeWith(tickets)
  await bench.done("factory_write", {
    rows: [
      {
        ...{ id: "idea:a", rev: 1, kind: "idea", state: "new", cost: 0 },
        ...{ usage: 0, body: idea("idea:a").body },
      },
    ],
  })
  await wakeWith(tickets)
  await loop()
  // It sleeps again without a word to the factory, as when somebody else holds the last free place at that moment.
  expect(await wakeWith(tickets)).toMatchObject({ ticket: "critique:idea:a" })
  const stateOf = async (id: string) => {
    const { rows } = (await bench.told("factory_read", { id })) as {
      rows: { state: string }[]
    }
    return rows.at(-1)?.state
  }
  const since = now
  while ((await stateOf("critique:idea:a")) === "waiting") {
    expect(await wakeWith(tickets)).toBeNull()
    await loop()
  }
  expect(now - since).toBeLessThanOrEqual(LOOP.thereMs)
  expect(await stateOf("critique:idea:a")).toBe("dropped")
  expect(await stateOf("test:idea:a")).toBe("waiting")
})

it("is woken by no ticket unless the server says so", async () => {
  await loop()
  await wakeWith({})
  expect(await wakeWith({})).toBeNull()
})
