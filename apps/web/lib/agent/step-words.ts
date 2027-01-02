/** How the input and the output of a step are put into words. Pure. */
import { dayOfYear, timeWithSeconds } from "@ktrader/ui/lib/format"

export type Row = Readonly<Record<string, unknown>>

export const isRow = (value: unknown): value is Row =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** What was sent of a step. Undefined when it is not JSON. */
export function parsed(json: string | undefined): unknown {
  if (json === undefined) return undefined
  try {
    return JSON.parse(json) as unknown
  } catch {
    return undefined
  }
}

/** "lossToday" and "loss_today" as "Loss today". */
export function nameOf(key: string): string {
  const words = key
    .replace(/Ts$/, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replaceAll("_", " ")
    .trim()
    .toLowerCase()
  return words === "" || words === "ts"
    ? "Time"
    : words.charAt(0).toUpperCase() + words.slice(1)
}

const isMoment = (key: string, value: number): boolean =>
  /(^ts|Ts|_ts)$/.test(key) && value > 1e12 && value < 1e13

/** One value that holds no others, or null. */
export function plain(key: string, value: unknown): string | null {
  if (value === null || value === undefined) return "–"
  if (typeof value === "boolean") return value ? "Yes" : "No"
  if (typeof value === "string") return value === "" ? "–" : value
  if (typeof value !== "number") return null
  return isMoment(key, value)
    ? `${dayOfYear(value)}, ${timeWithSeconds(value)}`
    : // More digits than these are left over from a calculation. The raw JSON has them.
      value.toLocaleString("en-US", { maximumSignificantDigits: 10 })
}

/** Any value in one line. */
export const inLine = (key: string, value: unknown): string =>
  plain(key, value) ??
  (Array.isArray(value) && value.every((one) => plain(key, one) !== null)
    ? value.map((one) => plain(key, one)).join(", ") || "None"
    : JSON.stringify(value))

export const shortened = (text: string, most: number): string =>
  text.length > most ? `${text.slice(0, most).trimEnd()}…` : text

/** What a tool was asked, in a few words. */
export function summaryOf(json: string | undefined): string {
  const input = parsed(json)
  if (!isRow(input)) return ""
  return Object.entries(input)
    .filter(([, value]) => value !== null && value !== "")
    .slice(0, 4)
    .map(
      ([key, value]) =>
        `${nameOf(key).toLowerCase()} ${shortened(inLine(key, value), 48)}`
    )
    .join(", ")
}

/** The columns of a list whose items are alike, or null when they are not. */
export function columnsOf(list: readonly unknown[]): string[] | null {
  if (list.length === 0 || !list.every(isRow)) return null
  const names = new Set(list.slice(0, 50).flatMap((row) => Object.keys(row)))
  const filled = list
    .slice(0, 50)
    .reduce((sum, row) => sum + Object.keys(row).length, 0)
  const isAlike = filled >= (names.size * Math.min(list.length, 50)) / 2
  return names.size > 0 && isAlike ? [...names] : null
}
