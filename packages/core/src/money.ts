/**
 * How much money the bot trades with, and how it picks the size of each trade.
 *
 * The strategy decides what to buy, and at what price. This is the owner's side
 * of it: the money in the paper account, the way a trade is sized, and the
 * smallest and the largest trade. For real money the account is the one at Kalshi. Changing it makes no other strategy, so the
 * frozen rule and its checksum stay as they are.
 *
 * Every amount of money can be a sum or a share of what the account is worth.
 * A share grows and shrinks with the account, so the settings stay right for
 * years. A sum stays the sum that was typed.
 */
import { DEFAULT_EDGE } from "./edge-track"
import type { EdgeFollowing } from "./edge-track"
import type { MarketView } from "./engine"
import { feePerContract, tradeFee } from "./fees"
import type { FeeSchedule, MarketSpec, Side } from "./market"
import type { Order, OrderRequest, Position, RiskLimits } from "./orders"
import type { Account } from "./risk/account"
import {
  applyFill,
  openAccount,
  openPositions,
  STANDARD_FEES,
} from "./risk/account"
import { fitOrder } from "./risk/fit"
import type { FittedOrder } from "./risk/fit"
import { dollarsText } from "./risk/limits"
import type { OrderContext } from "./risk/limits"
import {
  bookedBase,
  bookedLosses,
  followMoney,
  inRealMoney,
} from "./risk/loss-base"
import type { LossBase, LostSoFar } from "./risk/loss-base"
import type { Rule } from "./rule"
import type { EntrySizer } from "./rules/signal"
import {
  edgeLimit,
  entryCost,
  entrySize,
  kellyShare,
  wholeEntrySize,
  stakeLimit,
} from "./rules/signal"
import { WHOLE_CENTS } from "./ticks"
import {
  CONTRACT,
  cost,
  DOLLAR,
  MOST_QTY,
  opposite,
  PRICE_ONE,
  priceFromCents,
  qtyFromContracts,
} from "./units"
import type { Micros, Price, Qty } from "./units"

export type MoneySizing =
  /** By the edge: a share of the Kelly stake, which grows with how far the odds beat the price. 1 is all of it. */
  | { kind: "kelly"; fraction: number }
  /** A percentage of what the account is worth at that moment. */
  | { kind: "percent"; percent: number }
  /** The same money in every trade. */
  | { kind: "dollars"; dollars: Micros }
  /** The same number of contracts in every trade. */
  | { kind: "contracts"; contracts: number }

/** The amounts of money that can follow the account: the two bounds of a trade and the five loss limits. */
export const SHARE_NAMES = [
  "minTrade",
  "maxTrade",
  "maxMarketLoss",
  "maxOpenLoss",
  "maxDailyLoss",
  "maxTotalLoss",
  "maxDrawdown",
] as const
export type ShareName = (typeof SHARE_NAMES)[number]

/**
 * Amounts as a share of the account: 0.05 is 5%. A share that is set takes the
 * place of the sum of the same name.
 *
 * The bounds of a trade and the losses on one market and on everything open are
 * shares of what the account is worth right now. The loss of a day is a share of
 * what it was worth when the day began, the loss of the run of what it was worth
 * when the run began, and the fall from the best point of what it was worth at
 * that point. So "10% in a day" means a tenth of the account that the day began with.
 */
export type MoneyShares = Partial<Record<ShareName, number>>

export interface BotMoney {
  /** What a new paper account starts with. 0 for real money: there it is the money at Kalshi. */
  bankroll: Micros
  /** When the owner last asked for a new account. 0 keeps the account there is. */
  openedTs: number
  sizing: MoneySizing
  /** A smaller stake is raised to this. 0 for none: then a trade is a hundredth of a contract at least. */
  minTrade: Micros
  /** A larger stake is cut to this. Null for no such cap. */
  maxTrade: Micros | null
  /** The amounts that follow the account. Settings from before there were shares have none, and every amount in them stays the sum that it is. */
  shares?: MoneyShares
  /** How the Kelly stake follows the edge that the bot's own trades bring in: `edge-track.ts`. Settings without it follow the edge the way a new account does. */
  edge?: EdgeFollowing
  /** False for a bot that leaves the cash on Kalshi's other exchanges where it is. Left out, it brings that cash to the exchange of its markets while a run with real money is under way. */
  moveCash?: boolean
}

/** Whether these settings let the bot bring the cash on Kalshi's other exchanges to the exchange that it trades on. */
export const movesCash = (money: Pick<BotMoney, "moveCash"> | null): boolean =>
  money?.moveCash !== false

/** How these settings follow the measured edge. */
export const edgeFollowing = ({
  edge,
}: Pick<BotMoney, "edge">): EdgeFollowing => edge ?? DEFAULT_EDGE

/** Whether these settings let the stakes follow the measured edge. Only the Kelly stake does: the other sizes are the ones the owner typed. */
export const followsEdge = (
  money: Pick<BotMoney, "sizing" | "edge">
): boolean => money.sizing.kind === "kelly" && edgeFollowing(money).follows

/** What an order that opens a position costs at its own price, with the fee of one that trades at once. */
export function stakeOf(
  { book, price, qty }: Pick<OrderRequest, "book" | "price" | "qty">,
  fees: FeeSchedule
): Micros {
  const paid = book === "bid" ? price : opposite(price)
  return cost(paid, qty) + tradeFee(paid, qty, fees, "taker")
}

/**
 * What a new paper account starts out with: a hundred dollars, the sum the owner
 * starts with, and half of the Kelly stake on what the account is worth at each
 * moment. No smallest trade above a hundredth of a contract and no largest trade,
 * so the stakes grow with the account for as long as it grows.
 */
export const DEFAULT_MONEY: BotMoney = {
  bankroll: 100 * DOLLAR,
  openedTs: 0,
  sizing: { kind: "kelly", fraction: 0.5 },
  minTrade: 0,
  maxTrade: null,
}

/**
 * The limits that go with `DEFAULT_MONEY`. None of them is an amount of money or a
 * number of orders: the owner sets those, and an amount can be a share of the
 * account. What is left says how old a price may be, and how close to the close the
 * bot still buys. Only a start that opens an account writes them, the first one or
 * the next one after a paper run. A bot that has limits keeps the ones it has.
 */
export const PAPER_LIMITS: RiskLimits = {
  maxOrderContracts: null,
  maxMarketLoss: null,
  maxOpenLoss: null,
  maxDailyLoss: null,
  maxTotalLoss: null,
  maxDrawdown: null,
  maxOrdersPerMinute: null,
  maxOpenOrders: null,
  maxQuoteAgeMs: 5_000,
  minSecondsToClose: 5,
}

/** What the real-money bot starts out with: the same as on paper, on the money that is at Kalshi. */
export const REAL_MONEY: BotMoney = {
  bankroll: 0,
  openedTs: 0,
  sizing: { kind: "kelly", fraction: 0.5 },
  minTrade: 0,
  maxTrade: null,
}

/** The limits that go with `REAL_MONEY`: the same as on paper, so that paper shows what real money would do. */
export const REAL_LIMITS: RiskLimits = { ...PAPER_LIMITS }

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

/** `no_limits` is what a new account starts with: half of the Kelly stake, and no bound on a trade or on a loss. */
export type MoneyPreset = "no_limits" | "steady" | "bold" | "all_in"

/** Shares of the starting money, except `fraction`, which is the share of the Kelly stake. */
const SAMPLE_RULES: Record<
  Exclude<MoneyPreset, "no_limits">,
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

/** The lowest price that Kalshi takes, a tenth of a cent. */
const LOWEST_PRICE: Price = 10

/**
 * A whole set of sizes and loss limits. The limits that are no amounts of money
 * stay as they are.
 *
 * As shares they follow the account, so they stay right while it grows, and no
 * order is capped at a number of contracts. As sums they are worked out once, for
 * an account of `bankroll`: that is for a bot from before there were shares, which
 * cannot read them. Its cap on the contracts in one order leaves room for the
 * largest trade.
 */
export function moneyPreset(
  name: MoneyPreset,
  bankroll: Micros,
  limits: RiskLimits,
  form: "shares" | "sums" = "shares"
): { money: Omit<BotMoney, "openedTs">; limits: RiskLimits } {
  /** No sum of money, and no cap on the contracts in one order. */
  const open: RiskLimits = {
    ...limits,
    maxOrderContracts: null,
    maxMarketLoss: null,
    maxOpenLoss: null,
    maxDailyLoss: null,
    maxTotalLoss: null,
    maxDrawdown: null,
  }
  if (name === "no_limits") {
    const { sizing, minTrade, maxTrade } = DEFAULT_MONEY
    return { money: { bankroll, sizing, minTrade, maxTrade }, limits: open }
  }
  const shares = SAMPLE_RULES[name]
  const sizing: MoneySizing = { kind: "kelly", fraction: shares.fraction }
  if (form === "shares")
    return {
      money: {
        bankroll,
        sizing,
        minTrade: 0,
        maxTrade: null,
        shares: {
          minTrade: shares.min,
          maxTrade: shares.max,
          maxMarketLoss: shares.market,
          maxOpenLoss: shares.open,
          maxDailyLoss: shares.day,
          maxTotalLoss: shares.total,
          maxDrawdown: shares.total,
        },
      },
      limits: open,
    }
  // In whole cents, and never nothing.
  const of = (share: number): Micros =>
    Math.max(1, Math.round((bankroll * share) / (DOLLAR / 100))) *
    (DOLLAR / 100)
  return {
    money: {
      bankroll,
      sizing,
      minTrade: of(shares.min),
      maxTrade: of(shares.max),
    },
    limits: {
      ...limits,
      maxOrderContracts:
        limits.maxOrderContracts &&
        Math.max(
          limits.maxOrderContracts,
          // All that the largest trade can buy, however little a contract costs.
          Math.min(
            Math.ceil(of(shares.max) / cost(LOWEST_PRICE, CONTRACT)),
            Math.floor(MOST_QTY / CONTRACT)
          )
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

/** What the account was worth at the moments that the shares count from, in the money that is there now. */
export interface AccountWorth {
  /** Right now: the cash, and what is open at what it cost. */
  now: Micros
  /** When the New York day began. */
  dayStart: Micros
  /** When the run's books were opened. */
  runStart: Micros
  /** At the best point of the run. */
  best: Micros
}

/**
 * The worth of an account now and at the three moments that its losses are
 * counted from. Profit moves the worth cent for cent, so each of them is the
 * worth now with the profit since then taken back out.
 *
 * @param kept What the losses are measured against once money moved (`followMoney`).
 */
export function accountWorth(
  account: Account,
  now: number,
  kept: LossBase | null = null
): AccountWorth {
  const worth = accountValue(account.cash, openPositions(account))
  // The day may have changed since it was kept.
  const base =
    followMoney(kept, account, account, now) ?? bookedBase(account, now)
  return {
    now: worth,
    dayStart: inRealMoney(base, worth, base.day.worth),
    runStart: inRealMoney(base, worth, base.run),
    best: inRealMoney(base, worth, base.best),
  }
}

/**
 * What was lost so far, for each loss limit in the way that it was set. A sum counts
 * every cent as it was booked. A share counts in the money that is there now, so
 * money that is paid in or taken out alone never brings a loss nearer to its limit.
 */
export function lossesCounted(
  account: Account,
  money: Pick<BotMoney, "shares"> | null,
  worth: AccountWorth,
  now: number
): LostSoFar {
  const shares = money?.shares ?? {}
  const booked = bookedLosses(account, now)
  return {
    day:
      shares.maxDailyLoss === undefined
        ? booked.day
        : worth.dayStart - worth.now,
    total:
      shares.maxTotalLoss === undefined
        ? booked.total
        : worth.runStart - worth.now,
    best:
      shares.maxDrawdown === undefined ? booked.best : worth.best - worth.now,
  }
}

/**
 * The limits as they stand beside the losses that were booked. A part of a booked
 * loss went out with the money, and a share does not count it any more. So the books
 * may show that much more before the limit is reached.
 */
export function limitsBeside(
  booked: LostSoFar,
  limits: RiskLimits,
  counted: LostSoFar
): RiskLimits {
  const beside = (
    limit: Micros | null,
    name: keyof LostSoFar
  ): Micros | null =>
    limit === null ? null : limit + Math.max(0, booked[name] - counted[name])
  return {
    ...limits,
    maxDailyLoss: beside(limits.maxDailyLoss, "day"),
    maxTotalLoss: beside(limits.maxTotalLoss, "total"),
    maxDrawdown: beside(limits.maxDrawdown, "best"),
  }
}

/** A share of some worth, in whole micro-dollars. Nothing of an account that is worth nothing. */
const shareOf = (worth: Micros, share: number): Micros =>
  Math.max(0, Math.round(worth * share))

/** The smallest and the largest trade right now, as sums. A share takes the place of the sum of the same name. */
export function tradeBounds(
  { minTrade, maxTrade, shares = {} }: BotMoney,
  worth: Micros
): Pick<BotMoney, "minTrade" | "maxTrade"> {
  return {
    minTrade:
      shares.minTrade === undefined
        ? minTrade
        : shareOf(worth, shares.minTrade),
    maxTrade:
      shares.maxTrade === undefined
        ? maxTrade
        : shareOf(worth, shares.maxTrade),
  }
}

/** Whether the owner set a smallest trade, as a sum or as a share. `stakeQty` then raises every stake to it, also one that fell to nothing. */
export const hasSmallestTrade = ({
  minTrade,
  shares = {},
}: Pick<BotMoney, "minTrade" | "shares">): boolean =>
  (shares.minTrade ?? minTrade) > 0

/**
 * The limits that are in force right now, every one a sum or none. A loss limit
 * that is a share of the account is worked out from what the account was worth
 * at the moment that the loss counts from. It is never less than the smallest
 * amount there is: a limit of nothing would end the run before the first trade.
 *
 * @param money Null when the size of a trade is the rule's own: then the limits are the sums that are stored.
 */
export function limitsInForce(
  limits: RiskLimits,
  money: Pick<BotMoney, "shares"> | null,
  worth: AccountWorth
): RiskLimits {
  const shares = money?.shares
  if (shares === undefined) return limits
  const loss = (
    name: Exclude<ShareName, "minTrade" | "maxTrade">,
    of: Micros
  ): Micros | null => {
    const share = shares[name]
    return share === undefined ? limits[name] : Math.max(1, shareOf(of, share))
  }
  return {
    ...limits,
    maxMarketLoss: loss("maxMarketLoss", worth.now),
    maxOpenLoss: loss("maxOpenLoss", worth.now),
    maxDailyLoss: loss("maxDailyLoss", worth.dayStart),
    maxTotalLoss: loss("maxTotalLoss", worth.runStart),
    maxDrawdown: loss("maxDrawdown", worth.best),
  }
}

/** What a stake is multiplied by before it becomes an order. */
export interface StakeShares {
  /**
   * The share of the expected edge that the strategy's own orders brought in, 0 to
   * 1: `readEdge` in `edge-track.ts`. Only a Kelly stake is multiplied by it, and
   * only while the owner has the stakes follow the edge. At 0 the bot still buys
   * a hundredth of a contract on a signal, or the owner's smallest trade, so it
   * keeps measuring.
   */
  edge?: number
  /**
   * The part of the stake that this strategy and market get, where one bot trades
   * several at once. 1 is all of it, and more than 1 is allowed. The owner's
   * smallest and largest trade are for one order, so they are not multiplied. A
   * market that is to get nothing is left out: a part of 0 still buys a hundredth
   * of a contract, or the smallest trade.
   */
  share?: number
  /**
   * What all strategies of the bot hold on each side of the market, at cost. Null for
   * a side where they hold nothing. For a strategy of several, because one result pays
   * or takes all of it. In a run without `ownOnly` it is what the account holds,
   * whoever bought it. Left out, what the rule sees is all there is.
   */
  held?: Readonly<Record<Side, Micros | null>>
  /**
   * What the strategy itself holds on each side, at cost, where the stake is for more
   * than the contract that it is asked about: `stakesOfHour`. Left out, it is what the
   * rule sees on that contract (`MarketView.position`).
   */
  own?: Readonly<Record<Side, Micros | null>>
}

/**
 * The most that one result can take on each side of a market, at cost: what the
 * account holds there, and what orders on their way can still buy, at their
 * limits. An order that first closes the other side counts with what is left of
 * it. Null for a side where nothing is held and nothing is bought. It is the
 * `held` of `StakeShares`, for the bot and for the test of a set (`sim/account.ts`).
 *
 * @param orders The open orders on this market that the asking strategy did not send. Its own are replaced by the one it asks for.
 */
export const atStake = (
  held: Position,
  orders: readonly BuyingOrder[]
): Record<Side, Micros | null> => ({
  yes: stakeOn("yes", held, orders),
  no: stakeOn("no", held, orders),
})

/** An order that can still buy, as `atStake` counts it. */
export type BuyingOrder = Pick<Order, "book" | "price" | "qty" | "filledQty">

/** One side of `atStake`. */
export function stakeOn(
  side: Side,
  held: Position,
  orders: readonly BuyingOrder[]
): Micros | null {
  let position = held
  for (const { book, price, qty, filledQty } of orders)
    if ((book === "bid") === (side === "yes"))
      position = applyFill(position, {
        book,
        price,
        qty: qty - filledQty,
        fee: 0,
      })
  const { qty, cost } = position
  return (side === "yes" ? qty > 0 : qty < 0) ? cost : null
}

/** What is held on one strike of an hour and what is on its way there. */
export interface StrikeStakes {
  /** What all strategies of the bot hold there, or the account where the run has no `ownOnly`. */
  held: Position
  /** The `orders` of `atStake`: the open ones there that the asking strategy did not send. */
  others: readonly BuyingOrder[]
  /** What the asking strategy bought there itself. */
  own: Position
}

/**
 * `held` and `own` of `StakeShares` for a rule that has one stake for all strikes of an
 * hour (`rules/ladder.ts`): on each side what lies on all of them together. The bot and
 * the account of a test (`sim/account.ts`) take it from here.
 *
 * YES of one strike and NO of another are not set off: one result can take both.
 *
 * @param strikes Every strike of the hour on which anything is held or on its way, not only those that a look is about. The others may be left out.
 */
export function stakesOfHour(
  strikes: readonly StrikeStakes[]
): Required<Pick<StakeShares, "held" | "own">> {
  const together = (
    stakes: readonly Record<Side, Micros | null>[]
  ): Record<Side, Micros | null> => {
    const on = (side: Side): Micros | null =>
      stakes.reduce<Micros | null>(
        (sum, { [side]: stake }) => (stake === null ? sum : (sum ?? 0) + stake),
        null
      )
    return { yes: on("yes"), no: on("no") }
  }
  return {
    held: together(strikes.map(({ held, others }) => atStake(held, others))),
    own: together(strikes.map(({ own }) => atStake(own, []))),
  }
}

/**
 * How a stake becomes the size of an order. The start of a run writes these into the
 * run, and the run keeps them to its end, also when a newer bot goes on with it. A
 * choice that is absent is made as it was before there was one. So a run that an
 * older bot started goes on with the same orders for the same prices.
 *
 * A new way to size is a new field here. What a field means never changes.
 */
export interface SizeChoices {
  /**
   * To the hundredth of a contract, and one hundredth at least, also where the size in
   * the rule trades. Cash that does not cover an order buys the part that it covers.
   * Absent: whole contracts, a stake below one contract buys nothing, and the size in a
   * rule is bought whole or not at all.
   */
  hundredths?: true
  /** A Kelly stake follows the measured edge the way the money settings say. Absent: it never does. */
  followsEdge?: true
  /** The largest trade is counted at the most that the order may pay. Absent: at the price that the rule saw. */
  boundAtLimit?: true
  /** An order that buys at once asks for no more than the book offers at prices that the rule still buys at. Absent: it asks for the whole stake. */
  withinBook?: true
  /** The strategies of a set share one Kelly stake on a market: `held` of `StakeShares`. Absent: each has a stake of its own there. A run of one strategy sizes the same either way. */
  oneStake?: true
  /** A stake counts what the bot's own orders bought and nothing else: no trade that a person made by hand, on either side (the owner's decision of 2 January 2027). Absent: it counts what the account holds, whoever bought it. */
  ownOnly?: true
}

/** The choices of a run that starts now. */
export const NEW_RUN_SIZES: Required<SizeChoices> = {
  hundredths: true,
  followsEdge: true,
  boundAtLimit: true,
  withinBook: true,
  oneStake: true,
  ownOnly: true,
}

/**
 * Whether a run with these choices sizes in another way than one that starts now.
 *
 * A choice that changes nothing for the run does not count.
 *
 * @param isSet Whether the run trades a set of strategies. Without one there is nobody to share with: `oneStake`.
 * @param isReal Whether it trades real money. Nobody trades by hand on a paper account: `ownOnly`.
 */
export const hasOldSizes = (
  sizes: SizeChoices,
  { isSet, isReal }: { isSet: boolean; isReal: boolean }
): boolean =>
  Object.keys(NEW_RUN_SIZES).some(
    (choice) =>
      sizes[choice as keyof SizeChoices] !== true &&
      (isSet || choice !== "oneStake") &&
      (isReal || choice !== "ownOnly")
  )

/** The smallest part of an order that these choices know. */
export const sizeStep = ({ hundredths }: SizeChoices): Qty =>
  hundredths ? 1 : CONTRACT

/** How these choices read the size that is written in a rule. */
export const ruleSizer = ({ hundredths }: SizeChoices): EntrySizer =>
  hundredths ? entrySize : wholeEntrySize

/** A share as a number from 0 up. One that is no number counts as the whole. */
const partOf = (share: number): number =>
  Number.isFinite(share) ? Math.max(0, share) : 1

/** One trade as the sizer sees it, without the rule and the market that it came from. */
export interface StakeCase {
  /** What one contract costs with its fee at the price the rule saw, in micro-dollars. Not always a whole number. */
  each: number
  /** The same at the most that the order may pay. Left out when the order pays no more than the price the rule saw. */
  eachAtMost?: number
  /** The Kelly share of the trade: the edge divided by what can be won. 0 when the odds do not beat the price. */
  kelly: number
  /** What is held on the same side of the same contract already, at cost. Null when nothing is. */
  held: Micros | null
  /** What the strategy that asks bought of that. Null when it bought nothing. Left out, all of it. */
  own?: Micros | null
  /**
   * The Kelly share is by a model of the stake (`Rule.stakeModelVersion`). Then a Kelly
   * stake that is nothing stays nothing, and one that is reached is not added to.
   */
  isByModel?: true
}

/**
 * What the owner's settings buy of one trade, to the hundredth of a contract.
 *
 * Kalshi sells hundredths of a contract. So the stake is divided by what one of
 * them costs with its fee, and rounded down. An account of a dollar then stakes
 * the same part of itself as one of a million, and one loss does not end it.
 *
 * The strategy has already decided to buy, so a stake below the owner's smallest
 * trade is raised to it. A stake that is too small for a hundredth buys one, when
 * the strategy holds nothing on that side yet: so the account trades for as long as
 * its cash pays for a hundredth, and so does one strategy's part of it. What others
 * hold there does not matter for that while they left room in the whole stake. A
 * part that fell to nothing is measured with that hundredth, and without it the
 * part could not come back. Two stakes can be nothing at all: one by the edge when
 * the odds do not beat the price, and a sum of money that the owner set and that
 * does not pay for a hundredth. That sum is the owner's number. When the two bounds
 * leave nothing between them, the upper one holds.
 *
 * The largest trade is the most that a trade may cost. An order may pay more than
 * the price the rule saw, so the largest trade is counted at the most the order
 * may pay. Then no fill makes the trade larger than the owner set.
 *
 * No size is above `MOST_QTY`, where the dollars that it pays out can no longer be
 * counted. An order for more could not be checked, so it would not go out at all.
 *
 * A Kelly stake is what one result may cost, however many trades it takes to get
 * there. So what is already held on the same side of the same contract comes off
 * it. Without that, a rule that buys every minute would bet it many times over.
 * Where several strategies trade one market, each gets its share of the stake, and
 * all of them together no more than one whole stake, or the share of one strategy
 * that got more than that. So two strategies with a half each both buy.
 *
 * @param worth What the account is worth right now, so that stakes grow and shrink with it.
 * @param shares What the stake is multiplied by. Left out, it is the whole stake.
 * @param sizes The choices of the run. All of the above is said for those of a run that starts now.
 */
export function stakeQty(
  money: BotMoney,
  worth: Micros,
  { each, eachAtMost = each, kelly, held, own = held, isByModel }: StakeCase,
  { edge = 1, share = 1 }: StakeShares = {},
  sizes: SizeChoices = NEW_RUN_SIZES
): Qty {
  const { sizing } = money
  const { minTrade, maxTrade } = tradeBounds(money, worth)
  const step = sizeStep(sizes)
  // A hair above, so that a stake that buys exactly ten does not buy nine.
  const buys = (stake: Micros, one = each): Qty =>
    Math.floor((stake * CONTRACT) / one / step + 1e-9) * step
  const part = partOf(share)
  let wanted: Qty
  /** Whether the settings ask for a trade at all. */
  let asks = true
  /** Whether a hundredth of a contract would be the strategy's first on that side, and the others left room for it. */
  let isFirst = own === null
  switch (sizing.kind) {
    case "contracts":
      wanted = Math.floor(qtyFromContracts(sizing.contracts) * part + 1e-9)
      break
    case "dollars":
      wanted = buys(sizing.dollars * part)
      asks = buys(sizing.dollars) >= 1
      break
    case "percent":
      wanted = buys(((worth * sizing.percent) / 100) * part)
      break
    case "kelly": {
      const arrived =
        sizes.followsEdge && followsEdge(money) ? Math.min(1, partOf(edge)) : 1
      asks = kelly > 0
      const byOdds = kelly * sizing.fraction * worth
      const stake = byOdds * arrived
      const whole = Math.max(1, part)
      const left = Math.min(
        stake * part - (own ?? 0),
        stake * whole - (held ?? 0)
      )
      // The smallest trade would raise either one.
      if (isByModel && (!asks || (held !== null && !(left > 0)))) return 0
      wanted = buys(left)
      isFirst &&= held === null || buys(byOdds * whole - held) >= 1
      break
    }
  }
  const least = Math.max(
    sizes.hundredths && asks && isFirst ? 1 : 0,
    Math.ceil((minTrade * CONTRACT) / each / step - 1e-9) * step
  )
  const most =
    maxTrade === null
      ? Infinity
      : buys(maxTrade, sizes.boundAtLimit ? eachAtMost : each)
  const countable = Math.floor(MOST_QTY / step) * step
  const qty = Math.min(Math.max(wanted, least), most, countable)
  return qty >= 1 ? qty : 0
}

/**
 * The most that an order to open may pay for a contract of `side`: the price the
 * rule saw, or what the rule lets an order that buys at once pay above it. The
 * rule engine gives the order this limit (`entryOrder`), and a test holds the two
 * together.
 *
 * @param isKelly A Kelly stake by a model, where the rule names one, pays no price much dearer
 * than `price` (`stakeLimit`).
 */
export function mostPaid(
  rule: Rule,
  side: Side,
  price: Price,
  view: MarketView,
  isKelly = false
): Price {
  const { order, filters } = rule
  if (order.kind !== "take") return price
  const most =
    order.upTo === "edge"
      ? (edgeLimit(rule, side, view) ?? price)
      : Math.min(
          price + priceFromCents(order.maxSlippage),
          priceFromCents(filters.price.max)
        )
  const held =
    isKelly && rule.stakeModelVersion !== undefined
      ? stakeLimit(rule, side, price, view)
      : null
  return Math.max(price, held === null ? most : Math.min(most, held))
}

/** A trade that a rule asks for, as `stakeQty` sees it, whatever is held already. */
export type AskedTrade = Required<
  Pick<StakeCase, "each" | "eachAtMost" | "kelly">
> &
  Pick<StakeCase, "isByModel">

export const askedTrade = (
  sizing: MoneySizing["kind"],
  ...[rule, side, price, view]: Parameters<EntrySizer>
): AskedTrade => ({
  each: entryCost(rule, price, view) * CONTRACT,
  eachAtMost:
    entryCost(
      rule,
      mostPaid(rule, side, price, view, sizing === "kelly"),
      view
    ) * CONTRACT,
  kelly: kellyShare(rule, side, price, view),
  ...(rule.stakeModelVersion !== undefined && { isByModel: true as const }),
})

/**
 * `stakeQty` of such a trade beside what lies on the market already.
 *
 * @param held What counts as bought on that side already, at cost: `held` of `StakeShares`. Null for nothing.
 * @param own What the strategy that asks holds of it.
 */
export const stakeBeside = (
  money: BotMoney,
  worth: Micros,
  { each, eachAtMost, kelly, isByModel }: AskedTrade,
  { held, own }: { held: Micros | null; own: Micros | null },
  shares: StakeShares = {},
  sizes: SizeChoices = NEW_RUN_SIZES
): Qty =>
  stakeQty(
    money,
    worth,
    {
      each,
      eachAtMost,
      kelly,
      isByModel,
      // The account can be flat where the strategy is not: someone else holds the other side.
      held: held ?? (own === null ? null : 0),
      own,
    },
    shares,
    sizes
  )

/**
 * Sizes every entry by the owner's settings instead of the size in the rule:
 * `stakeQty` says how.
 *
 * @param worth What the account is worth right now, so that stakes grow and shrink with it.
 * @param shares What the stake is multiplied by. Left out, it is the whole stake.
 * @param sizes The choices of the run. Left out, those of a run that starts now.
 */
export const moneySizer =
  (
    money: BotMoney,
    worth: Micros,
    shares: StakeShares = {},
    sizes: SizeChoices = NEW_RUN_SIZES
  ): EntrySizer =>
  (...asked) => {
    const [, side, , view] = asked
    const trade = askedTrade(money.sizing.kind, ...asked)
    const own = shares.own ? shares.own[side] : stakeOn(side, view.position, [])
    const held = shares.held === undefined ? own : shares.held[side]
    return stakeBeside(money, worth, trade, { held, own }, shares, sizes)
  }

export type FittedTrade =
  | Extract<FittedOrder, { ok: true }>
  /** Nothing leaves, and why. `isBelowSmallest` when a limit left something, and less than the smallest trade. */
  | { ok: false; reason: string; isBelowSmallest: boolean }

/**
 * How large an order to open leaves by the owner's settings: the size that `moneySizer`
 * asked for, made to fit the limits and the cash, or nothing where they leave less than
 * the smallest trade. The bot sends this size and the Bot page shows it.
 *
 * The account of a backtest works out the same with one division, because it asks for
 * every order of a year (`fit` in `sim/account.ts`). Its test holds it to this.
 *
 * @param minTrade The smallest trade right now: `tradeBounds`.
 * @param step As in `fitOrder`.
 */
export function fitTrade(
  request: OrderRequest,
  context: OrderContext,
  minTrade: Micros,
  step?: Qty
): FittedTrade {
  const fitted = fitOrder(request, context, step)
  if (!fitted.ok) return { ...fitted, isBelowSmallest: false }
  const { qty, cut } = fitted
  // Where only the room for rounding came off, there is no limit to name and no smallest trade that it falls below.
  if (cut === null) return fitted
  const cost = stakeOf({ ...request, qty }, context.spec.fees)
  return cost >= minTrade
    ? fitted
    : {
        ok: false,
        reason: `Only ${dollarsText(cost)} of it fits, and your smallest trade is ${dollarsText(minTrade)}. ${cut}`,
        isBelowSmallest: true,
      }
}

/** A trade to show sizes with: YES on offer at a price, and the odds that the strategy gives it. */
export interface TradeExample {
  /** What YES is offered at. */
  price: Price
  /** The odds of YES by the strategy, 0 to 1. */
  odds: number
  /** The most that the order may pay: its limit. Left out, the order pays no more than the price on offer. */
  atMost?: Price
}

/**
 * The example that the Bot page shows sizes with. The numbers are made up: YES
 * is on offer at 80 cents, and the strategy puts it at 85%.
 */
export const SAMPLE_TRADE: TradeExample = { price: 8_000, odds: 0.85 }

/** What the settings make of an example. */
export interface ExampleTrade {
  /** Contracts, to the hundredth. 0 when no order would leave. */
  contracts: number
  /** What they cost at the price on offer, with the fee. */
  cost: Micros
  /** Why the trade is smaller than the size the settings ask for, or why none leaves: the limit that stood in the way, in the words of `fitTrade`. Null when no limit did: the size is the one asked for, but for a cent or two that are kept for rounding. */
  cut: string | null
}

/** A market for the example, with the fees of the Bitcoin series and a day until its close. */
const SAMPLE_MARKET: MarketSpec = {
  ticker: "EXAMPLE",
  eventTicker: "EXAMPLE",
  seriesTicker: "EXAMPLE",
  kind: "updown",
  title: "An example",
  label: "Example",
  openTs: 0,
  closeTs: 24 * 3_600_000,
  floorStrike: null,
  capStrike: null,
  floorInclusive: true,
  bands: WHOLE_CENTS,
  fees: STANDARD_FEES,
  shard: 0,
  status: "open",
  result: null,
  settledAt: null,
}

/**
 * The example as an order of `rule` would be sent: with the most that the rule
 * lets an order pay. An order that waits pays no more than the price it names.
 */
export function exampleOf(
  rule: Rule,
  { price, odds }: TradeExample = SAMPLE_TRADE
): TradeExample {
  const { order, entry, filters } = rule
  if (order.kind !== "take") return { price, odds }
  const top = priceFromCents(filters.price.max)
  if (order.upTo !== "edge")
    return {
      price,
      odds,
      atMost: Math.max(
        price,
        Math.min(price + priceFromCents(order.maxSlippage), top)
      ),
    }
  if (entry.kind !== "edge") return { price, odds }
  // Down the whole cents: the first price that still leaves the edge the rule needs is the limit.
  const needed = priceFromCents(entry.minEdge)
  const cent = priceFromCents(1)
  const free = Math.floor((odds * PRICE_ONE - needed) / cent) * cent
  for (let most = Math.min(free, top); most > price; most -= cent)
    if (
      odds * PRICE_ONE -
        most -
        feePerContract(most, SAMPLE_MARKET.fees, "taker") >=
      needed
    )
      return { price, odds, atMost: most }
  return { price, odds }
}

/**
 * What the next trade would be in an account of `worth` that holds nothing: the
 * size by the owner's settings, and then what `fitTrade` leaves of it, as for an order
 * of the bot. So the page can show the same settings at the account's size now and at
 * ten and a hundred times that. It knows no book: `withinBook` can make a real order smaller.
 *
 * @param shares The share of the edge that arrived and the market's part, as the bot has them right now.
 */
export function exampleTrade(
  money: BotMoney,
  limits: RiskLimits,
  worth: Micros,
  { price, odds, atMost = price }: TradeExample = SAMPLE_TRADE,
  shares: StakeShares = {}
): ExampleTrade {
  const { fees } = SAMPLE_MARKET
  const withFee = (at: Price): number => at + feePerContract(at, fees, "taker")
  const paid = withFee(price)
  const most = Math.max(price, atMost)
  const asked = stakeQty(
    money,
    worth,
    {
      each: paid * CONTRACT,
      eachAtMost: withFee(most) * CONTRACT,
      kelly: Math.max(0, (odds * PRICE_ONE - paid) / (PRICE_ONE - paid)),
      held: null,
    },
    shares
  )
  if (asked < 1) return { contracts: 0, cost: 0, cut: null }
  const request: OrderRequest = {
    clientId: "example",
    ticker: SAMPLE_MARKET.ticker,
    book: "bid",
    // The order's limit. The cash and every limit are counted there, as for a real order.
    price: most,
    qty: asked,
    // The way a rule's order to buy at once is sent: it may wait a few seconds, and then it expires.
    tif: "gtc",
    postOnly: false,
    reduceOnly: false,
    expiresTs: SAMPLE_MARKET.openTs + 5_000,
    reason: "An example",
  }
  const fitted = fitTrade(
    request,
    {
      now: SAMPLE_MARKET.openTs,
      spec: SAMPLE_MARKET,
      quoteAgeMs: 0,
      account: openAccount(worth),
      orders: [],
      sentTimes: [],
      limits: limitsInForce(limits, money, {
        now: worth,
        dayStart: worth,
        runStart: worth,
        best: worth,
      }),
    },
    tradeBounds(money, worth).minTrade
  )
  if (!fitted.ok) return { contracts: 0, cost: 0, cut: fitted.reason }
  return {
    contracts: fitted.qty / CONTRACT,
    cost: stakeOf({ ...request, price, qty: fitted.qty }, fees),
    cut: fitted.cut,
  }
}

/**
 * Why these settings make no sense together, as one sentence each. The bot can trade with them, but it would trade less than they say.
 *
 * @param worth What the account is worth, to work the shares out with. Null when nobody knows: then only the sums are compared.
 */
export function moneyWarnings(
  money: BotMoney,
  limits: RiskLimits,
  worth: Micros | null = money.bankroll > 0 ? money.bankroll : null
): string[] {
  const { sizing } = money
  const { minTrade, maxTrade } =
    worth === null ? money : tradeBounds(money, worth)
  const inForce =
    worth === null
      ? limits
      : limitsInForce(limits, money, {
          now: worth,
          dayStart: worth,
          runStart: worth,
          best: worth,
        })
  const largest = Math.max(
    minTrade,
    sizing.kind === "dollars" ? sizing.dollars : 0
  )
  const { maxOrderContracts } = limits
  const caps: [limit: Micros | null, name: string][] = [
    [inForce.maxMarketLoss, "loss on one market"],
    [inForce.maxOpenLoss, "loss on everything open"],
    [inForce.maxDailyLoss, "loss in a day"],
    [inForce.maxTotalLoss, "loss in one run"],
    [inForce.maxDrawdown, "fall from the best point"],
  ]
  return [
    // Only where somebody knows how much there is. For real money that is the bot, once it has read the account.
    ...(worth !== null && largest > worth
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
