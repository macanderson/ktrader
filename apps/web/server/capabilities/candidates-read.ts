/**
 * The list of candidate rules as `candidates_list` answers it, with how the test of each entry
 * stands as the judge last wrote it (`@ktrader/live/candidate-standing`). It only reads, so the
 * Shepherd page may load it too. `candidates.ts` writes an entry down.
 */
import type { InputOf } from "@ktrader/capabilities/registry"
import type { Rule } from "@ktrader/core"
import { toRule } from "@ktrader/core/strategy/body"
import { versionOf } from "@ktrader/core/strategy/catalog"
import { readBody } from "@ktrader/core/strategy/upgrade"
import { priceToCents } from "@ktrader/core/units"
import type { CandidateEntry } from "@ktrader/core/watch/candidate-list"
import {
  type CandidateSeries,
  entryDropsAt,
  readCandidateDoor,
  seriesCountsFrom,
} from "@ktrader/live/candidate-door"
import {
  type CandidateTestTold,
  readCandidatesStanding,
} from "@ktrader/live/candidate-standing"
import { type Caller, SEALED_WORDS, sealedAfter } from "@ktrader/live/jobs/seal"

import { type Context, type Readers, yes } from "./handler"
import { at, plainRule } from "./plain"

/** A candidate is replayed at one contract, so its rule is put into words with that size. */
const ONE_CONTRACT = { kind: "contracts", contracts: 1 } as const

/** The latest moment that a date can hold. A list that was changed by hand can name a later one. */
const LAST_DATE = 8.64e15

/** A moment of an entry. Null for one that no date can hold. */
const atOrNull = (ts: number): string | null =>
  Math.abs(ts) <= LAST_DATE ? at(ts) : null

/** A stored rule. Null for one that a newer ktrader than this one wrote. */
export function ruleOf(body: CandidateEntry["body"]): Rule | null {
  const read = readBody(body)
  return read.ok ? toRule(read.body, ONE_CONTRACT) : null
}

function told(entry: CandidateEntry) {
  const rule = ruleOf(entry.body)
  const version = rule && versionOf(rule)
  return {
    place: entry.place,
    // Null for a time that is none: the list is then shown with its problem.
    written: atOrNull(entry.ts),
    by: entry.by.kind === "person" ? "a signed-in person" : "an agent",
    claim: entry.claim,
    // As `strategies_list` and `strategy_read` name it, when the catalog has this very rule.
    strategy: version ? `version:${version.id}` : null,
    rule: rule && plainRule(rule),
    // Not the fingerprint of a request about a bot: that one changes with the size too.
    ruleHash: entry.bodyHash,
    series: entry.series,
    lineCents: priceToCents(entry.line),
  }
}

/**
 * When the candidate is dropped unless it has earned its place by then. Null once it has
 * earned one or its test has ended. It follows from the entry alone, so it is told beside
 * a test that is not shown, and then whatever that test says.
 */
const dropsAtTold = (
  entry: CandidateEntry,
  shown: CandidateTestTold | null
): string | null =>
  shown?.state === "earned" || shown?.state === "ended"
    ? null
    : atOrNull(entryDropsAt(entry))

const openTold = ({ open }: CandidateSeries): string[] =>
  open.map(({ series }) => series)

/** The series that a candidate can name now and that count only from a later moment (`seriesCountsFrom`). */
const laterTold = (door: CandidateSeries, now: number) =>
  openTold(door)
    .map((series) => ({ series, from: seriesCountsFrom(series) }))
    .filter(({ from }) => from > now)
    .map(({ series, from }) => ({ series, from: at(from) }))

/** What the list is read with. The Shepherd page brings no more (`app/shepherd/candidates.ts`). */
export interface CandidatesContext {
  tools: Pick<Context["tools"], "store" | "now">
  /** An agent gets no test that is judged on sealed markets (`@ktrader/live/jobs/seal`). */
  caller: Caller
}

/** What `candidates_list` answers, and the Shepherd page shows. */
export async function candidatesPage(
  { before, most }: InputOf<"candidates_list">,
  { tools, caller }: CandidatesContext
) {
  const [{ list, tests, ...judged }, door] = await Promise.all([
    readCandidatesStanding(tools.store),
    readCandidateDoor(tools.store),
  ])
  const { entries, problem } = list
  const upTo = Math.min(before === null ? Infinity : before - 1, entries.length)
  // By where an entry stands and not by the place it holds: a list that was changed
  // by hand is shown with its problem, and its pages still come to an end.
  const from = Math.max(0, upTo - most)
  const upOrDown = door("updown")
  const isSealed = (one: CandidateEntry | undefined): boolean =>
    one?.series.some((series) => sealedAfter(series, caller) < Infinity) ??
    false
  // The candidates come last: a model is given the beginning of a long answer only
  // (`forModel`), and what is cut off is then the oldest of the page, never whether
  // the list goes on, its problem or where the judge stands.
  return {
    listed: entries.length,
    older: from > 0 ? from + 1 : null,
    problem,
    // What the judge last wrote (`runCandidates`). Whether it still runs: `system_health`.
    judged: {
      ...judged,
      // On every page, so that nobody has to read them all to hear of one. Null while no
      // test is shown. One whose test ended later holds its place no more.
      earnedPlaces:
        tests?.flatMap(({ state }, at) =>
          state === "earned" && !isSealed(entries[at]) ? [at + 1] : []
        ) ?? null,
    },
    // Empty for a kind of market on which no candidate is judged yet.
    replayedOn: {
      updown: openTold(upOrDown),
      above: openTold(door("above")),
      range: openTold(door("range")),
    },
    // An entry counts from its own time everywhere else.
    countsLater: laterTold(upOrDown, tools.now()),
    withoutASavedDay: upOrDown.unsaved,
    candidates: entries
      .slice(from, upTo)
      // By where an entry stands, as its test is kept: `candidateTestsStanding`.
      // Null while `judged.problem` says why no test is shown.
      .map((entry, at) => {
        const test = isSealed(entry) ? null : (tests?.[from + at] ?? null)
        return {
          ...told(entry),
          dropsAt: dropsAtTold(entry, test),
          test,
          ...(isSealed(entry) && { whyNoTest: SEALED_WORDS }),
        }
      })
      .reverse(),
  }
}

export type CandidatesPage = Awaited<ReturnType<typeof candidatesPage>>

export const candidateReaders: Pick<Readers, "candidates_list"> = {
  candidates_list: async (input, context) =>
    yes(await candidatesPage(input, { tools: context.tools, caller: "agent" })),
}
