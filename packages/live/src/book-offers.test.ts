import { DEFAULT_LIMITS, defaultPlan, type SignalLine } from "@ktrader/core"
import { addBot } from "@ktrader/core/bots/list"
import {
  type BotOwner,
  chainSignal,
  changeBotList,
  type Db,
  deleteWholeRun,
  type DocumentStore,
  memoryStore,
  NO_SIGNALS,
  readSignals,
  saveBotHistory,
  type Viewer,
} from "@ktrader/db"
import { ensureSchema } from "@ktrader/db/client"
import { openTestDatabase } from "@ktrader/db/testing/database"
import { WAITING_AT_TARGET } from "@ktrader/core/orders"
import { beforeEach, describe, expect, it, vi } from "vitest"

import {
  LEAST_LOOKS,
  looksDocument,
  looksIn,
  measureOffers,
  MOST_LOOKS,
  offersOf,
  readOffers,
} from "./book-offers"
import { lookAt, writeLines, writeLooks } from "./testing/looks"

const seal = vi.hoisted(() => ({ result: null as string | null }))
vi.mock("./jobs/seal-lifted", () => ({
  get JANUARY_TEST_RESULT() {
    return seal.result
  },
}))
beforeEach(() => void (seal.result = null))

const VIEWER: Viewer = { userId: "owner", role: "owner" }
const PAPER: BotOwner = { ...VIEWER, side: "paper" }
const REAL: BotOwner = { ...VIEWER, side: "real" }
const NOW = Date.parse("2027-01-10T00:00:00Z")

const chained = (lines: readonly SignalLine[]) => {
  let head = NO_SIGNALS
  return lines.map((line) => {
    const entry = chainSignal(head, line)
    head = { seq: entry.seq, hash: entry.hash }
    return entry
  })
}
const many = <T>(count: number, of: (n: number) => T): T[] =>
  Array.from({ length: count }, (_, n) => of(n))

type OpenDb = () => Promise<Db | null>
const noDb: OpenDb = () => Promise.resolve(null)
const asleep: OpenDb = () => Promise.reject(new Error("asleep"))
const measure = (store: DocumentStore, openDb = noDb) =>
  measureOffers(store, VIEWER, openDb, NOW)
const read = (store: DocumentStore, openDb = noDb) =>
  readOffers(store, VIEWER, openDb)

/** A database in which these runs on paper ended, and a way to delete one. */
async function withRuns(
  ids: readonly string[],
  check: (
    openDb: OpenDb,
    remove: (id: string) => Promise<void>
  ) => Promise<void>
): Promise<void> {
  const test = await openTestDatabase()
  try {
    await ensureSchema(test.db)
    for (const id of ids)
      await saveBotHistory(test.db, VIEWER, {
        run: {
          id,
          mode: "paper",
          plan: defaultPlan(),
          limits: DEFAULT_LIMITS,
          limitChanges: [],
          startedTs: NOW,
          updatedTs: NOW,
          endedTs: NOW,
          stopReason: null,
          pnl: 0,
          fees: 0,
        },
        equity: [],
      })
    await check(
      () => Promise.resolve(test.db),
      async (id) => {
        expect(await deleteWholeRun(test.db, VIEWER, id)).toBe(true)
      }
    )
  } finally {
    await test.close()
  }
}

describe("the looks of a log", () => {
  const offersIn = (lines: readonly SignalLine[], deleted: string[] = []) =>
    offersOf(looksIn(chained(lines)), deleted)

  it("takes what the side that the bot wanted to buy had at the best price", () => {
    const looks = [
      ...many(LEAST_LOOKS, (n) => lookAt("run-1", n, 100 + n)),
      ...many(LEAST_LOOKS, (n) =>
        lookAt("run-1", n, 5000 + n, { side: "no", ticker: `KXETH15M-${n}` })
      ),
    ]
    expect(offersIn(looks)).toEqual({
      KXBTC15M: many(LEAST_LOOKS, (n) => 100 + n),
      KXETH15M: many(LEAST_LOOKS, (n) => 5000 + n),
    })
  })

  it("counts one look for strategies that saw the same quote, and none where nothing was offered", () => {
    const looks = many(LEAST_LOOKS, (n) => lookAt("run-1", n, 300))
    const twice = looks.map((look) => ({ ...look, leg: "other" }))
    const none = many(50, (n) => lookAt("run-1", 1000 + n, 0))
    expect(offersIn([...looks, ...twice, ...none])).toEqual({
      KXBTC15M: many(LEAST_LOOKS, () => 300),
    })
  })

  it("takes no sale that waits at its target for a look at the other side", () => {
    const sales = many(LEAST_LOOKS, (n) =>
      lookAt("run-1", n, 300, { reason: WAITING_AT_TARGET })
    )
    expect(offersIn(sales)).toEqual({})
  })

  it("leaves out a series with too few looks, and keeps the newest of many", () => {
    const few = many(LEAST_LOOKS - 1, (n) => lookAt("run-1", n, 300))
    expect(offersIn(few)).toEqual({})
    const lots = many(MOST_LOOKS + 20, (n) => lookAt("run-1", n, 1 + n))
    const { KXBTC15M: kept } = offersIn(lots)
    expect(kept).toHaveLength(MOST_LOOKS)
    expect(kept?.at(0)).toBe(21)
    expect(kept?.at(-1)).toBe(MOST_LOOKS + 20)
  })

  it("leaves out those of a deleted run, but not one that another run had too", () => {
    const both = many(LEAST_LOOKS, (n) => [
      lookAt("gone", n, 300),
      lookAt("kept", n, 300),
    ]).flat()
    const alone = many(LEAST_LOOKS, (n) => lookAt("gone", 500 + n, 700))
    const offers = offersIn([...both, ...alone], ["gone"])
    expect(offers).toEqual({ KXBTC15M: many(LEAST_LOOKS, () => 300) })
    // What is left of a series can be too little to go by.
    expect(offersIn([...both.slice(1), ...alone], ["gone"])).toEqual(offers)
    expect(offersIn([...both.slice(0, -1), ...alone], ["gone"])).toEqual({})
  })
})

describe("measureOffers", () => {
  it("reads the log of a bot that the owner made, too", async () => {
    const store = memoryStore()
    await changeBotList(store, VIEWER, (bots) =>
      addBot(bots, {
        ...{ id: "b00001", name: "Second", side: "paper", share: null },
        ...{ series: null, version: null, createdTs: NOW },
      })
    )
    await writeLooks(store, PAPER, "run-1", LEAST_LOOKS / 2, 200)
    const second = { ...PAPER, botId: "b00001" }
    await writeLines(
      store,
      second,
      many(LEAST_LOOKS / 2, (n) => lookAt("run-2", 500 + n, 700))
    )
    expect((await measure(store)).KXBTC15M).toHaveLength(LEAST_LOOKS)
  })

  it("throws when nobody can say which bots there are, and keeps what was saved", async () => {
    const store = memoryStore()
    await writeLooks(store, PAPER, "run-1", LEAST_LOOKS, 200)
    await measure(store)
    await store.write(`bot/${VIEWER.userId}/bots.json`, "{")
    await expect(measure(store)).rejects.toThrow("The list of the bots")
    expect((await read(store)).KXBTC15M).toHaveLength(LEAST_LOOKS)
  })

  it("reads the logs of both old bots, and saves what it found for others", async () => {
    const store = memoryStore()
    await writeLooks(store, PAPER, "run-1", LEAST_LOOKS, 200)
    await writeLines(
      store,
      REAL,
      many(30, (n) => lookAt("live-1", 500 + n, 700))
    )
    const offers = await measure(store)
    expect(offers).toEqual({
      KXBTC15M: [...many(LEAST_LOOKS, () => 200), ...many(30, () => 700)],
    })
    expect(await read(store)).toEqual(offers)
  })

  it("counts nothing of a run that was deleted", async () => {
    const store = memoryStore()
    await writeLooks(store, PAPER, "gone", LEAST_LOOKS, 200)
    await writeLines(
      store,
      PAPER,
      many(LEAST_LOOKS, (n) => lookAt("kept", 500 + n, 700))
    )
    await withRuns(["gone"], async (openDb, remove) => {
      await remove("gone")
      const offers = { KXBTC15M: many(LEAST_LOOKS, () => 700) }
      expect(await measure(store, openDb)).toEqual(offers)
      const saved = (await looksDocument(VIEWER).load(store)).value
      expect(JSON.stringify(saved)).not.toContain("gone")
    })
  })

  it("throws when nobody can say which runs were deleted, and keeps what was saved", async () => {
    const store = memoryStore()
    await writeLooks(store, PAPER, "run-1", LEAST_LOOKS, 200)
    await measure(store)
    await expect(measure(store, asleep)).rejects.toThrow("asleep")
    expect((await read(store)).KXBTC15M).toHaveLength(LEAST_LOOKS)
  })
})

describe("the sealed weeks of Bitcoin's 15-minute windows", () => {
  const SEALED = Date.UTC(2026, 11, 6)
  /** `LEAST_LOOKS` in one window that closes then. */
  const closing = (closeTs: number, size: number, ticker = "KXBTC15M-X") =>
    many(LEAST_LOOKS, (n) => lookAt("run-1", n, size, { closeTs, ticker }))

  it("are neither measured nor saved, and everything else is", async () => {
    const store = memoryStore()
    await writeLines(store, PAPER, [
      ...closing(SEALED, 200, "KXBTC15M-A"),
      ...closing(SEALED + 1, 777, "KXBTC15M-B"),
      ...closing(SEALED + 1, 300, "KXETH15M-X"),
      ...closing(SEALED + 1, 400, "KXBTCD-X"),
    ])
    const open = {
      KXBTC15M: many(LEAST_LOOKS, () => 200),
      KXETH15M: many(LEAST_LOOKS, () => 300),
      KXBTCD: many(LEAST_LOOKS, () => 400),
    }
    expect(await measure(store)).toEqual(open)
    expect(await read(store)).toEqual(open)
    const saved = (await looksDocument(VIEWER).load(store)).value
    expect(JSON.stringify(saved)).not.toContain("777")
    // The log that the bot itself reads has them all.
    expect((await readSignals(store, PAPER, 1)).length).toBe(4 * LEAST_LOOKS)
  })

  it("are left out of a document that does not say when a market closes", async () => {
    const store = memoryStore()
    const looks = many(LEAST_LOOKS, () => ({ size: 777, runs: ["run-1"] }))
    await looksDocument(VIEWER).save(store, {
      ts: NOW,
      looks: { KXBTC15M: looks, KXETH15M: looks },
    })
    expect(Object.keys(await read(store))).toEqual(["KXETH15M"])
    seal.result = "made up"
    expect(Object.keys(await read(store))).toEqual(["KXBTC15M", "KXETH15M"])
  })

  it("count from the next measurement on once the result of the test is recorded", async () => {
    const store = memoryStore()
    await writeLines(store, PAPER, closing(SEALED + 1, 777))
    expect(await measure(store)).toEqual({})
    seal.result = "made up"
    expect((await measure(store)).KXBTC15M).toHaveLength(LEAST_LOOKS)
  })
})

describe("readOffers", () => {
  it("gives nothing of a run that was deleted after the job measured it", async () => {
    const store = memoryStore()
    await writeLooks(store, PAPER, "gone", LEAST_LOOKS, 200)
    await writeLines(
      store,
      PAPER,
      many(LEAST_LOOKS, (n) => lookAt("kept", 500 + n, 700))
    )
    await withRuns(["gone", "kept"], async (openDb, remove) => {
      await measure(store, openDb)
      expect((await read(store, openDb)).KXBTC15M).toHaveLength(2 * LEAST_LOOKS)
      await remove("gone")
      expect(await read(store, openDb)).toEqual({
        KXBTC15M: many(LEAST_LOOKS, () => 700),
      })
      await remove("kept")
      expect(await read(store, openDb)).toEqual({})
    })
  })

  it("throws when nobody can say which runs were deleted", async () => {
    const store = memoryStore()
    await writeLooks(store, PAPER, "run-1", LEAST_LOOKS, 200)
    await measure(store)
    await expect(read(store, asleep)).rejects.toThrow("asleep")
  })

  it("knows nothing where no bot ran, or where the document is damaged", async () => {
    const store = memoryStore()
    expect(await read(store, asleep)).toEqual({})
    expect(await measure(store)).toEqual({})
    await store.write(
      `strategies/${VIEWER.userId}/scores/offers.json`,
      new TextEncoder().encode(
        '{"ts":1,"looks":{"KXBTC15M":[{"size":-5,"runs":["run-1"]}]}}'
      )
    )
    expect((await looksDocument(VIEWER).load(store)).value).toBe(null)
    expect(await read(store)).toEqual({})
  })
})
