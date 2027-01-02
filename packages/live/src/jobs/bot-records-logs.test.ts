/** When a bot's signal log ends and a new one begins at line 1, the lake gets the lines of both, each once. */
import { zstdCompressSync, zstdDecompressSync } from "node:zlib"

import type { SignalHead, SignalLine } from "@ktrader/core"
import {
  appendSignals,
  chainSignal,
  deleteWholeRun,
  type DocumentStore,
  NO_SIGNALS,
  readSignals,
  saveBotHistory,
} from "@ktrader/db"
import { ensureSchema } from "@ktrader/db/client"
import {
  openTestDatabase,
  type TestDatabase,
} from "@ktrader/db/testing/database"
import { run } from "@ktrader/db/testing/samples"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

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

const copy = async (
  store: DocumentStore,
  now: number,
  clock: () => number = () => now
) => {
  const { did } = await runBotRecords({
    ...{ store, viewer: OWNER, deadline: now + HOUR },
    clock: { ...systemClock, now: clock },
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
/** Makes `lake/bots.json` one from before 2 January 2027, which does not name its logs. */
async function asOlder(store: DocumentStore) {
  const name = "lake/bots.json"
  const text = new TextDecoder().decode((await store.read(name))?.body)
  const { logs, ...older } = JSON.parse(text) as Record<string, unknown>
  expect(logs).toBeDefined()
  await store.write(name, JSON.stringify(older))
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

it("begins again after a document that does not name its logs", async () => {
  const store = blobLike()
  await bought(store, 20, "y-1", "y-2")
  await copy(store, FIRST + 5 * HOUR)
  await asOlder(store)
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

describe("a document that does not name its logs, when the old log is gone without a copy", () => {
  const LOST = [{ bot: "paper", old: null }]
  const later = [1, 2, 3, 4, 5, 6, 7, 8, 9]

  // The new log is shorter than the old one, as long, or longer by the time of the next run.
  it.each([1, 2, 3])("begins a new log of %i signals at line 1", async (n) => {
    const store = blobLike()
    await bought(store, 20, "old-5", "old-6")
    await copy(store, FIRST + 5 * HOUR)
    await asOlder(store)
    await store.remove([LINE_ONE])
    const runs = Array.from({ length: n }, (_, index) => `new-${index}`)
    await bought(store, 5 * 60 + 10, ...runs)
    const did = await copy(store, FIRST + 6 * HOUR)
    expect(did.newLogs).toEqual(LOST)
    await bought(store, 6 * 60 + 10, "more")
    expect((await copy(store, FIRST + 7 * HOUR)).newLogs).toEqual([])
    expect(await copied(store, ...later)).toEqual(
      [...runs, "more"].flatMap((id, index) => threeOf(id, 3 * index + 1))
    )
  })

  it("finds the new log also when it begins only after the next run", async () => {
    const store = blobLike()
    await bought(store, 20, "old-7", "old-8")
    await copy(store, FIRST + 5 * HOUR)
    await asOlder(store)
    await store.remove([LINE_ONE])
    expect((await copy(store, FIRST + 6 * HOUR)).newLogs).toEqual(LOST)
    await bought(store, 6 * 60 + 10, "new-7")
    expect((await copy(store, FIRST + 7 * HOUR)).newLogs).toEqual([])
    expect(await copied(store, ...later)).toEqual(threeOf("new-7", 1))
  })

  it("copies the lines that the job before this one passed over", async () => {
    const store = blobLike()
    await bought(store, 20, "old-9", "old-10")
    await copy(store, FIRST + 5 * HOUR)
    await store.remove([LINE_ONE])
    await bought(store, 5 * 60 + 10, "new-9", "new-10")
    await bought(store, 6 * 60 + 10, "new-11")
    await copy(store, FIRST + 12 * HOUR)
    // What the old job left: only the lines from number 7 on, in settled hours.
    for (const hour of [5, 6]) {
      const name = botRecordsFile(FIRST + hour * HOUR)
      const text = zstdDecompressSync((await store.read(name))?.body ?? "")
      const lines = text.toString().split("\n")
      await store.write(
        name,
        zstdCompressSync(
          lines.filter((line) => !/"seq":[1-6],"msg"/.test(line)).join("\n")
        )
      )
    }
    expect(await copied(store, ...later)).toEqual(threeOf("new-11", 7))
    await asOlder(store)
    expect((await copy(store, FIRST + 13 * HOUR)).newLogs).toEqual(LOST)
    expect(await copied(store, 0)).toEqual([
      ...threeOf("old-9", 1),
      ...threeOf("old-10", 4),
    ])
    expect(await copied(store, ...later)).toEqual([
      ...threeOf("new-9", 1),
      ...threeOf("new-10", 4),
      ...threeOf("new-11", 7),
    ])
  })

  it("names the log also when none of its hours was settled", async () => {
    const store = blobLike()
    await bought(store, 20, "old-11")
    await copy(store, FIRST + 80 * MINUTE)
    await asOlder(store)
    await store.remove([LINE_ONE])
    await bought(store, 40, "new-11")
    expect((await copy(store, FIRST + 90 * MINUTE)).newLogs).toEqual(LOST)
    expect((await copy(store, FIRST + 95 * MINUTE)).newLogs).toEqual([])
    expect(await copied(store, 0)).toEqual([
      ...threeOf("old-11", 1),
      ...threeOf("new-11", 1),
    ])
  })

  it("doubles no line of a log that somebody only cut short", async () => {
    const store = blobLike()
    await bought(store, 20, "old-12", "old-13")
    await copy(store, FIRST + 5 * HOUR)
    await asOlder(store)
    const log = new TextDecoder().decode((await store.read(LINE_ONE))?.body)
    await store.write(LINE_ONE, log.split("\n").slice(0, 3).join("\n") + "\n")
    expect((await copy(store, FIRST + 6 * HOUR)).newLogs).toEqual([])
    const all = [...threeOf("old-12", 1), ...threeOf("old-13", 4)]
    expect((await copied(store, 0)).sort()).toEqual(all)
    // The bot finds that out with its next line.
    await putAside(store, FIRST + 6 * HOUR + MINUTE)
    await bought(store, 6 * 60 + 10, "new-12")
    expect((await copy(store, FIRST + 7 * HOUR)).newLogs).toHaveLength(1)
    expect((await copied(store, 0)).sort()).toEqual(all)
    expect(await copied(store, ...later)).toEqual(threeOf("new-12", 1))
  })
})

it("names a log that is gone without a copy while its place is in the log before it", async () => {
  const store = blobLike()
  await bought(store, 20, "a-4")
  await putAside(store, FIRST + 21 * MINUTE)
  await bought(store, 30, "b-4")
  await copy(store, FIRST + 80 * MINUTE)
  await store.remove([LINE_ONE])
  // Not before a new one has begun.
  expect((await copy(store, FIRST + 81 * MINUTE)).newLogs).toEqual([])
  await bought(store, 90, "c-4")
  expect((await copy(store, FIRST + 130 * MINUTE)).newLogs).toEqual([
    { bot: "paper", old: null },
  ])
  expect((await copy(store, FIRST + 190 * MINUTE)).newLogs).toEqual([])
  expect((await copied(store, 0)).sort()).toEqual([
    ...threeOf("a-4", 1),
    ...threeOf("b-4", 1),
  ])
  expect(await copied(store, 1, 2)).toEqual(threeOf("c-4", 1))
})

it("goes on in the right log when somebody removed the folder before it", async () => {
  const store = blobLike()
  await bought(store, 20, "a-5")
  await putAside(store, FIRST + 21 * MINUTE)
  await bought(store, 30, "b-5")
  await copy(store, FIRST + 5 * HOUR)
  await bought(store, 5 * 60 + 10, "b-6")
  await putAside(store, FIRST + 5 * HOUR + 11 * MINUTE)
  await bought(store, 5 * 60 + 20, "c-5")
  await store.remove([
    `bot/owner/signals-${FIRST + 21 * MINUTE}/0000000001.jsonl`,
  ])
  expect((await copy(store, FIRST + 6 * HOUR)).newLogs).toHaveLength(1)
  expect(await copied(store, 1, 2, 3, 4, 5)).toEqual([
    ...threeOf("b-6", 4),
    ...threeOf("c-5", 1),
  ])
})

it.each([false, true])(
  "doubles no late line when it begins again and its time is over (put aside: %s)",
  async (isAside) => {
    const store = blobLike()
    await bought(store, 5, "early")
    await copy(store, FIRST + 4 * HOUR)
    // More lines than it reads before its place, written down hours after their time.
    const late = (hour: number) =>
      Array.from({ length: 200 }, (_, index) => `late-${hour}-${index}`)
    await bought(store, 25, ...late(0))
    await bought(store, 75, ...late(1))
    await bought(store, 130, "last")
    await copy(store, FIRST + 5 * HOUR)
    if (isAside) {
      await putAside(store, FIRST + 5 * HOUR + MINUTE)
      await bought(store, 5 * 60 + 10, "new")
    }
    const hours = [0, 1, 2, 3, 4, 5, 6]
    const want = isAside ? 1_209 : 1_206
    await store.remove(["lake/bots.json"])
    const now = FIRST + 6 * HOUR
    // The first question is for the start of the run, and then one comes for each hour.
    let asked = 0
    const first = await copy(store, now, () => (asked++ < 3 ? now : now + HOUR))
    expect(first.state).toBe("behind")
    for (const minutes of [0, 5, 60, 120, 180])
      await copy(store, now + minutes * MINUTE)
    const all = await copied(store, ...hours)
    expect(new Set(all).size).toBe(want)
    expect(all).toHaveLength(want)
  }
)

describe("a line about a signal in the log before", () => {
  const TICKER = windowTicker("KXETH15M", FIRST + 25 * MINUTE)
  type Moved = SignalLine & { oldSignal: number; previous?: SignalHead }
  const order = (clientId: string): Moved => ({
    ...{ kind: "order", ts: FIRST + 22 * MINUTE, clientId },
    ...{ signal: 0, oldSignal: 1, status: "filled", filledQty: 1, error: null },
  })
  const price = (previous: SignalHead): Moved => ({
    ...{ kind: "quote", ts: FIRST + 22 * MINUTE, ticker: TICKER, previous },
    ...{ signal: 0, oldSignal: 1, afterMs: 60_000, quote: null, why: "Test" },
  })
  const last = async (store: DocumentStore): Promise<SignalHead> => {
    const { seq = 0, hash = "" } =
      (await readSignals(store, OWNER)).at(-1) ?? {}
    return { seq, hash }
  }
  /** What the lake gets for `line`, which begins the log. */
  const begin = async (store: DocumentStore, line: Moved) => {
    await appendSignals(store, OWNER, [chainSignal(NO_SIGNALS, line)])
    await copy(store, FIRST + 80 * MINUTE)
    const found = await store.read(botRecordsFile(FIRST))
    const text = zstdDecompressSync(found?.body ?? "")
      .toString()
      .split("\n")
      .at(-3)
    const { run, ticker } = JSON.parse(text?.split("\t")[1] ?? "") as Line
    return { run, ticker }
  }

  it("has the run and the market of that signal", async () => {
    const store = blobLike()
    await bought(store, 20, "v-1")
    const end = await last(store)
    await putAside(store, FIRST + 21 * MINUTE)
    const want = { run: "v-1", ticker: TICKER }
    expect(await begin(store, order("v-1-1"))).toEqual(want)
    await store.remove([LINE_ONE, "lake/bots.json"])
    expect(await begin(store, price(end))).toEqual(want)
  })

  it("has no run of an older log when the one it speaks of is gone", async () => {
    const store = blobLike()
    await bought(store, 20, "a-6")
    await putAside(store, FIRST + 21 * MINUTE)
    await bought(store, 20, "b-6")
    const end = await last(store)
    await store.remove([LINE_ONE])
    const none = { run: "", ticker: "" }
    expect(await begin(store, order("b-6-1"))).toEqual(none)
    await store.remove([LINE_ONE, "lake/bots.json"])
    // A price names its market itself.
    expect(await begin(store, price(end))).toEqual({ ...none, ticker: TICKER })
  })

  it("goes with its run when that is deleted, although nobody can tell the run by its signal", async () => {
    const store = blobLike()
    await begin(store, order("gone-9-1"))
    await copy(store, FIRST + 6 * HOUR)
    expect(await copied(store, 0)).toEqual([" 1"])
    await saveBotHistory(test.db, OWNER, {
      run: run({
        ...{ id: "gone-9", mode: "paper" },
        ...{ startedTs: FIRST, endedTs: FIRST + HOUR },
      }),
      ...{ orders: [], fills: [], equity: [] },
    })
    await deleteWholeRun(test.db, OWNER, "gone-9")
    expect((await copy(store, FIRST + 7 * HOUR)).cleared).toBe(1)
    expect(await copied(store, 0)).toEqual([])
  })
})

it("keeps the lines of a bot that is no longer in the list when it begins again", async () => {
  const store = blobLike()
  await bought(store, 20, "stays-9")
  const second = (FIRST + 5 * MINUTE) / 1_000
  await store.write(
    "bot/owner/turns/2027-01-01T10.json",
    JSON.stringify({ runs: { r: { "": { T: { [second]: "no_edge" } } } } })
  )
  await copy(store, FIRST + 5 * HOUR)
  const name = botRecordsFile(FIRST)
  const before = zstdDecompressSync((await store.read(name))?.body ?? "")
    .toString()
    .replaceAll('"bot":"paper"', '"bot":"former"')
  await store.write(name, zstdCompressSync(before))
  await store.remove(["lake/bots.json"])
  await copy(store, FIRST + 6 * HOUR)
  const after = zstdDecompressSync((await store.read(name))?.body ?? "")
  // The four of each bot and the note at the end.
  expect(after.toString().trim().split("\n")).toHaveLength(9)
  expect(after.toString().split('"bot":"former"')).toHaveLength(5)
})
