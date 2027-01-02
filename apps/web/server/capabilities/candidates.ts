/**
 * How a candidate rule is written down (`docs/shepherd.md`, section 3). `candidate_write` does it
 * at once. An entry is never taken back, no later candidate has to show less because
 * of it and most have to show more, so it is a change (`registry.test.ts`). `candidates-read.ts`
 * reads the list.
 *
 * Nothing here can assign a rule, start a bot or change what one trades, and nothing
 * here runs the judge or changes a test.
 */
import type { InputOf } from "@ktrader/capabilities/registry"
import type { Rule } from "@ktrader/core"
import { versionName, versionOf } from "@ktrader/core/strategy/catalog"
import { priceFromCents, priceToCents } from "@ktrader/core/units"
import { CANDIDATE_DAYS } from "@ktrader/core/watch/candidate-judge"
import type {
  CandidateEntry,
  CandidateWish,
} from "@ktrader/core/watch/candidate-list"
import { entryCountsFrom } from "@ktrader/live/candidate-door"
import {
  type CandidateWritten,
  wouldWriteCandidateDown,
  writeCandidateDown,
} from "@ktrader/live/candidate-store"
import { momentWords } from "@ktrader/live/candidate-tests"
import type { Answer } from "../http"
import { ruleMeant } from "./backtests"
import { ruleOf } from "./candidates-read"
import { detail, plan } from "./change-words"
import { type Changes, type Context, no, yes } from "./handler"
import { plainRule } from "./plain"

const centsWords = (cents: number): string =>
  cents === 0
    ? "More than nothing a contract after fees, on average"
    : `More than ${cents.toString()}¢ a contract after fees, on average`

/** The label of a rule's hash without its size, where the owner reads it. */
const HASH_LABEL = "Hash of the rule, whatever its size"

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
        // No date: `carry` can run after a midnight that `prepare` ran before.
        detail(
          "Dropped",
          `${CANDIDATE_DAYS.toString()} days after that, unless it has earned its place by then`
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
