/**
 * How much money the bot trades with, and how it picks the size of each trade.
 *
 * The strategy decides what to buy, and at what price. This is the owner's side
 * of it: the money in the paper account, the way a trade is sized, and the
 * smallest and the largest trade. Changing it makes no other strategy, so the
 * frozen rule and its checksum stay as they are.
 */
import { tradeFee } from "./fees"
import type { FeeSchedule } from "./market"
import type { OrderRequest, Position, RiskLimits } from "./orders"
import type { EntrySizer } from "./rules/signal"
import { entryCost, kellyShare } from "./rules/signal"
import { CONTRACT, cost, DOLLAR, opposite } from "./units"
import type { Micros } from "./units"

export type MoneySizing =
  /** By the edge: a share of the Kelly stake, which grows with how far the odds beat the price. 1 is all of it. */
  | { kind: "kelly"; fraction: number }
  /** A percentage of what the account is worth at that moment. */
  | { kind: "percent"; percent: number }
  /** The same money in every trade. */
  | { kind: "dollars"; dollars: Micros }
  /** The same number of contracts in every trade. */
  | { kind: "contracts"; contracts: number }

export interface BotMoney {
  /** What a new paper account starts with. */
  bankroll: Micros
  /** When the owner last asked for a new account. 0 keeps the account there is. */
  openedTs: number
  sizing: MoneySizing
  /** A smaller stake is raised to this. */
  minTrade: Micros
  /** A larger stake is cut to this. Null for no such cap. */
  maxTrade: Micros | null
}

/** What an order that opens a position costs at its own price, with the fee of one that trades at once. */
export function stakeOf(
  { book, price, qty }: Pick<OrderRequest, "book" | "price" | "qty">,
  fees: FeeSchedule
): Micros {
  const paid = book === "bid" ? price : opposite(price)
  return cost(paid, qty) + tradeFee(paid, qty, fees, "taker")
}

/** Half of the Kelly stake, on the thousand dollars that the paper account has always started with. */
export const DEFAULT_MONEY: BotMoney = {
  bankroll: 1_000 * DOLLAR,
  openedTs: 0,
  sizing: { kind: "kelly", fraction: 0.5 },
  minTrade: 10 * DOLLAR,
  maxTrade: 250 * DOLLAR,
}

/** The limits that go with `DEFAULT_MONEY`: wide enough for its largest trade, and for the loss of the whole account. */
export const PAPER_LIMITS: RiskLimits = {
  maxOrderContracts: 10_000,
  maxMarketLoss: 250 * DOLLAR,
  maxOpenLoss: 500 * DOLLAR,
  maxDailyLoss: 500 * DOLLAR,
  maxTotalLoss: 1_000 * DOLLAR,
  maxDrawdown: 1_000 * DOLLAR,
  maxOrdersPerMinute: 60,
  maxOpenOrders: 20,
  maxQuoteAgeMs: 5_000,
  minSecondsToClose: 5,
}

/** What an account is worth: its cash, and what is open at what it cost. */
export const accountValue = (
  cash: Micros,
  open: readonly Pick<Position, "cost">[]
): Micros => open.reduce((sum, one) => sum + one.cost, cash)

/**
 * Sizes every entry by the owner's settings instead of the size in the rule.
 * The strategy has already decided to buy, so a stake below the smallest trade
 * is raised to it. When the two bounds leave no whole number of contracts, the
 * upper one holds.
 *
 * A Kelly stake is what one result may cost, however many trades it takes to get
 * there. So what is already held on the same side of the same contract comes off
 * it. Without that, a rule that buys every minute would bet it many times over.
 *
 * @param worth What the account is worth right now, so that stakes grow and shrink with it.
 */
export const moneySizer =
  (money: BotMoney, worth: Micros): EntrySizer =>
  (rule, side, price, view) => {
    const { sizing, minTrade, maxTrade } = money
    const each = entryCost(rule, price, view) * CONTRACT
    // A hair above, so that a stake that buys exactly ten does not buy nine.
    const buys = (stake: Micros): number => Math.floor(stake / each + 1e-9)
    let wanted: number
    switch (sizing.kind) {
      case "contracts":
        wanted = sizing.contracts
        break
      case "dollars":
        wanted = buys(sizing.dollars)
        break
      case "percent":
        wanted = buys((worth * sizing.percent) / 100)
        break
      case "kelly": {
        const { qty, cost: paid } = view.position
        const held = side === "yes" ? qty > 0 : qty < 0
        const stake =
          kellyShare(rule, side, price, view) * sizing.fraction * worth
        wanted = buys(stake - (held ? paid : 0))
        break
      }
    }
    const least = Math.ceil(minTrade / each - 1e-9)
    const most = maxTrade === null ? Infinity : buys(maxTrade)
    const contracts = Math.min(Math.max(wanted, least), most)
    return contracts >= 1 ? contracts * CONTRACT : 0
  }

/** Why these settings make no sense together, as one sentence each. The bot can trade with them, but it would trade less than they say. */
export function moneyWarnings(money: BotMoney, limits: RiskLimits): string[] {
  const { bankroll, sizing, minTrade, maxTrade } = money
  const largest = Math.max(
    minTrade,
    sizing.kind === "dollars" ? sizing.dollars : 0
  )
  const caps: [limit: Micros, name: string][] = [
    [limits.maxMarketLoss, "loss on one market"],
    [limits.maxOpenLoss, "loss on everything open"],
    [limits.maxDailyLoss, "loss in a day"],
    [limits.maxTotalLoss, "loss in one run"],
    [limits.maxDrawdown, "fall from the best point"],
  ]
  return [
    ...(largest > bankroll
      ? ["One trade is larger than the whole account."]
      : []),
    ...(maxTrade !== null && largest > maxTrade
      ? ["The largest trade is smaller than the size you chose."]
      : []),
    ...caps.flatMap(([limit, name]) =>
      limit < largest
        ? [`The limit for the ${name} is smaller than one trade.`]
        : []
    ),
  ]
}
