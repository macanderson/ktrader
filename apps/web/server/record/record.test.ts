/** The record only grows: no writer changes or removes a line, and a line that somebody else changed is found. */
import { type DocumentStore, memoryStore } from "@ktrader/db"
import { expect, it } from "vitest"

import {
  append,
  checkRecord,
  LINES_ON_A_PAGE,
  newestLines,
  noteHead,
} from "./record"

const FOLDER = "bot/owner/a-record/"
const said = (n: number) => ({
  kind: "change",
  id: `c${n}`,
  ts: n,
  what: `Change ${n}`,
})
const pageOf = (first: number) =>
  `${FOLDER}${String(first).padStart(9, "0")}.json`

type Stored = { lines: Record<string, unknown>[] }
const linesAt = async (store: DocumentStore, name: string) =>
  (
    JSON.parse(
      new TextDecoder().decode((await store.read(name))?.body)
    ) as Stored
  ).lines

async function filled(count: number): Promise<DocumentStore> {
  const store = memoryStore()
  for (let n = 1; n <= count; n++) await append(store, FOLDER, said(n))
  await noteHead(store, FOLDER)
  return store
}

it("numbers the lines, starts a new page when one is full, and is whole", async () => {
  const count = LINES_ON_A_PAGE + 2
  const store = await filled(count)
  expect(await linesAt(store, pageOf(1))).toHaveLength(LINES_ON_A_PAGE)
  expect(await linesAt(store, pageOf(LINES_ON_A_PAGE + 1))).toHaveLength(2)
  expect(await checkRecord(store, FOLDER)).toEqual({
    isWhole: true,
    lines: count,
    problem: null,
  })
  const newest = await newestLines(store, FOLDER, (lines) => lines.length >= 3)
  expect(newest.state === "ready" && newest.lines.slice(0, 3)).toMatchObject([
    { seq: count },
    { seq: count - 1 },
    { seq: count - 2 },
  ])
})

it("loses no line and stays whole when many are written at once, also over the end of a page", async () => {
  const store = await filled(LINES_ON_A_PAGE - 3)
  await Promise.all(
    Array.from({ length: 8 }, (_, at) =>
      append(store, FOLDER, said(1_000 + at))
    )
  )
  expect(await checkRecord(store, FOLDER)).toMatchObject({
    isWhole: true,
    lines: LINES_ON_A_PAGE + 5,
  })
})

it("writes a line once, however often it is sent, also when it filled a page", async () => {
  const store = await filled(LINES_ON_A_PAGE)
  await append(store, FOLDER, said(LINES_ON_A_PAGE))
  expect((await checkRecord(store, FOLDER)).lines).toBe(LINES_ON_A_PAGE)
})

it("writes a line once when its answer got lost and somebody else has begun the next page", async () => {
  const store = await filled(LINES_ON_A_PAGE - 1)
  let isFirst = true
  const lossy: DocumentStore = {
    ...store,
    async compareAndSwap(name, body, expected) {
      const saved = await store.compareAndSwap(name, body, expected)
      if (!isFirst) return saved
      isFirst = false
      await append(store, FOLDER, said(900))
      return null
    },
  }
  await append(lossy, FOLDER, said(LINES_ON_A_PAGE))
  expect(await checkRecord(store, FOLDER)).toMatchObject({
    isWhole: true,
    lines: LINES_ON_A_PAGE + 1,
  })
})

it.each<[string, (lines: Stored["lines"]) => Stored["lines"]]>([
  [
    "changed",
    (all) => all.map((one) => (one.seq === 2 ? { ...one, what: "Else" } : one)),
  ],
  ["taken out", (all) => all.filter(({ seq }) => seq !== 2)],
  [
    "put in",
    (all) => [...all.slice(0, 2), { ...all[1], id: "x" }, ...all.slice(2)],
  ],
  ["swapped", (all) => [all[1] ?? {}, all[0] ?? {}, ...all.slice(2)]],
  [
    "changed at the end",
    (all) => all.map((one) => (one.seq === 5 ? { ...one, what: "Else" } : one)),
  ],
  ["cut off at the end", (all) => all.slice(0, -1)],
])("finds a line that was %s", async (_, change) => {
  const store = await filled(5)
  const lines = change(await linesAt(store, pageOf(1)))
  await store.write(pageOf(1), JSON.stringify({ lines }))
  const { isWhole, problem } = await checkRecord(store, FOLDER)
  expect(isWhole).toBe(false)
  expect(problem).not.toBeNull()
})

it("finds a page that is gone or cannot be read, and writes nothing after one that cannot", async () => {
  const gone = await filled(LINES_ON_A_PAGE + 2)
  await gone.remove([pageOf(1)])
  expect((await checkRecord(gone, FOLDER)).isWhole).toBe(false)
  const last = await filled(LINES_ON_A_PAGE + 2)
  await last.remove([pageOf(LINES_ON_A_PAGE + 1)])
  expect((await checkRecord(last, FOLDER)).isWhole).toBe(false)
  const damaged = await filled(2)
  await damaged.write(pageOf(1), "not json")
  expect((await checkRecord(damaged, FOLDER)).isWhole).toBe(false)
  expect(await append(damaged, FOLDER, said(3))).toEqual({
    state: "damaged",
    name: pageOf(1),
  })
})

it("goes on after a line of a kind that only a newer app knows", async () => {
  const store = await filled(1)
  await append(store, FOLDER, { kind: "later", id: "x", ts: 2, more: [1] })
  await append(store, FOLDER, said(3))
  expect(await checkRecord(store, FOLDER)).toMatchObject({
    isWhole: true,
    lines: 3,
  })
})
