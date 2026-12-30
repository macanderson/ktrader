/**
 * Numbers as people read them. Input is the contract's integer units: price in
 * 1/10,000 dollar, quantity in 1/100 contract, cash in 1/1,000,000 dollar, odds
 * from 0 to 1, time in epoch milliseconds. All clock times are New York time.
 *
 * Functions ending in `Value` leave the unit off, for places that print it smaller.
 */
import { newYork } from "@ktrader/core/time"
import {
  CENT,
  CONTRACT,
  DOLLAR,
  PRICE_ONE,
  type Micros,
  type Price,
  type Qty,
} from "@ktrader/core/units"

/** A real minus sign: as wide as the plus, and never broken off at the end of a line. */
const MINUS = "\u2212"

const formatters = new Map<string, Intl.NumberFormat>()

/** Grouped digits without a sign. `least` and `most` bound the decimals. */
function digits(value: number, least: number, most = least): string {
  const key = `${least}/${most}`
  let formatter = formatters.get(key)
  if (!formatter) {
    formatter = new Intl.NumberFormat("en-US", {
      minimumFractionDigits: least,
      maximumFractionDigits: most,
    })
    formatters.set(key, formatter)
  }
  return formatter.format(Math.abs(value))
}

/** A value that rounds to zero gets no sign: "−0.0" reads as a loss. */
function sign(value: number, text: string, plus: boolean): string {
  if (!/[1-9]/.test(text)) return ""
  if (value < 0) return MINUS
  return plus ? "+" : ""
}

const plain = (value: number, body: string) => sign(value, body, false) + body
const signed = (value: number, body: string) => sign(value, body, true) + body

/** A number that is no money, no price and no share: "1.9", "−15.1". */
export const decimal = (value: number, decimals: number): string =>
  plain(value, digits(value, decimals))
export const signedDecimal = (value: number, decimals: number): string =>
  signed(value, digits(value, decimals))

/** 5500 is "55", 40 is "0.4". Pass `decimals` for averages, which are not on a tick. */
export const centsValue = (price: Price, decimals?: number): string =>
  plain(
    price,
    decimals === undefined
      ? digits(price / CENT, 0, 2)
      : digits(price / CENT, decimals)
  )
export const cents = (price: Price, decimals?: number): string =>
  `${centsValue(price, decimals)}¢`

/** An edge or a price move, in price units: 620 is "+6.2". */
export const signedCentsValue = (amount: number, decimals = 1): string =>
  signed(amount, digits(amount / CENT, decimals))
export const signedCents = (amount: number, decimals = 1): string =>
  `${signedCentsValue(amount, decimals)}¢`

/**
 * Odds from 0 to 1 as "63", "7.8" or "98.8": one decimal near the ends, where it
 * matters. Never claims 0 or 100 for something that can still go either way.
 */
export function oddsValue(probability: number): string {
  if (probability <= 0) return "0"
  if (probability >= 1) return "100"
  const tenths = Math.round(probability * 1000) / 10
  if (tenths >= 10 && tenths <= 90) return digits(probability * 100, 0)
  if (tenths < 0.1) return "<0.1"
  if (tenths > 99.9) return ">99.9"
  return digits(tenths, 1)
}
export const odds = (probability: number): string =>
  `${oddsValue(probability)}%`

/** A share or a rate, where rounding to a fixed number of decimals is fine. */
export const percent = (share: number, decimals = 0): string =>
  `${plain(share, digits(share * 100, decimals))}%`

const money = (body: string) => `$${body}`

export const dollars = (amount: Micros, decimals = 2): string =>
  plain(amount, money(digits(amount / DOLLAR, decimals)))
export const signedDollars = (amount: Micros, decimals = 2): string =>
  signed(amount, money(digits(amount / DOLLAR, decimals)))

/**
 * An amount in the middle of a sentence: cents below a thousand dollars, unless
 * there are none, and whole dollars above. "$100", "$93.42", "$1,240".
 */
export const plainDollars = (amount: Micros): string =>
  plain(amount, money(plainDigits(amount)))
export const signedPlainDollars = (amount: Micros): string =>
  signed(amount, money(plainDigits(amount)))
function plainDigits(amount: Micros): string {
  const inCents = Math.round(Math.abs(amount) / (DOLLAR / 100))
  const isWhole = inCents % 100 === 0 || inCents >= 100_000
  return digits(inCents / 100, isWhole ? 0 : 2)
}

/** What a sum turned into: "$100 became $1,240". Cents show when the two would read the same without them. */
export function became(start: Micros, end: Micros): string {
  const [from, to] = [plainDollars(start), plainDollars(end)]
  return from === to && dollars(start) !== dollars(end)
    ? `${dollars(start)} became ${dollars(end)}`
    : `${from} became ${to}`
}

/** Two sums as a range: "between $812.50 and $3,400". A minus sign marks a loss. */
export const betweenDollars = (low: Micros, high: Micros): string =>
  `between ${plainDollars(low)} and ${plainDollars(high)}`

/** Below ten cents a tenth of a cent matters, so it shows. */
const eachDecimals = (amount: number): number =>
  Math.round(Math.abs(amount) / (CENT / 10)) < 100 ? 3 : 2
const eachMoney = (amount: number, decimals: number): string =>
  money(digits(amount / PRICE_ONE, decimals))

/**
 * What one contract made on average, in dollars. The input is in price units,
 * as in `BacktestStats.net`: 230 is "$0.023", 1240 is "$0.12".
 */
export const eachDollars = (
  amount: number,
  decimals = eachDecimals(amount)
): string => plain(amount, eachMoney(amount, decimals))
export const signedEachDollars = (
  amount: number,
  decimals = eachDecimals(amount)
): string => signed(amount, eachMoney(amount, decimals))
/** "$0.023 a contract", or "−$0.056 a contract" for a loss. */
export const perContract = (amount: number): string =>
  `${eachDollars(amount)} a contract`

/**
 * Where an average per contract can lie, going by its margin: "between $0.012
 * and $0.034". When one end is a loss, both ends say what they are: "between a
 * loss of $0.009 and a profit of $0.034".
 */
export function betweenEach(average: number, margin: number): string {
  const low = average - margin
  const high = average + margin
  const decimals = Math.max(eachDecimals(low), eachDecimals(high))
  const body = (amount: number) => eachMoney(amount, decimals)
  const isLoss = (amount: number) =>
    amount < 0 && sign(amount, body(amount), false) !== ""
  if (!isLoss(low)) return `between ${body(low)} and ${body(high)}`
  const named = (amount: number) =>
    `a ${isLoss(amount) ? "loss" : "profit"} of ${body(amount)}`
  return `between ${named(low)} and ${named(high)}`
}

/** The same for a narrow column: "$0.012 to $0.034", "\u2212$0.009 to $0.034". */
export function rangeEach(average: number, margin: number): string {
  const low = average - margin
  const high = average + margin
  const decimals = Math.max(eachDecimals(low), eachDecimals(high))
  return `${eachDollars(low, decimals)} to ${eachDollars(high, decimals)}`
}

/** Three significant digits: "980", "6.42K", "53.3K", "1.25M". */
export function compact(value: number): string {
  const size = Math.abs(value)
  const body =
    Math.round(size) < 1000
      ? digits(size, 0)
      : Math.round(size / 10) < 1000
        ? `${digits(size / 1e3, 2)}K`
        : Math.round(size / 100) < 10_000
          ? `${digits(size / 1e3, 1)}K`
          : `${digits(size / 1e6, 2)}M`
  return plain(value, body)
}
/** Money that was paid never reads as "$0": half of all orders are for a few dollars, and some for cents. */
export const compactDollars = (amount: Micros): string =>
  amount > 0 && amount < DOLLAR / 2
    ? "<$1"
    : plain(amount, money(compact(Math.abs(amount) / DOLLAR)))
export const signedCompactDollars = (amount: Micros): string =>
  signed(amount, money(compact(Math.abs(amount) / DOLLAR)))

/** 16000 is "160": whole contracts, with decimals only when there are any. */
export const contracts = (qty: Qty): string =>
  plain(qty, digits(qty / CONTRACT, 0, 2))

/**
 * The size of an order in a list. Half of all trades are for a fraction of a
 * contract, which matters below ten and is clutter above: "2,778", "8.6", "<0.1".
 */
export function roughContracts(qty: Qty): string {
  const count = qty / CONTRACT
  if (count > 0 && count < 0.1) return "<0.1"
  return plain(qty, digits(count, 0, Math.abs(count) < 9.95 ? 1 : 0))
}

/** The Bitcoin index: "$50,113.42". */
export const bitcoin = (value: number, decimals = 2): string =>
  plain(value, money(digits(value, decimals)))
export const signedBitcoin = (change: number, decimals = 2): string =>
  signed(change, money(digits(change, decimals)))

/**
 * A price level. Kalshi stores "$50,300 or above" as above 50,299.99, so the last
 * step below a round level is added back. `decimals` is how many the coin settles on
 * (`MarketSpec.decimals`): with four, "$1.99 or above" is stored as above 1.9899.
 */
export function strike(value: number, decimals = 2): string {
  const perDollar = 10 ** decimals
  const steps = Math.round(value * perDollar)
  const level = (steps % 100 === 99 ? steps + 1 : steps) / perDollar
  return money(
    Number.isInteger(level) ? digits(level, 0) : digits(level, 2, decimals)
  )
}

const two = (value: number) => String(value).padStart(2, "0")

/** "06:42", or "1:06:42" from an hour up. Reaches 00:00 only when the time is really up. */
export function countdown(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000))
  const hours = Math.floor(total / 3600)
  const rest = `${two(Math.floor((total % 3600) / 60))}:${two(total % 60)}`
  return hours > 0 ? `${hours}:${rest}` : rest
}

const counted = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`

/** The same as words, for screen readers: "6 minutes 42 seconds". */
export function spokenDuration(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = total % 60
  const parts = [
    hours > 0 && counted(hours, "hour"),
    minutes > 0 && counted(minutes, "minute"),
    (seconds > 0 || total === 0) && counted(seconds, "second"),
  ]
  return parts.filter(Boolean).join(" ")
}

/** "just now", "8 s ago", "5 min ago", "3 h ago", "2 days ago". */
export function ago(ms: number): string {
  const seconds = Math.floor(ms / 1000)
  if (seconds < 2) return "just now"
  if (seconds < 60) return `${seconds} s ago`
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)} h ago`
  return `${counted(Math.floor(seconds / 86_400), "day")} ago`
}

/** How late data arrives: "38 ms", "1.4 s", "12 s". */
export function delay(ms: number): string {
  if (Math.round(ms) < 1000) return `${Math.round(ms)} ms`
  return ms < 9_950 ? `${digits(ms / 1000, 1)} s` : `${digits(ms / 1000, 0)} s`
}

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
]
const half = (hour: number) => (hour < 12 ? "AM" : "PM")
const twelve = (hour: number) => ((hour + 11) % 12) + 1

/** "2:30 PM" in New York. */
export function timeOfDay(ts: number): string {
  const { hour, minute } = newYork(ts)
  return `${twelve(hour)}:${two(minute)} ${half(hour)}`
}

/** "2:23:18 PM" in New York. */
export function timeWithSeconds(ts: number): string {
  const { hour, minute, second } = newYork(ts)
  return `${twelve(hour)}:${two(minute)}:${two(second)} ${half(hour)}`
}

/** "3 PM" on the hour, "3:15 PM" otherwise. */
export function hourOfDay(ts: number): string {
  const { hour, minute } = newYork(ts)
  return minute === 0 ? `${twelve(hour)} ${half(hour)}` : timeOfDay(ts)
}

/** "2:15 – 2:30 PM", or "11:45 AM – 12:00 PM" when the halves differ. */
export function timeRange(from: number, to: number): string {
  const start = timeOfDay(from)
  const end = timeOfDay(to)
  return start.slice(-2) === end.slice(-2)
    ? `${start.slice(0, -3)} – ${end}`
    : `${start} – ${end}`
}

/** "Dec 27". */
export function dayOfYear(ts: number): string {
  const { month, day } = newYork(ts)
  return `${MONTHS[month - 1]} ${day}`
}

/** "Dec 27, 2026", for data that covers more than a year. */
export function fullDate(ts: number): string {
  return `${dayOfYear(ts)}, ${newYork(ts).year}`
}

/** From here on the same day of the year can come up twice. */
const LONG = 330 * 86_400_000

/** How to name a day in data that covers `span` milliseconds: with the year only once it takes one to tell two days apart. */
export const dayWithin = (span: number): ((ts: number) => string) =>
  span < LONG ? dayOfYear : fullDate
