/**
 * The interface's vocabulary. One place, so the same thing is always called the
 * same thing, and a new reason in the contract does not compile until it has words.
 */
import type {
  BacktestVerdict,
  Confidence,
  FeedState,
  MarketKind,
  MarketName,
  NoTradeReason,
  Plan,
  Score,
  Side,
  SizeTier,
  StopReason,
} from "@ktrader/ui/lib/contract"
import { dollars, hourOfDay, strike, timeRange } from "@ktrader/ui/lib/format"

export interface Words {
  /** A few words, for a heading. */
  title: string
  /** One or two sentences: what it means and what happens next. */
  detail: string
}

export const NO_TRADE_WORDS: Record<NoTradeReason, Words> = {
  fair_price: {
    title: "The price is fair",
    detail: "After Kalshi's fee, neither side pays enough to be worth buying.",
  },
  unproven: {
    title: "The edge is not proven",
    detail:
      "ktrader's odds differ from Kalshi's, but it has not been right often enough yet.",
  },
  no_quote: {
    title: "No price right now",
    detail:
      "Buyers or sellers are missing on Kalshi, so there is nothing to compare with.",
  },
  wide_spread: {
    title: "The spread is too wide",
    detail:
      "Buyers and sellers are far apart, so buying now would cost more than the likely gain.",
  },
  stale_data: {
    title: "Prices are out of date",
    detail: "The feed has gone quiet. The next call waits for fresh prices.",
  },
  no_model: {
    title: "No odds for this coin",
    detail:
      "The price model has no numbers for this coin yet, so ktrader has no odds of its own to compare Kalshi's price with.",
  },
  just_opened: {
    title: "The contract just opened",
    detail: "The first trades jump around too much to judge.",
  },
  closing: {
    title: "Too close to the end",
    detail: "There is not enough time left to get a good price.",
  },
  news_window: {
    title: "Too close to an event",
    detail:
      "Something on the calendar can move Bitcoin within seconds. Calls start again a few minutes after it.",
  },
  no_room: {
    title: "No room for it",
    detail:
      "Your size and your bankroll do not pay for the smallest order, a hundredth of a contract. Everything that closes at the same time is paid for from one bankroll.",
  },
}

/**
 * Why a market has no odds of ktrader's own, with the symbol of its coin, or null when
 * nobody knows which price decides it. It is core's `modelProblem`, word for word: the
 * kit cannot read core's pricing code, and a test in the web app keeps the two the same.
 */
export const noModelDetail = (coin: string | null): string =>
  coin === null
    ? "ktrader does not know which price decides this contract, so it has no odds for it and buys nothing there."
    : `The price model has no numbers for ${coin} yet, so ${coin} gets no odds of our own. Fit them with research/model/export_coins.py.`

/**
 * What stands in the way of any trade, in the space of a price. Null where nothing
 * does: the price is then what a trade is waiting for.
 */
const BLOCKED_WORDS: Record<NoTradeReason, string | null> = {
  fair_price: null,
  unproven: null,
  no_quote: "No price",
  wide_spread: "Wide spread",
  stale_data: "Old price",
  no_model: "No odds",
  just_opened: "Just opened",
  closing: "Too late",
  news_window: "Near event",
  no_room: "No room",
}

/** Why nobody should buy at the plan's price right now. Null when it stands, or when there is none. */
export const blockOf = (
  { verdict }: Pick<Score, "verdict">,
  plan: Pick<Plan, "buyUpTo"> | null
): string | null =>
  verdict.kind === "wait" && plan && plan.buyUpTo !== null
    ? BLOCKED_WORDS[verdict.reason]
    : null

export const STOP_WORDS: Record<StopReason, Words> = {
  stopped_by_owner: {
    title: "You stopped it",
    detail: "It opens nothing new until you start it again.",
  },
  daily_loss: {
    title: "Daily loss limit reached",
    detail: "It lost as much as you allowed for one day, so it stopped.",
  },
  total_loss: {
    title: "Total loss limit reached",
    detail:
      "This run lost as much as you allowed in total. Look at the trades before you start another one.",
  },
  drawdown: {
    title: "Too far below its best point",
    detail:
      "This run is as far below its best point as you allowed. Look at the trades before you start another one.",
  },
  stale_data: {
    title: "Prices stopped arriving",
    detail: "It never trades on old prices, so it stopped.",
  },
  too_many_errors: {
    title: "Too many errors",
    detail:
      "Trading stopped at the exchange or on the way to it. The bot reads the exchange again and goes on by itself.",
  },
  unknown_order: {
    title: "An order is unaccounted for",
    detail:
      "Kalshi has not confirmed whether an order arrived. The bot asks again until it knows, and then goes on by itself.",
  },
  position_mismatch: {
    title: "Positions do not match",
    detail:
      "Kalshi shows different holdings than the bot recorded. The bot takes what Kalshi shows and goes on by itself.",
  },
  expired: {
    title: "Permission ran out",
    detail: "The time you allowed it to trade is over.",
  },
  shutdown: {
    title: "The bot was shut down",
    detail:
      "Its process ended. Orders still waiting on Kalshi expire by themselves.",
  },
}

export const BACKTEST_WORDS: Record<BacktestVerdict, Words> = {
  loses: {
    title: "Loses money",
    detail: "The average trade lost money after fees.",
  },
  too_few: {
    title: "Too little to go on",
    detail: "There are not enough days or trades to say anything yet.",
  },
  could_be_luck: {
    title: "Could be luck",
    detail:
      "It made money, but not enough to rule out luck after this many tries.",
  },
  promising: {
    title: "Promising",
    detail:
      "It clears the bar in both halves of the data. Next come the locked weeks and a run on paper.",
  },
}

/** How far a pick can be relied on. */
export const CONFIDENCE_WORDS: Record<Confidence, string> = {
  against: "Results speak against it",
  unproven: "Not proven",
  unknown: "Not known right now",
  margin: "Within the margin of error",
  backed: "Backed by results",
}

/** Classes describe the size of one order, never a person: the tape carries no names. */
export const TIER_WORDS: Record<SizeTier, string> = {
  retail: "Retail",
  mid: "Mid",
  whale: "Whale",
  mega: "Mega",
}

export const FEED_WORDS: Record<FeedState, string> = {
  connecting: "Connecting",
  live: "Live",
  delayed: "Delayed",
  down: "Down",
}

export const sideWord = (side: Side): "YES" | "NO" =>
  side === "yes" ? "YES" : "NO"

/** The one word on the call card. Only the 15-minute contract is a bet on up or down. */
export function callWord(
  kind: MarketKind,
  side: Side
): "UP" | "DOWN" | "YES" | "NO" {
  if (kind !== "updown") return sideWord(side)
  return side === "yes" ? "UP" : "DOWN"
}

/**
 * What a market paid that was settled between yes and no: "$0.40 for each YES
 * contract". `yes` is the page's word for that side of the market.
 */
export const payoutWords = (payout: number, yes: string): string =>
  `${dollars(payout * 100, payout % 100 === 0 ? 2 : 4)} for each ${yes} contract`

/** A side in running text: "up" and "down" for the 15-minute contract, "YES" and "NO" for the others. */
export const sideName = (kind: MarketKind, side: Side): string =>
  kind === "updown" ? callWord(kind, side).toLowerCase() : sideWord(side)

/**
 * The price region a contract is about: "$50,300" for a level, "$50,100–50,200" for a
 * range. A coin that costs little keeps the decimals that its market settles on.
 */
export function levelName(market: MarketName): string {
  const { kind, floorStrike: floor, capStrike: cap, label, decimals } = market
  const level = (value: number): string => strike(value, decimals)
  if (kind !== "range") return floor === null ? label : level(floor)
  if (floor === null) return cap === null ? label : `under ${level(cap)}`
  return cap === null
    ? `${level(floor)} or more`
    : `${level(floor)}–${level(cap).slice(1)}`
}

/** A contract in the words of a sentence: "3 PM above $50,300", "2:15 – 2:30 PM". */
export function contractName(market: MarketName): string {
  switch (market.kind) {
    case "updown":
      return timeRange(market.openTs, market.closeTs)
    case "above":
      return `${hourOfDay(market.closeTs)} above ${levelName(market)}`
    case "range":
      return `${hourOfDay(market.closeTs)} ${levelName(market)}`
    case "other":
      return market.label
  }
}

/** What a contract is, in the space of a heading. */
export const KIND_WORDS: Record<MarketKind, string> = {
  updown: "BTC 15 min",
  above: "BTC hourly level",
  range: "BTC hourly range",
  other: "Kalshi market",
}
