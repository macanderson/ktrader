/**
 * "Move both bots" puts this bot in charge of a run that an older one started. That
 * run has to go on as if nothing had happened: the same run, the same orders for the
 * same prices, and one log without a break. The older one is the bot of 29 December
 * 2026, and its own code wrote both what it left and what it did next.
 *
 * `apps/web/app/api/bot/running-bot.compat.test.ts` is about the time before the move.
 */
import type { MarketSpec, Order } from "@ktrader/core"
import { checkSignalLog } from "@ktrader/db"
import {
  leaveDocuments,
  runningPaperBot,
  runningRealBot,
} from "@ktrader/db/testing/running-bot"
import { afterEach, describe, expect, it } from "vitest"

import { bench } from "./testing/bench"
import { setUp, stopAll } from "./testing/exchange-desk"

const STEP_MS = 2_000
const MINUTE = 60_000

const byTicker = (a: { ticker: string }, b: { ticker: string }): number =>
  a.ticker.localeCompare(b.ticker)

afterEach(stopAll)

/** The stand-in exchange with the group, the orders, and the money that the older bot had there. */
async function exchangeOf(older: ReturnType<typeof runningRealBot>) {
  const desk = await setUp("real")
  const { floor } = desk.exchange
  const { account, groups, ledger } = older.documents[
    "bot/owner/real/state.json"
  ] as {
    account: { cash: number }
    groups: string[]
    ledger: Record<string, { order: Order }>
  }
  const orders = Object.values(ledger).map(({ order }) => order)
  const [first] = orders
  if (!first) throw new Error("The older bot had no order.")
  desk.clock.jump(first.createdTs - desk.clock.now())
  const { id: groupId } = floor.createGroup(Number.MAX_SAFE_INTEGER)
  for (const order of orders) {
    const { ticker, price, qty } = order
    floor.setBook(ticker, { ask: [[price, qty]] })
    floor.place({ ...order, groupId })
  }
  expect({ groups: [groupId], cash: floor.account(0).cash }).toEqual({
    groups,
    cash: account.cash,
  })
  desk.clock.jump(older.leftAt - desk.clock.now())
  await leaveDocuments(desk.store, older)
  return { ...desk, had: orders.length }
}

describe("a bot that goes on with the run of the bot of 29 December 2026", () => {
  it("sends the paper orders that the older one would have sent, in the same run and the same log", async () => {
    const older = runningPaperBot()
    const desk = bench(older.leftAt)
    await leaveDocuments(desk.store, older)
    const before = (await desk.signals()).length
    const trader = desk.trader("new")
    const markets = older.markets as MarketSpec[]
    desk.list(...markets)
    for (const { ticker } of markets) desk.setOdds(ticker, older.odds)

    const lastMs = Math.max(...older.orders.map(({ afterMs }) => afterMs))
    while (desk.now <= older.leftAt + lastMs) {
      const price = older.prices.findLast(
        ([afterMs]) => afterMs <= desk.now - older.leftAt
      )
      if (!price) throw new Error("There is no price for this moment.")
      const [, bid, ask, contracts] = price
      for (const { ticker } of markets) desk.quote(ticker, bid, ask, contracts)
      await desk.run(STEP_MS)
    }

    const added = (await desk.signals()).slice(before).map(({ line }) => line)
    const orders = added.flatMap((line) =>
      line.kind === "signal"
        ? [
            {
              afterMs: line.ts - older.leftAt,
              ticker: line.ticker,
              side: line.side,
              ...(line.order === null
                ? { refused: line.refused }
                : {
                    book: line.order.book,
                    price: line.order.price,
                    qty: line.order.qty,
                  }),
            },
          ]
        : []
    )
    expect(orders).toEqual(older.orders)
    // Nothing was started, stopped, or set by the move.
    expect(
      added.filter(({ kind }) => ["run", "stop", "limits"].includes(kind))
    ).toEqual([])
    expect(await desk.checkLog(trader)).toMatchObject({ ok: true })
    expect(await desk.status()).toMatchObject({
      runId: older.end.runId,
      state: "running",
      problem: null,
      oldSizes: true,
    })
    // Only a bot with real money moves cash. On paper nothing is noted or said of it.
    expect(trader.state).not.toHaveProperty("cashMoves")
    const status = await desk.status()
    for (const key of ["cashElsewhere", "movesCash", "cashStuck"])
      expect(status).not.toHaveProperty(key)
  })

  it("does the same with real money, on what the account holds at the exchange", async () => {
    const older = runningRealBot()
    const desk = await exchangeOf(older)
    const before = (await desk.signals()).length
    for (const [ticker] of older.minutes[0]?.prices ?? [])
      desk.setOdds(ticker, older.odds)
    desk.trader("new")

    let known = desk.had
    for (const { settles, prices, orders } of older.minutes) {
      if (settles) desk.settle(...settles)
      // The strategy takes its turn once a minute.
      desk.clock.jump(MINUTE - (desk.clock.now() % MINUTE) + 1_000)
      for (const price of prices) desk.show(...price)
      await desk.until(async () => {
        const sent = desk.exchange.floor
          .account(0)
          .orders.slice(known)
          .map(({ ticker, book, price, qty }) => ({ ticker, book, price, qty }))
        // The orders of one minute leave together, and either can arrive first.
        expect(sent.sort(byTicker)).toEqual([...orders].sort(byTicker))
        expect(await desk.status()).toMatchObject({ openOrders: [] })
      })
      known += orders.length
    }
    const { held, ...end } = older.end
    await desk.until(async () => {
      expect(await desk.status()).toMatchObject({
        ...end,
        problem: null,
        oldSizes: true,
      })
    })
    for (const [ticker, qty] of Object.entries(held))
      expect(desk.held(ticker)).toBe(qty)
    // One more than the older bot sent would have come by now.
    expect(desk.created()).toHaveLength(known)
    // Nothing was started, stopped, or set by the move.
    expect(
      (await desk.signals())
        .slice(before)
        .filter(({ kind }) => ["run", "stop", "limits"].includes(kind))
    ).toEqual([])
    expect(
      await checkSignalLog(
        desk.store,
        desk.owner,
        (await desk.status())?.signals ?? null
      )
    ).toMatchObject({ ok: true })
  })
})
