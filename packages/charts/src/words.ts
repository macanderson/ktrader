/** The numbers of a chart as words: on its axes, in what the pointer reads and in its table. */
import type { Money, Unit } from "@ktrader/capabilities/chart"
import {
  bitcoin,
  dayOfYear,
  decimal,
  hourOfDay,
  signedBitcoin,
  signedDecimal,
  timeOfDay,
} from "@ktrader/ui/lib/format"

const hourName = (hour: number): string => {
  const whole = ((Math.floor(hour) % 24) + 24) % 24
  return `${whole % 12 || 12} ${whole < 12 ? "AM" : "PM"}`
}

/** The exact value. */
export function inUnit(value: number, unit: Unit): string {
  switch (unit) {
    case "dollars":
      return bitcoin(value)
    case "profit":
      return signedBitcoin(value)
    case "cents":
      return `${decimal(value, 1)}¢`
    case "edge":
      return `${signedDecimal(value, 2)}¢`
    case "percent":
      return `${decimal(value, 1)}%`
    case "contracts":
      return decimal(value, Number.isInteger(value) ? 0 : 2)
    case "trades":
      return decimal(value, 0)
    case "hour":
      return hourName(value)
    case "index":
      return decimal(value, 1)
    case "number":
      return decimal(value, Number.isInteger(value) ? 0 : 2)
  }
}

/** Steps of an axis are round, so each needs as many decimals as its step has. */
export function onAxis(value: number, unit: Unit, step: number): string {
  const decimals = Math.min(
    4,
    Math.max(0, -Math.floor(Math.log10(Math.abs(step) || 1) + 1e-9))
  )
  switch (unit) {
    case "dollars":
      return bitcoin(value, decimals && Math.max(2, decimals))
    case "profit":
      return signedBitcoin(value, decimals && Math.max(2, decimals))
    case "cents":
      return `${decimal(value, decimals)}¢`
    case "edge":
      return `${signedDecimal(value, decimals)}¢`
    case "percent":
      return `${decimal(value, decimals)}%`
    case "hour":
      return hourName(value)
    case "contracts":
    case "trades":
    case "index":
    case "number":
      return decimal(value, decimals)
  }
}

/** What an axis says when nobody gave it a title. */
export const UNIT_WORDS: Readonly<Record<Unit, string>> = {
  dollars: "Dollars",
  profit: "Dollars",
  cents: "Cents",
  edge: "Cents a contract",
  percent: "Percent",
  contracts: "Contracts",
  trades: "Trades",
  hour: "Hour, New York time",
  index: "Index",
  number: "Number",
}

/** "Profit after fees, in dollars": the title of an axis always says its unit. */
export function axisTitle(unit: Unit, title?: string): string {
  if (title === undefined) return UNIT_WORDS[unit]
  const words = unit === "edge" ? "Cents" : UNIT_WORDS[unit]
  return unit === "number" ||
    unit === "index" ||
    unit === "hour" ||
    title.toLowerCase().includes((words.split(" ")[0] ?? "").toLowerCase())
    ? title
    : `${title}, in ${words.toLowerCase()}`
}

/** Always with the day, since a chart can hold many. */
export const momentWords = (ts: number): string =>
  `${dayOfYear(ts)}, ${timeOfDay(ts)}`

/** "1 trade", "42 trades", or what else is counted. */
export const countWords = (count: number, of = "trades"): string =>
  `${decimal(count, 0)} ${count === 1 ? of.replace(/s$/, "") : of}`

/** Fewer say little: chance alone can make such a result. `COMPARE_TRADES` of the core. */
export const FEW_TRADES = 30

export const MONEY_WORDS: Readonly<Record<Money, string>> = {
  real: "Real money",
  paper: "Paper money",
}

export const GIVEN_WORDS =
  "These numbers were worked out by the agent. They are not from ktrader’s records."

export const EMPTY_WORDS = "There is nothing to draw yet."

/** A mark on the axis of time. Midnight says the day, so a reader never has to guess it. */
export const clockWords = (ts: number, isDay: boolean): string =>
  isDay ? dayOfYear(ts) : hourOfDay(ts)
