/** Takes values out of the answer of a tool and writes them as the words of a report. */
import type { ValueUnit } from "@ktrader/capabilities/artifact"
import { inUnit } from "@ktrader/charts/words"
import { decimal, fullDate, timeOfDay } from "@ktrader/ui/lib/format"

/** What stands where there is no value. */
export const NOTHING = "–"

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null

/** The value at the end of "trades.netDollars". Undefined when the way leads nowhere. */
export function valueAt(from: unknown, way: string): unknown {
  if (way === "") return from
  let value = from
  for (const part of way.split(".")) {
    if (!isObject(value) || !Object.hasOwn(value, part)) return undefined
    value = value[part]
  }
  return value
}

const MOST_NAMED = 40
/** What could have been asked for in its place: "trades.count, trades.netDollars". */
export function fieldsOf(value: unknown, before = ""): string[] {
  if (!isObject(value)) return []
  return Object.entries(value)
    .flatMap(([name, part]) => {
      const way = before === "" ? name : `${before}.${name}`
      return Array.isArray(part)
        ? [`${way} (a list)`]
        : isObject(part)
          ? fieldsOf(part, way)
          : [way]
    })
    .slice(0, MOST_NAMED)
}

const MOMENT = /^\d{4}-\d\d-\d\dT\d\d:\d\d/
const DAY = /^\d{4}-\d\d-\d\d$/

/** What the name of a field says that its value is. */
export function unitOf(way: string, value: unknown): ValueUnit {
  const name = way.split(".").at(-1) ?? ""
  if (typeof value === "number") {
    if (/Dollars$/.test(name) || name === "dollars")
      return /profit|^net|change|pnl/i.test(name) ? "profit" : "dollars"
    if (/Cents?$/.test(name)) return "cents"
    if (/Percent$/.test(name) || name === "percent") return "percent"
    return "number"
  }
  if (typeof value === "string") {
    if (MOMENT.test(value)) return "time"
    if (DAY.test(value)) return "day"
  }
  return "words"
}

const momentOf = (value: unknown): number | null => {
  const ts =
    typeof value === "number"
      ? value
      : typeof value === "string"
        ? Date.parse(DAY.test(value) ? `${value}T17:00:00Z` : value)
        : Number.NaN
  return Number.isFinite(ts) ? ts : null
}

/** A value as words, or null when it is none, such as a list. */
export function wordsOf(
  value: unknown,
  way: string,
  asked?: ValueUnit
): string | null {
  if (value === null || value === undefined || value === "") return NOTHING
  if (isObject(value)) return null
  const unit = asked ?? unitOf(way, value)
  if (unit === "time" || unit === "day") {
    const ts = momentOf(value)
    if (ts === null) return String(value)
    return unit === "day" ? fullDate(ts) : `${fullDate(ts)}, ${timeOfDay(ts)}`
  }
  if (typeof value === "boolean") return value ? "Yes" : "No"
  if (typeof value !== "number" || unit === "words") return String(value)
  if (!Number.isFinite(value)) return NOTHING
  // A count of thousands has a comma, and a share of something its two decimals.
  return unit === "number" && Number.isInteger(value)
    ? decimal(value, 0)
    : inUnit(value, unit)
}

/** Whether a column of these is read from the right: numbers, but not times. */
export const isNumeric = (unit: ValueUnit): boolean =>
  !["time", "day", "words"].includes(unit)
