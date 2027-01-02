import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { type DocumentStore, memoryStore } from "./blob"
import { ensureSchema } from "./client"
import { flushJournal, recordMinute } from "./journal"
import { MIGRATIONS } from "./migrations"
import {
  copyPayouts,
  type MarketPayout,
  notedPayouts,
  notePayouts,
  payoutsOf,
  readNotedPayouts,
} from "./payouts"
import { listLegTallies, saveBotHistory } from "./personal"
import { openTestDatabase, type TestDatabase } from "./testing/database"
import { fill, NOW, prediction, run } from "./testing/samples"
import type { Viewer } from "./viewer"

const viewer: Viewer = { userId: "owner", role: "owner" }
const HOUR = 60 * 60_000
const paid = (changes: Partial<MarketPayout> = {}): MarketPayout => ({
  ticker: "ODD",
  eventTicker: "EVENT",
  seriesTicker: "SERIES",
  closeTs: NOW,
  payout: 4_000,
  settledTs: NOW + 1,
  ...changes,
})
/** The tables as they were before the one for payouts. */
const BEFORE = MIGRATIONS.filter(({ tag }) => tag < "0011")

let store: DocumentStore
let test: TestDatabase
beforeEach(async () => {
  store = memoryStore()
  test = await openTestDatabase()
})
afterEach(() => test.close())

/** The result of the one trade in the record, as a page reads it. */
const result = async () => {
  const noted = await notedPayouts(store)
  const [one] = await listLegTallies(test.db, viewer, "paper", {
    noted,
  })
  return one?.result
}
const trade = () =>
  saveBotHistory(test.db, viewer, {
    run: run(),
    fills: [fill({ ticker: "ODD", ts: NOW })],
  })

describe("a trade on a market that was settled between yes and no", () => {
  it("is settled at what it paid, from the note and then from the table", async () => {
    await ensureSchema(test.db)
    await trade()
    expect(await result()).toBeNull()
    await notePayouts(store, [paid()])
    expect(await result()).toBe(4_000)

    // The journal takes it along.
    await recordMinute(store, NOW, { predictions: [prediction({ ts: NOW })] })
    await flushJournal(store, NOW, () => Promise.resolve(test.db))
    expect(await notedPayouts(store)).toEqual(new Map())
    expect(await result()).toBe(4_000)
  })

  it("is settled before the migration too, and its payout is copied once that has run", async () => {
    await ensureSchema(test.db, BEFORE)
    await trade()
    expect(await result()).toBeNull()
    await notePayouts(store, [paid()])
    await recordMinute(store, NOW, { predictions: [prediction({ ts: NOW })] })
    const open = () => Promise.resolve(test.db)
    expect(await flushJournal(store, NOW, open)).toMatchObject({
      status: "done",
      copied: 1,
    })
    expect(await result()).toBe(4_000)

    await ensureSchema(test.db)
    const later = NOW + HOUR
    await recordMinute(store, later, {
      predictions: [prediction({ ts: later })],
    })
    await flushJournal(store, later, open)
    expect(await notedPayouts(store)).toEqual(new Map())
    expect(await result()).toBe(4_000)
  })

  it("can be read inside a transaction before the migration", async () => {
    await ensureSchema(test.db, BEFORE)
    await trade()
    const read = await test.db.transaction(async (tx) => [
      await listLegTallies(tx, viewer, "paper"),
      await listLegTallies(tx, viewer, "paper"),
    ])
    expect(read.map((tallies) => tallies.length)).toEqual([1, 1])
  })
})

describe("the notes", () => {
  it("keep the newest word on a market, and so does the table", async () => {
    await ensureSchema(test.db)
    await notePayouts(store, [paid(), paid({ ticker: "OTHER", payout: 1 })])
    await notePayouts(store, [paid({ payout: 5_000, settledTs: NOW + 9 })])
    expect(await notedPayouts(store)).toEqual(
      new Map([
        ["OTHER", 1],
        ["ODD", 5_000],
      ])
    )
    await copyPayouts(store, test.db)
    // An older word that comes late changes nothing.
    await notePayouts(store, [paid()])
    await copyPayouts(store, test.db)
    expect(await payoutsOf(test.db, ["ODD", "OTHER", "UNKNOWN"])).toEqual(
      new Map([
        ["ODD", 5_000],
        ["OTHER", 1],
      ])
    )
  })

  it("refuse a value that is yes or no", async () => {
    await expect(
      notePayouts(store, [paid({ payout: 10_000 })])
    ).rejects.toThrow("refused to save a broken journal-payouts.json")
    expect(await notedPayouts(store)).toEqual(new Map())
  })
})

it("tells a note that cannot be used from one that is missing or empty", async () => {
  expect(await readNotedPayouts(store)).toEqual(new Map())
  await notePayouts(store, [paid()])
  expect(await readNotedPayouts(store)).toEqual(new Map([["ODD", 4_000]]))
  for (const body of ["[{", '[{"ticker":"ODD"}]']) {
    await store.write("journal-payouts.json", new TextEncoder().encode(body))
    expect(await readNotedPayouts(store)).toBeNull()
    expect(await notedPayouts(store)).toEqual(new Map())
  }
})
