/**
 * What one bot with real money may use of the account that several of them share.
 *
 * THE CAPITAL is the cash at the exchange and what the bots' open positions cost. It is
 * read again before every turn, so a stake follows every trade, result and payment.
 *
 * ALL OF IT IS IN USE. A bot that is off leaves its share to those that are on
 * (`partInForce`): two bots with 60 and 40 percent use 100 percent between them, and one
 * of them alone uses 100 percent too.
 *
 * HOW A BOT USES IT. Its books hold `allottedCash` in place of the cash of the account.
 * With what it holds, that is its part of the capital. So its stakes, limits and orders
 * are worked out as for an account of its own (`accountValue`), and when the shares move,
 * its books see a payment. A profit of one bot is capital for all of them.
 *
 * WHEN THE CASH IS SHORT, as right after the shares changed while another bot still holds
 * more than its new part, a bot gets the cash that is there and no more. The rest comes
 * with the other bot's next results.
 *
 * On one of Kalshi's exchanges only: `cash` and `positions` are those of the exchange
 * that the bot trades on, and cash elsewhere pays for nothing there.
 */
import type { Position } from "../orders"
import type { Micros } from "../units"

/** What the bots with real money tell each other, so that each knows its part. */
export interface CapitalClaim {
  id: string
  /** Its share of the capital, as in the list of bots. */
  share: number
  /** Whether it may trade right now. */
  isOn: boolean
  /** The series that it trades and those that it still holds something on. */
  series: readonly string[]
}

/** A part of the capital, as two whole numbers. */
export interface CapitalPart {
  of: number
  whole: number
}

export const ALL_CAPITAL: CapitalPart = { of: 1, whole: 1 }

/** The part of one bot right now: its share among those that are on. Itself always counts as on: it asks because it is about to trade. */
export function partInForce(
  claims: readonly CapitalClaim[],
  id: string
): CapitalPart {
  const own = claims.find((claim) => claim.id === id)
  if (!own) return ALL_CAPITAL
  const whole = claims
    .filter((claim) => claim.isOn || claim.id === id)
    .reduce((sum, { share }) => sum + share, 0)
  return whole === 0 ? { of: 0, whole: 1 } : { of: own.share, whole }
}

/** The exchange tells its cash in steps of a hundredth of a cent. Finer than that, the books would never agree with it. */
const CASH_STEP: Micros = 100

/** That part of an amount, rounded down. In two steps, so that no number gets too large to be exact. */
const partOf = (amount: Micros, { of, whole }: CapitalPart): Micros =>
  Math.floor(amount / whole) * of +
  Math.floor(((amount - Math.floor(amount / whole) * whole) * of) / whole)

export interface Allotment {
  /** The cash that the bot's books hold. */
  cash: Micros
  /** The capital of all bots together. */
  capital: Micros
  part: CapitalPart
}

/** Which series count: those of one bot, and those of every bot that shares the account. */
export interface SharedSeries {
  own: ReadonlySet<string>
  all: ReadonlySet<string>
}

/**
 * The cash that a bot with this part of the capital may count on.
 *
 * @param account What the exchange shows, read at one moment.
 * @param seriesOf The series of a market.
 */
export function cashOfPart(
  account: { cash: Micros; positions: readonly Position[] },
  part: CapitalPart,
  { own, all }: SharedSeries,
  seriesOf: (ticker: string) => string
): Allotment {
  const costOn = (series: ReadonlySet<string>): Micros =>
    account.positions
      .filter(({ ticker }) => series.has(seriesOf(ticker)))
      .reduce((sum, { cost }) => sum + cost, 0)
  const capital = account.cash + costOn(all)
  // All of the capital is all of the cash, whatever others hold.
  if (part.of === part.whole) return { cash: account.cash, capital, part }
  const due = partOf(capital, part) - costOn(own)
  const cash = Math.max(0, Math.min(account.cash, due))
  return { cash: cash - (cash % CASH_STEP), capital, part }
}

/** The cash that a bot may count on right now, by what all of them claim. */
export const allotted = (
  account: { cash: Micros; positions: readonly Position[] },
  claims: readonly CapitalClaim[],
  id: string,
  seriesOf: (ticker: string) => string
): Allotment =>
  cashOfPart(
    account,
    partInForce(claims, id),
    {
      own: new Set(claims.find((claim) => claim.id === id)?.series ?? []),
      all: new Set(claims.flatMap(({ series }) => series)),
    },
    seriesOf
  )

/**
 * Whether the positions on a series are this bot's business. A bot with a series of its
 * own sees that one alone. The old bot sees everything that no other bot claims, so that
 * it still takes in what a person trades by hand on its markets.
 */
export const seesSeries = (
  claims: readonly CapitalClaim[],
  bot: { id: string; series: string | null },
  series: string
): boolean =>
  bot.series === null
    ? !claims.some(
        (claim) => claim.id !== bot.id && claim.series.includes(series)
      )
    : series === bot.series
