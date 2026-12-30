/** The account at Kalshi that the check of the books reads. See `books.ts`. */
import type { ReadOnlyRest } from "@ktrader/kalshi/account-record"
import { createBudget } from "@ktrader/kalshi/budget"
import { KalshiRest } from "@ktrader/kalshi/rest"
import { authHeaders } from "@ktrader/kalshi/sign"

import type { ReadKey } from "../open-hub"
import { keyProblemOf } from "./record/settings"

/**
 * A signed request counts against the account and not against the address. The bot trades
 * with the same account, so this leaves it nearly all of the allowance: five requests at
 * once, then one a second.
 */
const ACCOUNT_PACE = { capacity: 50, perSecond: 10 }

export interface AccountToRead {
  rest: ReadOnlyRest
  /** The one that the bot with real money trades in. 0 is the main account. */
  subaccount: number
}

/** Kalshi's subaccounts are numbered from 0, the main account, to this. */
const LAST_SUBACCOUNT = 63

/**
 * The account that the read key of the web app belongs to. `KALSHI_TRADE_SUBACCOUNT` is
 * the same setting as on the bot's server (`apps/bot/src/config.ts`). The client may
 * only read: without `allowLive` it refuses everything but GET.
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
  if (
    !Number.isInteger(subaccount) ||
    subaccount < 0 ||
    subaccount > LAST_SUBACCOUNT
  )
    return {
      problem: `KALSHI_TRADE_SUBACCOUNT is ${JSON.stringify(setting)}. Set it to the same whole number from 0 to ${LAST_SUBACCOUNT.toString()} as on the bot's server, or leave it out for the main account.`,
    }
  return {
    subaccount,
    rest: new KalshiRest({
      budget: createBudget(ACCOUNT_PACE),
      sign: (method, path, ts) => authHeaders(credentials, method, path, ts),
    }),
  }
}
