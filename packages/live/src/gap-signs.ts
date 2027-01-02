/**
 * The gap signs of the watch: which series have one, how each is set, and the document
 * that keeps them between two days. `jobs/watch.ts` feeds them.
 *
 * A gap sign reads the finished markets of one series day by day. It rings when the
 * gaps between our own odds and Kalshi's price spread less than on the days of the
 * same kind before (`@ktrader/core/watch/gap-sign`). It needs no result, so it can
 * show a lost edge before the money does. It tells and stops nothing.
 *
 * Every number of a sign was written down before the sign read its first real day,
 * with the test that it has to pass: the private plan of the watch
 * (macanderson/ktrader-data, `notes/shepherd/PLAN.md`, section 16). `docs/shepherd.md`,
 * section 2, says why that order. No number here may follow what a sign has seen
 * since. Another idea is another sign, with a name of its own in the document.
 *
 * "watch/gap-signs.json" follows from the saved days of the datasets. If it is lost or
 * damaged, the job reads those days again from the first one and comes to the same
 * signs: what a sign reads of a saved day never changes (`jobs/history.ts`). No bot
 * reads the document.
 *
 * This file also says with which series the whole watch waits, and until when
 * (`WATCH_WAITS`, `watchWaitsUntil`). The signs begin by it (`gapSignsOf`). From when on
 * a series counts for a candidate rule is another question with another answer:
 * `COUNTS_FROM` in candidate-door.ts.
 */
import type { MarketBars } from "@ktrader/core"
import type { Numbers } from "@ktrader/core/pricing/nightly"
import { daySignLine, daySignRunLength } from "@ktrader/core/watch/day-sign"
import type { DaySign } from "@ktrader/core/watch/day-sign"
import { isInDoubt } from "@ktrader/core/watch/e-detector"
import type { EDetector } from "@ktrader/core/watch/e-detector"
import { watchChoiceOf, yearsForEach } from "@ktrader/core/watch/false-alarms"
import { gapDaysOf, hasGapDayReading } from "@ktrader/core/watch/gap-day"
import type {
  GapDay,
  GapDayCuts,
  GapDayKind,
} from "@ktrader/core/watch/gap-day"
import { addGapDay, startGapSign } from "@ktrader/core/watch/gap-sign"
import type {
  GapSign,
  GapSignOutcome,
  GapSignRule,
} from "@ktrader/core/watch/gap-sign"
import type { DocumentStore, JsonDocument } from "@ktrader/db"
import { jsonDocument } from "@ktrader/db"
import {
  type Check,
  isAmount,
  isBoolean,
  isCount,
  isInteger,
  isNumber,
  isOdds,
  isText,
  listOf,
  oneOf,
  orMissing,
  orNull,
  recordOf,
  shape,
} from "@ktrader/db/check"
import { BITCOIN_15M, UPDOWN_SERIES } from "@ktrader/kalshi/coins"

import { isClosedDay } from "./bars"
import { leanFactorOf } from "./gap-sign-lean"

/**
 * Whose odds the signs read: the coin's fixed numbers. A sign keeps them from its first
 * day to its last, and the odds of the nightly numbers are another series
 * (`@ktrader/core/watch/gap-day`).
 */
const NUMBERS: Numbers = undefined

/**
 * The first UTC day that a sign may score. The days before it only fill its past and
 * fix its kinds of day. A sign scores from this day on once 56 days with a reading
 * have filled its past (`fillDays`): where fewer are saved before it, the days from it
 * on go on filling, and the first day after them scores (`addGapDay`).
 */
export const FIRST_DAY = Date.UTC(2026, 11, 30)

/**
 * By series: the series that the watch waits with, each with the moment at which the
 * wait ends, in epoch milliseconds of a midnight UTC like `FIRST_DAY`. Null while that
 * day is not known: the wait then lasts, however late it is.
 *
 * Every sign asks `watchWaitsUntil` first and reads no market of a series from before
 * the end of its wait.
 *
 * Bitcoin's 15-minute weeks from 6 December 2026 belong to one test of the strategy,
 * which is due on 17 January 2027 (`jobs/seal.ts`), and nothing that the watch shows is
 * to move a rule before that test has run. No date can end this wait by itself: a gap
 * sign fills its past with the 56 days before its first day, and the job reads those as
 * soon as a day stands here (`jobs/watch.ts`), also when that day is still to come. They
 * are the weeks of the test. So write the day after the test when it has run, and never
 * take the row out. From then on the signs that read the bots also take the rounds since
 * that day, which they have passed (`ResultSignsRecord.waits` in result-signs.ts).
 * gap-signs.test.ts refuses a day before 18 January 2027.
 */
const WATCH_WAITS: Readonly<Record<string, number | null>> = {
  [BITCOIN_15M.series]: null,
}

/**
 * Until when the watch waits with a series, in epoch milliseconds: null while the end
 * of the wait is not known, and 0 for a series that it never waited with.
 */
export const watchWaitsUntil = (series: string): number | null =>
  Object.hasOwn(WATCH_WAITS, series) ? (WATCH_WAITS[series] ?? null) : 0

/**
 * By `Coin.id`, for the coin's series of 15-minute contracts: the number that stands
 * for the series (`DaySignRule.seed`).
 */
const SEEDS: Readonly<Record<string, number>> = {
  BTC: 1,
  ETH: 2,
  SOL: 3,
  XRP: 4,
}
const MINUTES = 15
const DAY = 86_400_000

/**
 * Once in so many years each gap sign may ring by mistake while the owner has chosen
 * nothing. With another number the job says how many years it is (`jobs/watch.ts`).
 */
const USUAL_YEARS = yearsForEach(
  watchChoiceOf({}),
  "gaps",
  Object.keys(SEEDS).length
)

/** One series with a gap sign. */
export interface GapSignPlan {
  /** Kalshi's name of the series. */
  series: string
  /** The id of the series' dataset: where its saved days are, and the name of its sign in the document. */
  dataset: string
  /** `Coin.id` of the coin it is about. */
  coin: string
  rule: GapSignRule
}

/**
 * How every gap sign is set: a day against the 56 days before it, among those of its
 * kind, and it rings when the spread falls. The 56 days with a reading before the
 * first day fill the past.
 */
const ruleOf = (
  coin: string,
  seed: number,
  firstPlace: number | null,
  years: number
): GapSignRule => ({
  sign: {
    windowDays: 56,
    gapDays: 0,
    leastSame: 10,
    fillDays: 56,
    step: 0.001,
    side: "down",
    runLength: daySignRunLength(years, 1),
    leanFactor: leanFactorOf(coin, years),
    seed,
  },
  leastGaps: 20,
  firstPlace,
})

/**
 * Every series with a gap sign, in the order of `UPDOWN_SERIES`. A sign scores from
 * `FIRST_DAY` on, or from the first whole UTC day after the watch has stopped waiting
 * with its series, whichever is later. While that wait has no end, the sign has not
 * begun (`GapSignRule.firstPlace` is null) and the job reads no day of the series.
 *
 * @param waitsUntil Until when the watch waits with a series: `watchWaitsUntil`.
 * @param years Once in so many years each of them may ring by mistake: the sign's part of
 *   the owner's one number for all signs of the watch (`yearsForEach`).
 */
export const gapSignsOf = (
  waitsUntil: (series: string) => number | null = watchWaitsUntil,
  years: number = USUAL_YEARS
): GapSignPlan[] =>
  UPDOWN_SERIES.flatMap(({ coin, minutes, dataset, series }) => {
    const seed =
      minutes === MINUTES && Object.hasOwn(SEEDS, coin.id)
        ? SEEDS[coin.id]
        : undefined
    if (seed === undefined) return []
    const until = waitsUntil(series)
    const firstPlace =
      until === null ? null : Math.max(FIRST_DAY / DAY, Math.ceil(until / DAY))
    const rule = ruleOf(coin.id, seed, firstPlace, years)
    return [{ series, dataset, coin: coin.id, rule }]
  })

/** The gap signs that run, for whoever asks nothing about how often they ring. */
export const GAP_SIGNS: readonly GapSignPlan[] = gapSignsOf()

/** What `addGapDay` answers for a day that it took. */
export type GapSignTaken = Exclude<
  GapSignOutcome,
  "bad_rule" | "not_begun" | "bad_place" | "not_after_last"
>

/** One day as a sign took it: what the day measured, and what the sign made of it. */
export interface GapSignLine {
  /** The UTC day, in days since 1970. */
  place: number
  /** Markets of the day that gave at least one gap. */
  markets: number
  gaps: number
  /** How far the gaps spread. Null with fewer than two gaps. */
  spread: number | null
  /** The mean expected move of the day's markets. Null when none had one. */
  move: number | null
  /** Null for a day without a reading, and before the kinds of day are fixed. */
  kind: GapDayKind | null
  outcome: GapSignTaken
  /** The share of the days of its kind in the window that spread further. Null when the day gave no evidence. */
  high: number | null
  /** The level of the sign after the day. On the day of an alarm, the level that rang. */
  level: number
  /** How far that level is on its way to the alarm, from 0 to 1. */
  share: number
  alarm: boolean
}

/** The newest days of a sign that the document keeps for the page. */
export const LINES_KEPT = 120
/** The newest alarms of a sign that the document keeps. `GapSign.sign.alarms` counts all. */
export const ALARMS_KEPT = 100

export interface SavedGapSign {
  /** What `addGapDay` keeps between two days. */
  state: GapSign
  /** The newest days that the sign took, oldest first. */
  lines: GapSignLine[]
  /** The UTC days on which it rang, in days since 1970, oldest first. */
  alarms: number[]
  /** The UTC days on which it got into doubt. Left out before the first one. */
  doubts?: number[]
}

/** "watch/gap-signs.json" */
export interface GapSignsRecord {
  /** By `GapSignPlan.dataset`. */
  signs: Record<string, SavedGapSign>
}

const isGapDay = shape<GapDay>({
  markets: isCount,
  gaps: isCount,
  spread: orNull(isAmount),
  move: orNull(isAmount),
})
const isCuts: Check<GapDayCuts> = (value): value is GapDayCuts =>
  Array.isArray(value) && value.length === 2 && value.every(isAmount)
const isKind = oneOf<GapDayKind>({ quiet: true, middle: true, wild: true })

/** For every document that keeps a detector. */
export const isDetector = shape<EDetector>({
  levels: listOf(isAmount),
  seen: isCount,
  refused: isCount,
})

/** For every document that keeps a day sign. */
export const isDaySign = shape<DaySign>({
  past: listOf(shape({ place: isInteger, value: isAmount, kind: isText })),
  lastPlace: orNull(isInteger),
  readings: isCount,
  detector: isDetector,
  counted: isCount,
  refused: isCount,
  alarms: isCount,
  lastAlarmPlace: orNull(isInteger),
})

const isState = shape<GapSign>({
  fill: listOf(shape({ place: isInteger, day: isGapDay })),
  cuts: orNull(isCuts),
  sign: isDaySign,
  lastPlace: orNull(isInteger),
})

const isLine = shape<GapSignLine>({
  place: isInteger,
  markets: isCount,
  gaps: isCount,
  spread: orNull(isNumber),
  move: orNull(isNumber),
  kind: orNull(isKind),
  outcome: oneOf<GapSignTaken>({
    before_first: true,
    filling: true,
    no_reading: true,
    closed: true,
    too_few_same: true,
    counted: true,
  }),
  high: orNull(isOdds),
  level: isAmount,
  share: isOdds,
  alarm: isBoolean,
})

const isRecord = shape<GapSignsRecord>({
  signs: recordOf(
    shape<SavedGapSign>({
      state: isState,
      lines: listOf(isLine),
      alarms: listOf(isInteger),
      doubts: orMissing(listOf(isInteger)),
    })
  ),
})

export const gapSignsDocument: JsonDocument<GapSignsRecord> = jsonDocument(
  "watch/gap-signs.json",
  (saved) => (isRecord(saved) ? saved : null)
)

/**
 * Every sign as it stands. Null while no day was taken, and when the document is damaged.
 * Its numbers are worked out from Kalshi's prices: they are the owner's, and go to a
 * customer only as the source rights allow (`rightsProblem` in
 * `packages/core/src/platform/rights.ts`).
 */
export const readGapSigns = async (
  store: DocumentStore
): Promise<GapSignsRecord | null> => (await gapSignsDocument.load(store)).value

/**
 * How many of a sign's newest days in a row had no reading: too few of the day's markets
 * carry our odds, or it had no market. Such a sign is silent whatever happens, so
 * `jobs/health.ts` names it. A day with a reading and too few days of its kind is not
 * counted: it joins the window, so that passes by itself after `leastSame` such days.
 * Nor is a day on which the price of the series is not made (outcome `closed`): there was
 * nothing to read, and the sign goes on with the next open day.
 * Counted among the days that the document keeps (`LINES_KEPT`).
 */
export function gapSignUnreadDays(
  { rule }: GapSignPlan,
  { lines }: SavedGapSign
): number {
  const lastRead = lines.findLastIndex((line) =>
    hasGapDayReading(line, rule.leastGaps)
  )
  return lines.slice(lastRead + 1).filter(({ outcome }) => outcome !== "closed")
    .length
}

/** A sign that has taken no day. */
export const startSavedGapSign = (): SavedGapSign => ({
  state: startGapSign(),
  lines: [],
  alarms: [],
})

/** A measure as a document can hold it: JSON has no word for a number without an end. */
const kept = (value: number | null): number | null =>
  value !== null && Number.isFinite(value) ? value : null

/**
 * A sign after one more UTC day.
 *
 * @param place The day, in days since 1970. It has to be after the last day that the sign took.
 * @param markets The saved markets of the series for that day. One that opened on another day is left out.
 * @returns Null when the sign did not take the day: its rule cannot be used, it has
 *   not begun, or the day is not after its last one. Nothing has changed then.
 */
export function takeGapDay(
  { series, rule }: GapSignPlan,
  saved: SavedGapSign,
  place: number,
  markets: readonly MarketBars[]
): SavedGapSign | null {
  const [measured] = gapDaysOf(markets, NUMBERS, place, place)
  if (!measured) return null
  const { state, outcome, kind, high, level, share, alarm } = addGapDay(
    rule,
    saved.state,
    place,
    measured.day,
    (day) => isClosedDay(series, (day + 1) * DAY)
  )
  if (
    outcome === "bad_rule" ||
    outcome === "not_begun" ||
    outcome === "bad_place" ||
    outcome === "not_after_last"
  )
    return null
  const { markets: read, gaps, spread, move } = measured.day
  const line: GapSignLine = {
    place,
    markets: read,
    gaps,
    spread: kept(spread),
    move: kept(move),
    kind,
    outcome,
    high,
    level,
    share,
    alarm,
  }
  const alarmLine = daySignLine(rule.sign)
  // After an alarm the detector stands at zero, so a day that rang is no doubt as well.
  const isDoubt =
    isInDoubt(state.sign.detector, alarmLine) &&
    !isInDoubt(saved.state.sign.detector, alarmLine)
  return {
    state,
    lines: [...saved.lines, line].slice(-LINES_KEPT),
    alarms: alarm ? [...saved.alarms, place].slice(-ALARMS_KEPT) : saved.alarms,
    ...(isDoubt || saved.doubts
      ? {
          doubts: [...(saved.doubts ?? []), ...(isDoubt ? [place] : [])].slice(
            -ALARMS_KEPT
          ),
        }
      : {}),
  }
}
