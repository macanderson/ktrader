/**
 * What the losses of an account are measured against once money was paid in or
 * taken out.
 *
 * A limit that is a share of the account says how large a part of the money may be
 * lost. So this follows a second account, in which nobody ever moves money and every
 * trade has the share that it had of the real one when it was bought. $100 lost $10,
 * and $60 are taken out: the second account still has $90 of its $100. $15 are at
 * stake when $80 of $100 are taken out, and they are lost: that is 15%, and not three
 * quarters of the $20 that were left. So nobody can bring a loss nearer to its limit
 * by taking money out, or hide one by paying money in.
 *
 * While no money moves, the two are the same and nothing is kept (`null`). A limit
 * that is a sum counts every cent as it was booked, whatever moves: `lossesCounted`
 * in `../money` picks the one or the other.
 */
import type { Position } from "../orders"
import { newYorkDay } from "../time"
import type { Micros } from "../units"
import { drawdown, openPositions, pnlOnDay, totalPnl } from "./account"
import type { Account } from "./account"

/** The second account. Plain data, saved with the books. */
export interface LossBase {
  /** What it was worth when the books were opened. */
  readonly run: Micros
  /** At its best point since. */
  readonly best: Micros
  /** When the New York day `name` began. */
  readonly day: { readonly name: string; readonly worth: Micros }
  /** Now. Always above zero. */
  readonly worth: Micros
  /** By market with something open: what a dollar there counts in this account. */
  readonly dollar: Readonly<Record<string, number>>
  /** `start` and the profit of the real books, as far as they are counted in here. */
  readonly start: Micros
  readonly total: Micros
}

/** What the bot's own orders held on a market before and after a trade or a result. */
export interface OwnChange {
  readonly ticker: string
  readonly before: Position
  readonly after: Position
}

/** What was lost so far, the way the three loss limits count it. A profit is below zero. */
export interface LostSoFar {
  /** On the New York day. */
  readonly day: Micros
  /** Since the books were opened. */
  readonly total: Micros
  /** Since the best point. */
  readonly best: Micros
}

/** Every cent as it was booked. */
export const bookedLosses = (account: Account, now: number): LostSoFar => ({
  day: -pnlOnDay(account, now),
  total: -totalPnl(account),
  best: drawdown(account),
})

/** The second account of books in which no money has moved: the real one. */
export function bookedBase(account: Account, now: number): LossBase {
  const { start, peak } = account
  const total = totalPnl(account)
  const worth = start + total
  return {
    run: start,
    best: start + peak,
    day: { name: newYorkDay(now), worth: worth - pnlOnDay(account, now) },
    worth,
    dollar: Object.fromEntries(
      openPositions(account).map(({ ticker }) => [ticker, 1])
    ),
    start,
    total,
  }
}

/** A sum of the second account in the money of the real one, which is worth `real` now. */
export const inRealMoney = (
  { worth }: LossBase,
  real: Micros,
  sum: Micros
): Micros => (worth === real ? sum : Math.round(sum * (real / worth)))

/** Nothing has to be kept once the real account says the same again. One that has lost everything has no share left to keep either. */
function unlessBooked(
  base: LossBase,
  account: Account,
  now: number
): LossBase | null {
  if (base.worth <= 0) return null
  const real = bookedBase(account, now)
  const isSame = (mine: Micros, booked: Micros): boolean =>
    inRealMoney(base, real.worth, mine) === booked
  return isSame(base.run, real.run) &&
    isSame(base.best, real.best) &&
    isSame(base.day.worth, real.day.worth) &&
    Object.values(base.dollar).every((one) => one * real.worth === base.worth)
    ? null
    : base
}

/** What a dollar on each market counts after a trade or a result. What was bought at two times counts by what was paid at each. */
function dollarsAfter(
  dollars: LossBase["dollar"],
  { ticker, before, after }: OwnChange,
  dollar: number
): LossBase["dollar"] {
  const { [ticker]: was = dollar, ...others } = dollars
  if (after.qty === 0) return others
  if (before.qty * after.qty <= 0) return { ...others, [ticker]: dollar }
  const paid = Math.max(0, after.cost - before.cost)
  const next =
    paid === 0
      ? was
      : (before.cost * was + paid * dollar) / (before.cost + paid)
  return { ...others, [ticker]: next }
}

/**
 * The second account after the real books have changed. `start` of the books moves
 * with the money and with nothing else, so a change of it is money that was paid in
 * or taken out. When both changed, the profit came first.
 *
 * @param before The books before the change, which `kept` is about.
 * @param own What the change did to the contracts that the bot's orders bought. Left out when none of them traded.
 */
export function followMoney(
  kept: LossBase | null,
  before: Account,
  after: Account,
  now: number,
  own?: OwnChange
): LossBase | null {
  if (kept === null && after.start === before.start) return null
  const base = kept ?? bookedBase(before, now)
  const real = base.start + base.total
  /** What a dollar that is spent now counts. */
  const dollar = real > 0 ? base.worth / real : 1
  const isBought =
    own !== undefined && Math.abs(own.after.qty) > Math.abs(own.before.qty)
  // A profit counts by the money that was there when the contracts were bought, and the fee of a purchase by what is there now.
  const each = isBought ? dollar : (base.dollar[own?.ticker ?? ""] ?? dollar)
  const total = totalPnl(after)
  const made = Math.round((total - base.total) * each)
  const today = pnlOnDay(after, now) - pnlOnDay(before, now)
  const worth = base.worth + made
  const name = newYorkDay(now)
  // A new day begins with what the account was worth last, and with what is booked late for the day before.
  const morning = base.day.name === name ? base.day.worth : base.worth
  const next: LossBase = {
    run: base.run,
    best: Math.max(base.best, worth),
    day: { name, worth: morning + made - Math.round(today * each) },
    worth,
    dollar: own ? dollarsAfter(base.dollar, own, dollar) : base.dollar,
    start: after.start,
    total,
  }
  return unlessBooked(next, after, now)
}

/**
 * The second account for the books of a new run: what today lost still counts, and
 * everything before today is over.
 *
 * @param account The books of the new run, which begin with what today has brought.
 */
export function newRunBase(
  kept: LossBase | null,
  account: Account,
  now: number
): LossBase | null {
  if (kept === null) return null
  const { worth, dollar } = kept
  const name = newYorkDay(now)
  const morning = kept.day.name === name ? kept.day.worth : worth
  const next: LossBase = {
    run: morning,
    best: Math.max(morning, worth),
    day: { name, worth: morning },
    worth,
    dollar,
    start: account.start,
    total: totalPnl(account),
  }
  return unlessBooked(next, account, now)
}

/** The second account as it was saved, if it is about these books. An older bot that traded in between carried it along and did not follow the money. Then the books alone count, as they did for that bot. */
export function readLossBase(
  value: unknown,
  account: Account
): LossBase | null {
  const base = value as Partial<LossBase> | null | undefined
  const { run, best, day, worth, dollar, start, total } = base ?? {}
  const isAboveZero = (one: unknown): boolean =>
    typeof one === "number" && Number.isFinite(one) && one > 0
  return [run, best, day?.worth].every(Number.isSafeInteger) &&
    typeof day?.name === "string" &&
    [worth, ...Object.values(dollar ?? { none: null })].every(isAboveZero) &&
    start === account.start &&
    total === totalPnl(account)
    ? (base as LossBase)
    : null
}
