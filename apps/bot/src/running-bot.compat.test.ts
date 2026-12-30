/**
 * "Move both bots" puts this bot in charge of a run that an older one started. That
 * run has to go on as if nothing had happened: the same run, the same orders for the
 * same prices, and one log without a break. The older one is the bot of 29 December
 * 2026, and its own code wrote both what it left and what it did next.
 *
 * `apps/web/app/api/bot/running-bot.compat.test.ts` is about the time before the move.
 */
import type { MarketSpec } from "@ktrader/core"
import {
  leaveDocuments,
  runningPaperBot,
} from "@ktrader/db/testing/running-bot"
import { describe, expect, it } from "vitest"

import { bench } from "./testing/bench"

const STEP_MS = 2_000

describe("a bot that goes on with the run of the bot of 29 December 2026", () => {
  it("sends the orders that the older one would have sent, in the same run and the same log", async () => {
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
  })
})
