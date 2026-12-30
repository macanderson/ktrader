/**
 * The door of the list of candidate rules: on which series a candidate can be judged
 * from its entry on, and which of them can stand together in one candidate.
 * `candidate-store.ts` asks it for every entry.
 *
 * An entry can never be changed or taken out. One that names a series on which it can
 * never be judged would take no round at all, because a day counts for a candidate only
 * with all of its series (`judgeDay`), and its place would be lost. So the door is the
 * only moment at which that can be put right.
 */
import type { Rule, RuleMarket } from "@ktrader/core"
import { isMoment } from "@ktrader/core/go-live/values"
import { modelOf } from "@ktrader/core/pricing/volatility-coins"
import { parseRule } from "@ktrader/core/rules/schema"
import { needsOf } from "@ktrader/core/watch/candidate-day"
import type { CandidateWish } from "@ktrader/core/watch/candidate-list"
import { loadDataset } from "@ktrader/db"
import type { DocumentStore } from "@ktrader/db"
import { UPDOWN_SERIES } from "@ktrader/kalshi/coins"

import { watchWaitsUntil } from "./gap-signs"

/** A series that a candidate can name. */
export interface OpenSeries {
  series: string
  /** How long one contract trades: `UpDownSeries.minutes`. */
  minutes: number
  /** Whether nightly numbers are learned for its coin: `NIGHTLY_COINS` in jobs/nights.ts. */
  hasNights: boolean
}

/** A series that no candidate can name yet, because the watch waits with it (`watchWaitsUntil`). */
export interface WaitingSeries {
  series: string
  /** From this moment on it can be named, in epoch milliseconds. Null while that day is not set. */
  until: number | null
}

/** On which series a candidate for one kind of market can be judged. Each kept series is in one of the three. */
export interface CandidateSeries {
  /** The series that a candidate can name at this moment. */
  open: readonly OpenSeries[]
  /** Series that no candidate can name yet: the watch waits with them. */
  waiting: readonly WaitingSeries[]
  /** Series that no candidate can name yet: no day of them is saved. */
  unsaved: readonly string[]
}

/** The door of the list: which series a candidate can name at a moment. `readCandidateDoor` gives the one that runs. */
export type CandidateDoor = (market: RuleMarket, ts: number) => CandidateSeries

/**
 * The series on which a candidate for one kind of market can be judged at `ts`.
 *
 * Only up-or-down contracts have a judge. Before a round opens, the test has to know
 * how many orders the round can hold, because that says how far it can fall. For
 * up-or-down contracts the rule and its series say it. For the price levels of an hour
 * it depends on how many levels Kalshi lists, and nothing reads that number yet.
 *
 * A candidate cannot name a series that the watch waits with. Nothing of the watch
 * reads the markets of such a series before its test has run, so an entry taken
 * earlier would count from the end of the wait on. That day is written only after the
 * test (`WATCH_WAITS` in gap-signs.ts): a line outside the entry, written later than
 * the entry, would then say which finished rounds an entry counts. The bar is fair only
 * while that is fixed before the rounds (`candidate.ts`). With this door every entry
 * says it by its own time: the markets that open from that time on. What it costs: a
 * rule for such a series gets its place when the wait has ended and not before, and a
 * later place never has a lower bar.
 *
 * A candidate cannot name a series without a saved day. The history job may never find
 * one, and until it has there is no list of saved days: a day without markets then looks
 * like a day that was lost (`readCandidateSeriesDay` in jobs/candidate-series-day.ts).
 *
 * @param isSaved Whether the list of saved days of a series is there: it then names one day at least (`publishDataset`).
 * @param waitsUntil Until when the watch waits with a series: `watchWaitsUntil`.
 */
export const candidateSeriesOf = (
  market: RuleMarket,
  ts: number,
  isSaved: (series: string) => boolean,
  waitsUntil: (series: string) => number | null = watchWaitsUntil
): CandidateSeries => {
  const open: OpenSeries[] = []
  const waiting: WaitingSeries[] = []
  const unsaved: string[] = []
  if (market !== "updown") return { open, waiting, unsaved }
  for (const { series, minutes, coin } of UPDOWN_SERIES) {
    const until = waitsUntil(series)
    if (until === null || !(ts >= until)) waiting.push({ series, until })
    else if (!isSaved(series)) unsaved.push(series)
    else open.push({ series, minutes, hasNights: modelOf(coin.id) !== null })
  }
  return { open, waiting, unsaved }
}

/** The door as the store stands: it reads once which series have a saved day. */
export async function readCandidateDoor(
  store: DocumentStore,
  waitsUntil: (series: string) => number | null = watchWaitsUntil
): Promise<CandidateDoor> {
  const lists = await Promise.all(
    UPDOWN_SERIES.map(({ dataset }) => loadDataset(store, dataset))
  )
  const saved = new Set(
    UPDOWN_SERIES.filter((_, at) => lists[at]).map(({ series }) => series)
  )
  return (market, ts) =>
    candidateSeriesOf(market, ts, (series) => saved.has(series), waitsUntil)
}

/** The latest moment that a date can hold. */
const LAST_DATE = 8.64e15

/** A moment as its date and time: "2027-01-18, 00:00 UTC". Null for one that no date holds. */
function momentWords(ts: number): string | null {
  if (!(Math.abs(ts) <= LAST_DATE)) return null
  const iso = new Date(ts).toISOString()
  return `${iso.slice(0, 10)}, ${iso.slice(11, 16)} UTC`
}

/**
 * Why the series that wait cannot be named yet. In the order in which they were named:
 * first those whose wait has no end yet, then each one with its day.
 */
function waitingWords(held: readonly WaitingSeries[]): string[] {
  const dated = held.flatMap(({ series, until }) => {
    const from = until === null ? null : momentWords(until)
    return from === null ? [] : [{ series, from }]
  })
  const undated = held
    .map(({ series }) => series)
    .filter((series) => dated.every((one) => one.series !== series))
  return [
    ...(undated.length === 0
      ? []
      : [
          `${undated.join(", ")} cannot be named yet. The watch judges nothing on ${undated.length === 1 ? "its" : "their"} markets until a test of the strategy has run, and the day on which that wait ends is not set yet.`,
        ]),
    ...dated.map(
      ({ series, from }) =>
        `${series} cannot be named before ${from}. Until then the watch judges nothing on its markets, because of a test of the strategy.`
    ),
  ]
}

/** Why some of the named series cannot be named, and what to do. Null when each of them is open. */
function notOpenWords(
  named: readonly string[],
  { open, waiting, unsaved }: CandidateSeries
): string | null {
  const held = named.flatMap((one) =>
    waiting.filter(({ series }) => series === one)
  )
  const empty = named.filter((one) => unsaved.includes(one))
  const unknown = named.filter(
    (one) =>
      ![...open, ...held].some(({ series }) => series === one) &&
      !empty.includes(one)
  )
  const words: string[] = []
  if (unknown.length > 0) {
    const names = `${unknown.join(", ")} ${unknown.length === 1 ? "is" : "are"}`
    words.push(
      open.length > 0
        ? `A rule of this kind can be judged on ${namesOf(open)}. ${names} not among them. Name only series from that list.`
        : `No series can be named for a rule of this kind at the moment: the watch waits with each one that ktrader keeps for it, or no day of it is saved yet. ${names} not among them.`
    )
  }
  words.push(...waitingWords(held))
  if (empty.length > 0)
    words.push(
      `No day of ${empty.join(", ")} is saved yet, so nothing could be judged on ${empty.length === 1 ? "it" : "them"}.`
    )
  const when = [
    ...(held.length > 0 ? ["the wait has ended"] : []),
    ...(empty.length > 0 ? ["the first day is saved"] : []),
  ]
  if (when.length > 0)
    words.push(
      `${open.length > 0 ? "Name other series, or write" : "Write"} this candidate down when ${when.join(" and ")}.`
    )
  else if (unknown.length > 0 && open.length === 0)
    words.push(
      "Write this candidate down when one of them can be named, and name one that ktrader keeps."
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
 * What is wrong with the series that a wish names at the moment `ts` of its entry, in
 * words for whoever asked. Null when nothing is, and for a wish that `addCandidate`
 * refuses in its own words: what is no rule, and a time that is none, at which no series
 * is open.
 */
export function candidateSeriesProblem(
  wish: Pick<CandidateWish, "rule" | "series">,
  ts: number,
  door: CandidateDoor
): string | null {
  const parsed = parseRule(wish.rule)
  if (!parsed.ok || !isMoment(ts)) return null
  const { rule } = parsed
  const kept = door(rule.market, ts)
  const { open, waiting, unsaved } = kept
  // Whatever series it names, and also when it names none.
  if (open.length + waiting.length + unsaved.length === 0)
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
