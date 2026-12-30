/**
 * The list of candidate rules as the store keeps it: one document that only grows.
 * `@ktrader/core/watch/candidate-list` says what an entry is and why it never changes.
 * This file is the only writer of the document.
 *
 * What the store adds to the pure list:
 *  - Two writers at once get two places. The document is written only while it is still
 *    the one that was read (`updateDocument`), so a place is given once.
 *  - A write whose answer was lost is not written a second time: the entry is there
 *    already, known by its hash at its place, and it is told as written.
 *  - A document that cannot be read is left as it is. Writing a new list over it would
 *    give the places 1, 2, 3 a second time, and the bar of every candidate with them.
 *  - A store that forgets at the next start gives no place at all.
 *  - A candidate names only series on which it can be judged from its entry on
 *    (`candidateSeriesOf`). On any other it would hold its place without a round.
 *
 * The whole list lies in one document, read and written whole. That suits a list of a
 * few thousand candidates. A longer one is cut into chapters: an entry's hash holds the
 * hash of the entry before it, so a closed chapter can lie in a document of its own.
 *
 * What it cannot see: that the newest entries were cut off, for example when an older
 * copy of the document was put back. The stored tests of the candidates, one for each
 * place with the hash of its entry, are the second witness for that.
 *
 * The list belongs to the deployment and not to an account: it is ktrader's own
 * research. Its two capabilities need the feature `backtest`, which only the owner has
 * today. Before customers get that feature, give the list an owner, or every customer
 * reads it and writes into it.
 *
 * Nothing here can assign a rule, start a bot or change what one trades.
 */
import type { RuleMarket } from "@ktrader/core"
import { isMoment } from "@ktrader/core/go-live/values"
import { parseRule } from "@ktrader/core/rules/schema"
import {
  addCandidate,
  candidateListProblem,
} from "@ktrader/core/watch/candidate-list"
import type {
  CandidateAdded,
  CandidateEntry,
  CandidateWish,
  CandidateWriter,
} from "@ktrader/core/watch/candidate-list"
import { jsonDocument, updateDocument } from "@ktrader/db"
import type { DocumentStore, JsonDocument } from "@ktrader/db"
import {
  isInteger,
  isNumber,
  isText,
  listOf,
  oneOf,
  shape,
} from "@ktrader/db/check"

import { watchWaitsUntil } from "./gap-signs"
import { seriesOfMarket } from "./strategies"

export interface CandidateListRecord {
  /** Oldest first: the entry at index i has place i + 1. */
  entries: CandidateEntry[]
}

/** Anything that JSON holds as an object. Whether it is a rule is asked by `candidateListProblem`, which names its place. */
const isBody = (value: unknown): value is CandidateEntry["body"] =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/**
 * Only the kinds of the fields, so that `candidateListProblem` can read every entry and
 * say in words what is wrong with one. Whether the list is sound is its question.
 */
const isRecord = shape<CandidateListRecord>({
  entries: listOf(
    shape<CandidateEntry>({
      place: isInteger,
      ts: isInteger,
      body: isBody,
      bodyHash: isText,
      series: listOf(isText),
      line: isNumber,
      claim: isText,
      by: shape<CandidateWriter>({
        kind: oneOf<CandidateWriter["kind"]>({ person: true, agent: true }),
        id: isText,
      }),
      hash: isText,
    })
  ),
})

export const candidateListDocument: JsonDocument<CandidateListRecord> =
  jsonDocument("watch/candidates.json", (saved) =>
    isRecord(saved) ? saved : null
  )

const UNREADABLE =
  "The stored list of candidates cannot be read. Nothing is judged and nothing is written down until it is put right: an entry is never written anew, because its place and its time would be others."

export interface CandidateListRead {
  /** As stored, oldest first. Empty while nothing was written down, and when the document cannot be read. */
  entries: CandidateEntry[]
  /**
   * What is wrong with the list, in one sentence. Null for a sound one, and for one
   * that is not there yet. Judge no candidate of a list with a problem.
   */
  problem: string | null
}

/** The list as the store has it, with what is wrong with it. */
export async function readCandidateList(
  store: DocumentStore
): Promise<CandidateListRead> {
  const { value, etag } = await candidateListDocument.load(store)
  // A document that is there and cannot be read: `Loaded` in `@ktrader/db`.
  if (value === null)
    return { entries: [], problem: etag === null ? null : UNREADABLE }
  return {
    entries: value.entries,
    problem: candidateListProblem(value.entries),
  }
}

export type CandidateWritten =
  CandidateAdded | { ok: false; error: "no_storage"; problem: string }

/** On which series a candidate for one kind of market can be judged. */
export interface CandidateSeries {
  /** The series that a candidate can name at this moment. */
  open: readonly string[]
  /**
   * Series that no candidate can name yet: the watch waits with them, because their
   * markets were set aside for a test that has not run (`watchWaitsUntil`).
   */
  waiting: readonly string[]
}

type FollowedOn = (market: RuleMarket, ts: number) => CandidateSeries

/**
 * The series on which a candidate for one kind of market can be judged at `ts`.
 *
 * Only up-or-down contracts have a judge. Before a round opens, the test has to know
 * how many orders the round can hold, because that says how far it can fall. For
 * up-or-down contracts the rule and its series say it. For the price levels of an hour
 * it depends on how many levels Kalshi lists, and nothing reads that number yet.
 *
 * A candidate is judged on every one of its series from its entry on. So it cannot name
 * a series that the watch waits with: it would hold an early place, with the low bar of
 * that place, and stand there without a round.
 *
 * @param waitsUntil Until when the watch waits with a series: `watchWaitsUntil`.
 */
export const candidateSeriesOf = (
  market: RuleMarket,
  ts: number,
  waitsUntil: (series: string) => number | null = watchWaitsUntil
): CandidateSeries => {
  const open: string[] = []
  const waiting: string[] = []
  if (market !== "updown") return { open, waiting }
  for (const series of seriesOfMarket(market)) {
    const until = waitsUntil(series)
    if (until !== null && ts >= until) open.push(series)
    else waiting.push(series)
  }
  return { open, waiting }
}

const NO_STORAGE: CandidateWritten = {
  ok: false,
  error: "no_storage",
  problem:
    "Candidates need file storage. Without it a place would be forgotten at the next start and given a second time.",
}

/** What is wrong with the series that a wish names, at the moment of its entry. Null when nothing is. */
function seriesProblem(
  wish: CandidateWish,
  ts: number,
  followedOn: FollowedOn
): CandidateAdded | null {
  // What is no rule, and a time that is none, are refused by `addCandidate`, in its
  // own words: no series is open at a time that is none.
  const parsed = parseRule(wish.rule)
  if (!parsed.ok || !isMoment(ts)) return null
  const { open, waiting } = followedOn(parsed.rule.market, ts)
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
  const others = wish.series.filter((one) => !open.includes(one))
  if (others.length === 0) return null
  const held = others.filter((one) => waiting.includes(one))
  const unknown = others.filter((one) => !waiting.includes(one))
  const notYet =
    held.length === 0
      ? ""
      : `${held.join(", ")} cannot be named yet: ${held.length === 1 ? "its" : "their"} markets are set aside for a test of the strategy, and no candidate is judged on them before that test has run. Name other series, or write this candidate down after the test.`
  return no(
    unknown.length === 0
      ? notYet
      : `A rule of this kind can be judged on ${open.join(", ") || "no series at the moment"}. ${unknown.join(", ")} ${unknown.length === 1 ? "is" : "are"} not among them. Name only series from that list.${notYet && ` ${notYet}`}`
  )
}

/** What the list as it stands answers to a wish at `ts`, the time that its entry would get. */
const answerOf = (
  saved: CandidateListRecord | null,
  isDamaged: boolean,
  wish: CandidateWish,
  ts: number,
  followedOn: FollowedOn
): CandidateAdded =>
  seriesProblem(wish, ts, followedOn) ??
  (isDamaged
    ? { ok: false, error: "damaged_list", problem: UNREADABLE }
    : addCandidate(saved?.entries ?? [], wish, ts))

/**
 * What `writeCandidateDown` would answer at this moment, with nothing written: the
 * entry as it would stand, or the refusal. For whoever asks a person first.
 */
export async function wouldWriteCandidateDown(
  store: DocumentStore,
  wish: CandidateWish,
  ts: number,
  followedOn: FollowedOn = candidateSeriesOf
): Promise<CandidateWritten> {
  if (store.kind === "memory") return NO_STORAGE
  const { value, etag } = await candidateListDocument.load(store)
  // A document that is there and cannot be read: `Loaded` in `@ktrader/db`.
  return answerOf(value, value === null && etag !== null, wish, ts, followedOn)
}

/**
 * Writes a candidate down at the end of the stored list, and answers with its entry.
 * Every refusal of `addCandidate` comes back as it is, and the document is not touched.
 *
 * A list whose newest entry lies in the future takes no entry until that time has come
 * (`bad_time`): a clock was wrong when it was written, and nothing here can tell which.
 *
 * @param now The clock, in epoch milliseconds. It is read each time the list is read:
 *   when another writer came first, this entry is written after that one, and its time
 *   says so.
 * @param followedOn The series on which a rule for one kind of market can be judged at
 *   the time of its entry.
 */
export async function writeCandidateDown(
  store: DocumentStore,
  wish: CandidateWish,
  now: () => number,
  followedOn: FollowedOn = candidateSeriesOf
): Promise<CandidateWritten> {
  if (store.kind === "memory") return NO_STORAGE
  let written: CandidateWritten | null = null
  // The entry that an earlier turn of the callback below sent to the store.
  let sent: CandidateEntry | null = null
  await updateDocument(store, candidateListDocument, (saved, isDamaged) => {
    // This call's own write, of which the answer was lost on the way: `updateDocument`
    // then asks again with the document that holds it. A hash stands for every field
    // of its entry and for the entry before it, so at that place it names this write
    // and no other. Asked first: whoever wrote after it must not turn it into a refusal.
    if (sent && saved) {
      const mine = saved.entries[sent.place - 1]
      if (mine?.hash === sent.hash) {
        written = { ok: true, entries: [...saved.entries], entry: mine }
        return null
      }
    }
    const answer = answerOf(saved, isDamaged, wish, now(), followedOn)
    written = answer
    if (!answer.ok) return null
    sent = answer.entry
    return { entries: answer.entries }
  })
  // Assigned in the callback above, which the type checker does not follow.
  const answered = written as CandidateWritten | null
  if (answered === null)
    throw new Error("The list of candidates gave no answer to a write.")
  return answered
}
