/**
 * The accounts at Kalshi that the check of the books reads. See `books.ts`.
 *
 * One owner has a main account and numbered subaccounts. Each bot with real money trades
 * in one of them, which its owner picks on the Bot page and may change
 * (`@ktrader/core/kalshi-account`). A person trades in the same ones and in others.
 */
import type { Qty } from "@ktrader/core"
import type { BotStatusDetails } from "@ktrader/core/bot"
import { accountName, isSubaccount } from "@ktrader/core/kalshi-account"
import type { Settlement } from "@ktrader/core/records/books-check"
import { readSettlements } from "@ktrader/kalshi/account-record"
import type {
  AccountFill,
  AccountRange,
  ReadOnlyRest,
} from "@ktrader/kalshi/account-record"
import { createBudget } from "@ktrader/kalshi/budget"
import { KalshiRest } from "@ktrader/kalshi/rest"
import { authHeaders } from "@ktrader/kalshi/sign"

import type { ReadKey } from "../open-hub"
import { countedFetch } from "./kalshi"
import { keyProblemOf } from "./record/settings"

/**
 * A signed request counts against the account and not against the address. The bot trades
 * with the same account, so this leaves it nearly all of the allowance: five requests at
 * once, then one a second.
 */
const ACCOUNT_PACE = { capacity: 50, perSecond: 10 }

export interface AccountToRead {
  rest: ReadOnlyRest
  /** The one of a bot whose status does not name its own (`knowsAccounts`). 0 is the main account. */
  subaccount: number
}

/**
 * The account that the read key of the web app belongs to. `KALSHI_TRADE_SUBACCOUNT` is
 * the same setting as on the bot's server (`apps/bot/src/config.ts`), and older than the
 * choice of an account on the Bot page, which comes first. The client may only read: without `allowLive` it refuses everything but GET.
 */
export function openAccount(
  key: ReadKey,
  env: Readonly<Record<string, string | undefined>>
): AccountToRead | { problem: string } {
  const { credentials } = key
  if (!credentials)
    return {
      problem: `The account at Kalshi can only be read with a key. ${keyProblemOf(key) ?? ""} Set KALSHI_API_KEY_ID and KALSHI_PRIVATE_KEY to a read-only key and deploy again.`,
    }
  const setting = env.KALSHI_TRADE_SUBACCOUNT?.trim() || "0"
  const subaccount = Number(setting)
  if (!isSubaccount(subaccount))
    return {
      problem: `KALSHI_TRADE_SUBACCOUNT is ${JSON.stringify(setting)}. Set it to the same whole number from 0 to 63 as on the bot's server, or leave it out for the main account.`,
    }
  return {
    subaccount,
    rest: new KalshiRest({
      budget: createBudget(ACCOUNT_PACE),
      fetch: countedFetch("account"),
      sign: (method, path, ts) => authHeaders(credentials, method, path, ts),
    }),
  }
}

const READ_ALL =
  "Set KALSHI_API_KEY_ID and KALSHI_PRIVATE_KEY to a read-only key for all of your accounts and deploy again."

/**
 * Throws when the key does not see every account, for a day on which something is missing
 * at Kalshi. A key that is locked to one account is told nothing of the others, not even
 * that they are there, so a trade in one of those looks like one that never was.
 *
 * @param seen The accounts in `readAllCash`. Only a locked key is not shown the main account.
 */
export function checkKey(
  seen: readonly number[],
  bots: readonly (Pick<BotStatusDetails, "accounts"> | null)[]
): void {
  const hidden = bots
    .flatMap((status) => status?.accounts?.used ?? [])
    .find((used) => !seen.includes(used))
  if (hidden === undefined && seen.includes(0)) return
  const names = seen.map(accountName).join(" and ") || "no account"
  throw new Error(
    `ktrader booked orders that the web app's key does not find. It sees only ${names} at Kalshi. ${READ_ALL}`
  )
}

/** What Kalshi settled in each of these accounts. A row does not say whose it is, so each one is asked on its own. */
export async function readSettlementsIn(
  rest: ReadOnlyRest,
  accounts: readonly number[],
  range: Omit<AccountRange, "subaccount">
): Promise<(Settlement & { subaccount: number })[]> {
  const rows = await Promise.all(
    accounts.map(async (subaccount) =>
      (await readSettlements(rest, { ...range, subaccount })).map((row) => ({
        ...row,
        subaccount,
      }))
    )
  )
  return rows.flat()
}

/** What fills leave of one market in one account: all of them, also those of a person, and those of the bots alone. */
export interface Left {
  all: Qty
  own: Qty
}
/** One market: the accounts in which an order of the bots filled. Null is an account that Kalshi did not name. */
export type LeftIn = ReadonlyMap<number | null, Left>

/** @param ours The orders of the bots, by Kalshi's id. */
export function leftByAccount(
  fills: readonly AccountFill[],
  ours: ReadonlySet<string>
): Map<string, LeftIn> {
  const left = new Map<string, Map<number | null, Left>>()
  for (const { orderId, ticker, subaccount } of fills) {
    if (!ours.has(orderId)) continue
    const there = left.get(ticker) ?? new Map<number | null, Left>()
    left.set(ticker, there.set(subaccount, { all: 0, own: 0 }))
  }
  for (const { orderId, ticker, subaccount, book, qty } of fills) {
    const there = left.get(ticker)?.get(subaccount)
    if (!there) continue
    const change = book === "bid" ? qty : -qty
    there.all += change
    if (ours.has(orderId)) there.own += change
  }
  return left
}
