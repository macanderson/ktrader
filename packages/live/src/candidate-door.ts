/**
 * The door of the list of candidate rules: which rules the saved days can answer, on which
 * series a candidate can be judged, from when on, and which of them can stand together in
 * one candidate.
 * `candidate-store.ts` asks it for every entry.
 *
 * An entry can never be changed or taken out. One that names a series on which it can
 * never be judged would take no round at all, because a day counts for a candidate only
 * with all of its series (`judgeDay`), and its place would be lost. One whose rule the saved
 * days cannot answer would never trade, or be judged as another rule. So the door is the
 * only moment at which that can be put right.
 */
import type { Rule, RuleMarket } from "@ktrader/core"
import { modelOf } from "@ktrader/core/pricing/volatility-coins"
import { parseRule } from "@ktrader/core/rules/schema"
import { savedDaysProblem } from "@ktrader/core/sim/backtest"
import { needsOf } from "@ktrader/core/watch/candidate-day"
import { candidateDropsAt } from "@ktrader/core/watch/candidate-judge"
import type {
  CandidateEntry,
  CandidateWish,
} from "@ktrader/core/watch/candidate-list"
import { loadDataset } from "@ktrader/db"
import type { DocumentStore } from "@ktrader/db"
import { BITCOIN_15M, UPDOWN_SERIES } from "@ktrader/kalshi/coins"

/**
 * By series: the first moment from which its markets count for a candidate, a midnight
 * UTC in epoch milliseconds. A series that is not here counts from an entry on.
 *
 * Bitcoin's 15-minute weeks from 6 December 2026 belong to one test of the strategy,
 * which is due on 17 January 2027 (`jobs/seal.ts`): the last market of the test closes at
 * the midnight that begins that day. The owner decided on 30 December 2026 that a
 * candidate can name the series at once, and counts from a day that was fixed on that
 * date. This is the day, also when the test is late. The judge reads no market of the
 * series from before it (`readCandidateSeriesDay`).
 *
 * Never move a day here. It was written down before any round that it lets count, and the
 * bar is fair only while nobody chooses afterwards which rounds count
 * (`@ktrader/core/watch/candidate`).
 */
const COUNTS_FROM: Readonly<Record<string, number>> = {
  [BITCOIN_15M.series]: Date.UTC(2027, 0, 18),
}

/** `COUNTS_FROM` of a series, and 0 for one that counts from an entry on. */
export const seriesCountsFrom = (series: string): number =>
  Object.hasOwn(COUNTS_FROM, series) ? (COUNTS_FROM[series] ?? 0) : 0

/**
 * From when on markets count for an entry: from its own time, or from the first moment
 * at which every series of it counts. A round is one market of each of them.
 */
export const entryCountsFrom = ({
  ts,
  series,
}: Pick<CandidateEntry, "ts" | "series">): number =>
  Math.max(ts, ...series.map(seriesCountsFrom))

/** When an entry is dropped unless it has earned its place by then: `candidateDropsAt`. */
export const entryDropsAt = (
  entry: Pick<CandidateEntry, "ts" | "series">
): number => candidateDropsAt(entryCountsFrom(entry))

/** A series that a candidate can name. */
export interface OpenSeries {
  series: string
  /** How long one contract trades: `UpDownSeries.minutes`. */
  minutes: number
  /** Whether nightly numbers are learned for its coin: `NIGHTLY_COINS` in jobs/nights.ts. */
  hasNights: boolean
}

/** On which series a candidate for one kind of market can be judged. Each kept series is in one of the two. */
export interface CandidateSeries {
  /** The series that a candidate can name. */
  open: readonly OpenSeries[]
  /** Series that no candidate can name yet: no day of them is saved. */
  unsaved: readonly string[]
}

/** The door of the list: which series a candidate can name. `readCandidateDoor` gives the one that runs. */
export type CandidateDoor = (market: RuleMarket) => CandidateSeries

/**
 * The series on which a candidate for one kind of market can be judged.
 *
 * Only up-or-down contracts have a judge. Before a round opens, the test has to know
 * how many orders the round can hold, because that says how far it can fall. For
 * up-or-down contracts the rule and its series say it. For the price levels of an hour
 * it depends on how many levels Kalshi lists, and nothing reads that number yet.
 *
 * A candidate cannot name a series without a saved day. The history job may never find
 * one, and until it has there is no list of saved days: a day without markets then looks
 * like a day that was lost (`readCandidateSeriesDay` in jobs/candidate-series-day.ts).
 *
 * @param isSaved Whether the list of saved days of a series is there: it then names one day at least (`publishDataset`).
 */
export const candidateSeriesOf = (
  market: RuleMarket,
  isSaved: (series: string) => boolean
): CandidateSeries => {
  const open: OpenSeries[] = []
  const unsaved: string[] = []
  if (market !== "updown") return { open, unsaved }
  for (const { series, minutes, coin } of UPDOWN_SERIES)
    if (!isSaved(series)) unsaved.push(series)
    else open.push({ series, minutes, hasNights: modelOf(coin.id) !== null })
  return { open, unsaved }
}

/** The door as the store stands: it reads once which series have a saved day. */
export async function readCandidateDoor(
  store: DocumentStore
): Promise<CandidateDoor> {
  const lists = await Promise.all(
    UPDOWN_SERIES.map(({ dataset }) => loadDataset(store, dataset))
  )
  const saved = new Set(
    UPDOWN_SERIES.filter((_, at) => lists[at]).map(({ series }) => series)
  )
  return (market) => candidateSeriesOf(market, (series) => saved.has(series))
}

/** Why some of the named series cannot be named, and what to do. Null when each of them is open. */
function notOpenWords(
  named: readonly string[],
  { open, unsaved }: CandidateSeries
): string | null {
  const empty = named.filter((one) => unsaved.includes(one))
  const unknown = named.filter(
    (one) => !open.some(({ series }) => series === one) && !empty.includes(one)
  )
  const words: string[] = []
  if (unknown.length > 0) {
    // While none is open, every series that is kept lacks a saved day.
    const kept = open.length > 0 ? namesOf(open) : unsaved.join(", ")
    words.push(
      `A rule of this kind can be judged on ${kept}. ${unknown.join(", ")} ${unknown.length === 1 ? "is" : "are"} not among them. Name only series from that list.`
    )
  }
  if (empty.length > 0)
    words.push(
      `No day of ${empty.join(", ")} is saved yet, so nothing could be judged on ${empty.length === 1 ? "it" : "them"}. ${open.length > 0 ? "Name other series, or write" : "Write"} this candidate down when the first day is saved.`
    )
  return words.length > 0 ? words.join(" ") : null
}

const namesOf = (some: readonly OpenSeries[]): string =>
  some.map(({ series }) => series).join(", ")

/** Why these open series cannot stand together in one candidate, or not for this rule. Null when they can. */
function togetherWords(
  rule: Rule,
  named: readonly OpenSeries[],
  open: readonly OpenSeries[]
): string | null {
  const without = named.filter(({ hasNights }) => !hasNights)
  if (needsOf(rule).numbers === "nightly" && without.length > 0) {
    const others = open.filter(({ hasNights }) => hasNights)
    return `This rule goes by the nightly numbers, and none are learned for ${namesOf(without)}, so it could never be judged there. ${others.length > 0 ? `Name only series with nightly numbers: ${namesOf(others)}.` : "No series that can be named has nightly numbers at the moment."}`
  }
  const lengths = [...new Set(named.map(({ minutes }) => minutes))]
  if (lengths.length > 1) {
    const groups = lengths.map(
      (length) =>
        `${length.toString()} minutes for ${namesOf(named.filter(({ minutes }) => minutes === length))}`
    )
    return `The contracts of these series do not trade for the same time: ${groups.join(", ")}. A candidate is judged on contracts that open and close together. Name series of one length, and write a candidate down for each length.`
  }
  return null
}

/**
 * Why the days that the judge replays cannot answer the rule of a wish, in words for
 * whoever asked. Null when they can, and for what is no rule: `addCandidate` refuses that
 * in its own words. An entry that is listed already stays as it is.
 */
export function candidateRuleProblem(rule: unknown): string | null {
  const parsed = parseRule(rule)
  if (!parsed.ok) return null
  const problem = savedDaysProblem(parsed.rule)
  return problem !== null && parsed.rule.entry.kind === "big_orders"
    ? `${problem} Write down one with another signal.`
    : problem
}

/**
 * What is wrong with the series that a wish names, in words for whoever asked. Null when
 * nothing is, and for what is no rule: `addCandidate` refuses that in its own words.
 */
export function candidateSeriesProblem(
  wish: Pick<CandidateWish, "rule" | "series">,
  door: CandidateDoor
): string | null {
  const parsed = parseRule(wish.rule)
  if (!parsed.ok) return null
  const { rule } = parsed
  const kept = door(rule.market)
  const { open, unsaved } = kept
  // Whatever series it names, and also when it names none.
  if (open.length + unsaved.length === 0)
    return "Only a rule for up-or-down contracts can be written down as a candidate. A rule for another kind of market is not judged yet. Test it on past markets on the Backtest page."
  // A series that is named twice is told once here. `addCandidate` refuses the repeat.
  const named = [...new Set(wish.series)]
  return (
    notOpenWords(named, kept) ??
    togetherWords(
      rule,
      open.filter(({ series }) => named.includes(series)),
      open
    )
  )
}
