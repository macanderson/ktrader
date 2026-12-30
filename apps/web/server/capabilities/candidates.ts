/**
 * The list of candidate rules behind its two capabilities (`docs/shepherd.md`, section 3).
 * `candidates_list` reads it. `candidate_write` asks the owner, and the entry is written
 * down by their yes: an entry is never taken back, and every later candidate has to show
 * more because of it, so it reaches what is already saved (`registry.test.ts`).
 *
 * Nothing here can assign a rule, start a bot or change what one trades.
 */
import type { InputOf } from "@ktrader/capabilities/registry"
import type { Rule } from "@ktrader/core"
import { toRule } from "@ktrader/core/strategy/body"
import { versionOf } from "@ktrader/core/strategy/catalog"
import { readBody } from "@ktrader/core/strategy/upgrade"
import { priceFromCents, priceToCents } from "@ktrader/core/units"
import type {
  CandidateEntry,
  CandidateWish,
} from "@ktrader/core/watch/candidate-list"
import {
  type CandidateWritten,
  readCandidateList,
  wouldWriteCandidateDown,
  writeCandidateDown,
} from "@ktrader/live/candidate-store"
import { seriesOfMarket } from "@ktrader/live/strategies"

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

function told(entry: CandidateEntry) {
  const rule = ruleOf(entry.body)
  const version = rule && versionOf(rule)
  return {
    place: entry.place,
    written: at(entry.ts),
    by:
      entry.by.kind === "person"
        ? "a signed-in person"
        : `the agent ${entry.by.id}`,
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

export const candidateReaders: Pick<Readers, "candidates_list"> = {
  candidates_list: async ({ before, most }, { tools }) => {
    const { entries, problem } = await readCandidateList(tools.store)
    const upTo = Math.min(
      before === null ? Infinity : before - 1,
      entries.length
    )
    // By where an entry stands and not by the place it holds: a list that was changed
    // by hand is shown with its problem, and its pages still come to an end.
    const from = Math.max(0, upTo - most)
    return yes({
      listed: entries.length,
      candidates: entries.slice(from, upTo).reverse().map(told),
      older: from > 0 ? from + 1 : null,
      problem,
      replayedOn: {
        updown: seriesOfMarket("updown"),
        above: seriesOfMarket("above"),
        range: seriesOfMarket("range"),
      },
      // Until candidates are replayed: `advanceStrategies` follows only the catalog.
      rounds:
        "No candidate has rounds yet. Its markets are counted from its entry on, once ktrader replays candidates.",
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
  // Written down by the owner's yes: `approve.ts` is the only caller of `run`.
  by: { kind: "person", id: viewer.userId },
})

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
      // What cannot be written down is refused now, and not after the owner said yes.
      const would = await wouldWriteCandidateDown(
        context.tools.store,
        wishOf(rule, input, context),
        context.tools.now()
      )
      if (!would.ok) return refused(would)
      // Not its place: another candidate may get that one first, and the yes holds all the same.
      return plan(
        "Write a rule down as a candidate. The entry can never be changed or taken out, and every later candidate has to show more.",
        detail("Strategy", name),
        detail("Rule", plainRule(rule)),
        detail(HASH_LABEL, would.entry.bodyHash),
        detail("Replayed on", would.entry.series.join(", ")),
        detail("Has to make", centsWords(priceToCents(would.entry.line))),
        detail("Claim", would.entry.claim)
      )
    },
    async run(input, context) {
      const meant = await ruleMeant(input, context)
      if (!meant.ok) return meant
      const written = await writeCandidateDown(
        context.tools.store,
        wishOf(meant.value.rule, input, context),
        context.tools.now()
      )
      return written.ok
        ? yes(
            `Wrote the candidate down at place ${written.entry.place.toString()}. Markets that open from now on count for it.`
          )
        : refused(written)
    },
  },
}
