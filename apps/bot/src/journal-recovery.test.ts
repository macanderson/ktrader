/** What recovery puts into books that do not know an order: what counts, and what is not asked for. */
import type { MarketSpec } from "@ktrader/core"
import { CONTRACT, UNKNOWN_SHARD } from "@ktrader/core"
import { tallyKey } from "@ktrader/core/edge-track"
import { flatPosition } from "@ktrader/core/risk/account"
import { LADDER_ABOVE_98 } from "@ktrader/core/rules/ladder-above-98"
import { NEW_RULE_STATE } from "@ktrader/core/sim/rule-engine"
import { ruleKey } from "@ktrader/core/plan-legs"
import type { BotSaved } from "@ktrader/db"
import { memoryStore, readBotState } from "@ktrader/db"
import type { OrderReport } from "@ktrader/kalshi/order-wire"
import { NOON, windowSpec } from "@ktrader/kalshi/testing/markets"
import { afterEach, describe, expect, it } from "vitest"

import {
  bookRecovery,
  kalshiBookkeeper,
  withLostOrders,
} from "./journal-recovery"
import { noteBought, noteOpening, settleEdge } from "./edge"
import type { EdgeBooks } from "./edge"
import { booksOf, shardOf } from "./saved"
import { market } from "./testing/bench"
import { dollars } from "./testing/shared-account"
import { A, setUp, stopAll, TAKE } from "./testing/exchange-desk"
import { hourAt, QUARTER, strikeAt } from "./testing/ladder"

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

  it("leave their market out of the measure of the edge, because nobody knows what the rule expected of them", async () => {
    const { saved, runId, spec } = await running()
    const { run } = saved
    if (!run) throw new Error("There is no run.")
    const [known, lost] = [`${runId}-${A}-1`, `${runId}-${A}-2`]
    const key = tallyKey(run.mode, run.rule)
    const noted = noteOpening(booksOf(saved).books.edge, known, key, 100_000)
    const buys = (books: EdgeBooks, clientId: string, before: boolean) =>
      noteBought(books, { ticker: A, runId, clientId, qty: CONTRACT }, before)
    const position = { ...flatPosition(A), qty: 2 * CONTRACT, cost: 940_000 }
    const settle = (books: EdgeBooks) =>
      settleEdge(books, A, { [runId]: position }, "yes", spec.closeTs, 30)
    // Whether the first order had filled in the last copy of the books or not.
    for (const edge of [buys(noted, known, false), noted]) {
      const books = { ...saved, edge }
      const { saved: whole } = await withLostOrders(
        books,
        [report(lost, { filledQty: CONTRACT })],
        () => Promise.resolve(spec)
      )
      const first = edge === noted ? buys(whole.edge, known, false) : whole.edge
      const both = buys(first, lost, true)
      expect(both.open[A]?.[runId]).toMatchObject({ key, mixed: true })
      expect(settle(both).tallies).toEqual({})
    }
    // The run has ended, and what it bought still waits for its result.
    const past = `${runId}-old`
    const bought = noteBought(
      noteOpening(noted, `${past}-${A}-1`, "its tally", 100_000),
      {
        ticker: A,
        runId: past,
        clientId: `${past}-${A}-1`,
        qty: CONTRACT,
      },
      false
    )
    const pastRuns = [{ row: { id: past, startedTs: 1 }, isSaved: true }]
    const { saved: whole } = await withLostOrders(
      Object.assign({ ...saved, edge: bought }, { pastRuns }),
      [report(`${past}-${A}-2`, { filledQty: CONTRACT })],
      () => Promise.resolve(spec)
    )
    expect(whole.edge.orders[`${past}-${A}-2`]).toEqual({
      key: "its tally",
      edge: null,
    })
  })

  it("count for the hour that a ladder rule trades, on whichever strike each of them was", async () => {
    const { saved, runId } = await running()
    const hour = hourAt()
    const [low, high] = [strikeAt(49_900), strikeAt(50_100)]
    const minute = (n: number) => ({ createdTs: QUARTER + n * 60_000 })
    const { saved: whole, count } = await withLostOrders(
      { ...saved, run: saved.run && { ...saved.run, rule: LADDER_ABOVE_98 } },
      [
        report(`${runId}-${low}-1`, { ticker: low, ...minute(3) }),
        // It was given back after a refusal for want of money, and sent again in the same minute.
        report(`${runId}-${low}-2`, { ticker: low, ...minute(3) }),
        report(`${runId}-${high}-3`, { ticker: high, ...minute(5) }),
      ],
      (ticker) =>
        Promise.resolve(hour.find((spec) => spec.ticker === ticker) ?? null)
    )
    expect(count).toBe(3)
    expect(whole.rules).toEqual({
      [ruleKey(null, "HOURLY-1")]: { ...NEW_RULE_STATE, entries: 2, sent: 3 },
    })
  })

  it("take the books to the exchange that the newest of them went to", async () => {
    const { saved, runId, spec } = await running()
    const at = (n: number, ticker: string) =>
      report(`${runId}-${ticker}-${n}`, {
        ticker,
        createdTs: spec.openTs + n * 1_000,
        isOpen: true,
      })
    const found = async (
      reports: readonly OrderReport[],
      shards: Record<string, number>,
      books: Parameters<typeof withLostOrders>[0] = saved
    ) => {
      const { saved: whole } = await withLostOrders(books, reports, (ticker) =>
        Promise.resolve({ ...spec, ticker, shard: shards[ticker] ?? 2 })
      )
      return shardOf(whole)
    }
    const both = [at(7, "NEXT"), at(4, A)]
    expect(await found(both, { NEXT: 5 })).toBe(5)
    // Books that are on it already, and nothing new.
    expect(await found([], {}, { ...saved, shard: 5 })).toBe(5)
    expect(await found(both, { [A]: 5 }, { ...saved, shard: 5 })).toBe(2)
    expect(await found(both, { NEXT: UNKNOWN_SHARD })).toBe(2)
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

  it("are those of the account that the books are about", async () => {
    const { saved } = await running()
    const owner = { userId: "owner", role: "owner" } as const
    const asked: (number | undefined)[] = []
    const recover = bookRecovery({
      bookkeeper: (_mode, { subaccount }) => {
        asked.push(subaccount)
        return Promise.resolve({
          orders: () => Promise.resolve([]),
          market: () => Promise.resolve(null),
        })
      },
      log: () => undefined,
    })
    for (const books of [saved, { ...saved, subaccount: 3 }])
      await recover(JSON.stringify(books), {
        owner,
        savedTs: 1,
        leaseUntil: 2,
      })
    expect(asked).toEqual([undefined, 3])
  })

  it("are those of all of Kalshi's exchanges, because the bot may have gone to another one", async () => {
    const desk = await setUp("real")
    const { floor, credentials, hosts } = desk.exchange
    const there = windowSpec(NOON, { ticker: "THERE", shard: 5 })
    desk.list(there)
    floor.deposit(dollars(10), 5)
    for (const ticker of [A, there.ticker])
      floor.place({
        clientId: ticker,
        ticker,
        book: "bid",
        price: 1_000,
        qty: CONTRACT,
        tif: "gtc",
        postOnly: false,
        reduceOnly: false,
        expiresTs: null,
        groupId: null,
      })
    const bookkeeper = kalshiBookkeeper(
      credentials,
      hosts,
      desk.clock.now,
      undefined
    )
    const found = await bookkeeper.orders(0, 0)
    expect(found.map(({ clientId }) => clientId).sort()).toEqual(
      [A, there.ticker].sort()
    )
  })

  it("take books that name no exchange to the one of the market that was traded", async () => {
    const { saved, runId } = await running()
    expect(saved).not.toHaveProperty("shard")
    const desk = await setUp("real")
    const { exchange, clock } = desk
    const there = windowSpec(NOON, { ticker: "THERE", shard: 5 })
    desk.list(there)
    exchange.floor.deposit(dollars(10), 5)
    exchange.floor.place({
      clientId: `${runId}-${there.ticker}-1`,
      ticker: there.ticker,
      book: "bid",
      price: 1_000,
      qty: CONTRACT,
      tif: "gtc",
      postOnly: false,
      reduceOnly: false,
      expiresTs: null,
      groupId: null,
    })
    const recover = bookRecovery({
      bookkeeper: () =>
        Promise.resolve(
          kalshiBookkeeper(
            exchange.credentials,
            exchange.hosts,
            clock.now,
            undefined
          )
        ),
      log: () => undefined,
    })
    const owner = { userId: "owner", role: "owner" } as const
    const shelf = memoryStore()
    const lost = { owner, savedTs: NOON, leaseUntil: NOON }
    await shelf.write(
      "bot/owner/state.json",
      await recover(JSON.stringify({ ...saved, mode: "live" }), lost)
    )
    const { saved: whole } = await readBotState(shelf, owner)
    if (!whole) throw new Error("There are no books.")
    expect(Object.keys(whole.ledger)).toEqual([`${runId}-${there.ticker}-1`])
    expect(whole.markets[there.ticker]?.shard).toBe(5)
    expect(shardOf(booksOf(whole).books)).toBe(5)
  })
})
