/**
 * The list of candidate rules. A rule that research wants judged is written down here
 * once, before its first round, and its entry never changes.
 *
 * The bar of a candidate rises with its place (candidate.ts). The guarantee of that bar
 * asks three things of this list:
 *  - A place is given once. The list only grows, and no entry is taken out.
 *  - Only rounds after the entry count. So an entry holds its time, time never runs
 *    backwards in the list, and `countsForCandidate` is the one rule for which market
 *    is "after".
 *  - A changed rule is a new candidate. So an entry holds the rule and the name of what
 *    it does (`contentHash` of its body, which is `bodyHash` of the rule), and the same
 *    rule on the same markets gets no second place.
 * The judge may not be chosen after the results either. So an entry holds what the test
 * needs before its first round: the markets the rule is replayed on, and its line.
 *
 * A candidate has no size: it is replayed at one contract. The entry holds the body of
 * the rule (strategy/body.ts), so two rules that differ only in their size are one
 * candidate.
 *
 * Each entry carries a hash of itself and of the entry before it. `candidateListProblem`
 * works every hash out again, so a list in which an entry was changed, taken out, put
 * in between or moved does not pass. It cannot see that the newest entries were cut
 * off: what is left is a sound list. Whoever stores the list needs a second witness of
 * its length for that, such as the stored tests of the candidates, one for each place.
 *
 * Nothing here can assign a rule, start a bot or change what one trades. A candidate
 * that has earned its place is proposed to a person (docs/shepherd.md, section 3).
 */
import { isId, isMoment } from "../go-live/values"
import { parseRule } from "../rules/schema"
import type { RuleProblem } from "../rules/schema"
import { parseBody, toBody } from "../strategy/body"
import type { StrategyBody } from "../strategy/body"
import { contentHash } from "../strategy/canonical"
import { CONTRACT_TYPES } from "../strategy/catalog"
import { sha256 } from "../strategy/sha256"
import { PRICE_ONE } from "../units"
import type { Price } from "../units"

/** Who wrote a candidate down. The two kinds of `Caller` in platform/capability.ts. */
export interface CandidateWriter {
  kind: "person" | "agent"
  /** The id of the user, or of the agent. */
  id: string
}

/** One entry of the list. Plain data, so it can be stored as it is. */
export interface CandidateEntry {
  /** 1, 2, 3 and so on, in the order of the list. `candidateBar` rises with it. */
  place: number
  /** When it was written down: a moment (`isMoment`). See `countsForCandidate`. */
  ts: number
  /** The rule without a size, as it was written: hash it as it stands, never as a later schema version reads it. */
  body: StrategyBody
  /** `contentHash(body)`: the name of what the rule does. */
  bodyHash: string
  /** The series whose finished markets the rule is replayed on, sorted. */
  series: readonly string[]
  /** What one contract has to make on average after fees, as a `Price` (units.ts: 1¢ = 100). The test bets that the rule makes more. */
  line: Price
  /** What the rule claims and where the idea comes from, in the writer's words. It decides nothing. */
  claim: string
  by: CandidateWriter
  /** SHA-256 of the hash of the entry before it and of every field above. */
  hash: string
}

/** What somebody wants written down. */
export interface CandidateWish {
  /** A rule as data. It is checked here, wherever it comes from. Its size is left out. */
  rule: unknown
  series: readonly string[]
  line: Price
  claim: string
  by: CandidateWriter
}

export type CandidateRefusal =
  | "damaged_list"
  | "bad_rule"
  | "bad_series"
  | "bad_line"
  | "bad_claim"
  | "bad_writer"
  | "bad_time"
  | "listed"

export type CandidateAdded =
  | { ok: true; entries: CandidateEntry[]; entry: CandidateEntry }
  | {
      ok: false
      error: Exclude<CandidateRefusal, "listed">
      problem: string
    }
  /** `entry` is the one that the list holds for this rule on these series. */
  | { ok: false; error: "listed"; problem: string; entry: CandidateEntry }

/** A candidate is replayed on this many series at most. */
export const MOST_CANDIDATE_SERIES = 20
/** A claim has this many characters at most. */
export const MOST_CLAIM_LENGTH = 2_000

/**
 * The form of the hash. It stands in every hash, so a later form gets another mark and
 * the entries that were written in this one still check.
 */
const HASH_FORM = "c1"

/** What the first entry has in the place of the hash before it. */
const NO_ENTRY_BEFORE = ""

const hashOf = (
  before: string,
  { place, ts, bodyHash, series, line, claim, by }: Omit<CandidateEntry, "hash">
): string =>
  // An array of texts and numbers in a fixed order has one JSON text.
  sha256(
    JSON.stringify([
      HASH_FORM,
      before,
      place,
      ts,
      bodyHash,
      series,
      line,
      claim,
      by.kind,
      by.id,
    ])
  )

/**
 * A contract pays a dollar at most, so no rule makes a dollar a contract after fees.
 * A whole number, as every price is: a fraction has more than one spelling, and the
 * entry's hash is taken of its spelling.
 */
const isLine = (line: unknown): line is Price =>
  typeof line === "number" &&
  Number.isInteger(line) &&
  line >= 0 &&
  line < PRICE_ONE

/** Without the character with code zero: a store refuses a text that holds it (`isText` in `@ktrader/db/check`). */
const isClaim = (claim: unknown): claim is string =>
  typeof claim === "string" &&
  claim.trim() === claim &&
  claim.length > 0 &&
  claim.length <= MOST_CLAIM_LENGTH &&
  !claim.includes("\0")

/** Looked at as it arrives: a stored entry or a wish from a door can hold anything. */
const isWriter = (by: Readonly<Record<"kind" | "id", unknown>>): boolean =>
  (by.kind === "person" || by.kind === "agent") && isId(by.id)

/** Sorted and each named once, or null when the series are not such a list. */
function seriesOf(series: readonly string[]): string[] | null {
  if (series.length < 1 || series.length > MOST_CANDIDATE_SERIES) return null
  if (!series.every(isId) || new Set(series).size !== series.length) return null
  return [...series].sort()
}

const sameSeries = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((one, i) => one === b[i])

/** One text for a rule on its series. An id holds no space (`isId`), so two pairs never share one. */
const candidateKey = (bodyHash: string, series: readonly string[]): string =>
  [bodyHash, ...series].join(" ")

/** The name of what a stored body says, or null when nobody can name it. */
function nameOf(body: StrategyBody): string | null {
  try {
    return contentHash(body)
  } catch {
    // An unknown schema version, or a number without an end.
    return null
  }
}

/**
 * What is wrong with a stored list, in one sentence that names the place. Null for a
 * sound list. A list that passes was written entry by entry by `addCandidate` and not
 * touched since, up to its last entry: see the head of this file for what it cannot see.
 */
export function candidateListProblem(
  entries: readonly CandidateEntry[]
): string | null {
  let before = NO_ENTRY_BEFORE
  let lastTs = 0
  // Kept as the loop goes, so a list of any length is checked in one pass.
  const listed = new Set<string>()
  for (const [index, entry] of entries.entries()) {
    const place = index + 1
    const at = `The entry at place ${place.toString()} of the list of candidates`
    if (entry.place !== place)
      return `${at} says that its place is ${String(entry.place)}. An entry was taken out, put in between or moved.`
    if (!isMoment(entry.ts) || entry.ts < lastTs)
      return `${at} has a time that is no time, or one before the entry ahead of it.`
    if (nameOf(entry.body) !== entry.bodyHash)
      return `${at} holds a rule that is not the one its name stands for. The rule was changed.`
    const series = seriesOf(entry.series)
    if (series === null || !sameSeries(series, entry.series))
      return `${at} does not name its series as a sorted list without repeats.`
    if (!isLine(entry.line) || !isClaim(entry.claim) || !isWriter(entry.by))
      return `${at} has a line, a claim or a writer that could not have been written down.`
    if (entry.hash !== hashOf(before, entry))
      return `${at} does not have the hash that its fields and the entry before it give. It was changed, or an entry before it was.`
    const key = candidateKey(entry.bodyHash, entry.series)
    if (listed.has(key))
      return `${at} is a rule that the list holds already, on the same series.`
    listed.add(key)
    before = entry.hash
    lastTs = entry.ts
  }
  return null
}

/** The entry of this rule on these series, or null. `series` as an entry holds them: sorted. */
export const candidateAs = (
  entries: readonly CandidateEntry[],
  bodyHash: string,
  series: readonly string[]
): CandidateEntry | null =>
  entries.find(
    (entry) => entry.bodyHash === bodyHash && sameSeries(entry.series, series)
  ) ?? null

/** Where a rule does not work, in one sentence. */
const ruleSentence = ([first]: readonly RuleProblem[]): string =>
  first?.field
    ? `The rule does not work at ${first.field}. ${first.message.replace(/\.?$/, ".")}`
    : "This is no rule. Give the whole rule as data."

/**
 * Writes a candidate down at the end of the list. The list that is passed in stays as
 * it is.
 *
 * @param ts Now, as a moment (`isMoment`). Refused when it lies before the newest entry: then a clock is wrong, and "after the entry" would mean nothing.
 */
export function addCandidate(
  entries: readonly CandidateEntry[],
  wish: CandidateWish,
  ts: number
): CandidateAdded {
  const no = (
    error: Exclude<CandidateRefusal, "listed">,
    problem: string
  ): CandidateAdded => ({ ok: false, error, problem })
  const damage = candidateListProblem(entries)
  if (damage !== null)
    return no(
      "damaged_list",
      `${damage} Nothing is written down until the list is sound again.`
    )
  const parsed = parseRule(wish.rule)
  if (!parsed.ok) return no("bad_rule", ruleSentence(parsed.problems))
  // The entry holds the rule as the engine rounds it, and rounding can bring two
  // prices together: 19.999 and 20.001 cents are both 20. So the rule is checked a
  // second time as it will stand. An entry that no engine can read would hold its
  // place for good.
  const checked = parseBody(
    toBody(parsed.rule, CONTRACT_TYPES[parsed.rule.market])
  )
  if (!checked.ok) return no("bad_rule", ruleSentence(checked.problems))
  const series = seriesOf(wish.series)
  if (series === null)
    return no(
      "bad_series",
      `Name the series that the rule is replayed on: one to ${MOST_CANDIDATE_SERIES.toString()}, each once.`
    )
  if (!isLine(wish.line))
    return no(
      "bad_line",
      "The line is what one contract has to make on average after fees, in 1/10,000 of a dollar: a whole number from 0 to 9,999."
    )
  if (!isClaim(wish.claim))
    return no(
      "bad_claim",
      `Say what the rule claims, in ${MOST_CLAIM_LENGTH.toString()} characters at most, without spaces around it and without the character with code zero.`
    )
  if (!isWriter(wish.by))
    return no("bad_writer", "The candidate does not say who wrote it down.")
  if (!isMoment(ts))
    return no(
      "bad_time",
      "The clock gave no usable time, so the entry could not say when it was written. Try again."
    )
  const last = entries.at(-1)
  if (last !== undefined && ts < last.ts)
    return no(
      "bad_time",
      "The newest entry of the list is from a later time than now. Try again in a minute. If this stays, a clock was wrong when that entry was written, and the list takes no entry until its time has come."
    )
  const { body } = checked
  const bodyHash = contentHash(body)
  const listed = candidateAs(entries, bodyHash, series)
  if (listed)
    return {
      ok: false,
      error: "listed",
      problem: `This rule is written down already, on the same series: it has place ${listed.place.toString()}. A candidate gets one place. Change the rule or its series for a new one.`,
      entry: listed,
    }
  const fields = {
    place: entries.length + 1,
    ts,
    body,
    bodyHash,
    series,
    line: wish.line,
    claim: wish.claim,
    by: { kind: wish.by.kind, id: wish.by.id },
  }
  const entry: CandidateEntry = {
    ...fields,
    hash: hashOf(last?.hash ?? NO_ENTRY_BEFORE, fields),
  }
  return { ok: true, entries: [...entries, entry], entry }
}

/**
 * Whether a market counts for a candidate: only one that opened at the time of the
 * entry or later. A market that was already open may have shown its first minutes to
 * whoever wrote the rule, so it is no evidence, like every market before it.
 */
export const countsForCandidate = (
  { ts }: Pick<CandidateEntry, "ts">,
  marketOpenTs: number
): boolean => marketOpenTs >= ts
