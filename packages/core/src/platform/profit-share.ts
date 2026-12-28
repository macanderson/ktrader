/**
 * ktrader's share of a customer's profit, worked out by the month.
 *
 * Each contract type of an account stands alone: it has its own rate, running total and
 * bill. A loss in one contract type does not lower the bill of another. Within one
 * contract type all bots and strategies are added together, losses included, and a loss
 * has to be earned back before a share is due again.
 */
import { isWhole } from "../go-live/values"
import type { Micros } from "../units"
import type { Price } from "./catalog"

/**
 * What the bots made under one price in one month. Only closed trades count, so a
 * position that is still open counts in the month in which it closes. Deposits and
 * withdrawals are not profit and do not belong in here.
 */
export interface ProfitPart {
  priceId: string
  /** Profit of the trades closed in the month, before fees. A loss is below zero. */
  tradeProfit: Micros
  /** What the exchange charged for these trades. Never below zero. */
  exchangeFees: Micros
  /** Corrections of earlier months. Above zero in the customer's profit, below zero in the customer's loss. */
  adjustments: Micros
  /** The rate in hundredths of a percent, as `resolveShare` gives it. Null and 0 both mean none. */
  shareBps: number | null
}

/** One month of one contract type of one account. */
export interface ProfitMonth {
  /** The highest running total that was ever reached. 0 at the start. */
  highWater: Micros
  /** The running total at the end of the month before. 0 at the start. */
  totalBefore: Micros
  parts: readonly ProfitPart[]
  /** The bot trading and strategy fees of this contract type for the month. Signals fees are left out. */
  flatFees: Micros
}

export interface ClosedMonth {
  netProfit: Micros
  /** The running total, to pass in as `totalBefore` next month. */
  total: Micros
  /** The profit that the share is taken from. */
  billable: Micros
  /** Rounded down to the cent, once, at the very end. */
  feeCents: number
  /** To pass in next month. */
  highWater: Micros
}

/** All of the profit, in hundredths of a percent. */
const FULL_SHARE = 10_000
const MICROS_PER_CENT = 10_000n

/**
 * The rate for one strategy of a bot. A strategy's own price may set a rate, and 0 there
 * means none. Otherwise the rate of the contract type counts, which is on the bot trading
 * price.
 *
 * @param strategyPrice Null for a customer's own rule.
 */
export const resolveShare = (
  botPrice: Pick<Price, "shareBps">,
  strategyPrice: Pick<Price, "shareBps"> | null
): number => strategyPrice?.shareBps ?? botPrice.shareBps ?? 0

/** What one part adds to the month's profit. */
export const partProfit = ({
  tradeProfit,
  exchangeFees,
  adjustments,
}: Omit<ProfitPart, "priceId" | "shareBps">): Micros =>
  tradeProfit - exchangeFees + adjustments

/** Closes a month. Throws when the inputs make no sense, because a wrong bill is worse than a late one. */
export function closeProfitMonth(month: ProfitMonth): ClosedMonth {
  check(month)
  const { highWater, totalBefore, parts, flatFees } = month
  const netProfit =
    parts.reduce((sum, part) => sum + partProfit(part), 0) - flatFees
  const total = totalBefore + netProfit
  const billable = Math.max(0, total - highWater)
  if (![netProfit, total, billable].every(isWhole))
    throw new Error("The amounts are too large to add up exactly.")
  return {
    netProfit,
    total,
    billable,
    feeCents: feeOf(billable, parts),
    highWater: Math.max(highWater, total),
  }
}

/**
 * The parts can have different rates. The one that counts is their average, weighted by
 * the profit of each part, and a part without a profit has no weight. The product is far
 * larger than what a number holds exactly, so it is worked out with big integers.
 */
function feeOf(billable: Micros, parts: readonly ProfitPart[]): number {
  let weight = 0n
  let weighted = 0n
  for (const part of parts) {
    const profit = partProfit(part)
    if (profit <= 0) continue
    weight += BigInt(profit)
    weighted += BigInt(profit) * BigInt(part.shareBps ?? 0)
  }
  if (weight === 0n) return 0
  return Number(
    (BigInt(billable) * weighted) /
      (weight * BigInt(FULL_SHARE) * MICROS_PER_CENT)
  )
}

function check({ highWater, totalBefore, parts, flatFees }: ProfitMonth): void {
  const isCharge = (value: Micros): boolean => isWhole(value) && value >= 0
  if (!isWhole(highWater) || !isWhole(totalBefore))
    throw new Error("The running totals have to be whole amounts.")
  if (highWater < Math.max(0, totalBefore))
    throw new Error("The highest total cannot be below zero or below the last.")
  if (!isCharge(flatFees))
    throw new Error("The flat fees have to be a whole amount, zero or more.")
  for (const part of parts) {
    const { priceId, tradeProfit, exchangeFees, adjustments, shareBps } = part
    if (
      !isWhole(tradeProfit) ||
      !isWhole(adjustments) ||
      !isCharge(exchangeFees) ||
      !isWhole(partProfit(part))
    )
      throw new Error(`The amounts under the price ${priceId} make no sense.`)
    if (shareBps !== null && !(isCharge(shareBps) && shareBps <= FULL_SHARE))
      throw new Error(`The share of the price ${priceId} makes no sense.`)
  }
}
