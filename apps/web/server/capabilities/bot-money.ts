/**
 * The size of a bot's trades and its limits, as they will be: what is stored now with what
 * was asked. Nothing here reads or writes.
 */
import type { Why } from "@ktrader/capabilities/why"
import type { RiskLimits } from "@ktrader/core"
import {
  knowsMoney,
  knowsMoveCash,
  knowsShares,
  usesMoney,
} from "@ktrader/core"
import type { EdgeFollowing } from "@ktrader/core/edge-track"
import type { MoneyShares } from "@ktrader/core/money"
import { edgeFollowing } from "@ktrader/core/money"
import { DOLLAR, qtyFromContracts, qtyToContracts } from "@ktrader/core/units"
import type { BotCommand, BotReading } from "../../app/bot/api"
import { isLossShare, LIMIT_FIELDS, limitProblem } from "../../app/bot/limits"
import {
  hasMoveCash,
  moneyProblem,
  needsMoveCash,
  needsShares,
  settingsNow,
} from "../../app/bot/money"
import {
  NO_MOVES_THERE,
  OLD_FOR_MOVE_CASH,
  OLD_FOR_SHARES,
} from "../../app/bot/words"
import type { Answer } from "../http"
import { sizingOf } from "./backtests"
import { type Changes, no, yes } from "./handler"
import { limitNow } from "./plain"
import { type Detail, detail } from "./change-words"

type LimitsAsked = Parameters<Changes["bot_set_limits"]["prepare"]>[0]["limits"]
const SCALE = { dollars: DOLLAR, count: 1, seconds: 1 } as const
const LIMIT_OF: Record<
  Exclude<keyof LimitsAsked, `${string}Percent`>,
  { key: keyof RiskLimits; scale: number | null }
> = {
  // Kept in contracts, with their hundredths.
  maxOrderContracts: { key: "maxOrderContracts", scale: null },
  maxMarketLossDollars: { key: "maxMarketLoss", scale: SCALE.dollars },
  maxOpenLossDollars: { key: "maxOpenLoss", scale: SCALE.dollars },
  maxDailyLossDollars: { key: "maxDailyLoss", scale: SCALE.dollars },
  maxTotalLossDollars: { key: "maxTotalLoss", scale: SCALE.dollars },
  maxDrawdownDollars: { key: "maxDrawdown", scale: SCALE.dollars },
  maxOpenOrders: { key: "maxOpenOrders", scale: SCALE.count },
  maxOrdersPerMinute: { key: "maxOrdersPerMinute", scale: SCALE.count },
  maxQuoteAgeSeconds: { key: "maxQuoteAgeMs", scale: 1_000 },
  minSecondsToClose: { key: "minSecondsToClose", scale: SCALE.seconds },
}

const SHARE_OF = {
  maxMarketLossPercent: "maxMarketLoss",
  maxOpenLossPercent: "maxOpenLoss",
  maxDailyLossPercent: "maxDailyLoss",
  maxTotalLossPercent: "maxTotalLoss",
  maxDrawdownPercent: "maxDrawdown",
} as const satisfies Partial<Record<keyof LimitsAsked, keyof RiskLimits>>

const TWICE = no(
  400,
  "bad_limits",
  "Give an amount in dollars or as a percent of the account, not both."
)

/** Percent as the share that the bot reads: 5 is 0.05. */
const share = (percent: number): number => Math.round(percent * 100) / 10_000

/**
 * The amounts of money with some of them changed. A sum and a share of the account take
 * each other's place, as on the Bot page.
 */
function withLimits(
  now: { limits: RiskLimits; shares?: MoneyShares },
  asked: LimitsAsked = {}
): Answer<{ limits: RiskLimits; shares: MoneyShares }> {
  const limits: Record<string, number | null> = { ...now.limits }
  const shares: MoneyShares = { ...now.shares }
  for (const [name, { key, scale }] of Object.entries(LIMIT_OF)) {
    const value = asked[name as keyof typeof LIMIT_OF]
    if (value === undefined) continue
    const field = LIMIT_FIELDS.find((one) => one.key === key)
    const stored =
      value === null
        ? null
        : scale === null
          ? qtyToContracts(qtyFromContracts(value))
          : Math.round(value * scale)
    const problem =
      stored === null || !field ? null : limitProblem(field, stored)
    if (problem !== null)
      return no(400, "bad_limits", `${field?.label}: ${problem}`)
    limits[key] = stored
    if (isLossShare(key)) delete shares[key]
  }
  for (const [name, key] of Object.entries(SHARE_OF)) {
    const percent = asked[name as keyof typeof SHARE_OF]
    if (percent === undefined) continue
    if (asked[`${key}Dollars`] != null) return TWICE
    limits[key] = null
    shares[key] = share(percent)
  }
  return yes({ limits: limits as unknown as RiskLimits, shares })
}

export const limitChanges = (
  from: { limits: RiskLimits; shares?: MoneyShares },
  to: { limits: RiskLimits; shares?: MoneyShares }
): Detail[] =>
  LIMIT_FIELDS.flatMap((field) => {
    const [before, after] = [from, to].map((one) =>
      limitNow(field, one.limits, one.shares)
    )
    return before === after
      ? []
      : [detail(field.label, `From ${before} to ${after}`)]
  })

/** The money settings as they will be, from what is there and what was asked. */
export function nextMoney(
  input: Omit<
    Parameters<Changes["bot_set_money"]["prepare"]>[0],
    "bot" | keyof Why
  >,
  reading: BotReading
): Answer<Extract<BotCommand, { kind: "money" }>> {
  const { sizing, followsEdge } = input
  const { side } = reading
  const now = settingsNow(reading)
  const newAccount = input.paperAccountDollars !== undefined
  if (newAccount && side === "real")
    return no(
      400,
      "bad_money",
      "With real money the account is the one at Kalshi, so there is none to open."
    )
  const limited = withLimits(
    { limits: now.limits, shares: now.money.shares },
    input.limits
  )
  if (!limited.ok) return limited
  const { limits, shares } = limited.value

  let { minTrade, maxTrade } = now.money
  if (input.minTradeDollars !== undefined) {
    if (input.minTradePercent !== undefined) return TWICE
    minTrade = Math.round(input.minTradeDollars * DOLLAR)
    delete shares.minTrade
  }
  if (input.maxTradeDollars !== undefined) {
    if (input.maxTradePercent !== undefined && input.maxTradeDollars !== null)
      return TWICE
    maxTrade =
      input.maxTradeDollars === null
        ? null
        : Math.round(input.maxTradeDollars * DOLLAR)
    delete shares.maxTrade
  }
  if (input.minTradePercent !== undefined) {
    minTrade = 0
    shares.minTrade = share(input.minTradePercent)
  }
  if (input.maxTradePercent !== undefined) {
    maxTrade = null
    shares.maxTrade = share(input.maxTradePercent)
  }
  const edge = followsEdge
    ? { ...edgeFollowing(now.money), ...followsEdge }
    : now.money.edge
  const moves = input.movesCash ?? now.money.moveCash ?? true
  if (input.movesCash !== undefined && side === "paper")
    return no(400, "bad_money", "Only the bot with real money moves cash.")
  const next = {
    bankroll:
      side === "real"
        ? 0
        : newAccount
          ? Math.round((input.paperAccountDollars ?? 0) * DOLLAR)
          : now.money.bankroll,
    sizing: sizing ? sizingOf(sizing) : now.money.sizing,
    minTrade,
    maxTrade,
    ...(Object.keys(shares).length > 0 && { shares }),
    ...(edge && { edge }),
    ...(!moves && { moveCash: false }),
  }
  const problem = moneyProblem(next, side === "paper")
  if (problem !== null) return no(400, "bad_money", problem)
  if (needsShares(next) && !knowsShares(reading.status))
    return no(409, "old_bot", OLD_FOR_SHARES)
  if (
    (needsMoveCash(next) || input.movesCash !== undefined) &&
    !knowsMoveCash(reading.status)
  )
    return no(409, "old_bot", OLD_FOR_MOVE_CASH)
  if (input.movesCash !== undefined && !hasMoveCash(reading.status, now.money))
    return no(400, "bad_money", NO_MOVES_THERE)
  return yes({ kind: "money", money: next, limits, newAccount })
}

/**
 * The command for new limits alone. Where the trading settings are used, they hold the
 * shares of the account too, so the limits go with them.
 */
export function nextLimits(
  asked: LimitsAsked,
  reading: BotReading
): Answer<Extract<BotCommand, { kind: "money" | "limits" }>> {
  if (usesMoney(reading.control) && knowsMoney(reading.status))
    return nextMoney({ limits: asked }, reading)
  const next = withLimits(settingsNow(reading), asked)
  if (!next.ok) return next
  return Object.keys(next.value.shares).length > 0
    ? no(
        409,
        "sums_only",
        "This bot reads limits as sums in dollars only. Ask for dollars."
      )
    : yes({ kind: "limits", limits: next.value.limits })
}

export const sharesOf = (
  command: Extract<BotCommand, { kind: "money" | "limits" }>
): MoneyShares | undefined =>
  command.kind === "money" ? command.money.shares : undefined

export const edgeWords = ({
  follows,
  priorOrders,
  halfLifeDays,
}: EdgeFollowing) =>
  `${follows ? "Follows the measured edge" : "Does not follow the measured edge"}, estimate counts as ${priorOrders} orders, results count half after ${halfLifeDays} days`
