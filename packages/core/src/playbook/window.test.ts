import { describe, expect, it } from "vitest"
import type { MarketBars } from "../backtest"
import { PARTS } from "../learning/trust"
import type { PlaybookRule } from "../playbook"
import { BOT_REACTION } from "../rule"
import type { Rule } from "../rule"
import { barsFrom, OPEN, ruleWith } from "../sim/testing"
import { CENT } from "../units"
import { HOURLY_PLAYBOOK_RULES } from "./defaults"
import { netOf } from "./memory"
import { playEvent, playWindow } from "./window"

const MINUTE = 60_000

const named = (id: string, rule: Rule): PlaybookRule => ({ id, name: id, rule })

/** Fifteen minutes in which nothing changes. YES costs `ask` cents and wins. */
const quiet = (ask: number, changes: Partial<MarketBars> = {}): MarketBars =>
  barsFrom(
    Array.from({ length: 15 }, () => [ask - 1, ask] as const),
    { expectedMove: 0.002, ...changes }
  )

describe("playWindow", () => {
  it("trades on our own odds as they were at the end of each minute", () => {
    const sixth = quiet(50, {
      odds: Uint16Array.from({ length: 15 }, (_, i) => (i < 5 ? 0 : 7_000)),
    })
    const edge = (odds: "model" | "blended"): Rule =>
      ruleWith({ entry: { kind: "edge", minEdge: 5, odds } })
    const rules = [named("own", edge("model")), named("both", edge("blended"))]
    expect(playWindow(sixth, rules, []).trades.get("both")).toEqual([])
    // Trusted fully in minutes 7 to 9, and not at all before.
    const trust = PARTS.map((_, i) => ({ share: i === 2 ? 1 : 0, error: 0 }))
    const { trades } = playWindow(sixth, rules, trust)
    expect(trades.get("both")?.map(({ entryTs }) => entryTs)).toEqual([
      OPEN + 7 * MINUTE + BOT_REACTION.delayMs,
    ])
    expect(trades.get("own")).toMatchObject([
      {
        side: "yes",
        entryTs: OPEN + 6 * MINUTE + BOT_REACTION.delayMs,
        entryPrice: 50 * CENT,
        exit: "result",
      },
    ])
  })

  it("has every rule trade on its own, and says so when one did not", () => {
    const rules = [
      // Nobody recorded when news was due, so a rule that waits for it to pass trades all the time.
      named("up", ruleWith({ filters: { skipNews: true } })),
      named("down", ruleWith({ entry: { kind: "always", side: "no" } })),
      named("cheap", ruleWith({ filters: { price: { min: 1, max: 20 } } })),
    ]
    const { openTs, closeTs, expectedMove, trades } = playWindow(
      quiet(50),
      rules,
      []
    )
    expect({ openTs, closeTs, expectedMove }).toEqual({
      openTs: OPEN,
      closeTs: OPEN + 15 * MINUTE,
      expectedMove: 0.002,
    })
    // 1.75 cents of fee on each contract, 100 to a contract.
    expect(trades.get("up")).toMatchObject([{ pnl: (5_000 - 175) * 100 }])
    expect(trades.get("down")).toMatchObject([{ pnl: -(5_100 + 175) * 100 }])
    expect(trades.get("cheap")).toEqual([])
  })

  it("keeps rules for other contracts out of it, and pays what a contract can cost", () => {
    const rules = [
      named("window", ruleWith({ filters: { price: { min: 1, max: 99 } } })),
      named(
        "hour",
        ruleWith({ market: "above", filters: { price: { min: 1, max: 99 } } })
      ),
    ]
    const paid = (kind: MarketBars["kind"], ask: number) =>
      Array.from(
        playWindow(quiet(ask, { kind }), rules, []).trades,
        ([id, made]) => [id, made.map(({ entryPrice }) => entryPrice)]
      )
    expect(paid("updown", 95.5)).toEqual([["window", [9_550]]])
    expect(paid("above", 95)).toEqual([["hour", [9_500]]])
    // Hourly contracts have no price between two whole cents.
    expect(paid("above", 95.5)).toEqual([["hour", []]])
  })
})

describe("playEvent", () => {
  /**
   * An hour of one price level that costs `ask` cents and trades down to `low` in its
   * 12th minute. The rule has a bid out then: with a look a minute it bids for one
   * minute in three, from the sixth on.
   */
  const level = (ask: number, low: number, result: "yes" | "no") =>
    barsFrom(
      Array.from({ length: 60 }, (_, i) =>
        i === 11
          ? ([ask - 1, ask, low, ask] as const)
          : ([ask - 1, ask] as const)
      ),
      { kind: "above", expectedMove: 0.004, result }
    )
  const patient = HOURLY_PLAYBOOK_RULES.filter(
    ({ id }) => id === "patient-favorite"
  )

  it("counts all price levels of an hour as one result", () => {
    // Bids of 79 and 69 cents, both traded through. One wins, one loses, and neither pays a fee.
    const hour = playEvent(
      [level(80, 78, "yes"), level(70, 68, "no")],
      patient,
      []
    )
    const made = hour?.trades.get("patient-favorite") ?? []
    expect(made.map(({ entryPrice }) => entryPrice)).toEqual([
      79 * CENT,
      69 * CENT,
    ])
    expect(made.every(({ waited, fees }) => waited && fees === 0)).toBe(true)
    expect(netOf(made)).toBe(((21 - 69) / 2) * CENT)
    expect(hour).toMatchObject({
      openTs: OPEN,
      closeTs: OPEN + 60 * MINUTE,
      expectedMove: 0.004,
    })
  })

  it("does not fill a bid that was only touched, and has nothing to say without a market", () => {
    const touched = playEvent([level(80, 79, "yes")], patient, [])
    expect(touched?.trades.get("patient-favorite")).toEqual([])
    expect(playEvent([], patient, [])).toBeNull()
  })
})
