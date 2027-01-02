/**
 * The variables of the clock: where a contract is in its own time, and what time it is in New York, in the week and for
 * the stock exchange there. The clock is never late, so its age is 0.
 *
 * They are numbers of a contract from its open to its close (`whileOpen`), and are made when the age of the facts is
 * stated.
 */
import { newYork, newYorkDay } from "../time"
import { isTrading } from "../trading-hours"
import type { Stretch, Timetable } from "../trading-hours"
import { whileOpen } from "./contract-variables"
import type { MarketFacts } from "./events"
import type { Variable } from "./registry"
import type { VariableSettings } from "./settings"

const SECOND = 1_000
const HOUR = 3_600_000

/**
 * When people trade where, in hours UTC. A convention and nobody's rule: they overlap, and summer time is left out. The
 * hour of the day says more, this says it in one number.
 */
export const SESSIONS = {
  asia: [0, 8],
  europe: [7, 16],
  us: [13, 21],
} as const

const flag = (is: boolean): number => (is ? 1 : 0)

const minutesOf = (stretches: readonly Stretch[]): number =>
  stretches.reduce((sum, [from, to]) => sum + to - from, 0)

/** How the day of New York that `ts` is in differs from its weekday. */
function dayOfStocks(
  { week, days }: Timetable,
  ts: number
): "holiday" | "short" | "usual" {
  const own = days[newYorkDay(ts)]
  const usual = minutesOf(week[newYork(ts).weekday] ?? [])
  if (own === undefined || minutesOf(own) >= usual) return "usual"
  return own.length === 0 ? "holiday" : "short"
}

/** 0 on the last day of a month. */
function daysToMonthEnd(ts: number): number {
  const { year, month, day } = newYork(ts)
  return new Date(Date.UTC(year, month, 0)).getUTCDate() - day
}

export function clockOf({
  ageSeconds,
  stockHours,
}: VariableSettings): Variable[] {
  const age = ageSeconds.facts
  if (age === undefined) return []

  const clock = (
    name: string,
    rawUnit: string,
    meaning: string,
    read: (now: number, facts: MarketFacts) => number
  ): Variable => ({
    name,
    version: 1,
    of: "market",
    inputs: { facts: age, clock: 0 },
    rawUnit,
    unit: "itself",
    meaning: `${meaning} Null outside the contract's own time.`,
    raw(view) {
      const facts = whileOpen(view, age)
      return facts && read(view.now(), facts)
    },
  })

  return [
    clock(
      "seconds_since_open",
      "seconds",
      "How long the contract has been open.",
      (now, { openTs }) => (now - openTs) / SECOND
    ),
    clock(
      "seconds_to_close",
      "seconds",
      "How long it stays open.",
      (now, { closeTs }) => (closeTs - now) / SECOND
    ),
    clock(
      "minute_of_window",
      "minutes",
      "How many whole minutes the contract has been open: 0 in the first.",
      (now, { openTs }) => Math.floor((now - openTs) / (60 * SECOND))
    ),
    clock(
      "second_of_minute",
      "seconds",
      "How many seconds of the running minute are over, 0 to 59: how old the newest whole minute is.",
      (now) => Math.floor(now / SECOND) % 60
    ),
    clock(
      "new_york_hour",
      "hours",
      "The hour of the day in New York, 0 to 23.",
      (now) => newYork(now).hour
    ),
    clock(
      "weekday",
      "days",
      "The day of the week in New York: 0 is Sunday, 6 is Saturday.",
      (now) => newYork(now).weekday
    ),
    clock(
      "is_weekend",
      "1 or 0",
      "1 on a Saturday or Sunday in New York, otherwise 0.",
      (now) => flag(newYork(now).weekday % 6 === 0)
    ),
    clock(
      "days_to_month_end",
      "days",
      "How many days the month has left in New York: 0 on its last day.",
      daysToMonthEnd
    ),
    ...Object.entries(SESSIONS).map(([place, [from, to]]) =>
      clock(
        `is_${place}_session`,
        "1 or 0",
        `1 from ${from}:00 to ${to}:00 UTC, otherwise 0. A convention: the sessions overlap.`,
        (now) => {
          const hour = Math.floor(now / HOUR) % 24
          return flag(hour >= from && hour < to)
        }
      )
    ),
    ...(stockHours
      ? [
          clock(
            "is_us_stocks_open",
            "1 or 0",
            "1 while US stocks trade, by the timetable of the settings, otherwise 0.",
            (now) => flag(isTrading(stockHours, now))
          ),
          clock(
            "is_us_stock_holiday",
            "1 or 0",
            "1 on a weekday in New York on which US stocks do not trade, otherwise 0.",
            (now) => flag(dayOfStocks(stockHours, now) === "holiday")
          ),
          clock(
            "is_us_stock_short_day",
            "1 or 0",
            "1 on a day in New York on which US stocks trade for a shorter time than usual, otherwise 0.",
            (now) => flag(dayOfStocks(stockHours, now) === "short")
          ),
        ]
      : []),
  ]
}
