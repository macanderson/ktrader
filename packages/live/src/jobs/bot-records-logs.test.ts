/** When a bot's signal log ends and a new one begins at line 1, the lake gets the lines of both, each once. */
import { zstdDecompressSync } from "node:zlib"

import type { SignalLine } from "@ktrader/core"
import {
  appendSignals,
  chainSignal,
  deleteWholeRun,
  type DocumentStore,
  NO_SIGNALS,
  saveBotHistory,
} from "@ktrader/db"
import { ensureSchema } from "@ktrader/db/client"
import {
  openTestDatabase,
  type TestDatabase,
} from "@ktrader/db/testing/database"
import { run } from "@ktrader/db/testing/samples"
import { afterAll, beforeAll, expect, it } from "vitest"

import { systemClock } from "../clock"
import { addSignals, OWNER, windowTicker } from "../testing/bot-log"
import { botRecordsFile, runBotRecords } from "./bot-records"
import { blobLike } from "./testing/market"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const FIRST = Date.UTC(2027, 0, 1, 10)
const LOG = "bot/owner/signals/"
const LINE_ONE = `${LOG}0000000001.jsonl`

let test: TestDatabase
beforeAll(async () => {
  test = await openTestDatabase()
  await ensureSchema(test.db)
})
afterAll(() => test.close())

const copy = async (store: DocumentStore, now: number) => {
  const { did } = await runBotRecords({
    ...{ store, viewer: OWNER, deadline: now + HOUR },
    clock: { ...systemClock, now: () => now },
    openDb: () => Promise.resolve(test.db),
  })
  expect(did.problem).toBeNull()
  return did
}

/** Three lines for each run: a signal, its fill and the end of its order, `minutes` after ten. */
const bought = (
  store: DocumentStore,
  minutes: number,
  ...runs: readonly string[]
) => {
  const closeTs = FIRST + (minutes + 5) * MINUTE
  const ticker = windowTicker("KXETH15M", closeTs)
  return addSignals(
    store,
    runs.map((runId) => ({ runId, closeTs, ticker }))
  )
}

interface Line {
  type: string
  run: string
  ticker: string
  seq: number
}

/** The lines of signal logs in the files of these hours after ten, in order. */
async function copied(store: DocumentStore, ...hours: readonly number[]) {
  const lines: Line[] = []
  for (const hour of hours) {
    const found = await store.read(botRecordsFile(FIRST + hour * HOUR))
    for (const line of found
      ? zstdDecompressSync(found.body).toString().split("\n")
      : [])
      if (line !== "")
        lines.push(JSON.parse(line.slice(line.indexOf("\t") + 1)) as Line)
  }
  return lines
    .filter(({ type }) => type === "signal_log")
    .map(({ run, seq }) => `${run} ${seq}`)
}
const threeOf = (runId: string, from: number) =>
  [0, 1, 2].map((more) => `${runId} ${from + more}`)

/** What the bot does with its old log: `putSignalsAside` in `apps/bot/src/signal-chain.ts`. */
async function putAside(
  store: DocumentStore,
  ts: number,
  files = Number.MAX_SAFE_INTEGER
) {
  const { documents } = await store.list(LOG)
  for (const { name } of documents.slice(0, files)) {
    const body = (await store.read(name))?.body ?? ""
    await store.write(name.replace(LOG, `bot/owner/signals-${ts}/`), body)
    await store.remove([name])
  }
}

it("copies a new log from its line 1 on when the old one is gone", async () => {
  const store = blobLike()
  await bought(store, 20, "old-1", "old-2")
  expect((await copy(store, FIRST + 5 * HOUR)).newLogs).toEqual([])
  await store.remove([LINE_ONE])
  // Nothing new has begun yet.
  expect((await copy(store, FIRST + 6 * HOUR)).newLogs).toEqual([])
  await bought(store, 6 * 60 + 10, "new-1")
  const did = await copy(store, FIRST + 7 * HOUR)
  expect(did.newLogs).toEqual([{ bot: "paper", old: null }])
  await bought(store, 7 * 60 + 10, "new-2", "new-3")
  expect((await copy(store, FIRST + 8 * HOUR)).newLogs).toEqual([])
  expect(await copied(store, 0)).toEqual([
    ...threeOf("old-1", 1),
    ...threeOf("old-2", 4),
  ])
  expect(await copied(store, 1, 2, 3, 4, 5, 6, 7)).toEqual([
    ...threeOf("new-1", 1),
    ...threeOf("new-2", 4),
    ...threeOf("new-3", 7),
  ])
})

it("keeps the lines of a log that is gone in an hour that it writes again", async () => {
  const store = blobLike()
  await bought(store, 20, "old-3", "old-4")
  await copy(store, FIRST + 80 * MINUTE)
  await store.remove([LINE_ONE])
  await bought(store, 40, "new-4")
  const all = [
    ...threeOf("old-3", 1),
    ...threeOf("old-4", 4),
    ...threeOf("new-4", 1),
  ]
  const did = await copy(store, FIRST + 90 * MINUTE)
  expect(did).toMatchObject({ written: ["2027-01-01T10"], lines: 9 })
  expect(await copied(store, 0)).toEqual(all)
  // Nothing changed, so nothing is written.
  expect((await copy(store, FIRST + 95 * MINUTE)).written).toEqual([])
  // A deleted run does not come back with them.
  await saveBotHistory(test.db, OWNER, {
    run: run({
      ...{ id: "old-3", mode: "paper" },
      ...{ startedTs: FIRST, endedTs: FIRST + HOUR },
    }),
    ...{ orders: [], fills: [], equity: [] },
  })
  await deleteWholeRun(test.db, OWNER, "old-3")
  await copy(store, FIRST + 100 * MINUTE)
  expect(await copied(store, 0)).toEqual(all.slice(3))
  // Nor does a new start lose what only the file has.
  await store.remove(["lake/bots.json"])
  await copy(store, FIRST + 110 * MINUTE)
  expect(await copied(store, 0)).toEqual(all.slice(3))
})

it("reads what was not copied yet from the logs that were put aside, and names each once", async () => {
  const store = blobLike()
  await bought(store, 20, "a-1")
  await copy(store, FIRST + 80 * MINUTE)
  await bought(store, 30, "a-2")
  await bought(store, 70, "a-3")
  await putAside(store, FIRST + 81 * MINUTE)
  await bought(store, 85, "b-1")
  await putAside(store, FIRST + 90 * MINUTE)
  await bought(store, 95, "c-1")
  const want = [
    [...threeOf("a-1", 1), ...threeOf("a-2", 4)],
    [...threeOf("a-3", 7), ...threeOf("b-1", 1), ...threeOf("c-1", 1)],
  ]
  const did = await copy(store, FIRST + 130 * MINUTE)
  expect(did.newLogs.map(({ old }) => old)).toEqual([
    `bot/owner/signals-${FIRST + 81 * MINUTE}/`,
    `bot/owner/signals-${FIRST + 90 * MINUTE}/`,
  ])
  const isAllThere = async () => {
    expect(await copied(store, 0)).toEqual(want[0])
    expect(await copied(store, 1)).toEqual(want[1])
  }
  await isAllThere()
  for (const hours of [3, 4, 5, 6])
    expect((await copy(store, FIRST + hours * HOUR)).newLogs).toEqual([])
  await isAllThere()
  // The new log goes on, and its lines come once.
  await bought(store, 6 * 60 + 10, "c-2")
  await copy(store, FIRST + 7 * HOUR)
  expect(await copied(store, 2, 3, 4, 5, 6)).toEqual(threeOf("c-2", 4))
  // From the beginning it gives the same.
  await store.remove(["lake/bots.json"])
  await copy(store, FIRST + 8 * HOUR)
  await isAllThere()
  expect(await copied(store, 2, 3, 4, 5, 6, 7)).toEqual(threeOf("c-2", 4))
})

it("loses and doubles nothing while the files are being put aside", async () => {
  const store = blobLike()
  const many = Array.from({ length: 150 }, (_, index) => `r-${index}`)
  await bought(store, 20, ...many)
  const all = many.flatMap((runId, index) => threeOf(runId, 3 * index + 1))
  await copy(store, FIRST + 80 * MINUTE)
  await bought(store, 30, "late")
  all.push(...threeOf("late", 451))
  for (const minutes of [81, 82, 83]) {
    // One file of three each time.
    await putAside(store, FIRST + 81 * MINUTE, 1)
    await copy(store, FIRST + minutes * MINUTE)
    expect(await copied(store, 0)).toEqual(all)
  }
  await bought(store, 50, "new")
  expect((await copy(store, FIRST + 84 * MINUTE)).newLogs).toEqual([])
  expect(await copied(store, 0)).toEqual([...all, ...threeOf("new", 1)])
})

it("reads the logs again when files went while it read them", async () => {
  const store = blobLike()
  await bought(store, 20, "x-1")
  let isMoved = false
  const moving: DocumentStore = {
    ...store,
    async read(name) {
      // The bot puts the log aside in the moment before the job reads it.
      if (name === LINE_ONE && !isMoved) {
        isMoved = true
        await putAside(store, FIRST + 30 * MINUTE)
        await bought(store, 40, "x-2")
      }
      return store.read(name)
    },
  }
  await copy(moving, FIRST + 80 * MINUTE)
  expect(isMoved).toBe(true)
  expect(await copied(store, 0)).toEqual([
    ...threeOf("x-1", 1),
    ...threeOf("x-2", 1),
  ])
})

it("finds the log that it was in from a document that does not name it", async () => {
  const store = blobLike()
  await bought(store, 20, "y-1", "y-2")
  await copy(store, FIRST + 5 * HOUR)
  const name = "lake/bots.json"
  const text = new TextDecoder().decode((await store.read(name))?.body)
  const { logs, ...older } = JSON.parse(text) as Record<string, unknown>
  expect(logs).toBeDefined()
  await store.write(name, JSON.stringify(older))
  await bought(store, 5 * 60 + 10, "y-3")
  await putAside(store, FIRST + 5 * HOUR + 20 * MINUTE)
  await bought(store, 5 * 60 + 30, "z-1")
  const did = await copy(store, FIRST + 6 * HOUR)
  expect(did.newLogs).toHaveLength(1)
  expect(await copied(store, 0, 1, 2, 3, 4, 5)).toEqual([
    ...threeOf("y-1", 1),
    ...threeOf("y-2", 4),
    ...threeOf("y-3", 7),
    ...threeOf("z-1", 1),
  ])
})

it("goes on in the same log when somebody changed its last line", async () => {
  const store = blobLike()
  await bought(store, 20, "w-1")
  await copy(store, FIRST + 5 * HOUR)
  const log = new TextDecoder().decode((await store.read(LINE_ONE))?.body)
  const [first = "", second = ""] = log.split("\n")
  await store.write(LINE_ONE, `${first}\n${second}\n{"made":"up"}\n`)
  const did = await copy(store, FIRST + 6 * HOUR)
  expect(did).toMatchObject({ newLogs: [], lines: 0 })
})

it("knows the market of a line about a signal in the log before", async () => {
  const store = blobLike()
  await bought(store, 20, "v-1")
  await putAside(store, FIRST + 21 * MINUTE)
  const line: SignalLine & { oldSignal: number } = {
    ...{ kind: "order", ts: FIRST + 22 * MINUTE, clientId: "v-1-1" },
    ...{ signal: 0, oldSignal: 1, status: "filled", filledQty: 1, error: null },
  }
  await appendSignals(store, OWNER, [chainSignal(NO_SIGNALS, line)])
  await copy(store, FIRST + 80 * MINUTE)
  const found = await store.read(botRecordsFile(FIRST))
  const last = zstdDecompressSync(found?.body ?? "")
    .toString()
    .split("\n")
    .at(-3)
  expect(last).toContain(
    `"run":"v-1","ticker":"${windowTicker("KXETH15M", FIRST + 25 * MINUTE)}"`
  )
})
