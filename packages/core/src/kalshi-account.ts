/**
 * The accounts that one owner has at Kalshi: the main one, and numbered subaccounts.
 * Each keeps its cash, orders and positions apart from the others. The bot trades real
 * money in one of them at a time.
 */
import type { Micros } from "./units"

export interface KalshiAccount {
  /** 0 is the main account. */
  subaccount: number
  /** Its cash on the exchange that the bot trades on. No order can use more. */
  cash: Micros
  /** Its cash on Kalshi's other exchanges, as in the status of the account in use. */
  cashElsewhere: Micros
}

/** What the bot with real money says about them in its status. */
export interface BotAccounts {
  /** The one that its books are about. */
  used: number
  /** Those that its key may use, by number. Null while Kalshi has not said. */
  usable: readonly KalshiAccount[] | null
  /** True while the bot has contracts that wait for a result, or an order out. It goes to no other account until they have ended. What a person holds by hand does not count. */
  isBound: boolean
}

/** Whether Kalshi can have an account with this number. */
export const isSubaccount = (value: unknown): value is number =>
  typeof value === "number" &&
  Number.isInteger(value) &&
  value >= 0 &&
  value <= 63

/** The account within a sentence. */
export const accountName = (subaccount: number): string =>
  subaccount === 0 ? "the main account" : `subaccount ${subaccount}`
