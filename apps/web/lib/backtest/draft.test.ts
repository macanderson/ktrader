import type { Entry, Rule } from "@ktrader/core"
import { SAMPLE_RULES } from "@ktrader/core/testing/sample-rules"
import { parseRule, ruleHash } from "@ktrader/core/rules/schema"
import { findVersion } from "@ktrader/core/strategy/catalog"
import { ruleWith } from "@ktrader/core/sim/testing"
import { describe, expect, it } from "vitest"

import type { DatasetView, DayView } from "./api"
import {
  checkDraft,
  dayOf,
  dayStart,
  daysWords,
  dayWords,
  lockedDays,
  openDays,
  periodOf,
  valueAt,
  withEntry,
  withNumber,
  withOrder,
  withSize,
  withValue,
} from "./draft"
import type { Draft } from "./draft"

const RULE: Rule = ruleWith()

describe("a draft", () => {
  it("reads and changes one place, and leaves the rest alone", () => {
    const draft: Draft = RULE
    expect(valueAt(draft, "filters.price.min")).toBe(RULE.filters.price.min)
    expect(valueAt(draft, "entry.kind")).toBe(RULE.entry.kind)
    expect(valueAt(draft, "filters.nothing.here")).toBeUndefined()

    const changed = withValue(draft, "filters.price.min", 12)
    expect(valueAt(changed, "filters.price.min")).toBe(12)
    expect(changed.filters.price.max).toBe(RULE.filters.price.max)
    expect(changed.exit).toBe(draft.exit)
    // The draft before is still the one it was.
    expect(draft).toEqual(ruleWith())
    expect(withValue(draft, "cooldown", 30).cooldown).toBe(30)
  })

  it("can open the hours of the day and close them again", () => {
    const hours = withValue(RULE, "filters.hours", { from: 9, to: 16 })
    expect(checkDraft(hours).rule?.filters.hours).toEqual({ from: 9, to: 16 })
    expect(
      checkDraft(withValue(hours, "filters.hours", null)).rule?.filters.hours
    ).toBeNull()
  })

  it("is a rule when nothing is missing, and says what is wrong when not", () => {
    expect(checkDraft(RULE)).toEqual({ rule: RULE, problems: new Map() })

    const empty = checkDraft(withValue(RULE, "filters.maxSpread", null))
    expect(empty.rule).toBeNull()
    expect([...empty.problems]).toEqual([
      ["filters.maxSpread", "Has to be a number from 0.1 to 100."],
    ])

    const backwards = checkDraft(
      withValue(
        withValue(RULE, "filters.price.min", 80),
        "filters.price.max",
        20
      )
    )
    expect(backwards.problems.get("filters.price.min")).toBe(
      "The lowest price has to be below the highest."
    )
  })

  it("starts every kind of signal, order and size as a rule that passes", () => {
    const kinds: Entry["kind"][] = [
      "edge",
      "price_move",
      "bitcoin_move",
      "leader",
      "last_window",
      "big_orders",
      "always",
    ]
    for (const kind of kinds) {
      const draft = withEntry(RULE, kind)
      expect(draft.entry.kind).toBe(kind)
      expect([...checkDraft(draft).problems], kind).toEqual([])
    }
    for (const kind of ["take", "wait"] as const)
      expect(checkDraft(withOrder(RULE, kind)).rule?.order.kind).toBe(kind)
    for (const kind of ["contracts", "dollars", "kelly"] as const)
      expect(checkDraft(withSize(RULE, kind)).rule?.size.kind).toBe(kind)
  })

  it("keeps what two kinds of signal share, and what was typed for the same kind", () => {
    const moved = withEntry(RULE, "price_move")
    const typed = withValue(
      withValue(
        withValue(moved, "entry.seconds", 240),
        "entry.stance",
        "follow"
      ),
      "entry.move",
      3
    )
    expect(withEntry(typed, "price_move")).toBe(typed)
    expect(withEntry(typed, "bitcoin_move").entry).toEqual({
      kind: "bitcoin_move",
      bps: 5,
      seconds: 240,
      stance: "follow",
    })
    // An empty field is not carried over.
    const emptied = withValue(typed, "entry.seconds", null)
    expect(withEntry(emptied, "big_orders").entry).toMatchObject({
      seconds: 60,
    })
    expect(withOrder(typed, typed.order.kind)).toBe(typed)
    expect(withSize(typed, typed.size.kind)).toBe(typed)
  })

  it("keeps the highest edge of a rule, and can set it or leave it out", () => {
    const small = findVersion("learned-odds@13")!.rule
    const typed = withValue(small, "cooldown", 120)
    expect(checkDraft(typed).rule?.entry).toEqual(small.entry)
    const wider = withNumber(small, "entry.maxEdge", 2)
    expect(checkDraft(wider).rule?.entry).toMatchObject({ maxEdge: 2 })
    const low = checkDraft(withNumber(small, "entry.maxEdge", 0.5))
    expect([...low.problems.keys()]).toEqual(["entry.maxEdge"])

    // An empty field leaves it out, so the rule has the name it had without it.
    const { rule } = checkDraft(withNumber(small, "entry.maxEdge", null))
    if (!rule || small.entry.kind !== "edge") throw new Error("No edge rule.")
    const { maxEdge: _most, ...entry } = small.entry
    expect(ruleHash(rule)).toBe(ruleHash({ ...small, entry }))
  })

  it("takes an empty field for a number that is missing wherever the rule needs one", () => {
    const { problems } = checkDraft(withNumber(RULE, "cooldown", null))
    expect([...problems.keys()]).toEqual(["cooldown"])
  })

  it("takes every ready-made rule as it is", () => {
    for (const { id, rule } of SAMPLE_RULES) {
      expect(checkDraft(rule).rule, id).toEqual(rule)
      expect(parseRule(rule).ok, id).toBe(true)
    }
  })
})

const DAY = 86_400_000
const FIRST = Date.UTC(2026, 9, 5)

const day = (at: number, locked: boolean): DayView => ({
  name: `day-${at}.bin`,
  day: dayOf(FIRST + at * DAY),
  from: FIRST + at * DAY,
  // The last market of a day closes at its last midnight.
  to: FIRST + (at + 1) * DAY,
  markets: 96,
  bytes: 1_000,
  locked,
})

const DATASET = {
  days: [0, 1, 2, 3, 4, 5, 6].map((at) => day(at, at >= 5)),
} as DatasetView

describe("the days of a run", () => {
  it("tells the open days from the locked ones", () => {
    expect(openDays(DATASET).map(({ day: name }) => name)).toEqual([
      "2026-10-05",
      "2026-10-06",
      "2026-10-07",
      "2026-10-08",
      "2026-10-09",
    ])
    expect(lockedDays(DATASET).map(({ day: name }) => name)).toEqual([
      "2026-10-10",
      "2026-10-11",
    ])
  })

  it("runs from the first day picked to the last, both included", () => {
    const period = periodOf(DATASET, "2026-10-06", "2026-10-08")
    expect(period?.days.map(({ day: name }) => name)).toEqual([
      "2026-10-06",
      "2026-10-07",
      "2026-10-08",
    ])
    expect(period).toMatchObject({
      from: Date.UTC(2026, 9, 6),
      to: Date.UTC(2026, 9, 9),
    })
    expect(periodOf(DATASET, "2026-10-07", "2026-10-07")?.days).toHaveLength(1)
  })

  it("never counts a locked day, however late the last day is", () => {
    const period = periodOf(DATASET, "2026-01-01", "2027-01-01")
    expect(period?.days).toHaveLength(5)
    expect(period?.days.every(({ locked }) => !locked)).toBe(true)
    expect(periodOf(DATASET, "2026-10-10", "2026-10-11")?.days).toEqual([])
  })

  it("is no period when a day is missing or they are the wrong way round", () => {
    expect(periodOf(DATASET, "", "2026-10-08")).toBeNull()
    expect(periodOf(DATASET, "2026-10-08", "soon")).toBeNull()
    expect(periodOf(DATASET, "2026-10-08", "2026-10-07")).toBeNull()
    expect(periodOf(DATASET, "2026-13-40", "2026-10-07")).toBeNull()
  })

  it("reads a day as its first moment in UTC, and back", () => {
    expect(dayStart("2026-10-05")).toBe(FIRST)
    expect(dayOf(FIRST)).toBe("2026-10-05")
    expect(dayOf(FIRST + DAY - 1)).toBe("2026-10-05")
    expect(dayStart("5 Oct 2026")).toBeNull()
    expect(dayStart("2026-02-31")).toBeNull()
  })

  it("says days in words", () => {
    expect(dayWords("2026-10-05")).toBe("Oct 5, 2026")
    expect(daysWords("2026-10-05", "2026-10-11")).toBe("Oct 5 to Oct 11, 2026")
    expect(daysWords("2026-12-28", "2027-01-03")).toBe(
      "Dec 28, 2026 to Jan 3, 2027"
    )
    expect(daysWords("2026-10-05", "2026-10-05")).toBe("Oct 5, 2026")
  })
})
