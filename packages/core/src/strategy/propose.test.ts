import { describe, expect, it } from "vitest"

import type { BacktestStats } from "../backtest"
import type { Rule } from "../rule"
import { EVERY_MINUTE, LEARNED_ODDS } from "../rules/learned-odds"
import { COMPARE_DAYS, COMPARE_TRADES } from "./compare"
import {
  type ProposalEvidence,
  type ProposalVersion,
  type ProposeInput,
  judgePlaces,
  PROPOSAL_DAYS,
  proposeSwaps,
} from "./propose"
import type { RecentEdge } from "./recent"

const version = (
  id: string,
  strategyId = "learned-odds",
  rule = LEARNED_ODDS
): ProposalVersion => ({ id, strategyId, hash: `hash of ${id}`, rule })

const [ON_DUTY, BETTER, BEST, OTHER] = [
  version("learned-odds@1"),
  version("learned-odds@2", "learned-odds", EVERY_MINUTE),
  version("learned-odds@3"),
  version("above-98@1", "above-98"),
] as const
const CATALOG = [ON_DUTY, BETTER, BEST, OTHER]

const stats = (more: Partial<BacktestStats>): BacktestStats => ({
  trades: COMPARE_TRADES,
  markets: COMPARE_TRADES,
  days: COMPARE_DAYS,
  net: 200,
  margin: 100,
  t: 4,
  winRate: 0.6,
  avgPaid: 6_000,
  pnl: 6_000_000,
  fees: 0,
  maxDrawdown: 0,
  worstDay: 0,
  bestDay: 0,
  ...more,
})

/** A test whose three windows are the same but for what `more` says of each. */
const test = (
  more: Partial<Record<7 | 28 | 90, Partial<BacktestStats>>> = {}
): RecentEdge[] =>
  ([7, 28, 90] as const).map((days) => ({
    days,
    stats: stats(more[days] ?? {}),
  }))

/** The version on duty made half of what a good one makes. */
const WEAKER = test({ 28: { pnl: 3_000_000 }, 90: { pnl: 3_000_000 } })

const evidenceOf =
  (tests: Record<string, RecentEdge[] | undefined>): ProposalEvidence =>
  (from, to) => {
    const [now, then] = [tests[from], tests[to]]
    return now && then ? { from: now, to: then, held: 90 } : null
  }

const propose = (
  tests: Record<string, RecentEdge[] | undefined>,
  more: Partial<ProposeInput> = {}
) =>
  proposeSwaps({
    places: [{ legId: "btc", ...ON_DUTY, series: ["KXBTC15M"] }],
    catalog: CATALOG,
    evidence: evidenceOf(tests),
    canTrade: () => true,
    ...more,
  })

describe("what the last days propose", () => {
  it("proposes the version of the same strategy that made more in 28 and in 90 days", () => {
    const [proposal, ...more] = propose({
      [ON_DUTY.hash]: WEAKER,
      [BETTER.hash]: test(),
      // Another strategy stands beside this one and never takes its place.
      [OTHER.hash]: test({ 28: { pnl: 9e9 }, 90: { pnl: 9e9 } }),
    })
    expect(more).toEqual([])
    expect(proposal).toMatchObject({
      legId: "btc",
      from: { id: "learned-odds@1" },
      to: { id: "learned-odds@2" },
      series: [{ series: "KXBTC15M" }],
    })
  })

  it("takes the one that made the most in the last 28 days", () => {
    const [proposal] = propose({
      [ON_DUTY.hash]: WEAKER,
      [BETTER.hash]: test(),
      [BEST.hash]: test({ 28: { pnl: 7_000_000 } }),
    })
    expect(proposal?.to.id).toBe("learned-odds@3")
  })

  it("takes a week without a trade, and one with a loss that can be chance", () => {
    for (const week of [
      { trades: 0, net: 0 },
      { net: -100, margin: 100 },
    ])
      expect(
        propose({ [ON_DUTY.hash]: WEAKER, [BETTER.hash]: test({ 7: week }) })
      ).toHaveLength(1)
  })

  it("proposes nothing that cannot be compared or traded", () => {
    const tests = { [ON_DUTY.hash]: WEAKER, [BETTER.hash]: test() }
    // No test of the version on duty.
    expect(propose({ [BETTER.hash]: test() })).toEqual([])
    // An engine that is too old for the better rule.
    expect(
      propose(tests, { canTrade: (rule) => rule !== BETTER.rule })
    ).toEqual([])
    // A rule of the owner's own, and a place that names no series.
    for (const place of [
      { ...ON_DUTY, hash: "a rule of the owner", series: ["KXBTC15M"] },
      { ...ON_DUTY, series: [] },
    ])
      expect(propose(tests, { places: [{ legId: null, ...place }] })).toEqual(
        []
      )
    // Two tests that share less than the 28 days.
    expect(
      propose(tests, {
        evidence: () => ({ from: WEAKER, to: test(), held: 27 }),
      })
    ).toEqual([])
  })

  it("keeps a rule for small edges and the main rule beside it from buying the same signal", () => {
    const edges = (minEdge: number, maxEdge?: number): Rule => ({
      ...LEARNED_ODDS,
      entry: { kind: "edge", odds: "blended", minEdge, maxEdge },
    })
    const [main, small, wide, better] = [
      version("learned-odds@12", "learned-odds", edges(1)),
      version("learned-odds@13", "learned-odds", edges(0.5, 1)),
      version("learned-odds@9", "learned-odds", edges(0.5)),
      version("learned-odds@14", "learned-odds", edges(1)),
    ]
    const at = (
      legId: string,
      { hash, rule }: ProposalVersion,
      series: string
    ) => ({
      legId,
      hash,
      rule,
      series: [series],
    })
    const swaps = (
      catalog: ProposalVersion[],
      places: ReturnType<typeof at>[]
    ) =>
      proposeSwaps({
        places,
        catalog,
        canTrade: () => true,
        // Whatever is not on duty looks better.
        evidence: () => ({ from: WEAKER, to: test(), held: 90 }),
      }).map(({ legId, to }) => [legId, to.id])
    const both = [at("main", main, "KXBTC15M"), at("small", small, "KXBTC15M")]
    // The wide one buys what both of them buy.
    expect(swaps([main, small, wide], both)).toEqual([])
    // One for the same edges as the main rule takes its place, and only its place.
    expect(swaps([main, small, wide, better], both)).toEqual([
      ["main", better.id],
    ])
    // Half a cent by other odds can be the cent of the main rule: nobody can tell them apart.
    const nightly = version("learned-odds@15", "learned-odds", {
      ...LEARNED_ODDS,
      entry: { kind: "edge", odds: "blended", minEdge: 1, numbers: "nightly" },
    })
    expect(swaps([main, small, nightly], both)).toEqual([])
    // The owner's own copy of the small one is in no catalog, and buys the same.
    const own = { ...small, hash: "the owner's own" }
    expect(
      swaps([main, small, wide], [both[0]!, at("own", own, "KXBTC15M")])
    ).toEqual([])
    // With the main rule alone there is nothing that the wide one could buy twice.
    expect(swaps([main, small, wide], [both[0]!])).toEqual([["main", wide.id]])
    // Nor on another coin.
    expect(
      swaps([main, wide], [both[0]!, at("eth", wide, "KXETH15M")])
    ).toContainEqual(["main", wide.id])
  })

  it("proposes no version that waits for its minute beside one that does not: they decide a turn by other odds", () => {
    const edges = (minEdge: number, maxEdge?: number, waits?: true): Rule => ({
      ...EVERY_MINUTE,
      entry: {
        kind: "edge",
        odds: "blended",
        minEdge,
        ...(maxEdge !== undefined && { maxEdge }),
        ...(waits && { waitsForMinute: waits }),
      },
    })
    const main = version("learned-odds@12", "learned-odds", edges(1))
    const waiting = version(
      "learned-odds@14",
      "learned-odds",
      edges(1, undefined, true)
    )
    const small = version("learned-odds@13", "learned-odds", edges(0.5, 1))
    const smallWaiting = version(
      "learned-odds@15",
      "learned-odds",
      edges(0.5, 1, true)
    )
    const swaps = (beside: ProposalVersion[]) =>
      proposeSwaps({
        places: [main, ...beside].map((one) => ({
          legId: one.id,
          ...one,
          series: ["KXBTC15M"],
        })),
        catalog: [main, waiting],
        canTrade: () => true,
        evidence: () => ({ from: WEAKER, to: test(), held: 90 }),
      }).map(({ to }) => to.id)
    expect(swaps([small])).toEqual([])
    // Alone it can take the place, and so it can beside one that waits as well.
    expect(swaps([])).toEqual([waiting.id])
    expect(swaps([smallWaiting])).toEqual([waiting.id])
  })

  it("proposes the version that does not wait where a test speaks for both, and never its double once the owner deleted it", () => {
    const edges = (waits?: true): Rule => ({
      ...EVERY_MINUTE,
      entry: {
        ...{ kind: "edge", odds: "blended", minEdge: 1 },
        ...(waits && { waitsForMinute: waits }),
      },
    })
    const main = version("learned-odds@12", "learned-odds", edges())
    const double = version("learned-odds@14", "learned-odds", edges(true))
    // The double comes first and was tested on one good day more.
    const swaps = (isDeleted: (one: ProposalVersion) => boolean) =>
      proposeSwaps({
        places: [{ legId: "one", ...ON_DUTY, series: ["KXBTC15M"] }],
        catalog: [double, ON_DUTY, main],
        canTrade: () => true,
        isDeleted,
        evidence: (_, to) => ({
          ...{ from: WEAKER, held: 90 },
          to: to === double.hash ? test({ 28: { pnl: 6_000_001 } }) : test(),
        }),
      }).map(({ to }) => to.id)
    expect(swaps(() => false)).toEqual([main.id])
    expect(swaps(({ id }) => id === main.id)).toEqual([])
  })

  it("asks every series of a place, and leaves alone what another place trades there", () => {
    const tests = { [ON_DUTY.hash]: WEAKER, [BETTER.hash]: test() }
    const onTwo = {
      legId: "coins",
      ...ON_DUTY,
      series: ["KXETH15M", "KXSOL15M"],
    }
    expect(propose(tests, { places: [onTwo] })).toHaveLength(1)
    expect(
      propose(tests, {
        places: [onTwo],
        // Solana has no test of the better one.
        evidence: (from, to, series) =>
          to === BETTER.hash && series === "KXSOL15M"
            ? null
            : evidenceOf(tests)(from, to, series),
      })
    ).toEqual([])
    expect(
      propose(tests, {
        places: [onTwo, { legId: "sol", ...BETTER, series: ["KXSOL15M"] }],
      }).map(({ legId }) => legId)
    ).toEqual([])
  })
})

describe("why nothing is proposed for a place", () => {
  const AT = "KXBTC15M"
  const why = (more: Partial<ProposeInput>) =>
    judgePlaces({
      places: [{ legId: "btc", ...ON_DUTY, series: [AT] }],
      catalog: CATALOG,
      evidence: () => null,
      canTrade: () => true,
      ...more,
    }).map((one) => one.why)
  const same = { from: test(), to: test(), held: 90 }
  const better = { from: WEAKER, to: test(), held: 90 }
  /** What the other version is compared by, for each of the two in the catalog. */
  const each =
    (ofBetter: ReturnType<ProposalEvidence>, ofBest: typeof ofBetter) =>
    (_: string, to: string) => (to === BETTER.hash ? ofBetter : ofBest)

  it("gives a place its proposal or its reason, in the order of the plan", () => {
    const places = [
      { legId: "own", ...ON_DUTY, hash: "the owner's own", series: ["KXETH"] },
      { legId: "btc", ...ON_DUTY, series: [AT] },
    ]
    const verdicts = judgePlaces({
      places,
      catalog: CATALOG,
      evidence: () => better,
      canTrade: () => true,
    })
    expect(
      verdicts.map(({ place, swap, why: reason }) => [
        place.legId,
        swap?.to.id,
        reason?.kind,
      ])
    ).toEqual([
      ["own", undefined, "not_in_catalog"],
      ["btc", "learned-odds@2", undefined],
    ])
  })

  it("says that a rule without other versions, or without a series, has nothing to be compared with", () => {
    const place = { legId: "btc", ...ON_DUTY, series: [AT] }
    expect(why({ places: [{ ...place, hash: "the owner's own" }] })).toEqual([
      { kind: "not_in_catalog" },
    ])
    expect(why({ places: [{ ...place, series: [] }] })).toEqual([
      { kind: "no_series" },
    ])
    // Its only neighbour is of another strategy.
    expect(why({ catalog: [ON_DUTY, OTHER], evidence: () => better })).toEqual([
      { kind: "no_other_version" },
    ])
    // The owner deleted both others.
    expect(
      why({ evidence: () => better, isDeleted: ({ id }) => id !== ON_DUTY.id })
    ).toEqual([{ kind: "no_other_version" }])
    // Both others would buy what a copy of the rule buys beside it.
    const beside = { ...place, legId: "own", hash: "the owner's own" }
    expect(why({ evidence: () => better, places: [place, beside] })[0]).toEqual(
      { kind: "no_other_version" }
    )
  })

  it("counts those that were compared, and those that could not be yet", () => {
    expect(why({ evidence: () => same })).toEqual([
      { kind: "none_better", compared: 2, notCompared: 0, neverCompared: 0 },
    ])
    for (const open of [null, "too_old", { ...better, held: 27 }] as const)
      expect(why({ evidence: each(same, open) })).toEqual([
        { kind: "none_better", compared: 1, notCompared: 1, neverCompared: 0 },
      ])
    expect(why({ evidence: each(same, "never") })).toEqual([
      { kind: "none_better", compared: 1, notCompared: 0, neverCompared: 1 },
    ])
  })

  it("says that nothing is ever compared only when that holds for every other version", () => {
    const never = [{ kind: "never_tested", series: AT }]
    expect(why({ evidence: () => "never" })).toEqual(never)
    for (const other of [null, "too_old", "sealed"] as const) {
      const alone = why({ evidence: () => other })
      expect(alone).not.toEqual(never)
      expect(why({ evidence: each("never", other) })).toEqual(alone)
      expect(why({ evidence: each(other, "never") })).toEqual(alone)
    }
  })

  it("proposes the same whether a missing test can still come or not", () => {
    const places = [{ legId: "both", ...ON_DUTY, series: [AT, "KXSOL15M"] }]
    const found = ["never", null, "too_old", better, same] as const
    const kinds = new Set<string | undefined>()
    for (const btc of found)
      for (const sol of found)
        for (const best of found) {
          const swapsWith = (missing: "never" | null) =>
            judgePlaces({
              places,
              catalog: CATALOG,
              canTrade: () => true,
              evidence: (_, to, series) => {
                const pair =
                  to !== BETTER.hash ? best : series === AT ? btc : sol
                return pair === "never" ? missing : pair
              },
            }).map(({ swap }) => swap)
          expect(swapsWith("never")).toEqual(swapsWith(null))
          kinds.add(swapsWith("never")[0]?.to.id)
        }
    // Some of these do propose something, and some do not.
    expect(kinds.size).toBeGreaterThan(1)
  })

  it("names of two short tests on one place the shorter, in whichever order they stand", () => {
    const shortest = [{ kind: "too_few_days", held: 9, series: AT }]
    for (const series of [
      [AT, "KXSOL15M"],
      ["KXSOL15M", AT],
    ])
      expect(
        judgePlaces({
          places: [{ legId: "both", ...ON_DUTY, series }],
          catalog: CATALOG,
          canTrade: () => true,
          evidence: (_from, _to, one) => ({
            ...better,
            held: one === AT ? 9 : 20,
          }),
        }).map(({ why }) => why)
      ).toEqual(shortest)
  })

  it("says how many of the days the nearest version shares", () => {
    expect(PROPOSAL_DAYS.bar).toBe(28)
    expect(why({})).toEqual([{ kind: "too_few_days", held: 0, series: AT }])
    expect(
      why({
        evidence: each({ ...better, held: 12 }, { ...better, held: 27 }),
      })
    ).toEqual([{ kind: "too_few_days", held: 27, series: AT }])
  })

  it("says that the tests are too old, also when another version has no test or a short one", () => {
    for (const other of ["too_old", null, { ...better, held: 5 }] as const) {
      const old = [{ kind: "tests_too_old", series: AT }]
      expect(why({ evidence: each("too_old", other) })).toEqual(old)
      expect(why({ evidence: each(other, "too_old") })).toEqual(old)
    }
  })

  it("says that the newer days are kept unseen before it speaks of an old or a short test", () => {
    for (const other of [
      "sealed",
      "too_old",
      null,
      { ...better, held: 5 },
    ] as const) {
      const sealed = [{ kind: "tests_sealed", series: AT }]
      expect(why({ evidence: each("sealed", other) })).toEqual(sealed)
      expect(why({ evidence: each(other, "sealed") })).toEqual(sealed)
    }
    expect(why({ evidence: each(same, "sealed") })).toEqual([
      { kind: "none_better", compared: 1, notCompared: 1, neverCompared: 0 },
    ])
  })

  it("names the better version that the engine of the bot cannot trade", () => {
    const canTrade = (rule: Rule) => rule !== BETTER.rule
    expect(why({ evidence: each(better, same), canTrade })).toEqual([
      { kind: "bot_too_old", better: BETTER },
    ])
    // One that it cannot trade and that is no better is nothing to update for.
    expect(why({ evidence: () => same, canTrade })).toEqual([
      { kind: "none_better", compared: 2, notCompared: 0, neverCompared: 0 },
    ])
    // Another one that it can trade is proposed all the same.
    expect(why({ evidence: () => better, canTrade })).toEqual([null])
  })

  it("names the series that the comparison waits for, and takes one that falls short for an answer", () => {
    const places = [{ legId: "both", ...ON_DUTY, series: [AT, "KXSOL15M"] }]
    const onSol =
      (btc: ReturnType<ProposalEvidence>, sol: typeof btc): ProposalEvidence =>
      (_from, _to, series) =>
        series === AT ? btc : sol
    const reason = (...on: Parameters<typeof onSol>) =>
      why({ places, evidence: onSol(...on) })[0]
    const short = (held: number) => ({ ...better, held })
    expect(reason(better, short(14))).toEqual({
      kind: "too_few_days",
      held: 14,
      series: "KXSOL15M",
    })
    // The one with the fewest days decides when all of them can be compared.
    expect(reason(short(9), short(14))).toMatchObject({ held: 9, series: AT })
    expect(reason(short(9), "too_old")).toEqual({
      kind: "tests_too_old",
      series: "KXSOL15M",
    })
    expect(reason("too_old", short(9))).toMatchObject({ series: AT })
    for (const other of ["too_old", short(9), better] as const) {
      const kind = "tests_sealed"
      expect(reason("sealed", other)).toEqual({ kind, series: AT })
      expect(reason(other, "sealed")).toEqual({ kind, series: "KXSOL15M" })
    }
    for (const other of [
      "sealed",
      "too_old",
      short(9),
      null,
      better,
    ] as const) {
      const kind = "never_tested"
      expect(reason("never", other)).toEqual({ kind, series: AT })
      expect(reason(other, "never")).toEqual({ kind, series: "KXSOL15M" })
    }
    // Solana cannot make up for Bitcoin any more.
    for (const sol of [short(14), "too_old", "never", better] as const)
      expect(reason(same, sol)).toEqual({
        kind: "none_better",
        compared: 2,
        notCompared: 0,
        neverCompared: 0,
      })
  })
})
