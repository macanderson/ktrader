/**
 * The test that each sign of the watch has to pass in its first twelve months: two false
 * alarms fail it. It then sends no more messages, and goes on being fed and shown.
 *
 * A false alarm is one after which nothing was wrong. What came in the `JUDGED_DAYS` days
 * after an alarm says so, and never the level that rang:
 *
 *  - `results`: the orders after it made nothing or more for a contract.
 *  - `odds`: the results after it lie no part of the way from our odds to the price. The
 *    strategy can earn all the same, so what its orders made does not count here.
 *
 * Both are summed up while the rounds come in (`addJudged`), because the rounds themselves
 * are not kept so long. The signs that read the markets are judged by tables that the app
 * does not have: somebody reads those and writes the verdict down (`watch_judge`).
 *
 * The rules were written down before an alarm was read: macanderson/ktrader-data,
 * `notes/watch-results/ENTRY.md`, section 8 with what was added to it later, and
 * `notes/shepherd/PLAN.md`, sections 16.5 and 20.6.
 */
import type { ResultSignName } from "./result-sign"

const DAY = 86_400_000
/** So long after an alarm is looked at before it is judged. */
export const JUDGED_DAYS = 56
export const JUDGED_MS = JUDGED_DAYS * DAY
/** So many false alarms in its first twelve months fail a sign. */
export const FALSE_ALARMS_FAIL = 2

/** With fewer orders, or rounds, after it an alarm stays open. */
const LEAST: Readonly<Record<ResultSignName, number>> = {
  results: 30,
  odds: 300,
}

/** What one round says about an alarm before it, or all the rounds after that alarm together. */
export interface Judged {
  /** `results`: orders that bought something. `odds`: rounds. */
  count: number
  /** `results`: what they made after fees, in dollars. `odds`: (ours - price) x (ours - result). */
  sum: number
  /** `results`: their contracts. `odds`: (ours - price) squared. The value of the alarm is `sum / weight`. */
  weight: number
}

/** The rounds after one alarm, summed up. */
export interface AlarmJudged extends Judged {
  /** When the round closed on which it rang. */
  ts: number
}

export const startJudged = (ts: number): AlarmJudged => ({
  ts,
  count: 0,
  sum: 0,
  weight: 0,
})

/** The sums of a sign's alarms after one more round of the stream. A round that closed on or before an alarm, or too long after it, changes nothing of that one. */
export const addJudged = (
  alarms: readonly AlarmJudged[],
  closeTs: number,
  round: Judged | null
): AlarmJudged[] =>
  alarms.map((alarm) =>
    round && closeTs > alarm.ts && closeTs <= alarm.ts + JUDGED_MS
      ? {
          ts: alarm.ts,
          count: alarm.count + round.count,
          sum: alarm.sum + round.sum,
          weight: alarm.weight + round.weight,
        }
      : alarm
  )

/** `open`: its days are not over, or they held too little to tell. It counts neither way. */
export type Verdict = "false" | "right" | "open"

/** @param isOver Whether every round of the days after it has been taken. */
export function verdictOf(
  sign: ResultSignName,
  { count, sum, weight }: Judged,
  isOver: boolean
): Verdict {
  if (!isOver || count < LEAST[sign] || !(weight > 0)) return "open"
  const isFalse = sign === "results" ? sum >= 0 : sum <= 0
  return isFalse ? "false" : "right"
}

export interface JudgedAlarm {
  /** What the alarm was about: two on the same one that are near each other are no two proofs. */
  about: string
  ts: number
  verdict: Verdict
  /** When the verdict was known. Nothing asks for it while the alarm is open. */
  knownTs: number
}

/** How a sign stands in its test. */
export interface SignTest {
  falseAlarms: number
  rightAlarms: number
  /** Alarms that are not judged, or cannot be. */
  openAlarms: number
  /** When its first twelve months end: an alarm from then on fails it no more. */
  endsTs: number
  /** When the false alarm that failed it was known: from then on it sends no more messages. Null while it stands. */
  failedTs: number | null
}

/**
 * How a sign stands in its test.
 *
 * @param alarms All its alarms, of every stream.
 * @param fromTs When its first twelve months begin.
 * @param oneWithinMs Alarms about the same thing that came within so long of the first of them are one:
 *   the bots see the same windows. It is false when one of them is. 0: each counts.
 */
export function signTestOf(
  alarms: readonly JudgedAlarm[],
  fromTs: number,
  oneWithinMs: number
): SignTest {
  const start = new Date(fromTs)
  const endsTs = Date.UTC(
    start.getUTCFullYear() + 1,
    start.getUTCMonth(),
    start.getUTCDate()
  )
  const groups: { about: string; ts: number; alarms: JudgedAlarm[] }[] = []
  for (const alarm of alarms.toSorted((a, b) => a.ts - b.ts)) {
    const { about, ts } = alarm
    if (ts < fromTs || ts >= endsTs) continue
    const same = groups.findLast((one) => one.about === about)
    if (same && ts < same.ts + oneWithinMs) same.alarms.push(alarm)
    else groups.push({ about, ts, alarms: [alarm] })
  }
  const falseFrom = groups
    .flatMap((group) => {
      const known = group.alarms.flatMap(({ verdict, knownTs }) =>
        verdict === "false" ? [knownTs] : []
      )
      return known.length > 0 ? [Math.min(...known)] : []
    })
    .sort((a, b) => a - b)
  const open = groups.filter((group) =>
    group.alarms.every(({ verdict }) => verdict === "open")
  ).length
  return {
    falseAlarms: falseFrom.length,
    rightAlarms: groups.length - falseFrom.length - open,
    openAlarms: open,
    endsTs,
    failedTs: falseFrom[FALSE_ALARMS_FAIL - 1] ?? null,
  }
}
