/**
 * How the candidates of the list (candidate-list.ts) are judged on the markets that
 * finish after their entry: what one round of a candidate is, what evidence it gives,
 * and who has earned a place at one moment. candidate.ts holds the bar and why it is
 * fair. This file is what the bar asks of whoever feeds it. `JUDGE_FORM` names it, and
 * a judge that counts another way gets another name.
 *
 * A round of a candidate is everything of it that closes at one moment: one market of
 * each of its series, replayed at one contract an order. Its markets win and lose
 * together, because the coins move together. So a round is one bet on their sum and
 * never one bet for each market (`evidenceOfRound`).
 *
 * What counts is decided by what was known when a market opened, never by how it
 * ended (`countsInRound`). A round that is left out for how it ended would take the
 * bad rounds out of the test.
 *
 * The moments are taken in the order of time, for all candidates at once
 * (`judgeMoment`). The bar of a candidate falls when another one is found, so who is
 * found at a moment may only follow from the rounds that had closed by then. A judge
 * that read one candidate further than another would let the first see the other's
 * later rounds.
 *
 * A candidate is asked for its place only at the close of a round of its own. Its
 * wealth is what its closed rounds made. While a market of it is open, that wealth
 * lacks a round whose course is partly known, and another candidate's result at that
 * moment says something about it, because the coins move together. Asked then, a rule
 * would be found on the wealth from before a round that is going badly. That cannot
 * happen while every round closes at the same moments, and it would as soon as a
 * series of another length is kept (`UPDOWN_SERIES`). So a bar that falls between
 * two rounds of a candidate is met at the close of its next round, or not.
 */
import type { BacktestTrade } from "../backtest"
import { CENT, CONTRACT, PRICE_ONE } from "../units"
import type { Micros, Price } from "../units"
import {
  addToCandidateTest,
  candidateBar,
  candidateWealth,
  startCandidateTest,
} from "./candidate"
import type { CandidateTest } from "./candidate"
import type { CandidateEntry } from "./candidate-list"
import { BET_PARTS, earnEvidence } from "./evidence"

export const JUDGE_FORM = "j1"

/**
 * Room for the fees of one contract, bought and sold: 7% of price × (1 − price) is
 * 1.75¢ at most, twice, and what rounding adds to a fill. candidate-judge.test.ts
 * holds it against the fees that the replay charges.
 */
export const FEE_ROOM: Price = 5 * CENT

/**
 * Why a test has ended. A round broke a limit that makes the test fair, so nothing it
 * said before can be trusted to be fair either.
 *  - `more_contracts`: the round held more contracts than `mostOrders` allows.
 *  - `below_least`: the round fell further below its line than `leastOfRound` allows.
 *  - `no_number`: a trade of the round had no number for what it made.
 */
export type CandidateStopReason = "more_contracts" | "below_least" | "no_number"

export interface CandidateStop {
  /** The close of the round that ended the test. */
  ts: number
  why: CandidateStopReason
}

/** The moment at which a candidate earned its place, with the numbers that said so. */
export interface CandidateEarned {
  ts: number
  /** Candidates that had earned their place before it. */
  found: number
  wealth: number
  bar: number
}

/** What the judge keeps for one candidate between two rounds. Plain data, so it can be stored. */
export interface JudgedCandidate {
  /** `CandidateEntry.place`. */
  place: number
  /** `CandidateEntry.hash` of the entry that this belongs to. */
  entry: string
  /**
   * A market counts when it opened at this moment or later: the time of the entry, or
   * the moment up to which the judge had looked when it first met the entry.
   */
  from: number
  /**
   * The close of its last round. A market counts only when it opened at this moment or
   * later, so no two rounds share a minute: what a round is expected to make has to be
   * open until the round before it has closed. Null before the first round.
   */
  last: number | null
  test: CandidateTest
  /** Set when a round ended the test. Such a candidate takes no round and cannot earn its place. */
  stopped: CandidateStop | null
  /** Set once and never taken back. The test goes on, to show what the rule makes since. */
  earned: CandidateEarned | null
}

/** A candidate as the judge first meets it. `through`: every market that closed by then has been judged, or null. */
export const startJudgedCandidate = (
  { place, hash, ts }: Pick<CandidateEntry, "place" | "hash" | "ts">,
  through: number | null
): JudgedCandidate => ({
  place,
  entry: hash,
  from: Math.max(ts, through ?? 0),
  last: null,
  test: startCandidateTest(BET_PARTS),
  stopped: null,
  earned: null,
})

/**
 * Says in one sentence why the kept tests do not belong to this list, or null when
 * they do. The tests are the second witness of the list: one that was cut short, or
 * whose entries were exchanged, no longer fits them. Entries that the judge has not
 * met yet are no problem.
 */
export function judgedListProblem(
  entries: readonly Pick<CandidateEntry, "place" | "hash" | "ts">[],
  judged: readonly Pick<JudgedCandidate, "place" | "entry" | "from">[]
): string | null {
  for (const [at, one] of judged.entries()) {
    const entry = entries[at]
    if (one.place !== at + 1)
      return `The tests of the candidates are out of order at place ${(at + 1).toString()}.`
    if (!entry)
      return `The list of candidates ends before place ${one.place.toString()}, and a test was kept for that place.`
    if (entry.place !== one.place || entry.hash !== one.entry)
      return `The entry at place ${one.place.toString()} is not the one that its test was kept for.`
    if (one.from < entry.ts)
      return `The test at place ${one.place.toString()} counts markets that opened before its entry was written down.`
  }
  return null
}

/** Whether a market that opened at `openTs` counts for the candidate. Only its opening decides. */
export const countsInRound = (
  { from, last, stopped }: Pick<JudgedCandidate, "from" | "last" | "stopped">,
  openTs: number
): boolean => stopped === null && openTs >= from && openTs >= (last ?? from)

/** What one candidate did in the markets of one round. */
export interface CandidateRound {
  /** `CandidateEntry.place`. */
  place: number
  /** `CandidateEntry.line`: what a contract has to make after fees. */
  line: Price
  /**
   * The most orders that the round could hold, each of one contract: `Rule.maxEntries`
   * for every market of it. Known when the round opens.
   */
  mostOrders: number
  trades: readonly Pick<BacktestTrade, "pnl" | "qty">[]
}

/**
 * How far below its line a round can fall at most: every order a contract that paid
 * nothing, with its fees and its line. In millionths of a dollar.
 */
export const leastOfRound = (line: Price, mostOrders: number): Micros =>
  mostOrders * CONTRACT * (PRICE_ONE + line + FEE_ROOM)

/**
 * The evidence of one round: one bet on what all its trades made above their line
 * together, against the most that the round could lose. It is the average of one bet
 * for each order, with the orders that were not sent counted as even, so it is fair
 * whatever the trades of a round have in common.
 *
 * A reason in place of evidence ends the test (`CandidateStopReason`). Null for a
 * round that could hold no order: it says nothing.
 *
 * Fair while no round can fall more than twice as far as `leastOfRound` says: the
 * largest bet stakes half. So a limit that turns out too low ends the test before it
 * has let a rule pass that earns nothing.
 */
export function evidenceOfRound({
  line,
  mostOrders,
  trades,
}: Omit<CandidateRound, "place">):
  readonly number[] | CandidateStopReason | null {
  if (!Number.isInteger(mostOrders) || mostOrders < 1) return null
  let surplus: Micros = 0
  let contracts = 0
  for (const { pnl, qty } of trades) {
    if (!Number.isFinite(pnl) || !(qty > 0)) return "no_number"
    surplus += pnl - line * qty
    contracts += qty
  }
  if (contracts > mostOrders * CONTRACT) return "more_contracts"
  return earnEvidence(surplus, leastOfRound(line, mostOrders)) ?? "below_least"
}

/** Candidates that have earned their place so far. */
export const foundAmong = (
  judged: readonly Pick<JudgedCandidate, "earned">[]
): number => judged.filter(({ earned }) => earned !== null).length

/**
 * One moment of the judge: gives every candidate the round of it that closed at `ts`,
 * then says which of them have earned their place by now.
 *
 * `judged` holds the candidates in the order of their places, and `rounds` one round
 * at most for each. Call it for every close in the order of time, with every round of
 * that close at once.
 *
 * Only a candidate whose round closed at this moment and counted is asked (the head
 * of this file says why). They are asked again until nobody is added: each one that
 * is found lowers the bar of the others at that same moment. The lowest place is
 * asked first, so the same rounds always find the same candidates in the same order.
 *
 * @param accepted The share of all found candidates that may be false: the owner's number.
 */
export function judgeMoment(
  judged: readonly JudgedCandidate[],
  rounds: readonly CandidateRound[],
  ts: number,
  accepted: number
): JudgedCandidate[] {
  const roundOf = new Map(rounds.map((round) => [round.place, round]))
  /** The places whose round closed at this moment and counted. */
  const closed = new Set<number>()
  const next = judged.map((one): JudgedCandidate => {
    const round = roundOf.get(one.place)
    if (!round || one.stopped) return one
    const evidence = evidenceOfRound(round)
    if (evidence === null) return one
    if (typeof evidence === "string")
      return { ...one, last: ts, stopped: { ts, why: evidence } }
    closed.add(one.place)
    return { ...one, last: ts, test: addToCandidateTest(one.test, evidence) }
  })

  let found = foundAmong(next)
  for (let isAdded = true; isAdded;) {
    isAdded = false
    for (const [at, one] of next.entries()) {
      if (one.earned || !closed.has(one.place)) continue
      const wealth = candidateWealth(one.test)
      const bar = candidateBar(one.place, found, accepted)
      if (!(wealth >= bar)) continue
      next[at] = { ...one, earned: { ts, found, wealth, bar } }
      found += 1
      isAdded = true
    }
  }
  return next
}

/**
 * How far a candidate is on its way to its place, from 0 to 1, while `found`
 * candidates have earned theirs. Evidence multiplies, so the way is measured in
 * doublings, as `alarmShare` in e-detector.ts measures a sign's: halfway means that
 * its wealth has to grow by as many doublings again. A wealth of 1 or less is no way
 * at all. 1 for a candidate that has earned its place, whatever its wealth is since.
 * 1 also for one that has not: its bar fell to its wealth after its last round, and it
 * is asked at the close of its next one (`judgeMoment`).
 * A test that has ended keeps its number, and can never earn its place.
 */
export function wayToItsPlace(
  { test, place, earned }: Pick<JudgedCandidate, "test" | "place" | "earned">,
  found: number,
  accepted: number
): number {
  if (earned) return 1
  const wealth = candidateWealth(test)
  // Above 1 / accepted, or out of reach: `candidateBar`.
  const bar = candidateBar(place, found, accepted)
  if (wealth >= bar) return 1
  return wealth > 1 ? Math.log(wealth) / Math.log(bar) : 0
}
