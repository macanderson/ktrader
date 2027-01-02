/** Historical data, runs and results. */
import type { AccountResult } from "./account"
import type { Ending, MarketKind, Side } from "./market"
import type { KnownEvent } from "./news"
import type { Reaction, Rule } from "./rule"
import type { Micros, Price, Qty } from "./units"

/**
 * One finished market as evenly spaced bars. Bar `i` covers
 * (openTs + i × stepMs, openTs + (i + 1) × stepMs] and is only known at its end.
 * Prices are YES prices; 0 means there was none.
 */
export interface MarketBars {
  ticker: string
  kind: MarketKind
  openTs: number
  closeTs: number
  floorStrike: number
  capStrike: number | null
  /**
   * How the market ended. A number is what one YES contract paid where the exchange
   * settled at a value in between. A backtest counts that money. Learning leaves such
   * a market out, because neither side was right.
   */
  result: Ending
  /** `MarketSpec.decimals`: how many decimals of a dollar the result has. Left out it is 2. */
  decimals?: number
  /** `MarketSpec.coin`: the coin the market is about. Left out it is Bitcoin. Read it with `coinOf`. */
  coin?: string
  stepMs: number
  /** Best bid and ask at the end of the bar. */
  bid: Uint16Array
  ask: Uint16Array
  /** Lowest and highest price traded inside the bar: what a waiting order could have received. */
  low: Uint16Array
  high: Uint16Array
  /** ktrader's own odds of YES at the end of the bar, worked out again as they were then. Always 0 at the close. */
  odds: Uint16Array
  /** Net dollars of big orders inside the bar, YES positive. All zero when the source has no order sizes. */
  bigNet: Float32Array
  /** Bitcoin index estimate at the end of the bar. */
  index: Float64Array
  /** Index readings from before the open, same spacing, oldest first. The last one is the one at the open. */
  history: Float64Array
  /**
   * How far Bitcoin was expected to move between open and close: one standard
   * deviation, as a share of the price. Null while that could not be said.
   */
  expectedMove: number | null
  /** How far Bitcoin moved in the window before, in standard deviations. Null when unknown, and for the hourly markets. */
  lastWindowSd: number | null
  /**
   * For an hourly level: the strike of the 15-minute window on the same coin that closes
   * with it (`withWindowStrikes` in `sim/ladder-hour.ts`). A ladder rule picks its strikes
   * around it, so its test needs no second dataset. Left out where that window is not known.
   */
  windowStrike?: number
  /**
   * Where the numbers behind `odds`, `expectedMove` and `lastWindowSd` come from, as
   * `entry.numbers` of a rule says it. Left out, they are the coin's fixed ones.
   * "variables": `odds` alone are those of the model `modelVersion` (`models/bars.ts`).
   */
  numbers?: "nightly" | "variables"
  modelVersion?: string
  /** Odds of a model over variables for the stake of a rule that names it, by bar. 0 is none. */
  stakeOdds?: { modelVersion: string; odds: Uint16Array }
  /**
   * The same three from the numbers that are learned again each night, as each day's
   * numbers gave them. Left out where no nights were at hand. Whoever tests a rule
   * calls `marketsWith` (pricing/nightly.ts), which puts the right ones in place.
   */
  nightly?: Pick<MarketBars, "odds" | "expectedMove" | "lastWindowSd">
}

/**
 * What a ladder rule trades as one market: the strikes that it looks at in one hour, in
 * the last quarter of that hour. `sim/ladder-hour.ts` makes it out of the saved levels.
 */
export interface LadderHour extends Pick<
  MarketBars,
  "openTs" | "closeTs" | "stepMs" | "coin"
> {
  kind: "ladder"
  /** The name of the hour, `hourName`. No contract has it. */
  ticker: string
  /**
   * Lowest strike first (`nearestStrikes`). Their bars are those of the last quarter, and
   * their odds have the tails of the 15-minute window (`tailsOf` in `rules/ladder.ts`).
   */
  strikes: readonly MarketBars[]
}

/** One market of a test: what a rule has one memory, one count of orders and one stake for. */
export type TestMarket = MarketBars | LadderHour

export interface DatasetInfo {
  id: string
  title: string
  kind: MarketKind
  stepMs: number
  markets: number
  /** Epoch ms of the first open and the last close. */
  from: number
  to: number
  /** Markets that close after this are locked: a rule may look at them once, when its owner commits to it. */
  lockedFrom: number
  /** Changes whenever the contents do. */
  version: string
  bytes: number
  /** How bids and asks were obtained, in plain words. */
  source: string
}

/**
 * The scheduled events of one stretch of time, usually a day. An empty list says
 * that nothing was due. Where there is no `CalendarDay`, nobody knows.
 */
export interface CalendarDay {
  /** Epoch ms: from the first open to the last close it speaks for. */
  from: number
  to: number
  events: readonly KnownEvent[]
}

/** What a rule asks for and a dataset cannot answer. The rule was tested as if it had not asked. */
export type IgnoredInput = "skipNews"

export type ExitReason =
  "target" | "stop" | "time" | "before_close" | "reversal" | "result"

export interface BacktestTrade {
  ticker: string
  /** For a strike of an hour that a ladder rule traded: the name of the hour (`LadderHour.ticker`), which counts as one market. */
  market?: string
  side: Side
  entryTs: number
  /** Price paid for that side, not the YES price. */
  entryPrice: Price
  exitTs: number
  exitPrice: Price
  exit: ExitReason
  qty: Qty
  fees: Micros
  /** Profit after fees. */
  pnl: Micros
  /** The entry was a waiting order. */
  waited: boolean
  /**
   * Of a trade with exit "result": the contracts of `qty` that were sold before it, and
   * what they brought before fees. Only a rule that buys in turns sells a part, and the
   * result decides nothing about it. Missing when all of it was held to the result.
   */
  sold?: { qty: Qty; received: Micros }
}

/** Averages are per contract, in price units (100 = 1¢), after fees. */
export interface BacktestStats {
  trades: number
  markets: number
  days: number
  net: number
  /** Half-width of the 95% interval around `net`, treating each day as one observation. */
  margin: number
  t: number
  winRate: number
  avgPaid: number
  pnl: Micros
  fees: Micros
  maxDrawdown: Micros
  worstDay: Micros
  bestDay: Micros
}

/**
 * - `loses`: the average is below zero.
 * - `too_few`: not enough days or trades to say anything.
 * - `could_be_luck`: above zero, but not by enough given how many rules were tried.
 * - `promising`: clears the bar in both halves. Still needs the locked weeks and a paper run.
 */
export type BacktestVerdict =
  "loses" | "too_few" | "could_be_luck" | "promising"

/** What became of the bids that the turns of a rule began with, when the rule bids first. */
export interface FirstBids {
  sent: number
  filled: number
  /**
   * Over before the data could show whether they would have filled, because its
   * bars are too long. They count as not filled, so what they save is in no result.
   */
  unseen: number
}

export interface BacktestResult {
  datasetId: string
  datasetVersion: string
  rule: Rule
  reaction: Reaction
  /** True when this run was the one allowed look at the locked weeks. */
  locked: boolean
  all: BacktestStats
  firstHalf: BacktestStats
  secondHalf: BacktestStats
  byMonth: { month: string; stats: BacktestStats }[]
  byPrice: { from: Price; to: Price; stats: BacktestStats }[]
  bySecondsLeft: { from: number; to: number; stats: BacktestStats }[]
  equity: { ts: number; pnl: Micros }[]
  /** The most recent trades, capped; `all.trades` has the full count. */
  trades: BacktestTrade[]
  /** Waiting orders that never filled. */
  unfilled: number
  /**
   * Orders to get in that were to trade at once and bought nothing: the price had
   * passed their limit by the time they arrived, or nobody was there. Missing in
   * results from before it was counted.
   */
  missed?: number
  /** Missing for a rule that does not bid first, and in results from before it was counted. */
  bids?: FirstBids
  verdict: BacktestVerdict
  /** Rules tried on this dataset so far, this one included, and the t-value that many tries demand. */
  tried: number
  neededT: number
  /** What the rule asks for and this run left out, because the data does not have it. The bot does not leave it out. */
  ignored?: readonly IgnoredInput[]
  /** What the rule made of a sum of money, when the run was asked for one. */
  account?: AccountResult
}

/** One line of the trial log. Every run counts, including the bad ones. */
export interface TrialRecord {
  id: string
  userId: string
  ts: number
  datasetId: string
  datasetVersion: string
  ruleHash: string
  rule: Rule
  reaction: Reaction
  locked: boolean
  stats: BacktestStats
  verdict: BacktestVerdict
}
