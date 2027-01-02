import type { LedgerTransfer } from "@ktrader/core/records/statement-cash"
import { describe, expect, it } from "vitest"

import { memoryStore } from "./blob"
import {
  changeEntered,
  type FreshHistory,
  keepHistory,
  type KeptFill,
  KeptHistoryError,
  readKeptHistory,
  thinned,
} from "./statement-kept"
import { tenantDocuments, tenantFolder } from "./tenant-documents"
import type { Viewer } from "./viewer"

const ONE: Viewer = { userId: "one", role: "member", accountId: "one" }
const TWO: Viewer = { userId: "two", role: "member", accountId: "two" }
const NOW = Date.UTC(2027, 0, 2, 12)

const fill = (id: string, more: Partial<KeptFill> = {}): KeptFill => ({
  ...{ id, orderId: `o-${id}`, ticker: "TEST-A", book: "bid", price: 4_000 },
  ...{ qty: 100, fee: 0, maker: false, ts: NOW, subaccount: null },
  ...{ by: "bot", clientId: "run-1", ...more },
})
const payment = (
  id: string,
  more: Partial<LedgerTransfer> = {}
): LedgerTransfer => ({
  ...{ id, kind: "deposit", ts: NOW, amount: 5_000_000, fee: 0 },
  ...{ method: "ach", state: "waiting", ...more },
})
const fresh = (more: Partial<FreshHistory> = {}): FreshHistory => ({
  ...{ fills: [], settlements: [], transfers: [], look: null, readTs: NOW },
  ends: {},
  ...more,
})

describe("the history that is kept for statements", () => {
  it("is empty before the first reading, and then all that was ever read", async () => {
    const store = memoryStore()
    expect(await readKeptHistory(store, ONE)).toEqual({
      ...{ fills: [], settlements: [], transfers: [], entered: [], looks: [] },
      ends: {},
      readTs: 0,
    })
    await keepHistory(
      store,
      ONE,
      fresh({
        fills: [fill("a", { ts: Date.UTC(2026, 11, 31, 23) }), fill("b")],
        settlements: [{ ticker: "TEST-A", ts: NOW, result: "yes", paid: 7 }],
        transfers: [payment("d")],
        look: { ts: NOW, cash: 12 },
        ends: { "TEST-B": { result: "no", ts: NOW } },
      })
    )
    // The exchange lists nothing of it any more, and says how the payment went.
    await keepHistory(
      store,
      ONE,
      fresh({ transfers: [payment("d", { state: "done" })], readTs: NOW + 1 })
    )
    const kept = await readKeptHistory(store, ONE)
    expect(kept.fills.map(({ id }) => id).sort()).toEqual(["a", "b"])
    expect(kept.settlements).toHaveLength(1)
    expect(kept.transfers).toEqual([payment("d", { state: "done" })])
    expect(kept).toMatchObject({
      ...{ looks: [{ cash: 12 }], readTs: NOW + 1 },
      ends: { "TEST-B": { result: "no" } },
    })
    const { documents } = await store.list("statements/one/")
    expect(documents.map(({ name }) => name)).toEqual([
      "statements/one/fills/2026-12.json",
      "statements/one/fills/2027-01.json",
      "statements/one/money.json",
    ])
  })

  it("saves the oldest month first, so that a save that breaks off loses nothing", async () => {
    const store = memoryStore()
    let saves = 0
    const breaking = {
      ...store,
      compareAndSwap: (...of: Parameters<typeof store.compareAndSwap>) =>
        (saves += 1) > 1
          ? Promise.reject(new Error("The server stopped."))
          : store.compareAndSwap(...of),
    }
    // The exchange lists the newest first.
    const fills = [
      fill("new"),
      fill("old", { ts: Date.UTC(2026, 10, 3) }),
      fill("middle", { ts: Date.UTC(2026, 11, 3) }),
    ]
    await expect(keepHistory(breaking, ONE, fresh({ fills }))).rejects.toThrow(
      "stopped"
    )
    // The next reading asks from the newest kept fill on, and everything after it is still to come.
    expect(
      (await readKeptHistory(store, ONE)).fills.map(({ id }) => id)
    ).toEqual(["old"])
  })

  it("keeps both rows of a market that two subaccounts held, also when they are read again", async () => {
    const store = memoryStore()
    const rows = [1, 1].map((paid) => ({
      ...{ ticker: "TEST-A", ts: NOW, paid },
      result: "yes" as const,
    }))
    await keepHistory(store, ONE, fresh({ settlements: rows }))
    await keepHistory(store, ONE, fresh({ settlements: rows }))
    expect((await readKeptHistory(store, ONE)).settlements).toEqual(rows)
  })

  it("keeps the first and the last of readings that found the same", () => {
    const looks = [5, 5, 5, 7, 7, 5].map((cash, ts) => ({ ts, cash }))
    expect(thinned(looks).map(({ ts }) => ts)).toEqual([0, 2, 3, 4, 5])
  })

  it("is each tenant's own, and what one enters is not in the other's", async () => {
    const all = memoryStore()
    for (const who of [ONE, TWO]) {
      const store = tenantDocuments(all, who)
      await keepHistory(store, who, fresh({ fills: [fill(who.userId)] }))
      await changeEntered(store, who, (entered) => [
        ...entered,
        payment(`by-${who.userId}`, { kind: "interest", source: "entered" }),
      ])
    }
    for (const who of [ONE, TWO]) {
      const kept = await readKeptHistory(tenantDocuments(all, who), who)
      expect(kept.fills.map(({ id }) => id)).toEqual([who.userId])
      expect(kept.entered.map(({ id }) => id)).toEqual([`by-${who.userId}`])
    }
    await expect(
      readKeptHistory(tenantDocuments(all, ONE), TWO)
    ).rejects.toThrow()
  })

  it("never writes over what it cannot read", async () => {
    const store = memoryStore()
    const name = `${tenantFolder("statements", ONE)}money.json`
    await store.write(name, '{"entered":"?"}')
    await expect(readKeptHistory(store, ONE)).rejects.toThrow(KeptHistoryError)
    await expect(keepHistory(store, ONE, fresh())).rejects.toThrow(
      KeptHistoryError
    )
    await expect(changeEntered(store, ONE, () => [])).rejects.toThrow(
      KeptHistoryError
    )
    expect(new TextDecoder().decode((await store.read(name))?.body)).toBe(
      '{"entered":"?"}'
    )
  })
})
