/**
 * When the bot asks the exchange for the cash, and what a refusal for lack of
 * money says about it.
 *
 * The bot is not the only one who moves this cash. Money is paid in and taken out
 * at any time, and a person trades by hand on the same account. So the exchange's
 * number is the one that counts, and the bot asks for it after everything that
 * moves it and right before it decides. Kalshi answers the question once a second.
 *
 * Nothing here reads a clock. The time is an argument.
 */
import type { Micros } from "@ktrader/core"

/** Kalshi answers the question for the balance once a second. */
const SPACING_MS = 1_000
/** How long before a turn the balance is asked for, so that the turn decides with the cash that is there. */
const AHEAD_MS = 2_000
/** How long an order asks for less after a refusal that the balance does not explain: as long as a turn is open. */
const ROOM_MS = 5_000

export class CashWatch {
  /** When something last happened that moves the cash. */
  private wantedAt = -Infinity
  /** When the balance was last asked for. */
  private askedAt = -Infinity
  /** When the newest balance that has arrived was asked for. */
  private knownAt = -Infinity
  /** Questions in a row that brought no balance. */
  private misses = 0
  /** The last order that was refused for lack of money, and what it would have cost with its fee. */
  private refused: { at: number; cost: Micros } | null = null
  private room: { most: Micros; until: number } | null = null

  /** Something moved the cash: a trade, a result, a trade by hand. */
  want(now: number): void {
    this.wantedAt = now
  }

  /** The question goes out now. */
  ask(now: number): void {
    this.askedAt = now
  }

  /** The question brought no balance. It stays open, and is asked again after a longer wait. */
  miss(): void {
    this.misses += 1
  }

  /**
   * Whether the balance is worth asking for now: when something moved it since the
   * last answer, and a moment before the next turn of a rule, at `turnTs`.
   *
   * @param everyMs How often it is asked for anyway. No wait is longer than that.
   */
  isDue(now: number, everyMs: number, turnTs: number): boolean {
    const wait = Math.min(everyMs, SPACING_MS * (1 + this.misses))
    if (now - this.askedAt < wait) return false
    const isBeforeTurn =
      turnTs - now <= AHEAD_MS && this.knownAt < turnTs - AHEAD_MS
    return this.wantedAt > this.knownAt || isBeforeTurn
  }

  /** The exchange refused an order that would have cost so much, because the cash does not pay for it. */
  refuse(now: number, cost: Micros): void {
    this.refused = { at: now, cost }
    this.want(now)
  }

  /** True from such a refusal until a balance that was asked for after it is there. Nothing can be sized before that. */
  get isShort(): boolean {
    return this.refused !== null && this.refused.at > this.knownAt
  }

  /**
   * Takes in a balance that was asked for at `askedAt`. True for the first one
   * after a refusal for lack of money: the exchange has said that the books are
   * wrong, so this number counts whatever else is under way. The same answer gets
   * the same word again, for a look that has to be done twice.
   */
  hear(cash: Micros, askedAt: number, now: number): boolean {
    const { refused, knownAt } = this
    this.misses = 0
    this.knownAt = Math.max(knownAt, askedAt)
    if (
      refused === null ||
      askedAt < refused.at ||
      (knownAt >= refused.at && knownAt !== askedAt)
    )
      return false
    // The balance pays for the order, and the exchange refused it all the same.
    this.room =
      cash >= refused.cost
        ? { most: Math.floor(refused.cost / 2), until: now + ROOM_MS }
        : null
    return true
  }

  /**
   * The most that an order may cost right now. No end most of the time.
   *
   * An order that a person has waiting holds cash back, and the balance does not
   * show that: Kalshi's balance changes with trades, results and moves of money
   * only. So after a refusal that the balance does not explain, the next order
   * asks for half as much, and half again after the next refusal. A later turn
   * begins with the whole sum: the other order may be gone by then.
   */
  most(now: number): Micros {
    return this.room !== null && now < this.room.until
      ? this.room.most
      : Infinity
  }

  /** The clock of this computer was set back by `ms`. */
  setBack(ms: number): void {
    this.wantedAt -= ms
    this.askedAt -= ms
    this.knownAt -= ms
    if (this.refused)
      this.refused = { ...this.refused, at: this.refused.at - ms }
    if (this.room) this.room = { ...this.room, until: this.room.until - ms }
  }
}
