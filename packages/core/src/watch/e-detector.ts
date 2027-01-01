/**
 * A detector of a change with a proven rate of false alarms: an e-detector.
 *
 * It reads a stream one round at a time and keeps one number, its level. The alarm
 * goes when the level reaches a threshold, the run length. While nothing has changed,
 * the detector takes that many rounds on average, or more, until a false alarm. This
 * holds for every distribution of the stream and for every dependence between its
 * rounds. So nobody tunes the threshold: the owner says how rare a false alarm has to
 * be, and `runLengthFor` works it out.
 *
 * What the guarantee needs is fair evidence. The evidence of a round is a number of
 * zero or more that is expected to be at most 1, given everything before the round,
 * as long as nothing has changed. evidence.ts and rank-shift.ts make such numbers.
 *
 * The level of one part is the largest product of the evidence since any earlier
 * round: `level = evidence × max(level, 1)`. That is the CUSUM form. Why it holds: the
 * sum of those products over all earlier rounds is never smaller, and that sum minus
 * the number of rounds does not rise on average while nothing has changed. So when the
 * sum first reaches the run length, the expected number of rounds is at least the run
 * length, and the largest product gets there later still. The sum itself is not used:
 * it grows by one in every round without evidence, and would ring by itself.
 *
 * Several kinds of evidence run side by side as parts. The level of the detector is
 * their average, and the guarantee holds for it as well. That is how the detector
 * needs no tuning to the size of the change: each part bets a different fraction, and
 * the part that fits the change best soon carries the average.
 *
 * Two traps. First, a round is everything that got its result at the same moment.
 * Trades of one market, and of two coins in the same quarter of an hour, share their
 * result, so each of them alone is not a round: `roundEvidence` joins them. Second,
 * streams whose rounds overlap in time, such as 15-minute and hourly markets, get one
 * detector each. Their false alarms add up.
 *
 * Source: Shin, Ramdas and Rinaldo, "E-detectors: a nonparametric framework for
 * sequential change detection", 2022.
 */

export interface EDetector {
  /** The level of each part. 0 before the first round. */
  levels: readonly number[]
  /** Rounds that went in. */
  seen: number
  /** Rounds that could not be used: evidence that was missing, no number, below zero or of the wrong length. More than a few means that the feed is broken. */
  refused: number
}

/** A detector that has seen nothing. */
export const startEDetector = (parts: number): EDetector => ({
  levels: Array.from({ length: parts }, () => 0),
  seen: 0,
  refused: 0,
})

const isEvidence = (one: number): boolean => Number.isFinite(one) && one >= 0

/**
 * The detector after one more round.
 *
 * @param evidence One number for each part. Null for a round whose evidence could not be worked out: it counts as refused and moves no level.
 *   Never null because of how the round ended: the rounds that are left would then no longer be fair, and the detector rings while nothing has changed.
 */
export function addEvidence(
  detector: EDetector,
  evidence: readonly number[] | null
): EDetector {
  const { levels, seen, refused } = detector
  if (
    evidence === null ||
    evidence.length !== levels.length ||
    !evidence.every(isEvidence)
  )
    return { levels, seen, refused: refused + 1 }
  return {
    levels: levels.map((level, part) =>
      // Evidence can be huge after a real change. The level stays a number that can be stored.
      Math.min((evidence[part] ?? 1) * Math.max(level, 1), Number.MAX_VALUE)
    ),
    seen: seen + 1,
    refused,
  }
}

/** The level of the whole detector: the average of its parts. */
export const eDetectorLevel = ({ levels }: EDetector): number =>
  // Divided first, so that parts at the largest number do not add up to infinity.
  levels.reduce((sum, level) => sum + level / levels.length, 0)

/** Whether the alarm goes. A false one comes at most once in `runLength` rounds on average. */
export const isAlarm = (detector: EDetector, runLength: number): boolean =>
  eDetectorLevel(detector) >= runLength

/**
 * "In doubt" is the same detector read with a run length this many times shorter. By
 * chance its line is crossed at most this many times as often as the alarm goes, so
 * it is a mark to look at and no alarm (`docs/shepherd.md`, section 2).
 */
export const DOUBT_TIMES_SHORTER = 10

/**
 * Whether the level has reached "in doubt". A level that rings is in doubt too.
 *
 * With a run length of `DOUBT_TIMES_SHORTER` or less the line would lie at 1 or below,
 * where a detector stands with no evidence for a change at all. Such a detector has
 * no line of its own for doubt: it is in doubt when it rings.
 */
export function isInDoubt(detector: EDetector, runLength: number): boolean {
  const line = runLength / DOUBT_TIMES_SHORTER
  return isAlarm(detector, line > 1 ? line : runLength)
}

/**
 * How far the level is on its way to the alarm, from 0 to 1. Evidence multiplies, so
 * the way is measured in doublings: halfway means that the evidence has to grow by as
 * many doublings again.
 */
export function alarmShare(detector: EDetector, runLength: number): number {
  const level = eDetectorLevel(detector)
  if (!(runLength > 1)) return level >= runLength ? 1 : 0
  return Math.min(1, Math.log(Math.max(level, 1)) / Math.log(runLength))
}

const YEAR_MS = 365.25 * 86_400_000

/** How many rounds a year a market of this length has. */
export const roundsAYear = (lengthMs: number): number => YEAR_MS / lengthMs

/**
 * The run length for at most one false alarm in so many years. It counts every round
 * of the calendar, so it is on the safe side for a detector that is fed only in the
 * rounds with a trade.
 */
export const runLengthFor = (lengthMs: number, years: number): number =>
  roundsAYear(lengthMs) * years

/**
 * The evidence of one round from the evidence of everything in it: of each order of a
 * window, or of each market that closed at that moment.
 *
 * It is the average with a fixed divisor, where an empty place counts 1. The divisor
 * may not be the number of entries: a rule that buys again when its first order looks
 * good would then put less weight on its good rounds, and evidence would stop being
 * fair. An average of fair evidence is fair, whatever its parts have to do with each
 * other. A product is not.
 *
 * A round with more entries than places counts with the first ones. Which come first is
 * known before the later ones, so the choice is fair. Refusing the round is not: a rule
 * that buys again when its first order looks good would lose its good rounds.
 *
 * @param entries One list for each order or market, with one number for each part, in the order in which they were made.
 * @param places The most entries a round can have: for a rule that buys once a minute in a 15-minute market, 15.
 * @returns Null when one of the entries that count is no evidence, or there is no place.
 */
export function roundEvidence(
  entries: readonly (readonly number[] | null)[],
  places: number,
  parts: number
): number[] | null {
  if (!(places >= 1)) return null
  const sums = Array.from({ length: parts }, () => 0)
  for (const entry of entries.slice(0, places)) {
    if (entry === null || entry.length !== parts || !entry.every(isEvidence))
      return null
    entry.forEach((one, part) => {
      sums[part] = (sums[part] ?? 0) + (one - 1)
    })
  }
  return sums.map((sum) => 1 + sum / places)
}
