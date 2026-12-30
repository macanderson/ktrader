/**
 * The tests of the door of the list of candidate rules, in these parts:
 *
 * 1. `candidateSeriesOf`: which series are open, wait or have no saved day at a moment
 * 2. `readCandidateDoor`: the same as the store stands
 * 3. `candidateSeriesProblem`: what a refusal says, for each reason and for several at once
 *
 * When the door is asked during a write is tested in `candidate-store.test.ts`.
 */
import type { RuleMarket } from "@ktrader/core"
import { ruleWith } from "@ktrader/core/sim/testing"
import { STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import type { DocumentStore } from "@ktrader/db"
import { BITCOIN_15M, UPDOWN_SERIES } from "@ktrader/kalshi/coins"
import { describe, expect, it } from "vitest"

import {
  candidateSeriesOf,
  candidateSeriesProblem,
  readCandidateDoor,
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

/** A door that is the same for every market and at every moment. */
const doorOf =
  (kept: Partial<CandidateSeries>): CandidateDoor =>
  () => ({ open: [], waiting: [], unsaved: [], ...kept })

describe("candidateSeriesOf", () => {
  it("puts every kept series of up-or-down contracts into one of three lists", () => {
    const { open, waiting, unsaved } = candidateSeriesOf(
      "updown",
      NOW,
      (series) => series !== OTHER
    )
    expect(names(open)).toContain(ONE)
    expect(unsaved).toEqual([OTHER])
    expect(
      [
        ...names(open),
        ...waiting.map(({ series }) => series),
        ...unsaved,
      ].sort()
    ).toEqual([...seriesOfMarket("updown")].sort())
  })

  it("has no series for price levels or ranges: nothing judges one yet", () => {
    // Some are kept, so it is the door that opens none.
    expect(seriesOfMarket("above").length).toBeGreaterThan(0)
    for (const market of ["above", "range"] as const)
      expect(candidateSeriesOf(market, NOW, isSaved)).toEqual({
        open: [],
        waiting: [],
        unsaved: [],
      })
  })

  it("lets Bitcoin's 15-minute series wait, saved or not, as the watch stands", () => {
    const { open, waiting } = candidateSeriesOf("updown", NOW, isSaved)
    expect(
      waiting,
      "The series that the watch waits with changed (WATCH_WAITS in gap-signs.ts). Bring this test up to it."
    ).toEqual([{ series: BITCOIN, until: null }])
    expect(names(open)).not.toContain(BITCOIN)
    // However late it is: only a first day opens it. And it is told as waiting before anything else.
    expect(candidateSeriesOf("updown", NOW * 2, () => false).waiting).toEqual(
      waiting
    )
  })

  it("opens a series at the moment at which the watch stops waiting with it", () => {
    const FIRST = Date.UTC(2027, 0, 18)
    // The watch waits with Bitcoin's until FIRST, with ONE without an end, and with no other.
    const at = (ts: number, market: RuleMarket = "updown"): CandidateSeries =>
      candidateSeriesOf(market, ts, isSaved, (series) =>
        series === BITCOIN ? FIRST : series === ONE ? null : 0
      )

    expect(at(FIRST - 1).waiting).toEqual([
      { series: BITCOIN, until: FIRST },
      { series: ONE, until: null },
    ])
    expect(at(FIRST).waiting).toEqual([{ series: ONE, until: null }])
    expect(names(at(FIRST).open)[0]).toBe(BITCOIN)
    // A moment that is none opens nothing.
    expect(at(Number.NaN).open).toEqual([])
    // Another kind of market has no series at all, whatever the watch waits with.
    expect(at(FIRST, "above").waiting).toEqual([])
  })

  it("says how long the contracts of an open series trade, and whether nightly numbers are learned for its coin", () => {
    const { open } = candidateSeriesOf("updown", NOW, isSaved, () => 0)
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
    names((await readCandidateDoor(store))("updown", NOW).open)

  it("opens a series once one day of it is saved", async () => {
    const store = blobLike()
    expect(await openIn(store)).toEqual([])
    await saveDays(store, FIRST_PLAN.id, [windowsOf(0, 1)])
    expect(await openIn(store)).toEqual([ONE])
    await saveFirstDays(store)
    expect(await openIn(store)).toEqual(
      seriesOfMarket("updown").filter((series) => series !== BITCOIN)
    )
  })

  it("takes a list of saved days that cannot be read for none", async () => {
    const store = blobLike()
    await saveFirstDays(store)
    await store.write(`datasets/manifests/${FIRST_PLAN.id}.json`, "{")
    const { open, unsaved } = (await readCandidateDoor(store))("updown", NOW)
    expect(unsaved).toEqual([ONE])
    expect(names(open)).toContain(OTHER)
  })

  it("reads the lists of saved days and no market of them, and asks the store no second time", async () => {
    const inner = blobLike()
    await saveFirstDays(inner)
    const { store, asked, changed } = listening(inner)
    const door = await readCandidateDoor(store)
    const read = [...asked]
    door("updown", NOW)
    door("updown", NOW + 1)

    expect([...read].sort()).toEqual(
      UPDOWN_SERIES.map(
        ({ dataset }) => `datasets/manifests/${dataset}.json`
      ).sort()
    )
    expect(asked).toEqual(read)
    expect(changed).toEqual([])
  })

  it("asks the wait that it is given", async () => {
    const store = blobLike()
    await saveFirstDays(store)
    const door = await readCandidateDoor(store, (series) =>
      series === ONE ? NOW + 1 : 0
    )
    expect(door("updown", NOW).waiting).toEqual([
      { series: ONE, until: NOW + 1 },
    ])
    expect(names(door("updown", NOW).open)).toContain(BITCOIN)
    expect(door("updown", NOW + 1).waiting).toEqual([])
  })
})

describe("candidateSeriesProblem", () => {
  const all: CandidateDoor = (market, ts) =>
    candidateSeriesOf(market, ts, isSaved)
  const problemOf = (
    series: string[],
    door: CandidateDoor = all,
    rule: unknown = ALWAYS
  ): string | null => candidateSeriesProblem({ rule, series }, NOW, door)

  const undated = (series: string, whose = "its"): string =>
    `${series} cannot be named yet. The watch judges nothing on ${whose} markets until a test of the strategy has run, and the day on which that wait ends is not set yet.`
  const dated = (series: string, from: string): string =>
    `${series} cannot be named before ${from}. Until then the watch judges nothing on its markets, because of a test of the strategy.`
  const unsavedWords = (series: string, where = "it"): string =>
    `No day of ${series} is saved yet, so nothing could be judged on ${where}.`
  const later = (when: string): string =>
    `Name other series, or write this candidate down when ${when}.`
  const WAIT_ENDED = "the wait has ended"
  const DAY_SAVED = "the first day is saved"

  it("has nothing against one open series, or against all of them", () => {
    expect(problemOf([ONE])).toBeNull()
    expect(problemOf(names(all("updown", NOW).open))).toBeNull()
    // `addCandidate` refuses a series that is named twice, and none at all.
    expect(problemOf([ONE, ONE])).toBeNull()
    expect(problemOf([])).toBeNull()
  })

  it("leaves what is no rule, and a time that is none, to the list", () => {
    expect(problemOf(["no-such-series"], all, "buy low")).toBeNull()
    for (const ts of [Number.NaN, -1, Infinity])
      expect(
        candidateSeriesProblem(
          { rule: ALWAYS, series: ["no-such-series"] },
          ts,
          all
        )
      ).toBeNull()
  })

  it("names the series that can be named when one is not known", () => {
    const list = names(all("updown", NOW).open).join(", ")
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

  it("takes no candidate for Bitcoin's 15-minute series while the watch waits with it", () => {
    const alone = `${undated(BITCOIN)} ${later(WAIT_ENDED)}`
    expect(problemOf([BITCOIN])).toBe(alone)
    // Beside a series that is open the whole candidate waits, and no part of it gets a place.
    expect(problemOf([ONE, BITCOIN])).toBe(alone)
    expect(problemOf([BITCOIN, ONE, BITCOIN])).toBe(alone)
    // Beside one that nobody keeps: both are named, each in its own sentences.
    expect(problemOf([BITCOIN, "no-such-series"])).toMatch(
      /no-such-series is not among them\. Name only series from that list\. /
    )
    expect(problemOf([BITCOIN, "no-such-series"])?.endsWith(alone)).toBe(true)
  })

  it("says from when a waiting series can be named, once that day is set", () => {
    const door = doorOf({
      open: [opened("OPEN")],
      waiting: [
        { series: "A", until: Date.UTC(2027, 0, 18) },
        { series: "B", until: Date.UTC(2027, 1, 3, 9, 30) },
        { series: "C", until: null },
        { series: "D", until: null },
        // No date holds it, so it is told as a day that is not set.
        { series: "E", until: Infinity },
      ],
    })
    const [a, b] = [
      dated("A", "2027-01-18, 00:00 UTC"),
      dated("B", "2027-02-03, 09:30 UTC"),
    ]
    expect(problemOf(["A"], door)).toBe(`${a} ${later(WAIT_ENDED)}`)
    // Each with its own day, to the minute, in the order in which they were named.
    expect(problemOf(["B", "A"], door)).toBe(`${b} ${a} ${later(WAIT_ENDED)}`)
    // Those without a day are named together and first.
    expect(problemOf(["A", "C"], door)).toBe(
      `${undated("C")} ${a} ${later(WAIT_ENDED)}`
    )
    expect(problemOf(["C", "D"], door)).toBe(
      `${undated("C, D", "their")} ${later(WAIT_ENDED)}`
    )
    expect(problemOf(["E"], door)).toBe(`${undated("E")} ${later(WAIT_ENDED)}`)
  })

  it("takes no candidate for a series without a saved day, and says what it waits for", () => {
    const door = doorOf({
      open: [opened("OPEN")],
      waiting: [{ series: "HELD", until: null }],
      unsaved: ["NEW", "NEWER"],
    })
    const alone = `${unsavedWords("NEW")} ${later(DAY_SAVED)}`
    expect(problemOf(["NEW"], door)).toBe(alone)
    expect(problemOf(["OPEN", "NEW", "NEW"], door)).toBe(alone)
    expect(problemOf(["NEWER", "NEW"], door)).toBe(
      `${unsavedWords("NEWER, NEW", "them")} ${later(DAY_SAVED)}`
    )
    expect(problemOf(["NEW", "HELD", "none"], door)).toBe(
      `A rule of this kind can be judged on OPEN. none is not among them. Name only series from that list. ${undated("HELD")} ${unsavedWords("NEW")} ${later(`${WAIT_ENDED} and ${DAY_SAVED}`)}`
    )
  })

  it("asks for no other series when none is open", () => {
    const door = doorOf({
      waiting: [{ series: "HELD", until: null }],
      unsaved: ["NEW"],
    })
    const noneOpen =
      "No series can be named for a rule of this kind at the moment: the watch waits with each one that ktrader keeps for it, or no day of it is saved yet."
    expect(problemOf(["none"], door)).toBe(
      `${noneOpen} none is not among them. Write this candidate down when one of them can be named, and name one that ktrader keeps.`
    )
    expect(problemOf(["NEW"], door)).toBe(
      `${unsavedWords("NEW")} Write this candidate down when ${DAY_SAVED}.`
    )
    expect(problemOf(["a", "HELD", "b"], door)).toBe(
      `${noneOpen} a, b are not among them. ${undated("HELD")} Write this candidate down when ${WAIT_ENDED}.`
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
