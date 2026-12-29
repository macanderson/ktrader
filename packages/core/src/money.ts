/**
 * How much money the bot trades with, and how it picks the size of each trade.
 *
 * The strategy decides what to buy, and at what price. This is the owner's side
 * of it: the money in the paper account, the way a trade is sized, and the
 * smallest and the largest trade. For real money the account is the one at Kalshi. Changing it makes no other strategy, so the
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
  /** What a new paper account starts with. 0 for real money: there it is the money at Kalshi. */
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

const MOST_CONTRACTS = 10_000

/** The limits that go with `DEFAULT_MONEY`: wide enough for its largest trade, and for the loss of the whole account. */
export const PAPER_LIMITS = {
  maxOrderContracts: MOST_CONTRACTS,
  maxMarketLoss: 250 * DOLLAR,
  maxOpenLoss: 500 * DOLLAR,
  maxDailyLoss: 500 * DOLLAR,
  maxTotalLoss: 1_000 * DOLLAR,
  maxDrawdown: 1_000 * DOLLAR,
  maxOrdersPerMinute: 60,
  maxOpenOrders: 20,
  maxQuoteAgeMs: 5_000,
  minSecondsToClose: 5,
} satisfies RiskLimits

/** What the real-money bot starts out with. Ten contracts a trade, whatever they cost. */
export const REAL_MONEY: BotMoney = {
  bankroll: 0,
  openedTs: 0,
  sizing: { kind: "contracts", contracts: 10 },
  minTrade: 0,
  maxTrade: null,
}

/** The limits that go with `REAL_MONEY`. The owner can change each of them or take it away. */
export const REAL_LIMITS: RiskLimits = {
  maxOrderContracts: 10,
  maxMarketLoss: null,
  maxOpenLoss: null,
  maxDailyLoss: 60 * DOLLAR,
  maxTotalLoss: null,
  maxDrawdown: null,
  maxOrdersPerMinute: null,
  maxOpenOrders: null,
  maxQuoteAgeMs: 5_000,
  minSecondsToClose: 5,
}

/** Whether settings start a new paper account: when they ask for one, or for another amount of money. */
export const opensAccount = (
  before: Pick<BotMoney, "bankroll"> | null,
  settings: Pick<BotMoney, "bankroll">,
  newAccount: boolean
): boolean =>
  newAccount || settings.bankroll !== (before ?? DEFAULT_MONEY).bankroll

/**
 * Whether the owner asked for another paper account than the one there is.
 * Settings that never asked for one keep it, whenever it was opened.
 */
export const asksNewAccount = (
  money: Pick<BotMoney, "openedTs"> | null,
  paperOpenedTs: number
): boolean =>
  money !== null && money.openedTs !== 0 && money.openedTs !== paperOpenedTs

export type MoneyPreset = "steady" | "bold" | "all_in"

/** Shares of the starting money, except `fraction`, which is the share of the Kelly stake. */
const SAMPLE_RULES: Record<
  MoneyPreset,
  Record<
    "fraction" | "min" | "max" | "market" | "open" | "day" | "total",
    number
  >
> = {
  steady: {
    fraction: 0.25,
    min: 0.01,
    max: 0.1,
    market: 0.1,
    open: 0.25,
    day: 0.2,
    total: 0.5,
  },
  // For a thousand dollars this is `DEFAULT_MONEY` with `PAPER_LIMITS`.
  bold: {
    fraction: 0.5,
    min: 0.01,
    max: 0.25,
    market: 0.25,
    open: 0.5,
    day: 0.5,
    total: 1,
  },
  all_in: {
    fraction: 1,
    min: 0.02,
    max: 1,
    market: 1,
    open: 1,
    day: 1,
    total: 1,
  },
}

/** A whole set of sizes and loss limits for an account of this size. The limits that are no amounts of money stay as they are. */
export function moneyPreset(
  name: MoneyPreset,
  bankroll: Micros,
  limits: RiskLimits
): { money: Omit<BotMoney, "openedTs">; limits: RiskLimits } {
  const shares = SAMPLE_RULES[name]
  // In whole cents, and never nothing.
  const of = (share: number): Micros =>
    Math.max(1, Math.round((bankroll * share) / (DOLLAR / 100))) *
    (DOLLAR / 100)
  return {
    money: {
      bankroll,
      sizing: { kind: "kelly", fraction: shares.fraction },
      minTrade: of(shares.min),
      maxTrade: of(shares.max),
    },
    limits: {
      ...limits,
      maxOrderContracts:
        limits.maxOrderContracts &&
        Math.max(
          limits.maxOrderContracts,
          MOST_CONTRACTS,
          // Enough for the smallest trade, also at ten cents a contract.
          Math.ceil((10 * of(shares.min)) / DOLLAR)
        ),
      maxMarketLoss: of(shares.market),
      maxOpenLoss: of(shares.open),
      maxDailyLoss: of(shares.day),
      maxTotalLoss: of(shares.total),
      maxDrawdown: of(shares.total),
    },
  }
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
  const { maxOrderContracts } = limits
  const caps: [limit: Micros | null, name: string][] = [
    [limits.maxMarketLoss, "loss on one market"],
    [limits.maxOpenLoss, "loss on everything open"],
    [limits.maxDailyLoss, "loss in a day"],
    [limits.maxTotalLoss, "loss in one run"],
    [limits.maxDrawdown, "fall from the best point"],
  ]
  return [
    // For real money nobody says here how much there is.
    ...(bankroll > 0 && largest > bankroll
      ? ["One trade is larger than the whole account."]
      : []),
    ...(maxTrade !== null && largest > maxTrade
      ? ["The largest trade is smaller than the size you chose."]
      : []),
    ...caps.flatMap(([limit, name]) =>
      limit !== null && limit < largest
        ? [`The limit for the ${name} is smaller than one trade.`]
        : []
    ),
    // A contract costs less than a dollar, with its fee as well.
    ...(maxOrderContracts !== null &&
    (maxOrderContracts * DOLLAR <= largest ||
      (sizing.kind === "contracts" && sizing.contracts > maxOrderContracts))
      ? ["The limit for contracts per order is smaller than one trade."]
      : []),
  ]
}
