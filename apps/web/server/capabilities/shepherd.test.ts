/** `shepherd_read` as the agent, MCP, the command line and HTTP get it. */
import { ask, settle, take } from "@ktrader/capabilities/approval"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import {
  saveShepherdState,
  saveWake,
  type ShepherdWake,
} from "../shepherd/store"
import { CUT_OFF, NEVER_AWAKE } from "../shepherd/wake"
import { NOW, OWNER, type TestTools, testTools } from "../testing/tools"

import { type Asker, invoke } from "./invoke"
import { changeApprovals } from "./store"

const HOUR = 3_600_000
const DAY = 24 * HOUR

/** What this test reads of an answer. */
interface Read {
  isOn: boolean
  whyOff: string | null
  mayCostDollarsAWake: number | null
  nextDayWakes: string
  problem: string | null
  changesProblem: string | null
  older: string | null
  wakes: {
    wake: string
    report: string | null
    problem: string | null
    changes: { summary: string; state: string; outcome: string | null }[] | null
  }[]
}

const wakeAt = (
  startedTs: number,
  id: string,
  over: Partial<ShepherdWake> = {}
): ShepherdWake => ({
  id,
  startedTs,
  endedTs: startedTs + 60_000,
  why: { day: "2026-12-28", alarms: [] },
  tries: 1,
  brief: [{ capability: "accounts_read", input: {}, ok: true, text: "{}" }],
  asked: [{ capability: "bot_history", input: { bot: "real" }, ok: true }],
  report: `Report of ${id}.`,
  problem: null,
  costUsd: 0.314,
  countedUsd: 0.314,
  models: ["maker/large"],
  ...over,
})

let tools: TestTools
let asker: Asker
beforeEach(() => {
  tools = { ...testTools(), env: { SHEPHERD_WAKE_LIMIT_USD: "2" } }
  asker = { viewer: OWNER, tools, via: "mcp", conversation: null }
})

afterEach(() => {
  vi.restoreAllMocks()
})

const answerTo = async (input: object) =>
  invoke("shepherd_read", input, { ...asker, tools })
async function read<T = Read>(input: object = {}): Promise<T> {
  const answer = await answerTo(input)
  if (!answer.ok || answer.value.kind !== "done")
    throw new Error(JSON.stringify(answer))
  return answer.value.value as T
}
/** A change that the shepherd or somebody else made. */
const change = (id: string, conversation: string | null, askedTs: number) =>
  changeApprovals(tools.store, OWNER, (saved) => {
    const asked = ask(saved, {
      ...{ id, conversation, askedTs },
      capability: "bot_stop",
      input: { bot: "paper" },
      summary: `Change ${id}.`,
      details: [],
      via: conversation === null ? "cli" : "shepherd",
    })
    const taken = take(asked, id, { claim: id, now: askedTs })
    return settle(taken ?? [], id, { claim: id, ok: true, outcome: "Done." })
  })

it("says that the shepherd is off, how to switch it on, and that it never woke", async () => {
  tools = { ...tools, env: {} }
  expect(await read()).toEqual({
    isOn: false,
    whyOff: expect.stringContaining("SHEPHERD_WAKE_LIMIT_USD") as string,
    mayCostDollarsAWake: null,
    researchEveryHours: null,
    // It is 28 December, 19:22 UTC.
    nextDayWakes: "2026-12-29T12:00:00.000Z",
    problem: null,
    changesProblem: null,
    older: null,
    wakes: [],
  })
})

it("tells its newest wakes, each with the changes of its own", async () => {
  await saveWake(tools.store, OWNER, wakeAt(NOW - 2 * DAY, "one"))
  await saveWake(tools.store, OWNER, wakeAt(NOW - DAY, "two"))
  await saveWake(tools.store, OWNER, wakeAt(NOW - HOUR, "three"))
  await change("a", "two", NOW - DAY + 1_000)
  await change("b", null, NOW - DAY + 2_000)
  await change("c", "three", NOW - HOUR + 1_000)
  await saveShepherdState(tools.store, OWNER, {
    ...NEVER_AWAKE,
    problem: "No model could answer.",
  })

  const newest = await read({ most: 2 })
  expect(newest).toMatchObject({
    isOn: true,
    whyOff: null,
    mayCostDollarsAWake: 2,
    problem: "No model could answer.",
  })
  expect(
    newest.wakes.map(({ report, changes }) => [
      report,
      changes?.map(({ summary }) => summary),
    ])
  ).toEqual([
    ["Report of three.", ["Change c."]],
    ["Report of two.", ["Change a."]],
  ])
  expect(newest.wakes[0]).toEqual({
    wake: expect.stringMatching(/^\d{15}-three$/) as string,
    started: new Date(NOW - HOUR).toISOString(),
    ended: new Date(NOW - HOUR + 60_000).toISOString(),
    day: "2026-12-28",
    alarms: [],
    research: false,
    tries: 1,
    report: "Report of three.",
    problem: null,
    changes: [
      {
        time: new Date(NOW - HOUR + 1_000).toISOString(),
        capability: "bot_stop",
        summary: "Change c.",
        state: "done",
        outcome: "Done.",
      },
    ],
    questions: 1,
    costDollars: 0.31,
    countedDollars: 0.31,
    models: ["maker/large"],
  })
  const older = await read({ most: 2, before: newest.older })
  expect(older.wakes.map(({ report }) => report)).toEqual(["Report of one."])
  expect(older.older).toBeNull()
})

it("tells one wake whole, with what it knew and what it asked", async () => {
  const wake = wakeAt(NOW - HOUR, "one")
  await saveWake(tools.store, OWNER, wake)
  const name = (await read()).wakes[0]?.wake
  expect(await read<object>({ wake: name })).toMatchObject({
    wake: name,
    report: "Report of one.",
    asked: wake.asked,
    brief: wake.brief,
  })
  for (const other of [`${name ?? ""}x`, "../state", "one"])
    expect(await answerTo({ wake: other })).toMatchObject({
      ok: false,
      status: 404,
      refusal: { reason: "no_wake" },
    })
})

it("says which wake was cut off, and leaves one alone that goes on", async () => {
  const open = { endedTs: null, report: null }
  await saveWake(tools.store, OWNER, wakeAt(NOW - HOUR, "died", open))
  await saveWake(tools.store, OWNER, wakeAt(NOW - 60_000, "goes-on", open))
  expect((await read()).wakes.map(({ problem }) => problem)).toEqual([
    null,
    CUT_OFF,
  ])
})

it("says that the cost is not known when the provider did not say it, and what counted", async () => {
  const untold = wakeAt(NOW - HOUR, "untold", { costUsd: null })
  await saveWake(tools.store, OWNER, untold)
  expect((await read()).wakes).toMatchObject([
    { costDollars: null, countedDollars: 0.31 },
  ])
})

it("says why a wake did not end well", async () => {
  const problem = { text: "No model could answer.", again: true }
  const failed = wakeAt(NOW - HOUR, "failed", { report: null, problem })
  await saveWake(tools.store, OWNER, failed)
  expect((await read()).wakes).toMatchObject([
    { report: null, problem: problem.text },
  ])
})

it("tells the reports also when the log of changes is damaged, and says that the changes are not known", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined)
  await saveWake(tools.store, OWNER, wakeAt(NOW - HOUR, "one"))
  await change("a", "one", NOW - HOUR + 1_000)
  await tools.store.write("agent/owner/approvals.json", "not json")
  const all = await read()
  expect(all.changesProblem).toContain("cannot be read")
  expect(all.wakes).toMatchObject([
    { report: "Report of one.", problem: null, changes: null },
  ])
  expect(await read<object>({ wake: all.wakes[0]?.wake })).toMatchObject({
    report: "Report of one.",
    changes: null,
    changesProblem: all.changesProblem,
  })
})

it("shows the others when one wake is damaged", async () => {
  await saveWake(tools.store, OWNER, wakeAt(NOW - DAY, "good"))
  await saveWake(tools.store, OWNER, wakeAt(NOW - HOUR, "bad"))
  const [first] = (await tools.store.list("agent/owner/shepherd/wakes/"))
    .documents
  await tools.store.write(first?.name ?? "", "{}")
  const { wakes } = await read()
  expect(wakes.map(({ report, problem }) => report ?? problem)).toEqual([
    "This wake cannot be read.",
    "Report of good.",
  ])
})
