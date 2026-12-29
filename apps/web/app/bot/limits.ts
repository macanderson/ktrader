/**
 * The limits as a person types them and as the bot reads them. The page uses
 * this to say what is wrong below a field, and the server uses the same check
 * before it writes a command, so the two never disagree.
 *
 * Money is typed in dollars and kept in whole micro-dollars. It never passes
 * through a floating-point number on the way.
 */
import type { RiskLimits } from "@ktrader/core"
import { DOLLAR, parseFixed } from "@ktrader/core/units"
import { delay, dollars } from "@ktrader/ui/lib/format"

export type LimitKey = keyof RiskLimits

type Unit = "dollars" | "count" | "percent" | "seconds" | "seconds_as_ms"

/** A number that is typed into a form of the Bot page. */
export interface AmountField {
  label: string
  /** What stands behind the number in the form. */
  unit: "$" | "s" | "%" | null
  /** One line below the field. */
  hint: string
  kind: Unit
  /** The least and the most that can be asked for, in the unit the bot reads. */
  min: number
  max: number
}

export interface LimitField extends AmountField {
  key: LimitKey
}

/** What the page calls a limit that is not set. */
export const NO_LIMIT = "No limit"

const MOST_DOLLARS = 1_000_000 * DOLLAR

const money = (key: LimitKey, label: string, hint: string): LimitField => ({
  key,
  label,
  unit: "$",
  hint,
  kind: "dollars",
  // A loss limit of nothing stops the bot at once. The stop button is for that.
  min: 10_000,
  max: MOST_DOLLARS,
})

const count = (key: LimitKey, label: string, hint: string): LimitField => ({
  key,
  label,
  unit: null,
  hint,
  kind: "count",
  min: 1,
  max: 10_000,
})

/** Every limit, in the order the page lists them. */
export const LIMIT_FIELDS: readonly LimitField[] = [
  {
    ...count(
      "maxOrderContracts",
      "Most contracts in one order",
      "On paper, a larger order is made smaller to fit."
    ),
    max: 1_000_000,
  },
  money("maxMarketLoss", "Loss on one market", "The most one market may lose."),
  money(
    "maxOpenLoss",
    "Loss on everything open",
    "The most all open positions and orders may lose together."
  ),
  money(
    "maxDailyLoss",
    "Loss in a day",
    "The bot stops for the day after losing this much. A day is a day in New York."
  ),
  money(
    "maxTotalLoss",
    "Loss in the whole run",
    "The run ends after losing this much."
  ),
  money(
    "maxDrawdown",
    "Fall from the best point",
    "The run ends once it is this far below its best point."
  ),
  count("maxOpenOrders", "Waiting orders", "How many may wait at once."),
  count(
    "maxOrdersPerMinute",
    "Orders a minute",
    "Renewing a waiting order does not count."
  ),
  {
    key: "maxQuoteAgeMs",
    label: "Oldest price to act on",
    unit: "s",
    hint: "No order goes out on a price older than this.",
    kind: "seconds_as_ms",
    min: 100,
    max: 60_000,
  },
  {
    key: "minSecondsToClose",
    label: "Stops buying before the close",
    unit: "s",
    hint: "No new position with less time than this left.",
    kind: "seconds",
    min: 0,
    max: 3_600,
  },
]

const DECIMALS: Record<Unit, number> = {
  dollars: 2,
  count: 0,
  percent: 2,
  seconds: 0,
  seconds_as_ms: 3,
}

/** How many of the bot's units one typed unit is, after the decimals are taken in. */
const SCALE: Record<Unit, number> = {
  dollars: DOLLAR / 100,
  count: 1,
  percent: 1,
  seconds: 1,
  seconds_as_ms: 1,
}

/** A limit as it is typed: "25", "2.5", "0.25". Trailing zeros are left off. */
export function limitText({ kind }: AmountField, value: number): string {
  const decimals = DECIMALS[kind]
  const units = Math.round(value / SCALE[kind])
  const whole = Math.floor(units / 10 ** decimals)
  const rest = String(units % 10 ** decimals)
    .padStart(decimals, "0")
    .replace(/0+$/, "")
  return rest === "" ? String(whole) : `${whole}.${rest}`
}

/** A limit within a sentence: "$25.00", "10", "2.0 s", "no limit". */
export function limitWords(field: AmountField, value: number | null): string {
  if (value === null) return NO_LIMIT.toLowerCase()
  switch (field.kind) {
    case "dollars":
      return dollars(value)
    case "count":
      return value.toLocaleString("en-US")
    case "percent":
      return `${limitText(field, value)}%`
    case "seconds":
      return delay(value * 1000)
    case "seconds_as_ms":
      return delay(value)
  }
}

const amountWords = (field: AmountField, value: number): string =>
  `${field.unit === "$" ? "$" : ""}${limitText(field, value)}${field.unit === "s" ? " seconds" : field.unit === "%" ? "%" : ""}`

/** Why a value cannot be this limit. Null when it can. */
export function limitProblem(
  field: AmountField,
  value: unknown
): string | null {
  if (!Number.isSafeInteger(value)) return "Enter a number."
  const amount = value as number
  if (amount < field.min)
    return field.kind === "dollars" && field.min > 0
      ? `Enter at least ${amountWords(field, field.min)}. To keep the bot from trading, stop it.`
      : `Enter at least ${amountWords(field, field.min)}.`
  if (amount > field.max)
    return `Enter at most ${amountWords(field, field.max)}.`
  return null
}

/** What was typed as the number the bot reads, or the sentence that says what is wrong with it. */
export function parseLimit(
  field: AmountField,
  typed: string
): { value: number } | { problem: string } {
  const text = typed.trim().replace(/^\$/, "").replaceAll(",", "")
  if (text === "") return { problem: "Enter a number." }
  const decimals = DECIMALS[field.kind]
  let units: number
  try {
    units = parseFixed(text, decimals)
  } catch {
    return {
      problem: !/^\d+(\.\d+)?$/.test(text)
        ? "Enter a number, such as 25 or 2.5."
        : decimals === 0
          ? "Enter a whole number."
          : `Enter at most ${decimals} digits after the point.`,
    }
  }
  const value = units * SCALE[field.kind]
  const problem = limitProblem(field, value)
  return problem === null ? { value } : { problem }
}

export type LimitTexts = Record<LimitKey, string>

/** The limits as the form shows them first. One that is not set is an empty field. */
export const limitTexts = (limits: RiskLimits): LimitTexts =>
  Object.fromEntries(
    LIMIT_FIELDS.map((field) => {
      const value = limits[field.key]
      return [field.key, value === null ? "" : limitText(field, value)]
    })
  ) as LimitTexts

/**
 * The form as limits, or what is wrong with each field that is wrong.
 *
 * @param mayBeOff Whether an empty field means no limit. With real money it
 *   does. On paper an older bot could not read that, so there it is a mistake.
 */
export function parseLimits(
  texts: LimitTexts,
  mayBeOff = false
):
  | { ok: true; limits: RiskLimits }
  | { ok: false; problems: Partial<Record<LimitKey, string>> } {
  const problems: Partial<Record<LimitKey, string>> = {}
  const limits: Partial<RiskLimits> = {}
  for (const field of LIMIT_FIELDS) {
    if (mayBeOff && texts[field.key].trim() === "") {
      limits[field.key] = null
      continue
    }
    const parsed = parseLimit(field, texts[field.key])
    if ("problem" in parsed) problems[field.key] = parsed.problem
    else limits[field.key] = parsed.value
  }
  return Object.keys(problems).length === 0
    ? { ok: true, limits: limits as RiskLimits }
    : { ok: false, problems }
}

/**
 * Whether something that arrived over the network is a set of limits the bot
 * can be given: every limit and nothing else, each a whole number within its
 * bounds, or null where a limit may be off. Answers with the first thing that is
 * wrong.
 */
export function limitsProblem(value: unknown, mayBeOff = false): string | null {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return "The limits are missing."
  const given = value as Readonly<Record<string, unknown>>
  const known = new Set<string>(LIMIT_FIELDS.map(({ key }) => key))
  const extra = Object.keys(given).find((key) => !known.has(key))
  if (extra !== undefined) return `"${extra}" is not a limit.`
  for (const field of LIMIT_FIELDS) {
    const limit = given[field.key]
    if (mayBeOff && limit === null) continue
    const problem = limitProblem(field, limit)
    if (problem !== null) return `${field.label}: ${problem}`
  }
  return null
}
