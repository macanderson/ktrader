/** Events that follow a rule instead of a published schedule. */
import { newYork } from "@ktrader/core"

import { newYorkTime, type Plan } from "./event"

/** Bitcoin does not care, but nobody can trade these contracts. */
export const MAINTENANCE = {
  kind: "kalshi-maintenance",
  title: "Kalshi maintenance",
  source: "Kalshi",
  url: "https://docs.kalshi.com/getting_started/maintenance_and_pauses",
  impact: 2,
  topic: "exchange",
} as const

/**
 * Deribit, where most Bitcoin options trade. They expire at the same moment all year
 * round. The weekly expiry shows no effect on Bitcoin, the monthly one perhaps a small one.
 */
const OPTIONS = {
  source: "Deribit",
  url: null,
  topic: "options",
} as const
const OPTIONS_HOUR_UTC = 8

/** Bitcoin is lively after every open. The odds already know that, as they know the time of day. */
const STOCKS = {
  source: "New York Stock Exchange",
  url: "https://www.nyse.com/markets/hours-calendars",
  impact: 1,
  topic: "market",
} as const

/** Holidays on which stocks do not trade. Extend once a year. */
const CLOSED = new Set([
  "2027-01-01",
  "2027-01-18",
  "2027-02-15",
  "2027-03-26",
  "2027-05-31",
  "2027-06-18",
  "2027-07-05",
  "2027-09-06",
  "2027-11-25",
  "2027-12-24",
  "2028-01-17",
  "2028-02-21",
  "2028-04-14",
  "2028-05-29",
  "2028-06-19",
  "2028-07-04",
  "2028-09-04",
  "2028-11-23",
  "2028-12-25",
])
const CLOSES_EARLY = new Set(["2027-11-26", "2028-07-03", "2028-11-24"])

const DAY = 24 * 60 * 60_000
const THURSDAY = 4
const FRIDAY = 5

/** From the start of today in New York until so many days later. */
export function fixedPlans(now: number, days: number): Plan[] {
  const { year, month, day } = newYork(now)
  const today = Date.UTC(year, month - 1, day)
  return Array.from({ length: days + 1 }, (_, ahead) =>
    plansFor(new Date(today + ahead * DAY))
  ).flat()
}

/** `date` is midnight UTC and stands for the New York day of the same name. */
function plansFor(date: Date): Plan[] {
  const day = date.toISOString().slice(0, 10)
  const weekday = date.getUTCDay()
  const plans: Plan[] = []
  if (weekday === THURSDAY)
    plans.push({
      ...MAINTENANCE,
      ts: newYorkTime(day, "03:00"),
      minutes: 120,
    })
  if (weekday === FRIDAY) {
    const nextWeek = new Date(date.getTime() + 7 * DAY)
    const isLast = nextWeek.getUTCMonth() !== date.getUTCMonth()
    plans.push({
      ...OPTIONS,
      kind: "options-expiry",
      title: isLast ? "Monthly options expire" : "Weekly options expire",
      ts: date.getTime() + OPTIONS_HOUR_UTC * 60 * 60_000,
      impact: isLast ? 2 : 1,
    })
  }
  if (weekday >= 1 && weekday <= FRIDAY && !CLOSED.has(day))
    plans.push(
      {
        ...STOCKS,
        kind: "stocks-open",
        title: "US stock market opens",
        ts: newYorkTime(day, "09:30"),
      },
      {
        ...STOCKS,
        kind: "stocks-close",
        title: "US stock market closes",
        ts: newYorkTime(day, CLOSES_EARLY.has(day) ? "13:00" : "16:00"),
      }
    )
  return plans
}
