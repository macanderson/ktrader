/**
 * A rule traded on one account.
 *
 * A backtest replays every market by itself, at the size that is written in the
 * rule. This replays the markets together on one sum of money. All of them take
 * their steps in the order of time. Every entry is sized the way the bot sizes it,
 * by what the account is worth at that moment, and every result is back in the
 * account before the next entry is sized. So the answer is in dollars: what the
 * sum would have become.
 *
 * - What the account is worth is its cash plus what is open at what it cost, the
 *   way the bot counts it. Nothing that happens later plays a part.
 * - An order never opens more than the largest order its owner set, and never
 *   costs more than the cash at hand, at its own limit and with its fee. Cash that
 *   another order out there may still need is not at hand. What the cash does not
 *   cover is cut off, and an order that cannot pay for one contract is not sent.
 * - Markets that are open at the same time share the cash. At the same moment the
 *   one that opened first goes first.
 */
import type {
  AccountMonth,
  AccountRange,
  AccountResult,
  AccountSettings,
} from "../account"
import type { BacktestTrade, MarketBars } from "../backtest"
import { tradeFee } from "../fees"
import type { FeeSchedule } from "../market"
import { createRandom } from "../math/random"
import type { Random } from "../math/random"
import { DEFAULT_MONEY, moneySizer } from "../money"
import type { BotMoney } from "../money"
import type { Order, OrderRequest, Position } from "../orders"
import { flatPosition } from "../risk/account"
import type { Rule } from "../rule"
import { newYorkDay, newYorkDayStart } from "../time"
import { CONTRACT, PRICE_ONE } from "../units"
import type { Micros, Qty } from "../units"
import type { ReplaySettings, ReplaySteps } from "./replay"

/** A balance moves in steps of a hundredth of a cent, so a fill can cost that much more than its price and its fee. */
const ROUNDING: Micros = 100
const HOUR = 3_600_000
/** Days are drawn again in runs of a week, so that a weekend stays next to its Friday. */
export const DAYS_IN_A_ROW = 7
/** How many times the days are drawn again. */
export const PATHS = 2_000
/** With fewer days that traded, drawing them again says nothing. */
export const MIN_DAYS_TO_DRAW = 20
const MAX_CURVE_POINTS = 400

type Hooks = Required<Pick<ReplaySettings, "sizeOf" | "fit">>

export interface AccountInput {
  rule: Rule
  /** The markets in which the rule may want to trade, in any order. */
  markets: readonly MarketBars[]
  /** The first open and the last close of the whole run. It may hold more markets than are listed here. */
  from: number
  to: number
  settings: AccountSettings
  fees: FeeSchedule
  /** Starts the replay of one market with the sizes that the account gives it. */
  start: (market: MarketBars, hooks: Hooks) => ReplaySteps
  /** For drawing the days again: the same seed draws the same days. */
  seed: number
}

/** Why an account cannot be traded, in words for its owner. Null when it can. */
export function accountProblem({
  start,
  money,
  mostContracts,
}: AccountSettings): string | null {
  if (!(Number.isSafeInteger(start) && start > 0))
    return "The account has to start with some money."
  if (mostContracts !== null && !(mostContracts >= 1))
    return "The largest order has to be one contract or more."
  const { sizing, minTrade, maxTrade } = money
  if (!(sizeIn(sizing) > 0 && sizeIn(sizing) < Infinity))
    return "The size of a trade has to be more than zero."
  if (!(minTrade >= 0 && minTrade < Infinity))
    return "The smallest trade has to be zero or more."
  if (maxTrade !== null && !(maxTrade > 0))
    return "The largest trade has to be more than zero."
  return null
}

/** The one number that a way of sizing is set by. */
function sizeIn(sizing: BotMoney["sizing"]): number {
  switch (sizing.kind) {
    case "kelly":
      return sizing.fraction
    case "percent":
      return sizing.percent
    case "dollars":
      return sizing.dollars
    case "contracts":
      return sizing.contracts
  }
}

type Priced = Pick<OrderRequest, "book" | "price" | "postOnly">

/** What the side that an order buys pays for one contract. */
const paidBy = ({ book, price }: Priced): number =>
  book === "bid" ? price : PRICE_ONE - price

const feeOf = (
  order: Priced,
  price: number,
  qty: Qty,
  fees: FeeSchedule
): Micros => tradeFee(price, qty, fees, order.postOnly ? "maker" : "taker")

/** What `qty` of an order costs at its own price, with its fee. */
function stakeOf(order: Priced, qty: Qty, fees: FeeSchedule): Micros {
  const paid = paidBy(order)
  return paid * qty + feeOf(order, paid, qty, fees)
}

/** What an order brings in at its own price, after its fee, for the `qty` of it that closes what is held. */
function proceedsOf(order: Priced, qty: Qty, fees: FeeSchedule): Micros {
  const got = PRICE_ONE - paidBy(order)
  return got * qty - feeOf(order, got, qty, fees)
}

/** Whether an order works against what is held, so that it frees money before it costs any. */
const closes = (
  { book }: Pick<OrderRequest, "book">,
  { qty }: Pick<Position, "qty">
): boolean => (book === "ask" ? qty > 0 : qty < 0)

/** The cash that the orders that are out may still need. What only closes a position needs none. */
function setAside(
  entries: readonly Order[],
  held: Position,
  fees: FeeSchedule
): Micros {
  let sum = 0
  for (const order of entries) {
    const closing = closes(order, held) ? Math.abs(held.qty) : 0
    if (order.qty > closing)
      sum += stakeOf(order, order.qty - closing, fees) + ROUNDING
  }
  return sum
}

/** Above this size the fee of one order can no longer be worked out exactly. */
const mostPriced = ({ multiplier }: FeeSchedule): Qty =>
  Math.floor(
    Number.MAX_SAFE_INTEGER /
      (7 * Math.max(1, multiplier) * (PRICE_ONE / 2) ** 2) /
      CONTRACT
  ) * CONTRACT

/** What one market adds to the account, as of its last step. */
interface Share {
  position: Position
  cash: Micros
  worth: Micros
  /** Cash set aside for its orders that are out. */
  aside: Micros
  /** Whether the money said no the last time the rule wanted to get in. */
  isRefused: boolean
}

/** One market at the table. */
interface Seat {
  /** Its place in the order the markets open: at the same moment the lower one goes first. */
  place: number
  /** When its next step is due. */
  ts: number
  steps: ReplaySteps
  share: Share
}

const isFirst = (a: Seat, b: Seat): boolean =>
  a.ts < b.ts || (a.ts === b.ts && a.place < b.place)

/** Adds a seat to the table. The one that moves next is always at the front. */
function sitDown(table: Seat[], seat: Seat): void {
  let at = table.length
  table.push(seat)
  while (at > 0) {
    const above = (at - 1) >> 1
    const other = table[above]
    if (!other || !isFirst(seat, other)) break
    table[at] = other
    at = above
  }
  table[at] = seat
}

/** Puts a seat in its place again, starting at the front, where a seat has just moved or left. */
function sink(table: Seat[], seat: Seat): void {
  let at = 0
  for (;;) {
    const left = 2 * at + 1
    const [a, b] = [table[left], table[left + 1]]
    if (!a) break
    const [below, other] = b && isFirst(b, a) ? [left + 1, b] : [left, a]
    if (!isFirst(other, seat)) break
    table[at] = other
    at = below
  }
  table[at] = seat
}

const byOpen = (a: MarketBars, b: MarketBars): number =>
  a.openTs - b.openTs ||
  a.closeTs - b.closeTs ||
  (a.ticker < b.ticker ? -1 : a.ticker > b.ticker ? 1 : 0)

export function runAccount(input: AccountInput): AccountResult {
  const { settings, fees, from, to } = input
  const { start } = settings
  // The size of the account is its own: the bot's starting money plays no part here.
  const money: BotMoney = {
    ...DEFAULT_MONEY,
    ...settings.money,
    bankroll: start,
    openedTs: 0,
  }
  const priced = mostPriced(fees)
  const most =
    settings.mostContracts === null
      ? priced
      : Math.min(Math.floor(settings.mostContracts * CONTRACT), priced)
  const inTurns = input.rule.every !== undefined

  /** The account, with every market counted as of its last step. */
  let cash = start
  let worth = start
  let aside = 0
  let [capped, trimmed, skipped] = [0, 0, 0]
  const moves: Move[] = []
  const trades: BacktestTrade[] = []

  const leaveOut = (share: Share): void => {
    // A rule that buys in turns asks once a turn. Any other rule asks again at every look, and that is still one trade.
    if (inTurns || !share.isRefused) skipped++
    share.isRefused = true
  }

  const hooksOf = (share: Share): Hooks => ({
    sizeOf(rule, side, price, view) {
      const { position } = view
      const now = worth - share.worth + position.realized - position.fees
      const sizer = moneySizer(money, now)
      const qty = sizer(rule, side, price, view)
      if (qty > 0) return qty
      // When enough is held already, the size is at work, and no trade is left out.
      const flat = { ...view, position: flatPosition(position.ticker) }
      const isEnough = position.qty !== 0 && sizer(rule, side, price, flat) > 0
      if (!isEnough) leaveOut(share)
      return 0
    },
    fit(order, _ts, held, entries) {
      const closing = closes(order, held)
        ? Math.min(order.qty, Math.abs(held.qty))
        : 0
      const freed = Math.min(closing, priced)
      const asked = order.qty - closing
      if (asked <= 0) return freed
      const wanted = Math.min(asked, most, priced - freed)
      const mine = held.realized - held.fees - held.cost
      const needed = aside - share.aside + setAside(entries, held, fees)
      const back = freed > 0 ? proceedsOf(order, freed, fees) : 0
      const free = cash - share.cash + mine - needed + back - ROUNDING
      // The fee of many contracts is never more than that many fees of one, so this many can be paid for.
      const paysFor =
        Math.floor(free / stakeOf(order, CONTRACT, fees)) * CONTRACT
      const bought = Math.min(wanted, Math.max(0, paysFor))
      if (bought <= 0) {
        if (wanted > 0) leaveOut(share)
        else capped++
        return freed
      }
      share.isRefused = false
      if (bought < wanted) trimmed++
      else if (wanted < asked) capped++
      return freed + bought
    },
  })

  /** Counts what a market did in its last step, at the moment `ts`. */
  const book = ({ steps, share }: Seat, ts: number): void => {
    const position = steps.position()
    const entries = steps.entries()
    if (position === share.position && entries.length + share.aside === 0)
      return
    const mine = position.realized - position.fees
    const needs = setAside(entries, position, fees)
    if (mine !== share.worth) moves.push({ ts, worth: mine - share.worth })
    cash += mine - position.cost - share.cash
    worth += mine - share.worth
    aside += needs - share.aside
    share.position = position
    share.cash = mine - position.cost
    share.worth = mine
    share.aside = needs
  }

  const waiting = input.markets.toSorted(byOpen)
  const table: Seat[] = []
  let opened = 0
  for (;;) {
    const [first, next] = [table[0], waiting[opened]]
    // A market sits down before anything happens at or after its open.
    if (next && (!first || next.openTs <= first.ts)) {
      const position = flatPosition(next.ticker)
      const share = { position, cash: 0, worth: 0, aside: 0, isRefused: false }
      const steps = input.start(next, hooksOf(share))
      const ts = steps.nextTs()
      if (ts !== null) sitDown(table, { place: opened, ts, steps, share })
      opened++
      continue
    }
    if (!first) break
    first.steps.step()
    book(first, first.ts)
    const ts = first.steps.nextTs()
    if (ts !== null) {
      first.ts = ts
      sink(table, first)
      continue
    }
    for (const trade of first.steps.result().trades) trades.push(trade)
    const last = table.pop()
    if (last && last !== first) sink(table, last)
  }

  const path = pathOf(start, moves, from, to)
  const tradesOn = new Map<string, number>()
  for (const { entryTs } of trades) {
    const day = newYorkDay(entryTs)
    tradesOn.set(day, (tradesOn.get(day) ?? 0) + 1)
  }
  const days = path.days.length
  return {
    settings,
    end: path.end,
    lowest: path.lowest,
    highest: path.highest,
    worstFall: path.worstFall,
    worstFallShare: path.worstFallShare,
    days,
    tradingDays: tradesOn.size,
    trades: trades.length,
    capped,
    trimmed,
    skipped,
    fees: trades.reduce((sum, trade) => sum + trade.fees, 0),
    monthlyGrowth: days < 2 ? null : monthlyGrowth(start, path.end, days),
    byMonth: monthsOf(path.days, tradesOn),
    curve: path.curve,
    range:
      tradesOn.size < MIN_DAYS_TO_DRAW
        ? null
        : rangeOf(
            start,
            path.days.map((day) => (day.start > 0 ? day.end / day.start : 1)),
            createRandom(input.seed)
          ),
  }
}

/** Growth in thirty days, had every day grown alike. An account that is empty lost all of it. */
export const monthlyGrowth = (
  start: Micros,
  end: Micros,
  days: number
): number => (end <= 0 ? -1 : (end / start) ** (30 / days) - 1)

/** A change in what the account is worth, at one moment. */
export interface Move {
  ts: number
  worth: Micros
}

/** One New York day of the account: what it was worth when the day began and when it ended. */
export interface AccountDay {
  /** As "2026-12-29". */
  day: string
  start: Micros
  end: Micros
}

export interface Path {
  end: Micros
  lowest: Micros
  highest: Micros
  worstFall: Micros
  worstFallShare: number
  /** Every New York day from the first market to the last, also the ones without a trade. */
  days: AccountDay[]
  curve: AccountResult["curve"]
}

/** Midnight in New York of every day that has a part between `from` and `to`. */
function dayStarts(from: number, to: number): number[] {
  if (!(from <= to && to < Infinity)) return []
  const starts = [newYorkDayStart(from)]
  for (;;) {
    // A day in New York has 23 to 25 hours, so a day and a half later it is always the next one.
    const next = newYorkDayStart((starts.at(-1) ?? from) + 36 * HOUR)
    if (next >= to) return starts
    starts.push(next)
  }
}

/**
 * Walks the account through its moves, the first one first, from `from` to `to`.
 * A result that comes in at midnight belongs to the day that just ended. The
 * deepest fall in money and the deepest as a share of its high point need not be
 * the same fall: an account that grows falls further in money later on.
 */
export function pathOf(
  start: Micros,
  moves: readonly Move[],
  from: number,
  to: number
): Path {
  const starts = dayStarts(from, to)
  const days = starts.map((midnight): AccountDay => ({
    day: newYorkDay(midnight),
    start,
    end: start,
  }))
  /** One point at most for each of this many equal stretches of time: the last one in it. */
  const stretch = Math.max(1, (to - from) / MAX_CURVE_POINTS)
  const curve: AccountResult["curve"] = []
  if (days.length > 0) curve.push({ ts: from, worth: start })
  let slot = -1

  let worth = start
  let peak = start
  let [lowest, worstFall, worstFallShare] = [start, 0, 0]
  let today = 0
  const begin = (day: AccountDay | undefined): void => {
    if (!day) return
    day.start = worth
    day.end = worth
  }
  for (const move of moves) {
    while (today + 1 < days.length && move.ts > (starts[today + 1] ?? Infinity))
      begin(days[++today])
    worth += move.worth
    const day = days[today]
    if (day) day.end = worth
    peak = Math.max(peak, worth)
    lowest = Math.min(lowest, worth)
    worstFall = Math.max(worstFall, peak - worth)
    if (peak > 0)
      worstFallShare = Math.max(worstFallShare, (peak - worth) / peak)
    const at = Math.min(
      MAX_CURVE_POINTS - 1,
      Math.floor((move.ts - from) / stretch)
    )
    const point = { ts: move.ts, worth }
    if (at === slot) curve[curve.length - 1] = point
    else curve.push(point)
    slot = at
  }
  while (today + 1 < days.length) begin(days[++today])
  // The line ends where the run ends, also when the last trade came long before.
  if ((curve.at(-1)?.ts ?? to) < to) curve.push({ ts: to, worth })
  return {
    end: worth,
    lowest,
    highest: peak,
    worstFall,
    worstFallShare,
    days,
    curve,
  }
}

function monthsOf(
  days: readonly AccountDay[],
  tradesOn: ReadonlyMap<string, number>
): AccountMonth[] {
  const months = new Map<string, AccountMonth>()
  for (const { day, start, end } of days) {
    const month = day.slice(0, "2026-12".length)
    const one = months.get(month) ?? { month, start, end, trades: 0 }
    one.end = end
    one.trades += tradesOn.get(day) ?? 0
    months.set(month, one)
  }
  return [...months.values()]
}

/**
 * Which days a path is made of: runs of seven days in a row. Each run begins on a
 * day picked by chance, and after the last day comes the first one. As many days
 * as there were.
 */
export function drawDays(count: number, random: Random): number[] {
  const drawn: number[] = []
  while (drawn.length < count) {
    const first = Math.floor(random.uniform() * count)
    for (let i = 0; i < DAYS_IN_A_ROW && drawn.length < count; i++)
      drawn.push((first + i) % count)
  }
  return drawn
}

/**
 * What the account could have ended with, had the same days come in another
 * order, some of them twice and some not at all. `growth` is each day's worth at
 * its end over its worth at its start. A day counts as it was: one whose orders
 * were cut to the largest order grew less, and it grows less here too.
 */
export function rangeOf(
  start: Micros,
  growth: readonly number[],
  random: Random,
  paths = PATHS
): AccountRange {
  const ends = Array.from({ length: paths }, () =>
    Math.round(
      drawDays(growth.length, random).reduce(
        (worth, day) => worth * (growth[day] ?? 1),
        start
      )
    )
  ).sort((a, b) => a - b)
  /** What this share of the paths ended at or below. */
  const at = (share: number): Micros =>
    ends[Math.max(0, Math.ceil(share * paths) - 1)] ?? start
  return {
    paths,
    low: at(0.05),
    middle: at(0.5),
    high: at(0.95),
    profitable: ends.filter((end) => end > start).length / paths,
  }
}
