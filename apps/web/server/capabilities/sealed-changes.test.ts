/**
 * What an agent reads in the log of changes of an experiment on the sealed weeks, which
 * another agent wrote down: `approvals_list`, the brief of the shepherd and `shepherd_read`.
 * Every experiment here is made up.
 */
import { ask, settle, take } from "@ktrader/capabilities/approval"
import { ensureSchema } from "@ktrader/db/client"
import { openTestDatabase } from "@ktrader/db/testing/database"
import { systemClock } from "@ktrader/live/clock"
import { beforeEach, expect, it, onTestFinished, vi } from "vitest"

import { readBrief } from "../shepherd/brief"
import { readWake, saveWake, type ShepherdWake } from "../shepherd/store"
import { NOW, OWNER, type TestTools, testTools } from "../testing/tools"

import { experimentWith } from "./experiments-read"
import { type Asker, invoke } from "./invoke"
import { newestWakes } from "./shepherd"
import { changeApprovals, readApprovals } from "./store"

const seal = vi.hoisted(() => ({ result: null as string | null }))
vi.mock("@ktrader/live/jobs/seal-lifted", () => ({
  get JANUARY_TEST_RESULT() {
    return seal.result
  },
}))
beforeEach(() => void (seal.result = null))

const WAKE = "wake-1"
/** What nobody but the owner may read, in every field that can hold it. */
const SECRET = /passes|7 cents|1 in 90|0\.77|Took it over/
const TOLD = {
  ...{ status: "done", verdict: "passes", result: "It earned 7 cents." },
  ...{ luck: "1 in 90.", percentADay: 0.77 },
  followed: { kind: "version", what: "Took it over" },
}

async function bench() {
  const database = await openTestDatabase()
  onTestFinished(() => database.close())
  await ensureSchema(database.db)
  const tools = testTools(OWNER, () => Promise.resolve(database.db))
  const agent = (via: Asker["via"]): Asker => ({
    ...{ viewer: OWNER, tools, via },
    conversation: via === "shepherd" ? WAKE : null,
  })
  return { tools, writer: agent("shepherd"), reader: agent("mcp") }
}

const answer = async (name: string, input: object, asker: Asker) => {
  const told = await invoke(name, input, asker)
  if (!told.ok) throw new Error(told.refusal.error)
  return told.value.value
}
const textOf = async (...asked: Parameters<typeof answer>): Promise<string> =>
  JSON.stringify(await answer(...asked))

/** One agent registers an experiment on these data and writes its result down. */
async function record(id: string, source: string, asker: Asker) {
  await answer(
    "experiment_register",
    {
      ...{ id, title: id, question: "Does it pay?", hypothesis: "It pays." },
      ...{ subject: id, variation: {} },
      data: { source, from: "2026-12-06" },
    },
    asker
  )
  await answer("experiment_record_result", { id, ...TOLD }, asker)
}

const wakeOf = (brief: ShepherdWake["brief"]): ShepherdWake => ({
  ...{ id: WAKE, startedTs: NOW - 1_000, endedTs: NOW, tries: 1 },
  why: { day: "2026-12-28", alarms: [] },
  ...{ brief, report: "Done.", problem: null },
  asked: [
    {
      capability: "experiment_record_result",
      input: { id: "sealed-one", ...TOLD },
      ok: true,
    },
    {
      capability: "experiment_import",
      input: { experiments: [{ id: "old-1", ...TOLD }] },
      ok: true,
    },
    {
      capability: "experiment_record_result",
      input: { id: "open-one", status: "done", result: "Shown." },
      ok: true,
    },
    { capability: "experiment_record_result", input: "passes", ok: false },
  ],
  ...{ costUsd: 0, countedUsd: 0, models: [] },
})

const briefOf = (asker: Asker, tools: TestTools) =>
  readBrief(asker, { ...systemClock, now: tools.now })

it("is that somebody wrote a result down, and never the result", async () => {
  const { tools, writer, reader } = await bench()
  await record("sealed-one", "KXBTC15M minute bars", writer)

  const list = await textOf("approvals_list", {}, reader)
  expect(list).toContain("From planned to done")
  expect(list).toContain("Not shown to an agent")
  expect(list).not.toMatch(SECRET)
  const brief = await briefOf(reader, tools)
  expect(
    brief.find((part) => part.capability === "approvals_list")
  ).toMatchObject({
    ok: true,
    text: expect.stringContaining("sealed-one") as unknown,
  })
  // The other parts have words of their own, such as a test that passes.
  for (const { capability, text } of brief)
    if (["approvals_list", "shepherd_read"].includes(capability))
      expect(text, capability).not.toMatch(SECRET)

  // The owner sees all of it, and the log itself keeps it.
  const person = { viewer: OWNER, tools, caller: "person" } as const
  expect(await experimentWith("sealed-one", person)).toMatchObject({
    value: TOLD,
  })
  expect(JSON.stringify(await readApprovals(tools.store, OWNER))).toMatch(
    SECRET
  )
})

it("is all of it where the data is not sealed, and once the January test is recorded", async () => {
  const { writer, reader } = await bench()
  await record("open-one", "made-up books", writer)
  expect(await textOf("approvals_list", {}, reader)).toMatch(SECRET)
  await record("sealed-one", "KXBTC15M minute bars", writer)
  const lines = async (id: string) => {
    const { approvals } = (await answer("approvals_list", {}, reader)) as {
      approvals: object[]
    }
    return JSON.stringify(
      approvals.filter((one) => JSON.stringify(one).includes(id))
    )
  }
  expect(await lines("open-one")).toMatch(SECRET)
  expect(await lines("sealed-one")).not.toMatch(SECRET)
  seal.result = "made up"
  expect(await lines("sealed-one")).toMatch(SECRET)
})

it("is withheld for every experiment when the registry cannot be asked", async () => {
  const { tools, writer, reader } = await bench()
  await record("open-one", "made-up books", writer)
  for (const openDb of [
    () => Promise.resolve(null),
    () => Promise.reject(new Error("down")),
  ]) {
    const list = await textOf(
      "approvals_list",
      {},
      {
        ...reader,
        tools: { ...tools, openDb },
      }
    )
    expect(list).toContain("open-one")
    expect(list).not.toMatch(SECRET)
  }
})

it("is withheld from entries of before, whose outcome and refusals named a verdict", async () => {
  const { tools, writer, reader } = await bench()
  await record("sealed-one", "KXBTC15M minute bars", writer)
  await answer(
    "experiment_register",
    {
      ...{ id: "open-one", title: "O", question: "Q?", hypothesis: "It pays." },
      ...{ subject: "open-one", variation: {} },
      data: { source: "made-up books", from: "2026-11-01" },
    },
    writer
  )
  const old = async (
    id: string,
    capability: string,
    ok: boolean,
    outcome: string
  ) => {
    await changeApprovals(tools.store, OWNER, (approvals) => {
      const asked = ask(approvals, {
        ...{ id, capability, input: { id: "sealed-one" } },
        ...{ summary: "Of before.", details: [] },
        via: "shepherd",
        ...{ conversation: WAKE, askedTs: NOW },
      })
      const taken = take(asked, id, { claim: id, now: NOW })
      return taken && settle(taken, id, { claim: id, ok, outcome })
    })
  }
  const verdict = 'with the verdict "passes".'
  await old("a", "experiment_record_result", true, verdict)
  await old("b", "experiment_record_result", false, verdict)
  await old("c", "experiment_register", false, verdict)
  await old("d", "experiment_register", true, "Registered it.")

  const list = await textOf("approvals_list", {}, reader)
  expect(list).not.toMatch(SECRET)
  expect(list).toContain("Registered it.")

  // `shepherd_read` tells the same outcomes, and the briefs that were kept tell old answers.
  await saveWake(
    tools.store,
    OWNER,
    wakeOf(
      ["approvals_list", "shepherd_read", "accounts_read"].map(
        (capability) => ({
          ...{ capability, input: {}, ok: true },
          text: capability === "accounts_read" ? "Accounts." : verdict,
        })
      )
    )
  )
  const page = { most: 1, before: null }
  const [wake] = (await newestWakes(page, { viewer: OWNER, tools })).wakes
  expect(JSON.stringify(wake)).toMatch(SECRET)
  expect(await textOf("shepherd_read", {}, reader)).not.toMatch(SECRET)
  const whole = await textOf("shepherd_read", { wake: wake?.wake }, reader)
  expect(whole).toContain("Accounts.")
  // What was sent is withheld too, and of an experiment that is not sealed it is there.
  expect(whole).toContain('"id":"sealed-one","status":"done"')
  expect(whole).toContain("Shown.")
  expect(
    JSON.stringify(await readWake(tools.store, OWNER, wake?.wake ?? ""))
  ).toMatch(SECRET)
  expect(whole).not.toMatch(SECRET)
})
