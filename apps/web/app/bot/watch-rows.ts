/** The signs of the watch as rows of one table on the Bot page. Every number is `watch_read`'s. */
import { WATCH_UNREAD_DAYS } from "@ktrader/core/watch/gap-day"
import type {
  GapSignStanding,
  WatchStanding,
} from "@ktrader/live/gap-sign-standing"
import type { ResultSignStanding } from "@ktrader/live/result-sign-standing"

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

/**
 * The signs that read the markets in the order of their contracts, and those that read the
 * bot: the ones that rang first, because a sign starts again at zero then, and after them
 * the nearest to an alarm.
 */
export const watchRows = ({
  signs,
  resultSigns,
}: Pick<WatchStanding, "signs" | "resultSigns">): {
  markets: WatchRow[]
  bot: WatchRow[]
} => ({
  markets: signs.map(gapRow),
  bot: resultSigns
    .map(resultRow)
    .sort(
      (a, b) =>
        Number(b.rang !== null) - Number(a.rang !== null) ||
        (b.wayToAlarm ?? -1) - (a.wayToAlarm ?? -1)
    ),
})

/** The owner's number: "1 false alarm a year", "1 false alarm in 2 years". */
export const falseAlarmWords = (aYear: number): string =>
  aYear < 1
    ? `1 false alarm in ${many(Math.round(1 / aYear), "year")}`
    : `${many(aYear, "false alarm")} a year`
