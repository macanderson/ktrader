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
 *
 * A place without a proposal gets the reason instead (`WhyNone`), so that nobody takes
 * "nothing could be compared yet" for "the bot trades the best there is". The reason comes
 * out of the same comparison as the proposal and never moves the bar.
 */
import type { Rule } from "../rule"
import { backtestHash } from "../rules/trade-hash"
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
}

/**
 * The tests of the version on duty and of another one on a series, over the same days
 * (`recentPair`). Null while one of them has none yet or they share no whole day, "never" when one
 * of them has none and never gets one, because nothing follows it there, "too_old" when
 * the last day that they share is one (`areTooOld`), and "sealed" when that is so because the
 * newer days of the series are kept from whoever asks.
 */
export type ProposalEvidence = (
  from: string,
  to: string,
  series: string
) => RecentPair | "never" | "too_old" | "sealed" | null

export interface SwapProposal<
  Version extends ProposalVersion = ProposalVersion,
> {
  legId: string | null
  from: Version
  to: Version
  /** The series of the place, each with the test of both versions. */
  series: ({ series: string } & RecentPair)[]
}

/**
 * Why nothing is proposed for a place. "Other versions" are those that may take it: of the
 * same strategy, for the same edges, not deleted, and in nobody's way (`judgePlaces`).
 */
export type WhyNone<Version extends ProposalVersion = ProposalVersion> =
  /** A rule that is no version of the catalog has no other versions. */
  | { kind: "not_in_catalog" }
  /** The plan names no series for it, so there is no test to look at. */
  | { kind: "no_series" }
  | { kind: "no_other_version" }
  /** This one reaches the bar, and the engine of the bot cannot trade it. */
  | { kind: "bot_too_old"; better: Version }
  /**
   * `compared` other versions fell short of the bar on one series of the place or more, which
   * is enough. For `notCompared` more the tests do not say yet, and for `neverCompared` more
   * they never will ("never" in `ProposalEvidence`).
   */
  | {
      kind: "none_better"
      compared: number
      notCompared: number
      neverCompared: number
    }
  /** No other version shares 28 days on every series, and none is too old. The nearest one has `held` on `series`. */
  | { kind: "too_few_days"; held: number; series: string }
  /** No other version could be compared, and of one or more the last day shared on `series` is too long ago. */
  | { kind: "tests_too_old"; series: string }
  /** No other version could be compared, and the newer days on `series` are kept from whoever asks. */
  | { kind: "tests_sealed"; series: string }
  /** None of the other versions can ever be compared: on `series` no test follows it or the one on duty. */
  | { kind: "never_tested"; series: string }

/** What the last days say of one place: a proposal, or why there is none. */
export type PlaceVerdict<Version extends ProposalVersion = ProposalVersion> =
  | { place: ProposalPlace; swap: SwapProposal<Version>; why: null }
  | { place: ProposalPlace; swap: null; why: WhyNone<Version> }

export interface ProposeInput<
  Version extends ProposalVersion = ProposalVersion,
> {
  places: readonly ProposalPlace[]
  catalog: readonly Version[]
  evidence: ProposalEvidence
  /** Whether the bot's engine trades this rule (`engineGap`). */
  canTrade: (rule: Rule) => boolean
  /** Whether the owner deleted this version. Then it is never proposed and no reason speaks of it. */
  isDeleted?: (version: Version) => boolean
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
    a.modelVersion !== b.modelVersion ||
    a.waitsForMinute !== b.waitsForMinute ||
    (a.minEdge < (b.maxEdge ?? Infinity) && b.minEdge < (a.maxEdge ?? Infinity))
  )
}

const waits = ({ entry }: Rule): boolean =>
  entry.kind === "edge" && entry.waitsForMinute === true

/**
 * The version that differs from this one only in that it does not wait for its minute. Every
 * test takes the two for one, so what a test shows is the other one's proof: nobody has seen
 * the wait in it.
 */
function withoutTheWait<Version extends ProposalVersion>(
  version: Version,
  catalog: readonly Version[]
): Version | undefined {
  if (!waits(version.rule)) return undefined
  const tested = backtestHash(version.rule)
  return catalog.find(
    ({ rule }) => !waits(rule) && backtestHash(rule) === tested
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
 * Why a version cannot be compared on a series, the mildest first. More days mend a short test.
 * They do not mend one that is too old, because the nightly job has stopped. A seal opens for
 * neither. What is never tested stays so whatever happens.
 */
const GAPS = [
  "too_few_days",
  "tests_too_old",
  "tests_sealed",
  "never_tested",
] as const
type Gap = Extract<WhyNone, { kind: (typeof GAPS)[number] }>

/** The one that keeps a version from being compared for longer. Of two short tests, the shorter. */
function worseGap(one: Gap | null, other: Gap): Gap {
  if (one === null) return other
  if (one.kind === "too_few_days" && other.kind === "too_few_days")
    return other.held < one.held ? other : one
  return GAPS.indexOf(other.kind) > GAPS.indexOf(one.kind) ? other : one
}

/** How another version did on every series of a place. */
type Compared =
  | { kind: "better"; series: SwapProposal["series"] }
  | { kind: "not_better" }
  | Gap

/** One series on which it falls short decides, whatever the others say or do not say yet. */
function compare(
  { hash, series }: ProposalPlace,
  to: ProposalVersion,
  evidence: ProposalEvidence
): Compared {
  const shown: SwapProposal["series"] = []
  let gap: Gap | null = null
  for (const one of series) {
    const pair = evidence(hash, to.hash, one)
    if (pair === "never")
      gap = worseGap(gap, { kind: "never_tested", series: one })
    else if (pair === "sealed")
      gap = worseGap(gap, { kind: "tests_sealed", series: one })
    else if (pair === "too_old")
      gap = worseGap(gap, { kind: "tests_too_old", series: one })
    else if (pair === null || pair.held < PROPOSAL_DAYS.bar)
      gap = worseGap(gap, {
        kind: "too_few_days",
        held: pair?.held ?? 0,
        series: one,
      })
    else if (!beats(pair.to, pair.from)) return { kind: "not_better" }
    else shown.push({ series: one, ...pair })
  }
  return gap ?? { kind: "better", series: shown }
}

/** Why none of these can take the place, for a list in which none that can be traded is better. */
function whyNone(
  compared: readonly Compared[]
): Exclude<WhyNone, { kind: "bot_too_old" }> {
  const worse = compared.filter((one) => one.kind === "not_better").length
  const never = compared.filter((one) => one.kind === "never_tested")
  if (worse > 0)
    return {
      kind: "none_better",
      compared: worse,
      notCompared: compared.length - worse - never.length,
      neverCompared: never.length,
    }
  // The order of `GAPS`, so that nobody who reads "0 of 28 days" waits in vain. But what is never
  // tested comes last here: the others can be compared some day.
  const old =
    compared.find((one) => one.kind === "tests_sealed") ??
    compared.find((one) => one.kind === "tests_too_old")
  // The nearest to its 28 days says how long it takes until something can be compared.
  const [nearest] = compared
    .filter((one) => one.kind === "too_few_days")
    .sort((a, b) => b.held - a.held)
  return old ?? nearest ?? never[0] ?? { kind: "no_other_version" }
}

/**
 * A verdict for each place, in their order. At most one proposal each: the version of its
 * strategy that made the most in the last 28 days, of those that reach the bar on every
 * series of the place. None for a rule that is not in the catalog, for a place without a
 * named series, and for a version that would buy what another place buys on one of these
 * series.
 */
export function judgePlaces<Version extends ProposalVersion>({
  places,
  catalog,
  evidence,
  canTrade,
  isDeleted = () => false,
}: ProposeInput<Version>): PlaceVerdict<Version>[] {
  const byHash = new Map(catalog.map((one) => [one.hash, one]))
  return places.map((place): PlaceVerdict<Version> => {
    const none = (why: WhyNone<Version>) => ({ place, swap: null, why })
    const from = byHash.get(place.hash)
    if (!from) return none({ kind: "not_in_catalog" })
    if (place.series.length === 0) return none({ kind: "no_series" })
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
    /** The best of those that the bot is too old for. */
    let beyond: SwapProposal<Version> | null = null
    const others: Compared[] = []
    for (const to of catalog) {
      if (to.strategyId !== from.strategyId || to.hash === from.hash) continue
      if (!isSameKind(from.rule, to.rule) || isDeleted(to)) continue
      if (beside.some(({ rule }) => wantTheSame(rule, to.rule))) continue
      // Also when the owner deleted that one: its double does not come in its place.
      const proven = withoutTheWait(to, catalog)
      if (proven !== undefined && proven.hash !== from.hash) continue
      const found = compare(place, to, evidence)
      others.push(found)
      if (found.kind !== "better") continue
      const { series } = found
      const swap = { legId: place.legId, from, to, series }
      if (canTrade(to.rule)) {
        if (best === null || made(series) > made(best.series)) best = swap
      } else if (beyond === null || made(series) > made(beyond.series))
        beyond = swap
    }
    if (best !== null) return { place, swap: best, why: null }
    return none(
      beyond ? { kind: "bot_too_old", better: beyond.to } : whyNone(others)
    )
  })
}

/** The proposals alone. */
export const proposeSwaps = <Version extends ProposalVersion>(
  input: ProposeInput<Version>
): SwapProposal<Version>[] =>
  judgePlaces(input).flatMap(({ swap }) => swap ?? [])
