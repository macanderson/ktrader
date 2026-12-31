/**
 * Which other version of a strategy a bot should trade, going by the last days. It only
 * proposes: the owner moves the bot with one press, or does not. `docs/strategies.md`,
 * "What the last days propose", says why the bar is where it is.
 *
 * A proposal stays inside one strategy. Its versions stand for each other, so a better one
 * can take a place as it is. Two strategies of a set are made to stand side by side, and
 * more edge on a contract of one says nothing against the other.
 *
 * Some versions of one strategy are made to stand side by side too: `learned-odds@13` buys
 * the small edges that `learned-odds@12` leaves. So a version only takes the place of one
 * with the same highest edge, and never one that could buy the same signal as another place
 * on the same series, with twice the stake (`wantTheSame`).
 *
 * The bar, on every series that the place trades. It is `beats` below, on tests that share
 * the 28 days in full. An agent set it, by
 * what the owner asked for on 30 December 2026: profits soon, with a reasonable number of
 * checks and not an overly cautious one.
 *
 * - The last 28 days: at least `COMPARE_TRADES` trades on `COMPARE_DAYS` days, and an edge
 *   above zero by more than its margin.
 * - The last 90 days: a profit. The longer look agrees.
 * - The last 7 days: no loss beyond their margin. It has not just faded.
 * - It made more than the version on duty, in the last 28 days and in the last 90. Both are
 *   followed with one contract an order and compared over the days that both tests hold.
 *
 * What it does not ask for: that the difference between the two is larger than chance
 * allows. That test would wait for months of days, and the press can be taken back with
 * another press.
 */
import type { Rule } from "../rule"
import { COMPARE_DAYS, COMPARE_TRADES } from "./compare"
import { edgeOf, type RecentEdge, type RecentPair } from "./recent"

/** A place in a bot's plan: one strategy on its series. */
export interface ProposalPlace {
  /** The leg's id. Null for the one rule of a plan without legs. */
  legId: string | null
  /** `bodyHash` of the rule on duty. */
  hash: string
  rule: Rule
  /** The series that it trades there, by Kalshi's tickers. */
  series: readonly string[]
}

/** A version of the catalog that can be proposed. */
export interface ProposalVersion {
  /** `learned-odds@12`. */
  id: string
  strategyId: string
  hash: string
  rule: Rule
  /** Such a version can stand in a place, and is never proposed for one (`CatalogVersion.retired`). */
  retired?: true
}

/**
 * The tests of the version on duty and of another one on a series, over the same days
 * (`recentPair`). Null while one of them has none.
 */
export type ProposalEvidence = (
  from: string,
  to: string,
  series: string
) => RecentPair | null

export interface SwapProposal<
  Version extends ProposalVersion = ProposalVersion,
> {
  legId: string | null
  from: Version
  to: Version
  /** The series of the place, each with the test of both versions. */
  series: ({ series: string } & RecentPair)[]
}

export interface ProposeInput<
  Version extends ProposalVersion = ProposalVersion,
> {
  places: readonly ProposalPlace[]
  catalog: readonly Version[]
  evidence: ProposalEvidence
  /** Whether the bot's engine trades this rule (`engineGap`). */
  canTrade: (rule: Rule) => boolean
}

/** The window that has to show an edge beyond its margin, the longer one that has to agree, and the short one that may not speak against it. */
export const PROPOSAL_DAYS = { bar: 28, agrees: 90, fades: 7 } as const

/** Below which edge a rule buys, in cents. Null for a rule that goes by no edge. */
const highestOf = ({ entry }: Rule): number | null =>
  entry.kind === "edge" ? (entry.maxEdge ?? Infinity) : null

/** Whether one can stand in for the other: small edges only for small edges. */
const isSameKind = (one: Rule, other: Rule): boolean =>
  highestOf(one) === highestOf(other)

/**
 * Whether two rules could buy the same signal. Two that go by an edge do not when one
 * begins where the other ends, and only when both read the same odds at the same look: 1¢
 * by the numbers of the night can be half a cent by the others, and half a cent at the
 * turn can be 3¢ once the odds have its minute (`waitsForMinute`).
 */
function wantTheSame({ entry: a }: Rule, { entry: b }: Rule): boolean {
  if (a.kind !== "edge" || b.kind !== "edge") return a.kind === b.kind
  return (
    a.odds !== b.odds ||
    a.numbers !== b.numbers ||
    a.waitsForMinute !== b.waitsForMinute ||
    (a.minEdge < (b.maxEdge ?? Infinity) && b.minEdge < (a.maxEdge ?? Infinity))
  )
}

/** See the top of the file. */
function beats(
  to: readonly RecentEdge[],
  from: readonly RecentEdge[]
): boolean {
  const [bar, long, short] = [
    edgeOf(to, PROPOSAL_DAYS.bar),
    edgeOf(to, PROPOSAL_DAYS.agrees),
    edgeOf(to, PROPOSAL_DAYS.fades),
  ]
  const [nowBar, nowLong] = [
    edgeOf(from, PROPOSAL_DAYS.bar),
    edgeOf(from, PROPOSAL_DAYS.agrees),
  ]
  if (!bar || !long || !short || !nowBar || !nowLong) return false
  return (
    bar.trades >= COMPARE_TRADES &&
    bar.days >= COMPARE_DAYS &&
    bar.net - bar.margin > 0 &&
    long.pnl > 0 &&
    !(short.trades > 0 && short.net + short.margin < 0) &&
    bar.pnl > nowBar.pnl &&
    long.pnl > nowLong.pnl
  )
}

const made = (series: SwapProposal["series"]): number =>
  series.reduce(
    (sum, { to }) => sum + (edgeOf(to, PROPOSAL_DAYS.bar)?.pnl ?? 0),
    0
  )

/**
 * At most one proposal for a place: the version of its strategy that made the most in the
 * last 28 days, of those that reach the bar on every series of the place. None for a rule
 * that is not in the catalog, for a place without a named series, and for a version that
 * would buy what another place buys on one of these series.
 */
export function proposeSwaps<Version extends ProposalVersion>({
  places,
  catalog,
  evidence,
  canTrade,
}: ProposeInput<Version>): SwapProposal<Version>[] {
  const byHash = new Map(catalog.map((one) => [one.hash, one]))
  const proposals: SwapProposal<Version>[] = []
  for (const place of places) {
    const from = byHash.get(place.hash)
    if (!from || place.series.length === 0) continue
    // A rule of the owner's own can be a version with another setting, so it counts too.
    // Another strategy of the catalog was made to stand beside this one.
    const beside = places.filter(
      (other) =>
        other !== place &&
        other.series.some((one) => place.series.includes(one)) &&
        (byHash.get(other.hash)?.strategyId ?? from.strategyId) ===
          from.strategyId
    )
    let best: SwapProposal<Version> | null = null
    for (const to of catalog) {
      // A place can hold a version that nobody can pick any more. None is proposed.
      if (to.retired) continue
      if (to.strategyId !== from.strategyId || to.hash === from.hash) continue
      if (!isSameKind(from.rule, to.rule) || !canTrade(to.rule)) continue
      if (beside.some(({ rule }) => wantTheSame(rule, to.rule))) continue
      const series = place.series.flatMap((one) => {
        const pair = evidence(from.hash, to.hash, one)
        return pair &&
          pair.held >= PROPOSAL_DAYS.bar &&
          beats(pair.to, pair.from)
          ? [{ series: one, ...pair }]
          : []
      })
      if (series.length < place.series.length) continue
      if (best === null || made(series) > made(best.series))
        best = { legId: place.legId, from, to, series }
    }
    if (best !== null) proposals.push(best)
  }
  return proposals
}
