/** What a look of a strategy without turns counts as: the note that the bot saves of it, and the order of the reasons. */
import { describe, expect, it } from "vitest"

import { turnInput } from "../records/study-log"
import type { TurnNote } from "../records/study-log"
import { judgeTurn } from "../sim/rule-engine"
import { OPEN, ruleWith, viewWith } from "../sim/testing"
import { turnReading } from "../sim/turn-reading"
import { lookOfNote, minuteOf } from "./looks"

const MINUTE = 60_000
const RULE = ruleWith({ maxEntries: 2 })

/** The note of one look, as the bot writes it. */
function note(
  { words = null, ...over }: Partial<TurnNote> = {},
  input: Partial<TurnNote["input"]> = {},
  rule = RULE
): TurnNote {
  const view = viewWith()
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
  lookOfNote(note(...made), RULE)?.outcome

describe("lookOfNote", () => {
  it("is about the minute that the look began, and a turn is none", () => {
    expect(lookOfNote(note(), RULE)).toMatchObject({
      ...{ leg: null, turn: OPEN + MINUTE, outcome: "bought" },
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
    const late = ruleWith({ filters: { secondsLeft: { min: 880, max: 900 } } })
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
})
