/**
 * The tests of the door of the list of candidate rules, in these parts:
 *
 * 1. `seriesCountsFrom` and `entryCountsFrom`: from when on markets count
 * 2. `candidateSeriesOf`: which series are open or have no saved day
 * 3. `readCandidateDoor`: the same as the store stands
 * 4. `candidateRuleProblem`: which rules the saved days cannot answer
 * 5. `candidateSeriesProblem`: what a refusal says, for each reason and for several at once
 */
import { ruleWith } from "@ktrader/core/sim/testing"
import { STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import type { DocumentStore } from "@ktrader/db"
import { BITCOIN_15M, UPDOWN_SERIES } from "@ktrader/kalshi/coins"
import { describe, expect, it } from "vitest"

import {
  candidateRuleProblem,
  candidateSeriesOf,
  candidateSeriesProblem,
  entryCountsFrom,
  readCandidateDoor,
  seriesCountsFrom,
} from "./candidate-door"
import type {
  CandidateDoor,
  CandidateSeries,
  OpenSeries,
} from "./candidate-door"
import { NIGHTLY_COINS } from "./jobs/nights"
import { listening } from "./jobs/testing/candidates"
import { blobLike } from "./jobs/testing/market"
import { seriesOfMarket } from "./strategies"
import {
  NO_NIGHTS,
  ONE as FIRST_PLAN,
  OTHER as SECOND_PLAN,
  saveFirstDays,
  windowsOf,
} from "./testing/candidate-days"
import { saveDays } from "./testing/gap-days"

const NOW = Date.UTC(2027, 0, 5, 12)
const BITCOIN = BITCOIN_15M.series
const ONE = FIRST_PLAN.series
const OTHER = SECOND_PLAN.series
const isSaved = (): boolean => true

/** Buys one YES contract at once and holds it to the result. It reads none of our odds. */
const ALWAYS = ruleWith()
/** Buys by the odds of the nightly numbers. */
const BY_NIGHTLY = ruleWith({
  entry: { kind: "edge", minEdge: 3, odds: "model", numbers: "nightly" },
})
/** Buys by the odds of the fixed numbers, which every saved market has. */
const BY_FIXED = ruleWith({
  entry: { kind: "edge", minEdge: 3, odds: "model" },
})

const names = (some: readonly OpenSeries[]): string[] =>
  some.map(({ series }) => series)

const opened = (
  series: string,
  more: Partial<OpenSeries> = {}
): OpenSeries => ({ series, minutes: 15, hasNights: true, ...more })

/** A door that is the same for every kind of market. */
const doorOf =
  (kept: Partial<CandidateSeries>): CandidateDoor =>
  () => ({ open: [], unsaved: [], ...kept })

describe("from when on markets count for a candidate", () => {
  const FIRST = Date.UTC(2027, 0, 18)

  it("counts Bitcoin's 15-minute series from the day that was fixed for it, and every other from the entry on", () => {
    expect(
      seriesCountsFrom(BITCOIN),
      "COUNTS_FROM in candidate-door.ts: put 18 January 2027 back. The day was fixed on 30 December 2026, before every round that it lets count, and entries may stand on it. With another day somebody chooses afterwards which rounds count."
    ).toBe(FIRST)
    for (const { series } of UPDOWN_SERIES)
      if (series !== BITCOIN) expect(seriesCountsFrom(series), series).toBe(0)
    // Every object has a "constructor".
    for (const none of ["no-such-series", "constructor"])
      expect(seriesCountsFrom(none), none).toBe(0)
  })

  it("counts an entry from its own time, or from the latest day of its series when that is later", () => {
    for (const series of [[BITCOIN], [ONE, BITCOIN], [BITCOIN, ONE]]) {
      expect(entryCountsFrom({ ts: NOW, series })).toBe(FIRST)
      expect(entryCountsFrom({ ts: FIRST, series })).toBe(FIRST)
      expect(entryCountsFrom({ ts: FIRST + 1, series })).toBe(FIRST + 1)
    }
    expect(entryCountsFrom({ ts: NOW, series: [ONE, OTHER] })).toBe(NOW)
  })
})

describe("candidateSeriesOf", () => {
  it("puts every kept series of up-or-down contracts into one of two lists, Bitcoin's as well", () => {
    const { open, unsaved } = candidateSeriesOf(
      "updown",
      (series) => series !== OTHER
    )
    expect(names(open)).toEqual(
      seriesOfMarket("updown").filter((series) => series !== OTHER)
    )
    expect(names(open)).toContain(BITCOIN)
    expect(unsaved).toEqual([OTHER])
  })

  it("has no series for price levels or ranges: nothing judges one yet", () => {
    // Some are kept, so it is the door that opens none.
    expect(seriesOfMarket("above").length).toBeGreaterThan(0)
    for (const market of ["above", "range"] as const)
      expect(candidateSeriesOf(market, isSaved)).toEqual({
        open: [],
        unsaved: [],
      })
  })

  it("says how long the contracts of an open series trade, and whether nightly numbers are learned for its coin", () => {
    const { open } = candidateSeriesOf("updown", isSaved)
    const nightly = new Set(NIGHTLY_COINS.map(({ id }) => id))
    expect(open).toEqual(
      UPDOWN_SERIES.map(({ series, minutes, coin }) => ({
        series,
        minutes,
        hasNights: nightly.has(coin.id),
      }))
    )
    // Both kinds of coin are among them, so that the line above says something.
    expect(new Set(open.map(({ hasNights }) => hasNights)).size).toBe(2)
  })
})

describe("readCandidateDoor", () => {
  const openIn = async (store: DocumentStore): Promise<string[]> =>
    names((await readCandidateDoor(store))("updown").open)

  it("opens a series once one day of it is saved", async () => {
    const store = blobLike()
    expect(await openIn(store)).toEqual([])
    await saveDays(store, FIRST_PLAN.id, [windowsOf(0, 1)])
    expect(await openIn(store)).toEqual([ONE])
    await saveFirstDays(store)
    expect(await openIn(store)).toEqual(seriesOfMarket("updown"))
  })

  it("takes a list of saved days that cannot be read for none", async () => {
    const store = blobLike()
    await saveFirstDays(store)
    await store.write(`datasets/manifests/${FIRST_PLAN.id}.json`, "{")
    const { open, unsaved } = (await readCandidateDoor(store))("updown")
    expect(unsaved).toEqual([ONE])
    expect(names(open)).toContain(OTHER)
  })

  it("reads the lists of saved days and no market of them, and asks the store no second time", async () => {
    const inner = blobLike()
    await saveFirstDays(inner)
    const { store, asked, changed } = listening(inner)
    const door = await readCandidateDoor(store)
    const read = [...asked]
    door("updown")
    door("updown")

    expect([...read].sort()).toEqual(
      UPDOWN_SERIES.map(
        ({ dataset }) => `datasets/manifests/${dataset}.json`
      ).sort()
    )
    expect(asked).toEqual(read)
    expect(changed).toEqual([])
  })
})

describe("candidateRuleProblem", () => {
  it("takes every rule that one price a minute can answer", () => {
    for (const rule of [
      ALWAYS,
      BY_NIGHTLY,
      BY_FIXED,
      ruleWith({
        entry: { kind: "price_move", move: 1, seconds: 60, stance: "follow" },
        exit: { after: 60 },
      }),
    ])
      expect(candidateRuleProblem(rule)).toBeNull()
    // `addCandidate` says what is wrong with it.
    expect(candidateRuleProblem("buy low")).toBeNull()
  })

  it("refuses a rule that acts between two prices of a saved day", () => {
    expect(
      candidateRuleProblem(
        ruleWith({
          entry: { kind: "price_move", move: 1, seconds: 10, stance: "follow" },
        })
      )
    ).toBe(
      "This data has one price every 60 seconds, too few for this rule. Its signal looks back 10 seconds."
    )
    expect(candidateRuleProblem(ruleWith({ exit: { after: 30 } }))).toMatch(
      /It sells after 30 seconds/
    )
    expect(candidateRuleProblem(ruleWith({ every: 30 }))).toMatch(
      /It buys every 30 seconds/
    )
    expect(
      candidateRuleProblem(
        ruleWith({ filters: { secondsLeft: { min: 5, max: 45 } } })
      )
    ).toMatch(/It buys only between 5 and 45 seconds before the close/)
    expect(
      candidateRuleProblem(
        ruleWith({
          entry: { kind: "always", side: "both" },
          order: {
            kind: "wait",
            offset: 0,
            cancelAfter: 60,
            cancelOnMove: null,
          },
        })
      )
    ).toMatch(/which of two quotes would fill first/)
  })

  it("refuses a rule that goes by large orders, which no saved day holds", () => {
    expect(
      candidateRuleProblem(
        ruleWith({
          entry: {
            kind: "big_orders",
            dollars: 100,
            seconds: 300,
            stance: "follow",
          },
        })
      )
    ).toMatch(/do not say how large orders were/)
  })
})

describe("candidateSeriesProblem", () => {
  const all: CandidateDoor = (market) => candidateSeriesOf(market, isSaved)
  const problemOf = (
    series: string[],
    door: CandidateDoor = all,
    rule: unknown = ALWAYS
  ): string | null => candidateSeriesProblem({ rule, series }, door)

  const unsavedWords = (series: string, where = "it"): string =>
    `No day of ${series} is saved yet, so nothing could be judged on ${where}.`
  const DAY_SAVED = "this candidate down when the first day is saved."

  it("has nothing against one open series, or against all of them", () => {
    expect(problemOf([ONE])).toBeNull()
    // It counts from a later day (`seriesCountsFrom`), and can be named at once.
    expect(problemOf([BITCOIN])).toBeNull()
    expect(problemOf(names(all("updown").open))).toBeNull()
    // `addCandidate` refuses a series that is named twice, and none at all.
    expect(problemOf([ONE, ONE])).toBeNull()
    expect(problemOf([])).toBeNull()
  })

  it("leaves what is no rule to the list", () => {
    expect(problemOf(["no-such-series"], all, "buy low")).toBeNull()
  })

  it("names the series that can be named when one is not known", () => {
    const list = names(all("updown").open).join(", ")
    const one = `A rule of this kind can be judged on ${list}. no-such-series is not among them. Name only series from that list.`
    expect(problemOf([ONE, "no-such-series"])).toBe(one)
    // Named twice, told once.
    expect(problemOf(["no-such-series", ONE, "no-such-series"])).toBe(one)
    expect(problemOf(["no-such-series", "nor-this-one"])).toBe(
      `A rule of this kind can be judged on ${list}. no-such-series, nor-this-one are not among them. Name only series from that list.`
    )
  })

  it("takes no rule for any other kind of market, whatever series it names", () => {
    const others = STRATEGY_VERSIONS.filter(
      ({ rule }) => rule.market !== "updown"
    )
    // A ladder rule passes `addCandidate`, and would then never take a round.
    expect(new Set(others.map(({ rule }) => rule.market))).toContain("ladder")
    for (const { rule } of others)
      for (const series of [[...seriesOfMarket(rule.market)], [ONE], []]) {
        const problem = problemOf(series, all, rule)
        expect(problem).toMatch(/^Only a rule for up-or-down contracts/)
        expect(problem).toMatch(/Backtest page/)
      }
  })

  it("takes no candidate for a series without a saved day, and says what it waits for", () => {
    const door = doorOf({
      open: [opened("OPEN"), opened("OPENED")],
      unsaved: ["NEW", "NEWER"],
    })
    const alone = `${unsavedWords("NEW")} Name other series, or write ${DAY_SAVED}`
    expect(problemOf(["NEW"], door)).toBe(alone)
    // Beside a series that is open the whole candidate waits, and no part of it gets a place.
    expect(problemOf(["OPEN", "NEW", "NEW"], door)).toBe(alone)
    expect(problemOf(["NEWER", "NEW"], door)).toBe(
      `${unsavedWords("NEWER, NEW", "them")} Name other series, or write ${DAY_SAVED}`
    )
    // Beside one that nobody keeps: both are named, each in its own sentences.
    expect(problemOf(["NEW", "none"], door)).toBe(
      `A rule of this kind can be judged on OPEN, OPENED. none is not among them. Name only series from that list. ${alone}`
    )
  })

  it("asks for no other series when none is open, and names the ones that are kept", () => {
    const door = doorOf({ unsaved: ["NEW", "NEWER"] })
    expect(problemOf(["NEW"], door)).toBe(
      `${unsavedWords("NEW")} Write ${DAY_SAVED}`
    )
    expect(problemOf(["none"], door)).toBe(
      "A rule of this kind can be judged on NEW, NEWER. none is not among them. Name only series from that list."
    )
    expect(problemOf(["a", "NEW", "b"], door)).toBe(
      `A rule of this kind can be judged on NEW, NEWER. a, b are not among them. Name only series from that list. ${unsavedWords("NEW")} Write ${DAY_SAVED}`
    )
  })

  it("takes a rule that goes by the nightly numbers only on series that have them", () => {
    const door = doorOf({
      open: [
        opened("A"),
        opened("B"),
        opened("BARE", { hasNights: false }),
        opened("BARER", { hasNights: false }),
      ],
    })
    const others = "Name only series with nightly numbers: A, B."
    expect(problemOf(["A", "B"], door, BY_NIGHTLY)).toBeNull()
    expect(problemOf(["BARE"], door, BY_NIGHTLY)).toBe(
      `This rule goes by the nightly numbers, and none are learned for BARE, so it could never be judged there. ${others}`
    )
    expect(problemOf(["BARER", "A", "BARE"], door, BY_NIGHTLY)).toBe(
      `This rule goes by the nightly numbers, and none are learned for BARE, BARER, so it could never be judged there. ${others}`
    )
    expect(
      problemOf(
        ["BARE"],
        doorOf({ open: [opened("BARE", { hasNights: false })] }),
        BY_NIGHTLY
      )
    ).toMatch(
      / No series that can be named has nightly numbers at the moment\.$/
    )
    // Every other rule reads the fixed numbers, or none.
    for (const rule of [ALWAYS, BY_FIXED])
      expect(problemOf(["BARE", "A"], door, rule)).toBeNull()
    // As the store stands.
    expect(problemOf([NO_NIGHTS.series], all, BY_NIGHTLY)).toMatch(
      new RegExp(`none are learned for ${NO_NIGHTS.series}, `)
    )
    expect(problemOf([NO_NIGHTS.series], all, BY_FIXED)).toBeNull()
  })

  it("takes only series whose contracts trade for the same time", () => {
    const door = doorOf({
      open: [opened("A"), opened("LONG", { minutes: 60 }), opened("B")],
    })
    expect(problemOf(["A", "B"], door)).toBeNull()
    expect(problemOf(["LONG"], door)).toBeNull()
    expect(problemOf(["LONG", "B", "A"], door)).toBe(
      "The contracts of these series do not trade for the same time: 15 minutes for A, B, 60 minutes for LONG. A candidate is judged on contracts that open and close together. Name series of one length, and write a candidate down for each length."
    )
  })
})
