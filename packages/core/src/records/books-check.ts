/**
 * Whether what ktrader booked agrees with what Kalshi says, day by day. A day is one
 * of New York's.
 *
 * Its parts, in this order: what is compared (`OrderBooks` to `PublishedResult`), what is
 * found (`BooksDifference` to `BooksCheck`), the days, `compareAccount` for real money,
 * `compareResults` for paper, and `booksAgreement`.
 *
 * With real money an order is compared as a whole: its contracts, what they traded for
 * and its fees. Not fill by fill, because the bot books a fill that Kalshi never named as
 * one for the rest of its order. An order belongs to the day of its first fill at Kalshi,
 * and a payout to the day on which Kalshi settled the market. What a person traded by hand
 * is no order of a bot and is left out on both sides.
 *
 * On paper there is no account at Kalshi. There the result of each market is compared with
 * the one that Kalshi published.
 *
 * Those are the results in ktrader's own journal, which the trade record goes by. What the
 * bot itself went by is in the profit of its run: `compareProfit` in `books-profit.ts`.
 */
import type { CapitalPart } from "../bots/capital"
import { paidFor, payoutOf } from "../market"
import type { Ending } from "../market"
import { newYorkDay, newYorkDayStart } from "../time"
import { CENT, CONTRACT } from "../units"
import type { Micros, Price, Qty } from "../units"
import type { ProfitCheck } from "./books-profit"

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
  /** Null when nobody noted it. */
  closeTs: number | null
  /**
   * Whether ktrader's journal follows its result. It does that for the contracts that it
   * makes predictions about, and a bot trades others as well. There no result is no fault.
   */
  isFollowed: boolean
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
  /** Null when it is not settled yet, or Kalshi does not say when it was. */
  settledTs: number | null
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
  /** What a run made on the day, after fees. */
  | "profit"

export interface BooksDifference {
  kind: DifferenceKind
  /** Null for all orders or markets of the day together: each one is off by less than a cent. */
  ticker: string | null
  /** Null when it is about a market. */
  orderId: string | null
  /** The run whose profit it is. Left out for every other kind. */
  runId?: string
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
  /** Orders and markets that were compared, and runs whose profit was. */
  orders: number
  markets: number
  runs: number
  /** Markets whose results only the profit of the runs can show, because the journal does not follow them. */
  unfollowed: number
  /** Markets that closed on the day and have no result yet, or that nobody could ask Kalshi about. */
  waiting: number
  /** Null on paper. */
  totals: { booked: BooksTotals; kalshi: BooksTotals } | null
  /** Empty when both sides agree. At most `MOST_DIFFERENCES`. */
  differences: BooksDifference[]
  /** Differences that found no room in the list. */
  more: number
}

export const MOST_DIFFERENCES = 50

/**
 * The cash of one bot at one moment, by its books and by Kalshi. Both sides are what lies on
 * the exchange of its markets, so neither is a balance to show: that is `cashOnBothSides`.
 */
export interface CashCheck {
  ts: number
  booked: Micros
  /** The cash of the account, or with a `part` what that part of the account comes to. */
  kalshi: Micros
  /** What lay on Kalshi's other exchanges, by Kalshi. Left out with a `part`, and while the bot was moving cash, because Kalshi then counts that nowhere or twice. */
  elsewhere?: Micros
  /** The part of the capital that the bot used, when several bots shared the account (`bots/capital.ts`). Left out when all of it was its own. */
  part?: CapitalPart
  /** Since when they differ without a check in between that found them equal. Left out while they agree. */
  offSince?: number
}

/**
 * All predictions cash of the account by both sides, which is the only cash that is shown
 * (`predictions-balance.ts`). Null when it is not known, and for a bot that has a part.
 */
export const cashOnBothSides = ({
  booked,
  kalshi,
  elsewhere,
  part,
}: CashCheck): Pick<CashCheck, "booked" | "kalshi"> | null =>
  elsewhere === undefined || part !== undefined
    ? null
    : { booked: booked + elsewhere, kalshi: kalshi + elsewhere }

export const isCashOff = ({
  booked,
  kalshi,
}: Pick<CashCheck, "booked" | "kalshi">): boolean =>
  Math.abs(booked - kalshi) >= BOOKS_CENT

/**
 * Everything that the check found so far. The days are about all bots with real money
 * together, or all on paper, and are kept with the one that was there before the list of
 * bots. The cash is about one bot and kept with that one.
 */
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

interface Draft extends Omit<
  BooksDay,
  "comparedTs" | "more" | "totals" | "waiting"
> {
  totals: { booked: BooksTotals; kalshi: BooksTotals }
  /** By ticker, so that none counts twice. */
  waiting: Set<string>
}

const draftsFor = (days: readonly string[]): Map<string, Draft> =>
  new Map(
    days.map((day) => [
      day,
      {
        day,
        orders: 0,
        markets: 0,
        runs: 0,
        unfollowed: 0,
        waiting: new Set(),
        totals: { booked: none(), kalshi: none() },
        differences: [],
      },
    ])
  )

/** Adds what the profits of the runs say. */
function finished(
  drafts: ReadonlyMap<string, Draft>,
  profits: readonly ProfitCheck[],
  now: number,
  hasTotals: boolean
): BooksDay[] {
  for (const { day, runId, gap, unknown } of profits) {
    const draft = drafts.get(day)
    if (!draft) continue
    for (const ticker of unknown) draft.waiting.add(ticker)
    if (unknown.length > 0) continue
    draft.runs += 1
    if (gap)
      draft.differences.push({ kind: "profit", ...gap, orderId: null, runId })
  }
  return [...drafts.values()].map(
    ({ totals, differences, waiting, ...day }) => ({
      ...day,
      waiting: waiting.size,
      comparedTs: now,
      totals: hasTotals ? totals : null,
      differences: differences.slice(0, MOST_DIFFERENCES),
      more: Math.max(0, differences.length - MOST_DIFFERENCES),
    })
  )
}

export interface AccountBooks {
  /** From a day before the first of the days on, so that no order is cut in two. */
  booked: { orders: readonly OrderBooks[]; markets: readonly MarketBooks[] }
  /** Of the bot's own orders only. The settlements are the account's. */
  kalshi: {
    orders: readonly OrderBooks[]
    settlements: readonly Settlement[]
    /**
     * Markets that Kalshi names no settlement for and that nobody could ask it about. It
     * settles nothing where a person closed what the bot held, so without its result
     * nobody can say whether a payout is missing: such a market waits.
     */
    unasked?: ReadonlySet<string>
  }
}

/** The bots with real money: compares these days with the account at Kalshi. */
export function compareAccount(
  days: readonly string[],
  { booked, kalshi }: AccountBooks,
  now: number,
  profits: readonly ProfitCheck[] = []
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
    // Without a settlement it belongs to the day of its close. When ktrader heard of the result says nothing about Kalshi.
    const ts = settlement?.ts ?? market?.closeTs ?? null
    const draft = ts === null ? undefined : drafts.get(newYorkDay(ts))
    if (!draft) continue
    const own = market?.held ?? 0
    if (!settlement && own !== 0 && kalshi.unasked?.has(ticker)) {
      draft.waiting.add(ticker)
      continue
    }
    const ourPay =
      market && market.result !== null ? payoutFor(own, market.result) : null
    const theirPay = settlement
      ? paidToBot(settlement, own + (lacking.get(ticker) ?? 0))
      : null
    // Kalshi settled it and does not say at what, or nobody knows a result yet. Nothing is left to compare where the bot had sold.
    if (theirPay === null && (settlement || ourPay === null)) {
      if (settlement || own !== 0) draft.waiting.add(ticker)
      continue
    }
    if (market && ourPay === null && !market.isFollowed) {
      draft.unfollowed += 1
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
  return finished(drafts, profits, now, true)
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

/** The bots on paper: compares the result of every market with what Kalshi published. */
export function compareResults(
  days: readonly string[],
  booked: readonly MarketBooks[],
  published: readonly PublishedResult[],
  now: number,
  profits: readonly ProfitCheck[] = []
): BooksDay[] {
  const drafts = draftsFor(days)
  const theirs = byKey(published, ({ ticker }) => ticker)
  for (const { ticker, result, closeTs, isFollowed } of booked) {
    const other = theirs.get(ticker)
    const ts = other?.closeTs ?? closeTs
    const draft = ts === null ? undefined : drafts.get(newYorkDay(ts))
    if (!draft) continue
    // Nobody knows a result yet, or Kalshi does not name the market at all.
    if (!other || (result === null && other.result === null)) {
      draft.waiting.add(ticker)
      continue
    }
    if (result === null && !isFollowed) {
      draft.unfollowed += 1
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
  return finished(drafts, profits, now, false)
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
