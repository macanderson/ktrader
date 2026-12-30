/**
 * What the losses of an account are measured against once money was paid in or
 * taken out.
 *
 * A limit that is a share of the account says how large a part of the money may be
 * lost. Money that goes out takes its part of the loss with it, and money that
 * comes in is as far down as the rest: the share that was lost stays what it was. A
 * fund counts its return the same way. $100 lost $10, and $60 are taken out: $30
 * are left of what would have been $33.33. A tenth is lost, as before.
 *
 * While no money moves, the books alone say all of this, and nothing is kept
 * (`null`). A limit that is a sum counts every cent as it was booked, whatever
 * moves: `lossesCounted` in `../money` picks the one or the other.
 */
import { newYorkDay } from "../time"
import type { Micros } from "../units"
import { drawdown, pnlOnDay, totalPnl } from "./account"
import type { Account } from "./account"

/** Plain data, saved with the books. All sums are in the money of the moment when the account was worth `of`. */
export interface LossBase {
  /** What the account was worth when its books were opened. */
  readonly run: Micros
  /** At its best point since. */
  readonly best: Micros
  /** When the New York day `name` began. */
  readonly day: { readonly name: string; readonly worth: Micros }
  /**
   * What the account was worth when its last profit or loss was booked. Money that
   * moved since is not worked into the sums above: that happens when they are asked
   * for. So an account that was empty in between still knows its share.
   */
  readonly of: Micros
  /** `start` and the profit of the books, as far as they are counted in here. */
  readonly start: Micros
  readonly total: Micros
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

/** A sum from when the account was worth `of`, in the money of now that it is worth `worth`. An account that had lost everything has no share left to keep: what comes in is added. */
export const inMoneyOf = (worth: Micros, of: Micros, sum: Micros): Micros =>
  worth === of
    ? sum
    : of > 0
      ? Math.round(sum * (worth / of))
      : sum + worth - of

/** What the books alone say. */
export function bookedBase(account: Account, now: number): LossBase {
  const total = totalPnl(account)
  const worth = account.start + total
  return {
    run: account.start,
    best: account.start + account.peak,
    day: { name: newYorkDay(now), worth: worth - pnlOnDay(account, now) },
    of: worth,
    start: account.start,
    total,
  }
}

/** Nothing has to be kept while the books alone say the same about the money that is there now. */
function unlessBooked(
  base: LossBase,
  account: Account,
  now: number
): LossBase | null {
  const booked = bookedBase(account, now)
  const inMoneyNow = (sum: Micros): Micros => inMoneyOf(booked.of, base.of, sum)
  return inMoneyNow(base.run) === booked.run &&
    inMoneyNow(base.best) === booked.best &&
    inMoneyNow(base.day.worth) === booked.day.worth
    ? null
    : base
}

/**
 * The base after the books have changed. `start` of the books moves with the money
 * and with nothing else, so a change of it is money that was paid in or taken out.
 * When both changed, the profit came first.
 *
 * @param before The books before the change, which `kept` is about.
 */
export function followMoney(
  kept: LossBase | null,
  before: Account,
  after: Account,
  now: number
): LossBase | null {
  if (kept === null && after.start === before.start) return null
  const base = kept ?? bookedBase(before, now)
  const total = totalPnl(after)
  const made = total - base.total
  /** What the account was worth before that profit. */
  const worth = base.start + base.total
  const name = newYorkDay(now)
  let { run, best, of } = base
  // A new day begins with what the account was worth last.
  let day = base.day.name === name ? base.day.worth : of
  if (made !== 0 && worth > 0) {
    run = inMoneyOf(worth, of, run)
    best = inMoneyOf(worth, of, best)
    // A profit that is booked after midnight can be one of the day before.
    const today = pnlOnDay(after, now) - pnlOnDay(before, now)
    day = inMoneyOf(worth, of, day) + made - today
    of = worth + made
    best = Math.max(best, of)
  }
  const next = { run, best, day: { name, worth: day }, of, total }
  return unlessBooked({ ...next, start: after.start }, after, now)
}

/**
 * The base for the books of a new run: what today lost still counts, and everything
 * before today is over.
 *
 * @param account The books of the new run, which begin with what today has brought.
 */
export function newRunBase(
  kept: LossBase | null,
  account: Account,
  now: number
): LossBase | null {
  if (kept === null || kept.day.name !== newYorkDay(now)) return null
  const { day, of } = kept
  const best = Math.max(day.worth, of)
  const total = totalPnl(account)
  const base = { run: day.worth, best, day, of, start: account.start, total }
  return unlessBooked(base, account, now)
}

/** The base as it was saved, if it is about these books. An older bot that traded in between carried it along and did not follow the money. Then the books alone count, as they did for that bot. */
export function readLossBase(
  value: unknown,
  account: Account
): LossBase | null {
  const base = value as Partial<LossBase> | null | undefined
  const sums = [base?.run, base?.best, base?.day?.worth, base?.of]
  return sums.every(Number.isSafeInteger) &&
    typeof base?.day?.name === "string" &&
    base.start === account.start &&
    base.total === totalPnl(account)
    ? (base as LossBase)
    : null
}
