/**
 * The rule gets a new field that is required, and the record from before is still read.
 * The version with that field is made up: see `strategy/testing` in core.
 */
import type * as Schema from "@ktrader/core/rules/schema"
import { parseRule } from "@ktrader/core/rules/schema"
import type { NextRule } from "@ktrader/core/strategy/testing"
import { addPatience } from "@ktrader/core/strategy/testing"
import { UPGRADES } from "@ktrader/core/strategy/upgrade"
import type { Viewer } from "@ktrader/db"
import { memoryStore } from "@ktrader/db"
import { afterAll, beforeAll, expect, it, vi } from "vitest"

import type { RunView } from "../api"
import { readRecord, recordName, recordStart } from "./record"
import { STORED_RECORD } from "./testing"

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
beforeAll(() => {
  steps[1] = addPatience
})
afterAll(() => {
  delete steps[1]
})

const owner: Viewer = { userId: "owner", role: "owner" }

it("reads a record from before the new field, and writes its runs back as they were", async () => {
  const store = memoryStore()
  const name = recordName(owner, "windows")
  await store.write(name, STORED_RECORD)
  const { runs } = JSON.parse(STORED_RECORD) as { runs: RunView[] }
  const [first] = runs
  if (!first) throw new Error("The record is empty.")
  expect(parseRule(first.rule).ok).toBe(false)

  const upgraded = runs.map((run) => ({
    ...run,
    rule: { ...run.rule, patience: 0 },
  }))
  expect(await readRecord(store, owner, "windows")).toEqual({ runs: upgraded })

  const rule: NextRule = { ...first.rule, patience: 7 }
  const added: RunView = { ...first, id: "run-3", rule, end: null }
  expect(await recordStart(store, owner, "windows", added)).toEqual({
    tried: 3,
  })
  const after = JSON.parse(
    new TextDecoder().decode((await store.read(name))?.body)
  ) as { runs: unknown[] }
  expect(JSON.stringify(after.runs.slice(0, 2))).toBe(JSON.stringify(runs))
  // The new run keeps the new field: its rule is not taken for an old one.
  expect(await readRecord(store, owner, "windows")).toEqual({
    runs: [...upgraded, added],
  })
})
