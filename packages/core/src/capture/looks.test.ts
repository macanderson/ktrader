/** What a look of a strategy without turns counts as: the note that the bot saves of it, and the order of the reasons. */
import { describe, expect, it } from "vitest"

import { turnInput } from "../records/study-log"
import type { TurnNote } from "../records/study-log"
import { judgeTurn, NEW_RULE_STATE } from "../sim/rule-engine"
import { OPEN, ruleWith, viewWith } from "../sim/testing"
import { turnReading } from "../sim/turn-reading"
import { whyUndecided } from "../sim/turn-words"
import { lookOfNote, minuteOf } from "./looks"

const MINUTE = 60_000
const RULE = ruleWith({ maxEntries: 2 })

/** The note of one look, as the bot writes it. */
function note(
  { words = null, ...over }: Partial<TurnNote> = {},
  input: Partial<TurnNote["input"]> = {},
  rule = RULE,
  seen: Parameters<typeof viewWith>[0] = {}
): TurnNote {
  const view = viewWith(seen)
  const ts = view.ts + 700
  return {
    ...{ kind: "turn", ts, runId: "mrun1", leg: null, outcome: null, words },
    ticker: view.spec.ticker,
    reading: turnReading(rule, view, ts, judgeTurn(rule, view, ts)),
    input: { ...turnInput(rule, view, 0), ...input },
    ...over,
  }
}
const outcomeOf = (...made: Parameters<typeof note>) =>
  lookOfNote(note(...made), made[2] ?? RULE)?.outcome

describe("lookOfNote", () => {
  it("is about the minute that the look began, and a turn is none", () => {
    expect(lookOfNote(note(), RULE)).toMatchObject({
      ...{ leg: null, turn: OPEN + MINUTE, outcome: "bought" },
      ts: OPEN + MINUTE + 700,
    })
    expect(minuteOf(OPEN + 2 * MINUTE - 1)).toBe(OPEN + MINUTE)
    expect(lookOfNote(note({ outcome: "fair" }), RULE)).toBeNull()
  })

  it("says what the bot lacked, and the rule's own reasons before that", () => {
    for (const words of ["no_odds", "no_strike", "no_price", "old_price"])
      expect(outcomeOf({ words })).toBe(words)
    expect(outcomeOf({ words: "exchange" })).toBe("exchange")
    // One that this code does not know yet.
    expect(outcomeOf({ words: "something new" })).toBe("not_seen")
    const late = ruleWith({
      maxEntries: 2,
      filters: { secondsLeft: { min: 880, max: 900 } },
    })
    expect(outcomeOf({ words: "no_odds" }, {}, late)).toBe("late")
    expect(outcomeOf({ words: "no_odds" }, { openOrders: 1 })).toBe(
      "open_order"
    )
    expect(outcomeOf({ words: "no_odds" }, { heldQty: -100 })).toBe("paused")
    expect(outcomeOf({ words: "no_odds" }, { entries: 2 })).toBe("most_buys")
    // A run that only closes buys nothing, whatever the rule says.
    expect(outcomeOf({ words: "closing_only" }, { entries: 2 })).toBe("off")
  })

  it("says what the rule found when nothing was in the way", () => {
    const quiet = ruleWith({
      entry: { kind: "price_move", move: 50, seconds: 60, stance: "follow" },
    })
    expect(outcomeOf({}, {}, quiet)).toBe("no_signal")
  })

  describe("of a rule that goes by our odds, when the bot had none and wrote no word of it", () => {
    const byOdds = (
      odds: "model" | "blended",
      over: Parameters<typeof ruleWith>[0] = {}
    ) => ruleWith({ entry: { kind: "edge", minEdge: 3, odds }, ...over })
    const none = { model: null, blended: null }

    /** What the look counts as. A turn that nobody decided at the same prices counts as the same. */
    const both = (
      rule: ReturnType<typeof ruleWith>,
      seen: Parameters<typeof viewWith>[0]
    ) => {
      const view = viewWith(seen)
      const outcome = outcomeOf({}, {}, rule, seen)
      expect(
        whyUndecided(rule, { ...NEW_RULE_STATE }, view, view.ts + 700)
      ).toBe(outcome)
      return outcome
    }

    it("is no_odds, and no price that was missing", () => {
      for (const odds of ["model", "blended"] as const)
        expect(both(byOdds(odds), none)).toBe("no_odds")
      // The bot had odds, and not those that the rule goes by.
      expect(both(byOdds("blended"), { blended: null })).toBe("no_odds")
      const learned = { model: null, blended: 0.7 }
      expect(outcomeOf({}, {}, byOdds("blended"), learned)).toBe("bought")
    })

    it("is the rule's own reason where no odds would have made it buy", () => {
      const cheap = { price: { min: 1, max: 20 } }
      expect(both(byOdds("model", { filters: cheap }), none)).toBe("price")
      const sure = { bid: null, ask: 9_900 }
      const wide = { price: { min: 1, max: 99 }, maxSpread: 100 }
      expect(
        both(byOdds("model", { filters: wide }), { ...none, ...sure })
      ).toBe("price")
      // The blend needs two prices that are close together.
      const far = { ...none, bid: 3_000, ask: 6_000 }
      expect(both(byOdds("blended", { filters: wide }), far)).toBe("spread")
      expect(both(byOdds("model", { filters: wide }), far)).toBe("no_odds")
    })

    it("is no_price when nobody knew a price either", () => {
      const unknown = { bid: null, ask: null, quoteAgeMs: Infinity }
      const open = byOdds("model", { filters: { maxSpread: 100 } })
      expect(both(open, { ...none, ...unknown })).toBe("no_price")
    })
  })
})
