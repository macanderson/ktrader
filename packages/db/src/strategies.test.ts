/**
 * Strategies, their versions and the experiments about them. What the database itself
 * refuses is in `lab-guards.test.ts`.
 */
import { contentHash } from "@ktrader/core/strategy/canonical"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { type Db, ensureSchema } from "./client"
import { registerExperiment } from "./experiments"
import {
  addStrategyVersion,
  linkExperimentStrategy,
  listExperimentStrategies,
  listStrategies,
  publishStrategyVersion,
  readStrategyRecord,
  registerStrategy,
  retireStrategy,
  withdrawStrategyVersion,
} from "./strategies"
import { customer } from "./testing/accounts"
import {
  openTestDatabase,
  startOver,
  type TestDatabase,
} from "./testing/database"
import {
  experimentWish,
  NOW,
  strategyWish,
  versionWish,
} from "./testing/samples"
import type { Viewer } from "./viewer"

const owner: Viewer = { userId: "owner", role: "owner" }
const { id } = strategyWish()
const FIRST = `${id}@1`

let test: TestDatabase
let db: Db
beforeAll(async () => {
  test = await openTestDatabase()
  db = test.db
  await ensureSchema(db)
})
afterAll(() => test.close())
beforeEach(async () => {
  await startOver(test)
  await registerStrategy(db, owner, strategyWish(), NOW)
})

const addVersion = (
  cooldown: number,
  changes: Parameters<typeof versionWish>[1] = {}
) => addStrategyVersion(db, owner, id, versionWish(cooldown, changes))

describe("registerStrategy", () => {
  it("adds a strategy without a version, once", async () => {
    const strategy = {
      ...strategyWish(),
      createdTs: NOW,
      retiredTs: null,
      retiredWhy: null,
    }
    expect(await readStrategyRecord(db, owner, id)).toEqual({
      ...strategy,
      versions: [],
      unreadable: [],
    })
    expect(await readStrategyRecord(db, owner, "none")).toBeNull()
    expect(
      await registerStrategy(db, owner, strategyWish({ name: "X" }), NOW + 1)
    ).toEqual({ registered: false, problem: "id_taken", strategy })
  })

  it("refuses an id that is not lower case with hyphens", async () => {
    for (const wrong of ["Above 98", "above@98", ""])
      expect(
        await registerStrategy(db, owner, strategyWish({ id: wrong }), NOW)
      ).toEqual({ registered: false, problem: "bad_id" })
  })

  it("names an experiment that is there as its origin", async () => {
    const wish = strategyWish({
      id: "another-strategy",
      originExperimentId: experimentWish().id,
    })
    expect(await registerStrategy(db, owner, wish, NOW)).toEqual({
      registered: false,
      problem: "no_experiment",
    })
    await registerExperiment(db, owner, experimentWish(), NOW)
    expect(await registerStrategy(db, owner, wish, NOW)).toMatchObject({
      registered: true,
      strategy: { originExperimentId: experimentWish().id },
    })
  })
})

describe("addStrategyVersion", () => {
  it("numbers the versions and keeps each body as it was sent, with its hash", async () => {
    const first = await addVersion(0)
    const second = await addVersion(30, { parentVersionId: FIRST })
    expect(first).toMatchObject({
      added: true,
      version: { id: FIRST, n: 1, publishedTs: null, withdrawnTs: null },
    })
    expect(second).toMatchObject({
      added: true,
      version: { id: `${id}@2`, n: 2, parentVersionId: FIRST },
    })
    const record = await readStrategyRecord(db, owner, id)
    if (record === null || typeof record === "string")
      throw new Error("no strategy")
    expect(record.versions).toEqual(
      [first, second].map((answer) =>
        typeof answer === "object" && answer.added ? answer.version : answer
      )
    )
    for (const { body, contentHash: hash, schemaVersion } of record.versions) {
      expect(contentHash(body)).toBe(hash)
      expect(body.schemaVersion).toBe(schemaVersion)
      expect(body).not.toHaveProperty("size")
    }
  })

  it("has each body once in an account, whatever the strategy", async () => {
    await addVersion(0)
    await registerStrategy(db, owner, strategyWish({ id: "other" }), NOW)
    for (const strategyId of [id, "other"])
      expect(
        await addStrategyVersion(db, owner, strategyId, versionWish(0))
      ).toMatchObject({
        added: false,
        problem: "same_body",
        version: { id: FIRST },
      })

    // Another account has its own.
    const two = customer(2)
    await test.postgres.exec(
      "insert into ktrader.accounts values ('account-2', 'Two', 'active', now())"
    )
    await registerStrategy(db, two, strategyWish(), NOW)
    expect(await addStrategyVersion(db, two, id, versionWish(0))).toMatchObject(
      { added: true }
    )
    const listed = await listStrategies(db, two)
    expect(listed).toMatchObject([{ id, versions: [{ id: FIRST }] }])
  })

  it("refuses a body that cannot be traded, and says which field is wrong", async () => {
    const { body } = versionWish(0)
    const problemsOf = async (input: unknown) => {
      const answer = await addVersion(0, { body: input })
      return typeof answer === "object" &&
        !answer.added &&
        answer.problem === "bad_body"
        ? answer.problems.map(({ field }) => field)
        : answer
    }
    expect(await problemsOf({ ...(body as object), size: 1 })).toEqual(["size"])
    expect(
      await problemsOf({ ...(body as object), contractTypeId: "test-1h" })
    ).toEqual(["contractTypeId"])
    expect(await readStrategyRecord(db, owner, id)).toMatchObject({
      versions: [],
    })
  })

  it("needs the strategy and the parent to be there", async () => {
    expect(await addStrategyVersion(db, owner, "none", versionWish(0))).toEqual(
      { added: false, problem: "no_strategy" }
    )
    expect(await addVersion(0, { parentVersionId: FIRST })).toEqual({
      added: false,
      problem: "no_parent",
    })
  })
})

it("one version that cannot be read is told apart, and every other one is listed", async () => {
  await addVersion(0)
  await registerStrategy(db, owner, strategyWish({ id: "other" }), NOW + 1)
  await test.postgres.exec(`
    insert into ktrader.strategy_versions (account_id, id, strategy_id, n, schema_version, content_hash, contract_type_id, min_engine_version, body, name, note, by)
    values ('owner', '${id}@2', '${id}', 2, 99, repeat('a', 64), 'test-15m', 1, '{"schemaVersion": 99, "contractTypeId": "test-15m"}', 'From later', '', 'tester')`)
  const unreadable = {
    id: `${id}@2`,
    name: "From later",
    problems: [{ field: "schemaVersion" }],
  }
  const whole = { id, versions: [{ id: FIRST }], unreadable: [unreadable] }
  expect(await listStrategies(db, owner)).toMatchObject([
    whole,
    { id: "other", versions: [], unreadable: [] },
  ])
  const record = await readStrategyRecord(db, owner, id)
  expect(record).toMatchObject(whole)
  expect(record).not.toHaveProperty("unreadable.0.body")
  // The next version goes on after it, and an experiment can name it.
  expect(await addVersion(30, { parentVersionId: `${id}@2` })).toMatchObject({
    added: true,
    version: { id: `${id}@3`, n: 3 },
  })
  await registerExperiment(db, owner, experimentWish(), NOW)
  expect(
    await linkExperimentStrategy(db, owner, {
      experimentId: experimentWish().id,
      versionId: `${id}@2`,
      role: "tests",
    })
  ).toMatchObject({ linked: true })
  // Publishing it fails, and sets no date.
  await expect(
    publishStrategyVersion(db, owner, `${id}@2`, NOW)
  ).rejects.toThrow("cannot be read")
  expect(await readStrategyRecord(db, owner, id)).toMatchObject({
    unreadable: [{ publishedTs: null }],
  })
})

describe("the dates of a version and of a strategy", () => {
  beforeEach(async () => {
    await addVersion(0)
  })

  it("are each set once: published, then withdrawn", async () => {
    const withdraw = (now: number) =>
      withdrawStrategyVersion(db, owner, FIRST, now)
    expect(await withdraw(NOW)).toMatchObject({ problem: "not_published" })
    expect(
      await publishStrategyVersion(db, owner, FIRST, NOW + 1)
    ).toMatchObject({ published: true, version: { publishedTs: NOW + 1 } })
    expect(
      await publishStrategyVersion(db, owner, FIRST, NOW + 2)
    ).toMatchObject({
      published: false,
      problem: "published_already",
      version: { publishedTs: NOW + 1 },
    })
    expect(await withdraw(NOW + 3)).toMatchObject({
      withdrawn: true,
      version: { publishedTs: NOW + 1, withdrawnTs: NOW + 3 },
    })
    expect(await withdraw(NOW + 4)).toMatchObject({
      problem: "withdrawn_already",
      version: { withdrawnTs: NOW + 3 },
    })
    for (const work of [publishStrategyVersion, withdrawStrategyVersion])
      expect(await work(db, owner, "none@1", NOW)).toMatchObject({
        problem: "no_version",
      })
  })

  it("retire a strategy once, with the reason, and leave its versions alone", async () => {
    expect(
      await retireStrategy(db, owner, id, "It lost.", NOW + 1)
    ).toMatchObject({
      retired: true,
      strategy: { retiredTs: NOW + 1, retiredWhy: "It lost." },
    })
    expect(
      await retireStrategy(db, owner, id, "Again.", NOW + 2)
    ).toMatchObject({
      problem: "retired_already",
      strategy: { retiredWhy: "It lost." },
    })
    expect(await retireStrategy(db, owner, "none", "x", NOW)).toEqual({
      retired: false,
      problem: "no_strategy",
    })
    expect(await listStrategies(db, owner)).toMatchObject([
      { id, retiredTs: NOW + 1, versions: [{ id: FIRST, withdrawnTs: null }] },
    ])
  })
})

describe("the experiments about a version", () => {
  const experimentId = experimentWish().id
  const link = { experimentId, versionId: FIRST, role: "tests" } as const
  beforeEach(async () => {
    await registerExperiment(db, owner, experimentWish(), NOW)
    await addVersion(0)
  })

  it("are linked once for each role, and found from both ends", async () => {
    const linked = { linked: true, link }
    expect(await linkExperimentStrategy(db, owner, link)).toEqual(linked)
    expect(await linkExperimentStrategy(db, owner, link)).toEqual(linked)
    const against = { ...link, role: "argues_against" } as const
    await linkExperimentStrategy(db, owner, against)
    for (const of of [{ experimentId }, { strategyId: id }])
      expect(await listExperimentStrategies(db, owner, of)).toEqual([
        against,
        link,
      ])
    // The id of one strategy can begin with that of another.
    expect(
      await listExperimentStrategies(db, owner, { strategyId: "sample" })
    ).toEqual([])
  })

  it("need both ends to be there", async () => {
    expect(
      await linkExperimentStrategy(db, owner, { ...link, versionId: "none@1" })
    ).toEqual({ linked: false, problem: "no_version" })
    expect(
      await linkExperimentStrategy(db, owner, { ...link, experimentId: "none" })
    ).toEqual({ linked: false, problem: "no_experiment" })
  })
})
