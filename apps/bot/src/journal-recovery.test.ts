/** What recovery puts into books that do not know an order: what counts, and what is not asked for. */
import type { MarketSpec } from "@ktrader/core"
import { CONTRACT } from "@ktrader/core"
import { NEW_RULE_STATE } from "@ktrader/core/sim/rule-engine"
import { ruleKey } from "@ktrader/core/plan-legs"
import type { BotSaved } from "@ktrader/db"
import { memoryStore, readBotState } from "@ktrader/db"
import type { OrderReport } from "@ktrader/kalshi/order-wire"
import { NOON } from "@ktrader/kalshi/testing/markets"
import { afterEach, describe, expect, it } from "vitest"

import {
  bookRecovery,
  kalshiBookkeeper,
  withLostOrders,
} from "./journal-recovery"
import { market } from "./testing/bench"
import { dollars } from "./testing/shared-account"
import { A, setUp, stopAll, TAKE } from "./testing/exchange-desk"

afterEach(async () => {
  await stopAll()
})

/** Books with a run that is on, whose rule trades once a minute. */
async function running(): Promise<{
  saved: BotSaved
  runId: string
  spec: MarketSpec
}> {
  const desk = await setUp()
  desk.show(A, 45, 85)
  desk.trader("a")
  await desk.arm({ ...TAKE, every: 60, maxEntries: 14 })
  await desk.until(async () => {
    expect((await desk.status())?.state).toBe("running")
  })
  const { saved } = await readBotState(desk.store, desk.owner)
  if (!saved?.run) throw new Error("There is no run.")
  // Nothing was traded, so the books do not hold the market yet.
  const spec = market({ ticker: A, closeTs: NOON + 14 * 60_000 })
  return { saved, runId: saved.run.id, spec }
}

const report = (
  clientId: string | null,
  changes: Partial<OrderReport> = {}
): OrderReport => ({
  orderId: `o-${clientId}`,
  clientId,
  ticker: A,
  book: "bid",
  price: 4_700,
  qty: 2 * CONTRACT,
  filledQty: 0,
  isOpen: false,
  fees: 0,
  createdTs: null,
  expiresTs: null,
  ...changes,
})

describe("orders that the books do not know", () => {
  it("are put in when they can still matter, and use up their numbers either way", async () => {
    const { saved, runId, spec } = await running()
    const createdTs = spec.closeTs - 300_000
    const { saved: whole, count } = await withLostOrders(
      saved,
      [
        report(`${runId}-${A}-4`, { createdTs, isOpen: true }),
        // The same turn: it counts once.
        report(`${runId}-${A}-5`, { createdTs, filledQty: CONTRACT }),
        report(`${runId}x-${A}-900`, { filledQty: CONTRACT }),
        report("another-bot-1"),
        report(null),
      ],
      () => Promise.resolve(spec)
    )
    expect(count).toBe(3)
    expect(Object.keys(whole.ledger).sort()).toEqual(
      [`${runId}-${A}-4`, `${runId}-${A}-5`, `${runId}x-${A}-900`].sort()
    )
    expect(whole.ledger[`${runId}-${A}-4`]?.order.status).toBe("unknown")
    expect(whole.ledger[`${runId}x-${A}-900`]?.order.reduceOnly).toBe(true)
    const [rule, ...others] = Object.values(whole.rules)
    expect(others).toEqual([])
    expect(rule).toEqual({ ...NEW_RULE_STATE, entries: 1, sent: 5 })
    expect(Object.keys(whole.rules)).toEqual([ruleKey(null, A)])
  })

  it("do not ask for a market that nothing needs", async () => {
    const { saved, spec } = await running()
    const old = { ...saved, markets: {} }
    const asked: string[] = []
    // An order of a run that is over, which ended with nothing filled.
    const past: BotSaved = {
      ...old,
      run: saved.run && { ...saved.run, id: "new" },
    }
    const { count } = await withLostOrders(
      past,
      [report(`new-${A}-1`, { isOpen: true, ticker: "GONE" })],
      (ticker) => {
        asked.push(ticker)
        return Promise.resolve(spec)
      }
    )
    expect([count, asked]).toEqual([1, ["GONE"]])
    const over = await withLostOrders(
      { ...old, run: saved.run && { ...saved.run, rule: TAKE } },
      [report(`${saved.run?.id}x-GONE-9`, { ticker: "GONE" })],
      () => Promise.reject(new Error("Nobody should ask."))
    )
    expect(over.count).toBe(1)
    expect(over.saved.ledger).toEqual(old.ledger)
  })

  it("leave paper books as they are, and say so", async () => {
    const { saved } = await running()
    const said: string[] = []
    const recover = bookRecovery({
      bookkeeper: () => Promise.reject(new Error("Nobody should ask.")),
      log: (_level, message) => void said.push(message),
    })
    const shelf = memoryStore()
    const text = JSON.stringify({ ...saved, mode: "paper" })
    const owner = { userId: "owner", role: "owner" } as const
    await shelf.write("bot/owner/state.json", text)
    expect(await recover(text, { owner, savedTs: 1, leaseUntil: 2 })).toBe(text)
    expect(said).toEqual([expect.stringContaining("Paper orders")])
  })
})

describe("the orders that Kalshi is asked for", () => {
  it("are those of the subaccount that real money trades in", async () => {
    const desk = await setUp("real")
    const { floor, credentials, hosts } = desk.exchange
    floor.openSubaccount(3, dollars(100))
    desk.show(A, 45, 47)
    floor.place({
      clientId: "ours",
      ticker: A,
      book: "bid",
      price: 1_000,
      qty: CONTRACT,
      tif: "gtc",
      postOnly: false,
      reduceOnly: false,
      expiresTs: null,
      groupId: null,
      subaccount: 3,
    })
    const found = async (subaccount: number | undefined) => {
      const bookkeeper = kalshiBookkeeper(
        credentials,
        hosts,
        desk.clock.now,
        subaccount
      )
      return (await bookkeeper.orders(0, 0)).map(({ clientId }) => clientId)
    }
    expect(await found(3)).toEqual(["ours"])
    expect(await found(undefined)).toEqual([])
  })
})
