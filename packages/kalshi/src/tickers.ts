/**
 * Kalshi's Bitcoin tickers and the timetable behind them. Safe in the browser.
 *
 * The time in a ticker is when the contract closes, read off a New York clock:
 *
 *   KXBTC15M-26DEC271530-30       15 minutes up or down, closing at 3:30 PM
 *   KXBTCD-26DEC2715-T50199.99    "$50,200 or above" at 3 PM
 *   KXBTC-26DEC2715-B50150        "$50,100 to 50,199.99", named after its middle
 *   KXBTC-26DEC2715-T39200        the bucket below all others; T57799.99 is the one above
 *
 * In the night the clocks go back, 1 AM happens twice: the second pass has "EST"
 * after the time. The timetable is what Kalshi was seen to do, not a promise, so
 * confirm a predicted ticker with the API before relying on it.
 */
import { fromNewYork, newYork } from "@ktrader/core"

export type HourlySeries = "KXBTCD" | "KXBTC"
export type BitcoinSeries = "KXBTC15M" | HourlySeries

export const BITCOIN_SERIES: readonly BitcoinSeries[] = [
  "KXBTC15M",
  "KXBTCD",
  "KXBTC",
]

export interface EventName {
  series: BitcoinSeries
  eventTicker: string
  closeTs: number
}

/** What the last part of a market ticker says. The 15-minute contracts do not carry their strike. */
export type StrikeName =
  | { kind: "updown" }
  /** YES above this value. */
  | { kind: "above"; floor: number }
  | { kind: "range"; middle: number }
  /** An open-ended bucket. The ticker does not say which end; only the upper one was ever seen with cents. */
  | { kind: "tail"; edge: number; end: "lower" | "upper" }

export interface MarketName extends EventName {
  ticker: string
  strike: StrikeName
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const WINDOW = 15 * MINUTE

const MONTHS = "JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC".split(" ")
const EVENT =
  /^(KXBTC15M|KXBTCD|KXBTC)-(\d\d)([A-Z]{3})(\d\d)([01]\d|2[0-3])(00|15|30|45)?(EST)?$/

/** Reads an event ticker. Null when it is not one of the three Bitcoin series, or names a time that never happens. */
export function parseEvent(eventTicker: string): EventName | null {
  const match = EVENT.exec(eventTicker)
  if (!match) return null
  const [, series, year, month = "", day, hour, minute, second] = match
  if ((series === "KXBTC15M") !== (minute !== undefined)) return null
  const closeTs = fromNewYork(
    2000 + Number(year),
    MONTHS.indexOf(month) + 1,
    Number(day),
    Number(hour),
    Number(minute ?? 0),
    second !== undefined
  )
  if (closeTs === null) return null
  // February 31 would quietly become March 3, and an unknown month last December.
  const date = newYork(closeTs)
  if (date.day !== Number(day) || MONTHS[date.month - 1] !== month) return null
  return { series: series as BitcoinSeries, eventTicker, closeTs }
}

/** Reads a market ticker. Null when it is not one of ours. */
export function parseMarket(ticker: string): MarketName | null {
  const cut = ticker.lastIndexOf("-")
  const event = parseEvent(ticker.slice(0, cut))
  if (!event) return null
  const strike = parseStrike(event, ticker.slice(cut + 1))
  return strike && { ...event, ticker, strike }
}

function parseStrike(event: EventName, text: string): StrikeName | null {
  if (event.series === "KXBTC15M")
    return text === two(newYork(event.closeTs).minute)
      ? { kind: "updown" }
      : null
  const match = /^([BT])(\d+(?:\.\d+)?)$/.exec(text)
  if (!match) return null
  const value = Number(match[2])
  if (event.series === "KXBTCD")
    return match[1] === "T" ? { kind: "above", floor: value } : null
  if (match[1] === "B") return { kind: "range", middle: value }
  const end = Number.isInteger(value) ? "lower" : "upper"
  return { kind: "tail", edge: value, end }
}

/** The event ticker for a close time, which has to be one Kalshi can use: a quarter hour, or a full hour for the hourly series. */
export function formatEvent(series: BitcoinSeries, closeTs: number): string {
  if (closeTs % (series === "KXBTC15M" ? WINDOW : HOUR) !== 0)
    throw new RangeError(`${series} has no event closing at ${closeTs}`)
  const { year, month, day, hour, minute } = newYork(closeTs)
  const date = `${two(year % 100)}${MONTHS[month - 1] ?? ""}${two(day)}`
  const time = `${two(hour)}${series === "KXBTC15M" ? two(minute) : ""}`
  const secondPass =
    fromNewYork(year, month, day, hour, minute, true) === closeTs
  return `${series}-${date}${time}${secondPass ? "EST" : ""}`
}

/** The opposite of `parseMarket`. */
export function formatMarket({
  series,
  closeTs,
  strike,
}: Pick<MarketName, "series" | "closeTs" | "strike">): string {
  const event = formatEvent(series, closeTs)
  switch (strike.kind) {
    case "updown":
      return `${event}-${two(newYork(closeTs).minute)}`
    case "above":
      return `${event}-T${strike.floor}`
    case "range":
      return `${event}-B${strike.middle}`
    case "tail":
      return `${event}-T${strike.edge}`
  }
}

const two = (value: number): string => String(value).padStart(2, "0")

export interface Window {
  ticker: string
  eventTicker: string
  openTs: number
  closeTs: number
}

/** Kalshi's weekly maintenance: on Thursdays nothing closes after 3:00 and up to 5:00 AM. */
function windowListed(closeTs: number): boolean {
  const { weekday, hour, minute } = newYork(closeTs)
  const clock = hour * 60 + minute
  return weekday !== 4 || clock <= 3 * 60 || clock > 5 * 60
}

const windowClosing = (closeTs: number): Window => ({
  ticker: formatMarket({
    series: "KXBTC15M",
    closeTs,
    strike: { kind: "updown" },
  }),
  eventTicker: formatEvent("KXBTC15M", closeTs),
  openTs: closeTs - WINDOW,
  closeTs,
})

/** The first quarter hour after `ts`. */
const quarterAfter = (ts: number): number =>
  (Math.floor(ts / WINDOW) + 1) * WINDOW

/** The 15-minute contract trading at this moment. Null during the weekly maintenance. */
export function currentWindow(now: number): Window | null {
  const closeTs = quarterAfter(now)
  return windowListed(closeTs) ? windowClosing(closeTs) : null
}

/** The next 15-minute contract to open after this moment. */
export function nextWindow(now: number): Window {
  let closeTs = quarterAfter(now) + WINDOW
  while (!windowListed(closeTs)) closeTs += WINDOW
  return windowClosing(closeTs)
}

/**
 * The 15-minute contracts worth listening to: the one trading now, the next one
 * from `lead` ms before it opens, and the last one until `tail` ms after it
 * closed. Following these is what makes the change from one to the next seamless.
 */
export function windowsAround(
  now: number,
  lead: number,
  tail: number
): Window[] {
  const windows: Window[] = []
  for (
    let closeTs = quarterAfter(now - tail);
    closeTs - WINDOW - lead <= now;
    closeTs += WINDOW
  )
    if (windowListed(closeTs)) windows.push(windowClosing(closeTs))
  return windows
}

export interface HourlyEvent {
  series: HourlySeries
  eventTicker: string
  /** How long it trades. The 5 PM event opens the day before, and on Fridays the week before. */
  length: "hour" | "day" | "week"
  openTs: number
  closeTs: number
  /** Dollars between neighbouring strikes. */
  spacing: number
}

/** The hourly events skip four closes around the weekly maintenance: Thursday 2, 3, 4 and 5 AM. */
function hourListed(closeTs: number): boolean {
  const { weekday, hour } = newYork(closeTs)
  return weekday !== 4 || hour < 2 || hour > 5
}

const SPACING = { hour: 100, day: 250, week: 500 }
const HOURS_OPEN = { hour: 1, day: 25, week: 169 }

function hourlyClosing(series: HourlySeries, closeTs: number): HourlyEvent {
  const { year, month, day, hour, weekday } = newYork(closeTs)
  const length = hour !== 17 ? "hour" : weekday === 5 ? "week" : "day"
  let openTs = closeTs - HOURS_OPEN[length] * HOUR
  // The long ones open at 4 PM on the clock, which is an hour off when the clocks change in between.
  if (length !== "hour")
    openTs =
      fromNewYork(year, month, day - (length === "week" ? 7 : 1), 16) ?? openTs
  return {
    series,
    eventTicker: formatEvent(series, closeTs),
    length,
    openTs,
    closeTs,
    spacing: SPACING[length],
  }
}

/** The next `count` events of an hourly series to close, soonest first, whether or not they are open yet. */
export function nextEvents(
  series: HourlySeries,
  now: number,
  count: number
): HourlyEvent[] {
  const events: HourlyEvent[] = []
  let closeTs = Math.floor(now / HOUR) * HOUR
  while (events.length < count) {
    closeTs += HOUR
    if (hourListed(closeTs)) events.push(hourlyClosing(series, closeTs))
  }
  return events
}

/** Every event of an hourly series trading at this moment, soonest to close first. */
export function openEvents(series: HourlySeries, now: number): HourlyEvent[] {
  // The longest events trade for a week and an hour, so the ones closing within eight days are all there can be.
  return nextEvents(series, now, 8 * 24).filter((event) => event.openTs <= now)
}
