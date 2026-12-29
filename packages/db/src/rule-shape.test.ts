/**
 * The rule gets a new field that is required, and everything that was saved before is
 * still read. The version with that field is made up: see `strategy/testing` in core.
 */
import type { Rule } from "@ktrader/core"
import type * as Schema from "@ktrader/core/rules/schema"
import { parseRule } from "@ktrader/core/rules/schema"
import type { NextRule } from "@ktrader/core/strategy/testing"
import { addPatience } from "@ktrader/core/strategy/testing"
import { UPGRADES } from "@ktrader/core/strategy/upgrade"
import { eq } from "drizzle-orm"
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest"

import { memoryStore } from "./blob"
import { disarmBot, readBotControl, setBotPlan } from "./bot"
import { readBotState, replaceBotState } from "./bot-state"
import { ensureSchema } from "./client"
import { findLockedTrial, listRules, listTrials, saveRule } from "./personal"
import { savedRules, trials, users } from "./schema"
import { openTestDatabase, type TestDatabase } from "./testing/database"
import { NOW, RULE, trial } from "./testing/samples"
import { STORED_CONTROL, STORED_RULE, STORED_STATE } from "./testing/stored"
import type { Viewer } from "./viewer"

vi.mock("@ktrader/core/strategy/body", async (original) => {
  const { NEXT_VERSION } = await import("@ktrader/core/strategy/testing")
  return { ...(await original<object>()), SCHEMA_VERSION: NEXT_VERSION }
})
vi.mock("@ktrader/core/rules/schema", async (original) => {
  const { parseNextRule } = await import("@ktrader/core/strategy/testing")
  const actual = await original<typeof Schema>()
  return { ...actual, parseRule: parseNextRule(actual.parseRule) }
})

const steps = UPGRADES as Record<number, typeof addPatience>
beforeEach(() => {
  steps[1] = addPatience
})
afterEach(() => {
  delete steps[1]
})

const owner: Viewer = { userId: "owner", role: "owner" }
const CONTROL = "bot/owner/control.json"
const STATE = "bot/owner/state.json"
const next: NextRule = { ...RULE, patience: 7 }

const json = (text: string): Record<string, unknown> =>
  JSON.parse(text) as Record<string, unknown>
const textOf = (found: { body: Uint8Array } | null): string =>
  new TextDecoder().decode(found?.body)

it("has a rule that today's documents do not fit any more", () => {
  expect(parseRule(json(STORED_RULE.rule)).ok).toBe(false)
  expect(parseRule(next).ok).toBe(true)
})

describe("the bot's control document", () => {
  it("is read from before the new field, and its plan stays as it was stored", async () => {
    const store = memoryStore()
    await store.write(CONTROL, STORED_CONTROL)
    const { control, problem } = await readBotControl(store, owner)
    expect(problem).toBe(null)
    const stored = json(STORED_CONTROL)
    const plan = stored.plan as { rule: Rule }
    expect(control).toEqual({
      ...stored,
      plan: { ...plan, rule: { ...plan.rule, patience: 0 } },
    })

    await disarmBot(store, owner, NOW)
    const after = json(textOf(await store.read(CONTROL)))
    expect(after.armedUntil).toBe(0)
    expect(JSON.stringify(after.plan)).toBe(JSON.stringify(plan))
  })

  it("keeps the new field of a new rule", async () => {
    const store = memoryStore()
    const plan = {
      kind: "rule" as const,
      rule: next,
      counted: false,
      checksum: null,
    }
    await setBotPlan(store, owner, NOW, {
      mode: "paper",
      plan,
      flattenOnStop: false,
    })
    expect((await readBotControl(store, owner)).control.plan).toEqual(plan)
  })

  it("still means off when its rule is broken", async () => {
    const store = memoryStore()
    const stored = json(STORED_CONTROL)
    const plan = stored.plan as { rule: Rule }
    for (const changes of [{ later: 1 }, { maxEntries: 0 }, { exit: null }]) {
      const rule = { ...plan.rule, ...changes }
      await store.write(
        CONTROL,
        JSON.stringify({ ...stored, plan: { ...plan, rule } })
      )
      const { control, problem } = await readBotControl(store, owner)
      expect(problem).toBe("damaged")
      expect(control.enabled).toBe(false)
    }
  })
})

describe("the bot's state", () => {
  it("is read from before the new field, and saved again letter by letter", async () => {
    const store = memoryStore()
    await store.write(STATE, STORED_STATE)
    const { saved, etag, problem } = await readBotState(store, owner)
    expect(problem).toBe(null)
    if (!saved) throw new Error("The state is empty.")
    const stored = json(STORED_STATE)
    const run = stored.run as { rule: Rule }
    expect(saved).toEqual({
      ...stored,
      run: { ...run, rule: { ...run.rule, patience: 0 } },
    })

    await replaceBotState(store, owner, saved, etag)
    expect(textOf(await store.read(STATE))).toBe(STORED_STATE)
  })

  it("keeps the new field of a new rule", async () => {
    const store = memoryStore()
    await store.write(STATE, STORED_STATE)
    const { saved, etag } = await readBotState(store, owner)
    if (!saved?.run) throw new Error("There is no run.")
    const changed = { ...saved, run: { ...saved.run, rule: next } }
    await replaceBotState(store, owner, changed, etag)
    expect((await readBotState(store, owner)).saved).toEqual(changed)
  })
})

describe("the rules in the database", () => {
  let test: TestDatabase
  beforeAll(async () => {
    test = await openTestDatabase()
    await ensureSchema(test.db)
  })
  afterAll(() => test.close())

  const stored = json(STORED_RULE.rule)
  const upgraded = { ...stored, patience: 0 }
  const { ruleHash } = STORED_RULE

  it("are listed from before the new field, and stay as they were stored", async () => {
    const { db } = test
    const { userId, role } = owner
    const row = { userId, rule: stored as never, ruleHash }
    // The migrations already make a row for the owner.
    await db.insert(users).values({ id: userId, role }).onConflictDoNothing()
    await db.insert(savedRules).values({
      ...row,
      id: "old",
      name: "Name",
      createdTs: NOW,
      updatedTs: NOW,
    })
    const look = { ...trial(), locked: true }
    await db.insert(trials).values({ ...look, ...row })

    expect(await listRules(db, owner)).toEqual([
      {
        id: "old",
        name: "Name",
        rule: upgraded,
        ruleHash,
        createdTs: NOW,
        updatedTs: NOW,
        committedTs: null,
      },
    ])
    // The trials are compared with the saved rules, so they need the same shape.
    expect((await listTrials(db, owner)).rows[0]?.rule).toEqual(upgraded)
    expect(
      (await findLockedTrial(db, owner, look.datasetId, ruleHash))?.rule
    ).toEqual(upgraded)
    const [kept] = await db
      .select({ rule: savedRules.rule, ruleHash: savedRules.ruleHash })
      .from(savedRules)
      .where(eq(savedRules.id, "old"))
    expect(kept).toEqual({ rule: stored, ruleHash })
  })

  it("keep the new field of a new rule", async () => {
    const { db } = test
    await saveRule(db, owner, { id: "new", name: "New", rule: next }, NOW + 1)
    const rules = await listRules(db, owner)
    expect(rules.find(({ id }) => id === "new")?.rule).toEqual(next)
  })
})
