/** What a program reads of the journal, of a bot's runs and of the settings, from a real database. */
import { planFor } from "@ktrader/core"
import { newRunId } from "@ktrader/core/bots/run-id"
import { findVersion } from "@ktrader/core/strategy/catalog"
import { DOLLAR } from "@ktrader/core/units"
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
import { NOW, OWNER, type TestTools, testTools } from "../testing/tools"

import { type Asker, invoke } from "./invoke"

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

it("reads the settings in dollars and percent, and the defaults as they are", async () => {
  const { saved: none, note } = await ask("settings_read", {})
  expect(none).toEqual({})
  expect(DEFAULT_SETTINGS).toMatchObject({
    ...{ bankroll: 100 * DOLLAR, risk: 5_000, maxTrade: 0 },
  })
  expect(note).toContain(
    "a bankroll of $100, 50% of the Kelly stake, and no cap on a trade"
  )
  expect(note).toContain("aims at one false alarm a year")

  const save = (values: object) =>
    saveAccount({ ...tools, viewer: OWNER }, { values })
  await save({ bankroll: 500 * DOLLAR, risk: 2_500, maxTrade: 25 * DOLLAR })
  expect((await ask("settings_read", {})).saved).toEqual({
    ...{ bankrollDollars: 500, kellySharePercent: 25, maxTradeDollars: 25 },
  })
  await save({ risk: "standard", maxTrade: 0 })
  expect((await ask("settings_read", {})).saved).toEqual({
    ...{ bankrollDollars: 500, kellySharePercent: 10, maxTradeDollars: null },
  })
})

it("saves the size and the largest trade as the settings page does", async () => {
  await ask("settings_save", {
    ...{ bankrollDollars: 500, kellySharePercent: 12.5, maxTradeDollars: 25.5 },
  })
  expect((await ask("settings_read", {})).saved).toEqual({
    ...{ bankrollDollars: 500, kellySharePercent: 12.5, maxTradeDollars: 25.5 },
  })
  // Any share above nothing, and null takes the cap away.
  await ask("settings_save", { kellySharePercent: 250, maxTradeDollars: null })
  expect((await ask("settings_read", {})).saved).toEqual({
    ...{ bankrollDollars: 500, kellySharePercent: 250, maxTradeDollars: null },
  })
})

it("refuses what the settings page refuses: more than 2 digits after the point", async () => {
  for (const given of [
    { bankrollDollars: 100.000_000_4 },
    { kellySharePercent: 12.345 },
    { kellySharePercent: 0.014 },
    { maxTradeDollars: 1.005 },
    { maxTradeDollars: 25.000_000_1 },
  ])
    expect(await invoke("settings_save", given, asker)).toEqual({
      ...{ ok: false, status: 400 },
      refusal: {
        reason: "bad_input",
        error: expect.stringContaining(
          "Enter at most 2 digits after the point."
        ) as string,
      },
    })
  expect((await ask("settings_read", {})).saved).toEqual({})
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
