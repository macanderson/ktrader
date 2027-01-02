/** The old record in the registry. Every line of it here is made up. */
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest"

import { type Db, ensureSchema } from "./client"
import {
  findExperimentClash,
  listExperiments,
  NO_EXPERIMENT_REGISTRY,
  readExperiment,
  registerExperiment,
} from "./experiments"
import {
  importExperiments,
  type OldExperiment,
  type OldRecord,
  planImport,
} from "./experiments-import"
import { addTenant } from "./testing/accounts"
import { openTestDatabase, type TestDatabase } from "./testing/database"
import { experimentWish, NOW } from "./testing/samples"
import type { Viewer } from "./viewer"

const owner: Viewer = { userId: "owner", role: "owner" }
const other: Viewer = {
  userId: "other",
  role: "member",
  accountId: "other",
}
const FILE = "notes/old.md"

let test: TestDatabase
let db: Db
beforeAll(async () => {
  test = await openTestDatabase()
  db = test.db
  await ensureSchema(db)
  await addTenant(db, other)
})
afterAll(() => test.close())
beforeEach(() => test.postgres.exec("delete from ktrader.experiments"))

const old = (line: number, partOf?: string): OldExperiment => ({
  id: `old-${line}`,
  title: `Line ${line}`,
  question: "Does it pay?",
  hypothesis: "Does it pay?",
  subject: "sample-rule",
  variation: { line },
  data: { source: "the old record", from: null, to: null },
  status: "done",
  verdict: "fails",
  result: "It lost 1 cent.",
  luck: null,
  links: {},
  imported: {
    ...{ file: FILE, line, date: `2026-12-${20 + line}` },
    ...(partOf !== undefined && { partOf }),
  },
})
const bring = (record: Partial<OldRecord>, now = NOW) =>
  importExperiments(db, owner, { experiments: [], marks: [], ...record }, now)
const everyRow = async (): Promise<unknown[]> =>
  (await test.postgres.query("select * from ktrader.experiments order by id"))
    .rows
const problem = async (record: Partial<OldRecord>) => {
  const before = await everyRow()
  const answer = await bring(record)
  expect(await everyRow()).toEqual(before)
  if (answer === NO_EXPERIMENT_REGISTRY || answer.ok) return null
  return answer.problem
}

it("adds each line with its own day, its place and no one who registered it", async () => {
  const answer = await bring({ experiments: [old(1), old(2, "old-1")] })
  expect(answer).toMatchObject({ plan: { known: 0 } })
  expect(await readExperiment(db, owner, "old-2")).toMatchObject({
    ...old(2, "old-1"),
    createdTs: Date.UTC(2026, 11, 22),
    registeredBy: null,
  })
  // The newest day first, whenever it was brought in.
  const page = await listExperiments(db, owner)
  if (page === NO_EXPERIMENT_REGISTRY) throw new Error("no registry")
  expect(page.rows.map(({ id }) => id)).toEqual(["old-2", "old-1"])
  expect(await readExperiment(db, other, "old-1")).toBeNull()
})

it("touches the rows of one person only", async () => {
  await bring({ experiments: [old(1)] })
  const before = await readExperiment(db, owner, "old-1")
  const theirs = { experiments: [old(1), old(2, "old-1")], marks: [] }
  expect(await importExperiments(db, other, theirs, NOW + 1)).toMatchObject({
    plan: { added: [{ id: "old-1" }, { id: "old-2" }], known: 0 },
  })
  expect(await readExperiment(db, owner, "old-1")).toEqual(before)
  expect(await readExperiment(db, owner, "old-2")).toBeNull()
  // A study of another person is not there for this one.
  expect(await problem({ experiments: [old(3, "old-2")] })).toEqual({
    kind: "no_experiment",
    ids: ["old-2"],
  })
})

it("adds nothing the second time", async () => {
  const wish = { ...experimentWish(), subject: "marked-rule" }
  await bring({ experiments: [old(1)] })
  await registerExperiment(db, owner, wish, NOW)
  await test.postgres.exec(
    "update ktrader.experiments set registered_by = null"
  )
  const record = {
    experiments: [old(1), old(2)],
    marks: [{ id: wish.id, imported: old(3).imported }],
  }
  expect(await bring(record)).toMatchObject({
    plan: { added: [{ id: "old-2" }], marked: [{ id: wish.id }], known: 1 },
  })
  const before = await everyRow()
  expect(await bring(record, NOW + 1)).toMatchObject({
    plan: { added: [], marked: [], known: 3 },
  })
  expect(await everyRow()).toEqual(before)
  // The words of the one that was there stay, and it gets its day and its place.
  expect(await readExperiment(db, owner, wish.id)).toMatchObject({
    title: wish.title,
    status: "planned",
    imported: old(3).imported,
    createdTs: Date.UTC(2026, 11, 23),
  })
})

it("brings nothing in when one stands in the way, and names it", async () => {
  await registerExperiment(db, owner, experimentWish(), NOW)
  const { id } = experimentWish()
  const mark = { id, imported: old(3).imported }
  expect(await problem({ experiments: [old(1), { ...old(2), id }] })).toEqual({
    kind: "id_taken",
    ids: [id],
  })
  const { subject, variation, data } = experimentWish()
  const same = { ...old(2), subject, variation, data }
  expect(await problem({ experiments: [old(1), same] })).toEqual({
    kind: "tested_already",
    ids: ["old-2"],
  })
  // What was registered never turns into an old one.
  expect(await problem({ experiments: [old(1)], marks: [mark] })).toEqual({
    kind: "registered",
    ids: [id],
  })
  expect(await problem({ marks: [{ ...mark, id: "nobody" }] })).toEqual({
    kind: "no_experiment",
    ids: ["nobody"],
  })
  expect(await problem({ experiments: [old(1, "nobody")] })).toEqual({
    kind: "no_experiment",
    ids: ["nobody"],
  })
  expect(
    await problem({ experiments: [old(1), { ...old(1), id: "old-9" }] })
  ).toEqual({ kind: "twice", ids: ["old-9"] })
})

it("only looks when it plans", async () => {
  const record = { experiments: [old(1)], marks: [] }
  expect(await planImport(db, owner, record)).toMatchObject({ ok: true })
  expect(await everyRow()).toEqual([])
})

it("asks a new experiment to have seen the study, and not each of its lines", async () => {
  await bring({ experiments: [old(1), old(2, "old-1"), old(3, "old-1")] })
  const wish = { ...experimentWish(), subject: "sample-rule" }
  expect(await findExperimentClash(db, owner, wish)).toMatchObject({
    kind: "unseen",
    experiments: [{ id: "old-1" }],
  })
  expect(
    await findExperimentClash(db, owner, { ...wish, seen: ["old-1"] })
  ).toBeNull()
})
