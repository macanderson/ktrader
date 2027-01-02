/**
 * Kalshi's crypto tickers and the timetable behind them. Safe in the browser.
 *
 * The time in a ticker is when the contract closes, read off a New York clock:
 *
 *   KXBTC15M-26DEC271530-30       15 minutes up or down, closing at 3:30 PM
 *   KXETH15M-26DEC271530-30       the same for another coin: see `UPDOWN_SERIES`
 *   KXEURUSD15M-26DEC021245-30    a currency, closing at 12:45 PM: all of them end in
 *                                 "-30" (`tickerEnd` in `series-rows.ts`)
 *   KXBTCD-26DEC2715-T50199.99    "$50,200 or above" at 3 PM
 *   KXBTC-26DEC2715-B50150        "$50,100 to 50,199.99", named after its middle
 *   KXBTC-26DEC2715-T39200        the bucket below all others; T57799.99 is the one above
 *
 * Kalshi's hourly S&P 500 has an H before the hour: KXINXU-26DEC31H1600-T6899.9999. Only
 * `closeOf` reads that.
 *
 * In the night the clocks go back, 1 AM happens twice: the second pass has "EST"
 * after the time. The timetable is what Kalshi was seen to do, not a promise, so
 * confirm a predicted ticker with the API before relying on it.
 */
import { fromNewYork, newYork } from "@ktrader/core"
import type { StrikeEdges } from "@ktrader/core/records/position-marks"
import { nextTradingTs, tradesThrough } from "@ktrader/core/trading-hours"

import { BITCOIN_15M, heardOf, PACKAGE_SERIES, UPDOWN_SERIES } from "./coins"
import type { UpDownSeries } from "./coins"

/** Bitcoin's hourly ladders. No other coin's are followed. */
export type HourlySeries = "KXBTCD" | "KXBTC"
export type BitcoinSeries = "KXBTC15M" | HourlySeries

/** Whether a series is one of Bitcoin's hourly ladders. */
export const isHourly = (series: string): series is HourlySeries =>
  series === "KXBTCD" || series === "KXBTC"

export const BITCOIN_SERIES: readonly BitcoinSeries[] = [
  "KXBTC15M",
  "KXBTCD",
  "KXBTC",
]

/** Every series whose tickers are read here: Bitcoin's three, then the other up-or-down series that a bot can follow. */
export const SERIES: readonly string[] = [
  ...new Set([
    ...BITCOIN_SERIES,
    ...[...UPDOWN_SERIES, ...PACKAGE_SERIES].map(({ series }) => series),
  ]),
]

export interface EventName {
  /** One of `SERIES`. */
  series: string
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

const MONTHS = "JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC".split(" ")
const EVENT =
  /^([A-Z0-9]+)-(\d\d)([A-Z]{3})(\d\d)(H)?([01]\d|2[0-3])([0-5]\d)?(EST)?$/
const FOLLOWED: ReadonlySet<string> = new Set(SERIES)

/** How far apart the closes of a series are: the length of a window, or an hour. */
const stepOf = (series: string): number =>
  (heardOf(series)?.minutes ?? 60) * MINUTE

/** What an event ticker says by itself, whatever its series. Null when it names a time that never happens. */
function readEvent(
  eventTicker: string
): (EventName & { saysMinute: boolean; hasH: boolean }) | null {
  const match = EVENT.exec(eventTicker)
  if (!match) return null
  const [, series = "", year, month = "", day, h, hour, minute, second] = match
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
  return {
    ...{ series, eventTicker, closeTs },
    ...{ saysMinute: minute !== undefined, hasH: h !== undefined },
  }
}

/** Reads an event ticker. Null when it is not of a series in `SERIES`, or names a time that nothing closes at. */
export function parseEvent(eventTicker: string): EventName | null {
  const event = readEvent(eventTicker)
  if (!event || event.hasH || !FOLLOWED.has(event.series)) return null
  const { series, closeTs, saysMinute } = event
  // Only the up-or-down contracts say the minute. The hourly ones close on the hour.
  if ((heardOf(series) !== null) !== saysMinute) return null
  if (closeTs % stepOf(series) !== 0) return null
  return { series, eventTicker, closeTs }
}

/**
 * When a market or an event closes, read off its ticker. For every series that
 * carries Kalshi's usual date, also one that is not followed here: whoever has
 * an order there still has to know when it is over. Null when the ticker does
 * not say.
 */
export function closeOf(ticker: string): number | null {
  const event = ticker.slice(0, ticker.lastIndexOf("-"))
  return (readEvent(event) ?? readEvent(ticker))?.closeTs ?? null
}

/** Reads a market ticker. Null when it is not one of ours. */
export function parseMarket(ticker: string): MarketName | null {
  const cut = ticker.lastIndexOf("-")
  const event = parseEvent(ticker.slice(0, cut))
  if (!event) return null
  const strike = parseStrike(event, ticker.slice(cut + 1))
  return strike && { ...event, ticker, strike }
}

/**
 * The strike that a ticker says by itself: the level of an hourly contract, which pays
 * only above it. Null for every other one. An up-or-down contract has its price to beat
 * from Kalshi alone, and a bucket is named after its middle, which is no edge.
 */
export function strikeInTicker(ticker: string): StrikeEdges | null {
  const strike = parseMarket(ticker)?.strike
  return strike?.kind === "above"
    ? { floor: strike.floor, cap: null, floorInclusive: false }
    : null
}

/** The last part of an up-or-down contract's ticker. */
const endOf = (series: string, closeTs: number): string =>
  heardOf(series)?.tickerEnd ?? two(newYork(closeTs).minute)

function parseStrike(event: EventName, text: string): StrikeName | null {
  const upDown = heardOf(event.series)
  if (upDown) {
    // An end that is the same for every window says nothing, so another one is no contradiction.
    const isEnd =
      upDown.tickerEnd === undefined
        ? text === endOf(event.series, event.closeTs)
        : /^\d\d$/.test(text)
    return isEnd ? { kind: "updown" } : null
  }
  const match = /^([BT])(\d+(?:\.\d+)?)$/.exec(text)
  if (!match) return null
  const value = Number(match[2])
  if (event.series === "KXBTCD")
    return match[1] === "T" ? { kind: "above", floor: value } : null
  if (match[1] === "B") return { kind: "range", middle: value }
  const end = Number.isInteger(value) ? "lower" : "upper"
  return { kind: "tail", edge: value, end }
}

/**
 * The event ticker for a close time, which has to be one Kalshi can use: a
 * multiple of the window's length for an up-or-down series, and a full hour for
 * any other. Any hourly series will do, also one whose contracts are not
 * followed: the series that draws a coin's index, for its chart.
 */
export function formatEvent(series: string, closeTs: number): string {
  if (closeTs % stepOf(series) !== 0)
    throw new RangeError(`${series} has no event closing at ${closeTs}`)
  const { year, month, day, hour, minute } = newYork(closeTs)
  const date = `${two(year % 100)}${MONTHS[month - 1] ?? ""}${two(day)}`
  const time = `${two(hour)}${heardOf(series) ? two(minute) : ""}`
  const secondPass =
    fromNewYork(year, month, day, hour, minute, true) === closeTs
  return `${series}-${date}${time}${secondPass ? "EST" : ""}`
}

/** The opposite of `parseMarket`: the name that Kalshi gives the market. */
export function formatMarket({
  series,
  closeTs,
  strike,
}: Pick<MarketName, "series" | "closeTs" | "strike">): string {
  const event = formatEvent(series, closeTs)
  switch (strike.kind) {
    case "updown":
      return `${event}-${endOf(series, closeTs)}`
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

/** How long one contract of an up-or-down series trades, in ms. */
export const windowMs = ({ minutes }: UpDownSeries): number => minutes * MINUTE

/** Kalshi's weekly maintenance: on Thursdays nothing closes after 3:00 and up to 5:00 AM. */
function inMaintenance(closeTs: number): boolean {
  const { weekday, hour, minute } = newYork(closeTs)
  const clock = hour * 60 + minute
  return weekday === 4 && clock > 3 * 60 && clock <= 5 * 60
}

/** Whether the price behind a series is made all the way through the window that closes then. Of a coin it always is. */
export const priceIsMade = (closeTs: number, of: UpDownSeries): boolean =>
  tradesThrough(of.coin.tradingHours, closeTs - windowMs(of), closeTs)

const windowListed = (closeTs: number, of: UpDownSeries): boolean =>
  !inMaintenance(closeTs) && priceIsMade(closeTs, of)

const windowClosing = (closeTs: number, of: UpDownSeries): Window => ({
  ticker: formatMarket({
    series: of.series,
    closeTs,
    strike: { kind: "updown" },
  }),
  eventTicker: formatEvent(of.series, closeTs),
  openTs: closeTs - windowMs(of),
  closeTs,
})

/** The first close of a window after `ts`. */
const closeAfter = (ts: number, of: UpDownSeries): number =>
  (Math.floor(ts / windowMs(of)) + 1) * windowMs(of)

/**
 * The up-or-down contract trading at this moment. Null during the weekly
 * maintenance, which every series shares, and while the price behind the series is
 * not made: `pauseOf` says which. Bitcoin's 15-minute one unless another is named.
 */
export function currentWindow(
  now: number,
  of: UpDownSeries = BITCOIN_15M
): Window | null {
  const closeTs = closeAfter(now, of)
  return windowListed(closeTs, of) ? windowClosing(closeTs, of) : null
}

/** The next up-or-down contract to open after this moment. */
export function nextWindow(
  now: number,
  of: UpDownSeries = BITCOIN_15M
): Window {
  const step = windowMs(of)
  let closeTs = closeAfter(now, of) + step
  while (!windowListed(closeTs, of)) {
    // Over a closed weekend in one step: this is asked every second.
    const opens = nextTradingTs(of.coin.tradingHours, closeTs) ?? closeTs
    closeTs = Math.ceil(opens / step) * step + step
  }
  return windowClosing(closeTs, of)
}

/** Why no contract of a series trades, and when the next one opens. */
export interface Pause {
  /** `closed`: the price behind it is not made in this night, weekend or holiday. */
  why: "maintenance" | "closed"
  until: number
}

/** Null while a contract of the series trades. */
export function pauseOf(
  now: number,
  of: UpDownSeries = BITCOIN_15M
): Pause | null {
  if (currentWindow(now, of)) return null
  return {
    why: priceIsMade(closeAfter(now, of), of) ? "maintenance" : "closed",
    until: nextWindow(now, of).openTs,
  }
}

/**
 * The up-or-down contracts worth listening to: the one trading now, the next one
 * from `lead` ms before it opens, and the last one until `tail` ms after it
 * closed. Following these is what makes the change from one to the next seamless.
 */
export function windowsAround(
  now: number,
  lead: number,
  tail: number,
  of: UpDownSeries = BITCOIN_15M
): Window[] {
  const windows: Window[] = []
  for (
    let closeTs = closeAfter(now - tail, of);
    closeTs - windowMs(of) - lead <= now;
    closeTs += windowMs(of)
  )
    if (windowListed(closeTs, of)) windows.push(windowClosing(closeTs, of))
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

/** The hourly events skip four closes around the weekly maintenance: Thursday 2, 3, 4 and 5 AM. They are Bitcoin's alone, so nothing else ever closes. */
function hourListed(closeTs: number): boolean {
  const { weekday, hour } = newYork(closeTs)
  return weekday !== 4 || hour < 2 || hour > 5
}

/**
 * Whether the weekly maintenance leaves room for an event of a series that closes then.
 * Any hourly series will do, also one that is not followed: see `formatEvent`. Closed
 * nights are not looked at, since they belong to the coin.
 */
export const isListed = (series: string, closeTs: number): boolean =>
  heardOf(series) ? !inMaintenance(closeTs) : hourListed(closeTs)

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
