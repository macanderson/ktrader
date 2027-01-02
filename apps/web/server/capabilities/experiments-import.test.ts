/** `experiment_import` as an agent gets it, and a repeat that was refused. Every experiment here is made up. */
import { ensureSchema } from "@ktrader/db/client"
import { MIGRATIONS } from "@ktrader/db/migrations"
import {
  openTestDatabase,
  type TestDatabase,
} from "@ktrader/db/testing/database"
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest"

import { OWNER, type TestTools, testTools } from "../testing/tools"

import { experimentsPage, experimentWith } from "./experiments-read"
import { type Asker, invoke } from "./invoke"
import { SEALED_RESULT } from "./sealed-experiments"

let test: TestDatabase
beforeAll(async () => {
  test = await openTestDatabase()
  await ensureSchema(test.db)
})
afterAll(() => test.close())

let tools: TestTools
let asker: Asker
beforeEach(async () => {
  await test.postgres.exec("delete from ktrader.experiments")
  tools = testTools(OWNER, () => Promise.resolve(test.db))
  asker = { viewer: OWNER, tools, via: "cli", conversation: null }
})

const ask = async (name: string, input: object) => {
  const answer = await invoke(name, input, asker)
  return answer.ok ? answer.value.value : answer.refusal
}
const old = (line: number, imported: object = {}) => ({
  id: `old-${line.toString()}`,
  title: "An old line",
  question: "Does it pay?",
  hypothesis: "Does it pay?",
  subject: "sample-rule",
  variation: { line },
  data: { source: "the old record", from: null, to: null },
  status: "done",
  verdict: "passes",
  result: "It made 1 cent.",
  luck: null,
  imported: { file: "notes/old.md", line, date: "2026-12-30", ...imported },
})

it("says how many it added, and how many were there", async () => {
  const experiments = [old(1), old(2, { partOf: "old-1" })]
  expect(await ask("experiment_import", { experiments })).toMatchObject({
    done: "Brought in the old record: 2 added, 0 marked, 0 there already.",
  })
  expect(await ask("experiment_import", { experiments })).toMatchObject({
    done: "Brought in the old record: 0 added, 0 marked, 2 there already.",
  })
  expect(await ask("experiments_list", {})).toMatchObject({
    experiments: [
      { id: "old-2", by: null, imported: { line: 2, partOf: "old-1" } },
      { id: "old-1", registered: "2026-12-30T00:00:00.000Z" },
    ],
  })
  expect(await ask("experiment_read", { id: "old-1" })).toMatchObject({
    lines: 1,
  })
  expect(await ask("experiments_list", { partOf: "old-1" })).toMatchObject({
    experiments: [{ id: "old-2" }],
  })
})

it("takes nothing from after the old record, and nothing that is done without a result", async () => {
  for (const [wrong, says] of [
    [old(1, { date: "2027-01-02" }), /ends on 2027-01-01/],
    [{ ...old(1), result: null }, /needs a verdict and a result/],
  ] as const)
    expect(
      await ask("experiment_import", { experiments: [wrong] })
    ).toMatchObject({ reason: "bad_input", error: expect.stringMatching(says) })
  expect(
    await ask("experiment_import", {
      experiments: [old(1, { partOf: "nobody" })],
    })
  ).toMatchObject({
    reason: "no_experiment",
    error: "There is no such experiment: nobody. Nothing was brought in.",
  })
})

it("keeps a result from the sealed weeks from an agent, and shows it to the owner", async () => {
  await ask("experiment_import", {
    experiments: [old(1, { fromSealedWeeks: true })],
  })
  expect(await ask("experiment_read", { id: "old-1" })).toMatchObject({
    result: SEALED_RESULT,
    verdict: null,
    percentADay: null,
    followed: null,
  })
  expect(
    await experimentWith("old-1", { viewer: OWNER, tools, caller: "person" })
  ).toMatchObject({ value: { result: "It made 1 cent.", verdict: "passes" } })
})

it("notes who asked for a test again, beside the one that was there", async () => {
  const { imported: _, status: __, verdict: ___, ...rest } = old(1)
  const { result: ____, luck: _____, ...wish } = rest
  await ask("experiment_register", wish)
  expect(
    await ask("experiment_register", { ...wish, id: "again", title: "Again" })
  ).toMatchObject({ reason: "tested_already" })
  const cli = "the owner or another agent, with the command line"
  expect(await ask("experiment_read", { id: "old-1" })).toMatchObject({
    by: cli,
    repeats: [{ by: cli, id: "again", title: "Again" }],
  })
  expect(await ask("experiments_list", { repeated: true })).toMatchObject({
    experiments: [{ id: "old-1", repeats: 1 }],
  })
})

it("keeps the growth of a result and what followed from it", async () => {
  const {
    imported: _,
    status: __,
    verdict,
    result,
    luck: ___,
    ...wish
  } = old(1)
  await ask("experiment_register", wish)
  const told = {
    percentADay: 0.4,
    followed: { kind: "candidate", what: "sample-late" },
  }
  await ask("experiment_record_result", {
    ...{ id: wish.id, status: "done", verdict, result },
    ...told,
  })
  expect(await ask("experiments_list", {})).toMatchObject({
    experiments: [told],
  })
})

it("works the same before migration 0017, which brings the plans", async () => {
  const earlier = await openTestDatabase()
  try {
    const at = MIGRATIONS.findIndex(({ tag }) => tag === "0017_lab_store")
    expect(at).toBeGreaterThan(0)
    await ensureSchema(earlier.db, MIGRATIONS.slice(0, at))
    tools = testTools(OWNER, () => Promise.resolve(earlier.db))
    asker = { ...asker, tools }
    const experiments = [old(1), old(2, { partOf: "old-1" })]
    expect(await ask("experiment_import", { experiments })).toMatchObject({
      done: "Brought in the old record: 2 added, 0 marked, 0 there already.",
    })
    const context = { viewer: OWNER, tools, caller: "person" } as const
    expect(await experimentWith("old-1", context)).toMatchObject({
      value: { lines: 1, result: "It made 1 cent.", mechanism: null },
    })
    // Last, because its statements succeed. One that is refused, such as on the readings that are
    // not there yet, still has an end to come, and closing the database before that throws.
    expect(await experimentsPage({}, context)).toMatchObject({
      value: {
        subjects: [{ subject: "sample-rule", experiments: 2 }],
        experiments: [{ id: "old-2" }, { id: "old-1" }],
      },
    })
  } finally {
    await earlier.close()
  }
})
