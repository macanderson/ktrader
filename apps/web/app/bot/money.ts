/**
 * The money settings as a person types them and as the bot reads them. The page
 * and the server use the same checks, like `limits.ts` does for the limits.
 *
 * Percentages are typed with up to two digits after the point and checked in
 * hundredths of a percent, so nothing is lost between the form and the bot.
 */
import type { BotControl, RiskLimits } from "@ktrader/core"
import { hasDefaultLimits } from "@ktrader/core/bot"
import type { BotMoney, MoneyPreset, MoneySizing } from "@ktrader/core/money"
import {
  DEFAULT_MONEY,
  moneyPreset,
  PAPER_LIMITS,
  REAL_MONEY,
} from "@ktrader/core/money"
import { DOLLAR } from "@ktrader/core/units"
import { dollars } from "@ktrader/ui/lib/format"

import type { MoneySettings } from "./api"
import {
  type AmountField,
  limitProblem,
  limitText,
  limitTexts,
  type LimitTexts,
  parseLimit,
  parseLimits,
} from "./limits"

const MOST_DOLLARS = 1_000_000 * DOLLAR

export const BANKROLL_FIELD: AmountField = {
  label: "Account value",
  unit: "$",
  hint: "What the paper account starts with. A new value opens a new account.",
  kind: "dollars",
  min: DOLLAR,
  max: MOST_DOLLARS,
}
/** The same with real money: the account is the one at Kalshi, and nothing is typed. */
const NO_BANKROLL: AmountField = { ...BANKROLL_FIELD, min: 0, max: 0 }
export const MIN_TRADE_FIELD: AmountField = {
  label: "Smallest trade",
  unit: "$",
  hint: "A smaller trade is raised to this. 0 turns it off.",
  kind: "dollars",
  min: 0,
  max: MOST_DOLLARS,
}
export const MAX_TRADE_FIELD: AmountField = {
  label: "Largest trade",
  unit: "$",
  hint: "A larger trade is cut to this. Leave it empty for no cap.",
  kind: "dollars",
  min: 10_000,
  max: MOST_DOLLARS,
}

export type SizingKind = MoneySizing["kind"]

/** The ways to size a trade, each with the one number that belongs to it. */
export const SIZING_FIELDS: Record<
  SizingKind,
  AmountField & { choice: string }
> = {
  kelly: {
    choice: "By the edge: the bot picks each size",
    label: "Share of the Kelly stake",
    unit: "%",
    hint: "The Kelly stake grows with the edge: the better the odds against the price, the bigger the bet. 100% swings the hardest.",
    kind: "percent",
    min: 1,
    max: 10_000,
  },
  percent: {
    choice: "A share of the account",
    label: "Share of the account in each trade",
    unit: "%",
    hint: "Trades grow and shrink with the account.",
    kind: "percent",
    min: 1,
    max: 10_000,
  },
  dollars: {
    choice: "The same money each time",
    label: "Money in each trade",
    unit: "$",
    hint: "With the fee.",
    kind: "dollars",
    min: 10_000,
    max: MOST_DOLLARS,
  },
  contracts: {
    choice: "The same number of contracts each time",
    label: "Contracts in each trade",
    unit: null,
    hint: "Whole contracts, at least 1.",
    kind: "count",
    min: 1,
    max: 1_000_000,
  },
}
export const SIZING_KINDS = Object.keys(SIZING_FIELDS) as SizingKind[]

export const PRESET_NAMES: readonly { name: MoneyPreset; label: string }[] = [
  { name: "steady", label: "Steady" },
  { name: "bold", label: "Bold" },
  { name: "all_in", label: "All in" },
]

/** The number of a sizing in the unit of its field. */
function amountOf(sizing: MoneySizing): number {
  switch (sizing.kind) {
    case "kelly":
      return Math.round(sizing.fraction * 10_000)
    case "percent":
      return Math.round(sizing.percent * 100)
    case "dollars":
      return sizing.dollars
    case "contracts":
      return sizing.contracts
  }
}

function sizingOf(kind: SizingKind, amount: number): MoneySizing {
  switch (kind) {
    case "kelly":
      return { kind, fraction: amount / 10_000 }
    case "percent":
      return { kind, percent: amount / 100 }
    case "dollars":
      return { kind, dollars: amount }
    case "contracts":
      return { kind, contracts: amount }
  }
}

/** The size of a trade as a short value and a line below it: "By the edge", "50% of the Kelly stake". */
export function sizingWords(sizing: MoneySizing): {
  value: string
  note: string
} {
  const amount = limitText(SIZING_FIELDS[sizing.kind], amountOf(sizing))
  switch (sizing.kind) {
    case "kelly":
      return { value: "By the edge", note: `${amount}% of the Kelly stake` }
    case "percent":
      return { value: `${amount}%`, note: "Of the account, each time" }
    case "dollars":
      return { value: dollars(sizing.dollars), note: "The same each time" }
    case "contracts":
      return {
        value: sizing.contracts.toLocaleString("en-US"),
        note: `${sizing.contracts === 1 ? "Contract" : "Contracts"} each time`,
      }
  }
}

/** The size of a trade as a sentence, said before the bot is armed. */
export function sizingSentence(sizing: MoneySizing): string {
  const amount = limitText(SIZING_FIELDS[sizing.kind], amountOf(sizing))
  switch (sizing.kind) {
    case "kelly":
      return `The edge picks the size of each trade, at ${amount}% of the Kelly stake.`
    case "percent":
      return `Each trade is for ${amount}% of the account.`
    case "dollars":
      return `Each trade is for ${dollars(sizing.dollars)}.`
    case "contracts":
      return `Each trade is for ${sizing.contracts.toLocaleString("en-US")} ${sizing.contracts === 1 ? "contract" : "contracts"}.`
  }
}

/** The settings and limits there are. Before the first arm on paper they are what that arm would set. */
export function settingsNow({
  control: { mode, money, limits },
}: {
  control: Pick<BotControl, "mode" | "money" | "limits">
}): { money: BotMoney; limits: RiskLimits } {
  if (mode === "live") return { money: money ?? REAL_MONEY, limits }
  return {
    money: money ?? DEFAULT_MONEY,
    limits: money === null && hasDefaultLimits(limits) ? PAPER_LIMITS : limits,
  }
}

/** Everything in the form of the trading settings, as typed. */
export interface MoneyTexts {
  bankroll: string
  sizing: SizingKind
  /** What was typed for each way to size, so that a look at another one loses nothing. */
  amounts: Record<SizingKind, string>
  minTrade: string
  /** Empty for no cap. */
  maxTrade: string
  limits: LimitTexts
}

/** What the fields say when another way to size is picked for the first time. */
const FIRST_AMOUNTS: Record<SizingKind, string> = {
  kelly: "50",
  percent: "5",
  dollars: "50",
  contracts: "100",
}

export const moneyTexts = (
  money: MoneySettings,
  limits: RiskLimits
): MoneyTexts => ({
  bankroll: limitText(BANKROLL_FIELD, money.bankroll),
  sizing: money.sizing.kind,
  amounts: {
    ...FIRST_AMOUNTS,
    [money.sizing.kind]: limitText(
      SIZING_FIELDS[money.sizing.kind],
      amountOf(money.sizing)
    ),
  },
  minTrade: limitText(MIN_TRADE_FIELD, money.minTrade),
  maxTrade:
    money.maxTrade === null ? "" : limitText(MAX_TRADE_FIELD, money.maxTrade),
  limits: limitTexts(limits),
})

/** The form filled in by a preset, for the account value that is typed in it. Null while that is no amount. */
export function presetTexts(
  name: MoneyPreset,
  texts: MoneyTexts,
  limits: RiskLimits
): MoneyTexts | null {
  const bankroll = parseLimit(BANKROLL_FIELD, texts.bankroll)
  if ("problem" in bankroll) return null
  // What was typed for the limits that a preset leaves alone stays.
  const typed = parseLimits(texts.limits)
  const preset = moneyPreset(
    name,
    bankroll.value,
    typed.ok ? typed.limits : limits
  )
  const filled = moneyTexts(preset.money, preset.limits)
  return {
    ...filled,
    amounts: { ...texts.amounts, kelly: filled.amounts.kelly },
  }
}

export interface MoneyProblems {
  bankroll?: string
  amount?: string
  minTrade?: string
  maxTrade?: string
  limits: Partial<Record<keyof RiskLimits, string>>
}

const CROSSED = "The largest trade is below the smallest one."

/** What a form of the trading settings may leave out. */
export interface MoneyRules {
  /** False for real money: its account is the one at Kalshi, so its value is no setting. */
  hasAccount?: boolean
  /** Whether an empty limit means no limit. A bot that is too old cannot read that. */
  mayBeOff?: boolean
}

/** The form as settings, or what is wrong with each field that is wrong. */
export function parseMoney(
  texts: MoneyTexts,
  { hasAccount = true, mayBeOff = true }: MoneyRules = {}
):
  | { ok: true; money: MoneySettings; limits: RiskLimits }
  | { ok: false; problems: MoneyProblems } {
  const bankroll = hasAccount
    ? parseLimit(BANKROLL_FIELD, texts.bankroll)
    : { value: 0 }
  const amount = parseLimit(
    SIZING_FIELDS[texts.sizing],
    texts.amounts[texts.sizing]
  )
  const minTrade = parseLimit(MIN_TRADE_FIELD, texts.minTrade)
  const maxTrade =
    texts.maxTrade.trim() === ""
      ? { value: null }
      : parseLimit(MAX_TRADE_FIELD, texts.maxTrade)
  const limits = parseLimits(texts.limits, mayBeOff)
  const isCrossed =
    "value" in minTrade &&
    "value" in maxTrade &&
    maxTrade.value !== null &&
    maxTrade.value < minTrade.value
  if (
    "value" in bankroll &&
    "value" in amount &&
    "value" in minTrade &&
    "value" in maxTrade &&
    !isCrossed &&
    limits.ok
  )
    return {
      ok: true,
      money: {
        bankroll: bankroll.value,
        sizing: sizingOf(texts.sizing, amount.value),
        minTrade: minTrade.value,
        maxTrade: maxTrade.value,
      },
      limits: limits.limits,
    }
  return {
    ok: false,
    problems: {
      ...("problem" in bankroll && { bankroll: bankroll.problem }),
      ...("problem" in amount && { amount: amount.problem }),
      ...("problem" in minTrade && { minTrade: minTrade.problem }),
      ...("problem" in maxTrade && { maxTrade: maxTrade.problem }),
      ...(isCrossed && { maxTrade: CROSSED }),
      limits: limits.ok ? {} : limits.problems,
    },
  }
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const hasOnly = (value: object, keys: readonly string[]): boolean =>
  Object.keys(value).length === keys.length &&
  keys.every((key) => Object.hasOwn(value, key))

/** The name of the number in each sizing. */
const SIZING_KEYS: Record<SizingKind, string> = {
  kelly: "fraction",
  percent: "percent",
  dollars: "dollars",
  contracts: "contracts",
}

/**
 * Why something that arrived over the network is no money settings: every
 * setting and nothing else, each within its bounds. Null when it is.
 *
 * @param hasAccount False for real money: there the account value has to be 0.
 */
export function moneyProblem(value: unknown, hasAccount = true): string | null {
  const broken = "The money settings are incomplete."
  if (
    !isRecord(value) ||
    !hasOnly(value, ["bankroll", "sizing", "minTrade", "maxTrade"])
  )
    return broken
  const { bankroll, sizing, minTrade, maxTrade } = value
  if (!isRecord(sizing)) return broken
  const kind = SIZING_KINDS.find((one) => one === sizing.kind)
  if (kind === undefined || !hasOnly(sizing, ["kind", SIZING_KEYS[kind]]))
    return broken
  if (typeof sizing[SIZING_KEYS[kind]] !== "number") return broken
  const given: [AmountField, unknown][] = [
    [hasAccount ? BANKROLL_FIELD : NO_BANKROLL, bankroll],
    [SIZING_FIELDS[kind], amountOf(sizing as MoneySizing)],
    [MIN_TRADE_FIELD, minTrade],
    ...(maxTrade === null
      ? []
      : [[MAX_TRADE_FIELD, maxTrade] as [AmountField, unknown]]),
  ]
  for (const [field, amount] of given) {
    const problem = limitProblem(field, amount)
    if (problem !== null) return `${field.label}: ${problem}`
  }
  return maxTrade !== null && (maxTrade as number) < (minTrade as number)
    ? CROSSED
    : null
}
