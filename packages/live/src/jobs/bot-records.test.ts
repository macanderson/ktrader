import { zstdDecompressSync } from "node:zlib"

import {
  deleteWholeRun,
  type DocumentStore,
  memoryStore,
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
/** An hour of 1 January 2027, and twenty past the next one. */
const FIRST = Date.UTC(2027, 0, 1, 10)
const TICKER = windowTicker("KXETH15M", FIRST + 30 * MINUTE)

let test: TestDatabase
beforeAll(async () => {
  test = await openTestDatabase()
  await ensureSchema(test.db)
})
afterAll(() => test.close())

const copy = (store: DocumentStore, now: number, deadline = now + HOUR) =>
  runBotRecords({
    ...{ store, viewer: OWNER, deadline },
    clock: { ...systemClock, now: () => now },
    openDb: () => Promise.resolve(test.db),
  })

interface Line {
  ns: string
  type: string
  bot: string
  run: string
  ticker: string
  seq?: number
  lines?: number
  msg: { line?: { kind: string }; outcome?: string; kind?: string }
}

/** The lines of an hour's file. Null when there is none. */
async function hourIn(
  store: DocumentStore,
  ts: number
): Promise<Line[] | null> {
  const found = await store.read(botRecordsFile(ts))
  return found
    ? zstdDecompressSync(found.body)
        .toString()
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => {
          const [ns = "", json = ""] = line.split("\t")
          return { ns, ...(JSON.parse(json) as Omit<Line, "ns">) }
        })
    : null
}
/** What an hour's file says of its records, without the note at its end. */
const told = async (store: DocumentStore, ts: number) =>
  (await hourIn(store, ts))
    ?.slice(0, -1)
    .map(({ bot, run, ticker, msg }) =>
      [bot, run, ticker, msg.line?.kind ?? msg.outcome ?? msg.kind].join(" ")
    )

const put = (store: DocumentStore, name: string, value: unknown) =>
  store.write(name, JSON.stringify(value))

/** One order that was filled, 25 minutes past ten. */
const bought = (
  store: DocumentStore,
  runId = "run-1",
  closeTs = FIRST + 30 * MINUTE
) =>
  addSignals(store, [
    { runId, closeTs, ticker: windowTicker("KXETH15M", closeTs) },
  ])

describe("the copy of the bots' records for the lake", () => {
  it("has every line of the log as the bot wrote it, with the market of its signal", async () => {
    const store = blobLike()
    await bought(store)
    const { did } = await copy(store, FIRST + 80 * MINUTE)
    expect(did).toMatchObject({
      ...{ state: "up_to_date", written: ["2027-01-01T10"], lines: 3 },
      ...{ damaged: 0, problem: null },
    })
    // A fill and an order name only their signal.
    expect(await told(store, FIRST)).toEqual([
      `paper run-1 ${TICKER} signal`,
      `paper run-1 ${TICKER} fill`,
      `paper run-1 ${TICKER} order`,
    ])
    const lines = (await hourIn(store, FIRST)) ?? []
    expect(lines[0]?.ns).toBe(`${FIRST + 25 * MINUTE}000000`)
    const log = await store.read("bot/owner/signals/0000000001.jsonl")
    expect(
      lines
        .slice(0, -1)
        .map(({ msg }) => JSON.stringify(msg))
        .join("\n") + "\n"
    ).toBe(new TextDecoder().decode(log?.body))
    expect(lines.at(-1)).toMatchObject({
      ...{ type: "tape", event: "copied", lines: 3 },
    })
  })

  it("has the turns without an order, the samples and the notes for studies of every bot", async () => {
    const store = blobLike()
    const second = (FIRST + 5 * MINUTE) / 1_000
    await put(store, "bot/owner/turns/2027-01-01T10.json", {
      // A word that this code does not know: a newer bot wrote it.
      runs: { "run-1": { "": { [TICKER]: { [second]: "made_up_outcome" } } } },
      frames: { [FIRST + 6 * MINUTE]: [1, 2, 3] },
    })
    await store.write(
      "bot/owner/study/2027-01-01/10-07-00.250.jsonl",
      `${JSON.stringify({ kind: "order", ts: FIRST - HOUR, runId: "run-1", ticker: TICKER })}\nnot JSON\n`
    )
    await copy(store, FIRST + 80 * MINUTE)
    const lines = (await hourIn(store, FIRST)) ?? []
    expect(lines.map(({ ns, type, msg }) => [ns, type, msg])).toEqual([
      [
        `${FIRST + 5 * MINUTE}000000`,
        "turn",
        { leg: null, outcome: "made_up_outcome" },
      ],
      [`${FIRST + 6 * MINUTE}000000`, "frame", [1, 2, 3]],
      // By the moment that it was saved.
      [
        `${FIRST + 7 * MINUTE + 250}000000`,
        "study",
        { kind: "order", ts: FIRST - HOUR, runId: "run-1", ticker: TICKER },
      ],
      [`${FIRST + 7 * MINUTE + 250}000000`, "study", "not JSON"],
      [`${FIRST + HOUR - 1}000000`, "tape", undefined],
    ])
  })

  it("has the predictions of every bot, and none of a run that was deleted", async () => {
    const store = blobLike()
    await bought(store)
    await saveBotHistory(test.db, OWNER, {
      run: run({
        ...{ id: "gone-3", mode: "paper" },
        ...{ startedTs: FIRST, endedTs: FIRST + MINUTE },
      }),
      ...{ orders: [], fills: [], equity: [] },
    })
    expect(await deleteWholeRun(test.db, OWNER, "gone-3")).toBe(true)
    const row = { kind: "prediction", runId: "run-1", ticker: TICKER }
    await store.write(
      "bot/owner/predictions/2027-01-01/10-08-00.000.jsonl",
      `${JSON.stringify(row)}\n${JSON.stringify({ ...row, runId: "gone-3" })}\n`
    )
    await copy(store, FIRST + 80 * MINUTE)
    const lines = (await hourIn(store, FIRST)) ?? []
    expect(lines.filter(({ type }) => type === "study")).toMatchObject([
      {
        ns: `${FIRST + 8 * MINUTE}000000`,
        ...{ type: "study", run: "run-1", ticker: TICKER, msg: row },
      },
    ])
  })

  it("does not write the hour that goes on, and writes one without any record too", async () => {
    const store = blobLike()
    await bought(store)
    const { did } = await copy(store, FIRST + 2 * HOUR + 20 * MINUTE)
    expect(did.written).toEqual(["2027-01-01T10", "2027-01-01T11"])
    expect(await told(store, FIRST + HOUR)).toEqual([])
    expect(await hourIn(store, FIRST + 2 * HOUR)).toBeNull()
  })

  it("gives the same files when it runs again, and writes none of them twice", async () => {
    const store = blobLike()
    await bought(store)
    await copy(store, FIRST + 80 * MINUTE)
    const before = await store.read(botRecordsFile(FIRST))
    expect((await copy(store, FIRST + 85 * MINUTE)).did.written).toEqual([])
    // It died before it noted how far it was.
    await store.remove(["lake/bots.json"])
    expect((await copy(store, FIRST + 90 * MINUTE)).did.written).toEqual([
      "2027-01-01T10",
    ])
    expect((await store.read(botRecordsFile(FIRST)))?.body).toEqual(
      before?.body
    )
  })

  it("loses no line that comes late and copies none twice", async () => {
    const store = blobLike()
    await bought(store)
    await copy(store, FIRST + 80 * MINUTE)
    // Within two hours: into the hour it belongs to.
    await bought(store, "run-2")
    expect((await copy(store, FIRST + 2 * HOUR)).did.written).toContain(
      "2027-01-01T10"
    )
    expect(await told(store, FIRST)).toHaveLength(6)
    await copy(store, FIRST + 5 * HOUR)
    // Hours later, and with a time of back then. Then the log goes on.
    await bought(store, "run-3")
    await bought(store, "run-4", FIRST + 5 * HOUR + 30 * MINUTE)
    for (const hours of [6, 7, 8, 9]) await copy(store, FIRST + hours * HOUR)
    const all = []
    for (let hour = 0; hour < 9; hour++)
      all.push(...((await hourIn(store, FIRST + hour * HOUR)) ?? []))
    expect(all.flatMap(({ seq }) => (seq === undefined ? [] : [seq]))).toEqual(
      Array.from({ length: 12 }, (_, index) => index + 1)
    )
  })

  it("keeps a damaged line, and says how many there are", async () => {
    const store = blobLike()
    await bought(store)
    const name = "bot/owner/signals/0000000001.jsonl"
    const log = new TextDecoder().decode((await store.read(name))?.body)
    const [first = "", , third = ""] = log.split("\n")
    await store.write(name, `${first}\n{"made":"up"}\n${third}\n`)
    const { did } = await copy(store, FIRST + 80 * MINUTE)
    expect(did).toMatchObject({ lines: 3, damaged: 1, problem: null })
    expect((await hourIn(store, FIRST))?.[1]).toMatchObject({
      ...{ run: "", ticker: "", seq: 2 },
    })
  })

  it("leaves out a run that was deleted, also of hours that are settled", async () => {
    const store = blobLike()
    await bought(store, "gone-1")
    await bought(store, "stays-1")
    await copy(store, FIRST + 6 * HOUR)
    expect(await told(store, FIRST)).toHaveLength(6)
    await saveBotHistory(test.db, OWNER, {
      run: run({
        ...{ id: "gone-1", mode: "paper" },
        ...{ startedTs: FIRST, endedTs: FIRST + HOUR },
      }),
      ...{ orders: [], fills: [], equity: [] },
    })
    expect(await deleteWholeRun(test.db, OWNER, "gone-1")).toBe(true)
    expect((await copy(store, FIRST + 7 * HOUR)).did.cleared).toBe(1)
    const stays = ["signal", "fill", "order"].map(
      (kind) => `paper stays-1 ${TICKER} ${kind}`
    )
    expect(await told(store, FIRST)).toEqual(stays)
    expect((await hourIn(store, FIRST))?.at(-1)?.lines).toBe(3)
    expect((await copy(store, FIRST + 8 * HOUR)).did.cleared).toBe(0)
    // From the beginning it gives the same.
    await store.remove(["lake/bots.json"])
    await copy(store, FIRST + 9 * HOUR)
    expect(await told(store, FIRST)).toEqual(stays)
  })

  it("takes the note of an order out that names its deleted run only in the order's id", async () => {
    const store = blobLike()
    await bought(store, "stays-2")
    // The bot writes no run into it when the order ended after its run did.
    const note = (runId: string, rest: string) =>
      JSON.stringify({
        ...{ kind: "order", ts: FIRST, runId: null, ticker: TICKER },
        clientId: `${runId}${rest}`,
      })
    await store.write(
      "bot/owner/study/2027-01-01/10-07-00.250.jsonl",
      `${note("gone-2", "-a-1")}\n${note("gone-2", "x-a-2")}\n${note("stays-2", "-a-1")}\n`
    )
    await copy(store, FIRST + 6 * HOUR)
    expect(await told(store, FIRST)).toHaveLength(6)
    await saveBotHistory(test.db, OWNER, {
      run: run({
        ...{ id: "gone-2", mode: "paper" },
        ...{ startedTs: FIRST, endedTs: FIRST + HOUR },
      }),
      ...{ orders: [], fills: [], equity: [] },
    })
    expect(await deleteWholeRun(test.db, OWNER, "gone-2")).toBe(true)
    expect((await copy(store, FIRST + 7 * HOUR)).did.cleared).toBe(1)
    const left = (await hourIn(store, FIRST)) ?? []
    expect(
      left.filter(({ type }) => type === "study").map(({ msg }) => msg)
    ).toMatchObject([{ clientId: "stays-2-a-1" }])
  })

  it("goes on with the next hour when its time was over", async () => {
    const store = blobLike()
    await bought(store)
    const now = FIRST + 5 * HOUR
    const { did, left } = await copy(store, now, now)
    expect(did).toMatchObject({ state: "behind", written: [] })
    expect(left).toContain("2027-01-01T10")
    expect((await copy(store, now)).did.written).toHaveLength(5)
  })

  it("does nothing without a store that lasts or without a database", async () => {
    const memory = await copy(memoryStore(), FIRST)
    expect(memory.did.state).toBe("no_file_storage")
    const store = blobLike()
    await bought(store)
    const none = await runBotRecords({
      ...{ store, viewer: OWNER, deadline: FIRST + 9 * HOUR },
      clock: { ...systemClock, now: () => FIRST + 5 * HOUR },
      openDb: () => Promise.resolve(null),
    })
    expect(none.missing).toEqual(["database"])
    expect(await hourIn(store, FIRST)).toBeNull()
  })
})
