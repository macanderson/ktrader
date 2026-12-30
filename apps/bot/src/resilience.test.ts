/** What the bot does when something goes wrong for a moment: it must not end its run over it, and it must come back by itself. */
import type { Position } from "@ktrader/core"
import { stopBot } from "@ktrader/db"
import { afterEach, describe, expect, it } from "vitest"

import { bench, market, ruleWith, TICK_MS } from "./testing/bench"
import { A, setUp, stopAll, WAIT } from "./testing/exchange-desk"

afterEach(stopAll)
const TICKER = "TEST-1"

describe("the comparison of the positions with the exchange", () => {
  it("does not count one list twice when the save of its look fails", async () => {
    const desk = bench()
    const trader = desk.trader("a")
    desk.list(market())
    desk.quote(TICKER, 48, 50)
    await desk.arm(ruleWith())
    // From here on the heartbeat saves the books in the same look that takes in the exchange's positions.
    await desk.run(40_000)
    expect(desk.sends).toHaveLength(1)
    const [gateway] = desk.gateways
    if (!gateway) throw new Error("No gateway was opened.")

    // One list that trails: it does not have the trade yet. The save of the look that takes it fails once.
    const answer = gateway.positions.bind(gateway)
    const swap = desk.store.compareAndSwap.bind(desk.store)
    let asked = 0
    let failed = 0
    gateway.positions = () => {
      gateway.positions = answer
      asked += 1
      return Promise.resolve<Position[]>([])
    }
    let failing = false
    desk.store.compareAndSwap = (name, body, expected) => {
      if (!failing || !name.endsWith("/state.json"))
        return swap(name, body, expected)
      failing = false
      failed += 1
      return Promise.reject(new Error("The store did not answer."))
    }
    while (asked === 0) await desk.run(TICK_MS)
    failing = true
    await desk.run(TICK_MS)
    expect(failed).toBe(1)
    await desk.run(20_000)
    expect(trader.state?.run).toMatchObject({ endedTs: null, stopReason: null })
  })
})

describe("the start of a run", () => {
  it("goes on when one request for the order group gets lost", async () => {
    const desk = await setUp("real")
    desk.show(A, 45, 47)
    const trader = desk.trader("a")
    await desk.arm(WAIT)
    await desk.until(() => {
      expect(desk.exchange.floor.resting()).toHaveLength(1)
    })
    await stopBot(desk.store, desk.owner, desk.clock.now())
    await desk.until(async () => {
      expect((await desk.status())?.state).toBe("off")
    })
    const before = trader.state?.run?.id
    desk.exchange.trouble("POST /portfolio/order_groups/create", {
      kind: "answer lost",
    })
    await desk.arm(WAIT)
    await desk.until(() => {
      expect(trader.state?.run?.id).not.toBe(before)
    })
    await desk.pass(1_000)
    expect(trader.state?.run).toMatchObject({ endedTs: null, stopReason: null })
    expect(desk.exchange.floor.resting()).toHaveLength(1)
  })
})
