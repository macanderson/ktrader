import { ask, settle, take } from "@ktrader/capabilities/approval"
import { expect, it } from "vitest"

import { changeApprovals } from "../../server/capabilities/store"
import { newestFirst } from "../../server/newest-first"
import { saveWake, type ShepherdWake } from "../../server/shepherd/store"
import { NOW, OWNER, testTools } from "../../server/testing/tools"

import { beforeOf, readShepherdPage } from "./load"

const HOUR = 3_600_000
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
  brief: [],
  asked: [],
  report: "Money: $1.20.\nChanges: none.",
  problem: null,
  costUsd: 0.314,
  countedUsd: 0.314,
  models: ["maker/large"],
  ...over,
})
const open = (env: Record<string, string> = {}) => ({
  viewer: OWNER,
  tools: { ...testTools(), env },
})

it("says that the shepherd is off, and has no report", async () => {
  expect(await readShepherdPage(null, open())).toEqual({
    whyOff: expect.stringContaining("SHEPHERD_WAKE_LIMIT_USD") as string,
    limitDollars: null,
    nextTs: Date.UTC(2026, 11, 29, 12),
    problems: [],
    wakes: [],
    older: null,
  })
})

it("has each wake with its report in parts and the changes of its own", async () => {
  const context = open({ SHEPHERD_WAKE_LIMIT_USD: "2" })
  const { store } = context.tools
  await saveWake(store, OWNER, wakeAt(NOW - 2 * HOUR, "one"))
  await saveWake(
    store,
    OWNER,
    wakeAt(NOW - HOUR, "two", {
      why: {
        day: null,
        alarms: [{ id: "a", ts: NOW, title: "Ether fades", text: "Why." }],
      },
    })
  )
  const ts = NOW - HOUR + 1_000
  await changeApprovals(store, OWNER, (saved) => {
    const asked = ask(saved, {
      id: "c",
      conversation: "two",
      askedTs: ts,
      capability: "bot_stop",
      input: { bot: "paper" },
      summary: "Stop Paper.",
      details: [],
      via: "shepherd",
    })
    const taken = take(asked, "c", { claim: "c", now: ts })
    return settle(taken ?? [], "c", { claim: "c", ok: true, outcome: "Done." })
  })

  const page = await readShepherdPage(null, context)
  expect(page).toMatchObject({ whyOff: null, limitDollars: 2, older: null })
  expect(page.wakes).toEqual([
    {
      wake: newestFirst(NOW - HOUR, "two"),
      startedTs: NOW - HOUR,
      isOver: true,
      alarms: ["Ether fades"],
      isResearch: false,
      report: [
        { name: "Money", text: "$1.20." },
        { name: "Changes", text: "none." },
      ],
      problem: null,
      changes: [
        { ts, summary: "Stop Paper.", state: "done", outcome: "Done." },
      ],
      costDollars: 0.31,
    },
    expect.objectContaining({
      startedTs: NOW - 2 * HOUR,
      alarms: [],
      changes: [],
    }),
  ])
})

it("shows ten wakes and leads to the older ones, and a damaged one stays in its place", async () => {
  const context = open()
  const { store } = context.tools
  for (let i = 1; i <= 11; i++)
    await saveWake(store, OWNER, wakeAt(NOW - i * HOUR, `w${i}`))
  await store.write(
    `agent/${OWNER.userId}/shepherd/wakes/${newestFirst(NOW, "bad")}.json`,
    '{"id":1}'
  )

  const first = await readShepherdPage(null, context)
  expect(first.wakes).toHaveLength(10)
  expect(first.wakes[0]).toMatchObject({
    startedTs: null,
    isOver: true,
    problem: "This wake cannot be read.",
  })
  const second = await readShepherdPage(beforeOf(first.older ?? ""), context)
  expect(second.wakes.map(({ startedTs }) => startedTs)).toEqual([
    NOW - 10 * HOUR,
    NOW - 11 * HOUR,
  ])
  expect(second.older).toBeNull()
})

it("a wake that goes on is not over", async () => {
  const context = open()
  await saveWake(
    context.tools.store,
    OWNER,
    wakeAt(NOW - 60_000, "now", { endedTs: null, report: null, costUsd: null })
  )
  expect((await readShepherdPage(null, context)).wakes).toMatchObject([
    { isOver: false, report: [], problem: null, costDollars: null },
  ])
})

it("takes nothing from the address but the name of a wake", () => {
  const name = newestFirst(NOW, "one")
  expect(beforeOf(name)).toBe(name)
  for (const wrong of [undefined, "", "../../bot", [name]])
    expect(beforeOf(wrong)).toBeNull()
})
