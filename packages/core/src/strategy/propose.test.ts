import { describe, expect, it } from "vitest"

import type { BacktestStats } from "../backtest"
import type { Rule } from "../rule"
import { EVERY_MINUTE, LEARNED_ODDS } from "../rules/learned-odds"
import { COMPARE_DAYS, COMPARE_TRADES } from "./compare"
import {
  type ProposalEvidence,
  type ProposalVersion,
  type ProposeInput,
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

  it("proposes no version that is retired, and another one for a place that holds such a one", () => {
    const tests = {
      [ON_DUTY.hash]: WEAKER,
      [BETTER.hash]: test(),
      [BEST.hash]: test({ 28: { pnl: 7_000_000 } }),
    }
    const catalog = CATALOG.map((one) =>
      one === ON_DUTY || one === BEST ? { ...one, retired: true as const } : one
    )
    expect(propose(tests, { catalog }).map(({ to }) => to.id)).toEqual([
      "learned-odds@2",
    ])
  })

  it.each<[string, Parameters<typeof test>[0]]>([
    ["too few trades in 28 days", { 28: { trades: COMPARE_TRADES - 1 } }],
    ["too few days in 28 days", { 28: { days: COMPARE_DAYS - 1 } }],
    ["an edge within its margin", { 28: { net: 100, margin: 100 } }],
    ["a loss in 90 days", { 90: { pnl: -1 } }],
    ["a loss beyond the margin in 7 days", { 7: { net: -101, margin: 100 } }],
    ["no more than the one on duty in 28 days", { 28: { pnl: 3_000_000 } }],
    ["no more than the one on duty in 90 days", { 90: { pnl: 3_000_000 } }],
  ])("proposes nothing with %s", (_, windows) => {
    expect(
      propose({ [ON_DUTY.hash]: WEAKER, [BETTER.hash]: test(windows) })
    ).toEqual([])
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
