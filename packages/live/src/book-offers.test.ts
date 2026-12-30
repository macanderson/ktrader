import { DEFAULT_LIMITS, defaultPlan, type SignalLine } from "@ktrader/core"
import {
  type BotOwner,
  chainSignal,
  type Db,
  deletePaperRun,
  type DocumentStore,
  memoryStore,
  NO_SIGNALS,
  saveBotHistory,
  type Viewer,
} from "@ktrader/db"
import { ensureSchema } from "@ktrader/db/client"
import { openTestDatabase } from "@ktrader/db/testing/database"
import { describe, expect, it } from "vitest"

import {
  LEAST_LOOKS,
  measureOffers,
  MOST_LOOKS,
  offersIn,
  offersDocument,
  readOffers,
} from "./book-offers"
import { lookAt, writeLines, writeLooks } from "./testing/looks"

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

const measure = (
  store: DocumentStore,
  openDb: () => Promise<Db | null> = () => Promise.resolve(null)
) => measureOffers(store, VIEWER, openDb, NOW)

describe("offersIn", () => {
  it("takes what the side that the bot wanted to buy had at the best price", () => {
    const looks = [
      ...many(LEAST_LOOKS, (n) => lookAt("run-1", n, 100 + n)),
      ...many(LEAST_LOOKS, (n) =>
        lookAt("run-1", n, 5000 + n, { side: "no", ticker: `KXETH15M-${n}` })
      ),
    ]
    expect(offersIn(chained(looks))).toEqual({
      KXBTC15M: many(LEAST_LOOKS, (n) => 100 + n),
      KXETH15M: many(LEAST_LOOKS, (n) => 5000 + n),
    })
  })

  it("counts one look for strategies that saw the same quote, and none where nothing was offered", () => {
    const looks = many(LEAST_LOOKS, (n) => lookAt("run-1", n, 300))
    const twice = looks.map((look) => ({ ...look, leg: "other" }))
    const none = many(50, (n) => lookAt("run-1", 1000 + n, 0))
    expect(offersIn(chained([...looks, ...twice, ...none]))).toEqual({
      KXBTC15M: many(LEAST_LOOKS, () => 300),
    })
  })

  it("leaves out a series with too few looks, and keeps the newest of many", () => {
    const few = many(LEAST_LOOKS - 1, (n) => lookAt("run-1", n, 300))
    expect(offersIn(chained(few))).toEqual({})
    const lots = many(MOST_LOOKS + 20, (n) => lookAt("run-1", n, 1 + n))
    const { KXBTC15M: kept } = offersIn(chained(lots))
    expect(kept).toHaveLength(MOST_LOOKS)
    expect(kept?.at(0)).toBe(21)
    expect(kept?.at(-1)).toBe(MOST_LOOKS + 20)
  })
})

describe("measureOffers", () => {
  it("reads the logs of both bots, and saves what it found for others", async () => {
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
    expect(await readOffers(store, VIEWER)).toEqual(offers)
  })

  it("counts nothing of a run that was deleted", async () => {
    const store = memoryStore()
    await writeLooks(store, PAPER, "gone", LEAST_LOOKS, 200)
    await writeLines(
      store,
      PAPER,
      many(LEAST_LOOKS, (n) => lookAt("kept", 500 + n, 700))
    )
    const test = await openTestDatabase()
    try {
      await ensureSchema(test.db)
      await saveBotHistory(test.db, VIEWER, {
        run: {
          id: "gone",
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
      expect(await deletePaperRun(test.db, VIEWER, "gone")).toBe(true)
      expect(await measure(store, () => Promise.resolve(test.db))).toEqual({
        KXBTC15M: many(LEAST_LOOKS, () => 700),
      })
    } finally {
      await test.close()
    }
  })

  it("throws when nobody can say which runs were deleted, and keeps what was saved", async () => {
    const store = memoryStore()
    await writeLooks(store, PAPER, "run-1", LEAST_LOOKS, 200)
    await measure(store)
    await expect(
      measure(store, () => Promise.reject(new Error("asleep")))
    ).rejects.toThrow("asleep")
    expect((await readOffers(store, VIEWER)).KXBTC15M).toHaveLength(LEAST_LOOKS)
  })

  it("knows nothing where no bot ran, or where the document is damaged", async () => {
    const store = memoryStore()
    expect(await readOffers(store, VIEWER)).toEqual({})
    expect(await measure(store)).toEqual({})
    await store.write(
      `strategies/${VIEWER.userId}/scores/offers.json`,
      new TextEncoder().encode('{"ts":1,"offers":{"KXBTC15M":[-5]}}')
    )
    expect((await offersDocument(VIEWER).load(store)).value).toBe(null)
    expect(await readOffers(store, VIEWER)).toEqual({})
  })
})
