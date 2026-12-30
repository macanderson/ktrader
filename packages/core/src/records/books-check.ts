/**
 * Whether what ktrader booked agrees with what Kalshi says, day by day. A day is one
 * of New York's.
 *
 * With real money an order is compared as a whole: its contracts, what they traded for
 * and its fees. Not fill by fill, because the bot books a fill that Kalshi never named as
 * one for the rest of its order. An order belongs to the day of its first fill at Kalshi,
 * and a payout to the day on which Kalshi settled the market. What a person traded by hand
 * is no order of a bot and is left out on both sides.
 *
 * On paper there is no account at Kalshi. There the result of each market is compared with
 * the one that Kalshi published.
 */
import { paidFor, payoutOf } from "../market"
import type { Ending } from "../market"
import { newYorkDay, newYorkDayStart } from "../time"
import { CENT, CONTRACT } from "../units"
import type { Micros, Price, Qty } from "../units"

/** Less than this is rounding and no difference. */
export const BOOKS_CENT: Micros = CENT * CONTRACT

const HOUR = 60 * 60_000

/** One order of the bot with all its fills, as one side has it. */
export interface OrderBooks {
  orderId: string
  ticker: string
  /** Its first fill. */
  ts: number
  /** Below zero for contracts of YES that were sold, which is the same as buying NO. */
  qty: Qty
  /** The YES price times the contracts. */
  value: Micros
  fees: Micros
}

/** One market that the bot traded, as ktrader has it. */
export interface MarketBooks {
  ticker: string
  /** Contracts of YES that it held to the end. Below zero for contracts of NO. */
  held: Qty
  result: Ending | null
  /** When ktrader learned the result. Null while it has none, and when that was not kept. */
  settledTs: number | null
  closeTs: number | null
}

/** What Kalshi paid for one market. */
export interface Settlement {
  ticker: string
  ts: number
  /** Null when Kalshi names none. */
  result: Ending | null
  /** Contracts of YES that the account held, below zero for NO. With those that a person bought by hand. Null when Kalshi counts both sides. */
  held: Qty | null
  /** What the account got for them. Null when Kalshi does not say it exactly. */
  paid: Micros | null
}

/** What Kalshi published about one market. */
export interface PublishedResult {
  ticker: string
  closeTs: number
  result: Ending | null
}

export type DifferenceKind =
  /** Contracts that filled. */
  | "contracts"
  /** What the contracts traded for. */
  | "value"
  | "fee"
  | "payout"
  /** What one YES contract paid. */
  | "result"

export interface BooksDifference {
  kind: DifferenceKind
  /** Null for all orders or markets of the day together: each one is off by less than a cent. */
  ticker: string | null
  /** Null when it is about a market. */
  orderId: string | null
  /** Both sides: `Qty` for contracts, `Price` for a result, `Micros` for the rest. Null where that side has nothing. */
  booked: number | null
  kalshi: number | null
}

/** Everything of one day added up, as one side has it. */
export interface BooksTotals {
  contracts: Qty
  value: Micros
  fees: Micros
  payouts: Micros
}

export interface BooksDay {
  /** "2026-12-29", New York. */
  day: string
  comparedTs: number
  /** Orders and markets that were compared. */
  orders: number
  markets: number
  /** Markets that closed on the day and have no result on either side. */
  waiting: number
  /** Null on paper. */
  totals: { booked: BooksTotals; kalshi: BooksTotals } | null
  /** Empty when both sides agree. At most `MOST_DIFFERENCES`. */
  differences: BooksDifference[]
  /** Differences that found no room in the list. */
  more: number
}

export const MOST_DIFFERENCES = 50

/** The cash at one moment, by the bot and by Kalshi. */
export interface CashCheck {
  ts: number
  booked: Micros
  kalshi: Micros
}

export const isCashOff = ({ booked, kalshi }: CashCheck): boolean =>
  Math.abs(booked - kalshi) >= BOOKS_CENT

/** Everything that the check found so far, for one bot. */
export interface BooksCheck {
  days: BooksDay[]
  /** Null while it was not compared, and on paper. */
  cash: CashCheck | null
  /** Why the last try could not compare anything, in plain words. */
  problem: string | null
}

/** A day of New York, with its first moment and the first moment of the next one. */
export interface DayRange {
  day: string
  from: number
  to: number
}

/** The days from the one that `from` is in on that had ended by `until`, oldest first. */
export function endedDays(from: number, until: number): DayRange[] {
  const days: DayRange[] = []
  let start = newYorkDayStart(from)
  for (;;) {
    // A day has 23 to 25 hours, so this is early on the next one.
    const end = newYorkDayStart(start + 26 * HOUR)
    if (end > until) return days
    days.push({ day: newYorkDay(start), from: start, to: end })
    start = end
  }
}

const isOff = (booked: Micros, kalshi: Micros): boolean =>
  Math.abs(booked - kalshi) >= BOOKS_CENT

const payoutFor = (held: Qty, result: Ending): Micros =>
  Math.abs(held) * paidFor(held > 0 ? "yes" : "no", result)

const byKey = <T>(rows: readonly T[], key: (row: T) => string) =>
  new Map(rows.map((row) => [key(row), row]))

const none = (): BooksTotals => ({
  contracts: 0,
  value: 0,
  fees: 0,
  payouts: 0,
})

interface Draft extends Omit<BooksDay, "comparedTs" | "more" | "totals"> {
  totals: { booked: BooksTotals; kalshi: BooksTotals }
}

const draftsFor = (days: readonly string[]): Map<string, Draft> =>
  new Map(
    days.map((day) => [
      day,
      {
        day,
        orders: 0,
        markets: 0,
        waiting: 0,
        totals: { booked: none(), kalshi: none() },
        differences: [],
      },
    ])
  )

const finished = (
  drafts: ReadonlyMap<string, Draft>,
  now: number,
  hasTotals: boolean
): BooksDay[] =>
  [...drafts.values()].map(({ totals, differences, ...day }) => ({
    ...day,
    comparedTs: now,
    totals: hasTotals ? totals : null,
    differences: differences.slice(0, MOST_DIFFERENCES),
    more: Math.max(0, differences.length - MOST_DIFFERENCES),
  }))

export interface AccountBooks {
  /** From a day before the first of the days on, so that no order is cut in two. */
  booked: { orders: readonly OrderBooks[]; markets: readonly MarketBooks[] }
  /** Of the bot's own orders only. The settlements are the account's. */
  kalshi: {
    orders: readonly OrderBooks[]
    settlements: readonly Settlement[]
  }
}

/** The bot with real money: compares these days with the account at Kalshi. */
export function compareAccount(
  days: readonly string[],
  { booked, kalshi }: AccountBooks,
  now: number
): BooksDay[] {
  const drafts = draftsFor(days)
  const ours = byKey(booked.orders, ({ orderId }) => orderId)
  const theirs = byKey(kalshi.orders, ({ orderId }) => orderId)
  /** Contracts that Kalshi has and ktrader lacks, by market. */
  const lacking = new Map<string, Qty>()

  for (const orderId of new Set([...theirs.keys(), ...ours.keys()])) {
    const [own, other] = [ours.get(orderId), theirs.get(orderId)]
    const order = other ?? own
    if (!order) continue
    const { ticker } = order
    const gap = (other?.qty ?? 0) - (own?.qty ?? 0)
    lacking.set(ticker, (lacking.get(ticker) ?? 0) + gap)
    const draft = drafts.get(newYorkDay(order.ts))
    if (!draft) continue
    draft.orders += 1
    for (const [side, row] of [
      ["booked", own],
      ["kalshi", other],
    ] as const) {
      if (!row) continue
      const total = draft.totals[side]
      total.contracts += Math.abs(row.qty)
      total.value += row.value
      total.fees += row.fees
    }
    const add = (kind: DifferenceKind, of: (row: OrderBooks) => number) =>
      draft.differences.push({
        kind,
        ticker,
        orderId,
        booked: own ? of(own) : null,
        kalshi: other ? of(other) : null,
      })
    // Other contracts have another price and another fee as well. That is one difference and not three.
    if (!own || !other || gap !== 0) {
      add("contracts", ({ qty }) => Math.abs(qty))
      continue
    }
    if (isOff(own.value, other.value)) add("value", ({ value }) => value)
    if (isOff(own.fees, other.fees)) add("fee", ({ fees }) => fees)
  }

  const markets = byKey(booked.markets, ({ ticker }) => ticker)
  const settled = byKey(kalshi.settlements, ({ ticker }) => ticker)
  for (const ticker of new Set([
    ...markets.keys(),
    ...theirsTickers(kalshi.orders),
  ])) {
    const market = markets.get(ticker)
    const settlement = settled.get(ticker)
    const ts = settlement?.ts ?? market?.settledTs ?? null
    const draft = ts === null ? undefined : drafts.get(newYorkDay(ts))
    if (!draft) continue
    const own = market?.held ?? 0
    const ourPay =
      market && market.result !== null ? payoutFor(own, market.result) : null
    const theirPay = settlement
      ? paidToBot(settlement, own + (lacking.get(ticker) ?? 0))
      : null
    // Kalshi settled it and does not say at what. Nobody can compare that.
    if (settlement && theirPay === null) {
      draft.waiting += 1
      continue
    }
    draft.markets += 1
    draft.totals.booked.payouts += ourPay ?? 0
    draft.totals.kalshi.payouts += theirPay ?? 0
    const isSame =
      ourPay === null
        ? theirPay === null
        : theirPay === null
          ? ourPay < BOOKS_CENT
          : !isOff(ourPay, theirPay)
    if (!isSame)
      draft.differences.push({
        kind: "payout",
        ticker,
        orderId: null,
        booked: ourPay,
        kalshi: theirPay,
      })
  }

  for (const { totals, differences } of drafts.values())
    for (const [kind, of] of [
      ["value", "value"],
      ["fee", "fees"],
      ["payout", "payouts"],
    ] as const)
      if (
        isOff(totals.booked[of], totals.kalshi[of]) &&
        !differences.some(
          (one) => one.kind === kind || one.kind === "contracts"
        )
      )
        differences.push({
          kind,
          ticker: null,
          orderId: null,
          booked: totals.booked[of],
          kalshi: totals.kalshi[of],
        })
  return finished(drafts, now, true)
}

const theirsTickers = (orders: readonly OrderBooks[]): Set<string> =>
  new Set(orders.map(({ ticker }) => ticker))

/** What Kalshi paid for the contracts of the bot's own orders. Null when it cannot be told. */
function paidToBot(
  { held, paid, result }: Settlement,
  own: Qty
): Micros | null {
  if (paid !== null && held === own) return paid
  // A person held contracts of the market as well, or closed those of the bot by hand.
  return result === null ? null : payoutFor(own, result)
}

/** The bot on paper: compares the result of every market with what Kalshi published. */
export function compareResults(
  days: readonly string[],
  booked: readonly MarketBooks[],
  published: readonly PublishedResult[],
  now: number
): BooksDay[] {
  const drafts = draftsFor(days)
  const theirs = byKey(published, ({ ticker }) => ticker)
  for (const { ticker, result } of booked) {
    const other = theirs.get(ticker)
    const draft = other && drafts.get(newYorkDay(other.closeTs))
    if (!draft) continue
    if (result === null && other.result === null) {
      draft.waiting += 1
      continue
    }
    draft.markets += 1
    if (result !== other.result)
      draft.differences.push({
        kind: "result",
        ticker,
        orderId: null,
        booked: priceOf(result),
        kalshi: priceOf(other.result),
      })
  }
  return finished(drafts, now, false)
}

const priceOf = (result: Ending | null): Price | null =>
  result === null ? null : payoutOf(result)

/** Up to which day the two sides agree. */
export interface BooksAgreement {
  /** The newest day that was compared. */
  comparedThrough: string
  /** The newest day on which both sides agreed. Null when there is none. */
  through: string | null
  /** The days with a difference up to `comparedThrough`, oldest first. */
  except: string[]
}

/** Null while no day was compared. */
export function booksAgreement(
  days: readonly Pick<BooksDay, "day" | "differences">[]
): BooksAgreement | null {
  const sorted = [...days].sort((a, b) => (a.day < b.day ? -1 : 1))
  const newest = sorted.at(-1)
  if (!newest) return null
  const good = sorted.filter(({ differences }) => differences.length === 0)
  return {
    comparedThrough: newest.day,
    through: good.at(-1)?.day ?? null,
    except: sorted
      .filter(({ differences }) => differences.length > 0)
      .map(({ day }) => day),
  }
}
