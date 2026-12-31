/**
 * What a rule makes of a sum of money.
 *
 * A backtest says what one contract earned on average. This says it in dollars:
 * an account starts with a sum, every trade is sized the way the bot sizes it,
 * and each result goes back into the account before the next trade is sized.
 */
import { DEFAULT_EDGE } from "./edge-track"
import type { EdgeReading } from "./edge-track"
import type { BotMoney } from "./money"
import { DOLLAR } from "./units"
import type { Micros, Qty } from "./units"

/**
 * How many contracts the best price offered each time somebody looked at an order book, by
 * the series of the market. In a run all orders that take from the same side of a contract at
 * the same moment buy together no more than one of these looks showed, picked by chance
 * (`sim/account.ts`). `@ktrader/live/book-offers` takes them from the bot's own signals.
 */
export type BookOffers = Readonly<Record<string, readonly Qty[]>>

export interface AccountSettings {
  /** What the account starts with. */
  start: Micros
  /**
   * How a trade is sized: the bot's own settings. With `edge` left out the Kelly
   * stake follows the edge that the trades of the run bring in, the way it does for
   * a new account of the bot.
   */
  money: Pick<BotMoney, "sizing" | "minTrade" | "maxTrade" | "edge">
  /**
   * The most contracts one order buys: the bot's own largest order. Null for no
   * bound. Then the sizes follow the account however far it grows, and an order
   * stops only at `MOST_QTY` (units.ts), about nine billion contracts, where what it
   * pays out can no longer be counted to the millionth.
   */
  mostContracts: number | null
  /**
   * What order books really offered. The saved days do not say it, so without a look at
   * the books of a series no order is cut there. It is no setting of the bot, which reads
   * the book itself (`withinBook`), so `AccountResult.settings` leaves it out.
   */
  offers?: BookOffers
  /**
   * For an order that is held to no look, because it waits for somebody or nobody looked at
   * the books of its series: the size above which it counts as more than the best price offers. The result counts the orders that were larger: at the
   * exchange they would have paid more than the run says. Left out it is `USUAL_OFFER`.
   * Null: nothing is counted.
   */
  usualOffer?: number | null
}

/** The size above which an order counts as more than the best price offers, where the settings do not say. In contracts. */
export const USUAL_OFFER = 2_000

/**
 * A hundred dollars, half of the Kelly stake, no smallest and no largest trade,
 * and no largest order: the sizes follow the account as it grows and the edge that
 * its trades bring in, as the bot's do.
 */
export const DEFAULT_ACCOUNT: AccountSettings = {
  start: 100 * DOLLAR,
  money: {
    sizing: { kind: "kelly", fraction: 0.5 },
    minTrade: 0,
    maxTrade: null,
    edge: DEFAULT_EDGE,
  },
  mostContracts: null,
}

/** One New York month of the account. */
export interface AccountMonth {
  /** As "2026-11". */
  month: string
  /** What the account was worth when the month began and when it ended. */
  start: Micros
  end: Micros
  trades: number
}

/**
 * What the same days could have brought in another order. A day that is drawn
 * again trades in the account as it stands by then: every order gets the size
 * that the same settings give it there, and none is larger than `mostContracts`.
 */
export interface AccountRange {
  /** How many times the days were drawn again. */
  paths: number
  /** What the account ended with in the worst twentieth, the middle and the best twentieth of them. */
  low: Micros
  middle: Micros
  high: Micros
  /** The share of them that ended above the start. */
  profitable: number
}

/** How many of the newest days say how often a strategy trades now. */
export const RECENT_DAYS = 28

/** What the sums of a test rest on: which days, how many trades, and what they made. */
export interface TestBasis {
  /** The first open and the last close of the markets that were tested. */
  from: number
  to: number
  /** Trades at the size in the rules, and New York days with one. */
  trades: number
  tradingDays: number
  /** What a contract made after its fees, and the half-width of its 95% interval, as in `BacktestStats`. */
  net: number
  margin: number
  /** Trades a day over the whole test, and over its last `RECENT_DAYS` days. A replay trades as often as the rarer of the two. */
  tradesADay: number
  lately: number
  /**
   * Whether these are the locked weeks, which a rule is tested on once and only after it was
   * committed. It does not say that nobody had seen them: other rules had their look at the
   * same weeks, and the nightly tests replay them too. On every other test the rule was chosen
   * with some of the days in view.
   */
  isLocked: boolean
  /**
   * How many looks at order books say what an order could buy. Null when that does not hold for
   * every order: nobody has looked at the books of a series, or a rule waits for somebody
   * instead of taking what a book offers.
   */
  looks: number | null
}

/** What replays ended with: 5 of 100 at or below `low`, half at or below `middle`, 95 at or below `high`. */
export interface ReplayEnds {
  low: Micros
  middle: Micros
  high: Micros
  /** The share of replays that ended above the start. */
  profitable: number
}

/**
 * The K Profit Score and the K Safety Score of one test with an account, with
 * what they are read from. `sim/k-scores.ts` works them out and says how. Sums
 * are what the account ended with, shares are from 0 to 1.
 */
export interface KScores extends ReplayEnds {
  /** From 1 to 100: 1 when the middle replay won nothing, 50 for ten times the start, 100 for a hundred times. */
  profit: number
  /** From 1 to 100: higher when more replays ended above the start and they fell less on the way. */
  safety: number
  /** How long each replay is. */
  days: number
  /** How many replays. */
  paths: number
  start: Micros
  /** The share of replays in which 99 of every 100 dollars of the start were gone at the end of some day. */
  dead: number
  /** The deepest fall from a high, from day to day, as a share of that high: the middle one of all replays. */
  fall: number
  /** Missing in scores from before they said what they rest on. */
  basis?: TestBasis
  /**
   * The same replays, had the contracts made half of what they made in the test, and had
   * they made nothing and lost their fees. The stakes stay those of the test: the bot would
   * lower them once it measures the weaker edge, so a long loss comes out worse here.
   * Missing like `basis`.
   */
  weaker?: { half: ReplayEnds; none: ReplayEnds }
}

/** What a K score says, as a traffic light: bad is red, fair is amber, good is green. */
export type ScoreTone = "good" | "fair" | "bad"

/** The lowest K score that is good, and the lowest that is fair: a third of the scale each. */
export const GOOD_SCORE = 67
export const FAIR_SCORE = 34

/** The same for the K Profit Score and the K Safety Score. It colours a score and decides nothing. */
export const scoreTone = (score: number): ScoreTone =>
  score >= GOOD_SCORE ? "good" : score >= FAIR_SCORE ? "fair" : "bad"

/** Ten times the start is this many points of the K Profit Score, and a hundred times is twice as many. */
const POINTS_FOR_TENFOLD = 50

/** The K Profit Score of a middle replay before it is held between 1 and 100. */
export const profitPoints = ({
  start,
  middle,
}: Pick<KScores, "start" | "middle">): number =>
  Math.round(POINTS_FOR_TENFOLD * Math.log10(middle / start))

/**
 * For a list with the higher K Profit Score first. The score says no more past its two
 * ends, so among equals the points decide: of two with 100 the one that made more is
 * first. With the same points the safer one is.
 */
export const byKProfit = (a: KScores, b: KScores): number =>
  b.profit - a.profit ||
  profitPoints(b) - profitPoints(a) ||
  b.safety - a.safety

/**
 * How the stakes of a run followed the edge that its own trades brought in. The run
 * keeps the same tally as the bot, and reads it at every full hour: `edge-track.ts`.
 */
export interface AccountEdge {
  /** The smallest share of the full stake that a trade was sized by. 1 when it was never less. */
  lowest: number
  /** What the trades of the whole run say at its end. */
  reading: EdgeReading
}

export interface AccountResult {
  /** The settings as the run used them, without `offers`: `usualOffer` and `money.edge` are filled in. */
  settings: AccountSettings
  /** What the account was worth at the end. `end - settings.start` is the profit. */
  end: Micros
  lowest: Micros
  highest: Micros
  /**
   * The deepest fall from a high point, in money and as a share of that high
   * point. The two need not be the same fall: an account that has grown falls
   * further in money.
   */
  worstFall: Micros
  worstFallShare: number
  /** Days from the first market to the last, and days with a trade. */
  days: number
  tradingDays: number
  trades: number
  /**
   * Orders to get in that traded. A rule that buys in turns has several to a trade.
   * `capped`, `trimmed`, and `beyondOffer` are a part of these, never of `trades`.
   * Missing in results from before it was counted.
   */
  orders?: number
  /**
   * Orders cut down to `mostContracts`, and trades left out because the cash at
   * hand did not pay for a hundredth of one, or because what was left of an order that
   * was cut is less than the smallest trade. A rule that looks again and again counts
   * once until it gets in. A rule that buys in turns counts every turn. An order
   * is in one of these counts at most: left out, or else cut to the cash, or else
   * cut to the bound. An order that was cut counts once it trades: one that went
   * out and bought nothing is in `missed` alone.
   */
  capped: number
  skipped: number
  /**
   * Orders made smaller because the cash at hand did not pay for all of the stake.
   * One that only made room for rounding, two cents at most, is not counted. Missing
   * in results from before it was counted.
   */
  trimmed?: number
  /**
   * Trades left out because the settings gave them no stake: a Kelly stake where
   * the odds do not beat the price, or a sum that does not pay for a hundredth of a
   * contract. Counted like `skipped`. Missing in results from before it was counted: those
   * have them in `skipped`.
   */
  unstaked?: number
  /**
   * Orders cut down to what a look at the order book had left for them. They are in none of the
   * counts above. Missing where nobody looked, where every order waits for somebody, and in
   * results from before it was counted.
   */
  cutToBook?: number
  /**
   * Orders of more contracts than `settings.usualOffer`, among those held to no look. The run filled each of
   * them whole at the price that the data shows, which is kinder than an exchange
   * is to an order that large. Missing when nothing was counted, and in results
   * from before it was counted.
   */
  beyondOffer?: number
  /**
   * Orders to get in that went out to trade at once and bought nothing: the price
   * had passed their limit by the time they arrived, or nobody was there. Missing
   * in results from before it was counted.
   */
  missed?: number
  /**
   * Missing when the settings do not let the stakes follow the edge, and in results
   * from before a run could: their stakes were the full ones all the way.
   */
  edge?: AccountEdge
  fees: Micros
  /** Growth in an average month of 30 days as a share: 0.25 is 25%. Null with fewer than two days. */
  monthlyGrowth: number | null
  byMonth: AccountMonth[]
  /** What the account was worth over time, thinned to a few hundred points. */
  curve: { ts: number; worth: Micros }[]
  /** Null while there are too few days to draw again. */
  range: AccountRange | null
  /** Null like `range`. Missing in results from before it was worked out. */
  kScores?: KScores | null
}

/** What one strategy of a set did in the account that all of them share. */
export interface AccountPartResult {
  /** What it made after fees. The parts add up to what the account made. */
  made: Micros
  fees: Micros
  trades: number
  /** The part of a whole stake that its next trade would get: its share in the set, and what its own trades say of its edge. */
  lastShare: number
  /** Missing when the settings do not let the stakes follow the edge. */
  edge?: AccountEdge
}

/** What a set of strategies made of one account. Every count is one of all parts together, and a day counts when any part traded on it. */
export interface SetAccountResult extends Omit<AccountResult, "edge"> {
  /** In the order of the set. */
  parts: AccountPartResult[]
}

/** The money of a run in short: what an account started with, what it ended with and over how many days. */
export interface RunMoney {
  start: Micros
  end: Micros
  days: number
  /** Null while there are too few days to score. Missing in a run from before the scores. */
  kScores?: KScores | null
}

export const runMoneyOf = ({
  settings,
  end,
  days,
  kScores,
}: Omit<AccountResult, "edge">): RunMoney => ({
  start: settings.start,
  end,
  days,
  kScores,
})
