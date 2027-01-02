/**
 * How each gap sign of the watch stands, for whoever asks. The capability `watch_read`
 * gives it to the agent, MCP, the command line and HTTP, and the Bot page shows it, so its names
 * are plain words.
 *
 * Everything is read from the stored document, so the answer is what the watch job
 * last wrote (`jobs/watch.ts`). Nothing is worked out again from a market.
 *
 * A sign's level starts again at zero on the day it rings. So `wayToAlarm` of a sign
 * says how far the evidence has come since its last alarm, and `rangOn` when it rang.
 *
 * The numbers are worked out from Kalshi's prices: `readGapSigns` says who may get them.
 */
import { daySignLine } from "@ktrader/core/watch/day-sign"
import { alarmShare, isInDoubt } from "@ktrader/core/watch/e-detector"
import type { DocumentStore } from "@ktrader/db"

import { fallSignsDocument } from "./fall-signs"
import {
  GAP_SIGNS,
  gapSignsDocument,
  gapSignsOf,
  gapSignUnreadDays,
  watchWaitsUntil,
} from "./gap-signs"
import type {
  GapSignLine,
  GapSignPlan,
  GapSignsRecord,
  SavedGapSign,
} from "./gap-signs"
import { resultSignStandings } from "./result-sign-standing"
import type { ResultSignStanding } from "./result-sign-standing"
import { resultSignDocuments } from "./result-signs"
import { signalDaysDocument } from "./signal-days"
import { failedSignsDocument, signTests, verdictsDocument } from "./sign-tests"
import { onTrial, signTestsTold } from "./trial-sign-standing"
import type { OnTrial, SignTestsTold } from "./trial-sign-standing"
import {
  gapSignWords,
  USUAL_WATCH_STATE,
  watchStateDocument,
  watchYears,
} from "./watch-state"

const DAY = 86_400_000

/** A UTC day, counted in days since 1970, as its date: "2026-12-30". */
const dateOf = (place: number): string =>
  new Date(place * DAY).toISOString().slice(0, 10)

/** One day as a sign took it: a `GapSignLine` in plain words. */
export interface GapSignDayTold {
  /** The UTC day, as a date. */
  day: string
  /** `GapSignLine.markets`. */
  markets: number
  /** `GapSignLine.gaps`. */
  gaps: number
  /** `GapSignLine.spread`: how far the gaps between our odds and the price spread, in odds from 0 to 1. */
  gapSpread: number | null
  /** `GapSignLine.move`: how far the coin was expected to move, as a part of its price. */
  expectedMove: number | null
  kind: GapSignLine["kind"]
  outcome: GapSignLine["outcome"]
  /** `GapSignLine.high`: the share of the days of its kind before it whose gaps spread further. Near 1: the gap has closed. */
  shareOfLikeDaysAbove: number | null
  /** `GapSignLine.share`: the level after this day on its way to the alarm, from 0 to 1. On a day that rang it is 1. */
  wayToAlarm: number
  /** Whether the sign rang on this day. */
  alarm: boolean
}

export interface GapSignStanding {
  /** The series that the sign reads: `GapSignPlan.dataset`. */
  series: string
  /** `Coin.id` of the coin it is about. */
  coin: string
  /** The series in words. */
  contracts: string
  /**
   * - `not_begun`: it has no first day. It takes no day, and nothing of its series is read.
   * - `filling`: no day has scored yet. A day before `firstDay` only fills its past,
   *   and a later one scores once the past is full.
   * - `watching`: its kinds of day are fixed, and every day goes to the sign.
   */
  stage: "not_begun" | "filling" | "watching"
  /** The first UTC day that may score. Null for a sign that has not begun. */
  firstDay: string | null
  /** The last UTC day that it took, whatever came of it. Null before the first. */
  lastDay: string | null
  /** While it fills: the days with a reading that are kept for its past, and how many the past needs. Null otherwise. */
  pastFilled: { days: number; of: number } | null
  /** By chance it is meant to ring once in so many days on average (`DaySignRule.runLength`). It can ring more often: `gap-sign-lean.ts` says why. */
  falseAlarmOnceInDays: number
  /** How far the level is on its way to the alarm, from 0 to 1, counted in doublings (`alarmShare`). */
  wayToAlarm: number
  /** The level has reached a line ten times lower than that of the alarm (`isInDoubt`): a mark to look at, and no alarm. */
  inDoubt: boolean
  /** Days whose evidence went in. */
  daysCounted: number
  /**
   * Days that could have scored and gave no evidence. A day on which the price of the
   * series is not made could not. More than a few: the feed is broken, or the kinds of
   * day are too fine.
   */
  daysRefused: number
  /**
   * Its newest days in a row without a reading (`gapSignUnreadDays`): too few of the
   * day's markets carried our odds, or it had no market. A day on which the price of the
   * series is not made is not counted. From `WATCH_UNREAD_DAYS` on the sign reads nothing and cannot
   * ring, and `jobsHealth` names it.
   */
  unreadDays: number
  /** How often it rang, ever. */
  alarms: number
  /** The UTC days of its newest alarms, oldest first. The document keeps `ALARMS_KEPT` of them. */
  rangOn: string[]
  /** Its newest days, oldest first: as many as were asked for, and at most the `LINES_KEPT` that the document keeps. */
  days: GapSignDayTold[]
}

const told = (line: GapSignLine): GapSignDayTold => ({
  day: dateOf(line.place),
  markets: line.markets,
  gaps: line.gaps,
  gapSpread: line.spread,
  expectedMove: line.move,
  kind: line.kind,
  outcome: line.outcome,
  shareOfLikeDaysAbove: line.high,
  wayToAlarm: line.share,
  alarm: line.alarm,
})

/**
 * How one sign stands.
 *
 * @param saved What the document holds for it. Null while it has taken no day.
 * @param days How many of its newest days to tell.
 */
export function gapSignStanding(
  plan: GapSignPlan,
  saved: SavedGapSign | null,
  days: number
): GapSignStanding {
  const { dataset, coin, rule } = plan
  const state = saved?.state
  const detector = state?.sign.detector
  const isFilling = !state || state.cuts === null
  return {
    series: dataset,
    coin,
    contracts: gapSignWords(dataset),
    stage:
      rule.firstPlace === null
        ? "not_begun"
        : isFilling
          ? "filling"
          : "watching",
    firstDay: rule.firstPlace === null ? null : dateOf(rule.firstPlace),
    lastDay: state?.lastPlace == null ? null : dateOf(state.lastPlace),
    pastFilled:
      rule.firstPlace !== null && isFilling
        ? { days: state?.fill.length ?? 0, of: rule.sign.fillDays }
        : null,
    falseAlarmOnceInDays: rule.sign.runLength,
    wayToAlarm: detector ? alarmShare(detector, daySignLine(rule.sign)) : 0,
    inDoubt: detector ? isInDoubt(detector, daySignLine(rule.sign)) : false,
    daysCounted: state?.sign.counted ?? 0,
    daysRefused: state?.sign.refused ?? 0,
    unreadDays: saved ? gapSignUnreadDays(plan, saved) : 0,
    alarms: state?.sign.alarms ?? 0,
    rangOn: (saved?.alarms ?? []).map(dateOf),
    // `slice(-0)` would give every day.
    days: saved && days > 0 ? saved.lines.slice(-days).map(told) : [],
  }
}

/**
 * How every sign stands, in the order of `signs`.
 *
 * @param record What `readGapSigns` gave: null while no day was taken, and when the document is damaged.
 */
export const gapSignStandings = (
  record: GapSignsRecord | null,
  days: number,
  signs: readonly GapSignPlan[] = GAP_SIGNS
): GapSignStanding[] =>
  signs.map((plan) =>
    gapSignStanding(plan, record?.signs[plan.dataset] ?? null, days)
  )

export interface WatchStanding {
  /**
   * How many false alarms a year all signs together aim at, and among how many signs the
   * watch job last divided that: one half among the gap signs (`signs`), the other among
   * those that read the bots (`resultSigns`). Only these keep their half. From "watch/state.json".
   */
  falseAlarmsAYear: number
  dividedAmong: { gapSigns: number; resultSigns: number }
  /** One for each 15-minute series: the gap between our odds and Kalshi's price, day by day. */
  signs: GapSignStanding[]
  /** Those that read the bots, round by round: two for each strategy on each series. */
  resultSigns: ResultSignStanding[]
  /** The signs that count for nothing yet: no message, and no part in the number. */
  onTrial: OnTrial
  /** How each kind of sign stands in the test of its first twelve months. One that has failed sends no more messages. */
  tests: SignTestsTold
  /** Why the signs may not show how things are, one sentence each. Empty when nothing is wrong with the documents. */
  problems: string[]
}

/**
 * Every sign as the store has it, and what is wrong with the store or a document.
 * Whether the job that feeds the signs runs is not asked here: `jobsHealth` says that.
 *
 * @param days How many of its newest days, or rounds, each sign tells.
 * @param signs The gap signs, set as they are here. Left out: those that run, by the
 *   owner's number.
 */
export async function readWatchStanding(
  store: DocumentStore,
  days: number,
  now: number,
  signs?: readonly GapSignPlan[]
): Promise<WatchStanding> {
  const [gaps, results, odds, saved, falls, signals, verdicts, failed] =
    await Promise.all([
      gapSignsDocument.load(store),
      resultSignDocuments.results.load(store),
      resultSignDocuments.odds.load(store),
      watchStateDocument.load(store),
      fallSignsDocument.load(store),
      signalDaysDocument.load(store),
      verdictsDocument.load(store),
      failedSignsDocument.load(store),
    ])
  const state = saved.value ?? USUAL_WATCH_STATE
  const { value } = gaps
  const problems: string[] = []
  /** A document that is there and cannot be read: `Loaded` in `@ktrader/db`. */
  const isDamaged = (one: { value: unknown; etag: string | null }): boolean =>
    one.value === null && one.etag !== null
  if (store.kind === "memory")
    problems.push(
      "The watch needs file storage. Without it no sign is fed, and none can ring."
    )
  else if (isDamaged(gaps))
    problems.push(
      "The saved signs of the watch could not be read, so every sign looks as if it had taken no day. The watch job reads the saved days again at its next runs and writes the signs anew."
    )
  if ([results, odds].some(isDamaged))
    problems.push(
      "The saved signs on the bots' results could not be read. The watch job reads the bots' logs again at its next run and writes the signs anew."
    )
  if ([falls, signals].some(isDamaged))
    problems.push(
      "The saved signs on trial could not be read. The watch job makes them anew at its next run."
    )
  // No job can make these two again.
  if (isDamaged(verdicts))
    problems.push(
      "The saved verdicts on the alarms of the gap signs could not be read, so those alarms count as not judged and no new verdict is written down. A sign that had failed before stays silent. Put watch/verdicts.json right."
    )
  if (isDamaged(failed))
    problems.push(
      "The saved list of the signs that failed their test could not be read, so a sign that had failed may send messages again. Put watch/failed-signs.json right."
    )
  const streams = { results: results.value, odds: odds.value }
  const years = watchYears(state, "gaps")
  const plans = signs ?? gapSignsOf(watchWaitsUntil, years)
  return {
    falseAlarmsAYear: state.falseAlarmsAYear,
    dividedAmong: {
      gapSigns: GAP_SIGNS.length,
      resultSigns: state.resultDetectors,
    },
    signs: gapSignStandings(value, days, plans),
    resultSigns: resultSignStandings(
      streams,
      watchYears(state, "results"),
      days,
      now
    ),
    onTrial: onTrial(falls.value, signals.value, plans, years),
    tests: signTestsTold(
      signTests(
        {
          ...{ gaps: value, falls: falls.value, streams },
          signals: signals.value,
          verdicts: verdicts.value?.verdicts ?? [],
          failed: failed.value?.failed ?? {},
        },
        now
      )
    ),
    problems,
  }
}
