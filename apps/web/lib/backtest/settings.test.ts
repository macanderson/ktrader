import { BOT_REACTION, HAND_REACTION } from "@ktrader/core"
import { SAMPLE_RULES } from "@ktrader/core/testing/sample-rules"
import { ruleHash } from "@ktrader/core/rules/schema"
import { tradeHash } from "@ktrader/core/rules/trade-hash"
import { describe, expect, it } from "vitest"

import type { DatasetView, RunView, SavedRuleView } from "./api"
import { dayOf, withValue } from "./draft"
import {
  CHANGED,
  lockSteps,
  megabytes,
  openRequest,
  ruleChoices,
  settingsFor,
  sourceOf,
  withRule,
} from "./settings"

const DAY = 86_400_000
const FIRST = Date.UTC(2026, 9, 5)

const dataset = (
  kind: "updown" | "above" = "updown",
  changes: Partial<DatasetView> = {}
): DatasetView => ({
  info: {
    id: kind === "updown" ? "btc-15m" : "btc-hourly",
    title: "Past contracts",
    kind,
    stepMs: 60_000,
    markets: 700,
    from: FIRST,
    to: FIRST + 7 * DAY,
    lockedFrom: FIRST + 5 * DAY,
    version: "v1",
    bytes: 7_000,
    source: "Made up for a test.",
  },
  days: [0, 1, 2, 3, 4, 5, 6].map((at) => ({
    name: `day-${at}.bin`,
    day: dayOf(FIRST + at * DAY),
    from: FIRST + at * DAY,
    to: FIRST + (at + 1) * DAY,
    markets: 96,
    bytes: 1_000,
    locked: at >= 5,
  })),
  emptyDays: [],
  opensTs: FIRST + 40 * DAY,
  through: null,
  tries: 0,
  runs: [],
  tested: [],
  looks: [],
  damaged: false,
  ...changes,
})

const [favorite, , snapBack] = SAMPLE_RULES
if (!favorite || !snapBack) throw new Error("the presets are gone")

const saved = (
  id: string,
  rule = snapBack.rule,
  committedTs: number | null = null
): SavedRuleView => ({
  id,
  name: `Rule ${id}`,
  rule,
  ruleHash: ruleHash(rule),
  updatedTs: 1,
  committedTs,
})

describe("the rules to start from", () => {
  it("are the owner's own, then the ready-made ones, for this kind of market only", () => {
    const forHours = SAMPLE_RULES.filter(({ rule }) => rule.market === "above")
    const [hourly] = forHours
    if (!hourly) throw new Error("no hourly preset")
    const rules = [saved("a"), saved("b", hourly.rule, 5)]

    const quarter = ruleChoices(dataset("updown"), rules)
    expect(quarter[0]).toMatchObject({
      value: "saved:a",
      label: "Rule a",
      group: "Your rules",
      note: null,
    })
    expect(quarter.slice(1).every(({ group }) => group === "Ready-made")).toBe(
      true
    )
    expect(quarter.every(({ rule }) => rule.market === "updown")).toBe(true)
    expect(quarter.map(({ value }) => value)).toContain("preset:late-favorite")

    const hour = ruleChoices(dataset("above"), rules)
    expect(hour.map(({ value }) => value)).toEqual([
      "saved:b",
      ...forHours.map(({ id }) => `preset:${id}`),
    ])
    expect(hour[0]?.note).toMatch(/^Committed\./)
    expect(hour[1]?.note).toBe(hourly.note)
  })
})

describe("the form", () => {
  it("opens with the first rule for the data, on all of its open days", () => {
    expect(settingsFor(dataset(), [])).toEqual({
      datasetId: "btc-15m",
      source: "preset:late-favorite",
      draft: favorite.rule,
      firstDay: "2026-10-05",
      lastDay: "2026-10-09",
      reaction: "bot",
    })
    expect(settingsFor(dataset(), [saved("a")])?.source).toBe("saved:a")
  })

  it("has nothing to open with when no rule fits the data", () => {
    const ranges = dataset()
    ranges.info.kind = "range"
    expect(settingsFor(ranges, [])).toBeNull()
  })

  it("knows the picked rule until it is changed, and again when the change is undone", () => {
    const choices = ruleChoices(dataset(), [])
    const settings = settingsFor(dataset(), [])
    if (!settings) throw new Error("no settings")
    expect(sourceOf(settings, choices)).toBe("preset:late-favorite")

    const changed = {
      ...settings,
      draft: withValue(settings.draft, "cooldown", 45),
    }
    expect(sourceOf(changed, choices)).toBe(CHANGED)
    const emptied = {
      ...settings,
      draft: withValue(settings.draft, "cooldown", null),
    }
    expect(sourceOf(emptied, choices)).toBe(CHANGED)
    const undone = {
      ...changed,
      draft: withValue(changed.draft, "cooldown", favorite.rule.cooldown),
    }
    expect(sourceOf(undone, choices)).toBe("preset:late-favorite")

    const other = withRule(
      changed,
      choices.find((c) => c.rule === snapBack.rule)
    )
    expect(other).toMatchObject({
      source: "preset:snap-back",
      draft: snapBack.rule,
      firstDay: "2026-10-05",
    })
    expect(withRule(changed, undefined)).toBe(changed)
  })
})

describe("a Kelly size from before the cap", () => {
  const old = {
    ...snapBack.rule,
    size: { kind: "kelly", fraction: 0.25, maxDollars: 20 },
  } as const
  const rules = [saved("a", old, 5)]

  it("opens in the form with its amount as the bankroll, and is still the picked rule", () => {
    const settings = settingsFor(dataset(), rules)
    if (!settings) throw new Error("no settings")
    expect(settings.draft.size).toEqual({
      kind: "kelly",
      fraction: 0.25,
      bankroll: 20,
      cap: null,
    })
    expect(sourceOf(settings, ruleChoices(dataset(), rules))).toBe("saved:a")
    const made = openRequest(settings, dataset())
    if (!made.ok || made.request.locked) throw new Error("no open run")
    expect(lockSteps(dataset(), rules, made.request.rule).committed?.id).toBe(
      "a"
    )
  })
})

describe("the request for a run", () => {
  const settings = settingsFor(dataset(), [])
  if (!settings) throw new Error("no settings")

  it("names the rule, the reaction and the days, and nothing about the lock", () => {
    expect(openRequest(settings, dataset())).toEqual({
      ok: true,
      request: {
        datasetId: "btc-15m",
        locked: false,
        rule: favorite.rule,
        reaction: BOT_REACTION,
        from: FIRST,
        to: FIRST + 5 * DAY,
      },
    })
    const byHand = openRequest(
      {
        ...settings,
        reaction: "hand",
        firstDay: "2026-10-06",
        lastDay: "2026-10-06",
      },
      dataset()
    )
    expect(byHand.ok && byHand.request).toMatchObject({
      reaction: HAND_REACTION,
      from: FIRST + DAY,
      to: FIRST + 2 * DAY,
    })
  })

  it("is not made while the rule or the days are wrong, and says which", () => {
    const problemOf = (changes: Partial<typeof settings>, data = dataset()) => {
      const made = openRequest({ ...settings, ...changes }, data)
      return made.ok ? null : made.problem
    }
    expect(
      problemOf({ draft: withValue(settings.draft, "maxEntries", null) })
    ).toEqual({
      field: "rule",
      text: "Has to be a whole number from 1 to 100.",
    })
    expect(problemOf({ firstDay: "" })).toEqual({
      field: "firstDay",
      text: "Pick a day.",
    })
    expect(problemOf({ lastDay: "" })).toEqual({
      field: "lastDay",
      text: "Pick a day.",
    })
    expect(
      problemOf({ firstDay: "2026-10-08", lastDay: "2026-10-07" })
    ).toEqual({ field: "lastDay", text: "The last day is before the first." })
    // The locked days are no days of an open run.
    expect(
      problemOf({ firstDay: "2026-10-10", lastDay: "2026-10-11" })
    ).toEqual({ field: "lastDay", text: "No open day lies between these two." })
    const allLocked = dataset("updown", {
      days: dataset().days.map((day) => ({ ...day, locked: true })),
    })
    expect(problemOf({}, allLocked)?.text).toBe(
      "This data has no open days yet."
    )
  })
})

describe("the way to the locked weeks", () => {
  /** As the server names it on data without news. */
  const name = tradeHash(snapBack.rule, ["skipNews"])
  const look: RunView = {
    id: "look",
    ts: 9,
    datasetVersion: "v1",
    ruleHash: ruleHash(snapBack.rule),
    rule: snapBack.rule,
    reaction: BOT_REACTION,
    locked: true,
    from: 0,
    to: 1,
    end: null,
  }

  it("starts with nothing done", () => {
    expect(lockSteps(dataset(), [], snapBack.rule)).toEqual({
      days: 2,
      tested: false,
      committed: null,
      look: null,
    })
    expect(lockSteps(dataset(), [saved("a", snapBack.rule, 5)], null)).toEqual({
      days: 2,
      tested: false,
      committed: null,
      look: null,
    })
  })

  it("goes by this very rule: tested, committed, looked", () => {
    const committed = saved("a", snapBack.rule, 5)
    const steps = lockSteps(
      dataset("updown", { tested: [name], looks: [look] }),
      [saved("draft", snapBack.rule), committed],
      snapBack.rule
    )
    expect(steps).toEqual({ days: 2, tested: true, committed, look })

    // Another rule has done none of it, and a saved rule that is not committed does not count.
    expect(
      lockSteps(
        dataset("updown", { tested: [name], looks: [look] }),
        [committed],
        favorite.rule
      )
    ).toMatchObject({ tested: false, committed: null, look: null })
    expect(
      lockSteps(dataset(), [saved("draft", snapBack.rule)], snapBack.rule)
        .committed
    ).toBeNull()
  })

  it("takes a rule that trades alike for the same rule", () => {
    const committed = saved("a", { ...snapBack.rule, maxEntries: 1 }, 5)
    const twin = { ...committed.rule, cooldown: 600 }
    const data = dataset("updown", {
      tested: [tradeHash(committed.rule, ["skipNews"])],
      looks: [{ ...look, rule: committed.rule, ruleHash: "from-before" }],
    })
    expect(lockSteps(data, [committed], twin)).toMatchObject({
      tested: true,
      committed: { id: "a" },
      look: { id: "look" },
    })
    // The data has no news, so the look counts for both. The bot does know it, so the commitment does not.
    const filters = {
      ...twin.filters,
      skipNews: !twin.filters.skipNews,
    }
    expect(lockSteps(data, [committed], { ...twin, filters })).toMatchObject({
      tested: true,
      committed: null,
      look: { id: "look" },
    })
  })

  it("counts no locked days when the data ends before the lock", () => {
    const open = dataset("updown", {
      days: dataset().days.map((day) => ({ ...day, locked: false })),
    })
    expect(lockSteps(open, [], snapBack.rule).days).toBe(0)
  })
})

describe("megabytes", () => {
  it("says small files in kilobytes and large ones in megabytes", () => {
    expect(megabytes(0)).toBe("0 kB")
    expect(megabytes(120)).toBe("1 kB")
    expect(megabytes(42_300)).toBe("42 kB")
    expect(megabytes(1_240_000)).toBe("1.2 MB")
    expect(megabytes(480_000)).toBe("0.5 MB")
  })
})
