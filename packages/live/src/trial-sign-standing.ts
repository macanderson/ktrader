/**
 * How the signs of the watch stand that are on trial and count for nothing yet, and how the
 * test of every sign stands. `readWatchStanding` gives both to whoever asks, so the names
 * are plain words.
 *
 * Of the sign that counts a strategy's signals it tells how far that one is, and never how
 * many signals a day had: `signal-days.ts` says why.
 */
import { daySignLine } from "@ktrader/core/watch/day-sign"
import { alarmShare, isInDoubt } from "@ktrader/core/watch/e-detector"
import type { SignTest } from "@ktrader/core/watch/sign-test"
import { botIdOf } from "@ktrader/db"

import { fallSignsOf } from "./fall-signs"
import type { FallSignPlan, FallSignsRecord } from "./fall-signs"
import type { GapSignPlan } from "./gap-signs"
import { streamKey } from "./result-signs"
import { SIGNAL_DAYS_LIVE, signalDayRule } from "./signal-days"
import type { SavedSignalDays, SignalDaysRecord } from "./signal-days"
import type { SignTests } from "./sign-tests"
import {
  botWords,
  gapSignWords,
  seriesWords,
  strategyWords,
} from "./watch-state"

const DAY = 86_400_000
const dateOf = (place: number): string =>
  new Date(place * DAY).toISOString().slice(0, 10)

/** One sign in the test of its first twelve months: two false alarms over all its series fail it. */
export interface SignTestTold {
  falseAlarms: number
  rightAlarms: number
  /** Alarms that nobody has judged yet, or that had too little after them to be judged. */
  openAlarms: number
  /** The last day of the test, as a date. */
  lastDay: string
  /** It has failed. It goes on being fed, sends no message and wakes nobody. */
  failed: boolean
}

const testTold = (test: SignTest): SignTestTold => ({
  falseAlarms: test.falseAlarms,
  rightAlarms: test.rightAlarms,
  openAlarms: test.openAlarms,
  lastDay: dateOf(test.endsTs / DAY - 1),
  failed: test.failedTs !== null,
})
export type SignTestsTold = Record<keyof SignTests, SignTestTold>
export const signTestsTold = (tests: SignTests): SignTestsTold => ({
  gap: testTold(tests.gap),
  fall: testTold(tests.fall),
  results: testTold(tests.results),
  odds: testTold(tests.odds),
  signals: testTold(tests.signals),
})

/** What the two signs on trial have in common. */
interface TrialStanding {
  series: string
  /** The series in words. */
  contracts: string
  /** From 0 to 1. Null while no day has scored. */
  wayToAlarm: number | null
  daysCounted: number
  daysRefused: number
  /** The last UTC day that it took. Null before the first. */
  lastDay: string | null
  /** The UTC days of its newest alarms, oldest first. */
  rangOn: string[]
}

/** The sign that goes by how far the gap to the price fell. One for each series. */
export interface FallSignStanding extends TrialStanding {
  /**
   * - `not_begun`: it takes no day yet.
   * - `watching`: every day goes to it.
   * - `blind`: it rang, and scores again once its whole window lies after that.
   */
  stage: "not_begun" | "watching" | "blind"
  /** Once in so many days it may ring by mistake. Counted on made-up days. */
  falseAlarmOnceInDays: number
}

export function fallSignStanding(
  { gap, rule }: FallSignPlan,
  record: FallSignsRecord | null,
  years: number
): FallSignStanding {
  const saved = record?.signs[gap.dataset]
  const last = saved?.lines.at(-1)
  return {
    series: gap.dataset,
    contracts: gapSignWords(gap.dataset),
    stage:
      rule.firstPlace === null
        ? "not_begun"
        : last?.outcome === "blind"
          ? "blind"
          : "watching",
    falseAlarmOnceInDays: Math.round(years * 365.25),
    wayToAlarm: last?.outcome === "counted" ? last.share : null,
    daysCounted: saved?.counted ?? 0,
    daysRefused: saved?.refused ?? 0,
    lastDay: saved ? dateOf(saved.lastPlace) : null,
    rangOn: (saved?.alarms ?? []).map(dateOf),
  }
}

/** The sign that counts on how many windows a day a strategy wants to buy. One for each bot, strategy and series. */
export interface SignalDaysStanding extends TrialStanding {
  /** `ResultSignStanding` has the same names. */
  stream: string
  bot: string
  botName: string
  strategy: string
  version: string | null
  /** `filling`: its past is not full yet. `idle`: the strategy has not run for a month. */
  stage: "filling" | "watching" | "idle"
  /** While it fills: whole days so far, and how many it needs. Null otherwise. */
  pastFilled: { days: number; of: number } | null
  inDoubt: boolean
}

function signalDaysStanding(
  stream: SavedSignalDays,
  plan: GapSignPlan,
  years: number,
  through: number
): SignalDaysStanding {
  const { series, version, sign } = stream
  const rule = signalDayRule(plan, years)
  const isFilling = sign.readings < rule.fillDays
  const line = daySignLine(rule)
  return {
    stream: streamKey(stream),
    bot: botIdOf(stream),
    botName: botWords(stream),
    strategy: strategyWords(version),
    version,
    series,
    contracts: seriesWords(series),
    stage:
      through > stream.lastSeen + SIGNAL_DAYS_LIVE
        ? "idle"
        : isFilling
          ? "filling"
          : "watching",
    pastFilled: isFilling ? { days: sign.readings, of: rule.fillDays } : null,
    wayToAlarm: sign.counted > 0 ? alarmShare(sign.detector, line) : null,
    inDoubt: isInDoubt(sign.detector, line),
    daysCounted: sign.counted,
    daysRefused: sign.refused,
    lastDay: sign.lastPlace === null ? null : dateOf(sign.lastPlace),
    rangOn: stream.alarms.map(({ place }) => dateOf(place)),
  }
}

export interface OnTrial {
  fallSigns: FallSignStanding[]
  signalDays: SignalDaysStanding[]
}

/**
 * @param gaps The gap signs, whose days and series both follow.
 * @param years Once in so many years each of them may ring by mistake.
 */
export const onTrial = (
  falls: FallSignsRecord | null,
  signals: SignalDaysRecord | null,
  gaps: readonly GapSignPlan[],
  years: number
): OnTrial => ({
  fallSigns: fallSignsOf(gaps, years).map((plan) =>
    fallSignStanding(plan, falls, years)
  ),
  signalDays: Object.values(signals?.streams ?? {}).flatMap((stream) => {
    const plan = gaps.find(({ series }) => series === stream.series)
    return plan
      ? [signalDaysStanding(stream, plan, years, signals?.through ?? 0)]
      : []
  }),
})
