/**
 * The list of candidate rules behind its two capabilities (`docs/shepherd.md`, section 3).
 * `candidates_list` reads it, with how the test of each entry stands as the judge last
 * wrote it (`@ktrader/live/candidate-standing`). `candidate_write` writes an entry
 * down at once. An entry is never taken back, no later candidate has to show less because
 * of it and most have to show more, so it is a change (`registry.test.ts`).
 *
 * Nothing here can assign a rule, start a bot or change what one trades, and nothing
 * here runs the judge or changes a test.
 */
import type { InputOf } from "@ktrader/capabilities/registry"
import type { Rule } from "@ktrader/core"
import { toRule } from "@ktrader/core/strategy/body"
import { versionName, versionOf } from "@ktrader/core/strategy/catalog"
import { readBody } from "@ktrader/core/strategy/upgrade"
import { priceFromCents, priceToCents } from "@ktrader/core/units"
import type {
  CandidateEntry,
  CandidateWish,
} from "@ktrader/core/watch/candidate-list"
import {
  type CandidateSeries,
  entryCountsFrom,
  readCandidateDoor,
  seriesCountsFrom,
} from "@ktrader/live/candidate-door"
import { readCandidatesStanding } from "@ktrader/live/candidate-standing"
import {
  type CandidateWritten,
  wouldWriteCandidateDown,
  writeCandidateDown,
} from "@ktrader/live/candidate-store"
import { momentWords } from "@ktrader/live/candidate-tests"

import type { Answer } from "../http"

import { ruleMeant } from "./backtests"
import { detail, plan } from "./change-words"
import { type Changes, type Context, no, type Readers, yes } from "./handler"
import { at, plainRule } from "./plain"

/** A candidate is replayed at one contract, so its rule is put into words with that size. */
const ONE_CONTRACT = { kind: "contracts", contracts: 1 } as const

/** A stored rule. Null for one that a newer ktrader than this one wrote. */
function ruleOf(body: CandidateEntry["body"]): Rule | null {
  const read = readBody(body)
  return read.ok ? toRule(read.body, ONE_CONTRACT) : null
}

const centsWords = (cents: number): string =>
  cents === 0
    ? "More than nothing a contract after fees, on average"
    : `More than ${cents.toString()}¢ a contract after fees, on average`

/** The label of a rule's hash without its size, where the owner reads it. */
const HASH_LABEL = "Hash of the rule, whatever its size"

/** The latest moment that a date can hold. A list that was changed by hand can name a later one. */
const LAST_DATE = 8.64e15

function told(entry: CandidateEntry) {
  const rule = ruleOf(entry.body)
  const version = rule && versionOf(rule)
  return {
    place: entry.place,
    // Null for a time that is none: the list is then shown with its problem.
    written: Math.abs(entry.ts) <= LAST_DATE ? at(entry.ts) : null,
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

const openTold = ({ open }: CandidateSeries): string[] =>
  open.map(({ series }) => series)

/** The series that a candidate can name now and that count only from a later moment (`seriesCountsFrom`). */
const laterTold = (door: CandidateSeries, now: number) =>
  openTold(door)
    .map((series) => ({ series, from: seriesCountsFrom(series) }))
    .filter(({ from }) => from > now)
    .map(({ series, from }) => ({ series, from: at(from) }))

export const candidateReaders: Pick<Readers, "candidates_list"> = {
  candidates_list: async ({ before, most }, { tools }) => {
    const [{ list, tests, ...judged }, door] = await Promise.all([
      readCandidatesStanding(tools.store),
      readCandidateDoor(tools.store),
    ])
    const { entries, problem } = list
    const upTo = Math.min(
      before === null ? Infinity : before - 1,
      entries.length
    )
    // By where an entry stands and not by the place it holds: a list that was changed
    // by hand is shown with its problem, and its pages still come to an end.
    const from = Math.max(0, upTo - most)
    const upOrDown = door("updown")
    // The candidates come last: a model is given the beginning of a long answer only
    // (`forModel`), and what is cut off is then the oldest of the page, never whether
    // the list goes on, its problem or where the judge stands.
    return yes({
      listed: entries.length,
      older: from > 0 ? from + 1 : null,
      problem,
      // What the judge last wrote (`runCandidates`). Whether it still runs: `system_health`.
      judged,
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
        .map((entry, at) => ({
          ...told(entry),
          test: tests?.[from + at] ?? null,
        }))
        .reverse(),
    })
  },
}

type Asked = InputOf<"candidate_write">

const wishOf = (
  rule: Rule,
  { series, claim, lineCents }: Asked,
  { viewer }: Context
): CandidateWish => ({
  rule,
  series,
  claim,
  line: priceFromCents(lineCents),
  // Only agents come this way (`invoke.ts`), and each works for one account.
  by: { kind: "agent", id: viewer.userId },
})

/**
 * Null for a line that a `Price` holds as it was given. A finer one is refused here and
 * not by the schema: a step in a tool's schema is a word that not every model's
 * provider takes.
 */
const lineProblem = ({ lineCents }: Asked): Answer<never> | null =>
  Math.abs(priceToCents(priceFromCents(lineCents)) - lineCents) < 1e-9
    ? null
    : no(
        400,
        "bad_line",
        "The line is finer than a hundredth of a cent. Give it in cents with two decimals at most: 1.5 for a cent and a half."
      )

/** The moment from which markets count for an entry. Null when that is the time of the entry itself. */
const laterStart = (entry: CandidateEntry): string | null => {
  const from = entryCountsFrom(entry)
  return from > entry.ts ? momentWords(from) : null
}

const STATUS: Partial<
  Record<Extract<CandidateWritten, { ok: false }>["error"], number>
> = { no_storage: 503, damaged_list: 503, listed: 409, bad_time: 409 }

const refused = (
  answer: Extract<CandidateWritten, { ok: false }>
): Answer<never> =>
  no(STATUS[answer.error] ?? 400, answer.error, answer.problem)

export const candidateChanges: Pick<Changes, "candidate_write"> = {
  candidate_write: {
    async prepare(input, context) {
      const meant = await ruleMeant(input, context)
      if (!meant.ok) return meant
      const { rule, name } = meant.value
      // Refused here and not only by `run`: the log of changes then has no entry that failed.
      const badLine = lineProblem(input)
      if (badLine) return badLine
      const would = await wouldWriteCandidateDown(
        context.tools.store,
        wishOf(rule, input, context),
        context.tools.now()
      )
      if (!would.ok) return refused(would)
      // The rule as the entry will hold it, which is how the engine rounds it.
      const held = ruleOf(would.entry.body) ?? rule
      const version = versionOf(held)
      // Not its place: when another candidate gets that one first, `carry` would find another
      // plan than the one in the log and make no change.
      return plan(
        "Write a rule down as a candidate. The entry can never be changed or taken out. No later candidate has to show less because of it, and most have to show more.",
        // As `candidates_list` will name it: by the catalog's version when the rule is one.
        detail("Strategy", version ? versionName(version) : name),
        detail("Rule", plainRule(held)),
        detail(HASH_LABEL, would.entry.bodyHash),
        detail("Replayed on", would.entry.series.join(", ")),
        detail(
          "Counts from",
          laterStart(would.entry) ?? "The moment it is written down"
        ),
        detail("Has to make", centsWords(priceToCents(would.entry.line))),
        detail("Claim", would.entry.claim)
      )
    },
    async run(input, context) {
      const meant = await ruleMeant(input, context)
      if (!meant.ok) return meant
      // A line that is too fine was refused by `prepare`.
      const written = await writeCandidateDown(
        context.tools.store,
        wishOf(meant.value.rule, input, context),
        () => context.tools.now()
      )
      return written.ok
        ? yes(
            `Wrote the candidate down at place ${written.entry.place.toString()}. Markets that open from ${laterStart(written.entry) ?? "now"} on count for it.`
          )
        : refused(written)
    },
  },
}
