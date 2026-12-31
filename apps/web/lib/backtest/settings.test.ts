import { DAYS_OF_A_BACKTEST } from "@ktrader/capabilities/backtest-days"
import { BOT_REACTION, HAND_REACTION } from "@ktrader/core"
import { DEFAULT_ACCOUNT } from "@ktrader/core/account"
import { contractKind } from "@ktrader/core/rule"
import { ruleHash } from "@ktrader/core/rules/schema"
import { backtestHash } from "@ktrader/core/rules/trade-hash"
import { STRATEGY_VERSIONS, versionName } from "@ktrader/core/strategy/catalog"
import { describe, expect, it } from "vitest"

import { FIRST_ACCOUNT } from "./account"
import type { DatasetView, RunView, SavedRuleView } from "./api"
import { dayOf, withValue } from "./draft"
import {
  CHANGED,
  lockSteps,
  megabytes,
  openRequest,
  ruleChoices,
  settingsFor,
  settingsWith,
  sourceOf,
  withDataset,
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

const [once, favorites] = STRATEGY_VERSIONS
if (!once || !favorites) throw new Error("the strategies are gone")
const ONCE = `version:${once.id}`
const FAVORITES = `version:${favorites.id}`

const saved = (
  id: string,
  rule = favorites.rule,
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
  it("are the owner's own, then ktrader's strategies, for this kind of market only", () => {
    const forHours = STRATEGY_VERSIONS.filter(
      ({ rule }) => contractKind(rule.market) === "above"
    )
    const [hourly] = forHours
    if (!hourly) throw new Error("no hourly strategy")
    const rules = [saved("a"), saved("b", hourly.rule, 5)]

    const quarter = ruleChoices(dataset("updown"), rules)
    expect(quarter[0]).toMatchObject({
      value: "saved:a",
      label: "Rule a",
      group: "Your rules",
      note: null,
    })
    expect(quarter.slice(1).every(({ group }) => group === "Strategies")).toBe(
      true
    )
    expect(quarter.every(({ rule }) => rule.market === "updown")).toBe(true)
    expect(quarter.slice(1).map(({ value }) => value)).toEqual(
      STRATEGY_VERSIONS.filter(({ rule }) => rule.market === "updown").map(
        ({ id }) => `version:${id}`
      )
    )

    const hour = ruleChoices(dataset("above"), rules)
    expect(hour.map(({ value }) => value)).toEqual([
      "saved:b",
      ...forHours.map(({ id }) => `version:${id}`),
    ])
    expect(hour[0]?.note).toMatch(/^Committed\./)
    expect(hour[1]).toMatchObject({
      label: versionName(hourly),
      note: hourly.note,
    })
  })

  it("leave out what the owner deleted, unless nothing would be left to test", () => {
    const quarter = dataset("updown")
    const refs = (gone: string[]) =>
      ruleChoices(quarter, [], gone).map(({ value }) => value)
    const all = refs([])
    expect(refs([once.hash])).toEqual(all.filter((ref) => ref !== ONCE))
    expect(refs(STRATEGY_VERSIONS.map(({ hash }) => hash))).toEqual(all)
    expect(settingsFor(quarter, [], [once.hash])?.source).not.toBe(ONCE)
  })
})

describe("the form", () => {
  it("opens with the first rule for the data, on all of its open days", () => {
    expect(settingsFor(dataset(), [])).toEqual({
      datasetId: "btc-15m",
      source: ONCE,
      draft: once.rule,
      firstDay: "2026-10-05",
      lastDay: "2026-10-09",
      reaction: "bot",
      account: FIRST_ACCOUNT,
    })
    expect(settingsFor(dataset(), [saved("a")])?.source).toBe("saved:a")
  })

  it("opens on the newest open days alone when there are years of them", () => {
    const data = dataset()
    const day = data.days[0]!
    const years = Array.from({ length: 400 }, (_, i) => ({
      ...day,
      day: new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10),
    }))
    const settings = settingsFor({ ...data, days: years }, [])
    expect(settings?.lastDay).toBe(years.at(-1)?.day)
    expect(settings?.firstDay).toBe(years.at(-DAYS_OF_A_BACKTEST)?.day)
  })

  it("keeps the money and who orders when the data changes", () => {
    const settings = settingsFor(dataset(), [])
    if (!settings) throw new Error("no settings")
    const account = { ...FIRST_ACCOUNT, start: 2_500 }
    const typed = { ...settings, reaction: "hand", account } as const
    expect(withDataset(typed, dataset("above"), [])).toEqual({
      ...settingsFor(dataset("above"), []),
      reaction: "hand",
      account,
    })
    // No rule fits this data, so there is nothing to change to.
    const ranges = dataset()
    ranges.info.kind = "range"
    expect(withDataset(typed, ranges, [])).toBe(typed)
  })

  it("opens with the rule that a link names, on the data it is for", () => {
    const both = [dataset("updown"), dataset("above")]
    expect(settingsWith(FAVORITES, both, [])).toMatchObject({
      datasetId: "btc-15m",
      source: FAVORITES,
      draft: favorites.rule,
    })
    const byLevel = { ...favorites.rule, market: "above" } as const
    expect(
      settingsWith("saved:level", both, [saved("level", byLevel)])
    ).toMatchObject({ datasetId: "btc-hourly", draft: byLevel })
    expect(settingsWith("version:ladder-above-98@1", both, [])).toMatchObject({
      datasetId: "btc-hourly",
      draft: { market: "ladder" },
    })
    expect(settingsWith("saved:a", both, [saved("a")])?.source).toBe("saved:a")
    expect(settingsWith("saved:gone", both, [])).toBeNull()
    expect(settingsWith("version:learned-odds@1", both, [])?.source).toBe(
      "version:learned-odds@1"
    )
    expect(settingsWith(FAVORITES, [], [])).toBeNull()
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
    expect(sourceOf(settings, choices)).toBe(ONCE)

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
      draft: withValue(changed.draft, "cooldown", once.rule.cooldown),
    }
    expect(sourceOf(undone, choices)).toBe(ONCE)

    const other = withRule(
      changed,
      choices.find((c) => c.rule === favorites.rule)
    )
    expect(other).toMatchObject({
      source: FAVORITES,
      draft: favorites.rule,
      firstDay: "2026-10-05",
    })
    expect(withRule(changed, undefined)).toBe(changed)
  })
})

describe("a Kelly size from before the cap", () => {
  // A rule that buys once, whatever the size: the ones that buy in turns have a fixed number.
  const [first] = STRATEGY_VERSIONS
  if (!first) throw new Error("the strategies are gone")
  const old = {
    ...first.rule,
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
        rule: once.rule,
        reaction: BOT_REACTION,
        from: FIRST,
        to: FIRST + 5 * DAY,
      },
      account: DEFAULT_ACCOUNT,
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
      text: "Has to be a whole number of 1 or more.",
    })
    expect(problemOf({ account: { ...FIRST_ACCOUNT, start: null } })).toEqual({
      field: "account",
      text: "Enter a number.",
    })
    expect(
      problemOf({ account: { ...FIRST_ACCOUNT, mostContracts: 0 } })
    ).toEqual({ field: "account", text: "Enter at least 0.01." })
    expect(
      problemOf({ account: { ...FIRST_ACCOUNT, priorOrders: 0.5 } })
    ).toEqual({ field: "account", text: "Enter a whole number, 0 or more." })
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
  const name = backtestHash(favorites.rule, ["skipNews"])
  const look: RunView = {
    id: "look",
    ts: 9,
    datasetVersion: "v1",
    ruleHash: ruleHash(favorites.rule),
    rule: favorites.rule,
    reaction: BOT_REACTION,
    locked: true,
    from: 0,
    to: 1,
    end: null,
  }

  it("starts with nothing done", () => {
    expect(lockSteps(dataset(), [], favorites.rule)).toEqual({
      days: 2,
      tested: false,
      committed: null,
      look: null,
    })
    expect(lockSteps(dataset(), [saved("a", favorites.rule, 5)], null)).toEqual(
      {
        days: 2,
        tested: false,
        committed: null,
        look: null,
      }
    )
  })

  it("goes by this very rule: tested, committed, looked", () => {
    const committed = saved("a", favorites.rule, 5)
    const steps = lockSteps(
      dataset("updown", { tested: [name], looks: [look] }),
      [saved("draft", favorites.rule), committed],
      favorites.rule
    )
    expect(steps).toEqual({ days: 2, tested: true, committed, look })

    // Another rule has done none of it, and a saved rule that is not committed does not count.
    expect(
      lockSteps(
        dataset("updown", { tested: [name], looks: [look] }),
        [committed],
        once.rule
      )
    ).toMatchObject({ tested: false, committed: null, look: null })
    expect(
      lockSteps(dataset(), [saved("draft", favorites.rule)], favorites.rule)
        .committed
    ).toBeNull()
  })

  it("takes a rule that trades alike for the same rule", () => {
    const committed = saved("a", { ...favorites.rule, maxEntries: 1 }, 5)
    const twin = { ...committed.rule, cooldown: 600 }
    const data = dataset("updown", {
      tested: [backtestHash(committed.rule, ["skipNews"])],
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

  it("takes a rule that waits for its minute for one that does not, except for the commitment", () => {
    // No backtest waits, so the run and the look count for both. The bot does wait.
    const entry = { kind: "edge", minEdge: 1, odds: "model" } as const
    const plain = { ...favorites.rule, every: 60, entry }
    const waits = {
      ...plain,
      entry: { ...entry, waitsForMinute: true },
    } as const
    for (const [first, twin] of [
      [plain, waits],
      [waits, plain],
    ] as const) {
      const data = dataset("updown", {
        tested: [backtestHash(first, ["skipNews"])],
        looks: [{ ...look, rule: first }],
      })
      expect(lockSteps(data, [saved("a", first, 5)], twin)).toMatchObject({
        tested: true,
        committed: null,
        look: { id: "look" },
      })
    }
  })

  it("counts no locked days when the data ends before the lock", () => {
    const open = dataset("updown", {
      days: dataset().days.map((day) => ({ ...day, locked: false })),
    })
    expect(lockSteps(open, [], favorites.rule).days).toBe(0)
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
