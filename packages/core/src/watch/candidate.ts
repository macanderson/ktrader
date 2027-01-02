/**
 * The bar that a new rule has to reach before it earns its place, so that a long search
 * finds no winner by luck.
 *
 * Twenty rules without an edge, each tested the usual way, give one "winner". An agent
 * writes candidates at the speed of a machine, for years, and tests them all on the
 * same market and the same days. So the bar has to rise with the number of candidates
 * that were ever written down, and it has to hold whatever they have in common.
 *
 * The rule. A candidate gets a place when it is written down: 1, 2, 3 and so on, never
 * a second time. With the place comes a share of a budget that never runs out
 * (`candidateShare`). From then on it collects wealth: its evidence of every round,
 * multiplied up from 1 (`CandidateTest`). It has earned its place when its wealth
 * reaches `candidateBar`: 1 / (accepted × share × (found + 1)), and never less than
 * 1 / accepted. `found` is the number of ideas that earned a place before it
 * (`ideasFoundBefore` in candidate-judge.ts), and `accepted` is the owner's number.
 *
 * A false candidate is one that is expected to make no more than its line in every
 * round, given everything before that round. One that makes more for a stretch and less
 * later is none, also when it makes no more on average: it can reach its bar in the
 * good stretch.
 *
 * The guarantee. Take all candidates that have earned their place by some day. The
 * false ones among them are expected to be at most the share `accepted` of the ideas
 * among them, so at most that share of the candidates too. It holds for every
 * dependence between the candidates, and it holds when every candidate is asked after
 * every round of its own. And each false candidate gets its place with a probability
 * of at most `accepted`, whatever the others do. It needs five things:
 *  - The evidence of a round is fair given everything before it, the rounds of the
 *    other candidates included. evidence.ts makes such evidence: `earnEvidence`.
 *  - A candidate is asked for its place only while no round of it is open, so at the
 *    close of a round of its own. Its wealth holds its closed rounds alone. A moment
 *    that another candidate's result picks, with a round of this one half known, is
 *    no moment that the past of that wealth decides. candidate-judge.ts asks that
 *    way: `judgeMoment`.
 *  - Only rounds after the entry count. The rule was chosen with the earlier ones in
 *    view, so they are no evidence.
 *  - A candidate that is changed is a new candidate, with a new place. Otherwise the
 *    search hides in the changes.
 *  - Copies of one rule count as one idea. Were each of them counted, ten copies of a
 *    rule that earns would make room for a false one, and a search could buy that room
 *    whenever it likes. An idea is counted once and never taken back.
 *
 * Why it holds. A false candidate that earns its place has, at that moment,
 * 1 ≤ wealth × accepted × share × (found + 1), and at least found + 1 ideas have a
 * place from then on: `found` leaves out the one that the candidate repeats. So the
 * false ones, divided by the ideas, are at most accepted × the sum of share × wealth
 * over them. A fair wealth is 1 on average, or less, at any moment that the past
 * decides, and the shares sum to 1.
 *
 * The bar falls when another idea is found. That is part of the rule: one more idea
 * makes room for one more false candidate at the same share.
 *
 * Why it never falls below 1 / accepted. The source lets it: with enough candidates
 * found, the first term sinks below 1, and a candidate whose rounds speak against it
 * gets its place as one of the false ones that the accepted share pays for. A search
 * that runs for decades finds many, so in the end every old candidate would get its
 * place that way. 1 / accepted is what one test alone needs at the accepted share: a
 * fair wealth that starts at 1 ever reaches it with at most that probability (Ville's
 * inequality), which is the second guarantee above. The first one stands: its
 * argument needs only that a candidate has 1 ≤ wealth × accepted × share ×
 * (found + 1) at the moment it earns its place, and a higher bar keeps that. So a
 * count that is too low harms nobody but the search.
 *
 * Wealth is never set back, unlike the level of a detector (e-detector.ts). A test asks
 * whether the rule has earned since its entry. A detector asks whether something
 * changed since any day.
 *
 * How long a candidate needs: `roundsToSee(edge above its line, spread, its bar)` in
 * evidence.ts. One that has not reached its bar on a day that was fixed at its entry is
 * dropped (`dropOverdue` in candidate-judge.ts). That costs nothing: a test may stop at
 * any time.
 *
 * Not the same as `packages/core/src/tries.ts`. That one counts the tries of a backtest
 * on days that already exist, and asks more of the best of them. It is the screen
 * before a candidate is written down. This file judges what the candidate earns on
 * days that did not exist at its entry. A candidate passes both.
 *
 * Source: Xu and Ramdas, "Online multiple testing with e-values", 2023 (e-LOND).
 */

/** What a candidate has collected since its entry. Plain numbers, so it can be stored. */
export interface CandidateTest {
  /** The wealth of each part. Every part starts at 1. */
  parts: readonly number[]
  /** Rounds that counted. */
  seen: number
  /** Rounds that were no evidence. They changed nothing. A test that only refuses says nothing. */
  refused: number
}

export const startCandidateTest = (parts: number): CandidateTest => ({
  parts: Array.from({ length: parts }, () => 1),
  seen: 0,
  refused: 0,
})

const isEvidence = (one: number): boolean => Number.isFinite(one) && one >= 0

/** Adds one round. Evidence that is null, of the wrong length or no number is refused. */
export function addToCandidateTest(
  test: CandidateTest,
  evidence: readonly number[] | null
): CandidateTest {
  const { parts, seen, refused } = test
  if (
    evidence === null ||
    evidence.length !== parts.length ||
    !evidence.every(isEvidence)
  )
    return { parts, seen, refused: refused + 1 }
  return {
    parts: parts.map((wealth, part) =>
      Math.min((evidence[part] ?? 1) * wealth, Number.MAX_VALUE)
    ),
    seen: seen + 1,
    refused,
  }
}

/** The wealth of the test: the average of its parts. */
export const candidateWealth = ({ parts }: CandidateTest): number =>
  parts.reduce((sum, wealth) => sum + wealth / parts.length, 0)

/**
 * The share of the budget that the candidate at this place gets. Places count from 1.
 * The shares fall slowly, about as 1 / (place × ln² place), and sum to exactly 1 over
 * all places, so the thousandth candidate still has a bar that it can reach. Written
 * with `log1p`, because the plain difference of two reciprocals loses its digits at
 * high places.
 */
export const candidateShare = (place: number): number =>
  Number.isInteger(place) && place >= 1
    ? (Math.LN2 * Math.log1p(1 / (place + 1))) /
      (Math.log(place + 1) * Math.log(place + 2))
    : 0

/**
 * The wealth that the candidate at `place` needs, when `found` ideas have earned a
 * place before it (`ideasFoundBefore`) and the owner accepts that the share `accepted`
 * of all that is found is false. Never below 1 / accepted: the file's head says why.
 * Infinite for a place that is none or a share outside 0 to 1: such a candidate never
 * passes.
 */
export function candidateBar(
  place: number,
  found: number,
  accepted: number
): number {
  const share = candidateShare(place)
  if (!(share > 0) || !(accepted > 0 && accepted < 1) || !(found >= 0))
    return Number.POSITIVE_INFINITY
  return Math.max(1 / accepted, 1 / (accepted * share * (found + 1)))
}
