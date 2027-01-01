/** What a program reads of the journal, of a bot's runs and of the settings, from a real database. */
import { planFor } from "@ktrader/core"
import { newRunId } from "@ktrader/core/bots/run-id"
import { findVersion } from "@ktrader/core/strategy/catalog"
import {
  FALSE_ALARMS_KEY,
  TELLS_DOUBT_KEY,
} from "@ktrader/core/watch/false-alarms"
import { saveBotHistory } from "@ktrader/db"
import { ensureSchema } from "@ktrader/db/client"
import { insertMinute } from "@ktrader/db/journal"
import {
  openTestDatabase,
  startOver,
  type TestDatabase,
} from "@ktrader/db/testing/database"
import { prediction, run } from "@ktrader/db/testing/samples"
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest"

import { saveAccount } from "../../app/api/settings/service"
import { DEFAULT_SETTINGS } from "../../lib/settings/values"
// An agent says why with every change. These tests are about what is saved, so one is given for them.
import { invokeWithWhy as invoke } from "../testing/invoke"
import { NOW, OWNER, type TestTools, testTools } from "../testing/tools"

import type { Asker } from "./invoke"

const HOUR = 3_600_000

let database: TestDatabase
let tools: TestTools
let asker: Asker
beforeAll(async () => {
  database = await openTestDatabase()
  await ensureSchema(database.db)
})
afterAll(() => database.close())
beforeEach(async () => {
  await startOver(database)
  tools = testTools(OWNER, () => Promise.resolve(database.db))
  asker = { viewer: OWNER, tools, via: "cli", conversation: null }
})

const ask = async (name: string, input: object) => {
  const answer = await invoke(name, input, asker)
  if (!answer.ok) throw new Error(answer.refusal.error)
  return answer.value.value as Record<string, unknown>
}

it("reads the orders of the run that was asked for, or says that it is not among the newest", async () => {
  const rule = findVersion("above-98@1")?.rule
  if (!rule) throw new Error("The catalog has no above-98@1.")
  const id = newRunId(false, NOW - HOUR)
  const sample = run({ id, plan: planFor(rule), startedTs: NOW - HOUR })
  await saveBotHistory(database.db, OWNER, { run: sample })
  for (const asked of [null, id])
    expect(
      await ask("bot_history", { bot: "paper", run: asked })
    ).toMatchObject({ orders: { run: id } })

  const older = newRunId(false, NOW - 9 * HOUR)
  expect(
    await invoke("bot_history", { bot: "paper", run: older }, asker)
  ).toMatchObject({
    ok: false,
    status: 404,
    refusal: { reason: "no_such_run" },
  })
})

it("reads the settings, and the defaults as they are", async () => {
  const { saved: none, defaults, note } = await ask("settings_read", {})
  expect(none).toEqual({})
  expect(defaults).toEqual({
    [FALSE_ALARMS_KEY]: DEFAULT_SETTINGS[FALSE_ALARMS_KEY],
    [TELLS_DOUBT_KEY]: DEFAULT_SETTINGS[TELLS_DOUBT_KEY],
  })
  expect(note).toContain("aims at one false alarm a year")
  await saveAccount(
    { ...tools, viewer: OWNER },
    { values: { watchTellsDoubt: true } }
  )
  expect((await ask("settings_read", {})).saved).toEqual({
    watchTellsDoubt: true,
  })
})

it("saves every setting of the account that it reads, and never one that a person could not", async () => {
  await ask("settings_save", {
    falseAlarms: "every_three_months",
    mailWhenInDoubt: true,
  })
  const { saved, defaults } = await ask("settings_read", {})
  expect(saved).toEqual({
    [FALSE_ALARMS_KEY]: "every_three_months",
    [TELLS_DOUBT_KEY]: true,
  })
  expect(Object.keys(defaults as object)).toEqual(Object.keys(saved as object))
  await ask("settings_save", { mailWhenInDoubt: false })
  expect((await ask("settings_read", {})).saved).toEqual({
    [FALSE_ALARMS_KEY]: "every_three_months",
    [TELLS_DOUBT_KEY]: false,
  })
  for (const wrong of [{ falseAlarms: "never" }, { bankrollDollars: 750 }])
    expect(await invoke("settings_save", wrong, asker)).toMatchObject({
      ok: false,
      status: 400,
    })
})

it("pages through the journal without leaving a prediction out", async () => {
  const times = Array.from({ length: 7 }, (_, at) => NOW - (at + 1) * 60_000)
  const none = { outcomes: [], tierResults: [], whaleOrders: [], news: [] }
  const written = times.map((ts) => prediction({ ts }))
  await insertMinute(database.db, { ...none, predictions: written }, NOW)
  const seen: unknown[] = []
  let before: unknown = null
  do {
    const page = await ask("journal_read", { show: "all", most: 3, before })
    expect(page.notShown).toBe(0)
    seen.push(...(page.predictions as { time: string }[]).map((p) => p.time))
    before = page.older
  } while (before !== null)
  expect(seen).toEqual(times.map((ts) => new Date(ts).toISOString()))
})
