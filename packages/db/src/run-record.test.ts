import type { SignalLine } from "@ktrader/core"
import { newRunId } from "@ktrader/core/bots/run-id"
import type { SignalEntry } from "@ktrader/core/bot"
import { WAITING_AT_TARGET } from "@ktrader/core/orders"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { memoryStore } from "./blob"
import type { BotOwner } from "./bot-owner"
import { appendSignals, chainSignal, NO_SIGNALS, SEGMENT } from "./bot-signals"
import { type Db, ensureSchema } from "./client"
import { saveBotHistory } from "./personal"
import { listRunFills, readRunSignals } from "./run-record"
import { outcomes } from "./schema"
import { addTenant } from "./testing/accounts"
import { openTestDatabase, type TestDatabase } from "./testing/database"
import { fill, NOW, order, outcome, run } from "./testing/samples"
import type { Viewer } from "./viewer"

const viewer: Viewer = { userId: "owner", role: "owner" }
const stranger: Viewer = {
  userId: "second",
  role: "member",
  accountId: "second",
}

let test: TestDatabase
let db: Db
beforeAll(async () => {
  test = await openTestDatabase()
  db = test.db
  await ensureSchema(db)
  await addTenant(db, stranger)
})
afterAll(() => test.close())

describe("the fills of a run", () => {
  const EARLY = newRunId(false, NOW - 1_000)
  const RUN = newRunId(false, NOW)
  const OTHER_BOT = newRunId(false, NOW, "b00001")

  beforeAll(async () => {
    const save = (id: string, who = viewer) =>
      saveBotHistory(db, who, {
        run: run({ id }),
        orders: [
          order({ clientId: `${id}-buy` }),
          order({ clientId: `${id}-sell`, book: "ask", reduceOnly: true }),
        ],
        fills: [
          fill({ id: "1", clientId: `${id}-buy` }),
          fill({ id: "2", clientId: `${id}-sell`, book: "ask" }),
          fill({ id: "3", clientId: `${id}-buy`, ticker: `ONLY-${id}` }),
        ],
      })
    await save(EARLY)
    await save(RUN)
    await save(OTHER_BOT)
    await save(RUN, stranger)
    await db
      .insert(outcomes)
      .values({ ...outcome({ result: "no" }), recordedTs: NOW })
  })

  const read = (ids: string[], noted?: Map<string, number>) =>
    listRunFills(
      db,
      viewer,
      ids.map((id) => ({ id, mode: "paper" as const })),
      noted
    )

  it("say which of them sold, and come with those of the bot's other runs on the same markets", async () => {
    const { of } = await read([RUN])
    const told = of(RUN).map(({ runId, ticker, isSale }) =>
      [runId, ticker, isSale ? "sold" : "bought"].join(" ")
    )
    expect(told.sort()).toEqual(
      [
        `${EARLY} TEST-A bought`,
        `${EARLY} TEST-A sold`,
        `${RUN} TEST-A bought`,
        `${RUN} TEST-A sold`,
        `${RUN} ONLY-${RUN} bought`,
      ].sort()
    )
  })

  it("know the sale that waited at the target, which could have opened a position too", async () => {
    const id = newRunId(false, NOW + 1_000)
    const offer = order({ clientId: `${id}-target`, book: "ask" })
    await saveBotHistory(db, viewer, {
      run: run({ id }),
      orders: [
        { ...offer, reason: WAITING_AT_TARGET },
        order({ clientId: `${id}-down`, book: "ask" }),
      ],
      fills: ["target", "down"].map((name) =>
        fill({
          ...{ id: name, clientId: `${id}-${name}`, book: "ask" },
          ticker: `TARGET-${id}`,
        })
      ),
    })
    const { of } = await read([id])
    expect(
      of(id)
        .map(({ clientId, isSale }) => [clientId, isSale])
        .sort()
    ).toEqual([
      [`${id}-down`, false],
      [`${id}-target`, true],
    ])
  })

  it("are never mixed with those of another bot on the same market", async () => {
    const { of, plans } = await read([RUN, OTHER_BOT])
    const runsIn = (id: string) => new Set(of(id).map(({ runId }) => runId))
    expect(runsIn(OTHER_BOT)).toEqual(new Set([OTHER_BOT]))
    expect(runsIn(RUN)).toEqual(new Set([EARLY, RUN]))
    expect([...plans.keys()].sort()).toEqual([EARLY, RUN, OTHER_BOT].sort())
  })

  it("come with how the markets ended, also between yes and no", async () => {
    const { results } = await read([RUN], new Map([[`ONLY-${RUN}`, 4_000]]))
    expect(results).toEqual(
      new Map<string, unknown>([
        ["TEST-A", "no"],
        [`ONLY-${RUN}`, 4_000],
      ])
    )
  })

  it("come with the strikes of the markets that ended", async () => {
    const { strikes } = await read([RUN])
    expect(strikes).toEqual(
      new Map([["TEST-A", { floor: 50_000.25, cap: null }]])
    )
  })

  it("are none for no run", async () => {
    expect((await read([])).of(RUN)).toEqual([])
  })
})

describe("the log of a run", () => {
  const owner: BotOwner = { ...viewer, side: "paper" }
  const MINUTE = 60_000
  const HOUR = 60 * MINUTE

  /** Three runs of a week each, with a signal, its fill and a later price every hour. */
  async function written() {
    const store = memoryStore()
    const entries: SignalEntry[] = []
    const add = (line: SignalLine): number => {
      const entry = chainSignal(entries.at(-1) ?? NO_SIGNALS, line)
      entries.push(entry)
      return entry.seq
    }
    for (const [at, runId] of ["one", "two", "three"].entries()) {
      const start = NOW + at * 168 * HOUR
      for (let hour = 0; hour < 168; hour++) {
        const ts = start + hour * HOUR
        const signal = add({
          ...{ kind: "signal", ts, runId, ticker: "T", closeTs: ts + HOUR },
          ...{ side: "yes", reason: "", book: null, model: 0.5, blended: null },
          quote: { ts, bid: 1, bidQty: 1, ask: 2, askQty: 1 },
          ...{ index: null, order: null, refused: null },
        })
        add({
          ...{ kind: "quote", ts: ts + 3 * MINUTE, signal, ticker: "T" },
          ...{ afterMs: 180_000, quote: null, why: null },
        })
      }
      if (at < 2)
        add({
          ...{ kind: "stop", ts: start + 168 * HOUR - 1, runId },
          ...{ reason: "stopped_by_owner", note: "" },
        })
    }
    await appendSignals(store, owner, entries)
    return { store, entries }
  }

  it("has every line about it and none about another run", async () => {
    const { store, entries } = await written()
    const start = NOW + 168 * HOUR
    const lines = await readRunSignals(
      store,
      owner,
      { id: "two", startedTs: start, endedTs: start + 168 * HOUR - 1 },
      entries.length
    )
    expect(lines).toEqual(entries.slice(337, 337 + 337))
  })

  it("reaches to the newest line while the run goes on", async () => {
    const { store, entries } = await written()
    const lines = await readRunSignals(
      store,
      owner,
      { id: "three", startedTs: NOW + 336 * HOUR, endedTs: null },
      entries.length
    )
    expect(lines).toEqual(entries.slice(674))
  })

  it("reads the files of the run, not the whole log", async () => {
    const { store, entries } = await written()
    let reads = 0
    const counted = new Proxy(store, {
      get: (target, key: keyof typeof store) => {
        const value: unknown = Reflect.get(target, key)
        if (typeof value !== "function") return value
        return (...inputs: unknown[]): unknown => {
          reads++
          return Reflect.apply(value, target, inputs)
        }
      },
    })
    await readRunSignals(
      counted,
      owner,
      { id: "one", startedTs: NOW, endedTs: NOW + HOUR },
      entries.length
    )
    expect(entries.length).toBeGreaterThan(5 * SEGMENT)
    // A few to find the place, and the one file.
    expect(reads).toBeLessThan(12)
  })

  it.each([
    ["the first line of the file it begins in", 674, /^.*/],
    ["that whole file", 800, /^[^]*$/],
  ] as const)(
    "has every other line about an ended run after damage to %s",
    async (_what, lost, part) => {
      const { store, entries } = await written()
      // The search for the end of the third run asks for the first line of this file.
      const name = "bot/owner/signals/0000000601.jsonl"
      const file = await store.read(name)
      const body = new TextDecoder().decode(file?.body)
      await store.write(name, body.replace(part, "{"))
      const start = NOW + 336 * HOUR
      const lines = await readRunSignals(
        store,
        owner,
        { id: "three", startedTs: start, endedTs: start + 168 * HOUR },
        entries.length
      )
      expect(lines).toEqual(entries.slice(lost))
    }
  )

  it("ends in front of a stretch behind the run that cannot be read", async () => {
    const { store, entries } = await written()
    // The search for the end of the first run asks for this one, and the file before it says where to go on.
    await store.write("bot/owner/signals/0000000601.jsonl", "")
    const lines = await readRunSignals(
      store,
      owner,
      { id: "one", startedTs: NOW, endedTs: NOW + 168 * HOUR - 1 },
      entries.length
    )
    expect(lines).toEqual(entries.slice(0, 337))
  })

  it("is empty for a bot that has never written a line", async () => {
    const span = { id: "one", startedTs: NOW, endedTs: null }
    expect(await readRunSignals(memoryStore(), owner, span, 0)).toEqual([])
  })
})
