/**
 * The limits as a person types them and as the bot reads them. The page uses
 * this to say what is wrong below a field, and the server uses the same check
 * before it writes a command, so the two never disagree.
 *
 * Money is typed in dollars and kept in whole micro-dollars. It never passes
 * through a floating-point number on the way.
 */
import type { RiskLimits } from "@ktrader/core"
import type { MoneyShares, ShareName } from "@ktrader/core/money"
import { SHARE_NAMES } from "@ktrader/core/money"
import { contractsText } from "@ktrader/core/orders"
import {
  CONTRACT,
  DOLLAR,
  MOST_CASH,
  MOST_QTY,
  parseFixed,
} from "@ktrader/core/units"
import { delay, dollars } from "@ktrader/ui/lib/format"

export type LimitKey = keyof RiskLimits

/** The limits that are amounts of money. Each can be a sum, or a share of the account. */
export type LossShare = Exclude<ShareName, "minTrade" | "maxTrade">

/** Whether a limit is an amount of money, which can be a share of the account. */
export const isLossShare = (key: LimitKey): key is LossShare =>
  (SHARE_NAMES as readonly string[]).includes(key)

type Unit =
  | "dollars"
  | "count"
  /** Contracts, to the hundredth: Kalshi takes no smaller part. The bot reads 0.25 for a quarter of one. */
  | "contracts"
  | "percent"
  | "seconds"
  | "seconds_as_ms"

/** A number that is typed into a form of the Bot page. */
export interface AmountField {
  label: string
  /** What stands behind the number in the form. */
  unit: "$" | "s" | "%" | null
  /** One line below the field. */
  hint: string
  kind: Unit
  /**
   * The least and the most that can be asked for, in the unit the bot reads. The
   * numbers are the owner's (ADR 0002), so the most is no opinion: it is what can
   * still be counted exactly, and what every bot that runs can read (`isLimits` and
   * `isMoney` in packages/db/src/bot.ts).
   */
  min: number
  max: number
}

export interface LimitField extends AmountField {
  key: LimitKey
}

/** What the page calls a limit that is not set. */
export const NO_LIMIT = "No limit"

const money = (key: LimitKey, label: string, hint: string): LimitField => ({
  key,
  label,
  unit: "$",
  hint,
  kind: "dollars",
  // A loss limit of nothing stops the bot at once. The stop button is for that.
  min: 10_000,
  max: MOST_CASH,
})

const count = (key: LimitKey, label: string, hint: string): LimitField => ({
  key,
  label,
  unit: null,
  hint,
  kind: "count",
  min: 1,
  max: Number.MAX_SAFE_INTEGER,
})

/** Every limit, in the order the page lists them. */
export const LIMIT_FIELDS: readonly LimitField[] = [
  {
    ...count(
      "maxOrderContracts",
      "Most contracts in one order",
      "On paper, a larger order is made smaller to fit."
    ),
    kind: "contracts",
    min: 1 / CONTRACT,
    max: MOST_QTY / CONTRACT,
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
    max: Number.MAX_SAFE_INTEGER,
  },
  {
    key: "minSecondsToClose",
    label: "Stops buying before the close",
    unit: "s",
    hint: "No new position with less time than this left.",
    kind: "seconds",
    min: 0,
    max: Number.MAX_SAFE_INTEGER,
  },
]

const DECIMALS: Record<Unit, number> = {
  dollars: 2,
  count: 0,
  contracts: 2,
  percent: 2,
  seconds: 0,
  seconds_as_ms: 3,
}

/** How many of the bot's units one typed unit is, after the decimals are taken in. */
const SCALE: Record<Unit, number> = {
  dollars: DOLLAR / 100,
  count: 1,
  contracts: 1 / CONTRACT,
  percent: 1,
  seconds: 1,
  seconds_as_ms: 1,
}
/** The number that the bot reads. Contracts are divided: 29 x 0.01 is a hair off 0.29. */
const fromTyped = (kind: Unit, units: number): number =>
  kind === "contracts" ? units / CONTRACT : units * SCALE[kind]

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
    case "contracts":
      return contractsText(Math.round(value * CONTRACT))
    case "percent":
      return `${limitText(field, value)}%`
    case "seconds":
      return delay(value * 1000)
    case "seconds_as_ms":
      return delay(value)
  }
}

/** The least or the most of a field as a sentence says it: "$0.01", "2,147,483,647", "0.1 seconds". */
function amountWords(field: AmountField, value: number): string {
  const [whole, rest] = limitText(field, value).split(".")
  const number = [Number(whole).toLocaleString("en-US"), rest]
    .filter((part) => part !== undefined)
    .join(".")
  return `${field.unit === "$" ? "$" : ""}${number}${field.unit === "s" ? " seconds" : field.unit === "%" ? "%" : ""}`
}

/** Why a value cannot be this limit. Null when it can. */
export function limitProblem(
  field: AmountField,
  value: unknown
): string | null {
  if (typeof value !== "number" || !Number.isFinite(value))
    return "Enter a number."
  const amount = value
  // First, because a number above the most can be too large to be exact.
  if (amount > field.max)
    return `Enter at most ${amountWords(field, field.max)}.`
  // Contracts are whole hundredths of one. Everything else is a whole number of the bot's units.
  if (
    field.kind === "contracts"
      ? amount !== Math.round(amount * CONTRACT) / CONTRACT
      : !Number.isSafeInteger(amount)
  )
    return "Enter a number."
  if (amount < field.min)
    return field.kind === "dollars" && field.min > 0
      ? `Enter at least ${amountWords(field, field.min)}. To keep the bot from trading, stop it.`
      : `Enter at least ${amountWords(field, field.min)}.`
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
    if (!/^\d+(\.\d+)?$/.test(text))
      return { problem: "Enter a number, such as 25 or 2.5." }
    // Either too many digits after the point, or a number that is too large to be exact.
    const beyond = text.split(".")[1]?.slice(decimals) ?? ""
    return {
      problem: !/[1-9]/.test(beyond)
        ? `Enter at most ${amountWords(field, field.max)}.`
        : decimals === 0
          ? "Enter a whole number."
          : `Enter at most ${decimals} digits after the point.`,
    }
  }
  const value = fromTyped(field.kind, units)
  const problem = limitProblem(field, value)
  return problem === null ? { value } : { problem }
}

/* An amount as a share of the account: typed with a percent sign, "5%". */

/** A share of the account in hundredths of a percent: more than nothing, and all of it at most. */
const SHARE: AmountField = {
  label: "Share of the account",
  unit: "%",
  hint: "",
  kind: "percent",
  min: 1,
  max: 10_000,
}

/** Whether what was typed is a share of the account and no sum: it ends with a percent sign. */
export const isShareText = (typed: string): boolean =>
  typed.trim().endsWith("%")

/** A share of the account as it is typed: 0.05 is "5%". Shares are kept in hundredths of a percent, so nothing is lost on the way. */
export const shareText = (share: number): string =>
  `${limitText(SHARE, Math.round(share * 10_000))}%`

/** "5%" as the share the bot reads, 0.05, or the sentence that says what is wrong with it. */
export function parseShare(
  typed: string
): { share: number } | { problem: string } {
  const parsed = parseLimit(SHARE, typed.trim().replace(/\s*%$/, ""))
  return "problem" in parsed ? parsed : { share: parsed.value / 10_000 }
}

/** Why a value that arrived over the network is no share of the account. Null when it is one. */
export const shareProblem = (value: unknown): string | null =>
  typeof value === "number" &&
  limitProblem(SHARE, Math.round(value * 10_000)) === null &&
  Math.abs(value * 10_000 - Math.round(value * 10_000)) < 1e-6
    ? null
    : "Enter a share of the account from 0.01% to 100%, with at most 2 digits after the point."

/** What each share is a share of. */
const SHARE_OF: Record<ShareName, string> = {
  minTrade: "of the account",
  maxTrade: "of the account",
  maxMarketLoss: "of the account",
  maxOpenLoss: "of the account",
  maxDailyLoss: "of the account when the day began",
  maxTotalLoss: "of the account when the run began",
  maxDrawdown: "of the account at its best point",
}

/** A share within a sentence: "5% of the account", "20% of the account when the day began". */
export const shareWords = (name: ShareName, share: number): string =>
  `${shareText(share)} ${SHARE_OF[name]}`

/** Said below a field where a share was typed and the bot cannot read one. */
export const SUMS_ONLY =
  "The bot on your server is an older version and reads sums only. Enter a sum in dollars, or update the bot first."

export type LimitTexts = Record<LimitKey, string>

/** The limits as the form shows them first. One that is not set is an empty field, and one that is a share of the account says so: "5%". */
export const limitTexts = (
  limits: RiskLimits,
  shares: MoneyShares = {}
): LimitTexts =>
  Object.fromEntries(
    LIMIT_FIELDS.map((field) => {
      const share = isLossShare(field.key) ? shares[field.key] : undefined
      const value = limits[field.key]
      return [
        field.key,
        share !== undefined
          ? shareText(share)
          : value === null
            ? ""
            : limitText(field, value),
      ]
    })
  ) as LimitTexts

/**
 * The form as limits, or what is wrong with each field that is wrong. A loss
 * limit that was typed with a percent sign is a share of the account: it comes
 * back in `shares`, and the sum of the same name is not set.
 *
 * @param mayBeOff Whether an empty field means no limit. For an older bot, which
 *   could not read that, it is a mistake.
 * @param mayBeShare Whether a loss limit may be a share of the account. Only
 *   with the trading settings, and only for a bot that reads shares.
 */
export function parseLimits(
  texts: LimitTexts,
  mayBeOff = true,
  mayBeShare = false
):
  | {
      ok: true
      limits: RiskLimits
      shares: Partial<Record<LossShare, number>>
    }
  | { ok: false; problems: Partial<Record<LimitKey, string>> } {
  const problems: Partial<Record<LimitKey, string>> = {}
  const limits: Partial<RiskLimits> = {}
  const shares: Partial<Record<LossShare, number>> = {}
  for (const field of LIMIT_FIELDS) {
    const { key } = field
    const typed = texts[key]
    if (mayBeOff && typed.trim() === "") {
      limits[key] = null
      continue
    }
    if (isLossShare(key) && isShareText(typed)) {
      const parsed = mayBeShare ? parseShare(typed) : { problem: SUMS_ONLY }
      if ("problem" in parsed) problems[key] = parsed.problem
      else {
        limits[key] = null
        shares[key] = parsed.share
      }
      continue
    }
    const parsed = parseLimit(field, typed)
    if ("problem" in parsed) problems[key] = parsed.problem
    else limits[key] = parsed.value
  }
  return Object.keys(problems).length === 0
    ? { ok: true, limits: limits as RiskLimits, shares }
    : { ok: false, problems }
}

/**
 * Whether something that arrived over the network is a set of limits the bot
 * can be given: every limit and nothing else, each a whole number within its
 * bounds, or null where there is no limit. Answers with the first thing that is
 * wrong.
 */
export function limitsProblem(value: unknown): string | null {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return "The limits are missing."
  const given = value as Readonly<Record<string, unknown>>
  const known = new Set<string>(LIMIT_FIELDS.map(({ key }) => key))
  const extra = Object.keys(given).find((key) => !known.has(key))
  if (extra !== undefined) return `"${extra}" is not a limit.`
  for (const field of LIMIT_FIELDS) {
    const limit = given[field.key]
    if (limit === null) continue
    const problem = limitProblem(field, limit)
    if (problem !== null) return `${field.label}: ${problem}`
  }
  return null
}
