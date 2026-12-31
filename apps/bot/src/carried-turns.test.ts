import type { Rule } from "@ktrader/core"
import { CONTRACT } from "@ktrader/core"
import { ruleKey } from "@ktrader/core/plan-legs"
import { startOrder } from "@ktrader/core/risk/order-machine"
import { NEW_RULE_STATE } from "@ktrader/core/sim/rule-engine"
import type { RuleState } from "@ktrader/core/sim/rule-engine"
import { describe, expect, it } from "vitest"

import { carriedTurns } from "./carried-turns"
import type { Books } from "./saved"
import { market, OPEN, ruleWith } from "./testing/bench"

/** Buys once in a window, with a bid that goes first. */
const BID = ruleWith({
  every: 60,
  order: { kind: "take", maxSlippage: 10, bidFirst: 5 },
})
const SPEC = market()
const TURN = OPEN + 60_000
/** The memory of a market while the bid of a turn waits: the turn is not counted yet. */
const BIDDING: RuleState = {
  ...NEW_RULE_STATE,
  sent: 1,
  pausedUntil: TURN + 60_000,
  attempt: {
    side: "yes",
    ts: TURN + 200,
    index: null,
    from: 0,
    goal: CONTRACT,
  },
}

/** The books of a run of `BID` that sent its bid, of which `filledQty` filled. */
function books(filledQty: number, leg: string | null = null) {
  const clientId = `run1-${leg === null ? "" : `${leg}-`}${SPEC.ticker}-1`
  const ledger = startOrder(
    {},
    {
      request: {
        clientId,
        ticker: SPEC.ticker,
        book: "bid",
        price: 4_800,
        qty: CONTRACT,
        tif: "gtc",
        postOnly: true,
        reduceOnly: false,
        expiresTs: TURN + 10_000,
        reason: "test",
      },
      until: null,
    },
    TURN + 200
  )
  const tracked = ledger?.[clientId]
  if (!tracked) throw new Error("No order was started.")
  return {
    rules: { [ruleKey(leg, SPEC.ticker)]: BIDDING },
    ledger: {
      [clientId]: { ...tracked, order: { ...tracked.order, filledQty } },
    },
    markets: { [SPEC.ticker]: SPEC },
  }
}

const runOf = (rule: Rule, leg: string | null = null) =>
  ({
    id: "run1",
    rule,
    ...(leg !== null && { legs: [{ id: leg, rule, markets: [] }] }),
  }) as unknown as Books["run"]

describe("what a new run knows of the turns of the last one", () => {
  it.each([null, "a"])(
    "counts a turn whose bid bought before the run ended (strategy %s)",
    (leg) => {
      const carried = carriedTurns(books(1, leg), runOf(BID, leg), [
        { id: "b", rule: BID },
      ])
      expect(carried).toEqual({
        [ruleKey("b", SPEC.ticker)]: {
          ...NEW_RULE_STATE,
          entries: 1,
          pausedUntil: TURN + 60_000,
        },
      })
    }
  )

  it("keeps the memory of a strategy that stays apart from another one of the same rule", () => {
    const rules = {
      [ruleKey("a", SPEC.ticker)]: { ...NEW_RULE_STATE, entries: 1 },
      [ruleKey("b", SPEC.ticker)]: NEW_RULE_STATE,
    }
    const set = (...ids: string[]) => ids.map((id) => ({ id, rule: BID }))
    const last = {
      id: "run1",
      rule: BID,
      legs: set("a", "b").map((leg) => ({ ...leg, markets: [] })),
    } as unknown as Books["run"]
    const carried = carriedTurns(
      { rules, ledger: {}, markets: {} },
      last,
      set("a", "b", "c")
    )
    expect(carried[ruleKey("a", SPEC.ticker)]).toMatchObject({ entries: 1 })
    expect(carried[ruleKey("b", SPEC.ticker)]).toMatchObject({ entries: 0 })
    // A strategy under a new name takes over from those that had its rule.
    expect(carried[ruleKey("c", SPEC.ticker)]).toMatchObject({ entries: 1 })
  })

  it("counts no turn whose bid bought nothing", () => {
    const carried = carriedTurns(books(0), runOf(BID), [
      { id: null, rule: BID },
    ])
    expect(carried[SPEC.ticker]).toMatchObject({ entries: 0, attempt: null })
  })

  it("forgets for another rule, and for a rule without turns", () => {
    const other = ruleWith({ every: 60, maxEntries: 2 })
    expect(
      carriedTurns(books(1), runOf(BID), [{ id: null, rule: other }])
    ).toEqual({})
    const without = ruleWith()
    expect(
      carriedTurns(books(1), runOf(without), [{ id: null, rule: without }])
    ).toEqual({})
  })
})
