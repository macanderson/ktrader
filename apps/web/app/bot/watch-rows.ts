/** The signs of the watch as rows of one table on the Bot page. Every number is `watch_read`'s. */
import { WATCH_UNREAD_DAYS } from "@ktrader/core/watch/gap-day"
import type {
  GapSignStanding,
  WatchStanding,
} from "@ktrader/live/gap-sign-standing"
import type { ResultSignStanding } from "@ktrader/live/result-sign-standing"
import type {
  FallSignStanding,
  SignalDaysStanding,
} from "@ktrader/live/trial-sign-standing"

import { utcDate } from "@/lib/records"

export interface WatchRow {
  key: string
  /** What the sign reads. */
  name: string
  /** Of which contracts, and of which strategy. */
  about: string
  state: string
  inDoubt: boolean
  /** From 0 to 1. Null while no round or day has scored. */
  wayToAlarm: number | null
  /** About how long a lost edge takes to show. Null when nobody can say. */
  toSee: string | null
  /** What went in, and what could not be used. */
  counted: string
  refused: string | null
  /** When it rang last, and how often ever. Null for one that never rang. */
  rang: string | null
}

const RESULT_NAMES: Readonly<Record<ResultSignStanding["sign"], string>> = {
  results: "Results",
  odds: "Our odds",
}
export const GAP_NAME = "Gap to the price"
export const FALL_NAME = "Fall of the gap"
export const SIGNALS_NAME = "Signals a day"
/** In place of its state: what the sign has on its way still shows, and tells nobody anything. */
export const FAILED = "Failed its test"

const many = (n: number, one: string): string =>
  `${n.toLocaleString("en-US")} ${one}${n === 1 ? "" : "s"}`
const refusedWords = (n: number): string | null =>
  n === 0 ? null : `${n.toLocaleString("en-US")} not usable`

function rangWords(when: readonly string[], alarms: number): string | null {
  const last = when.at(-1)
  if (last === undefined) return null
  const day = utcDate(Date.parse(last))
  return alarms > 1 ? `Rang ${alarms} times, last ${day}` : `Rang ${day}`
}

function gapState({
  stage,
  pastFilled,
  unreadDays,
  inDoubt,
}: GapSignStanding): string {
  if (stage === "not_begun") return "Not begun"
  const state = pastFilled
    ? `Learning, ${pastFilled.days} of ${pastFilled.of} days`
    : inDoubt
      ? "In doubt"
      : null
  if (unreadDays < WATCH_UNREAD_DAYS) return state ?? "Watching"
  const days = many(unreadDays, "day")
  return state ? `${state}, no data for ${days}` : `No data for ${days}`
}

/** The row of a sign that two false alarms have silenced. */
const silenced = (row: WatchRow): WatchRow => ({
  ...row,
  state: FAILED,
  inDoubt: false,
})

const gapRow = (sign: GapSignStanding): WatchRow => ({
  key: sign.series,
  name: GAP_NAME,
  about: sign.contracts,
  state: gapState(sign),
  inDoubt: sign.inDoubt,
  wayToAlarm: sign.stage === "watching" ? sign.wayToAlarm : null,
  toSee: null,
  counted: many(sign.daysCounted, "day"),
  refused: refusedWords(sign.daysRefused),
  rang: rangWords(sign.rangOn, sign.alarms),
})

/** Two figures, because it is an estimate. */
const rounded = (n: number, one: string): string =>
  many(Number(Math.ceil(n).toPrecision(2)), one)

/** In days as well, once the strategy's pace is known: nobody knows how long a round of it takes. */
const toSeeWords = ({
  roundsToSee,
  daysToSee,
}: ResultSignStanding): string | null =>
  roundsToSee === null
    ? null
    : `about ${rounded(roundsToSee, "round")}${daysToSee === null ? "" : `, ${rounded(daysToSee, "day")}`}`

const resultRow = (sign: ResultSignStanding): WatchRow => ({
  key: `${sign.sign} ${sign.stream}`,
  name: RESULT_NAMES[sign.sign],
  about: `${sign.strategy}, ${sign.contracts}`,
  state:
    sign.stage === "waits"
      ? "Not begun"
      : sign.inDoubt
        ? "In doubt"
        : "Watching",
  inDoubt: sign.inDoubt,
  wayToAlarm:
    sign.stage === "waits" || sign.roundsCounted === 0 ? null : sign.wayToAlarm,
  toSee: toSeeWords(sign),
  counted: many(sign.roundsCounted, "round"),
  refused: refusedWords(sign.roundsRefused),
  rang: rangWords(sign.rangAt, sign.alarms),
})

const FALL_STAGES: Readonly<Record<FallSignStanding["stage"], string>> = {
  not_begun: "Not begun",
  watching: "Watching",
  blind: "Silent after an alarm",
}

const fallRow = (sign: FallSignStanding): WatchRow => ({
  key: `fall ${sign.series}`,
  name: FALL_NAME,
  about: sign.contracts,
  state: FALL_STAGES[sign.stage],
  inDoubt: false,
  wayToAlarm: sign.wayToAlarm,
  toSee: null,
  counted: many(sign.daysCounted, "day"),
  refused: refusedWords(sign.daysRefused),
  rang: rangWords(sign.rangOn, sign.rangOn.length),
})

const signalsRow = (sign: SignalDaysStanding): WatchRow => ({
  key: `signals ${sign.stream}`,
  name: SIGNALS_NAME,
  about: `${sign.strategy}, ${sign.contracts}`,
  state: sign.pastFilled
    ? `Learning, ${sign.pastFilled.days} of ${sign.pastFilled.of} days`
    : sign.inDoubt
      ? "In doubt"
      : "Watching",
  inDoubt: sign.inDoubt,
  wayToAlarm: sign.wayToAlarm,
  toSee: null,
  counted: many(sign.daysCounted, "day"),
  refused: refusedWords(sign.daysRefused),
  rang: rangWords(sign.rangOn, sign.rangOn.length),
})

/**
 * The signs that read the markets in the order of their contracts, and those that read the
 * bot: the ones that rang first, because a sign starts again at zero then, and after them
 * the nearest to an alarm. Those on trial stand by themselves, until the sign on the fall of
 * the gap takes the place of a gap sign that failed.
 */
export function watchRows({
  signs,
  resultSigns,
  onTrial,
  tests,
}: Pick<WatchStanding, "signs" | "resultSigns" | "onTrial" | "tests">): {
  markets: WatchRow[]
  bot: WatchRow[]
  trial: WatchRow[]
} {
  const told = <T>(
    list: readonly T[],
    rowOf: (sign: T) => WatchRow,
    hasFailed: (sign: T) => boolean
  ): WatchRow[] =>
    list.map((sign) => (hasFailed(sign) ? silenced(rowOf(sign)) : rowOf(sign)))
  const falls = told(onTrial.fallSigns, fallRow, () => tests.fall.failed)
  const fallCounts = tests.gap.failed && !tests.fall.failed
  return {
    markets: [
      ...told(signs, gapRow, () => tests.gap.failed),
      ...(fallCounts ? falls : []),
    ],
    bot: told(resultSigns, resultRow, ({ sign }) => tests[sign].failed).sort(
      (a, b) =>
        Number(b.rang !== null) - Number(a.rang !== null) ||
        (b.wayToAlarm ?? -1) - (a.wayToAlarm ?? -1)
    ),
    trial: [
      ...(fallCounts ? [] : falls),
      ...told(onTrial.signalDays, signalsRow, () => tests.signals.failed),
    ],
  }
}

/** The owner's number: "1 false alarm a year", "1 false alarm in 2 years". */
export const falseAlarmWords = (aYear: number): string =>
  aYear < 1
    ? `1 false alarm in ${many(Math.round(1 / aYear), "year")}`
    : `${many(aYear, "false alarm")} a year`
