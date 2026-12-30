/**
 * The tests of the door of the list of candidate rules: which series a candidate may
 * name, and what a refusal says about a series that waits. When the door is asked during
 * a write is tested in `candidate-store.test.ts`.
 */
import type { RuleMarket } from "@ktrader/core"
import { FAVORITES } from "@ktrader/core/rules/favorites"
import { STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import type { CandidateWish } from "@ktrader/core/watch/candidate-list"
import type { DocumentStore } from "@ktrader/db"
import { BITCOIN_15M, UPDOWN_SERIES } from "@ktrader/kalshi/coins"
import { describe, expect, it } from "vitest"

import { candidateSeriesOf } from "./candidate-door"
import { wouldWriteCandidateDown, writeCandidateDown } from "./candidate-store"
import { blobLike } from "./jobs/testing/market"
import { seriesOfMarket } from "./strategies"

const NOW = Date.UTC(2027, 0, 5, 12)
const MINUTE = 60_000
const NAME = "watch/candidates.json"

/** Two series on which a candidate can be replayed. Bitcoin's 15-minute series, the first of all, waits for a test. */
const [ONE, OTHER] = UPDOWN_SERIES.slice(1).map(({ series }) => series) as [
  string,
  string,
]
const BITCOIN = BITCOIN_15M.series

const wish = (
  rule: unknown,
  more: Partial<CandidateWish> = {}
): CandidateWish => ({
  rule,
  series: [ONE],
  line: 0,
  claim: "The side that costs 70¢ or more wins more often than its price says.",
  by: { kind: "agent", id: "shepherd" },
  ...more,
})

/** A clock that stands at this time. */
const at = (ts: number) => (): number => ts

/** What the document holds, byte for byte. Null while there is none. */
const stored = async (store: DocumentStore): Promise<string | null> => {
  const found = await store.read(NAME)
  return found && new TextDecoder().decode(found.body)
}

/** What a refused wish answers. Fails the test when it was written down. */
async function refusal(
  store: DocumentStore,
  one: CandidateWish,
  ts = NOW + 60 * MINUTE
) {
  const before = await stored(store)
  const written = await writeCandidateDown(store, one, at(ts))
  if (written.ok) throw new Error("It was written down.")
  // A refusal never touches the document.
  expect(await stored(store)).toBe(before)
  return written
}

describe("the door of the list", () => {
  it("takes only series on which a candidate can be replayed", async () => {
    const { open, waiting } = candidateSeriesOf("updown", NOW)
    // Every kept series of up-or-down contracts is open or waits.
    expect([...open, ...waiting.map(({ series }) => series)].sort()).toEqual(
      [...seriesOfMarket("updown")].sort()
    )
    expect(open).toContain(ONE)

    const store = blobLike()
    const answer = await refusal(
      store,
      wish(FAVORITES, { series: [ONE, "no-such-series"] })
    )
    expect(answer.error).toBe("bad_series")
    expect(answer.problem).toBe(
      `A rule of this kind can be replayed on ${open.join(", ")}. no-such-series is not among them. Name only series from that list.`
    )

    const two = await refusal(
      store,
      wish(FAVORITES, { series: ["no-such-series", "nor-this-one"] })
    )
    expect(two.problem).toBe(
      `A rule of this kind can be replayed on ${open.join(", ")}. no-such-series, nor-this-one are not among them. Name only series from that list.`
    )

    // Named twice, told once.
    const twice = await refusal(
      store,
      wish(FAVORITES, { series: ["no-such-series", ONE, "no-such-series"] })
    )
    expect(twice.problem).toBe(answer.problem)

    // A kind of market on which nothing is judged.
    const none = await writeCandidateDown(
      store,
      wish(FAVORITES),
      at(NOW),
      () => ({ open: [], waiting: [] })
    )
    expect(none).toMatchObject({ ok: false, error: "bad_series" })
    expect(none.ok ? "" : none.problem).toMatch(/Only a rule for up-or-down/)
    expect(await stored(store)).toBeNull()

    // Every open series is taken.
    const all = await writeCandidateDown(
      store,
      wish(FAVORITES, { series: [...open] }),
      at(NOW)
    )
    expect(all.ok ? all.entry.series : all.problem).toEqual([...open].sort())
  })

  it("takes no rule for price levels or ranges: nothing judges one yet", async () => {
    expect(candidateSeriesOf("above", NOW)).toEqual({ open: [], waiting: [] })
    expect(candidateSeriesOf("range", NOW)).toEqual({ open: [], waiting: [] })

    const levels = STRATEGY_VERSIONS.find(({ rule }) => rule.market === "above")
    if (!levels) throw new Error("The catalog has a rule for price levels.")
    const kept = seriesOfMarket("above")
    expect(kept.length).toBeGreaterThan(0)
    // Whatever series it names: its own, those of another kind, or none.
    for (const series of [[...kept], [ONE], []]) {
      const answer = await refusal(blobLike(), wish(levels.rule, { series }))
      expect(answer.error, series.join(" ")).toBe("bad_series")
      expect(answer.problem).toMatch(/Only a rule for up-or-down contracts/)
      expect(answer.problem).toMatch(/Backtest page/)
    }
  })

  it("takes no candidate for Bitcoin's 15-minute series while the watch waits with it", async () => {
    // As the watch stands: `WATCH_WAITS` in gap-signs.ts has no day yet for the end of the wait.
    const { open, waiting } = candidateSeriesOf("updown", NOW)
    expect(
      waiting,
      "The series that the watch waits with changed (WATCH_WAITS in gap-signs.ts). Bring this test up to it."
    ).toEqual([{ series: BITCOIN, until: null }])
    expect(open).not.toContain(BITCOIN)
    // However late it is: only a first day opens it.
    expect(candidateSeriesOf("updown", NOW * 2).waiting).toEqual(waiting)

    const alone = await refusal(
      blobLike(),
      wish(FAVORITES, { series: [BITCOIN] })
    )
    expect(alone.error).toBe("bad_series")
    expect(alone.problem).toBe(
      `${BITCOIN} cannot be named yet. The watch judges nothing on its markets until a test of the strategy has run, and the day on which that wait ends is not set yet. Name other series, or write this candidate down when the wait has ended.`
    )

    // Beside a series that is open: the whole candidate waits, and no part of it gets a place.
    const beside = await refusal(
      blobLike(),
      wish(FAVORITES, { series: [ONE, BITCOIN] })
    )
    expect(beside.problem).toBe(alone.problem)
    // Named twice, told once.
    const twice = await refusal(
      blobLike(),
      wish(FAVORITES, { series: [BITCOIN, ONE, BITCOIN] })
    )
    expect(twice.problem).toBe(alone.problem)

    // Beside one that nobody keeps: both are named, each in its own sentences.
    const both = await refusal(
      blobLike(),
      wish(FAVORITES, { series: [BITCOIN, "no-such-series"] })
    )
    expect(both.problem).toBe(
      `A rule of this kind can be replayed on ${open.join(", ")}. no-such-series is not among them. Name only series from that list. ${alone.problem}`
    )
  })

  it("opens a series at the moment at which the watch stops waiting with it, by the time of the entry", async () => {
    const FIRST = Date.UTC(2027, 0, 18)
    // The watch waits with Bitcoin's until FIRST, with ONE without an end, and with no other.
    const waitsUntil = (series: string): number | null =>
      series === BITCOIN ? FIRST : series === ONE ? null : 0
    const door = (market: RuleMarket, ts: number) =>
      candidateSeriesOf(market, ts, waitsUntil)

    expect(door("updown", FIRST - 1).waiting).toEqual([
      { series: BITCOIN, until: FIRST },
      { series: ONE, until: null },
    ])
    expect(door("updown", FIRST).waiting).toEqual([
      { series: ONE, until: null },
    ])
    expect(door("updown", FIRST).open.slice(0, 2)).toEqual([BITCOIN, OTHER])
    // Another kind of market has no series at all, whatever the watch waits with.
    expect(door("above", FIRST)).toEqual({ open: [], waiting: [] })

    const one = wish(FAVORITES, { series: [BITCOIN] })
    const store = blobLike()
    const early = await writeCandidateDown(store, one, at(FIRST - 1), door)
    expect(early).toMatchObject({ ok: false, error: "bad_series" })
    expect(await stored(store)).toBeNull()
    // The dry run answers as the write does, at both moments.
    expect(await wouldWriteCandidateDown(store, one, FIRST - 1, door)).toEqual(
      early
    )
    expect((await wouldWriteCandidateDown(store, one, FIRST, door)).ok).toBe(
      true
    )

    const written = await writeCandidateDown(store, one, at(FIRST), door)
    expect(written.ok ? written.entry : written.problem).toMatchObject({
      place: 1,
      ts: FIRST,
      series: [BITCOIN],
    })
  })

  it("says from when a waiting series can be named, once that day is set", async () => {
    const FIRST = Date.UTC(2027, 0, 18)
    const LATER = Date.UTC(2027, 1, 3, 9, 30)
    const waitsUntil = (series: string): number | null =>
      series === BITCOIN
        ? FIRST
        : series === ONE
          ? null
          : series === OTHER
            ? LATER
            : 0
    const door = (market: RuleMarket, ts: number) =>
      candidateSeriesOf(market, ts, waitsUntil)
    const problemOf = async (series: string[], seriesOf = door) => {
      const answer = await writeCandidateDown(
        blobLike(),
        wish(FAVORITES, { series }),
        at(FIRST - 1),
        seriesOf
      )
      return answer.ok ? "It was written down." : answer.problem
    }
    const dated = (series: string, from: string): string =>
      `${series} cannot be named before ${from}. Until then the watch judges nothing on its markets, because of a test of the strategy.`
    const last =
      "Name other series, or write this candidate down when the wait has ended."

    expect(await problemOf([BITCOIN])).toBe(
      `${dated(BITCOIN, "2027-01-18, 00:00 UTC")} ${last}`
    )
    // Each with its own day, to the minute.
    expect(await problemOf([OTHER, BITCOIN])).toBe(
      `${dated(OTHER, "2027-02-03, 09:30 UTC")} ${dated(BITCOIN, "2027-01-18, 00:00 UTC")} ${last}`
    )
    // Those without a day are named together and first, whatever the order of the wish.
    expect(await problemOf([BITCOIN, ONE])).toBe(
      `${ONE} cannot be named yet. The watch judges nothing on its markets until a test of the strategy has run, and the day on which that wait ends is not set yet. ${dated(BITCOIN, "2027-01-18, 00:00 UTC")} ${last}`
    )
    expect(
      await problemOf([ONE, BITCOIN], (market, ts) =>
        candidateSeriesOf(market, ts, (series) =>
          series === ONE || series === BITCOIN ? null : 0
        )
      )
    ).toBe(
      `${ONE}, ${BITCOIN} cannot be named yet. The watch judges nothing on their markets until a test of the strategy has run, and the day on which that wait ends is not set yet. ${last}`
    )
    // A day that no date holds is told as a day that is not set.
    expect(
      await problemOf([BITCOIN], (market, ts) =>
        candidateSeriesOf(market, ts, (series) =>
          series === BITCOIN ? Infinity : 0
        )
      )
    ).toBe(
      `${BITCOIN} cannot be named yet. The watch judges nothing on its markets until a test of the strategy has run, and the day on which that wait ends is not set yet. ${last}`
    )
  })

  it("says so when no series is open at all, and asks for no other series then", async () => {
    const closed = () => ({
      open: [],
      waiting: [
        { series: ONE, until: null },
        { series: OTHER, until: Date.UTC(2027, 0, 18) },
      ],
    })
    const problemOf = async (series: string[]) => {
      const answer = await writeCandidateDown(
        blobLike(),
        wish(FAVORITES, { series }),
        at(NOW),
        closed
      )
      return answer.ok ? "It was written down." : answer.problem
    }
    const noneOpen =
      "No series can be named for a rule of this kind at the moment: the watch waits with every one that ktrader keeps for it."

    expect(await problemOf(["no-such-series"])).toBe(
      `${noneOpen} no-such-series is not among them. Write this candidate down when the wait has ended, and name a series that ktrader keeps.`
    )
    expect(await problemOf([ONE])).toBe(
      `${ONE} cannot be named yet. The watch judges nothing on its markets until a test of the strategy has run, and the day on which that wait ends is not set yet. Write this candidate down when the wait has ended.`
    )
    expect(await problemOf(["a", OTHER, "b"])).toBe(
      `${noneOpen} a, b are not among them. ${OTHER} cannot be named before 2027-01-18, 00:00 UTC. Until then the watch judges nothing on its markets, because of a test of the strategy. Write this candidate down when the wait has ended.`
    )
  })
})
