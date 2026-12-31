import { DOLLAR } from "@ktrader/core/units"
import {
  FALSE_ALARMS_KEY,
  TELLS_DOUBT_KEY,
} from "@ktrader/core/watch/false-alarms"
import type { Viewer } from "@ktrader/db"
import { memoryStore, readSettings, saveSetting } from "@ktrader/db"
import { ensureSchema } from "@ktrader/db/client"
import { openTestDatabase } from "@ktrader/db/testing/database"
import type { TestDatabase } from "@ktrader/db/testing/database"
import { watchStateDocument } from "@ktrader/live/watch-state"
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest"

import { readAccount, saveAccount } from "./service"
import type { SettingsTools } from "./service"

const NOW = Date.UTC(2026, 11, 28, 15)
const owner: Viewer = { userId: "owner", role: "owner" }
const member: Viewer = { userId: "member", role: "member" }

let test: TestDatabase
beforeAll(async () => {
  test = await openTestDatabase()
  await ensureSchema(test.db)
})
afterAll(() => test.close())
beforeEach(() => test.postgres.exec("delete from ktrader.users"))

const tools = (over: Partial<SettingsTools> = {}): SettingsTools => ({
  viewer: owner,
  store: memoryStore(),
  openDb: () => Promise.resolve(test.db),
  now: () => NOW,
  ...over,
})
const save = (values: unknown, over?: Partial<SettingsTools>) =>
  saveAccount(tools(over), { values })

it("holds nothing at first, and afterwards what was saved", async () => {
  expect(await readAccount(tools())).toEqual({
    ok: true,
    value: { account: "owner", storage: "account", values: {}, locked: [] },
  })
  const values = { bankroll: 2_500 * DOLLAR, risk: 500 }
  const answer = {
    ok: true,
    value: { account: "owner", storage: "account", values, locked: [] },
  }
  expect(await save(values)).toEqual(answer)
  expect(await readAccount(tools())).toEqual(answer)
})

it("changes only what it is asked to", async () => {
  await save({ bankroll: 2_500 * DOLLAR, risk: 500 })
  await save({ bankroll: 100 * DOLLAR })
  expect(await readSettings(test.db, owner)).toEqual({
    bankroll: 100 * DOLLAR,
    risk: 500,
  })
})

it("saves a size from an older page the way it is held today", async () => {
  await save({ risk: "careful" })
  expect(await readSettings(test.db, owner)).toEqual({ risk: 500 })
})

it("saves more than the whole Kelly stake, which is the owner's choice", async () => {
  expect(await save({ risk: 25_000 })).toMatchObject({ ok: true })
  expect(await readSettings(test.db, owner)).toEqual({ risk: 25_000 })
  expect(await readAccount(tools())).toMatchObject({
    value: { values: { risk: 25_000 } },
  })
})

it("reads a size that was saved before it was a percentage", async () => {
  await saveSetting(test.db, owner, "risk", "standard", NOW)
  expect(await readAccount(tools())).toMatchObject({
    value: { values: { risk: 1_000 } },
  })
})

it.each([
  ["nothing", {}],
  ["no object", "bankroll"],
  ["an unknown name", { theme: "dark" }],
  ["a field that holds no value", { "most-at-risk": 1 }],
  ["what stays in the browser", { sound: true }],
  ["too little money", { bankroll: 0 }],
  ["part of a cent", { bankroll: DOLLAR + 1 }],
  ["money as text", { bankroll: "1000" }],
  ["an unknown size", { risk: "bold" }],
  ["no share of the Kelly stake at all", { risk: 0 }],
  ["one good and one bad", { risk: 500, bankroll: -1 }],
])("refuses %s and writes nothing", async (_, values) => {
  expect(await save(values)).toMatchObject({
    ok: false,
    status: 400,
    refusal: { reason: "bad_request" },
  })
  expect(await readSettings(test.db, owner)).toEqual({})
})

it("refuses what the plan does not include, before the database is opened", async () => {
  const openDb = () => Promise.reject(new Error("not to be opened"))
  const warned = vi.spyOn(console, "warn").mockReturnValue()
  expect(
    await save({ bankroll: 2_500 * DOLLAR }, { viewer: member, openDb })
  ).toEqual({
    ok: false,
    status: 403,
    refusal: {
      reason: "not_allowed",
      error: "Your plan does not include Bankroll.",
    },
  })
  expect(warned.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual([
    expect.objectContaining({
      event: "request_refused",
      reason: "not_allowed",
      account: member.userId,
    }),
  ])
  warned.mockRestore()
})

it("names what is locked and leaves its saved value out", async () => {
  await saveSetting(test.db, member, "bankroll", 2_500 * DOLLAR, NOW)
  const read = await readAccount(tools({ viewer: member }))
  if (!read.ok) throw new Error(read.refusal.error)
  expect(read.value.values).toEqual({})
  expect(read.value.locked).toContain("bankroll")
})

it("leaves out what is saved but no longer valid, or belongs to something else", async () => {
  await saveSetting(test.db, owner, "bankroll", "a lot", NOW)
  await saveSetting(test.db, owner, "sound", true, NOW)
  await saveSetting(test.db, owner, "something", 1, NOW)
  expect(await readAccount(tools())).toEqual({
    ok: true,
    value: { account: "owner", storage: "account", values: {}, locked: [] },
  })
})

it("says when there is no database, and takes no change", async () => {
  const openDb = () => Promise.resolve(null)
  expect(await readAccount(tools({ openDb }))).toEqual({
    ok: true,
    value: { account: "owner", storage: "none", values: {}, locked: [] },
  })
  expect(await save({ risk: 500 }, { openDb })).toMatchObject({
    ok: false,
    status: 503,
    refusal: { reason: "no_database" },
  })
})

it("refuses a change from a page that was loaded for somebody else", async () => {
  const values = { risk: 500 }
  expect(
    await saveAccount(tools(), { account: "member", values })
  ).toMatchObject({
    ok: false,
    status: 409,
    refusal: { reason: "other_account" },
  })
  expect(await readSettings(test.db, owner)).toEqual({})
  expect(
    await saveAccount(tools(), { account: "owner", values })
  ).toMatchObject({ ok: true, value: { account: "owner", values } })
})

it("has the watch go by a new choice at once, with the one that it leaves alone", async () => {
  const store = memoryStore()
  await save({ [TELLS_DOUBT_KEY]: true }, { store })
  await save({ [FALSE_ALARMS_KEY]: "monthly" }, { store })
  expect((await watchStateDocument.load(store)).value).toMatchObject({
    falseAlarmsAYear: 12,
    tellsDoubt: true,
  })
  const other = memoryStore()
  await save({ risk: 500 }, { store: other })
  expect((await watchStateDocument.load(other)).etag).toBeNull()
})

it("saves a choice for the watch also while file storage is away", async () => {
  const store = {
    ...memoryStore(),
    read: () => Promise.reject(new Error("The store is away.")),
  }
  const values = { [FALSE_ALARMS_KEY]: "monthly" }
  expect(await save(values, { store })).toMatchObject({
    ok: true,
    value: { values },
  })
  expect(await readSettings(test.db, owner)).toEqual(values)
})
