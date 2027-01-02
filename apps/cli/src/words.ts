/**
 * An answer in words for a person. It knows no capability: the names of the fields carry their
 * meaning and their unit (`profitDollars`, `winPercent`, `priceCents`), so each new capability
 * reads well at once when its fields are named like that.
 */

type Fields = Readonly<Record<string, unknown>>

/** A wider table breaks its lines in most terminals. Each entry is then a list of its own. */
const WIDEST = 120

const UNITS: Readonly<Record<string, (amount: number) => string>> = {
  Dollars: (amount) =>
    `${amount < 0 ? "-" : ""}$${Math.abs(amount).toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 6,
    })}`,
  PercentADay: (amount) => `${amount}% a day`,
  Percent: (amount) => `${amount}%`,
  Cents: (amount) => `${amount}¢`,
}

/** Also of a field that is only the unit, such as `largestFall.dollars`. */
const unitOf = (key: string): string | undefined =>
  Object.keys(UNITS).find(
    (unit) => key.endsWith(unit) || key.toLowerCase() === unit.toLowerCase()
  )

const isFields = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const isSingle = (value: unknown): boolean =>
  typeof value !== "object" || value === null

/** "largestFallDollars" is "Largest fall". A name that is no such word, such as "KXBTC15M", stays. */
function labelOf(key: string): string {
  if (!/^[a-z][A-Za-z0-9_]*$/.test(key)) return plain(key)
  const unit = unitOf(key)
  const words = ((unit && key.slice(0, -unit.length)) || key)
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    // The A of "percentADay" is a word too.
    .replace(/([A-Z])(?=[A-Z][a-z])/g, "$1 ")
    .replaceAll("_", " ")
    .toLowerCase()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** Text from elsewhere, such as a headline, must not steer the terminal. */
const plain = (text: string): string =>
  text.replace(/[\p{Cc}\p{Cf}]+/gu, " ").trim()

const TIME = /^(\d{4}-\d\d-\d\d)T(\d\d:\d\d)(:\d\d)?(\.\d+)?Z$/

function single(key: string, value: unknown): string {
  if (value === null || value === undefined) return "none"
  if (typeof value === "boolean") return value ? "yes" : "no"
  if (typeof value === "number") {
    const unit = unitOf(key)
    return (
      (unit && UNITS[unit]?.(value)) ??
      value.toLocaleString("en-US", {
        maximumFractionDigits: 10,
        useGrouping: Math.abs(value) >= 10_000,
      })
    )
  }
  const text = plain(typeof value === "string" ? value : JSON.stringify(value))
  return text.replace(TIME, "$1 $2 UTC") || "none"
}

const indent = (lines: readonly string[]): string[] =>
  lines.map((line) => (line === "" ? "" : `  ${line}`))

/** Null when an entry holds more than single values, or the table would be too wide. */
function table(entries: readonly Fields[]): string[] | null {
  const keys = [...new Set(entries.flatMap(Object.keys))]
  if (entries.some((entry) => !Object.values(entry).every(isSingle)))
    return null
  const isNumber = keys.map((key) =>
    entries.every(
      ({ [key]: value }) => value == null || typeof value === "number"
    )
  )
  const rows = [
    keys.map(labelOf),
    ...entries.map((entry) => keys.map((key) => single(key, entry[key]))),
  ]
  const widths = keys.map((_, at) =>
    Math.max(...rows.map((row) => row[at]?.length ?? 0))
  )
  if (widths.reduce((sum, width) => sum + width + 2, -2) > WIDEST) return null
  return rows.map((row) =>
    row
      .map((cell, at) =>
        isNumber[at]
          ? cell.padStart(widths[at] ?? 0)
          : cell.padEnd(widths[at] ?? 0)
      )
      .join("  ")
      .trimEnd()
  )
}

function list(key: string, values: readonly unknown[]): string[] {
  if (values.length > 1 && values.every(isFields)) {
    const rows = table(values)
    if (rows) return rows
  }
  return values.flatMap((value) => {
    const [first = "", ...rest] = linesOf(key, value)
    return [`- ${first}`, ...indent(rest)]
  })
}

function linesOf(key: string, value: unknown): string[] {
  if (Array.isArray(value))
    return value.length === 0 ? ["none"] : list(key, value)
  if (!isFields(value)) return [single(key, value)]
  const fields = Object.entries(value).filter(([, one]) => one !== undefined)
  if (fields.length === 0) return ["none"]
  return fields.flatMap(([name, one]) => {
    const lines = linesOf(name, one)
    const isShort = lines.length === 1 && (isSingle(one) || lines[0] === "none")
    return isShort
      ? [`${labelOf(name)}: ${lines[0]}`]
      : [`${labelOf(name)}:`, ...indent(lines)]
  })
}

export const inWords = (value: unknown): string => linesOf("", value).join("\n")
