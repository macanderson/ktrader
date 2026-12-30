/**
 * The door of the list of candidate rules: on which series a candidate can be replayed
 * from its entry on. `candidate-store.ts` asks it for every entry.
 *
 * An entry says by its own time which markets count for it. For a series that the watch
 * waits with, the day on which that begins is written only after the entry, so nothing
 * in the entry could hold it.
 */
import type { RuleMarket } from "@ktrader/core"
import { isMoment } from "@ktrader/core/go-live/values"
import { parseRule } from "@ktrader/core/rules/schema"
import type {
  CandidateAdded,
  CandidateWish,
} from "@ktrader/core/watch/candidate-list"

import { watchWaitsUntil } from "./gap-signs"
import { seriesOfMarket } from "./strategies"

/** A series that no candidate can name yet, because the watch waits with it (`watchWaitsUntil`). */
export interface WaitingSeries {
  series: string
  /** From this moment on it can be named, in epoch milliseconds. Null while that day is not set. */
  until: number | null
}

/** On which series a candidate for one kind of market can be replayed. */
export interface CandidateSeries {
  /** The series that a candidate can name at this moment. */
  open: readonly string[]
  /** Series that no candidate can name yet. */
  waiting: readonly WaitingSeries[]
}

/** The door of the list: which series a candidate can name at a moment. `candidateSeriesOf` is the one that runs. */
export type CandidateDoor = (market: RuleMarket, ts: number) => CandidateSeries

/**
 * The series on which a candidate for one kind of market can be replayed at `ts`.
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
 * says it by its own time: the markets that open from that time on.
 *
 * What it costs: a rule for such a series gets its place when the wait has ended and
 * not before, and a later place never has a lower bar.
 *
 * @param waitsUntil Until when the watch waits with a series: `watchWaitsUntil`.
 */
export const candidateSeriesOf = (
  market: RuleMarket,
  ts: number,
  waitsUntil: (series: string) => number | null = watchWaitsUntil
): CandidateSeries => {
  const open: string[] = []
  const waiting: WaitingSeries[] = []
  if (market !== "updown") return { open, waiting }
  for (const series of seriesOfMarket(market)) {
    const until = waitsUntil(series)
    if (until !== null && ts >= until) open.push(series)
    else waiting.push({ series, until })
  }
  return { open, waiting }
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
 * Why the series that wait cannot be named, and what to do. In the order in which they
 * were named: first those whose wait has no end yet, then each one with its day.
 */
function waitingWords(
  held: readonly WaitingSeries[],
  hasOpen: boolean
): string {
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
    hasOpen
      ? "Name other series, or write this candidate down when the wait has ended."
      : "Write this candidate down when the wait has ended.",
  ].join(" ")
}

/** What is wrong with the series that a wish names, at the moment of its entry. Null when nothing is. */
export function candidateSeriesProblem(
  wish: CandidateWish,
  ts: number,
  door: CandidateDoor
): CandidateAdded | null {
  // What is no rule, and a time that is none, are refused by `addCandidate`, in its
  // own words: no series is open at a time that is none.
  const parsed = parseRule(wish.rule)
  if (!parsed.ok || !isMoment(ts)) return null
  const { open, waiting } = door(parsed.rule.market, ts)
  const no = (problem: string): CandidateAdded => ({
    ok: false,
    error: "bad_series",
    problem,
  })
  // Whatever series it names, and also when it names none.
  if (open.length === 0 && waiting.length === 0)
    return no(
      "Only a rule for up-or-down contracts can be written down as a candidate. A rule for another kind of market is not judged yet. Test it on past markets on the Backtest page."
    )
  // A series that is named twice is told once here. `addCandidate` refuses the repeat.
  const others = [...new Set(wish.series)].filter((one) => !open.includes(one))
  if (others.length === 0) return null
  const held = others.flatMap((one) =>
    waiting.filter(({ series }) => series === one).slice(0, 1)
  )
  const unknown = others.filter((one) =>
    held.every(({ series }) => series !== one)
  )
  const notYet = held.length === 0 ? "" : waitingWords(held, open.length > 0)
  if (unknown.length === 0) return no(notYet)
  const names = `${unknown.join(", ")} ${unknown.length === 1 ? "is" : "are"}`
  const notKept =
    open.length > 0
      ? `A rule of this kind can be replayed on ${open.join(", ")}. ${names} not among them. Name only series from that list.`
      : `No series can be named for a rule of this kind at the moment: the watch waits with every one that ktrader keeps for it. ${names} not among them.${held.length === 0 ? " Write this candidate down when the wait has ended, and name a series that ktrader keeps." : ""}`
  return no(notYet === "" ? notKept : `${notKept} ${notYet}`)
}
