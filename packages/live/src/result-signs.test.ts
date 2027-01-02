import { WAITING_AT_TARGET } from "@ktrader/core/orders"
import { FAVORITES } from "@ktrader/core/rules/favorites"
import { describe, expect, it } from "vitest"
import { memoryStore, ownerOfBot, readSignals } from "@ktrader/db"

import { roundsOf } from "./result-signs"
import { addSignals, closeAt, OWNER, windowTicker } from "./testing/bot-log"

describe("roundsOf", () => {
  it("has no sale that waits at the target in a round, and does not wait for its end", async () => {
    const store = memoryStore()
    const bot = { id: "paper", side: "paper" } as const
    const closeTs = closeAt(1)
    const ticker = windowTicker("KXETH15M", closeTs)
    await addSignals(store, [
      { ticker, closeTs },
      { ticker, closeTs, side: "no", paid: null, isOver: false },
    ])
    const entries = (await readSignals(store, ownerOfBot(OWNER, bot))).map(
      (entry) =>
        entry.line.kind === "signal" && entry.line.side === "no"
          ? { ...entry, line: { ...entry.line, reason: WAITING_AT_TARGET } }
          : entry
    )
    const rounds = roundsOf({ side: "paper" }, entries, () => FAVORITES)
    expect(rounds).toHaveLength(1)
    expect(rounds[0]?.signals.map(({ line }) => line.side)).toEqual(["yes"])
    expect(rounds[0]?.isOver).toBe(true)
  })
})
