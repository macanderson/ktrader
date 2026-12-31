/**
 * The money settings as a person types them and as the bot reads them. The page
 * and the server use the same checks, like `limits.ts` does for the limits.
 *
 * Percentages are typed with up to two digits after the point and checked in
 * hundredths of a percent, so nothing is lost between the form and the bot.
 */
import type { BotControl, Micros, RiskLimits, Rule } from "@ktrader/core"
import { contractsText } from "@ktrader/core/orders"
import { canMoveCash, hasDefaultLimits, knowsMoveCash } from "@ktrader/core/bot"
import type {
  BotMoney,
  ExampleTrade,
  MoneyPreset,
  MoneyShares,
  MoneySizing,
  ShareName,
} from "@ktrader/core/money"
import {
  accountValue,
  DEFAULT_MONEY,
  edgeFollowing,
  exampleOf,
  exampleTrade,
  followsEdge,
  moneyPreset,
  movesCash,
  PAPER_LIMITS,
  REAL_LIMITS,
  REAL_MONEY,
  SHARE_NAMES,
} from "@ktrader/core/money"
import {
  predictionsBalance,
  sharedCapital,
} from "@ktrader/core/predictions-balance"
import { DOLLAR, MOST_CASH, qtyFromContracts } from "@ktrader/core/units"
import { cents, dollars, odds } from "@ktrader/ui/lib/format"

import type { BotReading, MoneySettings } from "./api"

export type { MoneySettings } from "./api"
import {
  type AmountField,
  isShareText,
  LIMIT_FIELDS,
  limitProblem,
  limitText,
  limitTexts,
  type LimitTexts,
  parseLimit,
  parseLimits,
  parseShare,
  shareProblem,
  shareText,
  shareWords,
  SUMS_ONLY,
} from "./limits"
import { paidDollars } from "./small-money"

export const BANKROLL_FIELD: AmountField = {
  label: "Account value",
  unit: "$",
  hint: "What the paper account starts with. A new value opens a new account.",
  kind: "dollars",
  min: DOLLAR,
  max: MOST_CASH,
}
/** The same with real money: the account is the one at Kalshi, and nothing is typed. */
const NO_BANKROLL: AmountField = { ...BANKROLL_FIELD, min: 0, max: 0 }
export const MIN_TRADE_FIELD: AmountField = {
  label: "Smallest trade",
  unit: "$",
  hint: "A smaller trade is raised to this. 0 turns it off.",
  kind: "dollars",
  min: 0,
  max: MOST_CASH,
}
export const MAX_TRADE_FIELD: AmountField = {
  label: "Largest trade",
  unit: "$",
  hint: "A larger trade is cut to this. Leave it empty for no cap.",
  kind: "dollars",
  min: 10_000,
  max: MOST_CASH,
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
    hint: "The Kelly stake grows with the edge: the better the odds against the price, the bigger the bet. 100% is the whole Kelly stake, and 50% is half of it.",
    kind: "percent",
    min: 1,
    // Any share above nothing. No trade can cost more than the cash in the account, and that is the only bound.
    max: Number.MAX_SAFE_INTEGER,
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
    max: MOST_CASH,
  },
  contracts: {
    choice: "The same number of contracts each time",
    label: "Contracts in each trade",
    unit: null,
    hint: "Whole contracts, at least 1. The other ways to size a trade also buy a part of a contract.",
    kind: "count",
    min: 1,
    // Every bot so far checks this number with `isCount` (packages/db/src/check.ts), and cannot read its commands above it.
    max: 2_147_483_647,
  },
}
export const SIZING_KINDS = Object.keys(SIZING_FIELDS) as SizingKind[]

/** How the stakes follow the measured edge: the two numbers of `EdgeFollowing`. */
export const PRIOR_ORDERS_FIELD: AmountField = {
  label: "Orders that the strategy's estimate counts for",
  unit: null,
  hint: "The bot starts from the edge that the strategy expects. That estimate weighs as much as this many settled orders. A larger number moves the stakes more slowly.",
  kind: "count",
  min: 0,
  max: 1_000_000,
}
export const HALF_LIFE_FIELD: AmountField = {
  label: "Days until a result counts half",
  unit: null,
  hint: "Older results fade, so the measure follows what the market does now.",
  kind: "count",
  min: 1,
  max: 36_500,
}

export const PRESET_NAMES: readonly { name: MoneyPreset; label: string }[] = [
  { name: "no_limits", label: "No limits" },
  { name: "steady", label: "Steady" },
  { name: "bold", label: "Bold" },
  { name: "all_in", label: "All in" },
]

/** What the preset "No limits" sets. A new account starts with it, and so does the account of every nightly test. */
export const NO_LIMITS_WORDS =
  "half of the Kelly stake, no smallest and no largest trade, and no loss limit"

/** What the presets set, said below their buttons. */
export const PRESET_WORDS = `No limits is what a new account starts with: ${NO_LIMITS_WORDS}. Steady sets a quarter of the Kelly stake, a largest trade of 10% of the account, and a loss limit of 20% a day. Bold sets half of the Kelly stake, a largest trade of 25%, and a loss limit of 50% a day. All in sets the whole Kelly stake, and a trade and a loss up to the whole account. Each of these three also sets a smallest trade and the other loss limits, and the fields show all of it.`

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

/** The settings and limits there are. While none are stored they are what the next start sets. */
export function settingsNow({
  control: { mode, money, limits },
}: {
  control: Pick<BotControl, "mode" | "money" | "limits">
}): { money: BotMoney; limits: RiskLimits } {
  const isReal = mode === "live"
  // Limits that nobody chose make way for the ones that go with the first settings.
  const first = isReal ? REAL_LIMITS : PAPER_LIMITS
  return {
    money: money ?? (isReal ? REAL_MONEY : DEFAULT_MONEY),
    limits: money === null && hasDefaultLimits(limits) ? first : limits,
  }
}

/** Whether the settings hold a smallest or a largest trade, as a sum or as a share of the account. */
export const hasBounds = ({
  minTrade,
  maxTrade,
  shares = {},
}: Pick<BotMoney, "minTrade" | "maxTrade" | "shares">): boolean =>
  minTrade > 0 ||
  maxTrade !== null ||
  shares.minTrade !== undefined ||
  shares.maxTrade !== undefined

/** The smallest and the largest trade as one sentence: sums, shares of the account, or none. */
export function boundsSentence({
  minTrade,
  maxTrade,
  shares = {},
}: Pick<BotMoney, "minTrade" | "maxTrade" | "shares">): string {
  const least =
    shares.minTrade !== undefined
      ? shareWords("minTrade", shares.minTrade)
      : minTrade > 0
        ? dollars(minTrade)
        : null
  const most =
    shares.maxTrade !== undefined
      ? shareWords("maxTrade", shares.maxTrade)
      : maxTrade !== null
        ? dollars(maxTrade)
        : null
  if (least === null)
    return most === null
      ? "There is no smallest and no largest trade."
      : `A trade is ${most} at most.`
  return most === null
    ? `A trade is ${least} at least.`
    : `A trade is ${least} at least and ${most} at most.`
}

/** What the settings do with the edge that the trades brought in, as a sentence. Empty where no stake follows it. */
export const followsSentence = (
  money: Pick<BotMoney, "sizing" | "edge">
): string =>
  followsEdge(money)
    ? "The stake follows the edge that the bot's own trades bring in."
    : ""

/** A bound of a trade as a short value with a line below it: "$250.00", "10%" and "Of the account", or `none`. */
export function boundWords(
  name: "minTrade" | "maxTrade",
  { minTrade, maxTrade, shares = {} }: MoneySettings,
  none: string
): { value: string; note?: string } {
  const share = shares[name]
  if (share !== undefined)
    return { value: shareText(share), note: "Of the account" }
  const sum = name === "minTrade" ? minTrade : maxTrade
  return { value: sum === null || sum === 0 ? none : dollars(sum) }
}

/**
 * What the account behind the page is worth, by the bot's last word: the sum that it
 * works its stakes out from, or for an older bot its cash and what is open at cost. Before the bot has said anything, a paper account is
 * worth what it starts with. Null for real money while the bot reports nothing in it.
 */
export function worthOf({
  side,
  status,
  control,
}: Pick<BotReading, "side" | "status" | "control">): Micros | null {
  if (!status)
    return side === "paper" ? settingsNow({ control }).money.bankroll : null
  const worth = status.worth ?? accountValue(status.cash, status.positions)
  // An account at Kalshi that the bot has not read yet looks empty here. So nothing is no size to work from.
  return side === "real" && worth <= 0 ? null : worth
}

/**
 * How the page names that sum. It is the account only when it is all of it: the bot
 * works its stakes out from less while it can't use a part of the balance yet.
 */
export function worthLabel(
  reading: Pick<BotReading, "side" | "status" | "control">
): string {
  const worth = worthOf(reading)
  if (worth === null) return "An account of"
  const { status } = reading
  if (status === null) return "The account now"
  if (sharedCapital(status)) return "Its share now"
  const balance = predictionsBalance(status)
  return balance === null || balance - worth >= DOLLAR / 100
    ? "What the bot can use now"
    : "The account now"
}

/** One line of the example: an account of some size, and what the settings make of the example there. */
export interface NextTrade extends ExampleTrade {
  worth: Micros
}

/**
 * What the next trade would be by these settings, at the account's size and at
 * ten and a hundred times that, as far as such an account can be counted. The
 * example is an order of `rule`, so it may pay what that rule lets an order pay.
 *
 * @param edge The share of the expected edge that arrived, as the bot reports it. 1 while it reports none.
 */
export function nextTrades(
  money: MoneySettings,
  limits: RiskLimits,
  worth: Micros,
  rule: Rule,
  edge = 1
): NextTrade[] {
  const example = exampleOf(rule)
  return [1, 10, 100]
    .map((times) => worth * times)
    .filter((then) => then <= MOST_CASH)
    .map((then) => ({
      worth: then,
      ...exampleTrade({ ...money, openedTs: 0 }, limits, then, example, {
        edge,
      }),
    }))
}

/** The example in a few words: what is on offer, what the strategy thinks of it, and what the order may pay. */
export function exampleWords(rule: Rule): string {
  const { price, odds: chance, atMost = price } = exampleOf(rule)
  const pays = atMost > price ? `, pays up to ${cents(atMost)}` : ""
  return `Example: YES at ${cents(price)}, worth ${odds(chance)} to the strategy${pays}`
}

/** A line of the example in words: "12.66 contracts for $10.27", "0.01 contracts for under 1¢", or that no order would leave. */
export const nextTradeWords = ({ contracts, cost }: ExampleTrade): string =>
  contracts === 0
    ? "No trade"
    : `${contractsText(qtyFromContracts(contracts))} ${contracts === 1 ? "contract" : "contracts"} for ${paidDollars(cost)}`

/** Whether these settings hold something that only a bot from the time of shares can read. */
export const needsShares = (
  money: Pick<BotMoney, "shares" | "edge">
): boolean => money.shares !== undefined || money.edge !== undefined

/** Whether these settings hold something that only a bot can read which moves cash between Kalshi's exchanges. */
export const needsMoveCash = (money: Pick<BotMoney, "moveCash">): boolean =>
  money.moveCash !== undefined

/**
 * Whether the settings of the bot with real money have the switch for it. Where Kalshi
 * lets the bot move nothing it is there only while it is off, to switch it on again: the
 * bot cannot go back to a version that does not read it before that.
 */
export const hasMoveCash = (
  status: Parameters<typeof canMoveCash>[0],
  money: Pick<BotMoney, "moveCash">
): boolean =>
  canMoveCash(status) || (knowsMoveCash(status) && needsMoveCash(money))

/** What the settings do with the cash on Kalshi's other exchanges, as a sentence. */
export const moveCashSentence = (money: Pick<BotMoney, "moveCash">): string =>
  movesCash(money)
    ? "The bot moves the account's cash to the part of Kalshi where it trades."
    : "The bot leaves the cash in other parts of the Kalshi account where it is."

/** Everything in the form of the trading settings, as typed. */
export interface MoneyTexts {
  bankroll: string
  sizing: SizingKind
  /** What was typed for each way to size, so that a look at another one loses nothing. */
  amounts: Record<SizingKind, string>
  /** A sum, "25", or a share of the account, "2%". */
  minTrade: string
  /** Empty for no cap. A sum or a share of the account. */
  maxTrade: string
  /** Each loss limit is a sum or a share of the account as well. */
  limits: LimitTexts
  /** Whether a stake by the edge follows the edge that the trades brought in. */
  follows: boolean
  priorOrders: string
  halfLifeDays: string
  /** Whether the bot brings the cash in other parts of the Kalshi account to the one where it trades. */
  movesCash: boolean
}

/** What the fields say when another way to size is picked for the first time. */
const FIRST_AMOUNTS: Record<SizingKind, string> = {
  kelly: "50",
  percent: "5",
  dollars: "50",
  contracts: "100",
}

export function moneyTexts(
  money: MoneySettings,
  limits: RiskLimits
): MoneyTexts {
  const { shares = {} } = money
  const edge = edgeFollowing(money)
  return {
    bankroll: limitText(BANKROLL_FIELD, money.bankroll),
    sizing: money.sizing.kind,
    amounts: {
      ...FIRST_AMOUNTS,
      [money.sizing.kind]: limitText(
        SIZING_FIELDS[money.sizing.kind],
        amountOf(money.sizing)
      ),
    },
    minTrade:
      shares.minTrade === undefined
        ? limitText(MIN_TRADE_FIELD, money.minTrade)
        : shareText(shares.minTrade),
    maxTrade:
      shares.maxTrade !== undefined
        ? shareText(shares.maxTrade)
        : money.maxTrade === null
          ? ""
          : limitText(MAX_TRADE_FIELD, money.maxTrade),
    limits: limitTexts(limits, shares),
    follows: edge.follows,
    priorOrders: limitText(PRIOR_ORDERS_FIELD, edge.priorOrders),
    halfLifeDays: limitText(HALF_LIFE_FIELD, edge.halfLifeDays),
    movesCash: movesCash(money),
  }
}

/** What a form of the trading settings may leave out, and what the bot behind it can read. */
export interface MoneyRules {
  /** False for real money: its account is the one at Kalshi, so its value is no setting. */
  hasAccount?: boolean
  /** Whether an empty limit means no limit. A bot that is too old cannot read that. */
  mayBeOff?: boolean
  /** Whether an amount may be a share of the account, and whether the edge following is a setting. A bot that is too old reads neither. */
  mayBeShare?: boolean
  /** Whether moving cash inside the Kalshi account is a setting: with real money, for a bot that can do it. */
  mayMoveCash?: boolean
}

/**
 * The form filled in by a preset. Its amounts are shares of the account for a
 * bot that reads shares. For an older one they are sums, worked out for the
 * account value that is typed.
 *
 * Null while a sum is asked for and the account value in the form is no amount.
 */
export function presetTexts(
  name: MoneyPreset,
  texts: MoneyTexts,
  limits: RiskLimits,
  { hasAccount = true, mayBeShare = true }: MoneyRules = {}
): MoneyTexts | null {
  const bankroll = hasAccount
    ? parseLimit(BANKROLL_FIELD, texts.bankroll)
    : { value: 0 }
  // Shares need no account value, so a field that is still wrong there does not stand in the way.
  if ("problem" in bankroll && !mayBeShare) return null
  const typed = parseLimits(texts.limits, true, mayBeShare)
  const preset = moneyPreset(
    name,
    "value" in bankroll ? bankroll.value : 0,
    typed.ok ? typed.limits : limits,
    mayBeShare ? "shares" : "sums"
  )
  const filled = moneyTexts(preset.money, preset.limits)
  return {
    ...filled,
    // What was typed for the limits that a preset leaves alone stays, whatever the other fields hold.
    limits: {
      ...filled.limits,
      maxOpenOrders: texts.limits.maxOpenOrders,
      maxOrdersPerMinute: texts.limits.maxOrdersPerMinute,
      maxQuoteAgeMs: texts.limits.maxQuoteAgeMs,
      minSecondsToClose: texts.limits.minSecondsToClose,
    },
    // A preset says nothing about the account, the other ways to size, the edge following, or moving cash.
    bankroll: texts.bankroll,
    amounts: { ...texts.amounts, kelly: filled.amounts.kelly },
    follows: texts.follows,
    priorOrders: texts.priorOrders,
    halfLifeDays: texts.halfLifeDays,
    movesCash: texts.movesCash,
  }
}

export interface MoneyProblems {
  bankroll?: string
  amount?: string
  minTrade?: string
  maxTrade?: string
  priorOrders?: string
  halfLifeDays?: string
  limits: Partial<Record<keyof RiskLimits, string>>
}

const CROSSED = "The largest trade is below the smallest one."

type Bound = { value: number | null } | { share: number } | { problem: string }

/** A bound of a trade as typed: a sum, or a share of the account with a percent sign. */
const parseBound = (
  field: AmountField,
  typed: string,
  mayBeShare: boolean
): Bound =>
  !isShareText(typed)
    ? parseLimit(field, typed)
    : mayBeShare
      ? parseShare(typed)
      : { problem: SUMS_ONLY }

/** Whether the largest trade is below the smallest one. A sum and a share cannot be compared without the account, so they never are. */
const isCrossed = (least: Bound, most: Bound): boolean =>
  ("value" in least &&
    "value" in most &&
    least.value !== null &&
    most.value !== null &&
    most.value < least.value) ||
  ("share" in least && "share" in most && most.share < least.share)

/** The form as settings, or what is wrong with each field that is wrong. */
export function parseMoney(
  texts: MoneyTexts,
  {
    hasAccount = true,
    mayBeOff = true,
    mayBeShare = true,
    mayMoveCash = false,
  }: MoneyRules = {}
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
  const minTrade = parseBound(MIN_TRADE_FIELD, texts.minTrade, mayBeShare)
  const maxTrade: Bound =
    texts.maxTrade.trim() === ""
      ? { value: null }
      : parseBound(MAX_TRADE_FIELD, texts.maxTrade, mayBeShare)
  const limits = parseLimits(texts.limits, mayBeOff, mayBeShare)
  // An older bot has no such setting, so nothing is read and nothing is sent.
  const priorOrders = mayBeShare
    ? parseLimit(PRIOR_ORDERS_FIELD, texts.priorOrders)
    : { value: 0 }
  const halfLifeDays = mayBeShare
    ? parseLimit(HALF_LIFE_FIELD, texts.halfLifeDays)
    : { value: 0 }
  const crossed = isCrossed(minTrade, maxTrade)
  if (
    "value" in bankroll &&
    "value" in amount &&
    !("problem" in minTrade) &&
    !("problem" in maxTrade) &&
    "value" in priorOrders &&
    "value" in halfLifeDays &&
    !crossed &&
    limits.ok
  ) {
    const shares: MoneyShares = {
      ...("share" in minTrade && { minTrade: minTrade.share }),
      ...("share" in maxTrade && { maxTrade: maxTrade.share }),
      ...limits.shares,
    }
    return {
      ok: true,
      money: {
        bankroll: bankroll.value,
        sizing: sizingOf(texts.sizing, amount.value),
        // A share takes the place of the sum of the same name, so that sum is not set.
        minTrade: "value" in minTrade ? (minTrade.value ?? 0) : 0,
        maxTrade: "value" in maxTrade ? maxTrade.value : null,
        ...(Object.keys(shares).length > 0 && { shares }),
        ...(mayBeShare && {
          edge: {
            follows: texts.follows,
            priorOrders: priorOrders.value,
            halfLifeDays: halfLifeDays.value,
          },
        }),
        // On is what settings without it mean.
        ...(mayMoveCash && !texts.movesCash && { moveCash: false }),
      },
      limits: limits.limits,
    }
  }
  return {
    ok: false,
    problems: {
      ...("problem" in bankroll && { bankroll: bankroll.problem }),
      ...("problem" in amount && { amount: amount.problem }),
      ...("problem" in minTrade && { minTrade: minTrade.problem }),
      ...("problem" in maxTrade && { maxTrade: maxTrade.problem }),
      ...(crossed && { maxTrade: CROSSED }),
      ...("problem" in priorOrders && { priorOrders: priorOrders.problem }),
      ...("problem" in halfLifeDays && {
        halfLifeDays: halfLifeDays.problem,
      }),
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

/** The names of the amounts that can be shares, as the form calls them. */
const SHARE_LABELS: Record<ShareName, string> = {
  minTrade: MIN_TRADE_FIELD.label,
  maxTrade: MAX_TRADE_FIELD.label,
  ...(Object.fromEntries(
    LIMIT_FIELDS.map(({ key, label }) => [key, label])
  ) as Record<Exclude<ShareName, "minTrade" | "maxTrade">, string>),
}

/** Why something is no set of shares of the account. Null when it is one. */
function sharesProblem(value: unknown): string | null {
  if (!isRecord(value)) return "The shares of the account are damaged."
  for (const [name, share] of Object.entries(value)) {
    const known = SHARE_NAMES.find((one) => one === name)
    if (known === undefined)
      return `"${name}" is no amount that can be a share of the account.`
    const problem = shareProblem(share)
    if (problem !== null) return `${SHARE_LABELS[known]}: ${problem}`
  }
  const { minTrade, maxTrade } = value
  return typeof minTrade === "number" &&
    typeof maxTrade === "number" &&
    maxTrade < minTrade
    ? CROSSED
    : null
}

/** Why something is no setting for the edge following. Null when it is one. */
function edgeProblem(value: unknown): string | null {
  if (
    !isRecord(value) ||
    !hasOnly(value, ["follows", "priorOrders", "halfLifeDays"]) ||
    typeof value.follows !== "boolean"
  )
    return "The setting for the measured edge is incomplete."
  const given: [AmountField, unknown][] = [
    [PRIOR_ORDERS_FIELD, value.priorOrders],
    [HALF_LIFE_FIELD, value.halfLifeDays],
  ]
  for (const [field, amount] of given) {
    const problem = limitProblem(field, amount)
    if (problem !== null) return `${field.label}: ${problem}`
  }
  return null
}

/** What every set of money settings holds, and what one for a newer bot may hold as well. */
const MONEY_KEYS = ["bankroll", "sizing", "minTrade", "maxTrade"]
const NEWER_KEYS = ["shares", "edge", "moveCash"]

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
    !MONEY_KEYS.every((key) => Object.hasOwn(value, key)) ||
    !Object.keys(value).every(
      (key) => MONEY_KEYS.includes(key) || NEWER_KEYS.includes(key)
    )
  )
    return broken
  const { bankroll, sizing, minTrade, maxTrade, shares, edge, moveCash } = value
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
  if (maxTrade !== null && (maxTrade as number) < (minTrade as number))
    return CROSSED
  if (moveCash !== undefined && (hasAccount || typeof moveCash !== "boolean"))
    return "Only a bot with real money moves cash, and the setting is on or off."
  return (
    (shares === undefined ? null : sharesProblem(shares)) ??
    (edge === undefined ? null : edgeProblem(edge))
  )
}
