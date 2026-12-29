/** What was saved before still has to be readable, and it stays as it is. */
import { ruleHash } from "@ktrader/core/rules/schema"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { memoryStore } from "./blob"
import { disarmBot, readBotControl } from "./bot"
import { readBotState, replaceBotState } from "./bot-state"
import { ensureSchema } from "./client"
import { listRules, listTrials } from "./personal"
import { savedRules, trials, users } from "./schema"
import { openTestDatabase, type TestDatabase } from "./testing/database"
import { NOW, trial } from "./testing/samples"
import { STORED_CONTROL, STORED_RULE, STORED_STATE } from "./testing/stored"
import type { Viewer } from "./viewer"

const owner: Viewer = { userId: "owner", role: "owner" }
const CONTROL = "bot/owner/control.json"
const STATE = "bot/owner/state.json"

describe("a document from storage", () => {
  it("is read by the bot's control", async () => {
    const store = memoryStore()
    await store.write(CONTROL, STORED_CONTROL)
    expect(await readBotControl(store, owner)).toEqual({
      control: JSON.parse(STORED_CONTROL) as unknown,
      problem: null,
    })
    await disarmBot(store, owner, NOW)
    const after = await store.read(CONTROL)
    const planOf = (text: string): string =>
      JSON.stringify((JSON.parse(text) as { plan: unknown }).plan)
    expect(planOf(new TextDecoder().decode(after?.body))).toBe(
      planOf(STORED_CONTROL)
    )
  })

  it("is read by the bot's state, and saved again letter by letter", async () => {
    const store = memoryStore()
    await store.write(STATE, STORED_STATE)
    const { saved, etag, problem } = await readBotState(store, owner)
    expect(problem).toBe(null)
    if (!saved) throw new Error("The state is empty.")
    expect(saved).toEqual(JSON.parse(STORED_STATE))
    await replaceBotState(store, owner, saved, etag)
    const after = await store.read(STATE)
    expect(new TextDecoder().decode(after?.body)).toBe(STORED_STATE)
  })
})

describe("a rule from the database", () => {
  let test: TestDatabase
  beforeAll(async () => {
    test = await openTestDatabase()
    await ensureSchema(test.db)
    const { userId, role } = owner
    const row = {
      userId,
      rule: JSON.parse(STORED_RULE.rule) as never,
      ruleHash: STORED_RULE.ruleHash,
    }
    // The migrations already make a row for the owner.
    await test.db
      .insert(users)
      .values({ id: userId, role })
      .onConflictDoNothing()
    await test.db.insert(savedRules).values({
      ...row,
      id: "a",
      name: "Name",
      createdTs: NOW,
      updatedTs: NOW,
    })
    await test.db.insert(trials).values({ ...trial(), ...row })
  })
  afterAll(() => test.close())

  it("is listed as it was saved, with its hash", async () => {
    const stored: unknown = JSON.parse(STORED_RULE.rule)
    const [rule] = await listRules(test.db, owner)
    expect(rule?.rule).toEqual(stored)
    expect(rule?.ruleHash).toBe(STORED_RULE.ruleHash)
    expect(rule && ruleHash(rule.rule)).toBe(STORED_RULE.ruleHash)
    const { rows } = await listTrials(test.db, owner)
    expect(rows[0]?.rule).toEqual(stored)
  })
})
